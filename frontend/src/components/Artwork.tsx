import { useEffect, useState } from 'react'
import { Music2, Pause, Play } from 'lucide-react'
import clsx from 'clsx'

/** Cover art for a library track, with the glyph as its floor.
 *
 *  `hasCover` comes from the scan, so a track known to carry no art never
 *  fires a request that would only 404. Art that fails to decode anyway —
 *  a truncated JPEG in a file tagged by something else — falls back to the
 *  same glyph rather than leaving a broken-image box.
 *
 *  Images are `loading="lazy"` and decoded off the main thread: a library
 *  of a few thousand rows would otherwise decode every cover on first paint.
 */
export function Artwork({
  src,
  hasCover = true,
  alt = '',
  className,
  iconClassName,
  rounded = 'rounded-ctl',
  overlay,
  flight,
}: {
  src?: string
  hasCover?: boolean
  alt?: string
  className?: string
  iconClassName?: string
  rounded?: string
  overlay?: React.ReactNode
  /** The queue id this cover stands for. When that song starts, the cover
   *  flies from here into the player — see `lib/flight.ts`. */
  flight?: string
}) {
  const [broken, setBroken] = useState(false)

  // A new track in the same slot deserves a fresh attempt; without this the
  // next row to reuse this component would inherit the last one's failure.
  useEffect(() => setBroken(false), [src])

  const showImage = Boolean(src) && hasCover && !broken

  return (
    <span
      data-flight={flight}
      className={clsx(
        'relative grid shrink-0 place-items-center overflow-hidden ring-1 transition',
        showImage ? 'bg-black/40 ring-fg/[0.08]' : 'bg-fg/[0.05] ring-fg/[0.06]',
        rounded,
        className,
      )}
    >
      {showImage ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
          className="size-full object-cover"
        />
      ) : (
        <Music2 className={clsx('text-ink-500', iconClassName ?? 'size-5')} />
      )}
      {overlay}
    </span>
  )
}

/** The three bouncing bars that mean "this row is the one playing". Kept
 *  here so the list, the bar and the queue all use the same one. */
export function PlayingBars({ className }: { className?: string }) {
  return (
    <span className={clsx('flex items-end gap-[3px]', className)} aria-hidden>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-[3px] origin-bottom animate-eq rounded-full bg-[color:var(--signal,var(--color-lime-flash))]"
          style={{ height: `${[10, 16, 12][i]}px`, animationDelay: `${i * 0.18}s` }}
        />
      ))}
    </span>
  )
}

/** What a cover shows about its own song: the bars while it plays, and on
 *  hover the thing a click will do. Sits inside a `group`. */
export function PlayOverlay({ active, playing }: { active: boolean; playing: boolean }) {
  return (
    <span
      aria-hidden
      className={clsx(
        'absolute inset-0 grid place-items-center bg-black/55 text-white transition-opacity duration-150',
        active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
      )}
    >
      {active && playing ? (
        <>
          <PlayingBars className="h-4 group-hover:hidden" />
          <Pause className="hidden size-4 fill-current group-hover:block" />
        </>
      ) : (
        <Play className="size-4 translate-x-px fill-current" />
      )}
    </span>
  )
}

/** A playlist's art: its first four covers as a 2×2 grid, the first alone
 *  when it has fewer, the glyph when it has none. */
export function PlaylistCover({
  covers,
  className,
  rounded = 'rounded-ctl',
  iconClassName,
}: {
  covers: string[]
  className?: string
  rounded?: string
  iconClassName?: string
}) {
  if (covers.length < 4) {
    return (
      <Artwork
        src={covers[0]}
        hasCover={covers.length > 0}
        className={className}
        rounded={rounded}
        iconClassName={iconClassName}
      />
    )
  }
  return (
    <span
      className={clsx(
        'grid shrink-0 grid-cols-2 grid-rows-2 overflow-hidden bg-black/40 ring-1 ring-fg/[0.08]',
        rounded,
        className,
      )}
    >
      {covers.slice(0, 4).map((src) => (
        <img
          key={src}
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="size-full object-cover"
        />
      ))}
    </span>
  )
}
