import { useState } from 'react'
import { ArrowDownToLine, Check, TriangleAlert } from 'lucide-react'
import clsx from 'clsx'
import { apiError, type Job, type SearchResult } from '../lib/api'
import { useDownloads } from '../lib/downloads'
import { useMessages } from '../lib/i18n'
import { useToast } from '../lib/toast'

/** How much of a job is behind it, counting the part-done songs. */
export function jobFraction(job: Job | null | undefined): number {
  if (!job || job.total === 0) return 0
  const moving = job.tracks.reduce(
    (sum, t) => sum + (t.status === 'downloading' ? t.progress : t.status === 'tagging' ? 1 : 0),
    0,
  )
  return Math.min(1, (job.done + job.failed + job.cancelled + moving) / job.total)
}

const RADIUS = 13
const LENGTH = 2 * Math.PI * RADIUS

/** The download button's own progress: a ring that fills around the arrow,
 *  then closes into a tick. Until the first bytes arrive it turns, because
 *  an empty ring looks like a button nobody pressed. */
export function DownloadGlyph({
  state,
  fraction = 0,
}: {
  state: 'idle' | 'waiting' | 'running' | 'done' | 'error'
  fraction?: number
}) {
  const busy = state === 'waiting' || state === 'running'
  const drawn = state === 'waiting' ? 0.22 : Math.max(0.04, fraction)
  return (
    <span className="relative grid size-8 place-items-center">
      {busy && (
        <svg
          viewBox="0 0 32 32"
          aria-hidden
          className={clsx(
            'absolute inset-0 size-full -rotate-90',
            state === 'waiting' && 'animate-spin [animation-duration:1.1s]',
          )}
        >
          <circle
            cx="16"
            cy="16"
            r={RADIUS}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.18"
            strokeWidth="2"
          />
          <circle
            cx="16"
            cy="16"
            r={RADIUS}
            fill="none"
            stroke="var(--signal, var(--color-lime-flash))"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={LENGTH}
            strokeDashoffset={LENGTH * (1 - drawn)}
            className="transition-[stroke-dashoffset] duration-300 ease-out"
          />
        </svg>
      )}
      {state === 'error' ? (
        <TriangleAlert className="size-4 text-danger" />
      ) : state === 'done' ? (
        <Check className="size-4 animate-pop text-[color:var(--signal,var(--color-lime-flash))]" />
      ) : (
        <ArrowDownToLine className={clsx('transition-[scale]', busy ? 'size-3.5' : 'size-4')} />
      )}
    </span>
  )
}

/** One-click "add to download list" button for a track row in any list. */
export function QuickDownload({ result }: { result: SearchResult }) {
  const { startFromResult, entryForUrl, quality } = useDownloads()
  const { push } = useToast()
  const m = useMessages()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const entry = entryForUrl(result.url)
  // Expired is neither running nor available — offer the download again.
  const live = entry && !entry.expired ? entry : null
  const queued = live != null && !live.job?.finished
  const failed =
    error != null || (live?.job?.finished && live.job.done === 0 && live.job.failed > 0)
  const done = !failed && (live?.job?.finished ?? false)
  const fraction = jobFraction(live?.job)

  const handleClick = async () => {
    if (pending) return
    setError(null)
    setPending(true)
    try {
      await startFromResult(result)
    } catch (err) {
      const message = apiError(err, m)
      setError(message)
      push(message, 'error')
    } finally {
      setPending(false)
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      title={
        error ??
        (done
          ? m.quick.done
          : queued
            ? m.quick.running
            : quality === 'original'
              ? m.quick.original
              : m.quick.kbps(quality))
      }
      aria-label={m.quick.download(result.name)}
      className="tap-target grid size-9 shrink-0 place-items-center rounded-full text-ink-400 transition-colors duration-150 hover:bg-fg/[0.08] hover:text-ink-100"
    >
      <DownloadGlyph
        state={
          failed
            ? 'error'
            : done
              ? 'done'
              : queued && fraction > 0
                ? 'running'
                : pending || queued
                  ? 'waiting'
                  : 'idle'
        }
        fraction={fraction}
      />
    </button>
  )
}
