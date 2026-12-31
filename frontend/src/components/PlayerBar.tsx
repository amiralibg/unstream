import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion, type PanInfo } from 'motion/react'
import {
  Captions,
  ListMusic,
  ListPlus,
  ChevronUp,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  TriangleAlert,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import clsx from 'clsx'
import { apiError, type PlaylistTrackInput } from '../lib/api'
import { useCoverColor } from '../lib/coverColor'
import { songDownloadUrl, useDownloads } from '../lib/downloads'
import { faNumerals, useMessages, useStartAlign } from '../lib/i18n'
import type { Messages } from '../lib/locales/en'
import { flyCover } from '../lib/flight'
import { EASE_OUT, SPRING_SNAPPY } from '../lib/motion'
import { usePlayer, usePlayerTime, usePlayerVolume } from '../lib/player'
import { useToast } from '../lib/toast'
import { Artwork, PlayingBars } from './Artwork'
import './player.css'
import { DownloadGlyph, jobFraction } from './QuickDownload'
import { QueuePanel } from './QueuePanel'
import { SongMenu } from './SongMenu'

function clock(seconds: number, m: Messages): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--'
  const total = Math.floor(seconds)
  const min = Math.floor(total / 60)
  const sec = String(total % 60).padStart(2, '0')
  return `${m.app.num(min)}:${m.app.num(sec)}`
}

/** The scrubber and its clock, alone in their own component, with a subtle
 *  desktop hover-time preview tooltip. */
function Scrubber({ m }: { m: Messages }) {
  const { time, duration } = usePlayerTime()
  const { seekTo } = usePlayer()
  const max = duration > 0 ? duration : 0
  const progress = max > 0 ? Math.min(1, time / max) : 0
  const [hover, setHover] = useState<{ pct: number; seconds: number } | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)

  return (
    <div
      dir="ltr"
      className="player-seek flex w-full min-w-0 items-center gap-2.5 max-sm:col-span-2 sm:col-start-2 sm:row-start-2"
    >
      <span className="shrink-0 text-micro tabular-nums text-ink-300">{clock(time, m)}</span>
      <div
        ref={trackRef}
        className="relative flex min-w-0 flex-1 items-center"
        onMouseMove={(e) => {
          if (max <= 0 || !trackRef.current) return
          const rect = trackRef.current.getBoundingClientRect()
          const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
          setHover({ pct, seconds: pct * max })
        }}
        onMouseLeave={() => setHover(null)}
      >
        {hover && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-7 hidden -translate-x-1/2 rounded-ctl border border-fg/10 bg-ink-900/95 px-1.5 py-0.5 text-micro font-medium tabular-nums text-ink-100 shadow-lg backdrop-blur-md sm:block"
            style={{ left: `${hover.pct * 100}%` }}
          >
            {clock(hover.seconds, m)}
          </span>
        )}
        <input
          type="range"
          min={0}
          max={max}
          step={0.5}
          value={Math.min(time, max || time)}
          onChange={(e) => seekTo(Number(e.target.value))}
          aria-label={m.player.seek}
          dir="ltr"
          className="h-1 w-full cursor-pointer appearance-none rounded-full"
          style={{
            background: `linear-gradient(to right, var(--signal,var(--color-lime-flash)) ${progress * 100}%, color-mix(in oklab, var(--color-fg) 10%, transparent) ${progress * 100}%)`,
          }}
        />
      </div>
      <span className="shrink-0 text-micro tabular-nums text-ink-300">{clock(max, m)}</span>
    </div>
  )
}

function IslandProgress() {
  const { time, duration } = usePlayerTime()
  const fraction = duration > 0 ? Math.max(0, Math.min(1, time / duration)) : 0
  return (
    <span aria-hidden="true" className="island-progress sm:hidden">
      <span className="wave-fill" style={{ transform: `translateX(${(fraction - 1) * 100}%)` }}>
        <svg viewBox="0 0 24 128" preserveAspectRatio="none">
          <path
            fill="currentColor"
            fillOpacity=".19"
            d="M0 0H12C38 32 -14 32 12 64S-14 96 12 128H0Z"
          />
          <path
            fill="none"
            stroke="currentColor"
            strokeOpacity=".56"
            strokeWidth="1.25"
            d="M12 0C38 32 -14 32 12 64S-14 96 12 128"
          />
        </svg>
      </span>
    </span>
  )
}

function VolumeControl({ m }: { m: Messages }) {
  const { volume, muted, setVolume, toggleMute } = usePlayerVolume()
  const level = muted ? 0 : volume
  const Icon = level === 0 ? VolumeX : level < 0.5 ? Volume1 : Volume2

  return (
    <div dir="ltr" className="flex shrink-0 items-center gap-1.5 sm:max-lg:hidden">
      <button
        type="button"
        onClick={toggleMute}
        aria-label={muted ? m.player.unmute : m.player.mute}
        className="grid size-8 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.06] hover:text-ink-100 active:scale-90"
      >
        <Icon className="size-4" />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={level}
        onChange={(e) => setVolume(Number(e.target.value))}
        aria-label={m.player.volume}
        dir="ltr"
        className="slider-volume h-1 w-14 lg:w-20 cursor-pointer appearance-none rounded-full"
        style={{
          background: `linear-gradient(to right, color-mix(in oklab, var(--color-fg) 55%, transparent) ${level * 100}%, color-mix(in oklab, var(--color-fg) 10%, transparent) ${level * 100}%)`,
        }}
      />
    </div>
  )
}

function DownloadCurrent({ song }: { song: PlaylistTrackInput }) {
  const { startSong, entryForUrl, quality } = useDownloads()
  const title = song.title
  const { push } = useToast()
  const m = useMessages()
  const [pending, setPending] = useState(false)

  const entry = entryForUrl(songDownloadUrl(song))
  const live = entry && !entry.expired ? entry : null
  const queued = live != null && !live.job?.finished
  const done = live?.job?.finished ?? false
  const fraction = jobFraction(live?.job)

  const handleClick = async () => {
    if (pending || queued) return
    setPending(true)
    try {
      await startSong(song)
      push(m.quick.queued(title))
    } catch (err) {
      push(apiError(err, m), 'error')
    } finally {
      setPending(false)
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      title={
        done
          ? m.quick.done
          : queued
            ? m.quick.running
            : quality === 'original'
              ? m.quick.original
              : m.quick.kbps(quality)
      }
      aria-label={m.quick.download(title)}
      className="grid size-8 shrink-0 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.06] hover:text-lime-flash active:scale-90"
    >
      <DownloadGlyph
        state={
          done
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

/** Persistent player bar on desktop, and a gesture-enabled floating island
 *  player on mobile (swipe horizontally to skip, swipe up to open full Now
 *  Playing, tap chevron for quick scrubber drawer). */
export function PlayerBar({
  onExpand,
  queueOpen: controlledQueueOpen,
  onQueueChange,
}: {
  onExpand: () => void
  queueOpen?: boolean
  onQueueChange?: (open: boolean) => void
}) {
  const m = useMessages()
  const startAlign = useStartAlign()
  const reduced = useReducedMotion()
  const {
    current,
    playing,
    loading,
    failed,
    shuffle,
    repeat,
    toggle,
    next,
    prev,
    seekBy,
    toggleShuffle,
    cycleRepeat,
    stop,
  } = usePlayer()
  const [expanded, setExpanded] = useState(false)
  const [localQueueOpen, setLocalQueueOpen] = useState(false)
  const [wideDesktop, setWideDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  )

  const isControlled = controlledQueueOpen !== undefined && onQueueChange !== undefined
  const queueOpen = isControlled ? controlledQueueOpen : localQueueOpen
  const setQueueOpen = (value: boolean | ((v: boolean) => boolean)) => {
    const nextVal = typeof value === 'function' ? value(queueOpen) : value
    if (isControlled) onQueueChange(nextVal)
    else setLocalQueueOpen(nextVal)
  }

  const ambient = useCoverColor(current?.coverUrl, current?.id)
  const narrowWindow = !wideDesktop

  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = window.matchMedia('(min-width: 1024px)')
    const sync = () => setWideDesktop(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    if (!current) return
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape' && expanded && !queueOpen) {
        setExpanded(false)
        return
      }
      if (e.code === 'Space' && !el?.closest('button')) {
        e.preventDefault()
        toggle()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        seekBy(5)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        seekBy(-5)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current, toggle, seekBy, expanded, queueOpen])

  useEffect(() => {
    if (!current) {
      setQueueOpen(false)
      setExpanded(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current])

  const artRef = useRef<HTMLButtonElement | null>(null)
  const currentId = current?.id
  useLayoutEffect(() => {
    if (currentId) flyCover(currentId, artRef.current)
  }, [currentId])

  if (!current) return null

  const RepeatIcon = repeat === 'one' ? Repeat1 : Repeat
  // On wide desktop screens, App.tsx renders DockedQueueRail inline.
  const renderOverlayQueue = queueOpen && (!isControlled || !wideDesktop)

  const handleIslandDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    const absX = Math.abs(info.offset.x)
    const absY = Math.abs(info.offset.y)
    if (absY > absX && (info.offset.y < -42 || info.velocity.y < -360)) {
      onExpand()
      return
    }
    if (absX > absY && (absX > 52 || Math.abs(info.velocity.x) > 360)) {
      if (info.offset.x < 0) next()
      else prev()
    }
  }

  return (
    <div
      className="player-dock shrink-0 sm:bg-shell sm:px-4 sm:pb-2.5 sm:pt-1 lg:px-6"
      data-expanded={expanded}
      data-playing={playing && !loading}
      style={
        ambient
          ? ({
              '--dock-tint': ambient.primary,
              '--dock-tint-2': ambient.secondary,
            } as React.CSSProperties)
          : undefined
      }
    >
      <div aria-hidden="true" className="dock-blur sm:hidden">
        <i />
        <i />
        <i />
      </div>
      <motion.div
        drag={narrowWindow && !expanded && !reduced ? true : false}
        dragSnapToOrigin
        dragElastic={0.22}
        dragConstraints={{ left: -46, right: 46, top: -44, bottom: 8 }}
        onDragEnd={handleIslandDragEnd}
        className="player-island mx-auto grid max-w-[70rem] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_minmax(15rem,40%)_minmax(0,1fr)]"
      >
        <span aria-hidden="true" className="desktop-pill-bg hidden sm:block" />
        <div className="player-song relative z-10 flex min-w-0 items-center gap-3 sm:row-span-2">
          <button
            ref={artRef}
            type="button"
            onClick={onExpand}
            aria-label={m.player.karaoke}
            className="player-art shrink-0 transition active:scale-95"
          >
            <Artwork
              key={current.id}
              src={current.coverUrl}
              hasCover={current.hasCover ?? Boolean(current.coverUrl)}
              className="size-10 sm:size-11"
              rounded="rounded-full"
              iconClassName="size-4.5"
            />
          </button>

          <button
            type="button"
            onClick={onExpand}
            className={clsx('min-w-0 flex-1 overflow-hidden', startAlign)}
            aria-label={m.player.karaoke}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={current.id}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: EASE_OUT }}
                className="block"
              >
                <span
                  className={clsx(
                    'block truncate text-mini font-semibold',
                    startAlign,
                    failed ? 'text-danger' : 'text-ink-100',
                    faNumerals(current.title),
                  )}
                  dir="auto"
                >
                  {current.title}
                </span>
                <span
                  className={clsx(
                    'mt-0.5 block truncate text-xs text-ink-300',
                    startAlign,
                    faNumerals(current.artist || m.player.unknownArtist),
                  )}
                  dir="auto"
                >
                  {failed && <TriangleAlert className="me-1 inline size-3 text-danger" />}
                  {failed
                    ? current.online
                      ? m.player.streamFailed
                      : m.player.unplayable
                    : current.artist || m.player.unknownArtist}
                </span>
              </motion.span>
            </AnimatePresence>
          </button>
          {playing && !loading && <PlayingBars className="player-bars sm:max-lg:hidden" />}
        </div>

        <div
          dir="ltr"
          className="transport relative z-10 flex items-center justify-center gap-1 sm:col-start-2 sm:row-start-1"
        >
          <button
            type="button"
            onClick={toggleShuffle}
            aria-pressed={shuffle}
            aria-label={m.player.shuffle}
            title={m.player.shuffle}
            className={clsx(
              'hidden size-8 place-items-center rounded-full transition active:scale-90 sm:grid',
              shuffle
                ? 'text-[color:var(--signal,var(--color-lime-flash))]'
                : 'text-ink-400 hover:bg-fg/[0.06] hover:text-ink-100',
            )}
          >
            <Shuffle className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={prev}
            aria-label={m.player.previous}
            className="grid size-8 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.06] hover:text-ink-100 active:scale-90"
          >
            <SkipBack className="size-4" />
          </button>
          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            transition={SPRING_SNAPPY}
            onClick={toggle}
            aria-label={playing ? m.player.pause : m.player.play}
            className="play-switch grid size-9.5 place-items-center rounded-full bg-lime-flash text-lime-ink shadow-[0_4px_14px_rgba(0,0,0,0.4)] transition-colors hover:bg-lime-soft"
          >
            {loading ? (
              <span className="size-4 animate-spin rounded-full border-2 border-lime-ink/25 border-t-lime-ink" />
            ) : (
              <span className="transport-symbol" data-pause={playing} aria-hidden="true">
                <i />
                <i />
              </span>
            )}
          </motion.button>
          <button
            type="button"
            onClick={next}
            aria-label={m.player.next}
            className="grid size-8 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.06] hover:text-ink-100 active:scale-90"
          >
            <SkipForward className="size-4" />
          </button>
          <button
            type="button"
            onClick={cycleRepeat}
            aria-pressed={repeat !== 'off'}
            aria-label={m.player.repeat[repeat]}
            title={m.player.repeat[repeat]}
            className={clsx(
              'hidden size-8 place-items-center rounded-full transition active:scale-90 sm:grid',
              repeat !== 'off'
                ? 'text-[color:var(--signal,var(--color-lime-flash))]'
                : 'text-ink-400 hover:bg-fg/[0.06] hover:text-ink-100',
            )}
          >
            <RepeatIcon className="size-3.5" />
          </button>
        </div>

        <button
          type="button"
          className="island-toggle sm:hidden"
          aria-expanded={expanded}
          aria-label={expanded ? m.player.collapse : m.player.expand}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronUp size={17} />
        </button>
        <IslandProgress key={current.id} />
        <div className="island-drawer sm:contents">
          <div className="sm:contents">
            <Scrubber m={m} />
            <div className="player-tools relative z-10 flex items-center justify-end gap-0.5 max-sm:col-span-2 max-sm:justify-between sm:col-start-3 sm:row-span-2 sm:row-start-1 lg:gap-1">
              <button
                className="grid size-10 place-items-center sm:hidden"
                type="button"
                onClick={toggleShuffle}
                aria-pressed={shuffle}
                aria-label={m.player.shuffle}
              >
                <Shuffle size={17} />
              </button>
              <button
                className="grid size-10 place-items-center sm:hidden"
                type="button"
                onClick={cycleRepeat}
                aria-pressed={repeat !== 'off'}
                aria-label={m.player.repeat[repeat]}
              >
                <RepeatIcon size={17} />
              </button>
              <div className="island-volume sm:contents">
                <VolumeControl m={m} />
              </div>
              <span aria-hidden="true" className="mx-1 hidden h-4 w-px bg-fg/[0.1] lg:block" />

              {current.online && current.song && <DownloadCurrent song={current.song} />}
              {current.song && (
                <SongMenu
                  songs={() => [current.song!]}
                  className="grid size-8 shrink-0 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.06] hover:text-lime-flash active:scale-90"
                  trigger={<ListPlus className="size-4" />}
                />
              )}
              <button
                type="button"
                onClick={() => setQueueOpen((open) => !open)}
                aria-pressed={queueOpen}
                aria-label={queueOpen ? m.player.closeQueue : m.player.openQueue}
                title={m.player.queue}
                className={clsx(
                  'grid size-8 shrink-0 place-items-center rounded-full transition active:scale-90',
                  queueOpen
                    ? 'bg-fg/[0.1] text-[color:var(--signal,var(--color-lime-flash))]'
                    : 'text-ink-400 hover:bg-fg/[0.06] hover:text-ink-100',
                )}
              >
                <ListMusic className="size-4" />
              </button>

              <button
                type="button"
                onClick={onExpand}
                aria-label={m.player.karaoke}
                className="grid size-8 shrink-0 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.06] hover:text-lime-flash active:scale-90"
              >
                <Captions className="size-4" />
              </button>
              <button
                type="button"
                onClick={stop}
                aria-label={m.player.close}
                className="grid size-8 shrink-0 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.06] hover:text-ink-200 active:scale-90"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </motion.div>
      <AnimatePresence>
        {renderOverlayQueue && <QueuePanel onClose={() => setQueueOpen(false)} />}
      </AnimatePresence>
    </div>
  )
}
