import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  Captions,
  ChevronDown,
  CloudOff,
  HardDrive,
  RefreshCw,
  Repeat,
  Repeat1,
  SearchX,
  Shuffle,
  SkipBack,
  SkipForward,
} from 'lucide-react'
import clsx from 'clsx'
import { apiError, getLibraryLyrics, getLyrics, type Lyrics, type Track } from '../lib/api'
import { useCoverColor } from '../lib/coverColor'
import { isMacOS, startDragging, toggleMaximize } from '../lib/desktop'
import { faNumerals, useMessages } from '../lib/i18n'
import type { Messages } from '../lib/locales/en'
import { EASE_OUT, SPRING_GENTLE, SPRING_SHEET, SPRING_SNAPPY } from '../lib/motion'
import { useActiveLyricIndex, usePlayer, usePlayerTime, type QueueItem } from '../lib/player'
import { Artwork } from './Artwork'

export interface LyricLine {
  t: number
  text: string
}

// One LRC timestamp. The hour group is optional — LRCLIB writes [mm:ss.xx],
// but a sidecar the user already had can carry [hh:mm:ss.xx].
const LRC_TAG_RE = /\[(?:(\d{1,2}):)?(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?\]/g
const LRC_OFFSET_RE = /^\s*\[offset:\s*([+-]?\d+)\s*\]/im

/** Parse time-synced LRC. Every timestamp on a line gets its own entry, so a
 *  chorus written once still lights up each time it plays. */
export function parseLRC(synced: string): LyricLine[] {
  const offsetTag = LRC_OFFSET_RE.exec(synced)
  const offset = offsetTag ? Number(offsetTag[1]) / 1000 : 0
  const lines: LyricLine[] = []
  for (const raw of synced.split('\n')) {
    const tags = [...raw.matchAll(LRC_TAG_RE)]
    if (tags.length === 0) continue
    const text = raw.replace(LRC_TAG_RE, '').trim()
    if (!text) continue
    for (const [, hh, mm, ss, frac] of tags) {
      const seconds =
        (hh ? Number(hh) * 3600 : 0) +
        Number(mm) * 60 +
        Number(ss) +
        (frac ? Number(frac.padEnd(3, '0')) / 1000 : 0)
      lines.push({ t: Math.max(0, seconds - offset), text })
    }
  }
  return lines.sort((a, b) => a.t - b.t)
}

function clock(seconds: number, m: Messages): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--'
  const total = Math.floor(seconds)
  const min = Math.floor(total / 60)
  const sec = String(total % 60).padStart(2, '0')
  return `${m.app.num(min)}:${m.app.num(sec)}`
}

/** The synced roll: large editorial typography with gentle depth blur on
 *  distant lines and masked top/bottom edges (Apple Music style). */
function LyricRoll({ lines, onSeek }: { lines: LyricLine[]; onSeek: (t: number) => void }) {
  const lineTimes = useMemo(() => lines.map((l) => l.t), [lines])
  const active = useActiveLyricIndex(lineTimes)
  const listRef = useRef<HTMLDivElement | null>(null)
  const manualUntil = useRef(0)

  useEffect(() => {
    if (Date.now() < manualUntil.current) return
    listRef.current
      ?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [active])

  return (
    <div
      ref={listRef}
      onWheel={() => (manualUntil.current = Date.now() + 4000)}
      onTouchMove={() => (manualUntil.current = Date.now() + 4000)}
      className="min-h-0 flex-1 overflow-y-auto px-4 py-8 sm:px-8 [mask-image:linear-gradient(to_bottom,transparent,black_12%,black_84%,transparent)]"
    >
      <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center gap-3 py-[26vh] md:mx-0">
        {lines.map((line, i) => {
          const isActive = i === active
          const isPast = i < active
          const distance = Math.abs(i - active)
          return (
            <button
              key={`${line.t}-${i}`}
              type="button"
              data-active={isActive || undefined}
              dir="auto"
              onClick={() => {
                manualUntil.current = 0
                onSeek(line.t)
              }}
              className={clsx(
                'group w-full origin-center md:origin-start rounded-2xl px-4 py-2.5 text-center md:text-start font-display text-[22px] sm:text-[27px] lg:text-[31px] leading-[1.38] transition-[transform,opacity,color,filter,background-color] duration-300 ease-out will-change-transform hover:bg-fg/[0.045] hover:blur-0 hover:opacity-100',
                faNumerals(line.text),
                isActive
                  ? 'scale-[1.03] font-bold text-ink-100 opacity-100 blur-0'
                  : isPast
                    ? 'scale-[0.98] font-semibold text-ink-300 opacity-30'
                    : 'scale-100 font-semibold text-ink-200 opacity-55',
                !isActive && distance > 2 && 'blur-[1.2px]',
              )}
            >
              {line.text}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Full-screen Now Playing & Karaoke stage. Split-screen on desktop (artwork +
 *  transport on one side, depth-blurred synced lyrics on the other) over an
 *  ambient cover-art color wash. */
export function KaraokeView({ onClose }: { onClose: () => void }) {
  const m = useMessages()
  const reduced = useReducedMotion()
  const {
    current,
    playing,
    loading,
    shuffle,
    repeat,
    toggle,
    next,
    prev,
    seekTo,
    toggleShuffle,
    cycleRepeat,
  } = usePlayer()
  const retrying = useRef(false)
  const ambient = useCoverColor(current?.coverUrl, current?.id)

  const lyricTrack: Track | null = useMemo(() => {
    if (!current) return null
    return {
      id: `lib:${current.id}`,
      title: current.title,
      artists: current.artist ? [current.artist] : [],
      album: current.album,
      duration_ms: current.duration_ms,
      cover_url: null,
      track_number: 0,
      release_date: '',
      preview_url: null,
      source_url: null,
    }
  }, [current])

  const { data, isPending, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['karaoke', current?.id],
    queryFn: async (): Promise<Lyrics> => {
      const force = retrying.current
      retrying.current = false
      const onDisk =
        force || current!.online || current!.hasLyrics === false
          ? null
          : await getLibraryLyrics(current!.id)
      if (onDisk?.synced) return onDisk
      try {
        const online = await getLyrics(lyricTrack!, force)
        if (online.synced || !onDisk) return online
      } catch (err) {
        if (!onDisk) throw err
      }
      return onDisk
    },
    enabled: current !== null,
    staleTime: Infinity,
    retry: false,
  })

  const retry = useCallback(() => {
    retrying.current = true
    return refetch()
  }, [refetch])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const target = e.target as HTMLElement | null
      if (
        target?.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')
      )
        return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const lines = useMemo(() => (data?.synced ? parseLRC(data.synced) : []), [data])

  if (!current || !lyricTrack) return null

  const plain = data?.plain ?? null
  const offline = data?.source === 'file'

  return (
    <motion.div
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, y: 18, scale: 0.985 }}
      transition={reduced ? { duration: 0.16 } : SPRING_SHEET}
      className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-shell"
    >
      {/* Ambient cover-tinted wash: color comes from the album art, fading cleanly into black. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        {ambient && (
          <div
            className="absolute inset-0 transition-[background] duration-700 ease-out"
            style={{
              background: `radial-gradient(ellipse 68% 60% at 24% 38%, color-mix(in srgb, ${ambient.primary} 42%, transparent), transparent 72%), radial-gradient(ellipse 56% 52% at 78% 72%, color-mix(in srgb, ${ambient.secondary} 32%, transparent), transparent 70%)`,
            }}
          />
        )}
        {current.coverUrl && (
          <img
            src={current.coverUrl}
            alt=""
            className="size-full scale-125 object-cover opacity-20 blur-[72px] saturate-125 transition-opacity duration-700"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-shell/55 via-shell/75 to-shell/95" />
      </div>

      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
        <header
          // Physical LTR with the traffic-light inset: under RTL the badge
          // flipped into the top-left corner and sat beneath the macOS
          // window buttons, which are drawn by the OS over this overlay.
          dir="ltr"
          data-tauri-drag-region
          className="custom-titlebar flex h-12 shrink-0 cursor-default select-none items-center gap-3 px-4"
          onMouseDown={(event) => {
            if (event.button !== 0 || (event.target as Element).closest('button, [data-no-drag]'))
              return
            event.preventDefault()
            if (event.detail === 2) void toggleMaximize()
            else void startDragging()
          }}
          style={{ paddingLeft: isMacOS() ? '90px' : undefined }}
        >
          <button
            type="button"
            data-no-drag
            onClick={onClose}
            aria-label={m.player.close}
            className="grid size-8 shrink-0 place-items-center rounded-full border border-fg/10 bg-fg/[0.06] text-ink-200 transition hover:bg-fg/[0.12] hover:text-ink-100 active:scale-90"
          >
            <ChevronDown className="size-4" />
          </button>
          <div data-tauri-drag-region className="min-w-0 flex-1 text-center md:opacity-0">
            <p
              data-tauri-drag-region
              className={clsx(
                'truncate font-display text-[14px] font-bold leading-tight text-ink-100',
                faNumerals(current.title),
              )}
              dir="auto"
            >
              {current.title}
            </p>
            <p
              data-tauri-drag-region
              className={clsx(
                'mt-0.5 truncate text-[11px] leading-tight text-ink-300',
                faNumerals(current.artist || m.player.unknownArtist),
              )}
              dir="auto"
            >
              {current.artist || m.player.unknownArtist}
            </p>
          </div>
          <span
            data-tauri-drag-region
            className="grid size-8 shrink-0 place-items-center rounded-full bg-fg/[0.06] text-[color:var(--signal,var(--color-lime-flash))] ring-1 ring-fg/10"
          >
            <Captions className="size-4" />
          </span>
        </header>

        {/* Split-screen desktop stage: artwork + full transport on one side, synced lyrics on the other */}
        <div className="mx-auto grid min-h-0 w-full max-w-6xl flex-1 grid-cols-1 md:grid-cols-[minmax(300px,42%)_minmax(0,1fr)] md:gap-6 lg:gap-10 md:px-10 md:pb-6">
          {/* Desktop Left/Start Artwork & Transport Column */}
          <aside className="hidden min-h-0 flex-col items-center justify-center px-2 md:flex">
            <div className="w-full max-w-[360px]">
              {/* Tactile sleeve + subtle vinyl edge peeking out while playing */}
              <div className="relative mx-auto aspect-square w-full max-w-[330px]">
                <motion.div
                  aria-hidden
                  animate={
                    reduced
                      ? undefined
                      : {
                          x: playing ? 30 : 0,
                          opacity: playing ? 0.92 : 0,
                          scale: playing ? 0.95 : 0.9,
                        }
                  }
                  transition={SPRING_GENTLE}
                  className="pointer-events-none absolute inset-y-[3%] right-0 aspect-square rounded-full border border-fg/15 bg-[repeating-radial-gradient(circle,#111_0_2px,#1d1d1d_2px_4px)] shadow-2xl"
                >
                  <span
                    className={clsx(
                      'absolute inset-[34%] rounded-full border border-black/50',
                      playing && !reduced && 'animate-[spin_9s_linear_infinite]',
                    )}
                    style={{
                      background: ambient?.primary ?? 'var(--color-ink-700)',
                    }}
                  />
                </motion.div>

                <motion.div
                  key={current.id}
                  initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: 8 }}
                  animate={{
                    opacity: 1,
                    scale: playing ? 1 : 0.93,
                    y: 0,
                  }}
                  transition={reduced ? { duration: 0.18 } : SPRING_GENTLE}
                  className="relative z-10 size-full overflow-hidden rounded-[22px] shadow-[0_28px_70px_rgba(0,0,0,0.65)] ring-1 ring-fg/10"
                >
                  <Artwork
                    src={current.coverUrl}
                    hasCover={current.hasCover ?? Boolean(current.coverUrl)}
                    className="size-full"
                    rounded="rounded-[22px]"
                    iconClassName="size-16"
                  />
                </motion.div>
              </div>

              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={current.id}
                  initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                  transition={{ duration: 0.22, ease: EASE_OUT }}
                  className="mt-7 text-start"
                >
                  <h1
                    className={clsx(
                      'truncate font-display text-2xl font-bold tracking-tight text-ink-100',
                      faNumerals(current.title),
                    )}
                    dir="auto"
                  >
                    {current.title}
                  </h1>
                  <p
                    className={clsx(
                      'mt-1 truncate text-sm font-medium text-ink-300',
                      faNumerals(current.artist || m.player.unknownArtist),
                    )}
                    dir="auto"
                  >
                    {current.artist || m.player.unknownArtist}
                  </p>
                </motion.div>
              </AnimatePresence>

              <div className="mt-5">
                <StageTransport
                  m={m}
                  current={current}
                  playing={playing}
                  loading={loading}
                  shuffle={shuffle}
                  repeat={repeat}
                  onToggle={toggle}
                  onNext={next}
                  onPrev={prev}
                  onSeek={seekTo}
                  onToggleShuffle={toggleShuffle}
                  onCycleRepeat={cycleRepeat}
                />
              </div>
            </div>
          </aside>

          {/* Lyrics Stage */}
          <div className="flex min-h-0 flex-1 flex-col">
            {isPending ? (
              <div className="mx-auto w-full max-w-xl flex-1 space-y-5 px-6 pt-24" aria-busy>
                {[88, 64, 76, 52, 82].map((w, i) => (
                  <div
                    key={i}
                    className="shimmer mx-auto h-7 rounded-ctl md:mx-0"
                    style={{ width: `${w}%` }}
                  />
                ))}
              </div>
            ) : isError ? (
              <Centered>
                <EmptyState
                  icon={<CloudOff className="size-6" strokeWidth={1.7} />}
                  title={m.errors.noAnswer}
                  hint={apiError(error, m)}
                  retryLabel={m.lyrics.retry}
                  onRetry={() => void retry()}
                  retrying={isFetching}
                />
              </Centered>
            ) : lines.length > 0 ? (
              <LyricRoll lines={lines} onSeek={seekTo} />
            ) : plain ? (
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 [mask-image:linear-gradient(to_bottom,transparent,black_8%,black_90%,transparent)]">
                <div className="mx-auto max-w-xl space-y-6 py-10 md:mx-0">
                  {plain
                    .split(/\n{2,}/)
                    .map((v) => v.trim())
                    .filter(Boolean)
                    .map((verse, i) => (
                      <div key={i} dir="auto" className={faNumerals(verse)}>
                        {verse.split('\n').map((line, j) => (
                          <p
                            key={j}
                            className="text-center text-xl leading-10 text-ink-100/85 md:text-start"
                          >
                            {line}
                          </p>
                        ))}
                      </div>
                    ))}
                </div>
              </div>
            ) : (
              <Centered>
                <EmptyState
                  icon={
                    data?.status === 'unavailable' ? (
                      <CloudOff className="size-6" strokeWidth={1.7} />
                    ) : (
                      <SearchX className="size-6" strokeWidth={1.7} />
                    )
                  }
                  title={
                    data?.status === 'unavailable'
                      ? m.lyrics.unavailable.title
                      : m.lyrics.absent.title
                  }
                  hint={
                    data?.status === 'unavailable'
                      ? m.lyrics.unavailable.hint
                      : m.lyrics.absent.hint
                  }
                  retryLabel={m.lyrics.retry}
                  onRetry={() => void retry()}
                  retrying={isFetching}
                />
              </Centered>
            )}

            {data?.source && (
              <p className="hidden shrink-0 items-center gap-1.5 px-8 pb-2 text-[11px] text-ink-400 md:flex">
                {offline ? (
                  <>
                    <HardDrive className="size-3" />
                    {m.player.lyricsOnDisk}
                  </>
                ) : (
                  <span className="rounded-md border border-fg/10 px-1.5 py-0.5 font-semibold uppercase tracking-wider">
                    {data.source}
                  </span>
                )}
              </p>
            )}
          </div>
        </div>

        {/* Compact Bottom Transport on Narrow Windows (< md) */}
        <footer className="shrink-0 border-t border-fg/[0.06] bg-well/35 px-6 py-4 backdrop-blur-xl md:hidden">
          <div className="mx-auto max-w-xl">
            <StageTransport
              m={m}
              current={current}
              playing={playing}
              loading={loading}
              shuffle={shuffle}
              repeat={repeat}
              onToggle={toggle}
              onNext={next}
              onPrev={prev}
              onSeek={seekTo}
              onToggleShuffle={toggleShuffle}
              onCycleRepeat={cycleRepeat}
            />
            {data?.source && (
              <p className="mt-2.5 flex items-center justify-center gap-1.5 text-[10px] text-ink-500">
                {offline ? (
                  <>
                    <HardDrive className="size-3" />
                    {m.player.lyricsOnDisk}
                  </>
                ) : (
                  <span className="rounded-md border border-fg/10 px-1.5 py-0.5 font-semibold uppercase tracking-wider">
                    {data.source}
                  </span>
                )}
              </p>
            )}
          </div>
        </footer>
      </div>
    </motion.div>
  )
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-0 flex-1 items-center justify-center px-6">{children}</div>
}

function StageTransport({
  m,
  current,
  playing,
  loading,
  shuffle,
  repeat,
  onToggle,
  onNext,
  onPrev,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
}: {
  m: Messages
  current: QueueItem
  playing: boolean
  loading: boolean
  shuffle: boolean
  repeat: 'off' | 'all' | 'one'
  onToggle: () => void
  onNext: () => void
  onPrev: () => void
  onSeek: (t: number) => void
  onToggleShuffle: () => void
  onCycleRepeat: () => void
}) {
  const { time, duration } = usePlayerTime()
  const max = duration > 0 ? duration : current.duration_ms / 1000
  const progress = max > 0 ? Math.min(1, time / max) : 0
  const RepeatIcon = repeat === 'one' ? Repeat1 : Repeat

  return (
    <div dir="ltr" className="flex flex-col gap-3.5">
      <div className="flex flex-col gap-1.5">
        <input
          type="range"
          min={0}
          max={max || 0}
          step={0.5}
          value={Math.min(time, max || time)}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label={m.player.seek}
          dir="ltr"
          className="h-1.5 w-full cursor-pointer appearance-none rounded-full"
          style={{
            background: `linear-gradient(to right, var(--signal, var(--color-lime-flash)) ${progress * 100}%, color-mix(in oklab, var(--color-fg) 14%, transparent) ${progress * 100}%)`,
          }}
        />
        <div className="flex items-center justify-between text-[11px] tabular-nums text-ink-400">
          <span>{clock(time, m)}</span>
          <span>{clock(max, m)}</span>
        </div>
      </div>

      <div dir="ltr" className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onToggleShuffle}
          aria-pressed={shuffle}
          aria-label={m.player.shuffle}
          className={clsx(
            'grid size-9 place-items-center rounded-full transition active:scale-90',
            shuffle
              ? 'text-[color:var(--signal,var(--color-lime-flash))]'
              : 'text-ink-400 hover:bg-fg/[0.07] hover:text-ink-100',
          )}
        >
          <Shuffle className="size-4" />
        </button>

        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onPrev}
            aria-label={m.player.previous}
            className="grid size-10 place-items-center rounded-full text-ink-200 transition hover:bg-fg/[0.08] hover:text-ink-100 active:scale-90"
          >
            <SkipBack className="size-5" />
          </button>
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            transition={SPRING_SNAPPY}
            onClick={onToggle}
            aria-label={playing ? m.player.pause : m.player.play}
            className="grid size-13 place-items-center rounded-full bg-lime-flash text-lime-ink shadow-[0_10px_30px_rgba(0,0,0,0.45)] transition-colors hover:bg-lime-soft"
          >
            {loading ? (
              <span className="size-5 animate-spin rounded-full border-2 border-lime-ink/25 border-t-lime-ink" />
            ) : (
              <span className="transport-symbol" data-pause={playing} aria-hidden="true">
                <i />
                <i />
              </span>
            )}
          </motion.button>
          <button
            type="button"
            onClick={onNext}
            aria-label={m.player.next}
            className="grid size-10 place-items-center rounded-full text-ink-200 transition hover:bg-fg/[0.08] hover:text-ink-100 active:scale-90"
          >
            <SkipForward className="size-5" />
          </button>
        </div>

        <button
          type="button"
          onClick={onCycleRepeat}
          aria-pressed={repeat !== 'off'}
          aria-label={m.player.repeat[repeat]}
          className={clsx(
            'grid size-9 place-items-center rounded-full transition active:scale-90',
            repeat !== 'off'
              ? 'text-[color:var(--signal,var(--color-lime-flash))]'
              : 'text-ink-400 hover:bg-fg/[0.07] hover:text-ink-100',
          )}
        >
          <RepeatIcon className="size-4" />
        </button>
      </div>
    </div>
  )
}

function EmptyState({
  icon,
  title,
  hint,
  retryLabel,
  onRetry,
  retrying = false,
}: {
  icon: React.ReactNode
  title: string
  hint?: string
  retryLabel?: string
  onRetry?: () => void
  retrying?: boolean
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-ink-800/60 text-ink-400 ring-1 ring-ink-700">
        {icon}
      </span>
      <p className="max-w-64 text-body font-medium text-balance text-ink-100">{title}</p>
      {hint && <p className="max-w-60 text-mini text-pretty text-ink-400">{hint}</p>}
      {onRetry && retryLabel && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="mt-1 flex items-center gap-1.5 rounded-btn border border-ink-600 px-4 py-2 text-mini font-medium text-ink-100 transition hover:border-ink-400 hover:bg-ink-800 active:scale-95 disabled:opacity-60"
        >
          <RefreshCw className={clsx('size-3.5', retrying && 'animate-spin')} />
          {retryLabel}
        </button>
      )}
    </div>
  )
}
