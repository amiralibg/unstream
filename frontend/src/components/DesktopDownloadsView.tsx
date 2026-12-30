import { useMemo, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import {
  ArrowDownToLine,
  Check,
  CircleSlash,
  FolderOpen,
  LoaderCircle,
  Music2,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import clsx from 'clsx'
import {
  apiError,
  commonFailure,
  FIXABLE_IN_SETTINGS,
  qualityLabel,
  type Job,
  type JobTrack,
} from '../lib/api'
import { isDesktop, revealFile } from '../lib/desktop'
import { type DownloadEntry, useDownloads } from '../lib/downloads'
import { faNumerals, useMessages, useStartAlign } from '../lib/i18n'
import { SPRING_SNAPPY } from '../lib/motion'
import { useToast } from '../lib/toast'

function inFlightFraction(job: Job): number {
  return job.tracks.reduce(
    (sum, track) =>
      track.status === 'downloading' || track.status === 'tagging' ? sum + track.progress : sum,
    0,
  )
}

type Filter = 'all' | 'active' | 'completed' | 'failed'

export function DesktopDownloadsView({
  onGoToSearch,
  onOpenSettings,
}: {
  onGoToSearch: () => void
  onOpenSettings: () => void
}) {
  const m = useMessages()
  const reduced = useReducedMotion()
  const { entries, activeCount, cancel, retry, retryOne, dismiss, clearFinished } = useDownloads()
  const [filter, setFilter] = useState<Filter>('all')
  const completedCount = Math.max(0, entries.length - activeCount)
  const failedCount = useMemo(
    () => entries.filter((e) => (e.job?.failed ?? 0) > 0).length,
    [entries],
  )

  const filtered = useMemo(
    () =>
      entries.filter((entry) => {
        const finished = entry.expired || (entry.job?.finished ?? false)
        if (filter === 'active') return !finished
        if (filter === 'completed') return finished
        if (filter === 'failed') return (entry.job?.failed ?? 0) > 0
        return true
      }),
    [entries, filter],
  )

  const filters: { id: Filter; label: string; count: number }[] = [
    { id: 'all', label: m.results.all, count: entries.length },
    { id: 'active', label: m.stages.downloading, count: activeCount },
    { id: 'completed', label: m.desktopNav.completed, count: completedCount },
    ...(failedCount > 0
      ? [{ id: 'failed' as const, label: m.desktopNav.failed, count: failedCount }]
      : []),
  ]

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-panel">
      <header className="shrink-0 px-6 sm:px-8 pt-6 pb-4">
        <div className="mx-auto flex max-w-5xl flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-3xl font-bold tracking-tight text-ink-100">
              {m.desktopNav.downloads}
            </h1>
            <p className="mt-1 text-mini text-ink-400">
              {activeCount > 0
                ? m.dock.activeSummary(activeCount)
                : m.dock.doneSummary(entries.length)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-9 shrink-0 items-center rounded-full border border-fg/[0.08] bg-fg/[0.05] p-1">
              {filters.map((item) => {
                const isSelected = filter === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className={clsx(
                      'relative flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-semibold transition-colors',
                      isSelected ? 'text-ink-100' : 'text-ink-400 hover:text-ink-200',
                    )}
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="downloads-filter-pill"
                        transition={reduced ? { duration: 0.12 } : SPRING_SNAPPY}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 rounded-full bg-gradient-to-b from-fg/[0.14] to-fg/[0.07] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                      />
                    )}
                    <span className="relative z-10 max-w-28 truncate">{item.label}</span>
                    <span
                      className={clsx(
                        'relative z-10 min-w-4 rounded-full px-1 text-center text-[9px] tabular-nums',
                        isSelected
                          ? item.id === 'failed'
                            ? 'bg-danger/20 text-danger'
                            : 'text-[color:var(--signal,var(--color-lime-flash))]'
                          : 'text-ink-400',
                      )}
                    >
                      {m.app.num(item.count)}
                    </span>
                  </button>
                )
              })}
            </div>
            {completedCount > 0 && (
              <button
                type="button"
                onClick={clearFinished}
                className="flex h-9 items-center gap-1.5 rounded-full border border-fg/[0.09] bg-fg/[0.045] px-3.5 text-[11px] font-semibold text-ink-300 transition hover:border-fg/[0.16] hover:bg-fg/[0.09] hover:text-ink-100 active:scale-95"
              >
                <Trash2 className="size-3.5" />
                <span>{m.desktopNav.clearCompleted}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 sm:px-8 py-5">
        <div className="mx-auto max-w-5xl space-y-3">
          {filtered.length === 0 ? (
            <div className="mx-auto mt-6 flex max-w-md flex-col items-center justify-center rounded-[24px] border border-fg/[0.09] bg-gradient-to-b from-fg/[0.055] to-fg/[0.02] p-10 text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
              <div className="grid size-14 place-items-center rounded-2xl border border-fg/[0.1] bg-fg/[0.06] text-ink-200">
                <ArrowDownToLine className="size-6" strokeWidth={1.7} />
              </div>
              <h2 className="mt-4 font-display text-base font-bold text-ink-100">
                {filter === 'all'
                  ? m.hero.appEmpty
                  : filter === 'active'
                    ? m.desktopNav.noActiveDownloads
                    : m.desktopNav.noCompletedDownloads}
              </h2>
              <p className="mt-1.5 max-w-xs text-xs leading-5 text-ink-400">
                {m.desktopNav.emptyDownloadsHint}
              </p>
              <button
                type="button"
                onClick={onGoToSearch}
                className="mt-5 flex h-9.5 items-center gap-2 rounded-full bg-lime-flash px-5 text-xs font-bold text-lime-ink transition hover:bg-lime-soft active:scale-95"
              >
                <Search className="size-3.5" />
                {m.desktopNav.search}
              </button>
            </div>
          ) : (
            filtered
              .slice()
              .reverse()
              .map((entry) => (
                <DesktopJobCard
                  key={entry.jobId}
                  entry={entry}
                  onCancel={() => cancel(entry.jobId)}
                  onRetry={() => retry(entry.jobId)}
                  onDismiss={() => dismiss(entry.jobId)}
                  onRetryOne={(trackId) => retryOne(entry.jobId, trackId)}
                  onOpenSettings={onOpenSettings}
                />
              ))
          )}
        </div>
      </div>
    </div>
  )
}

function DesktopJobCard({
  entry,
  onCancel,
  onRetry,
  onDismiss,
  onRetryOne,
  onOpenSettings,
}: {
  entry: DownloadEntry
  onCancel: () => Promise<void>
  onRetry: () => Promise<void>
  onDismiss: () => void
  onRetryOne: (trackId: string) => Promise<void>
  onOpenSettings: () => void
}) {
  const m = useMessages()
  const startAlign = useStartAlign()
  const { push } = useToast()
  const trackTitles = useMemo(
    () => new Map(entry.tracks.map((candidate) => [candidate.id, candidate.title])),
    [entry.tracks],
  )
  const job = entry.job
  const done = job?.done ?? 0
  const failed = job?.failed ?? 0
  const stopped = job?.cancelled ?? 0
  const total = job?.total ?? entry.tracks.length
  const expired = entry.expired === true
  const finished = expired || (job?.finished ?? false)
  const inFlight = job ? inFlightFraction(job) : 0
  const fraction = total ? Math.min(1, (done + failed + inFlight) / total) : 0
  const trackItems =
    job?.tracks ??
    entry.tracks.map((track) => ({
      id: track.id,
      status: 'queued' as const,
      progress: 0,
      error: null,
      path: null,
      ext: null,
    }))

  const failure = failed > 0 ? commonFailure(trackItems as JobTrack[]) : null

  // Every one of these can be refused — a job swept past its TTL, a backend
  // that went away mid-click. Saying so is the whole difference between a
  // button that failed and a button that looks broken.
  const report = (run: () => Promise<void>) => async () => {
    try {
      await run()
    } catch (err) {
      push(apiError(err, m), 'error')
    }
  }

  return (
    <article className="group overflow-hidden rounded-[14px] border border-fg/[0.065] bg-fg/[0.025] shadow-[0_10px_30px_rgba(0,0,0,0.12)] transition hover:border-fg/[0.09] hover:bg-fg/[0.033]">
      <div className="flex items-center gap-3.5 p-3.5">
        {entry.cover_url ? (
          <img
            src={entry.cover_url}
            alt=""
            loading="lazy"
            decoding="async"
            className="size-12 shrink-0 rounded-[9px] object-cover shadow-md ring-1 ring-fg/10"
          />
        ) : (
          <div className="grid size-12 shrink-0 place-items-center rounded-[9px] bg-fg/[0.05] text-ink-500 ring-1 ring-fg/[0.06]">
            <Music2 className="size-5" />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3
              className={clsx(
                'truncate text-[13px] font-semibold text-ink-100',
                faNumerals(entry.name),
                startAlign,
              )}
              dir="auto"
            >
              {entry.name}
            </h3>
            <span className="shrink-0 rounded-md border border-fg/[0.06] bg-well/20 px-1.5 py-0.5 text-[9px] font-semibold text-ink-500">
              {qualityLabel(entry.quality, m)}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-ink-500">
            {finished ? (
              <span className="flex items-center gap-1.5 font-medium text-lime-flash">
                <Check className="size-3" strokeWidth={2.5} />
                {m.dock.progress(done, total)}
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-ink-300">
                <LoaderCircle className="size-3 animate-spin text-lime-flash" />
                {m.dock.progress(done, total)}
                {entry.etaSeconds ? <span>· {m.dock.eta(entry.etaSeconds)}</span> : null}
              </span>
            )}
            {failed > 0 && <span className="text-danger">· {m.dock.failedCount(failed)}</span>}
            {stopped > 0 && <span>· {m.dock.cancelledCount(stopped)}</span>}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {finished ? (
            <>
              {failed > 0 && (
                <button
                  type="button"
                  onClick={report(onRetry)}
                  className="flex h-8 items-center gap-1.5 rounded-lg border border-danger/25 bg-danger/[0.08] px-2.5 text-[11px] font-semibold text-danger transition hover:bg-danger/15"
                >
                  <RefreshCw className="size-3" />
                  {m.dock.retry}
                </button>
              )}
              <button
                type="button"
                onClick={onDismiss}
                className="grid size-8 place-items-center rounded-lg text-ink-500 opacity-60 transition hover:bg-fg/[0.06] hover:text-ink-200 group-hover:opacity-100"
                title={m.dock.remove}
              >
                <Trash2 className="size-3.5" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={report(onCancel)}
              disabled={entry.cancelling}
              title={entry.cancelling ? m.dock.cancelling : m.dock.cancel}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-fg/[0.07] bg-fg/[0.035] px-2.5 text-[11px] font-semibold text-ink-300 transition hover:bg-fg/[0.07] hover:text-ink-100 disabled:cursor-default disabled:opacity-55 disabled:hover:bg-fg/[0.035]"
            >
              {entry.cancelling ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : (
                <X className="size-3" />
              )}
              {entry.cancelling ? m.dock.cancelling : m.dock.cancel}
            </button>
          )}
        </div>
      </div>

      {!finished && (
        <div className="h-0.5 w-full bg-well/20" dir="ltr">
          <div
            className="h-full bg-lime-flash shadow-[0_0_8px_color-mix(in_oklab,var(--color-lime-flash)_35%,transparent)] transition-[width] duration-300"
            style={{ width: `${fraction * 100}%` }}
          />
        </div>
      )}

      {failure && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-danger/15 bg-danger/[0.06] px-3.5 py-2.5">
          <p className="flex min-w-0 items-start gap-2 text-[11px] leading-5 text-danger">
            <TriangleAlert className="mt-1 size-3 shrink-0" />
            <span>{m.failure[failure]}</span>
          </p>
          {FIXABLE_IN_SETTINGS.has(failure) && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-fg/[0.08] bg-fg/[0.04] px-2.5 text-[11px] font-semibold text-ink-100 transition hover:border-lime-flash/40 hover:text-lime-flash"
            >
              <Settings2 className="size-3" />
              {m.failure.fix}
            </button>
          )}
        </div>
      )}

      <ul className="max-h-60 divide-y divide-fg/[0.045] overflow-y-auto border-t border-fg/[0.045] bg-well/[0.08]">
        {trackItems.map((item) => {
          const title = trackTitles.get(item.id) ?? item.id
          const state = item as JobTrack
          // On desktop the file is already on disk: a restart retires the
          // job server-side, but the path still reveals. Web links would
          // 404, so expired stays dead there.
          const available = state.status === 'done' && (!entry.expired || isDesktop())
          return (
            <li
              key={item.id}
              title={state.status === 'error' ? m.failure[state.error_kind ?? 'other'] : undefined}
              className="flex min-h-9 items-center justify-between gap-3 px-3.5 text-[11px] transition hover:bg-fg/[0.025]"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                {state.status === 'done' ? (
                  <Check className="size-3 shrink-0 text-lime-flash" />
                ) : state.status === 'error' ? (
                  <TriangleAlert className="size-3 shrink-0 text-danger" />
                ) : state.status === 'cancelled' ? (
                  <CircleSlash className="size-3 shrink-0 text-ink-600" />
                ) : (
                  <LoaderCircle className="size-3 shrink-0 animate-spin text-lime-flash" />
                )}
                <span
                  className={clsx(
                    'truncate font-medium text-ink-300',
                    faNumerals(title),
                    startAlign,
                  )}
                  dir="auto"
                >
                  {title}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {available ? (
                  <button
                    type="button"
                    onClick={() => state.path && revealFile(state.path)}
                    className="flex h-6 items-center gap-1 rounded-md px-1.5 font-medium text-ink-500 transition hover:bg-fg/[0.05] hover:text-lime-flash"
                  >
                    <FolderOpen className="size-3" />
                    {m.desktopNav.openFolder}
                  </button>
                ) : state.status === 'error' ? (
                  <button
                    type="button"
                    onClick={report(() => onRetryOne(state.id))}
                    className="flex h-6 items-center gap-1 rounded-md px-1.5 font-medium text-danger transition hover:bg-danger/10"
                  >
                    <RefreshCw className="size-3" />
                    {m.dock.retry}
                  </button>
                ) : (
                  <span className="text-[10px] tabular-nums text-ink-500">
                    {state.status === 'downloading'
                      ? `${m.app.num(Math.round(state.progress * 100))}%`
                      : (m.stages[state.status as keyof typeof m.stages] ?? state.status)}
                  </span>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </article>
  )
}
