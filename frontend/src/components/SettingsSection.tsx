import type { ReactNode, Ref } from 'react'
import clsx from 'clsx'

/** One subject on the settings page: what it is on the leading side, its
 *  controls beside it. Rows on the page itself rather than cards on cards —
 *  the line between two sections is the only frame it needs. */
export function SettingsSection({
  title,
  hint,
  children,
  className,
  ref,
}: {
  title: string
  hint?: ReactNode
  children: ReactNode
  className?: string
  ref?: Ref<HTMLElement>
}) {
  return (
    <section
      ref={ref}
      className={clsx(
        'grid scroll-mt-4 gap-x-10 gap-y-3 py-6 first:pt-2 lg:grid-cols-[15rem_minmax(0,1fr)]',
        className,
      )}
    >
      <div className="lg:pt-3">
        <h2 className="text-body font-semibold text-ink-100">{title}</h2>
        {hint && <p className="mt-1 text-mini leading-relaxed text-pretty text-ink-400">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}
