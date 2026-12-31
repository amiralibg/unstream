import type { ReactNode, RefObject, UIEventHandler } from 'react'
import clsx from 'clsx'

/** The frame every desktop view sits in: one title, in one place, at one
 *  size, on one surface. Moving between tabs changes the content and nothing
 *  else, which is most of what makes an app feel like one thing. */
export function DesktopPage({
  title,
  meta,
  actions,
  children,
  scrollRef,
  onScroll,
}: {
  title: ReactNode
  /** One quiet fact beside the title: a count, a state. */
  meta?: ReactNode
  actions?: ReactNode
  children: ReactNode
  scrollRef?: RefObject<HTMLDivElement | null>
  onScroll?: UIEventHandler<HTMLDivElement>
}) {
  return (
    <main className="flex h-full min-w-0 flex-col bg-panel">
      <header className="shrink-0 px-5 pt-6 pb-4 sm:px-8">
        <div className="mx-auto flex min-h-9 max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 items-baseline gap-3">
            <h1 className="truncate font-display text-title font-bold text-ink-100">{title}</h1>
            {meta && <p className="shrink-0 text-mini text-ink-400 tabular-nums">{meta}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      </header>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto px-5 pb-10 sm:px-8"
      >
        <div className="mx-auto max-w-5xl">{children}</div>
      </div>
    </main>
  )
}

/** What a view says when it has nothing to show, and the way out of it. */
export function EmptyState({
  title,
  hint,
  children,
  className,
}: {
  title: ReactNode
  hint?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={clsx('mx-auto max-w-sm pt-[12vh] text-center', className)}>
      <h2 className="font-display text-lg font-bold text-balance text-ink-100">{title}</h2>
      {hint && <p className="mt-2 text-mini leading-relaxed text-pretty text-ink-400">{hint}</p>}
      {children && <div className="mt-5 flex justify-center gap-2">{children}</div>}
    </div>
  )
}

const button =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full text-mini font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45'

/** The buttons there are. One primary per view; `round` is the same button
 *  when all it holds is an icon, and is its own entry because padding added
 *  here cannot be taken off again by a class at the call site. */
export const buttonStyle = {
  primary: `${button} bg-lime-flash px-4 font-semibold text-lime-ink hover:bg-lime-soft`,
  round: `${button} w-9 bg-lime-flash text-lime-ink hover:bg-lime-soft`,
  quiet: `${button} bg-fg/[0.06] px-4 text-ink-200 hover:bg-fg/[0.1] hover:text-ink-100`,
  icon: `${button} w-9 text-ink-300 hover:bg-fg/[0.08] hover:text-ink-100`,
}
