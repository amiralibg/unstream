import { useId } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import clsx from 'clsx'
import { QUALITIES, qualityLabel } from '../lib/api'
import { useDownloadSettings } from '../lib/downloads'
import { useMessages } from '../lib/i18n'
import { SPRING_SNAPPY } from '../lib/motion'

export function QualityPicker({
  className,
  compact = false,
}: {
  className?: string
  compact?: boolean
}) {
  const { quality, setQuality } = useDownloadSettings()
  const m = useMessages()
  const reduced = useReducedMotion()
  const pillId = useId()

  return (
    <div className={clsx('flex items-center gap-2', className)}>
      {!compact && <span className="text-micro font-semibold text-ink-400">{m.quality.label}</span>}
      <div
        role="radiogroup"
        aria-label={m.quality.group}
        className="flex items-center gap-0.5 rounded-full border border-fg/[0.09] bg-fg/[0.04] p-0.5"
      >
        {QUALITIES.map((option) => {
          const active = option === quality
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={active}
              title={m.quality.hints[option]}
              onClick={() => setQuality(option)}
              className={clsx(
                'relative rounded-full px-2.5 py-1 text-micro font-medium tabular-nums transition-colors duration-150 active:scale-95 pointer-coarse:px-3 pointer-coarse:py-1.5',
                active ? 'text-ink-100' : 'text-ink-400 hover:text-ink-100',
              )}
            >
              {active && (
                <motion.span
                  layoutId={pillId}
                  transition={reduced ? { duration: 0.01 } : SPRING_SNAPPY}
                  className="absolute inset-0 rounded-full bg-fg/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                />
              )}
              <span className="relative z-10">{qualityLabel(option, m)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
