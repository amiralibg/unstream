import { useState } from 'react'
import { createPortal } from 'react-dom'
import { motion, useReducedMotion, type PanInfo } from 'motion/react'
import { GripVertical, LoaderCircle, Radio, X } from 'lucide-react'
import clsx from 'clsx'
import { faNumerals, useMessages } from '../lib/i18n'
import { EASE_OUT, SPRING_SHEET } from '../lib/motion'
import { usePlayer, type QueueItem } from '../lib/player'
import { Artwork, PlayingBars } from './Artwork'
import { AutoplayToggle } from './AutoplayToggle'

function Row({
  item,
  active,
  playing,
  children,
}: {
  item: QueueItem
  active?: boolean
  playing?: boolean
  children?: React.ReactNode
}) {
  const m = useMessages()
  return (
    <>
      <Artwork
        src={item.coverUrl}
        hasCover={item.hasCover ?? Boolean(item.coverUrl)}
        className="size-9"
        iconClassName="size-4"
        overlay={
          active && playing ? (
            <span className="absolute inset-0 grid place-items-center bg-black/60">
              <PlayingBars className="h-3 text-[color:var(--signal,var(--color-lime-flash))]" />
            </span>
          ) : undefined
        }
      />
      <span className="min-w-0 flex-1">
        <span
          className={clsx(
            'block truncate text-mini font-semibold',
            active ? 'text-[color:var(--signal,var(--color-lime-flash))]' : 'text-ink-100',
            faNumerals(item.title),
          )}
          dir="auto"
        >
          {item.title}
        </span>
        <span
          className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-ink-400"
          dir="auto"
        >
          {item.online && (
            <Radio className="size-3 shrink-0 text-ink-400" aria-label={m.player.online} />
          )}
          <span className={clsx('truncate', faNumerals(item.artist))}>
            {item.artist || m.player.unknownArtist}
          </span>
        </span>
      </span>
      {children}
    </>
  )
}

function QueueBody({ onClose, showHandle }: { onClose: () => void; showHandle?: boolean }) {
  const m = useMessages()
  const {
    queue,
    order,
    index,
    current,
    playing,
    playAt,
    removeAt,
    moveInOrder,
    clearUpcoming,
    autoplay,
    suggesting,
  } = usePlayer()
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<number | null>(null)

  const pos = order.indexOf(index)
  const upcoming =
    pos === -1 ? [] : order.slice(pos + 1).map((at, k) => ({ at, slot: pos + 1 + k }))
  const mine = upcoming.filter(({ at }) => !queue[at].auto)
  const auto = upcoming.filter(({ at }) => queue[at].auto)

  const renderItem = ({ at, slot }: { at: number; slot: number }) => {
    const item = queue[at]
    return (
      <li
        key={`${item.id}-${at}`}
        draggable
        onDragStart={(e) => {
          setDragFrom(slot)
          e.dataTransfer.effectAllowed = 'move'
        }}
        onDragOver={(e) => {
          if (dragFrom === null) return
          e.preventDefault()
          setDragOver(slot)
        }}
        onDragEnd={() => {
          setDragFrom(null)
          setDragOver(null)
        }}
        onDrop={(e) => {
          e.preventDefault()
          if (dragFrom !== null) moveInOrder(dragFrom, slot)
          setDragFrom(null)
          setDragOver(null)
        }}
        className={clsx(
          'group flex items-center gap-2 rounded-xl p-2 transition-colors',
          dragOver === slot && dragFrom !== slot
            ? 'bg-fg/[0.08] ring-1 ring-fg/20'
            : 'hover:bg-fg/[0.045]',
          dragFrom === slot && 'opacity-40',
        )}
      >
        <GripVertical
          className="size-3.5 shrink-0 cursor-grab text-ink-500 group-hover:text-ink-300"
          aria-label={m.player.dragToReorder}
        />
        <button
          type="button"
          onClick={() => playAt(at)}
          className="flex min-w-0 flex-1 items-center gap-3 text-start"
        >
          <Row item={item} />
        </button>
        <button
          type="button"
          onClick={() => removeAt(at)}
          aria-label={m.player.removeFromQueue(item.title)}
          className="grid size-7 shrink-0 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.07] hover:text-ink-100 focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
        >
          <X className="size-3.5" />
        </button>
      </li>
    )
  }

  return (
    <>
      {showHandle && (
        <div className="flex shrink-0 justify-center pt-2.5 pb-1">
          <span className="h-1 w-10 rounded-full bg-fg/20" aria-hidden="true" />
        </div>
      )}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-fg/[0.06] px-4">
        <h2 className="font-display text-sm font-bold text-ink-100">{m.player.queue}</h2>
        <div className="flex items-center gap-1">
          {upcoming.length > 0 && (
            <button
              type="button"
              onClick={clearUpcoming}
              className="rounded-ctl px-2 py-1 text-micro font-semibold text-ink-400 transition hover:bg-fg/[0.06] hover:text-ink-100"
            >
              {m.player.clearQueue}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={m.player.closeQueue}
            className="grid size-8 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.06] hover:text-ink-100 active:scale-90"
          >
            <X className="size-4" />
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {current && (
          <>
            <p className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-ink-400">
              {m.player.nowPlaying}
            </p>
            <div className="flex items-center gap-3 rounded-xl bg-fg/[0.06] p-2">
              <Row item={current} active playing={playing} />
            </div>
          </>
        )}

        <p className="px-2 pb-1.5 pt-4 text-[10px] font-semibold uppercase tracking-wider text-ink-400">
          {m.player.upNext}
        </p>
        {mine.length === 0 ? (
          <p className="px-2 py-3 text-mini text-ink-400">{m.player.queueEmpty}</p>
        ) : (
          <ol>{mine.map(renderItem)}</ol>
        )}

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-fg/[0.06] px-2 pt-4">
          <p className="min-w-0 truncate text-[10px] font-semibold uppercase tracking-wider text-ink-400">
            {m.player.autoplay.section}
          </p>
          <AutoplayToggle hideLabel className="shrink-0" />
        </div>
        {autoplay &&
          (auto.length > 0 ? (
            <ol className="mt-1.5">{auto.map(renderItem)}</ol>
          ) : (
            <p className="flex items-center gap-2 px-2 py-3 text-mini text-ink-400">
              {suggesting && <LoaderCircle className="size-3.5 shrink-0 animate-spin" />}
              {suggesting ? m.player.autoplay.finding : m.player.autoplay.hint}
            </p>
          ))}
        {!autoplay && <p className="px-2 py-3 text-mini text-ink-400">{m.player.autoplay.off}</p>}
      </div>
    </>
  )
}

/** Docked right rail inside the desktop multi-card shell (Spotify/Linear style). */
export function DockedQueueRail({ onClose }: { onClose: () => void }) {
  const m = useMessages()
  const reduced = useReducedMotion()
  return (
    <motion.aside
      aria-label={m.player.queue}
      initial={reduced ? { opacity: 0 } : { width: 0, opacity: 0 }}
      animate={reduced ? { opacity: 1 } : { width: 320, opacity: 1 }}
      exit={reduced ? { opacity: 0 } : { width: 0, opacity: 0 }}
      transition={reduced ? { duration: 0.14 } : SPRING_SHEET}
      className="desktop-content hidden h-full shrink-0 overflow-hidden sm:me-2 sm:mb-2 sm:rounded-[22px] lg:block"
    >
      <div className="flex h-full w-[320px] flex-col bg-panel">
        <QueueBody onClose={onClose} />
      </div>
    </motion.aside>
  )
}

/** Floating / mobile swipeable bottom-sheet Queue panel. */
export function QueuePanel({ onClose }: { onClose: () => void }) {
  const m = useMessages()
  const reduced = useReducedMotion()
  const narrow = typeof window !== 'undefined' && window.innerWidth < 640

  const handleDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (info.offset.y > 90 || info.velocity.y > 420) {
      onClose()
    }
  }

  if (narrow) {
    return createPortal(
      <div className="fixed inset-0 z-50 flex items-end justify-center">
        <motion.div
          aria-hidden="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          onClick={onClose}
          className="absolute inset-0 bg-black/65 backdrop-blur-sm"
        />
        <motion.aside
          aria-label={m.player.queue}
          initial={reduced ? { opacity: 0 } : { y: '100%' }}
          animate={{ y: 0, opacity: 1 }}
          exit={reduced ? { opacity: 0 } : { y: '100%' }}
          transition={reduced ? { duration: 0.16 } : SPRING_SHEET}
          drag={reduced ? false : 'y'}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0.05, bottom: 0.5 }}
          onDragEnd={handleDragEnd}
          className="relative z-10 flex max-h-[78dvh] w-full flex-col overflow-hidden rounded-t-[26px] border-t border-fg/[0.1] bg-ink-900 pb-[env(safe-area-inset-bottom)] shadow-2xl"
        >
          <QueueBody onClose={onClose} showHandle />
        </motion.aside>
      </div>,
      document.body,
    )
  }

  return createPortal(
    <motion.aside
      aria-label={m.player.queue}
      initial={reduced ? { opacity: 0 } : { opacity: 0, x: 18, scale: 0.985 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, x: 14, scale: 0.985 }}
      transition={reduced ? { duration: 0.15 } : SPRING_SHEET}
      className="fixed bottom-[5.25rem] end-3 top-12 z-50 flex w-[21.5rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-[22px] border border-fg/[0.08] bg-panel/96 shadow-2xl shadow-shade/60 backdrop-blur-xl"
    >
      <QueueBody onClose={onClose} />
    </motion.aside>,
    document.body,
  )
}
