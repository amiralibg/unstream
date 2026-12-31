import { useEffect, useState } from 'react'
import { RefreshCw, RotateCcw, Users } from 'lucide-react'
import clsx from 'clsx'
import { ConnectionCard, CookiesCard } from './DesktopConnectionSettings'
import { buttonStyle, DesktopPage } from './DesktopPage'
import { SettingsSection } from './SettingsSection'
import { LanguagePicker } from './LanguagePicker'
import { PalettePicker } from './PalettePicker'
import { ThemePicker } from './ThemePicker'
import { AutoplayToggle } from './AutoplayToggle'
import { LyricsToggle } from './LyricsToggle'
import { QualityPicker } from './QualityPicker'
import {
  checkForAppUpdates,
  getDesktopInfo,
  getDownloadsDir,
  downloadAndInstallUpdate,
  relaunchApp,
  openFolder,
  pickDownloadsDir,
  type DesktopInfo,
  type UpdateProgress,
} from '../lib/desktop'
import { useMessages } from '../lib/i18n'

/** Update sizes are tens of megabytes, so MB with one decimal is the unit
 *  that actually moves while a download runs. */
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)

const row = 'min-h-12 justify-between'

function Credit({ href, image, name }: { href: string; image: string; name: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.03] px-2.5 py-1 text-micro font-medium text-ink-300 transition hover:border-lime-flash/40 hover:text-lime-flash"
    >
      <img src={image} alt="" className="size-4 rounded-full object-cover" />
      <span dir="ltr">{name}</span>
    </a>
  )
}

export function DesktopSettingsView({ focusConnection = false }: { focusConnection?: boolean }) {
  const m = useMessages()
  const [downloadsDir, setDownloadsDir] = useState('')
  const [info, setInfo] = useState<DesktopInfo | null>(null)
  const [updateStatus, setUpdateStatus] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [updateReady, setUpdateReady] = useState(false)
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [restarting, setRestarting] = useState(false)
  const [updateAvailable, setUpdateAvailable] = useState<{ version: string; body: string } | null>(
    null,
  )

  useEffect(() => {
    getDownloadsDir().then(setDownloadsDir)
    getDesktopInfo().then(setInfo)
  }, [])

  const handlePickFolder = async () => {
    const picked = await pickDownloadsDir()
    if (picked) setDownloadsDir(picked)
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    setUpdateStatus(null)
    setUpdateAvailable(null)
    setUpdateReady(false)
    try {
      const result = await checkForAppUpdates()
      if (result?.available && result.version) {
        setUpdateStatus(m.settings.updateAvailable(result.version))
        setUpdateAvailable({ version: result.version, body: result.body ?? '' })
      } else {
        setUpdateStatus(m.settings.upToDate)
      }
    } catch {
      setUpdateStatus(null)
    } finally {
      setCheckingUpdate(false)
    }
  }

  const handleInstallUpdate = async () => {
    setInstalling(true)
    setUpdateStatus(null)
    setProgress({ downloaded: 0, total: null, percent: null })
    try {
      const ok = await downloadAndInstallUpdate(setProgress)
      if (ok) {
        setUpdateReady(true)
        setUpdateStatus(m.settings.updateReady)
      } else {
        setUpdateStatus(m.settings.updateFailed)
      }
    } catch {
      setUpdateStatus(m.settings.updateFailed)
    } finally {
      setInstalling(false)
      setProgress(null)
    }
  }

  const handleRelaunch = async () => {
    setRestarting(true)
    try {
      await relaunchApp()
    } catch {
      setRestarting(false)
    }
  }

  return (
    <DesktopPage title={m.desktopNav.settings}>
      <div className="divide-y divide-fg/[0.07]">
        <SettingsSection title={m.desktopNav.audioDefaults}>
          <QualityPicker className={row} />
          <LyricsToggle className={row} />
          <div className="py-2.5">
            <AutoplayToggle className="justify-between" />
            <p className="mt-1 max-w-md text-micro leading-relaxed text-ink-400">
              {m.player.autoplay.hint}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
            <div className="min-w-0">
              <p className="text-mini text-ink-200">{m.settings.downloadsFolder}</p>
              <p dir="ltr" className="mt-0.5 text-start text-micro break-all text-ink-400">
                {downloadsDir || '…'}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => downloadsDir && openFolder(downloadsDir)}
                className={buttonStyle.quiet}
              >
                {m.settings.openInFinder}
              </button>
              <button type="button" onClick={handlePickFolder} className={buttonStyle.quiet}>
                {m.settings.changeFolder}
              </button>
            </div>
          </div>
        </SettingsSection>

        <SettingsSection title={m.desktopNav.appearance}>
          <LanguagePicker className={row} />
          <ThemePicker className={row} />
          <PalettePicker className={row} />
        </SettingsSection>

        <ConnectionCard autoCheck={focusConnection} />

        <CookiesCard />

        <SettingsSection
          title={m.desktopNav.about}
          hint={info?.version ? m.settings.appVersion(info.version) : m.desktopNav.appName}
        >
          <div className="flex flex-wrap items-center gap-3 py-2">
            <button
              type="button"
              onClick={handleCheckUpdate}
              disabled={checkingUpdate}
              className={buttonStyle.quiet}
            >
              <RefreshCw className={clsx('size-3.5', checkingUpdate && 'animate-spin')} />
              {checkingUpdate ? m.settings.checkingUpdates : m.settings.checkUpdates}
            </button>
            {updateStatus && (
              <span role="status" className="text-mini text-ink-300">
                {updateStatus}
              </span>
            )}
          </div>
          {updateReady ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-ctl border border-lime-flash/40 bg-lime-flash/10 p-3.5 animate-fade-up">
              <p className="text-mini font-semibold text-lime-flash">{m.settings.updateReady}</p>
              <button
                type="button"
                onClick={handleRelaunch}
                disabled={restarting}
                className="flex h-8.5 items-center gap-1.5 rounded-ctl bg-lime-flash px-4 text-mini font-bold text-lime-ink transition hover:bg-lime-soft active:scale-95 disabled:opacity-50 shadow-md shadow-lime-flash/20"
              >
                <RotateCcw className={clsx('size-3.5', restarting && 'animate-spin')} />
                <span>{m.settings.restartApp}</span>
              </button>
            </div>
          ) : updateAvailable ? (
            <div className="mt-4 rounded-ctl border border-lime-flash/30 bg-lime-flash/[0.08] p-3.5 animate-fade-up">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-mini text-ink-200">
                  <span className="font-bold text-lime-flash">{m.desktopNav.newVersion} </span>
                  <span className="tabular-nums font-semibold">{updateAvailable.version}</span>
                </p>
                <button
                  type="button"
                  onClick={handleInstallUpdate}
                  disabled={installing}
                  className="flex h-8.5 items-center gap-1.5 rounded-ctl bg-lime-flash px-4 text-mini font-bold text-lime-ink transition hover:bg-lime-soft disabled:opacity-50 shadow-sm"
                >
                  {installing && <RefreshCw className="size-3.5 animate-spin" />}
                  <span>{installing ? m.settings.installing : m.settings.installUpdate}</span>
                </button>
              </div>
              {progress && (
                <div className="mt-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-3 text-micro text-ink-300">
                    <span>{m.settings.downloadingUpdate}</span>
                    <span dir="ltr" className="tabular-nums font-medium text-lime-flash">
                      {progress.percent !== null && `${m.app.num(progress.percent)}% · `}
                      {m.app.num(mb(progress.downloaded))}
                      {progress.total !== null && ` / ${m.app.num(mb(progress.total))}`} MB
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-fg/[0.08]">
                    {/* No content length means no honest percentage, so the
                          bar fills and pulses instead of inventing one. */}
                    <div
                      className={clsx(
                        'h-full rounded-full bg-lime-flash transition-[width] duration-200 ease-out',
                        progress.percent === null && 'animate-pulse',
                      )}
                      style={{ width: `${progress.percent ?? 100}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </SettingsSection>
        <footer className="flex flex-wrap items-center gap-2 py-6 text-mini text-ink-400">
          <span>{m.desktopNav.builtBy}</span>
          <Credit href="https://x.com/_amiralibgi" image="/amirali.jpg" name="amiralibgi" />
          <span>{m.desktopNav.and}</span>
          <Credit href="https://x.com/yazdanctx" image="/yazdan.jpg" name="yazdanctx" />
          <span aria-hidden="true" className="text-ink-700">
            ·
          </span>
          <a
            href="https://github.com/amiralibg/unstream/graphs/contributors"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.03] px-2.5 py-1 text-micro font-medium text-ink-300 transition hover:border-lime-flash/40 hover:text-lime-flash"
          >
            <Users className="size-3.5 text-ink-400" />
            <span>{m.desktopNav.contributors}</span>
          </a>
        </footer>
      </div>
    </DesktopPage>
  )
}
