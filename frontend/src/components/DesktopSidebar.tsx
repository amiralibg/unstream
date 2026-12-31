import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { motion, useReducedMotion } from 'motion/react'
import {
  ArrowDownToLine,
  AudioLines,
  Clock,
  FolderOpen,
  Library,
  ListMusic,
  LoaderCircle,
  Orbit,
  Search,
  Settings,
  TriangleAlert,
} from 'lucide-react'
import clsx from 'clsx'
import {
  getBackendDesktopConfig,
  getDesktopInfo,
  getDownloadsDir,
  isMacOS,
  openFolder,
  type DesktopInfo,
} from '../lib/desktop'
import { useDownloads } from '../lib/downloads'
import { faNumerals, useMessages, useStartAlign } from '../lib/i18n'
import { SPRING_SNAPPY } from '../lib/motion'
import { usePlaylists } from '../lib/playlists'
import type { RecentSearch } from '../lib/recent'
import { PlaylistCover } from './Artwork'

/** In the order the sidebar lists them, which is what ⌘1 to ⌘6 count. */
export const DESKTOP_TABS = [
  'discover',
  'search',
  'downloads',
  'library',
  'playlists',
  'settings',
] as const
export type DesktopTab = (typeof DESKTOP_TABS)[number]

interface DesktopSidebarProps {
  activeTab: DesktopTab
  onSelectTab: (tab: DesktopTab) => void
  /** The playlist open in the Playlists tab, highlighted in the list here. */
  activePlaylist?: string | null
  onOpenPlaylist?: (id: string) => void
  recent?: RecentSearch[]
  onPickRecent?: (query: string) => void
  /** Opens the connection settings with their test running. */
  onFixConnection: () => void
}

export function DesktopSidebar({
  activeTab,
  onSelectTab,
  activePlaylist,
  onOpenPlaylist,
  recent = [],
  onPickRecent,
  onFixConnection,
}: DesktopSidebarProps) {
  const m = useMessages()
  const reduced = useReducedMotion()
  const startAlign = useStartAlign()
  const { data: playlists } = usePlaylists()
  const { activeCount, entries } = useDownloads()
  const { data: config } = useQuery({
    queryKey: ['desktop-config'],
    queryFn: getBackendDesktopConfig,
    // Learned a few seconds after launch, and again whenever the VPN moves.
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    staleTime: 5_000,
  })
  const youtubeRefused = config?.youtube_refused === true
  const [downloadsDir, setDownloadsDir] = useState<string>('')
  const [info, setInfo] = useState<DesktopInfo | null>(null)
  const isMac = isMacOS()

  useEffect(() => {
    getDownloadsDir().then(setDownloadsDir)
    getDesktopInfo().then(setInfo)
  }, [])

  const handleOpenFolder = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (downloadsDir) openFolder(downloadsDir)
  }

  const displayPath = downloadsDir
    ? downloadsDir.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Z]:\\Users\\[^\\]+/, '~')
    : '~/Music/Unstream'

  const navItems = [
    {
      id: 'discover',
      label: m.desktopNav.discover,
      icon: Orbit,
      shortcut: isMac ? '⌘1' : 'Alt+1',
    },
    {
      id: 'search',
      label: m.desktopNav.search,
      icon: Search,
      shortcut: isMac ? '⌘2' : 'Alt+2',
    },
    {
      id: 'downloads',
      label: m.desktopNav.downloads,
      icon: ArrowDownToLine,
      shortcut: isMac ? '⌘3' : 'Alt+3',
    },
    {
      id: 'library',
      label: m.desktopNav.library,
      icon: Library,
      shortcut: isMac ? '⌘4' : 'Alt+4',
    },
    {
      id: 'playlists',
      label: m.desktopNav.playlists,
      icon: ListMusic,
      shortcut: isMac ? '⌘5' : 'Alt+5',
    },
    {
      id: 'settings',
      label: m.desktopNav.settings,
      icon: Settings,
      shortcut: isMac ? '⌘6' : 'Alt+6',
    },
  ] as const

  const sidebarRecents = recent.slice(0, 4)

  return (
    <aside
      className="flex shrink-0 select-none flex-col bg-shell text-ink-300 max-sm:order-last max-sm:pb-[env(safe-area-inset-bottom)] sm:h-full sm:w-16 sm:overflow-y-auto min-[56.25rem]:w-[14rem]"
      data-no-drag
    >
      <button
        type="button"
        onClick={() => onSelectTab('discover')}
        title={`${m.app.name} · v${m.app.num(info?.version || __APP_VERSION__)}`}
        aria-label={`${m.app.name} · ${m.desktopNav.discover}`}
        className="group hidden h-16 shrink-0 items-center justify-center gap-2.5 sm:flex min-[56.25rem]:justify-start min-[56.25rem]:px-5"
      >
        <AudioLines
          className="size-7 text-lime-flash transition group-active:scale-90"
          strokeWidth={2.6}
        />
        <span className="hidden truncate font-display text-lg font-bold tracking-tight text-ink-100 min-[56.25rem]:block">
          {m.app.name}
        </span>
      </button>

      {/* Main Navigation */}
      <nav
        className="grid shrink-0 grid-cols-6 gap-0.5 p-1 sm:grid-cols-1 sm:px-2 sm:pb-5 min-[56.25rem]:px-3"
        aria-label={m.desktopNav.navigationLabel}
      >
        {navItems.map(({ id, label, icon: Icon, shortcut }) => {
          const active = activeTab === id
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={active ? 'page' : undefined}
              aria-label={
                id === 'downloads' && activeCount
                  ? `${label} · ${m.desktopNav.activeDownloads(activeCount)}`
                  : label
              }
              title={`${label} (${shortcut})`}
              className={clsx(
                'group relative flex h-11 w-full items-center justify-center gap-3 rounded-btn text-mini font-medium transition-colors min-[56.25rem]:h-10 min-[56.25rem]:px-3',
                active ? 'text-ink-100' : 'text-ink-300 hover:bg-fg/[0.045] hover:text-ink-100',
              )}
            >
              {active && (
                <motion.span
                  layoutId="sidebar-active-pill"
                  transition={reduced ? { duration: 0.12 } : SPRING_SNAPPY}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-btn bg-fg/[0.09]"
                />
              )}
              <Icon
                className={clsx(
                  'relative z-10 size-[18px] shrink-0 transition-colors',
                  active
                    ? 'text-[color:var(--signal,var(--color-lime-flash))]'
                    : 'group-hover:text-ink-100',
                )}
                strokeWidth={2}
              />
              <span className="relative z-10 hidden min-w-0 flex-1 truncate text-start min-[56.25rem]:block">
                {label}
              </span>

              {/* Downloads live counter */}
              {id === 'downloads' && activeCount > 0 ? (
                <span className="flex items-center gap-1 rounded-full bg-lime-flash px-1.5 py-0.5 text-micro font-bold text-lime-ink max-[56.25rem]:absolute max-[56.25rem]:end-0 max-[56.25rem]:top-0">
                  <LoaderCircle className="hidden size-2.5 animate-spin min-[56.25rem]:block" />
                  <span className="tabular-nums">{m.app.num(activeCount)}</span>
                </span>
              ) : id === 'downloads' && entries.length > 0 ? (
                <span className="hidden text-xs text-ink-400 tabular-nums min-[56.25rem]:inline-block">
                  {m.app.num(entries.length)}
                </span>
              ) : (
                <kbd className="hidden text-micro font-mono text-ink-400 min-[56.25rem]:group-hover:inline-block">
                  {shortcut}
                </kbd>
              )}
            </button>
          )
        })}
      </nav>

      {/* Playlists & Recent Searches Quick-Jump */}
      <div className="hidden min-h-12 flex-1 overflow-y-auto px-2 pb-2 space-y-3 sm:block min-[56.25rem]:px-3">
        {playlists && playlists.length > 0 && (
          <div>
            <p className="hidden px-3 pb-1.5 pt-1 text-micro font-semibold text-ink-400 min-[56.25rem]:block">
              {m.desktopNav.playlists}
            </p>
            {playlists.map((playlist) => {
              const active = activeTab === 'playlists' && activePlaylist === playlist.id
              return (
                <button
                  key={playlist.id}
                  type="button"
                  onClick={() => onOpenPlaylist?.(playlist.id)}
                  aria-label={m.playlists.open(playlist.name)}
                  title={playlist.name}
                  className={clsx(
                    'flex h-10 w-full items-center justify-center gap-2.5 rounded-ctl px-2 text-start transition',
                    active
                      ? 'bg-fg/[0.06] text-ink-100'
                      : 'text-ink-400 hover:bg-fg/[0.04] hover:text-ink-100',
                  )}
                >
                  <PlaylistCover
                    covers={playlist.covers}
                    className="size-6"
                    rounded="rounded-ctl"
                    iconClassName="size-3"
                  />
                  <span
                    className={clsx(
                      'hidden min-w-0 flex-1 truncate text-xs font-medium min-[56.25rem]:block',
                      startAlign,
                      faNumerals(playlist.name),
                    )}
                    dir="auto"
                  >
                    {playlist.name}
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {sidebarRecents.length > 0 && onPickRecent && (
          <div className="hidden pt-3 min-[56.25rem]:block">
            <p className="mb-1.5 flex items-center gap-1.5 px-2 text-micro font-semibold text-ink-400">
              <Clock className="size-3 shrink-0" />
              <span>{m.recent.heading}</span>
            </p>
            <ul className="space-y-0.5">
              {sidebarRecents.map((item) => (
                <li key={item.input}>
                  <button
                    type="button"
                    onClick={() => onPickRecent(item.input)}
                    dir="auto"
                    className={clsx(
                      'w-full truncate rounded-ctl px-2.5 py-1.5 text-xs font-medium text-ink-300 transition hover:bg-fg/[0.04] hover:text-ink-100',
                      startAlign,
                      faNumerals(item.input),
                    )}
                    title={item.input}
                  >
                    {item.input}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="hidden shrink-0 flex-col gap-1 p-2 sm:flex min-[56.25rem]:p-3">
        {youtubeRefused && (
          <button
            type="button"
            onClick={onFixConnection}
            title={`${m.desktopNav.youtubeRefused}. ${m.desktopNav.youtubeRefusedHint}`}
            className="flex items-start gap-2.5 rounded-btn p-2.5 text-start text-micro leading-relaxed text-ink-300 transition-colors hover:bg-fg/[0.06] hover:text-ink-100 max-[56.25rem]:justify-center"
          >
            <TriangleAlert className="mt-px size-4 shrink-0 text-danger" />
            <span className="hidden min-[56.25rem]:block">
              <span className="block font-medium text-ink-100">{m.desktopNav.youtubeRefused}</span>
              {m.desktopNav.youtubeRefusedHint}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={handleOpenFolder}
          title={displayPath}
          aria-label={m.settings.openInFinder}
          className="flex h-10 items-center justify-center gap-3 rounded-btn text-mini text-ink-300 transition-colors hover:bg-fg/[0.045] hover:text-ink-100 min-[56.25rem]:justify-start min-[56.25rem]:px-3"
        >
          <FolderOpen className="size-[18px] shrink-0" />
          <span className="hidden truncate min-[56.25rem]:block">{m.desktopNav.openFolder}</span>
        </button>
      </div>
    </aside>
  )
}
