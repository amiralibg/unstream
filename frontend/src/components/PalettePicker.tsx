import { useId } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import clsx from 'clsx'
import { useMessages } from '../lib/i18n'
import { SPRING_SNAPPY } from '../lib/motion'
import { PALETTES, setPalette, usePalette, type Palette } from '../lib/theme'

const SWATCH: Record<Palette, string> = {
  mono: '#efefef',
  lime: '#c8f24f',
  blue: '#5b9cff',
}

export function PalettePicker({
  className,
  compact = false,
}: {
  className?: string
  compact?: boolean
}) {
  const m = useMessages()
  const current = usePalette()
  const reduced = useReducedMotion()
  const pillId = useId()

  return (
    <div className={clsx('flex items-center gap-2', className)}>
      {!compact && <span className="text-micro font-semibold text-ink-400">{m.theme.palette}</span>}
      <div
        role="radiogroup"
        aria-label={m.theme.palette}
        className="flex items-center gap-0.5 rounded-full border border-fg/[0.09] bg-fg/[0.04] p-0.5"
      >
        {PALETTES.map((option) => {
          const active = option === current
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={active}
              title={m.theme.palettes[option]}
              onClick={() => setPalette(option)}
              className={clsx(
                'relative flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-micro font-medium transition-colors duration-150 active:scale-95 pointer-coarse:h-8',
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
              <span
                aria-hidden
                className="relative z-10 size-2.5 rounded-full ring-1 ring-fg/[0.18]"
                style={{ background: SWATCH[option] }}
              />
              {!compact && <span className="relative z-10">{m.theme.palettes[option]}</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}
