import { useId } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Monitor, Moon, Sun } from 'lucide-react'
import clsx from 'clsx'
import { useMessages } from '../lib/i18n'
import { SPRING_SNAPPY } from '../lib/motion'
import { setThemePreference, THEME_PREFERENCES, useThemePreference } from '../lib/theme'

const ICONS = { system: Monitor, light: Sun, dark: Moon }

export function ThemePicker({
  className,
  compact = false,
}: {
  className?: string
  compact?: boolean
}) {
  const m = useMessages()
  const current = useThemePreference()
  const reduced = useReducedMotion()
  const pillId = useId()

  return (
    <div className={clsx('flex items-center gap-2', className)}>
      {!compact && <span className="text-micro font-semibold text-ink-400">{m.theme.label}</span>}
      <div
        role="radiogroup"
        aria-label={m.theme.label}
        className="flex items-center gap-0.5 rounded-full border border-fg/[0.09] bg-fg/[0.04] p-0.5"
      >
        {THEME_PREFERENCES.map((option) => {
          const Icon = ICONS[option]
          const active = option === current
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={m.theme[option]}
              title={m.theme[option]}
              onClick={() => setThemePreference(option)}
              className={clsx(
                'relative grid size-[26px] place-items-center rounded-full transition-colors duration-150 active:scale-95 pointer-coarse:size-8',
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
              <Icon className="relative z-10 size-3.5" />
            </button>
          )
        })}
      </div>
    </div>
  )
}
