import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Captions, Play, RefreshCw, Search, Shuffle, X } from 'lucide-react'
import clsx from 'clsx'
import {
  apiError,
  getLibrary,
  libraryCoverUrl,
  libraryFileUrl,
  libraryInput,
  type LibraryTrack,
} from '../lib/api'
import { fmtDuration } from '../lib/format'
import { faNumerals, useMessages, useStartAlign } from '../lib/i18n'
import { usePlayer, type QueueItem } from '../lib/player'
import { useVirtualRows } from '../lib/virtual'
import { Artwork, PlayOverlay } from './Artwork'
import { buttonStyle, DesktopPage, EmptyState } from './DesktopPage'
import { Segmented } from './Segmented'
import { SongMenu } from './SongMenu'

export function toQueueItem(track: LibraryTrack): QueueItem {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    duration_ms: track.duration_ms,
    url: libraryFileUrl(track.id),
    coverUrl: track.has_cover ? libraryCoverUrl(track.id) : undefined,
    hasCover: track.has_cover,
    song: libraryInput(track),
    hasLyrics: track.has_lyrics,
  }
}

type SortKey = 'recent' | 'title' | 'artist'

const ROW_HEIGHT = 56
const libraryCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function DesktopLibraryView() {
  const m = useMessages()
  const startAlign = useStartAlign()
  const { current, playing, playQueue, toggle, shuffle, toggleShuffle } = usePlayer()
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<SortKey>('recent')
  const query = useDeferredValue(filter)

  const {
    data: tracks,
    isPending,
    isError,
    error,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['library'],
    queryFn: getLibrary,
    staleTime: 30_000,
    retry: false,
  })

  const visible = useMemo(() => {
    if (!tracks) return []
    const q = query.trim().toLowerCase()
    const rows = q
      ? tracks.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            t.album.toLowerCase().includes(q),
        )
      : tracks
    if (sort === 'recent') return rows
    const by = sort === 'title' ? (t: LibraryTrack) => t.title : (t: LibraryTrack) => t.artist
    return [...rows].sort((a, b) => libraryCollator.compare(by(a), by(b)))
  }, [tracks, query, sort])

  const rows = useVirtualRows({ count: visible.length, rowHeight: ROW_HEIGHT })
  const { scrollRef, onScroll } = rows

  // Reset scroll offset when filter or sort changes so the user doesn't land
  // stranded below a shorter filtered list.
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0
      onScroll()
    }
  }, [query, sort, scrollRef, onScroll])

  const playAt = (at: number) => {
    if (visible.length === 0) return
    playQueue(visible.map(toQueueItem), at)
  }

  const shuffleAll = () => {
    if (visible.length === 0) return
    if (!shuffle) toggleShuffle()
    playAt(Math.floor(Math.random() * visible.length))
  }

  const sorts: { id: SortKey; label: string }[] = [
    { id: 'recent', label: m.player.sortRecent },
    { id: 'title', label: m.player.sortTitle },
    { id: 'artist', label: m.player.sortArtist },
  ]

  const empty = tracks !== undefined && tracks.length === 0

  return (
    <DesktopPage
      title={m.desktopNav.library}
      meta={!empty && tracks ? m.player.trackCount(visible.length) : undefined}
      scrollRef={rows.scrollRef}
      onScroll={rows.onScroll}
      actions={
        !empty && (
          <>
            <label className="flex h-9 items-center gap-2 rounded-full bg-fg/[0.06] px-3.5 text-ink-400 focus-within:bg-fg/[0.09] focus-within:text-ink-100">
              <Search className="size-3.5 shrink-0" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={m.player.searchLibrary}
                aria-label={m.player.searchLibrary}
                dir="auto"
                className="w-36 bg-transparent text-mini text-ink-100 outline-none placeholder:text-ink-400 sm:w-44"
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter('')}
                  aria-label={m.form.clear}
                  className="grid size-5 place-items-center rounded-full hover:text-ink-100"
                >
                  <X className="size-3" />
                </button>
              )}
            </label>
            <Segmented
              label={m.player.sortRecent}
              value={sort}
              onChange={setSort}
              options={sorts.map(({ id, label }) => ({ value: id, content: label }))}
            />
            <button
              type="button"
              onClick={() => void refetch()}
              title={m.player.refresh}
              aria-label={m.player.refresh}
              className={buttonStyle.icon}
            >
              <RefreshCw className={clsx('size-3.5', isFetching && 'animate-spin')} />
            </button>
            <button
              type="button"
              onClick={shuffleAll}
              disabled={visible.length === 0}
              title={m.player.shuffleAll}
              aria-label={m.player.shuffleAll}
              className={buttonStyle.icon}
            >
              <Shuffle className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => playAt(0)}
              disabled={visible.length === 0}
              className={buttonStyle.primary}
            >
              <Play className="size-3.5 translate-x-[0.5px] fill-current" />
              {m.player.playAll}
            </button>
          </>
        )
      }
    >
      {isPending ? (
        <ul>
          {Array.from({ length: 9 }, (_, i) => (
            <li key={i} className="flex items-center gap-3.5 px-2.5" style={{ height: ROW_HEIGHT }}>
              <span className="shimmer size-10 rounded-ctl" />
              <span
                className="shimmer h-3 rounded"
                style={{ width: `${[34, 26, 40, 30][i % 4]}%` }}
              />
            </li>
          ))}
        </ul>
      ) : isError ? (
        <EmptyState title={apiError(error, m)}>
          <button type="button" onClick={() => void refetch()} className={buttonStyle.quiet}>
            <RefreshCw className="size-3.5" />
            {m.player.refresh}
          </button>
        </EmptyState>
      ) : visible.length === 0 ? (
        <EmptyState
          title={empty ? m.player.empty : m.player.noMatches}
          hint={empty ? m.player.emptyHint : undefined}
        />
      ) : (
        <div style={{ height: rows.totalHeight }} className="relative -mx-2.5">
          <ul
            className="absolute inset-x-0 top-0"
            style={{ transform: `translateY(${rows.offsetTop}px)` }}
          >
            {visible.slice(rows.start, rows.end).map((track, i) => {
              const at = rows.start + i
              const active = current?.id === track.id
              return (
                <li
                  key={track.id}
                  style={{ height: ROW_HEIGHT }}
                  className={clsx(
                    'group flex items-center gap-2 rounded-btn pe-2',
                    active ? 'bg-fg/[0.07]' : 'hover:bg-fg/[0.045]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => (active ? toggle() : playAt(at))}
                    className="flex h-full min-w-0 flex-1 items-center gap-3.5 ps-2.5 text-start"
                  >
                    <Artwork
                      src={track.has_cover ? libraryCoverUrl(track.id) : undefined}
                      hasCover={track.has_cover}
                      flight={track.id}
                      className="size-10"
                      overlay={<PlayOverlay active={active} playing={playing} />}
                    />
                    <span className={clsx('min-w-0 flex-1', startAlign)}>
                      <span
                        className={clsx(
                          'block truncate text-mini font-medium text-ink-100',
                          faNumerals(track.title),
                        )}
                        dir="auto"
                      >
                        {track.title}
                      </span>
                      <span
                        className={clsx(
                          'block truncate text-micro text-ink-400',
                          faNumerals(track.artist || m.player.unknownArtist),
                        )}
                        dir="auto"
                      >
                        {track.artist || m.player.unknownArtist}
                      </span>
                    </span>
                    <span
                      className={clsx(
                        'hidden w-[32%] truncate text-micro text-ink-400 md:block',
                        startAlign,
                        faNumerals(track.album),
                      )}
                      dir="auto"
                    >
                      {track.album}
                    </span>
                    <Captions
                      className={clsx('size-3.5 text-ink-500', !track.has_lyrics && 'invisible')}
                      aria-label={track.has_lyrics ? m.lyrics.label : undefined}
                    />
                    <span
                      className="w-10 shrink-0 text-end text-micro tabular-nums text-ink-400"
                      dir="ltr"
                    >
                      {fmtDuration(track.duration_ms, m)}
                    </span>
                  </button>
                  <SongMenu
                    songs={() => [libraryInput(track)]}
                    items={() => [toQueueItem(track)]}
                    label={m.player.more}
                    className="grid size-8 shrink-0 place-items-center rounded-full text-ink-400 opacity-0 transition hover:bg-fg/[0.08] hover:text-ink-100 focus-visible:opacity-100 group-hover:opacity-100"
                  />
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </DesktopPage>
  )
}
