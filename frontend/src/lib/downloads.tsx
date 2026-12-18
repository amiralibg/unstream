import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  cancelJob,
  DEFAULT_QUALITY,
  downloadPlaylist,
  getJobs,
  isQuality,
  jobsStreamUrl,
  resolveUrl,
  retryJob,
  retryTrack,
  startDownload,
  downloadSong,
  type PlaylistTrackInput,
  type Collection,
  type Job,
  type Quality,
  type SearchResult,
  type Track,
} from './api'
import { isDesktop } from './desktop'

/** All the dock needs of a track — the job payload carries ids but no titles.
 *  Narrow because the whole entry goes to localStorage. */
export type DockTrack = Pick<Track, 'id' | 'title'>

/** One download job, tracked until dismissed. Jobs live here (not in a view)
 *  so navigating away never loses them, and are mirrored to localStorage so a
 *  reload doesn't either. */
export interface DownloadEntry {
  jobId: string
  url: string
  name: string
  kind: Collection['kind']
  cover_url: string | null
  tracks: DockTrack[]
  job: Job | null // latest polled backend state
  /** Seconds until the job finishes, estimated from recent poll deltas. */
  etaSeconds: number | null
  /** Quality this job started at — changing the preference later must not
   *  relabel jobs already encoding at the old one. */
  quality: Quality
  startedAt: number
  /** The backend no longer knows this job: swept past its TTL, or lost to a
   *  restart. Last known state is kept, but its download links are dead. */
  expired?: boolean
  /** A cancel is in flight. Only ever true for as long as one request takes —
   *  `storedEntries` clears it on restore, or a tab closed mid-cancel would
   *  come back with a button that never re-enables. */
  cancelling?: boolean
}

interface DownloadSettingsValue {
  /** Audio quality every new job is started at; persisted across sessions. */
  quality: Quality
  setQuality: (quality: Quality) => void
  /** Whether new jobs embed lyrics in the finished files' tags. */
  embedLyrics: boolean
  setEmbedLyrics: (embed: boolean) => void
}

interface DownloadsContextValue extends DownloadSettingsValue {
  entries: DownloadEntry[]
  activeCount: number
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
  start: (url: string, collection: Collection, trackIds?: string[]) => Promise<void>
  /** One-click download of a single search result: resolve, then queue. */
  startFromResult: (result: SearchResult) => Promise<void>
  /** Download every song of one of the person's playlists not yet on disk.
   *  Filed under `playlistDownloadUrl(id)`, so the playlist view can find
   *  its jobs the way an album view finds its own. Resolves to the number
   *  of songs queued. */
  startPlaylist: (playlistId: string, coverUrl: string | null) => Promise<number>
  /** Download one song known only by its metadata — the one being streamed. */
  startSong: (song: PlaylistTrackInput) => Promise<void>
  /** Stop a running job. Rejects if the server wouldn't; callers report it. */
  cancel: (jobId: string) => Promise<void>
  retry: (jobId: string) => Promise<void>
  retryOne: (jobId: string, trackId: string) => Promise<void>
  dismiss: (jobId: string) => void
  clearFinished: () => void
  /** Latest entry started from this URL — lets CollectionView show inline progress. */
  entryForUrl: (url: string) => DownloadEntry | undefined
  /** Every entry started from this URL (per-track jobs share the collection URL). */
  entriesForUrl: (url: string) => DownloadEntry[]
}

const DownloadSettingsContext = createContext<DownloadSettingsValue | null>(null)
const DownloadsContext = createContext<DownloadsContextValue | null>(null)

/** The key a playlist's download jobs are filed under. Not a real link — a
 *  playlist has none — but nothing in the store needs one to be. */
export const playlistDownloadUrl = (playlistId: string) => `playlist:${playlistId}`

/** The key a single song's download is filed under — same idea, so the
 *  player bar can find its job without the song having a link. */
export const songDownloadUrl = (song: PlaylistTrackInput) =>
  `song:${song.title.toLowerCase()}|${(song.artists[0] ?? '').toLowerCase()}`

const MAX_BATCH_IDS = 40

const isFinished = (e: DownloadEntry) => e.job?.finished ?? false
/** Nothing more will ever arrive for this entry, so stop polling it. */
const isSettled = (e: DownloadEntry) => e.expired === true || isFinished(e)

/** Cheap signature of everything the UI renders for a job. Progress is
 *  quantized — a tick that moved a bar by less than half a percent is not a
 *  state change worth re-rendering the whole tree for. */
function jobSignature(job: Job | null, etaSeconds: number | null): string {
  if (!job) return `null:${etaSeconds}`
  const tracks = job.tracks
    .map((t) => `${t.status}:${Math.round(t.progress * 200)}:${t.error ?? ''}`)
    .join(',')
  return `${job.done}/${job.failed}/${job.cancelled}/${job.finished}/${etaSeconds ?? '-'}/${tracks}`
}

const QUALITY_KEY = 'unstream:quality'
const LYRICS_KEY = 'unstream:lyrics'
const JOBS_KEY = 'unstream:jobs'

/** Mirrors DOWNLOADS_TTL_HOURS in backend/app/jobs.py — past this a stored
 *  entry can only ever resolve to "expired", so it is dropped up front.
 *  Desktop keeps far more history: its files live in ~/Music/Unstream with
 *  no server-side sweep (DOWNLOADS_TTL_HOURS=0), so the library outlives
 *  the web's one-day dock. */
const JOBS_TTL_MS = isDesktop() ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000
const MAX_STORED_JOBS = isDesktop() ? 100 : 20

function storedQuality(): Quality {
  try {
    const saved = localStorage.getItem(QUALITY_KEY)
    return isQuality(saved) ? saved : DEFAULT_QUALITY
  } catch {
    return DEFAULT_QUALITY // private mode / storage disabled
  }
}

function storedLyrics(): boolean {
  try {
    return localStorage.getItem(LYRICS_KEY) !== '0'
  } catch {
    return true // private mode / storage disabled
  }
}

/** Jobs from a previous page load, restored with their last polled state so
 *  the dock renders complete before the first tick comes back. */
function storedEntries(): DownloadEntry[] {
  try {
    const raw = localStorage.getItem(JOBS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const cutoff = Date.now() - JOBS_TTL_MS
    return (
      (parsed as DownloadEntry[])
        .filter(
          (e) =>
            e &&
            typeof e.jobId === 'string' &&
            typeof e.startedAt === 'number' &&
            e.startedAt > cutoff,
        )
        // A request cannot survive the page it was made from.
        .map((e) => (e.cancelling ? { ...e, cancelling: false } : e))
    )
  } catch {
    return [] // storage disabled, or a shape from an older release
  }
}

export function DownloadsProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<DownloadEntry[]>(storedEntries)
  const [panelOpen, setPanelOpen] = useState(false)
  const [quality, setQualityState] = useState<Quality>(storedQuality)
  const [embedLyrics, setEmbedLyricsState] = useState<boolean>(storedLyrics)
  const entriesRef = useRef(entries)
  entriesRef.current = entries
  // Read through a ref so `start` stays referentially stable — every
  // download button downstream depends on it.
  const qualityRef = useRef(quality)
  qualityRef.current = quality
  const lyricsRef = useRef(embedLyrics)
  lyricsRef.current = embedLyrics
  // (time, settled-count) samples per job, for ETA estimation.
  const samplesRef = useRef<Map<string, { t: number; settled: number }[]>>(new Map())

  const setQuality = useCallback((next: Quality) => {
    setQualityState(next)
    try {
      localStorage.setItem(QUALITY_KEY, next)
    } catch {
      // Not persisting is survivable; the session still honours the choice.
    }
  }, [])

  const setEmbedLyrics = useCallback((next: boolean) => {
    setEmbedLyricsState(next)
    try {
      localStorage.setItem(LYRICS_KEY, next ? '1' : '0')
    } catch {
      // Not persisting is survivable; the session still honours the choice.
    }
  }, [])

  const start = useCallback(async (url: string, collection: Collection, trackIds?: string[]) => {
    const chosen = qualityRef.current
    const jobId = await startDownload(url, trackIds, chosen, lyricsRef.current)
    const wanted = trackIds ? new Set(trackIds) : null
    setEntries((prev) => [
      ...prev,
      {
        jobId,
        url,
        name: collection.name,
        kind: collection.kind,
        cover_url: collection.cover_url,
        tracks: (wanted
          ? collection.tracks.filter((t) => wanted.has(t.id))
          : collection.tracks
        ).map(({ id, title }) => ({ id, title })),
        job: null,
        etaSeconds: null,
        quality: chosen,
        startedAt: Date.now(),
      },
    ])
    setPanelOpen(true)
  }, [])

  const startFromResult = useCallback(
    async (result: SearchResult) => {
      const existing = entriesRef.current.filter((e) => e.url === result.url).at(-1)
      // Already running at the quality being asked for — just show it. At a
      // different quality it's a different file, so let it queue again.
      if (existing && !isSettled(existing) && existing.quality === qualityRef.current) {
        setPanelOpen(true)
        return
      }
      const collection = await resolveUrl(result.url)
      await start(result.url, collection)
    },
    [start],
  )

  const startPlaylist = useCallback(async (playlistId: string, coverUrl: string | null) => {
    const chosen = qualityRef.current
    const started = await downloadPlaylist(playlistId, chosen, lyricsRef.current)
    setEntries((prev) => [
      ...prev,
      {
        jobId: started.job_id,
        url: playlistDownloadUrl(playlistId),
        name: started.name,
        kind: 'playlist',
        cover_url: coverUrl,
        tracks: started.tracks,
        job: null,
        etaSeconds: null,
        quality: chosen,
        startedAt: Date.now(),
      },
    ])
    setPanelOpen(true)
    return started.tracks.length
  }, [])

  const startSong = useCallback(async (song: PlaylistTrackInput) => {
    const chosen = qualityRef.current
    const started = await downloadSong(song, chosen, lyricsRef.current)
    setEntries((prev) => [
      ...prev,
      {
        jobId: started.job_id,
        url: songDownloadUrl(song),
        name: started.name,
        kind: 'track',
        cover_url: song.cover_url ?? null,
        tracks: started.tracks,
        job: null,
        etaSeconds: null,
        quality: chosen,
        startedAt: Date.now(),
      },
    ])
    setPanelOpen(true)
  }, [])

  const patch = useCallback((jobId: string, changes: Partial<DownloadEntry>) => {
    setEntries((prev) => prev.map((e) => (e.jobId === jobId ? { ...e, ...changes } : e)))
  }, [])

  const cancel = useCallback(
    async (jobId: string) => {
      patch(jobId, { cancelling: true })
      try {
        // The response is the job with everything unfinished already marked
        // cancelled, so the card settles on the click rather than on the tick.
        const job = await cancelJob(jobId)
        samplesRef.current.delete(jobId)
        patch(jobId, { job, etaSeconds: null, cancelling: false })
      } catch (err) {
        patch(jobId, { cancelling: false })
        throw err
      }
    },
    [patch],
  )

  const retry = useCallback(
    async (jobId: string) => {
      const job = await retryJob(jobId)
      patch(jobId, { job, expired: false, etaSeconds: null })
    },
    [patch],
  )

  const retryOne = useCallback(
    async (jobId: string, trackId: string) => {
      const job = await retryTrack(jobId, trackId)
      patch(jobId, { job, expired: false })
    },
    [patch],
  )

  const dismiss = useCallback((jobId: string) => {
    setEntries((prev) => prev.filter((e) => e.jobId !== jobId))
  }, [])

  const clearFinished = useCallback(() => {
    setEntries((prev) => prev.filter((e) => !isSettled(e)))
  }, [])

  // Merge a batch of backend job snapshots into state, retiring any watched
  // job id absent from the backend response.
  const applySnapshot = useCallback((watchedIds: string[], polled: Job[]) => {
    const fresh = new Map(polled.map((job) => [job.id, job]))
    const missing = new Set(watchedIds.filter((id) => !fresh.has(id)))
    if (fresh.size === 0 && missing.size === 0) return

    const now = Date.now()
    setEntries((prev) => {
      let changed = false
      const next = prev.map((e) => {
        if (missing.has(e.jobId)) {
          samplesRef.current.delete(e.jobId)
          if (!e.expired || e.etaSeconds !== null) {
            changed = true
            return { ...e, expired: true, etaSeconds: null }
          }
          return e
        }
        const job = fresh.get(e.jobId)
        if (!job) return e
        // ETA: settle-rate over a ~45s sliding window of updates.
        const settled = job.done + job.failed
        const samples = samplesRef.current.get(e.jobId) ?? []
        samples.push({ t: now, settled })
        while (samples.length > 2 && now - samples[0].t > 45000) samples.shift()
        let etaSeconds: number | null = null
        if (job.finished) {
          samplesRef.current.delete(e.jobId)
        } else {
          samplesRef.current.set(e.jobId, samples)
          const first = samples[0]
          const dt = (now - first.t) / 1000
          const dSettled = settled - first.settled
          if (dt > 3 && dSettled > 0) {
            etaSeconds = Math.max(1, Math.round((job.total - settled) / (dSettled / dt)))
          }
        }
        if (e.job !== job || e.etaSeconds !== etaSeconds) {
          if (jobSignature(e.job, e.etaSeconds) !== jobSignature(job, etaSeconds)) {
            changed = true
            return { ...e, job, etaSeconds }
          }
        }
        return e
      })
      return changed ? next : prev
    })
  }, [])

  // Stable string key of unsettled job IDs: when empty, zero timers and zero
  // EventSource connections run.
  const pendingKey = useMemo(
    () =>
      entries
        .filter((e) => !isSettled(e))
        .map((e) => e.jobId)
        .join(','),
    [entries],
  )

  // Live updates via SSE (`/api/jobs/stream`) when jobs are active, with
  // automatic chunking (<=40 ids per batch so MAX_POLL_IDS never falsely
  // expires entries) and graceful polling fallback if SSE fails.
  useEffect(() => {
    if (!pendingKey) return
    const allIds = pendingKey.split(',').filter(Boolean)
    if (allIds.length === 0) return

    let closed = false
    let pollTimer: ReturnType<typeof setInterval> | null = null
    let sseErrors = 0
    let pollFailures = 0
    const sources: EventSource[] = []

    const chunks: string[][] = []
    for (let i = 0; i < allIds.length; i += MAX_BATCH_IDS) {
      chunks.push(allIds.slice(i, i + MAX_BATCH_IDS))
    }

    const pollOnce = async () => {
      if (closed || (typeof document !== 'undefined' && document.hidden)) return
      try {
        for (const batch of chunks) {
          const polled = await getJobs(batch)
          if (closed) return
          applySnapshot(batch, polled)
        }
        if (pollFailures > 0) {
          pollFailures = 0
          startPolling(1200)
        }
      } catch {
        pollFailures += 1
        if (pollFailures === 2) startPolling(3000)
      }
    }

    const stopSSE = () => {
      for (const es of sources) es.close()
      sources.length = 0
    }

    const startPolling = (ms: number) => {
      if (pollTimer) clearInterval(pollTimer)
      pollTimer = setInterval(() => void pollOnce(), ms)
    }

    const startSSE = () => {
      stopSSE()
      if (typeof EventSource === 'undefined') {
        void pollOnce()
        startPolling(1200)
        return
      }
      for (const batch of chunks) {
        const es = new EventSource(jobsStreamUrl(batch))
        es.onmessage = (ev) => {
          if (closed) return
          sseErrors = 0
          try {
            const parsed = JSON.parse(ev.data) as { jobs?: Job[] }
            if (Array.isArray(parsed.jobs)) applySnapshot(batch, parsed.jobs)
          } catch {
            // ignore malformed frame
          }
        }
        es.addEventListener('done', () => {
          es.close()
        })
        es.onerror = () => {
          if (closed) return
          sseErrors += 1
          if (sseErrors >= 2) {
            // Fall back to adaptive polling if a proxy blocks SSE.
            stopSSE()
            void pollOnce()
            startPolling(1200)
          }
        }
        sources.push(es)
      }
    }

    startSSE()

    const onVisible = () => {
      if (!document.hidden && !closed) {
        if (pollTimer) void pollOnce()
        else if (sources.every((s) => s.readyState === EventSource.CLOSED)) startSSE()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      closed = true
      stopSSE()
      if (pollTimer) clearInterval(pollTimer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [pendingKey, applySnapshot])

  // Debounced persistence to localStorage so active progress ticks don't
  // synchronously serialize the entire queue on every frame/event.
  useEffect(() => {
    const flush = () => {
      try {
        const latest = entriesRef.current
        if (latest.length === 0) localStorage.removeItem(JOBS_KEY)
        else localStorage.setItem(JOBS_KEY, JSON.stringify(latest.slice(-MAX_STORED_JOBS)))
      } catch {
        // Quota or private mode; the session still tracks everything in memory.
      }
    }
    const timer = setTimeout(flush, 500)
    window.addEventListener('pagehide', flush)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pagehide', flush)
    }
  }, [entries])

  const activeCount = useMemo(() => entries.filter((e) => !isSettled(e)).length, [entries])

  const entriesByUrl = useMemo(() => {
    const map = new Map<string, DownloadEntry[]>()
    for (const e of entries) {
      const list = map.get(e.url)
      if (list) list.push(e)
      else map.set(e.url, [e])
    }
    return map
  }, [entries])

  const entriesForUrl = useCallback((url: string) => entriesByUrl.get(url) ?? [], [entriesByUrl])

  const entryForUrl = useCallback((url: string) => entriesByUrl.get(url)?.at(-1), [entriesByUrl])

  const settingsValue = useMemo<DownloadSettingsValue>(
    () => ({ quality, setQuality, embedLyrics, setEmbedLyrics }),
    [quality, setQuality, embedLyrics, setEmbedLyrics],
  )

  const value = useMemo(
    () => ({
      entries,
      activeCount,
      panelOpen,
      setPanelOpen,
      quality,
      setQuality,
      embedLyrics,
      setEmbedLyrics,
      start,
      startFromResult,
      startPlaylist,
      startSong,
      cancel,
      retry,
      retryOne,
      dismiss,
      clearFinished,
      entryForUrl,
      entriesForUrl,
    }),
    [
      entries,
      activeCount,
      panelOpen,
      quality,
      setQuality,
      embedLyrics,
      setEmbedLyrics,
      start,
      startFromResult,
      startPlaylist,
      startSong,
      cancel,
      retry,
      retryOne,
      dismiss,
      clearFinished,
      entryForUrl,
      entriesForUrl,
    ],
  )

  return (
    <DownloadSettingsContext.Provider value={settingsValue}>
      <DownloadsContext.Provider value={value}>{children}</DownloadsContext.Provider>
    </DownloadSettingsContext.Provider>
  )
}

export function useDownloadSettings(): DownloadSettingsValue {
  const ctx = useContext(DownloadSettingsContext)
  if (!ctx) throw new Error('useDownloadSettings must be used inside <DownloadsProvider>')
  return ctx
}

export function useDownloads(): DownloadsContextValue {
  const ctx = useContext(DownloadsContext)
  if (!ctx) throw new Error('useDownloads must be used inside <DownloadsProvider>')
  return ctx
}
