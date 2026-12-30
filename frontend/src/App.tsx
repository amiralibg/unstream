import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence } from 'motion/react'
import { Download, Link2 as LinkIcon, Search, X } from 'lucide-react'
import clsx from 'clsx'
import signalWaveUrl from './assets/signal.png'
import { BrandEmblem } from './components/BrandEmblem'
import {
  AcousticBurst,
  BpmTapper,
  HeroVinyl,
  StudioModePill,
  useSecretCode,
} from './components/WebEasterEggs'
import { playStudioChord } from './lib/webSynth'
import {
  checkForAppUpdates,
  installUpdateAndRelaunch,
  isDesktop,
  isLocal,
  notifyDownloadComplete,
  setWindowProgress,
} from './lib/desktop'
import {
  apiError,
  getArtist,
  isCanceled,
  isConnectionError,
  isCatalogUrl,
  mergeResults,
  resolveUrl,
  searchCatalog,
  type ArtistDetail,
  type Collection,
  type SearchResult,
} from './lib/api'
import { UrlForm } from './components/UrlForm'
import { DownloadPromo } from './components/DownloadPromo'
import { CollectionView } from './components/CollectionView'
import { CollectionSkeleton } from './components/CollectionSkeleton'
import { SearchResults } from './components/SearchResults'
import { ArtistView } from './components/ArtistView'
import { DownloadsDock } from './components/DownloadsDock'
import { QualityPicker } from './components/QualityPicker'
import { LyricsToggle } from './components/LyricsToggle'
import { LanguagePicker } from './components/LanguagePicker'
import { ThemePicker } from './components/ThemePicker'
import { SettingsSheet } from './components/SettingsSheet'
import { DesktopTitleBar } from './components/DesktopTitleBar'
import { PlayerBar } from './components/PlayerBar'
import { DockedQueueRail } from './components/QueuePanel'
import { PlayerProvider } from './lib/player'
import { DesktopSidebar, type DesktopTab } from './components/DesktopSidebar'

// The four desktop views and the palette are the largest components in the
// tree and none of them exists on the web. Splitting them keeps them out of
// the browser bundle entirely, and on the desktop they load from a local
// server the moment a tab is first opened — which is to say, instantly.
const DesktopCommandPalette = lazy(() =>
  import('./components/DesktopCommandPalette').then((m) => ({ default: m.DesktopCommandPalette })),
)
const Discover = lazy(() => import('./components/Discover'))
const DesktopLibraryView = lazy(() =>
  import('./components/DesktopLibraryView').then((m) => ({ default: m.DesktopLibraryView })),
)
const DesktopDownloadsView = lazy(() =>
  import('./components/DesktopDownloadsView').then((m) => ({ default: m.DesktopDownloadsView })),
)
const DesktopPlaylistsView = lazy(() =>
  import('./components/DesktopPlaylistsView').then((m) => ({ default: m.DesktopPlaylistsView })),
)
const DesktopSettingsView = lazy(() =>
  import('./components/DesktopSettingsView').then((m) => ({ default: m.DesktopSettingsView })),
)
const KaraokeView = lazy(() =>
  import('./components/KaraokeView').then((m) => ({ default: m.KaraokeView })),
)
import { SettingsIcon } from './components/icons'
import { RecentSearches } from './components/RecentSearches'
import { DownloadsProvider, useDownloads } from './lib/downloads'
import { LocaleProvider, useDirectional, useMessages } from './lib/i18n'
import type { Messages } from './lib/locales/en'
import { clearRecentSearches, recentSearches, rememberSearch } from './lib/recent'
import { ToastProvider, useToast } from './lib/toast'

/** What's on screen. A stack, so "back" walks search → artist → album. */
type View =
  | {
      type: 'search'
      query: string
      results: SearchResult[]
      /** Highest page fetched so far; infinite scroll asks for page + 1. */
      page: number
      hasMore: boolean
    }
  | { type: 'artist'; artist: ArtistDetail }
  | { type: 'collection'; url: string; collection: Collection }

/** What the back button says, named by the view it returns *to*. */
const backLabel = (type: View['type'], m: Messages): string =>
  type === 'search' ? m.nav.backToResults : type === 'artist' ? m.nav.backToArtist : m.nav.back

/** Animates its children to and from zero height. `grid-template-rows`
 *  1fr→0fr is the only way to transition to `height: auto`; the inner div does
 *  the clipping. `visibility` is in the transition list on purpose — it keeps
 *  collapsed copy out of the tab order and away from screen readers, but flips
 *  only at the end of the duration, so the content fades rather than vanishing
 *  the instant the collapse starts. */
function Collapsible({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      className={clsx(
        '-mx-4 grid transition-[grid-template-rows,margin] duration-300 ease-out-expo sm:-mx-8',
        open ? '-my-4 grid-rows-[1fr]' : 'my-0 grid-rows-[0fr]',
      )}
    >
      <div
        className={clsx(
          'min-h-0 overflow-hidden px-4 transition-[opacity,visibility] duration-300 ease-out-expo sm:px-8',
          open ? 'opacity-100' : 'invisible opacity-0',
        )}
      >
        <div className="py-4">{children}</div>
      </div>
    </div>
  )
}

const isTypingTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

/** Toasts when a download job flips to finished, wherever the user is.
 *  On desktop it also drives the native dock/taskbar progress bar — the
 *  web shell's DownloadsDock does the same, but the desktop shell never
 *  mounts it, so this is where the desktop's progress lives. */
function DownloadNotifier() {
  const { entries } = useDownloads()
  const { push } = useToast()
  const m = useMessages()
  const finishedState = useRef<Map<string, boolean>>(new Map())

  useEffect(() => {
    if (!isDesktop()) return
    const active = entries.filter((e) => !(e.expired || (e.job?.finished ?? false)))
    if (active.length === 0) {
      void setWindowProgress(null)
      return
    }
    let settled = 0
    let total = 0
    for (const entry of entries) {
      const job = entry.job
      total += job?.total ?? entry.tracks.length
      if (job) {
        settled += job.done + job.failed
        for (const track of job.tracks) {
          if (track.status === 'downloading' || track.status === 'tagging') {
            settled += track.progress
          }
        }
      }
    }
    void setWindowProgress(total > 0 ? Math.min(1, settled / total) : 0)
  }, [entries])

  useEffect(() => {
    for (const entry of entries) {
      const finished = entry.job?.finished ?? false
      const was = finishedState.current.get(entry.jobId)
      if (finished && was === false) {
        const done = entry.job!.done
        const failed = entry.job!.failed
        if (entry.job!.cancelled > 0) {
          push(m.notify.cancelled(entry.name, done), 'info')
        } else if (done > 0 && failed === 0) {
          push(m.notify.ready(entry.name, done), 'success')
          if (isDesktop()) void notifyDownloadComplete(entry.name, m.notify.ready(entry.name, done))
        } else if (done > 0) {
          push(m.notify.partial(entry.name, done, failed), 'info')
          if (isDesktop())
            void notifyDownloadComplete(entry.name, m.notify.partial(entry.name, done, failed))
        } else {
          push(m.notify.failed(entry.name), 'error')
        }
      }
      finishedState.current.set(entry.jobId, finished)
    }
  }, [entries, push, m])

  return null
}

function DesktopIntegrations({ onUrl }: { onUrl: (url: string) => void }) {
  const onUrlRef = useRef(onUrl)
  onUrlRef.current = onUrl
  const { push } = useToast()
  const m = useMessages()
  const pushRef = useRef(push)
  pushRef.current = push
  const mRef = useRef(m)
  mRef.current = m
  const didCheckForUpdates = useRef(false)

  useEffect(() => {
    if (!isDesktop() || didCheckForUpdates.current) return
    didCheckForUpdates.current = true
    // Defer the update check so it never competes with cold launch or first search.
    const timer = setTimeout(() => {
      void checkForAppUpdates().then((result) => {
        if (!result?.available || !result.version) return
        pushRef.current(mRef.current.settings.updateAvailable(result.version), 'info', {
          label: mRef.current.settings.installUpdate,
          onClick: () => {
            void installUpdateAndRelaunch().catch(() => {
              pushRef.current(mRef.current.settings.updateFailed, 'error')
            })
          },
        })
      })
    }, 4000)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!isDesktop()) return
    let unlistenDeep: (() => void) | undefined
    let unlistenDrop: (() => void) | undefined
    let unlistenBackendErr: (() => void) | undefined

    void import('@tauri-apps/api/event').then(({ listen }) => {
      listen<string>('deep-link', (e) => {
        const url = typeof e.payload === 'string' ? e.payload : ''
        if (url) onUrlRef.current(url)
      }).then((fn) => {
        unlistenDeep = fn
      })
      listen<string>('backend-error', (e) => {
        console.error('[Desktop] backend-error:', e.payload)
        pushRef.current(mRef.current.errors.noAnswer, 'error')
      }).then((fn) => {
        unlistenBackendErr = fn
      })
    })

    void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) => {
      try {
        getCurrentWebview()
          .onDragDropEvent((event) => {
            if (event.payload.type === 'drop') {
              const paths = event.payload.paths
              for (const p of paths) {
                if (isCatalogUrl(p)) {
                  onUrlRef.current(p)
                  break
                }
              }
            }
          })
          .then((fn) => {
            unlistenDrop = fn
          })
      } catch {
        // ignore
      }
    })

    return () => {
      unlistenDeep?.()
      unlistenDrop?.()
      unlistenBackendErr?.()
    }
  }, [])

  return null
}

function OfflineBanner() {
  const m = useMessages()
  const [online, setOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  )
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  if (online) return null
  return (
    <div className="sticky top-0 z-30 flex items-center justify-center gap-2 bg-danger px-4 py-2 text-xs font-medium text-white">
      <span className="size-2 animate-pulse rounded-full bg-white" />
      {m.banner.offline}
    </div>
  )
}

function YouTubeDisabledBanner() {
  const m = useMessages()
  const [closed, setClosed] = useState(false)
  const isYouTubeDisabled =
    typeof window !== 'undefined' &&
    (window as unknown as { __UNSTREAM_CONFIG__?: { youtubeDisabled?: boolean } })
      .__UNSTREAM_CONFIG__?.youtubeDisabled === true
  const desktop = isDesktop()

  if (!isYouTubeDisabled || desktop || isLocal() || closed) return null

  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-fg/[0.09] bg-ink-900/95 p-3.5 text-xs text-ink-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] animate-fade-up">
      <div className="flex items-center gap-2.5">
        <span
          className="grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-bold text-black"
          style={{ background: 'var(--signal, var(--color-lime-flash))' }}
        >
          !
        </span>
        <span className="leading-relaxed text-ink-200">{m.banner.youtubeDisabled}</span>
      </div>
      <div className="flex items-center gap-2 shrink-0 ms-auto">
        <a
          href="/download"
          className="rounded-full bg-lime-flash px-3.5 py-1.5 text-xs font-semibold text-lime-ink transition hover:bg-lime-soft active:scale-95"
        >
          {m.banner.getApp}
        </a>
        <button
          type="button"
          onClick={() => setClosed(true)}
          aria-label={m.settings.close}
          className="grid size-7 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.08] hover:text-ink-100"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  )
}

function Shell() {
  const [stack, setStack] = useState<View[]>([])
  const [initialParams] = useState(() => new URLSearchParams(window.location.search))
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [desktopTab, setDesktopTab] = useState<DesktopTab>(() =>
    ['url', 'artist', 'q'].some((key) => initialParams.has(key)) ? 'search' : 'discover',
  )
  const [openPlaylist, setOpenPlaylist] = useState<string | null>(null)
  // Set when a failure sends the person to Settings: the Connection card
  // scrolls into view and runs its test without being asked.
  const [connectionFocus, setConnectionFocus] = useState(false)
  const openConnectionSettings = () => {
    setConnectionFocus(true)
    setDesktopTab('settings')
  }

  const { push } = useToast()
  const queryClient = useQueryClient()
  const [studioMode, setStudioMode] = useState(false)
  const [burstId, setBurstId] = useState(0)

  const pendingRef = useRef<AbortController | null>(null)
  const loadMoreAbortRef = useRef<AbortController | null>(null)
  const nextSignal = () => {
    pendingRef.current?.abort()
    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    pendingRef.current = controller
    return controller.signal
  }
  const cancelPending = useCallback(() => {
    pendingRef.current?.abort()
    pendingRef.current = null
    loadMoreAbortRef.current?.abort()
    loadMoreAbortRef.current = null
  }, [])

  const resolve = useMutation({
    mutationFn: (url: string) => {
      const signal = nextSignal()
      return queryClient.fetchQuery({
        queryKey: ['resolve', url.trim()],
        queryFn: () => resolveUrl(url, signal),
        staleTime: 3 * 60_000,
      })
    },
  })
  const search = useMutation({
    mutationFn: ({ query, page = 0 }: { query: string; page?: number }) => {
      const signal = nextSignal()
      return queryClient.fetchQuery({
        queryKey: ['search', query.trim().toLowerCase(), page],
        queryFn: () => searchCatalog(query, page, signal),
        staleTime: 2 * 60_000,
      })
    },
  })
  const artist = useMutation({
    mutationFn: (id: string) => {
      const signal = nextSignal()
      return queryClient.fetchQuery({
        queryKey: ['artist', id],
        queryFn: () => getArtist(id, signal),
        staleTime: 5 * 60_000,
      })
    },
  })

  const [loadingMore, setLoadingMore] = useState(false)
  const loadingMoreRef = useRef(false)

  const [focusPulse, setFocusPulse] = useState(0)
  const [recent, setRecent] = useState(recentSearches)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [karaokeOpen, setKaraokeOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)

  const m = useMessages()
  const desktopMode = isDesktop()
  const { Back, Forward, backNudge, forwardNudge } = useDirectional()

  const [sharedArrival, setSharedArrival] = useState<
    null | { kind: 'url' | 'artist' } | { kind: 'q'; query: string }
  >(null)

  const leaveSharedArrival = () => {
    setSharedArrival(null)
    setStack([])
    resetErrors()
  }

  const wantsFocusRef = useRef(false)
  useEffect(() => {
    if (sharedArrival || !wantsFocusRef.current) return
    wantsFocusRef.current = false
    inputRef.current?.focus()
  }, [sharedArrival])

  const resetErrors = () => {
    resolve.reset()
    search.reset()
    artist.reset()
  }

  const openCollection = (url: string, pushView: boolean) => {
    resolve.mutate(url, {
      onSuccess: (collection) => {
        const view: View = { type: 'collection', url, collection }
        setStack((s) => (pushView ? [...s, view] : [view]))
      },
    })
  }

  const handleSubmit = (input: string) => {
    resetErrors()
    setSharedArrival(null)
    setRecent(rememberSearch(input))
    if (desktopMode) setDesktopTab('search')
    if (!desktopMode && /^(unstream|gole yakh|گل یخ|vinyl|گرامافون|کاست)$/i.test(input.trim())) {
      playStudioChord()
      setBurstId((n) => n + 1)
    }

    if (isCatalogUrl(input)) {
      openCollection(input, false)
    } else {
      search.mutate(
        { query: input },
        {
          onSuccess: (page) =>
            setStack([
              {
                type: 'search',
                query: input,
                results: page.results,
                page: page.page,
                hasMore: page.has_more,
              },
            ]),
        },
      )
    }
  }

  const handlePick = (result: SearchResult) => {
    resetErrors()
    if (result.kind === 'artist' && result.source === 'deezer') {
      artist.mutate(result.id, {
        onSuccess: (data) => setStack((s) => [...s, { type: 'artist', artist: data }]),
      })
    } else {
      openCollection(result.url, true)
    }
  }

  const goBack = useCallback(() => setStack((s) => s.slice(0, -1)), [])

  const openCollectionRef = useRef(openCollection)
  openCollectionRef.current = openCollection
  const stackRef = useRef(stack)
  stackRef.current = stack
  const goBackRef = useRef(goBack)
  goBackRef.current = goBack
  const pushRef = useRef(push)
  pushRef.current = push
  const busyRef = useRef(false)
  const mRef = useRef(m)
  mRef.current = m

  const loadMore = useCallback(async () => {
    const top = stackRef.current.at(-1)
    if (top?.type !== 'search' || !top.hasMore || loadingMoreRef.current) return

    loadingMoreRef.current = true
    setLoadingMore(true)
    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    loadMoreAbortRef.current = controller
    try {
      const next = await searchCatalog(top.query, top.page + 1, controller.signal)
      setStack((s) => {
        const current = s.at(-1)
        if (current?.type !== 'search' || current.query !== top.query) return s
        return [
          ...s.slice(0, -1),
          {
            ...current,
            results: mergeResults(current.results, next.results),
            page: next.page,
            hasMore: next.has_more,
          },
        ]
      })
    } catch (err) {
      if (!isCanceled(err)) pushRef.current(apiError(err, mRef.current), 'error')
    } finally {
      loadingMoreRef.current = false
      setLoadingMore(false)
    }
  }, [])

  const bootstrapped = useRef(false)
  useEffect(() => {
    if (bootstrapped.current) return
    bootstrapped.current = true
    const url = initialParams.get('url')
    const artistId = initialParams.get('artist')
    const q = initialParams.get('q')
    if (url && isCatalogUrl(url)) {
      setSharedArrival({ kind: 'url' })
      openCollection(url, false)
    } else if (artistId) {
      setSharedArrival({ kind: 'artist' })
      artist.mutate(artistId, {
        onSuccess: (data) => setStack([{ type: 'artist', artist: data }]),
      })
    } else if (q) {
      setSharedArrival({ kind: 'q', query: q })
      search.mutate(
        { query: q },
        {
          onSuccess: (page) =>
            setStack([
              {
                type: 'search',
                query: q,
                results: page.results,
                page: page.page,
                hasMore: page.has_more,
              },
            ]),
        },
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const focusSearch = (select = false) => {
      if (desktopMode) setDesktopTab('search')
      setFocusPulse((p) => p + 1)
      if (!inputRef.current) {
        wantsFocusRef.current = true
        setSharedArrival(null)
        return
      }
      inputRef.current.focus()
      if (select) inputRef.current.select()
    }

    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target)) return
      const text = e.clipboardData?.getData('text')?.trim()
      if (text && isCatalogUrl(text)) {
        e.preventDefault()
        setSharedArrival(null)
        setRecent(rememberSearch(text))
        if (desktopMode) setDesktopTab('search')
        pushRef.current(mRef.current.notify.linkDetected, 'info')
        openCollectionRef.current(text, false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (desktopMode && (e.metaKey || e.altKey) && !e.shiftKey && !e.ctrlKey) {
        if (e.key === '1') {
          e.preventDefault()
          setDesktopTab('search')
          return
        } else if (e.key === '2') {
          e.preventDefault()
          setDesktopTab('downloads')
          return
        } else if (e.key === '3') {
          e.preventDefault()
          setDesktopTab('library')
          return
        } else if (e.key === '4') {
          e.preventDefault()
          setDesktopTab('playlists')
          return
        } else if (e.key === '6') {
          e.preventDefault()
          setDesktopTab('discover')
          return
        } else if (e.key === '5') {
          e.preventDefault()
          setDesktopTab('settings')
          return
        }
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        // Desktop gets the command palette — typing there searches directly,
        // so it replaces the focus-search shortcut. Web keeps the old path.
        if (desktopMode) {
          setPaletteOpen(true)
        } else {
          focusSearch(true)
        }
        return
      }
      if (e.key === 'Escape') {
        if (busyRef.current) {
          cancelPending()
          return
        }
        if (isTypingTarget(e.target)) {
          ;(e.target as HTMLElement).blur()
          return
        }
        goBackRef.current()
        return
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault()
        focusSearch(false)
      }
    }
    document.addEventListener('paste', onPaste)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('paste', onPaste)
      window.removeEventListener('keydown', onKey)
    }
  }, [cancelPending, desktopMode])

  const busy = resolve.isPending || search.isPending || artist.isPending
  busyRef.current = busy
  const error = [resolve.error, search.error, artist.error].find((e) => e && !isCanceled(e)) ?? null
  const view = stack.at(-1)
  const previous = stack.at(-2)
  const landing = stack.length === 0 && !busy && !error

  const goHome = () => {
    setStack([])
    setSharedArrival(null)
    resetErrors()
    if (desktopMode) setDesktopTab('search')
  }

  const viewKey = !view
    ? 'home'
    : view.type === 'collection'
      ? `collection:${view.url}`
      : view.type === 'artist'
        ? `artist:${view.artist.id}`
        : `search:${view.query}`

  const handleDesktopUrl = useCallback(
    (url: string) => {
      if (!isCatalogUrl(url)) return
      setSharedArrival(null)
      setRecent(rememberSearch(url))
      if (desktopMode) setDesktopTab('search')
      push(m.notify.linkDetected, 'info')
      openCollection(url, false)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [push, m, desktopMode],
  )

  const toggleStudio = useCallback(() => {
    const next = !studioMode
    setStudioMode(next)
    if (next) {
      setBurstId((n) => n + 1)
      push(m.easter.studioUnlocked, 'success')
    } else {
      push(m.easter.studioOff, 'info')
    }
  }, [studioMode, m.easter.studioOff, m.easter.studioUnlocked, push])

  const handleSecretTrigger = useCallback(
    (source: 'konami' | 'word') => {
      if (desktopMode) return
      setStudioMode(true)
      setBurstId((n) => n + 1)
      push(source === 'konami' ? m.easter.konamiUnlocked : m.easter.studioUnlocked, 'success')
    },
    [desktopMode, m.easter.konamiUnlocked, m.easter.studioUnlocked, push],
  )

  useSecretCode(handleSecretTrigger)

  // ==========================================
  // DESKTOP APP SHELL (Sidebar + Views)
  // ==========================================
  if (desktopMode) {
    return (
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-shell text-ink-100 select-none">
        <DesktopIntegrations onUrl={handleDesktopUrl} />
        <DesktopTitleBar onOpenPalette={() => setPaletteOpen(true)} />
        <OfflineBanner />

        <PlayerProvider>
          <div className="flex flex-1 min-h-0 overflow-hidden max-sm:contents">
            {/* Native Desktop Sidebar */}
            <DesktopSidebar
              activeTab={desktopTab}
              onSelectTab={(tab) => {
                setConnectionFocus(false)
                setDesktopTab(tab)
              }}
              activePlaylist={openPlaylist}
              onOpenPlaylist={(id) => {
                setOpenPlaylist(id)
                setDesktopTab('playlists')
              }}
              recent={recent}
              onPickRecent={handleSubmit}
            />

            <div className="desktop-content flex-1 min-h-0 min-w-0 overflow-hidden bg-panel sm:rounded-[22px] sm:me-2 sm:mb-2">
              <Suspense fallback={<div className="h-full bg-panel" />}>
                {desktopTab === 'discover' ? (
                  <Discover onOpen={handleSubmit} onSearch={() => setDesktopTab('search')} />
                ) : desktopTab === 'downloads' ? (
                  <DesktopDownloadsView
                    onGoToSearch={() => setDesktopTab('search')}
                    onOpenSettings={openConnectionSettings}
                  />
                ) : desktopTab === 'library' ? (
                  <DesktopLibraryView />
                ) : desktopTab === 'playlists' ? (
                  <DesktopPlaylistsView selectedId={openPlaylist} onSelect={setOpenPlaylist} />
                ) : desktopTab === 'settings' ? (
                  <DesktopSettingsView focusConnection={connectionFocus} />
                ) : (
                  <div className="flex h-full flex-col overflow-y-auto bg-[radial-gradient(ellipse_at_50%_-15%,color-mix(in_oklab,var(--color-lime-flash)_6.5%,transparent),transparent_48%)] px-6 sm:px-8 pb-8 pt-6">
                    <main className="mx-auto w-full max-w-5xl flex-1">
                      {sharedArrival ? (
                        <section className="pt-6 pb-8">
                          <div className="animate-fade-up rounded-panel border border-lime-flash/25 bg-lime-flash/[0.06] p-4 sm:p-5">
                            <p className="flex items-center gap-2 text-micro font-semibold text-lime-flash">
                              <LinkIcon className="size-3.5" />
                              {m.shared.badge}
                            </p>
                            <h1 className="mt-2 font-display text-2xl font-bold text-balance">
                              {error
                                ? m.shared.titleError
                                : sharedArrival.kind === 'q'
                                  ? m.shared.titleQuery
                                  : busy
                                    ? m.shared.titleBusy
                                    : m.shared.titleDefault}
                            </h1>
                            <p className="mt-2 text-mini text-ink-300">
                              {error ? (
                                m.shared.bodyError
                              ) : sharedArrival.kind === 'q' ? (
                                <>
                                  {m.shared.queryBefore}{' '}
                                  <span className="text-lime-flash" dir="auto">
                                    {m.app.quote(sharedArrival.query)}
                                  </span>{' '}
                                  {m.shared.queryAfter}
                                </>
                              ) : (
                                m.shared.bodyDefault
                              )}
                            </p>
                            <button
                              onClick={leaveSharedArrival}
                              className="group mt-4 flex items-center gap-1.5 rounded-btn border border-ink-600 px-3.5 py-2 text-mini font-medium text-ink-100 transition duration-200 hover:border-ink-400 active:scale-[0.98]"
                            >
                              <Search className="size-3.5" />
                              {m.shared.searchElse}
                              <Forward
                                className={clsx(
                                  'size-3.5 transition-transform duration-200',
                                  forwardNudge,
                                )}
                              />
                            </button>
                          </div>
                          {error && (
                            <div
                              role="alert"
                              className="mt-4 flex animate-fade-up flex-wrap items-center justify-between gap-3 rounded-btn border border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger"
                            >
                              <span className="min-w-0 flex-1">{apiError(error, m)}</span>
                              {isConnectionError(error) && (
                                <button
                                  type="button"
                                  onClick={openConnectionSettings}
                                  className="h-8 shrink-0 rounded-ctl border border-danger/30 px-3 text-mini font-semibold text-ink-100 transition hover:bg-danger/15 active:scale-95"
                                >
                                  {m.errors.checkConnection}
                                </button>
                              )}
                            </div>
                          )}
                        </section>
                      ) : (
                        <section
                          className={clsx(
                            'mx-auto w-full transition-[padding] duration-300 ease-out-expo',
                            landing ? 'max-w-3xl pt-10 pb-8' : 'pt-1 pb-6',
                          )}
                        >
                          <Collapsible open={landing}>
                            <div className="mb-6 text-center">
                              <h1 className="font-display text-3xl font-bold tracking-tight text-balance text-ink-100 sm:text-4xl">
                                {m.desktopNav.search}
                              </h1>
                            </div>
                          </Collapsible>

                          <UrlForm
                            className="animate-fade-up shadow-[0_14px_45px_rgba(0,0,0,0.28)]"
                            loading={busy}
                            onSubmit={handleSubmit}
                            onCancel={cancelPending}
                            inputRef={inputRef}
                            focusPulse={focusPulse}
                          />

                          <Collapsible open={landing}>
                            <div className="mt-5 flex justify-center">
                              <RecentSearches
                                items={recent}
                                onPick={handleSubmit}
                                onClear={() => setRecent(clearRecentSearches())}
                              />
                            </div>
                          </Collapsible>

                          {error && (
                            <div
                              role="alert"
                              className="mt-4 flex animate-fade-up flex-wrap items-center justify-between gap-3 rounded-btn border border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger"
                            >
                              <span className="min-w-0 flex-1">{apiError(error, m)}</span>
                              {isConnectionError(error) && (
                                <button
                                  type="button"
                                  onClick={openConnectionSettings}
                                  className="h-8 shrink-0 rounded-ctl border border-danger/30 px-3 text-mini font-semibold text-ink-100 transition hover:bg-danger/15 active:scale-95"
                                >
                                  {m.errors.checkConnection}
                                </button>
                              )}
                            </div>
                          )}
                        </section>
                      )}

                      {busy && <CollectionSkeleton />}
                      {!busy && view && (
                        <div key={viewKey} className="animate-fade-up pb-10">
                          {previous && (
                            <button
                              onClick={goBack}
                              className="group mb-3 flex items-center gap-1.5 rounded-ctl px-2.5 py-1.5 text-mini font-medium text-ink-300 transition hover:bg-ink-800 hover:text-ink-100 active:scale-[0.98]"
                            >
                              <Back
                                className={clsx(
                                  'size-4 transition-transform duration-200',
                                  backNudge,
                                )}
                              />
                              {backLabel(previous.type, m)}
                            </button>
                          )}
                          {view.type === 'search' && (
                            <SearchResults
                              query={view.query}
                              results={view.results}
                              hasMore={view.hasMore}
                              loadingMore={loadingMore}
                              onLoadMore={loadMore}
                              onPick={handlePick}
                            />
                          )}
                          {view.type === 'artist' && (
                            <ArtistView artist={view.artist} onPick={handlePick} />
                          )}
                          {view.type === 'collection' && (
                            <CollectionView
                              key={view.url}
                              url={view.url}
                              collection={view.collection}
                            />
                          )}
                        </div>
                      )}
                    </main>
                  </div>
                )}
              </Suspense>
            </div>

            <AnimatePresence initial={false}>
              {queueOpen && <DockedQueueRail onClose={() => setQueueOpen(false)} />}
            </AnimatePresence>
          </div>

          {paletteOpen && (
            <Suspense fallback={null}>
              <DesktopCommandPalette
                onClose={() => setPaletteOpen(false)}
                onSelectTab={(tab) => setDesktopTab(tab)}
                onSubmit={(input) => handleSubmit(input)}
                recent={recent}
              />
            </Suspense>
          )}
          <PlayerBar
            onExpand={() => setKaraokeOpen(true)}
            queueOpen={queueOpen}
            onQueueChange={setQueueOpen}
          />
          <AnimatePresence>
            {karaokeOpen && (
              <Suspense fallback={null}>
                <KaraokeView onClose={() => setKaraokeOpen(false)} />
              </Suspense>
            )}
          </AnimatePresence>
          <DownloadNotifier />
        </PlayerProvider>
      </div>
    )
  }

  // ==========================================
  // WEB SITE / BROWSER SHELL (Desktop-matched)
  // ==========================================
  return (
    <div className="safe-x relative flex h-screen flex-col overflow-hidden bg-ink-950 text-ink-100">
      <OfflineBanner />

      <div className="relative flex-1 min-h-0 overflow-y-auto flex flex-col justify-between">
        {/* Subtle architectural dithered acoustic wave matching Desktop Discover */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[380px] overflow-hidden"
        >
          {studioMode && (
            <div
              className="absolute -top-36 left-1/2 h-[340px] w-[min(86vw,48rem)] -translate-x-1/2 rounded-full blur-3xl transition-opacity duration-700"
              style={{
                background:
                  'radial-gradient(ellipse at top, color-mix(in srgb, var(--signal, var(--color-lime-flash)) 10%, transparent), transparent 68%)',
              }}
            />
          )}
          <div
            className="absolute top-14 left-1/2 h-[210px] w-[min(94vw,52rem)] -translate-x-1/2 transition-opacity duration-700"
            style={{
              opacity: studioMode ? 0.24 : 0.1,
              background: studioMode ? 'var(--signal, var(--color-lime-flash))' : 'var(--color-fg)',
              WebkitMaskImage: `url(${signalWaveUrl})`,
              maskImage: `url(${signalWaveUrl})`,
              WebkitMaskRepeat: 'no-repeat',
              maskRepeat: 'no-repeat',
              WebkitMaskPosition: 'center',
              maskPosition: 'center',
              WebkitMaskSize: 'contain',
              maskSize: 'contain',
            }}
          />
        </div>

        <div className="relative z-10">
          {/* Floating Matte Pill Navbar */}
          <header className="mx-auto w-full max-w-4xl px-4 pt-[calc(1rem+var(--safe-top))] sm:px-5 sm:pt-[calc(1.35rem+var(--safe-top))] select-none">
            <div className="flex items-center gap-2 rounded-full border border-fg/[0.09] bg-ink-900/90 p-1.5 ps-2 pe-2 shadow-[0_8px_24px_color-mix(in_oklab,var(--color-shade)_22%,transparent),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl">
              <div className="flex items-center gap-2.5">
                <BrandEmblem
                  studioMode={studioMode}
                  onToggleStudio={toggleStudio}
                  className="cursor-pointer hover:scale-105 active:scale-95"
                />
                <button
                  type="button"
                  onClick={goHome}
                  disabled={landing}
                  aria-label={m.app.home}
                  className="rounded-full pe-1 font-display text-[16px] font-semibold tracking-tight text-ink-100 transition hover:text-ink-200 disabled:cursor-default"
                >
                  {m.app.name}
                </button>
              </div>

              <div className="ms-auto hidden items-center gap-1.5 md:flex">
                <LyricsToggle compact />
                <QualityPicker compact />
                <LanguagePicker compact />
                <ThemePicker compact />
                {!isLocal() && (
                  <a
                    href="/download"
                    className="ms-1 inline-flex items-center gap-1.5 rounded-full bg-lime-flash px-3.5 py-1.5 text-micro font-semibold text-lime-ink transition hover:bg-lime-soft active:scale-95"
                  >
                    <Download className="size-3.5" strokeWidth={2.25} />
                    <span>{m.download.eyebrow}</span>
                  </a>
                )}
              </div>

              <div className="ms-auto flex items-center gap-1.5 md:hidden">
                {!isLocal() && (
                  <a
                    href="/download"
                    aria-label={m.banner.getApp}
                    className="inline-flex items-center gap-1 rounded-full bg-lime-flash px-3 py-1.5 text-micro font-semibold text-lime-ink transition active:scale-95"
                  >
                    <Download className="size-3.5" strokeWidth={2.25} />
                    <span className="hidden xs:inline">{m.download.eyebrow}</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  aria-label={m.settings.open}
                  aria-haspopup="dialog"
                  className="tap-target grid size-8.5 shrink-0 place-items-center rounded-full border border-fg/[0.1] bg-fg/[0.05] text-ink-200 transition duration-200 hover:bg-fg/[0.1] hover:text-ink-100 active:scale-90"
                >
                  <SettingsIcon className="size-4.5" />
                </button>
              </div>
            </div>
          </header>

          {settingsOpen && <SettingsSheet onClose={() => setSettingsOpen(false)} />}

          <main className="mx-auto w-full max-w-3xl flex-1 px-5 pb-24">
            {sharedArrival ? (
              <section className="pt-10 pb-8">
                <div className="animate-fade-up rounded-[24px] border border-fg/[0.09] bg-ink-900/95 p-5 shadow-[0_12px_34px_color-mix(in_oklab,var(--color-shade)_22%,transparent),inset_0_1px_0_rgba(255,255,255,0.06)] sm:p-6">
                  <p
                    className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.1] bg-fg/[0.05] px-2.5 py-0.5 text-micro font-semibold"
                    style={{ color: 'var(--signal, var(--color-lime-flash))' }}
                  >
                    <LinkIcon className="size-3" />
                    {m.shared.badge}
                  </p>
                  <h1 className="mt-3 font-display text-2xl font-bold text-balance">
                    {error
                      ? m.shared.titleError
                      : sharedArrival.kind === 'q'
                        ? m.shared.titleQuery
                        : busy
                          ? m.shared.titleBusy
                          : m.shared.titleDefault}
                  </h1>
                  <p className="mt-2 text-mini text-ink-300">
                    {error ? (
                      m.shared.bodyError
                    ) : sharedArrival.kind === 'q' ? (
                      <>
                        {m.shared.queryBefore}{' '}
                        <span
                          className="font-semibold"
                          style={{ color: 'var(--signal, var(--color-lime-flash))' }}
                          dir="auto"
                        >
                          {m.app.quote(sharedArrival.query)}
                        </span>{' '}
                        {m.shared.queryAfter}
                      </>
                    ) : (
                      m.shared.bodyDefault
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={leaveSharedArrival}
                    className="group mt-4 inline-flex items-center gap-1.5 rounded-full border border-fg/[0.14] bg-fg/[0.05] px-4 py-2 text-mini font-medium text-ink-100 transition duration-200 hover:bg-fg/[0.1] active:scale-[0.98]"
                  >
                    <Search className="size-3.5" />
                    {m.shared.searchElse}
                    <Forward
                      className={clsx('size-3.5 transition-transform duration-200', forwardNudge)}
                    />
                  </button>
                </div>
                {error && (
                  <p
                    role="alert"
                    className="mt-4 animate-fade-up rounded-[18px] border border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger"
                  >
                    {apiError(error, m)}
                  </p>
                )}
              </section>
            ) : (
              <section
                className={clsx(
                  'transition-[padding] duration-300 ease-out-expo',
                  landing ? 'pt-8 pb-6 sm:pt-12 sm:pb-8' : 'pt-4 pb-3',
                )}
              >
                <YouTubeDisabledBanner />
                <Collapsible open={landing}>
                  <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="inline-flex animate-fade-up items-center gap-2 rounded-full border border-fg/[0.1] bg-fg/[0.04] px-3 py-1 text-micro font-medium text-ink-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
                        <span
                          className="size-1.5 rounded-full animate-pulse"
                          style={{
                            background: 'var(--signal, var(--color-lime-flash))',
                            boxShadow:
                              '0 0 8px color-mix(in srgb, var(--signal, var(--color-lime-flash)) 75%, transparent)',
                          }}
                        />
                        <span>{m.easter.heroBadge}</span>
                      </div>

                      <h1 className="mt-4 animate-fade-up font-display text-[clamp(2.35rem,6.8vw,4.1rem)] leading-[1.12] font-bold tracking-tight text-balance text-ink-100 [animation-delay:60ms]">
                        {m.hero.titleLine1}
                        <br />
                        <span className="text-ink-300">{m.hero.titleLine2}</span>
                      </h1>

                      <p className="mt-5 max-w-md animate-fade-up text-body leading-relaxed text-ink-300 [animation-delay:110ms]">
                        {m.hero.blurb}
                      </p>
                    </div>

                    {/* Interactive Crate-Digger Matte Vinyl Disc */}
                    <div className="hidden shrink-0 animate-fade-up md:flex [animation-delay:150ms]">
                      <HeroVinyl studioMode={studioMode} onPickRecord={(q) => handleSubmit(q)} />
                    </div>
                  </div>
                </Collapsible>

                <UrlForm
                  className={clsx(
                    'animate-fade-up transition-[margin] duration-300 ease-out-expo [animation-delay:180ms]',
                    landing && 'mt-8',
                  )}
                  loading={busy}
                  onSubmit={handleSubmit}
                  onCancel={cancelPending}
                  inputRef={inputRef}
                  focusPulse={focusPulse}
                />

                <Collapsible open={landing}>
                  <p className="mt-3.5 pb-1 animate-fade-up text-mini text-ink-400 [animation-delay:220ms]">
                    {m.hero.shortcutBefore}{' '}
                    <kbd className="rounded-md border border-fg/[0.12] bg-fg/[0.05] px-1.5 py-0.5 font-mono text-micro text-ink-200">
                      /
                    </kbd>{' '}
                    {m.hero.shortcutAfter}
                  </p>
                  <RecentSearches
                    items={recent}
                    onPick={handleSubmit}
                    onClear={() => setRecent(clearRecentSearches())}
                  />
                </Collapsible>

                {error && (
                  <p
                    role="alert"
                    className="mt-4 animate-fade-up rounded-[18px] border border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger"
                  >
                    {apiError(error, m)}
                  </p>
                )}
              </section>
            )}

            {landing && !isLocal() && <DownloadPromo />}

            {busy && <CollectionSkeleton />}
            {!busy && view && (
              <div key={viewKey} className="animate-fade-up">
                {previous && (
                  <button
                    type="button"
                    onClick={goBack}
                    className="group mb-3 inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.04] px-3 py-1.5 text-mini font-medium text-ink-300 transition hover:bg-fg/[0.09] hover:text-ink-100 active:scale-[0.98]"
                  >
                    <Back className={clsx('size-4 transition-transform duration-200', backNudge)} />
                    {backLabel(previous.type, m)}
                  </button>
                )}
                {view.type === 'search' && (
                  <SearchResults
                    query={view.query}
                    results={view.results}
                    hasMore={view.hasMore}
                    loadingMore={loadingMore}
                    onLoadMore={loadMore}
                    onPick={handlePick}
                  />
                )}
                {view.type === 'artist' && <ArtistView artist={view.artist} onPick={handlePick} />}
                {view.type === 'collection' && (
                  <CollectionView key={view.url} url={view.url} collection={view.collection} />
                )}
              </div>
            )}
          </main>

          <footer className="mx-auto w-full max-w-3xl px-5 py-6 shrink-0 border-t border-fg/[0.06]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                dir="ltr"
                className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-xs text-ink-400"
              >
                <span>Built by</span>
                <a
                  href="https://x.com/_amiralibgi"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.03] px-2.5 py-1 font-medium text-ink-200 transition hover:border-fg/[0.18] hover:bg-fg/[0.08] hover:text-ink-100"
                >
                  <img
                    src="/amirali.jpg"
                    alt=""
                    loading="lazy"
                    className="size-4 rounded-full object-cover"
                  />
                  amiralibgi
                </a>
                <span>&amp;</span>
                <a
                  href="https://x.com/yazdanctx"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.03] px-2.5 py-1 font-medium text-ink-200 transition hover:border-fg/[0.18] hover:bg-fg/[0.08] hover:text-ink-100"
                >
                  <img
                    src="/yazdan.jpg"
                    alt=""
                    loading="lazy"
                    className="size-4 rounded-full object-cover"
                  />
                  yazdanctx
                </a>
                <span aria-hidden="true" className="text-ink-600">
                  ·
                </span>
                <a
                  href="https://github.com/amiralibg/unstream/graphs/contributors"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-ink-300 transition hover:text-ink-100"
                >
                  Contributors
                </a>
              </div>

              <BpmTapper />
            </div>
          </footer>
        </div>
      </div>

      <AcousticBurst burstId={burstId} />
      <StudioModePill active={studioMode} onClose={() => setStudioMode(false)} />
      <DownloadNotifier />
      <DownloadsDock />
    </div>
  )
}

export default function App() {
  return (
    <LocaleProvider>
      <ToastProvider>
        <DownloadsProvider>
          <Shell />
        </DownloadsProvider>
      </ToastProvider>
    </LocaleProvider>
  )
}
