import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  CornerDownLeft,
  FolderOpen,
  Library,
  Link2,
  ListMusic,
  Orbit,
  Search,
  Settings,
} from 'lucide-react'
import clsx from 'clsx'
import { isCatalogUrl } from '../lib/api'
import { getDownloadsDir, openFolder } from '../lib/desktop'
import { faNumerals, useMessages } from '../lib/i18n'
import type { RecentSearch } from '../lib/recent'
import type { DesktopTab } from './DesktopSidebar'

interface DesktopCommandPaletteProps {
  onClose: () => void
  onSelectTab: (tab: DesktopTab) => void
  onSubmit: (input: string) => void
  recent: RecentSearch[]
  /** The search on screen, so it can be edited rather than retyped. */
  initial?: string
}

interface Action {
  id: string
  label: string
  icon: typeof Search
  run: () => void
}

/** Cmd+K palette for the desktop shell: navigation, folder reveal, recent
 *  searches — and whatever is typed doubles as a search box or a pasted
 *  link, so the fastest path through the app is one shortcut. */
export function DesktopCommandPalette({
  onClose,
  onSelectTab,
  onSubmit,
  recent,
  initial = '',
}: DesktopCommandPaletteProps) {
  const m = useMessages()
  const [query, setQuery] = useState(initial)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const trimmed = query.trim()
  const isLink = trimmed.length > 0 && isCatalogUrl(trimmed)

  const actions: Action[] = useMemo(() => {
    const q = trimmed.toLowerCase()
    const matches = (label: string) => q.length === 0 || label.toLowerCase().includes(q)
    const list: Action[] = []

    if (trimmed.length > 0) {
      list.push({
        id: 'submit',
        label: isLink ? m.palette.openLink : m.palette.searchFor(trimmed),
        icon: isLink ? Link2 : Search,
        run: () => onSubmit(trimmed),
      })
    }

    if (q.length === 0) {
      for (const item of recent.slice(0, 5)) {
        list.push({
          id: `recent:${item.input}`,
          label: item.input,
          icon: item.isLink ? Link2 : Search,
          run: () => onSubmit(item.input),
        })
      }
    }

    const nav: { id: string; label: string; icon: typeof Search; tab: DesktopTab }[] = [
      { id: 'nav-discover', label: m.desktopNav.discover, icon: Orbit, tab: 'discover' },
      { id: 'nav-search', label: m.desktopNav.search, icon: Search, tab: 'search' },
      {
        id: 'nav-downloads',
        label: m.desktopNav.downloads,
        icon: ArrowDownToLine,
        tab: 'downloads',
      },
      { id: 'nav-library', label: m.desktopNav.library, icon: Library, tab: 'library' },
      { id: 'nav-playlists', label: m.desktopNav.playlists, icon: ListMusic, tab: 'playlists' },
      { id: 'nav-settings', label: m.desktopNav.settings, icon: Settings, tab: 'settings' },
    ]
    for (const item of nav) {
      if (matches(item.label)) {
        list.push({
          id: item.id,
          label: item.label,
          icon: item.icon,
          run: () => onSelectTab(item.tab),
        })
      }
    }

    if (matches(m.settings.downloadsFolder) || matches('folder') || matches('پوشه')) {
      list.push({
        id: 'reveal-folder',
        label: m.settings.openInFinder,
        icon: FolderOpen,
        run: () => {
          void getDownloadsDir().then((dir) => {
            if (dir) void openFolder(dir)
          })
        },
      })
    }

    return list
  }, [trimmed, isLink, m, onSubmit, onSelectTab, recent])

  useEffect(() => {
    setActive(0)
  }, [actions.length])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActive((i) => Math.min(actions.length - 1, i + 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActive((i) => Math.max(0, i - 1))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const action = actions[active]
        if (action) {
          onClose()
          action.run()
        } else if (trimmed.length > 0) {
          onClose()
          onSubmit(trimmed)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions, active, onClose, onSubmit, trimmed])

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  return (
    <div
      className="fixed inset-0 z-50 flex animate-scrim-in items-start justify-center bg-black/40 px-4 pt-1"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      {/* Opens where the search bar is and at its height, so the bar reads as
          having grown rather than as something new in front of it. */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={m.desktopNav.search}
        className="palette w-full max-w-xl origin-top overflow-hidden rounded-panel bg-panel shadow-[0_24px_70px_rgb(0_0_0/0.45)] ring-1 ring-fg/[0.12]"
      >
        <div className="flex h-12 items-center gap-3 px-4">
          <Search className="size-4 shrink-0 text-ink-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={m.palette.placeholder}
            aria-label={m.palette.placeholder}
            role="combobox"
            aria-expanded
            aria-controls="palette-list"
            aria-activedescendant={actions[active] ? `palette-${active}` : undefined}
            dir="auto"
            spellCheck={false}
            className="h-full w-full bg-transparent text-body text-ink-100 outline-none placeholder:text-ink-400"
          />
        </div>
        <ul
          ref={listRef}
          id="palette-list"
          role="listbox"
          className="max-h-[min(24rem,60vh)] overflow-y-auto border-t border-fg/[0.07] p-1.5"
        >
          {actions.map((action, i) => {
            const Icon = action.icon
            const isActive = i === active
            return (
              <li
                key={action.id}
                id={`palette-${i}`}
                role="option"
                aria-selected={isActive}
                data-active={isActive || undefined}
                onMouseMove={() => setActive(i)}
                onClick={() => {
                  onClose()
                  action.run()
                }}
                className={clsx(
                  'flex h-10 cursor-default items-center gap-3 rounded-ctl px-3 text-mini',
                  isActive ? 'bg-fg/[0.08] text-ink-100' : 'text-ink-300',
                )}
              >
                <Icon className="size-4 shrink-0 text-ink-400" />
                <span
                  className={clsx('min-w-0 flex-1 truncate', faNumerals(action.label))}
                  dir="auto"
                >
                  {action.label}
                </span>
                {isActive && <CornerDownLeft className="size-3.5 shrink-0 text-ink-400" />}
              </li>
            )
          })}
          {actions.length === 0 && (
            <li className="px-3 py-6 text-center text-mini text-ink-400">{m.palette.empty}</li>
          )}
        </ul>
      </div>
    </div>
  )
}
