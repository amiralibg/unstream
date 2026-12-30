import { useRef, useState } from 'react'
import clsx from 'clsx'
import { playNote, playStudioChord } from '../lib/webSynth'

interface BrandEmblemProps {
  /** Compact size inside headers or larger inside feature highlights. */
  size?: 'sm' | 'md'
  /** Active Studio Mode makes the 5 bars continuously pulse like live audio. */
  studioMode?: boolean
  /** Fired when the user taps the emblem 5× rapidly to toggle Studio Mode. */
  onToggleStudio?: () => void
  className?: string
}

const BAR_HEIGHTS = [7, 13, 18, 12, 7]

/** Unstream's matte obsidian squircle emblem with 5 acoustic bars and a subtle
 *  lime center signal — matching the desktop splash icon.
 *  Secret Easter egg: tap 5 times to toggle Studio / Hi-Fi Mode. */
export function BrandEmblem({
  size = 'md',
  studioMode = false,
  onToggleStudio,
  className,
}: BrandEmblemProps) {
  const taps = useRef<number[]>([])
  const [pulseStep, setPulseStep] = useState(0)

  const handleTap = () => {
    const now = Date.now()
    taps.current = [...taps.current.filter((t) => now - t < 1800), now]
    const count = taps.current.length
    setPulseStep((s) => s + 1)

    if (onToggleStudio && count >= 5) {
      taps.current = []
      playStudioChord()
      onToggleStudio()
    } else if (onToggleStudio && count >= 2) {
      playNote(count - 2, 0.035)
    }
  }

  const sm = size === 'sm'

  return (
    <span
      onClick={onToggleStudio ? handleTap : undefined}
      className={clsx(
        'relative grid shrink-0 place-items-center overflow-hidden border border-fg/[0.12] bg-ink-900',
        'shadow-[0_2px_10px_color-mix(in_oklab,var(--color-shade)_24%,transparent),inset_0_1px_0_rgba(255,255,255,0.08)]',
        'transition-transform duration-200 ease-out',
        sm ? 'size-7 rounded-[9px]' : 'size-8.5 rounded-[11px]',
        studioMode && 'border-[color:var(--signal,var(--color-lime-flash))]/45',
        className,
      )}
    >
      {/* 5 acoustic bars — center bar carries the lime --signal */}
      <span
        key={pulseStep > 0 && !studioMode ? pulseStep : 'idle'}
        aria-hidden="true"
        className="relative z-10 flex items-center gap-[2px]"
      >
        {BAR_HEIGHTS.map((h, i) => {
          const isCenter = i === 2
          const scaled = sm ? Math.round(h * 0.78) : h
          return (
            <span
              key={i}
              style={{
                height: `${scaled}px`,
                animationDelay: `${i * 110}ms`,
                background: isCenter
                  ? 'var(--signal, var(--color-lime-flash))'
                  : 'var(--color-ink-100)',
              }}
              className={clsx(
                'w-[2px] rounded-full transition-transform duration-200',
                !isCenter && 'opacity-80',
                studioMode
                  ? 'animate-eq'
                  : pulseStep > 0
                    ? 'animate-[eq_0.45s_ease-in-out_1]'
                    : 'group-hover:animate-eq',
              )}
            />
          )
        })}
      </span>
    </span>
  )
}
