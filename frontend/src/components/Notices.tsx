import type { ReactNode } from 'react'
import { Link2, Search } from 'lucide-react'
import clsx from 'clsx'
import { apiError, isConnectionError } from '../lib/api'
import { useDirectional, useMessages } from '../lib/i18n'
import { buttonStyle } from './DesktopPage'

/** A search or link that failed, in words, with a way to the setting that
 *  fixes it where there is one. */
export function ErrorNote({ error, onFix }: { error: unknown; onFix?: () => void }) {
  const m = useMessages()
  return (
    <div
      role="alert"
      className="mt-4 flex animate-fade-up flex-wrap items-center justify-between gap-3 rounded-btn bg-danger/10 px-4 py-3 text-mini text-danger"
    >
      <span className="min-w-0 flex-1">{apiError(error, m)}</span>
      {onFix && isConnectionError(error) && (
        <button type="button" onClick={onFix} className={buttonStyle.quiet}>
          {m.errors.checkConnection}
        </button>
      )}
    </div>
  )
}

/** Shown to someone who arrived by a shared link, before anything of their
 *  own is on screen: what this page is, and that they can use it too. */
export function SharedArrival({
  arrival,
  failed,
  busy,
  onLeave,
}: {
  arrival: { kind: 'url' | 'artist' } | { kind: 'q'; query: string }
  failed: boolean
  busy: boolean
  onLeave: () => void
}) {
  const m = useMessages()
  let body: ReactNode = m.shared.bodyDefault
  if (failed) body = m.shared.bodyError
  else if (arrival.kind === 'q')
    body = (
      <>
        {m.shared.queryBefore}{' '}
        <span className="font-semibold text-ink-100" dir="auto">
          {m.app.quote(arrival.query)}
        </span>{' '}
        {m.shared.queryAfter}
      </>
    )
  return (
    <section className="animate-fade-up py-8">
      <p className="flex items-center gap-1.5 text-micro font-semibold text-[color:var(--signal,var(--color-lime-flash))]">
        <Link2 className="size-3.5" />
        {m.shared.badge}
      </p>
      <h1 className="mt-2 font-display text-title font-bold text-balance">
        {failed
          ? m.shared.titleError
          : arrival.kind === 'q'
            ? m.shared.titleQuery
            : busy
              ? m.shared.titleBusy
              : m.shared.titleDefault}
      </h1>
      <p className="mt-1.5 text-mini text-ink-300">{body}</p>
      <button type="button" onClick={onLeave} className={clsx(buttonStyle.quiet, 'mt-4')}>
        <Search className="size-3.5" />
        {m.shared.searchElse}
      </button>
    </section>
  )
}

export function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
  const { Back, backNudge } = useDirectional()
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(buttonStyle.quiet, 'group -ms-1 ps-3 font-sans tracking-normal')}
    >
      <Back className={clsx('size-4 transition-transform duration-200', backNudge)} />
      {label}
    </button>
  )
}
