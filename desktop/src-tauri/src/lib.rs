use std::fs;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, Url};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_window_state::StateFlags;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Default)]
pub struct AppState {
    pub backend_child: Arc<Mutex<Option<Child>>>,
    pub port: Arc<Mutex<u16>>,
    pub downloads_dir: Arc<Mutex<PathBuf>>,
    pub app_data_dir: Arc<Mutex<PathBuf>>,
    /// Set once the sidecar answers /health and the main window is live.
    /// Links arriving before that are queued in `pending_link` instead.
    pub backend_ready: Arc<Mutex<bool>>,
    pub pending_link: Arc<Mutex<Option<String>>>,
    /// Guard so the main window is revealed & splash closed exactly once.
    pub revealed: Arc<AtomicBool>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct SavedSettings {
    pub downloads_dir: Option<String>,
    pub cookies_from_browser: Option<String>,
    /// "system", "off", or a proxy URL — see `backend/app/net.py`.
    pub proxy: Option<String>,
    /// The sidecar port from last launch — see `choose_port`.
    pub port: Option<u16>,
}

fn is_port_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// The port the sidecar listens on, which is also the origin the main window
/// is pointed at.
///
/// That second role is why the port is a saved setting rather than a fresh
/// random one each launch: web storage is partitioned by origin, and the
/// origin includes the port. A port that moved every start filed the
/// frontend's `localStorage` under a key that never came back, so the chosen
/// language, the volume, the quality, the recent searches and any unfinished
/// downloads were silently reset on every launch — the language being the one
/// you notice, since the app reopened in the fallback locale.
///
/// Re-rolled only when something else is holding the remembered port, which is
/// the collision the randomness was there for in the first place.
fn choose_port(saved: Option<u16>) -> u16 {
    // Dev (debug) is pinned to 8000 so Vite's /api proxy stays valid.
    if cfg!(debug_assertions) {
        return 8000;
    }
    if let Some(port) = saved.filter(|p| *p != 0 && is_port_free(*p)) {
        return port;
    }
    TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(8000)
}

fn get_default_downloads_dir() -> PathBuf {
    dirs::audio_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join("Music"))
        .join("Unstream")
}

fn load_saved_settings(app_data_dir: &PathBuf) -> SavedSettings {
    let settings_file = app_data_dir.join("settings.json");
    if let Ok(content) = fs::read_to_string(settings_file) {
        serde_json::from_str(&content).unwrap_or_default()
    } else {
        SavedSettings::default()
    }
}

fn save_settings(app_data_dir: &PathBuf, settings: &SavedSettings) -> Result<(), String> {
    let _ = fs::create_dir_all(app_data_dir);
    let settings_file = app_data_dir.join("settings.json");
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(settings_file, json).map_err(|e| e.to_string())
}

/// Hosts we know how to resolve. Mirrors URL_PATTERNS in frontend/src/lib/api.ts —
/// a link the frontend can't open must never be forwarded to it.
const CATALOG_HOSTS: [&str; 6] = [
    "spotify.com",
    "deezer.com",
    "youtube.com",
    "youtu.be",
    "soundcloud.com",
    "music.apple.com",
];

/// Normalise anything that can arrive as "open this" into a catalog URL:
/// a bare Spotify/Deezer/… link, or our own `unstream://open?url=<encoded>`
/// scheme (registered via the deep-link plugin for "Open in app" flows).
fn extract_catalog_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    if let Ok(parsed) = url::Url::parse(raw) {
        if parsed.scheme() == "unstream" {
            for (key, value) in parsed.query_pairs() {
                if key == "url" && CATALOG_HOSTS.iter().any(|h| value.contains(h)) {
                    return Some(value.into_owned());
                }
            }
            return None;
        }
    }
    if CATALOG_HOSTS.iter().any(|h| raw.contains(h)) {
        return Some(raw.to_string());
    }
    None
}

/// Route an incoming link: straight to the live frontend, or queued for the
/// boot navigation when the sidecar isn't up yet. Returns whether it matched.
fn handle_incoming_url(app: &AppHandle, raw: &str) -> bool {
    let Some(catalog) = extract_catalog_url(raw) else {
        return false;
    };
    let state = app.state::<AppState>();
    if *state.backend_ready.lock().unwrap() {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
            let _ = window.emit("deep-link", catalog);
        }
    } else {
        *state.pending_link.lock().unwrap() = Some(catalog);
    }
    true
}

fn reveal_main_window(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.revealed.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
    if let Some(splash) = app.get_webview_window("splash") {
        let _ = splash.close();
    }
}

/// The sidecar answers /health: point the main window at it, flush any link
/// that arrived during boot, and wait for the frontend's first paint
/// (`app_ready`) before swapping out the splash — with a short safety timeout
/// so the window always reveals even if the frontend signal never arrives.
fn boot_ready(app: &AppHandle) {
    let state = app.state::<AppState>();
    *state.backend_ready.lock().unwrap() = true;
    let port = *state.port.lock().unwrap();
    let pending = state.pending_link.lock().unwrap().take();

    if let Some(window) = app.get_webview_window("main") {
        let mut target = if cfg!(debug_assertions) {
            "http://localhost:5173/".to_string()
        } else {
            format!("http://127.0.0.1:{}/", port)
        };
        if let Some(link) = pending {
            if let Ok(mut u) = Url::parse(&target) {
                u.query_pairs_mut().append_pair("url", &link);
                target = u.to_string();
            }
        }
        if let Ok(url) = Url::parse(&target) {
            let _ = window.navigate(url);
        }
    }

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        reveal_main_window(&handle);
    });
}

fn find_backend_binary(app_handle: &AppHandle) -> PathBuf {
    let binary_name = if cfg!(windows) {
        "unstream-api.exe"
    } else {
        "unstream-api"
    };

    if let Ok(resource_dir) = app_handle.path().resource_dir() {
        let bundled = resource_dir.join("unstream-api").join(binary_name);
        if bundled.exists() {
            return bundled;
        }
        let bundled_direct = resource_dir.join(binary_name);
        if bundled_direct.exists() {
            return bundled_direct;
        }
    }

    let candidates = [
        PathBuf::from("../../backend/dist/unstream-api").join(binary_name),
        PathBuf::from("backend/dist/unstream-api").join(binary_name),
        PathBuf::from("../backend/dist/unstream-api").join(binary_name),
    ];

    for candidate in candidates {
        if candidate.exists() {
            if let Ok(canon) = candidate.canonicalize() {
                return canon;
            }
            return candidate;
        }
    }

    PathBuf::from(binary_name)
}

fn find_bin_dir(app_handle: &AppHandle) -> PathBuf {
    if let Ok(resource_dir) = app_handle.path().resource_dir() {
        let bundled_bin = resource_dir.join("bin");
        if bundled_bin.exists() {
            return bundled_bin;
        }
        let ffmpeg_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        if resource_dir.join(ffmpeg_name).exists() {
            return resource_dir;
        }
    }

    let candidates = [
        PathBuf::from("bin"),
        PathBuf::from("src-tauri/bin"),
        PathBuf::from("desktop/src-tauri/bin"),
        PathBuf::from("../desktop/src-tauri/bin"),
    ];

    for candidate in candidates {
        if candidate.exists() {
            if let Ok(canon) = candidate.canonicalize() {
                return canon;
            }
            return candidate;
        }
    }

    PathBuf::from("bin")
}

fn find_static_dir(app_handle: &AppHandle) -> PathBuf {
    if let Ok(resource_dir) = app_handle.path().resource_dir() {
        let bundled_dist = resource_dir.join("dist");
        if bundled_dist.exists() {
            return bundled_dist;
        }
    }

    let candidates = [
        PathBuf::from("../../frontend/dist"),
        PathBuf::from("frontend/dist"),
        PathBuf::from("../frontend/dist"),
    ];

    for candidate in candidates {
        if candidate.exists() {
            if let Ok(canon) = candidate.canonicalize() {
                return canon;
            }
            return candidate;
        }
    }

    PathBuf::from("dist")
}

fn spawn_backend(
    app_handle: &AppHandle,
    state: &AppState,
    port: u16,
    saved_settings: Option<&SavedSettings>,
) -> Result<Child, String> {
    let backend_bin = find_backend_binary(app_handle);
    let bin_dir = find_bin_dir(app_handle);
    let static_dir = find_static_dir(app_handle);

    let app_data_dir = state.app_data_dir.lock().unwrap().clone();
    let app_cache_dir = dirs::cache_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Unstream");
    let downloads_dir = state.downloads_dir.lock().unwrap().clone();

    let _ = fs::create_dir_all(&app_data_dir);
    let _ = fs::create_dir_all(&app_cache_dir);
    let _ = fs::create_dir_all(&downloads_dir);

    let path_sep = if cfg!(windows) { ";" } else { ":" };
    let current_path = std::env::var("PATH").unwrap_or_default();

    #[cfg(unix)]
    let extra_system_paths = [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ];

    let mut path_entries: Vec<String> = Vec::new();
    if bin_dir.exists() {
        path_entries.push(bin_dir.display().to_string());
    }
    #[cfg(unix)]
    {
        for p in extra_system_paths {
            if std::path::Path::new(p).exists() && !path_entries.iter().any(|existing| existing == p) {
                path_entries.push(p.to_string());
            }
        }
    }
    if !current_path.is_empty() {
        for p in current_path.split(path_sep) {
            if !p.is_empty() && !path_entries.iter().any(|existing| existing == p) {
                path_entries.push(p.to_string());
            }
        }
    }
    let new_path = path_entries.join(path_sep);

    println!("[Unstream Desktop] Spawning backend: {}", backend_bin.display());
    println!("[Unstream Desktop] Static dir: {}", static_dir.display());
    println!("[Unstream Desktop] Downloads dir: {}", downloads_dir.display());
    println!("[Unstream Desktop] Bin PATH: {}", new_path);

    let loaded_settings;
    let saved_settings = match saved_settings {
        Some(s) => s,
        None => {
            loaded_settings = load_saved_settings(&app_data_dir);
            &loaded_settings
        }
    };

    let mut cmd = std::process::Command::new(&backend_bin);
    cmd.arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .env("PATH", new_path)
        .env("UNSTREAM_HOST", "127.0.0.1")
        .env("UNSTREAM_PORT", port.to_string())
        .env(
            "UNSTREAM_STATIC_DIR",
            static_dir.to_str().unwrap_or_default(),
        )
        .env(
            "UNSTREAM_DOWNLOADS_DIR",
            downloads_dir.to_str().unwrap_or_default(),
        )
        .env("DOWNLOADS_TTL_HOURS", "0")
        .env("MAX_DOWNLOADS_GB", "0")
        .env("RATE_LIMITS_ENABLED", "false")
        // A desktop has one user, not strangers: the per-client job caps stay
        // on for servers, where they bound threads and memory per caller, and
        // are 0 (no limit) here. Same for the per-job track ceiling — a
        // discography is one job of several hundred tracks.
        .env("MAX_ACTIVE_JOBS_PER_CLIENT", "0")
        .env("MAX_TRACKS_PER_JOB", "0")
        // Queue a discography and the dock holds more jobs than a server's
        // poll cap allows; the overflow would just stop reporting progress.
        .env("MAX_POLL_IDS", "0")
        // Marks this process as the desktop shell: bot-check failures name
        // the Settings toggle instead of a server env var.
        .env("UNSTREAM_DESKTOP", "1")
        // No YTDLP_PLAYER_CLIENTS here. Pinning "tv,web" helped once; since
        // autumn 2026 both are refused where yt-dlp's own choice works, and
        // now that yt-dlp updates itself its choice stays current.
        //
        // Where a newer yt-dlp is kept between releases of the app, see
        // `backend/app/engine.py`.
        .env(
            "UNSTREAM_ENGINE_DIR",
            app_data_dir.join("engine").to_str().unwrap_or_default(),
        )
        .env(
            "CACHE_DB_PATH",
            app_cache_dir.join("cache.db").to_str().unwrap_or_default(),
        )
        .env(
            "UNSTREAM_STREAM_CACHE",
            app_cache_dir.join("songs").to_str().unwrap_or_default(),
        )
        .env("DOWNLOAD_WORKERS", "4")
        .env(
            "LYRICS_DB_PATH",
            app_data_dir
                .join("lyrics.db")
                .to_str()
                .unwrap_or_default(),
        )
        // Playlists are the person's own work, so they live with the app's
        // data rather than in the webview's storage — see app/playlists.py.
        .env(
            "PLAYLISTS_PATH",
            app_data_dir
                .join("playlists.json")
                .to_str()
                .unwrap_or_default(),
        )
        .env(
            "LIBRARY_DB_PATH",
            app_data_dir
                .join("library.db")
                .to_str()
                .unwrap_or_default(),
        )
        .env(
            "ANALYTICS_DB_PATH",
            app_data_dir
                .join("analytics.db")
                .to_str()
                .unwrap_or_default(),
        )
        .env(
            "YTDLP_CACHE_DIR",
            app_cache_dir.join("ytdlp").to_str().unwrap_or_default(),
        );

    if let Some(ref browser) = saved_settings.cookies_from_browser {
        if !browser.is_empty() {
            cmd.env("YTDLP_COOKIES_FROM_BROWSER", browser);
        }
    }
    if let Some(ref proxy) = saved_settings.proxy {
        cmd.env("UNSTREAM_PROXY", proxy);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }

    cmd.spawn().map_err(|e| {
        format!(
            "Failed to spawn backend binary '{}': {}",
            backend_bin.display(),
            e
        )
    })
}

async fn wait_for_health(
    port: u16,
    child_ref: Arc<Mutex<Option<Child>>>,
    max_retries: u32,
) -> bool {
    let req = b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
    for i in 0..max_retries {
        // Fail fast if the sidecar already crashed instead of waiting 15s.
        {
            if let Ok(mut guard) = child_ref.lock() {
                if let Some(child) = guard.as_mut() {
                    if let Ok(Some(status)) = child.try_wait() {
                        eprintln!(
                            "[Unstream Desktop] Backend exited early with status {}",
                            status
                        );
                        return false;
                    }
                }
            }
        }

        if let Ok(Ok(mut stream)) = tokio::time::timeout(
            Duration::from_millis(250),
            TcpStream::connect(("127.0.0.1", port)),
        )
        .await
        {
            let probe = async {
                stream.write_all(req).await?;
                let mut buf = [0u8; 256];
                let n = stream.read(&mut buf).await?;
                Ok::<bool, std::io::Error>(
                    std::str::from_utf8(&buf[..n]).unwrap_or("").contains("200"),
                )
            };
            if let Ok(Ok(true)) = tokio::time::timeout(Duration::from_millis(400), probe).await {
                println!(
                    "[Unstream Desktop] Backend healthcheck passed on attempt {}",
                    i + 1
                );
                return true;
            }
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    false
}

#[tauri::command]
fn get_downloads_dir(state: State<AppState>) -> String {
    state.downloads_dir.lock().unwrap().to_string_lossy().to_string()
}

#[tauri::command]
fn set_downloads_dir(
    path: String,
    state: State<AppState>,
) -> Result<(), String> {
    let new_path = PathBuf::from(&path);
    if !new_path.is_dir() {
        fs::create_dir_all(&new_path).map_err(|e| e.to_string())?;
    }
    *state.downloads_dir.lock().unwrap() = new_path;

    let app_data_dir = state.app_data_dir.lock().unwrap().clone();
    let mut settings = load_saved_settings(&app_data_dir);
    settings.downloads_dir = Some(path);
    save_settings(&app_data_dir, &settings)
}

#[tauri::command]
fn set_cookies_from_browser(
    browser: String,
    state: State<AppState>,
) -> Result<(), String> {
    let app_data_dir = state.app_data_dir.lock().unwrap().clone();
    let mut settings = load_saved_settings(&app_data_dir);
    settings.cookies_from_browser = if browser.is_empty() { None } else { Some(browser) };
    save_settings(&app_data_dir, &settings)
}

/// Persists the proxy for the next launch; the running sidecar is switched
/// live through /api/desktop/config, which also validates the value.
#[tauri::command]
fn set_proxy(proxy: String, state: State<AppState>) -> Result<(), String> {
    let app_data_dir = state.app_data_dir.lock().unwrap().clone();
    let mut settings = load_saved_settings(&app_data_dir);
    settings.proxy = if proxy.is_empty() || proxy == "system" { None } else { Some(proxy) };
    save_settings(&app_data_dir, &settings)
}

#[tauri::command]
fn get_desktop_info(state: State<AppState>) -> serde_json::Value {
    let port = *state.port.lock().unwrap();
    let downloads_dir = state.downloads_dir.lock().unwrap().to_string_lossy().to_string();
    serde_json::json!({
        "isDesktop": true,
        "port": port,
        "downloadsDir": downloads_dir,
        "version": env!("CARGO_PKG_VERSION"),
    })
}

/// Browsers actually installed here, as the ids `BROWSER_ALLOWLIST` in
/// `backend/app/ytdlp.py` accepts.
///
/// The settings picker used to list all eight unconditionally, so most of
/// what it offered could only ever fail: yt-dlp reads the browser's own
/// cookie store, and picking one that isn't installed is an error the
/// person only discovers mid-download. Detection is by application
/// presence rather than by profile directory — "the browsers I have" is
/// what the question means, and a browser that is installed but never
/// signed into YouTube is the person's call to make, not ours.
///
/// An empty answer is meaningful: the UI keeps its "off" option and says
/// it found nothing, rather than pretending the list is the whole story.
#[tauri::command]
fn list_installed_browsers() -> Vec<String> {
    let mut found: Vec<String> = Vec::new();

    #[cfg(target_os = "macos")]
    {
        // (id, application bundle name)
        let apps = [
            ("chrome", "Google Chrome.app"),
            ("chromium", "Chromium.app"),
            ("brave", "Brave Browser.app"),
            ("edge", "Microsoft Edge.app"),
            ("firefox", "Firefox.app"),
            ("safari", "Safari.app"),
            ("opera", "Opera.app"),
            ("vivaldi", "Vivaldi.app"),
        ];
        // Both the system-wide folder and the per-user one; a browser
        // dragged to ~/Applications is just as installed.
        let mut roots = vec![PathBuf::from("/Applications")];
        if let Some(home) = dirs::home_dir() {
            roots.push(home.join("Applications"));
        }
        for (id, bundle) in apps {
            if roots.iter().any(|root| root.join(bundle).exists()) {
                found.push(id.to_string());
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        // Relative to each of the roots below, so a per-user install (the
        // default for Chrome and Edge these days) counts too.
        let apps = [
            ("chrome", r"Google\Chrome\Application\chrome.exe"),
            ("chromium", r"Chromium\Application\chrome.exe"),
            ("brave", r"BraveSoftware\Brave-Browser\Application\brave.exe"),
            ("edge", r"Microsoft\Edge\Application\msedge.exe"),
            ("firefox", r"Mozilla Firefox\firefox.exe"),
            ("opera", r"Opera\opera.exe"),
            ("vivaldi", r"Vivaldi\Application\vivaldi.exe"),
        ];
        let roots: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
            .iter()
            .filter_map(|key| std::env::var(key).ok())
            .map(PathBuf::from)
            .collect();
        for (id, relative) in apps {
            if roots.iter().any(|root| root.join(relative).exists()) {
                found.push(id.to_string());
            }
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // No bundles to look for, so fall back to what is runnable: the
        // same PATH walk `shutil.which` does on the Python side.
        let apps: [(&str, &[&str]); 7] = [
            ("chrome", &["google-chrome", "google-chrome-stable"]),
            ("chromium", &["chromium", "chromium-browser"]),
            ("brave", &["brave-browser", "brave"]),
            ("edge", &["microsoft-edge", "microsoft-edge-stable"]),
            ("firefox", &["firefox"]),
            ("opera", &["opera"]),
            ("vivaldi", &["vivaldi", "vivaldi-stable"]),
        ];
        let path = std::env::var("PATH").unwrap_or_default();
        let dirs_on_path: Vec<PathBuf> = std::env::split_paths(&path).collect();
        for (id, binaries) in apps {
            let present = binaries
                .iter()
                .any(|bin| dirs_on_path.iter().any(|dir| dir.join(bin).exists()));
            if present {
                found.push(id.to_string());
            }
        }
    }

    found
}

#[tauri::command]
fn start_dragging(window: tauri::Window) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_maximize(window: tauri::Window) -> Result<(), String> {
    if let Ok(is_max) = window.is_maximized() {
        if is_max {
            window.unmaximize().map_err(|e| e.to_string())?;
        } else {
            window.maximize().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn minimize_window(window: tauri::Window) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn close_window(window: tauri::Window) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_progress_bar(window: tauri::Window, progress: Option<f64>) -> Result<(), String> {
    use tauri::window::{ProgressBarState, ProgressBarStatus};
    if let Some(p) = progress {
        let clamped = p.clamp(0.0, 1.0);
        window
            .set_progress_bar(ProgressBarState {
                status: Some(ProgressBarStatus::Normal),
                progress: Some((clamped * 100.0) as u64),
            })
            .map_err(|e| e.to_string())?;
    } else {
        window
            .set_progress_bar(ProgressBarState {
                status: Some(ProgressBarStatus::None),
                progress: None,
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn focus_window(window: tauri::Window) -> Result<(), String> {
    window.set_focus().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    {
        let _ = window.unminimize();
    }
    Ok(())
}

/// Splash-screen "try again": kill any half-started sidecar, respawn it, and
/// re-run the health poll. Success runs the normal boot swap.
#[tauri::command]
fn retry_backend(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    if let Some(mut child) = state.backend_child.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let port = *state.port.lock().unwrap();
    let child = spawn_backend(&app, &state, port, None)?;
    *state.backend_child.lock().unwrap() = Some(child);

    let handle = app.clone();
    let child_ref = state.backend_child.clone();
    tauri::async_runtime::spawn(async move {
        if wait_for_health(port, child_ref, 600).await {
            boot_ready(&handle);
        } else if let Some(splash) = handle.get_webview_window("splash") {
            let _ = splash.emit("backend-error", "Backend failed to start");
        }
    });
    Ok(())
}

#[tauri::command]
fn app_ready(app: AppHandle) {
    reveal_main_window(&app);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    // RunEvent::Exit below stops the sidecar, so this never orphans it.
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = AppState::default();

    let app_data_dir = dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Unstream");
    let saved_settings = load_saved_settings(&app_data_dir);
    let initial_downloads_dir = saved_settings
        .downloads_dir
        .clone()
        .map(PathBuf::from)
        .unwrap_or_else(get_default_downloads_dir);

    // Picked before the builder so the window, the sidecar and the saved copy
    // all agree on one port for the whole run.
    let port = choose_port(saved_settings.port);
    if !cfg!(debug_assertions) && saved_settings.port != Some(port) {
        let mut settings = saved_settings.clone();
        settings.port = Some(port);
        let _ = save_settings(&app_data_dir, &settings);
    }

    *app_state.app_data_dir.lock().unwrap() = app_data_dir;
    *app_state.downloads_dir.lock().unwrap() = initial_downloads_dir;
    *app_state.port.lock().unwrap() = port;

    let app_child_cleanup = app_state.backend_child.clone();
    let initial_settings = saved_settings;

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // Second instance: focus existing window and forward any URL arg.
            // On Windows/Linux the OS spawns a new process for scheme links
            // too, so this is also the deep-link path there — macOS/Linux
            // runtime events arrive via on_open_url in setup() instead.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
                let _ = window.unminimize();
                for arg in args.iter().skip(1) {
                    if handle_incoming_url(app, arg) {
                        break;
                    }
                }
            }
        }))
        // Visibility is ours, not the plugin's: main starts hidden behind the
        // splash and is shown by boot_ready(). Tracking VISIBLE would re-show
        // (and focus) a backend-less window on every second launch. The
        // splash is denylisted — fixed size, always centered.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::all() - StateFlags::VISIBLE)
                .with_denylist(&["splash"])
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(app_state)
        .setup(move |app| {
            let app_handle = app.handle().clone();

            let state = app.state::<AppState>();
            let port = *state.port.lock().unwrap();

            // Start the sidecar first so Python cold-start overlaps with
            // window setup and deep-link registration.
            let child = spawn_backend(&app_handle, &state, port, Some(&initial_settings))
                .expect("Failed to spawn backend process");
            *state.backend_child.lock().unwrap() = Some(child);

            let handle_clone = app_handle.clone();
            let child_ref = state.backend_child.clone();
            tauri::async_runtime::spawn(async move {
                if wait_for_health(port, child_ref, 600).await {
                    boot_ready(&handle_clone);
                } else {
                    eprintln!("[Unstream Desktop] Backend failed to become healthy on port {}", port);
                    if let Some(splash) = handle_clone.get_webview_window("splash") {
                        let _ = splash.emit("backend-error", "Backend failed to start");
                    }
                }
            });

            #[cfg(not(target_os = "macos"))]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
                let _ = window.set_shadow(true);
            }

            // Runtime deep-link events (macOS open-url, and forwarded
            // single-instance links with the plugin's deep-link feature).
            // Boot-time links queue into pending_link via handle_incoming_url.
            {
                let handle = app_handle.clone();
                app_handle.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        handle_incoming_url(&handle, &url.to_string());
                    }
                });
            }
            if let Ok(Some(urls)) = app_handle.deep_link().get_current() {
                for url in urls {
                    handle_incoming_url(&app_handle, &url.to_string());
                }
            }

            // Launch args from a first start (or a second instance whose
            // window wasn't up yet) queue the same way.
            for arg in std::env::args().skip(1) {
                if handle_incoming_url(&app_handle, &arg) {
                    break;
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_downloads_dir,
            set_downloads_dir,
            set_cookies_from_browser,
            set_proxy,
            get_desktop_info,
            list_installed_browsers,
            start_dragging,
            toggle_maximize,
            minimize_window,
            close_window,
            set_progress_bar,
            focus_window,
            retry_backend,
            quit_app,
            app_ready,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(mut child) = app_child_cleanup.lock().unwrap().take() {
                    let pid = child.id();
                    println!("[Unstream Desktop] Stopping backend pid {}", pid);
                    let _ = child.kill();
                    // Give it a moment to flush DBs
                    std::thread::sleep(Duration::from_millis(300));
                    let _ = child.wait();
                }
            }
        });
}
