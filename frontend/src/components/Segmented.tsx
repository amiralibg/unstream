import { useId, type KeyboardEvent, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import clsx from 'clsx'
import { SPRING_SNAPPY } from '../lib/motion'

export interface SegmentedOption<T extends string> {
  value: T
  /** What is drawn: a word, or an icon. */
  content: ReactNode
  /** Spoken name, needed when `content` is an icon. */
  label?: string
  title?: string
  lang?: string
}

/** The one control for picking between a few answers that all stay on screen.
 *
 *  Quality, lyrics, language, theme, colour, sorting and filters used to be
 *  drawn six separate ways. A radio group: arrow keys move the choice, Tab
 *  goes past it. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
  disabled = false,
}: {
  label: string
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  className?: string
  disabled?: boolean
}) {
  const reduced = useReducedMotion()
  const pillId = useId()

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl'
    const step =
      e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
        ? 1
        : e.key === 'ArrowUp' || e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')
          ? -1
          : 0
    if (step === 0) return
    e.preventDefault()
    e.stopPropagation()
    const at = options.findIndex((o) => o.value === value)
    const next = (at + step + options.length) % options.length
    onChange(options[next].value)
    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={clsx(
        'inline-flex shrink-0 items-center rounded-full bg-fg/[0.06] p-0.5',
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={option.label}
            title={option.title ?? option.label}
            lang={option.lang}
            tabIndex={active ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={clsx(
              'relative flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-full px-2.5 text-micro font-medium tabular-nums transition-colors duration-150 pointer-coarse:h-9 pointer-coarse:min-w-9 pointer-coarse:px-3',
              active ? 'text-ink-100' : 'text-ink-400 hover:text-ink-100',
            )}
          >
            {active && (
              <motion.span
                layoutId={pillId}
                transition={reduced ? { duration: 0 } : SPRING_SNAPPY}
                className="absolute inset-0 rounded-full bg-segment shadow-segment"
              />
            )}
            <span className="relative z-10 flex items-center gap-1.5 whitespace-nowrap">
              {option.content}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** A segmented control with its name beside it, as the settings list it. */
export function Labelled({
  label,
  className,
  compact = false,
  children,
}: {
  label: string
  className?: string
  /** Just the control, for a header where its options speak for themselves. */
  compact?: boolean
  children: ReactNode
}) {
  if (compact) return <div className={className}>{children}</div>
  return (
    <div className={clsx('flex items-center gap-3', className)}>
      <span className="text-mini text-ink-200">{label}</span>
      {children}
    </div>
  )
}
