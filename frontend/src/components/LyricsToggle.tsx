import { useId } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Captions, CaptionsOff } from 'lucide-react'
import clsx from 'clsx'
import { useDownloadSettings } from '../lib/downloads'
import { useMessages } from '../lib/i18n'
import { SPRING_SNAPPY } from '../lib/motion'

export function LyricsToggle({
  className,
  compact = false,
}: {
  className?: string
  compact?: boolean
}) {
  const { embedLyrics, setEmbedLyrics } = useDownloadSettings()
  const m = useMessages()
  const reduced = useReducedMotion()
  const pillId = useId()

  const options = [
    { on: true, Icon: Captions, hint: m.lyrics.embed.on },
    { on: false, Icon: CaptionsOff, hint: m.lyrics.embed.off },
  ]

  return (
    <div className={clsx('flex items-center gap-2', className)}>
      {!compact && (
        <span className="text-micro font-semibold text-ink-400">{m.lyrics.embed.label}</span>
      )}
      <div
        role="radiogroup"
        aria-label={m.lyrics.embed.action}
        className="flex items-center gap-0.5 rounded-full border border-fg/[0.09] bg-fg/[0.04] p-0.5"
      >
        {options.map(({ on, Icon, hint }) => {
          const active = on === embedLyrics
          return (
            <button
              key={String(on)}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={hint}
              title={hint}
              onClick={() => setEmbedLyrics(on)}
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
