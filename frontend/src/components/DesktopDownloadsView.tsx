import { useMemo, useState } from 'react'
import {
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
import { buttonStyle, DesktopPage, EmptyState } from './DesktopPage'
import { Segmented } from './Segmented'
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

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: m.results.all },
    { id: 'active', label: m.stages.downloading },
    { id: 'completed', label: m.desktopNav.completed },
    ...(failedCount > 0 ? [{ id: 'failed' as const, label: m.desktopNav.failed }] : []),
  ]

  return (
    <DesktopPage
      title={m.desktopNav.downloads}
      meta={activeCount > 0 ? m.dock.activeSummary(activeCount) : undefined}
      actions={
        entries.length > 0 && (
          <>
            {completedCount > 0 && (
              <button type="button" onClick={clearFinished} className={buttonStyle.quiet}>
                {m.desktopNav.clearCompleted}
              </button>
            )}
            <Segmented
              label={m.desktopNav.downloads}
              value={filter}
              onChange={setFilter}
              options={filters.map(({ id, label }) => ({ value: id, content: label }))}
            />
          </>
        )
      }
    >
      {filtered.length === 0 ? (
        <EmptyState
          title={
            filter === 'all'
              ? m.hero.appEmpty
              : filter === 'active'
                ? m.desktopNav.noActiveDownloads
                : m.desktopNav.noCompletedDownloads
          }
          hint={filter === 'all' ? m.desktopNav.emptyDownloadsHint : undefined}
        >
          {filter === 'all' && (
            <button type="button" onClick={onGoToSearch} className={buttonStyle.primary}>
              <Search className="size-3.5" />
              {m.desktopNav.search}
            </button>
          )}
        </EmptyState>
      ) : (
        <div className="space-y-2">
          {filtered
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
            ))}
        </div>
      )}
    </DesktopPage>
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

  const revealable = (trackItems as JobTrack[]).find((t) => t.status === 'done' && t.path)?.path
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
    <article className="group overflow-hidden rounded-btn bg-fg/[0.04]">
      <div className="flex items-center gap-3.5 p-3.5">
        {entry.cover_url ? (
          <img
            src={entry.cover_url}
            alt=""
            loading="lazy"
            decoding="async"
            className="size-12 shrink-0 rounded-ctl object-cover shadow-md ring-1 ring-fg/10"
          />
        ) : (
          <div className="grid size-12 shrink-0 place-items-center rounded-ctl bg-fg/[0.05] text-ink-500 ring-1 ring-fg/[0.06]">
            <Music2 className="size-5" />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3
              className={clsx(
                'truncate text-mini font-semibold text-ink-100',
                faNumerals(entry.name),
                startAlign,
              )}
              dir="auto"
            >
              {entry.name}
            </h3>
            <span className="shrink-0 rounded-ctl border border-fg/[0.06] bg-well/20 px-1.5 py-0.5 text-micro font-semibold text-ink-500">
              {qualityLabel(entry.quality, m)}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-micro text-ink-500">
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
                  className="flex h-8 items-center gap-1.5 rounded-ctl border border-danger/25 bg-danger/[0.08] px-2.5 text-micro font-semibold text-danger transition hover:bg-danger/15"
                >
                  <RefreshCw className="size-3" />
                  {m.dock.retry}
                </button>
              )}
              {revealable && (
                <button
                  type="button"
                  onClick={() => void revealFile(revealable)}
                  aria-label={m.desktopNav.revealInFolder}
                  title={m.desktopNav.revealInFolder}
                  className={buttonStyle.icon}
                >
                  <FolderOpen className="size-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onDismiss}
                aria-label={m.dock.remove}
                className="grid size-8 place-items-center rounded-ctl text-ink-500 opacity-60 transition hover:bg-fg/[0.06] hover:text-ink-200 group-hover:opacity-100"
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
              className="flex h-8 items-center gap-1.5 rounded-ctl border border-fg/[0.07] bg-fg/[0.035] px-2.5 text-micro font-semibold text-ink-300 transition hover:bg-fg/[0.07] hover:text-ink-100 disabled:cursor-default disabled:opacity-55 disabled:hover:bg-fg/[0.035]"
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
          <p className="flex min-w-0 items-start gap-2 text-micro leading-5 text-danger">
            <TriangleAlert className="mt-1 size-3 shrink-0" />
            <span>{m.failure[failure]}</span>
          </p>
          {FIXABLE_IN_SETTINGS.has(failure) && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex h-7 shrink-0 items-center gap-1.5 rounded-ctl border border-fg/[0.08] bg-fg/[0.04] px-2.5 text-micro font-semibold text-ink-100 transition hover:border-lime-flash/40 hover:text-lime-flash"
            >
              <Settings2 className="size-3" />
              {m.failure.fix}
            </button>
          )}
        </div>
      )}

      <ul
        className={clsx(
          'max-h-60 overflow-y-auto border-t border-fg/[0.06] py-1',
          // A single finished song is already the whole card.
          trackItems.length === 1 && trackItems[0].status === 'done' && 'hidden',
        )}
      >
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
              className="flex min-h-9 items-center justify-between gap-3 px-3.5 text-micro transition hover:bg-fg/[0.025]"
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
                    className="flex h-6 items-center gap-1 rounded-ctl px-1.5 font-medium text-ink-500 transition hover:bg-fg/[0.05] hover:text-lime-flash"
                  >
                    <FolderOpen className="size-3" />
                    {m.desktopNav.openFolder}
                  </button>
                ) : state.status === 'error' ? (
                  <button
                    type="button"
                    onClick={report(() => onRetryOne(state.id))}
                    className="flex h-6 items-center gap-1 rounded-ctl px-1.5 font-medium text-danger transition hover:bg-danger/10"
                  >
                    <RefreshCw className="size-3" />
                    {m.dock.retry}
                  </button>
                ) : (
                  <span className="text-micro tabular-nums text-ink-500">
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
