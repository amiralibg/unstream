import { Link2, Search, X } from 'lucide-react'
import clsx from 'clsx'
import { faNumerals, useMessages } from '../lib/i18n'
import type { RecentSearch } from '../lib/recent'

interface Props {
  items: RecentSearch[]
  onPick: (input: string) => void
  onClear: () => void
}

/** The last few things the user asked for, as frosted glass pill chips under
 *  the hero — matching the desktop Discover quick-pick chip vocabulary. */
export function RecentSearches({ items, onPick, onClear }: Props) {
  const m = useMessages()
  if (items.length === 0) return null

  return (
    <div className="mt-6 animate-fade-up [animation-delay:260ms]">
      <div className="flex items-center gap-2">
        <h2 className="text-micro font-semibold text-ink-400">{m.recent.heading}</h2>
        <button
          type="button"
          onClick={onClear}
          className="tap-target grid size-5 place-items-center rounded-full text-ink-500 transition hover:bg-fg/[0.08] hover:text-ink-200"
          aria-label={m.recent.clear}
          title={m.recent.clear}
        >
          <X className="size-3.5" />
        </button>
      </div>
      <ul className="mt-2.5 flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 [scrollbar-width:none] sm:flex-wrap sm:overflow-visible sm:pb-0 [&::-webkit-scrollbar]:hidden">
        {items.map((item) => (
          <li key={item.input} className="shrink-0 snap-start sm:shrink">
            <button
              type="button"
              onClick={() => onPick(item.input)}
              title={item.input}
              className="tap-target flex max-w-[68vw] items-center gap-1.5 rounded-full border border-fg/[0.09] bg-fg/[0.04] px-3.5 py-2 text-mini text-ink-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition duration-200 hover:border-fg/[0.18] hover:bg-fg/[0.08] hover:text-ink-100 active:scale-[0.97] sm:max-w-[15rem]"
            >
              {item.isLink ? (
                <Link2 className="size-3.5 shrink-0 text-ink-500" />
              ) : (
                <Search className="size-3.5 shrink-0 text-ink-500" />
              )}
              <span className={clsx('truncate', faNumerals(item.input))} dir="auto">
                {item.isLink ? linkLabel(item.input) : item.input}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A pasted URL is unreadable at chip width; its host and path are not. */
function linkLabel(url: string): string {
  try {
    const { hostname, pathname } = new URL(url)
    return `${hostname.replace(/^www\./, '')}${pathname}`
  } catch {
    return url
  }
}
