import { useMemo, useState, type CSSProperties } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  Archive,
  Check,
  Download,
  FolderOpen,
  Link2,
  ListPlus,
  LoaderCircle,
  Pause,
  Play,
  X,
} from 'lucide-react'
import clsx from 'clsx'
import {
  apiError,
  jobZipUrl,
  trackInput,
  type Collection,
  type JobTrack,
  type Track,
} from '../lib/api'
import { isDesktop, openFolder, revealFile } from '../lib/desktop'
import { useCoverColor } from '../lib/coverColor'
import { useDownloads } from '../lib/downloads'
import { faNumerals, useLocale, useMessages, useStartAlign } from '../lib/i18n'
import { useOptionalPlayer } from '../lib/player'
import { streamQueueItem, useAddToPlaylist } from '../lib/playlists'
import { useToast } from '../lib/toast'
import { useVirtualRows } from '../lib/virtual'
import { Artwork } from './Artwork'
import { buttonStyle } from './DesktopPage'
import { LyricsSheet } from './LyricsSheet'
import { SongMenu } from './SongMenu'
import { TrackRow } from './TrackRow'
import './record.css'

const COLLECTION_ROW_HEIGHT = 56
const VIRTUALIZE_THRESHOLD = 40

interface Props {
  url: string
  collection: Collection
}

export function CollectionView({ url, collection }: Props) {
  const m = useMessages()
  const startAlign = useStartAlign()
  // Downloads live in the global store, so they keep running (and stay
  // visible in the dock) when the user navigates to another search.
  // A collection can spawn several jobs for the same URL — one "Download
  // all" plus any number of single-track ones — so merge them all here.
  const downloads = useDownloads()
  const { push } = useToast()
  // Expired jobs (files swept, or the server restarted) are dropped rather
  // than merged: their per-track links 404, and the honest thing for this
  // view to show is an album that is simply ready to download again.
  const entries = downloads.entriesForUrl(url).filter((e) => !e.expired)

  // Tracks the user ticked to download as one batch.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [copied, setCopied] = useState(false)
  // Track whose lyrics sheet is open, if any.
  const [lyricsTrack, setLyricsTrack] = useState<Track | null>(null)
  // Only the desktop mounts a player; the web keeps its previews.
  const player = useOptionalPlayer()
  const saveAsPlaylist = useAddToPlaylist()
  const streamItems = () => collection.tracks.map(streamQueueItem)
  const collectionPlaying =
    player !== null && collection.tracks.some((t) => player.current?.id === streamQueueItem(t).id)

  const copyLink = async () => {
    const share = `${window.location.origin}/?url=${encodeURIComponent(url)}`
    try {
      await navigator.clipboard.writeText(share)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
      push(m.collection.copied, 'success')
    } catch {
      push(m.collection.copyFailed, 'error')
    }
  }

  const toggleSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const selectAll = () => setSelected(new Set(collection.tracks.map((t) => t.id)))
  const clearSelection = () => setSelected(new Set())

  const start = useMutation({
    mutationFn: () => downloads.start(url, collection),
    onSuccess: () => push(m.collection.queuedAll(collection.tracks.length, collection.name)),
    onError: (err) => push(apiError(err, m), 'error'),
  })

  const startSelected = useMutation({
    mutationFn: (ids: string[]) => downloads.start(url, collection, ids),
    onSuccess: (_data, ids) => {
      clearSelection()
      push(m.collection.queuedSome(ids.length))
    },
    onError: (err) => push(apiError(err, m), 'error'),
  })

  const startTrack = useMutation({
    mutationFn: (track: Props['collection']['tracks'][number]) =>
      downloads.start(
        url,
        { ...collection, name: track.title, cover_url: track.cover_url ?? collection.cover_url },
        [track.id],
      ),
    onSuccess: (_data, track) => push(m.collection.queuedOne(track.title)),
    onError: (err) => push(apiError(err, m), 'error'),
  })

  // Latest job state per track id, plus which job it belongs to (for the
  // per-track mp3 link). Later entries win.
  const jobTracks = useMemo(() => {
    const map = new Map<string, { jobId: string; state: JobTrack }>()
    for (const entry of entries) {
      for (const t of entry.job?.tracks ?? []) {
        map.set(t.id, { jobId: entry.jobId, state: t })
      }
    }
    return map
  }, [entries])

  const totalMs = collection.tracks.reduce((sum, t) => sum + t.duration_ms, 0)
  const running = entries.some((e) => !e.job?.finished)
  const settled = entries.reduce((n, e) => n + (e.job ? e.job.done + e.job.failed : 0), 0)
  const queuedTotal = entries.reduce((n, e) => n + (e.job?.total ?? e.tracks.length), 0)
  const doneTotal = entries.reduce((n, e) => n + (e.job?.done ?? 0), 0)
  const failedTotal = entries.reduce((n, e) => n + (e.job?.failed ?? 0), 0)
  const allFinished = entries.length > 0 && !running
  const allTracksDone = collection.tracks.every((t) => jobTracks.get(t.id)?.state.status === 'done')
  // ZIP covers one job on the web; on desktop the files are already on disk so
  // we offer "Open folder" instead of creating a redundant archive.
  const desktop = isDesktop()
  const { dir } = useLocale()
  const ambient = useCoverColor(collection.cover_url, url)
  const zipEntry = [...entries].reverse().find((e) => (e.job?.done ?? 0) > 0)
  const shouldVirtualize = collection.tracks.length > VIRTUALIZE_THRESHOLD
  const virtualRows = useVirtualRows({
    count: shouldVirtualize ? collection.tracks.length : 0,
    rowHeight: COLLECTION_ROW_HEIGHT,
  })

  return (
    <section>
      <div
        className="mb-2 flex flex-wrap items-center gap-5 rounded-panel p-5 transition-[background] duration-500 sm:p-6"
        style={
          ambient
            ? {
                background: `radial-gradient(ellipse 75% 130% at ${dir === 'rtl' ? '85%' : '15%'} 0%, color-mix(in srgb, ${ambient.primary} 28%, transparent), transparent 72%)`,
              }
            : undefined
        }
      >
        <div
          className="sleeve size-24 sm:size-28"
          data-spinning={running || (collectionPlaying && player.playing)}
        >
          <span className="sleeve-record" aria-hidden="true">
            <span className="sleeve-spin">
              {collection.cover_url && <img src={collection.cover_url} alt="" />}
            </span>
          </span>
          <Artwork
            src={collection.cover_url ?? undefined}
            hasCover={Boolean(collection.cover_url)}
            rounded="rounded-btn"
            className="size-full shadow-[4px_0_14px_rgb(0_0_0/0.25)]"
            iconClassName="size-8"
          />
        </div>

        {/* basis keeps the title from being crushed on phones — the buttons
            wrap to their own row instead of truncating the name */}
        <div className="min-w-0 grow basis-40">
          <span className="text-micro text-ink-400">{m.collection.kinds[collection.kind]}</span>
          <h2
            className={clsx(
              'mt-0.5 truncate font-display text-title font-bold',
              faNumerals(collection.name),
              startAlign,
            )}
            dir="auto"
          >
            {collection.name}
          </h2>
          <p className="mt-1 text-mini text-ink-300">
            <span dir="auto">{collection.owner}</span>
            <span className="mx-1.5 text-ink-600">·</span>
            {m.collection.trackCount(collection.tracks.length)}
            {totalMs > 0 && (
              <>
                <span className="mx-1.5 text-ink-600">·</span>
                {m.collection.duration(totalMs)}
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {player && collection.tracks.length > 0 && (
            <>
              <button
                type="button"
                onClick={() =>
                  collectionPlaying ? player.toggle() : player.playQueue(streamItems(), 0)
                }
                title={collectionPlaying && player.playing ? m.player.pause : m.player.playFull}
                aria-label={
                  collectionPlaying && player.playing ? m.player.pause : m.player.playFull
                }
                className={clsx(buttonStyle.primary, 'w-9 px-0')}
              >
                {collectionPlaying && player.playing ? (
                  <Pause className="size-4 fill-current" />
                ) : (
                  <Play className="size-4 translate-x-px fill-current" />
                )}
              </button>
              <button
                type="button"
                disabled={saveAsPlaylist.isPending}
                onClick={() =>
                  saveAsPlaylist.mutate({
                    target: { create: collection.name || m.playlists.title },
                    songs: collection.tracks.map(trackInput),
                  })
                }
                title={m.playlists.addAllTo}
                aria-label={m.playlists.addAllTo}
                className={buttonStyle.icon}
              >
                {saveAsPlaylist.isPending ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <ListPlus className="size-4" />
                )}
              </button>
            </>
          )}
          <button
            onClick={copyLink}
            title={m.collection.copy}
            aria-label={m.collection.copyShort}
            className={buttonStyle.icon}
          >
            {copied ? (
              <Check className="size-4 animate-pop text-lime-flash" />
            ) : (
              <Link2 className="size-4" />
            )}
          </button>
          {zipEntry &&
            (desktop ? (
              <button
                type="button"
                onClick={() => {
                  const firstDone = zipEntry.job?.tracks.find((t) => t.path)
                  if (firstDone?.path) void revealFile(firstDone.path)
                  else if (zipEntry.job?.dir) void openFolder(zipEntry.job.dir)
                }}
                className={buttonStyle.quiet}
              >
                <FolderOpen className="size-4" />
                {m.dock.openFolder}
              </button>
            ) : (
              (zipEntry.job?.total ?? zipEntry.tracks.length) > 1 && (
                <a href={jobZipUrl(zipEntry.jobId)} download className={buttonStyle.quiet}>
                  <Archive className="size-4" />
                  ZIP ({m.app.num(zipEntry.job!.done)})
                </a>
              )
            ))}
          {selected.size > 0 ? (
            <>
              <button
                onClick={clearSelection}
                title={m.collection.clearSelection}
                aria-label={m.collection.clearSelection}
                className={buttonStyle.icon}
              >
                <X className="size-4" />
              </button>
              <button
                onClick={() => startSelected.mutate([...selected])}
                disabled={startSelected.isPending}
                className={buttonStyle.primary}
              >
                {startSelected.isPending ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Download className="size-4" />
                )}
                {m.collection.downloadSelected(selected.size)}
              </button>
            </>
          ) : (
            (running || !allTracksDone) && (
              <button
                onClick={() => start.mutate()}
                disabled={start.isPending || running}
                className={buttonStyle.primary}
              >
                {running || start.isPending ? (
                  <>
                    <LoaderCircle className="size-4 animate-spin" />
                    {entries.length > 0
                      ? `${m.app.num(settled)}/${m.app.num(queuedTotal)}`
                      : m.collection.starting}
                  </>
                ) : (
                  <>
                    <Download className="size-4" />
                    {m.collection.downloadAll}
                  </>
                )}
              </button>
            )
          )}
        </div>
      </div>

      {(start.isError || startTrack.isError || startSelected.isError) && (
        <p
          role="alert"
          className="animate-fade-up border-b border-ink-800 bg-danger/10 px-5 py-3 text-mini text-danger"
        >
          {apiError(start.error ?? startTrack.error ?? startSelected.error, m)}
        </p>
      )}

      {/* Taller on a phone so the action's 44px hit area is contained by the
          row — left at py-2 it would reach past the divider and swallow taps
          meant for the first track's buttons. */}
      {collection.tracks.length > 1 && (
        <div className="flex items-center justify-between gap-3 px-2.5 py-3 sm:py-2">
          {/* min-w-0 lets this shrink instead of shoving the action out of the
              row; the action itself never wraps, so "Select all" can't break
              across two lines the way it did at phone width. */}
          <span className="min-w-0 text-xs text-ink-400 tabular-nums">
            {selected.size > 0 ? (
              m.collection.selectedOf(selected.size, collection.tracks.length)
            ) : (
              <>
                {m.collection.trackCount(collection.tracks.length)}
                <span className="mx-1.5 text-ink-600">·</span>
                {/* The same instruction, at two lengths — the long one has no
                    room on a phone, and truncating it would cut mid-sentence. */}
                <span className="sm:hidden">{m.collection.tickShort}</span>
                <span className="hidden sm:inline">{m.collection.tickLong}</span>
              </>
            )}
          </span>
          <button
            onClick={selected.size === collection.tracks.length ? clearSelection : selectAll}
            className="tap-target shrink-0 text-mini font-medium whitespace-nowrap text-ink-300 transition hover:text-ink-100"
          >
            {selected.size === collection.tracks.length
              ? m.collection.clearAll
              : m.collection.selectAll}
          </button>
        </div>
      )}

      {shouldVirtualize ? (
        <div
          ref={virtualRows.scrollRef}
          onScroll={virtualRows.onScroll}
          className="max-h-[68vh] overflow-y-auto"
        >
          <div style={{ height: virtualRows.totalHeight }} className="relative">
            <ol
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${virtualRows.offsetTop}px)` }}
            >
              {collection.tracks.slice(virtualRows.start, virtualRows.end).map((track, offset) => {
                const index = virtualRows.start + offset
                const tj = jobTracks.get(track.id)
                const queuing = startTrack.isPending && startTrack.variables?.id === track.id
                return (
                  <TrackRow
                    key={`${track.id}-${index}`}
                    style={{ height: COLLECTION_ROW_HEIGHT }}
                    index={index + 1}
                    flight={player ? streamQueueItem(track).id : undefined}
                    track={track}
                    jobId={tj?.jobId ?? null}
                    state={tj?.state}
                    downloading={queuing}
                    onDownload={tj ? undefined : () => startTrack.mutate(track)}
                    selected={selected.has(track.id)}
                    onToggleSelect={() => toggleSelect(track.id)}
                    onLyrics={() => setLyricsTrack(track)}
                    onPlay={
                      player
                        ? () => {
                            const id = streamQueueItem(track).id
                            if (player.current?.id === id) player.toggle()
                            else player.playQueue(streamItems(), index)
                          }
                        : undefined
                    }
                    playback={
                      player
                        ? {
                            active: player.current?.id === streamQueueItem(track).id,
                            playing: player.playing,
                            loading: player.loading,
                          }
                        : undefined
                    }
                    menu={
                      player ? (
                        <SongMenu
                          songs={() => [trackInput(track)]}
                          items={() => [streamQueueItem(track)]}
                          className="tap-target grid size-9 shrink-0 place-items-center rounded-full text-ink-400 transition-[background-color,color,opacity] duration-150 hover:bg-fg/[0.08] hover:text-ink-100 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100"
                        />
                      ) : undefined
                    }
                  />
                )
              })}
            </ol>
          </div>
        </div>
      ) : (
        <ol className="stagger">
          {collection.tracks.map((track, index) => {
            const tj = jobTracks.get(track.id)
            const queuing = startTrack.isPending && startTrack.variables?.id === track.id
            return (
              <TrackRow
                key={`${track.id}-${index}`}
                style={{ '--i': index } as CSSProperties}
                index={index + 1}
                flight={player ? streamQueueItem(track).id : undefined}
                track={track}
                jobId={tj?.jobId ?? null}
                state={tj?.state}
                downloading={queuing}
                onDownload={tj ? undefined : () => startTrack.mutate(track)}
                selected={selected.has(track.id)}
                onToggleSelect={
                  collection.tracks.length > 1 ? () => toggleSelect(track.id) : undefined
                }
                onLyrics={() => setLyricsTrack(track)}
                onPlay={
                  player
                    ? () => {
                        const id = streamQueueItem(track).id
                        if (player.current?.id === id) player.toggle()
                        else player.playQueue(streamItems(), index)
                      }
                    : undefined
                }
                playback={
                  player
                    ? {
                        active: player.current?.id === streamQueueItem(track).id,
                        playing: player.playing,
                        loading: player.loading,
                      }
                    : undefined
                }
                menu={
                  player ? (
                    <SongMenu
                      songs={() => [trackInput(track)]}
                      items={() => [streamQueueItem(track)]}
                      className="tap-target grid size-9 shrink-0 place-items-center rounded-full text-ink-400 transition-[background-color,color,opacity] duration-150 hover:bg-fg/[0.08] hover:text-ink-100 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100"
                    />
                  ) : undefined
                }
              />
            )
          })}
        </ol>
      )}

      {allFinished && (
        <p className="flex animate-fade-up items-center gap-2 px-2.5 py-3.5 text-mini text-ink-300">
          <Check className="size-4 shrink-0 text-lime-flash" />
          {m.collection.finished(doneTotal, queuedTotal)}
          {failedTotal > 0 && (
            <span className="text-danger">· {m.collection.failedCount(failedTotal)}</span>
          )}
        </p>
      )}

      {lyricsTrack && <LyricsSheet track={lyricsTrack} onClose={() => setLyricsTrack(null)} />}
    </section>
  )
}
