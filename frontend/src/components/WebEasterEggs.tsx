import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import clsx from 'clsx'
import { useMessages } from '../lib/i18n'
import { EASE_OUT, SPRING_GENTLE } from '../lib/motion'
import { playStudioChord, playVinylTick } from '../lib/webSynth'

const KONAMI_SEQ = [
  'ArrowUp',
  'ArrowUp',
  'ArrowDown',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowLeft',
  'ArrowRight',
  'b',
  'a',
]

const SECRET_WORDS = ['vinyl', 'unstream', 'hifi']
const TAPE_WORDS = ['cassette', 'mixtape']

export function useSecretCode(onTrigger: (source: 'konami' | 'word' | 'tape') => void) {
  const keys = useRef<string[]>([])
  const chars = useRef<string>('')

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (typing) return

      // Konami sequence check
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
      keys.current = [...keys.current.slice(-(KONAMI_SEQ.length - 1)), k]
      if (
        keys.current.length === KONAMI_SEQ.length &&
        keys.current.every((val, idx) => val === KONAMI_SEQ[idx])
      ) {
        keys.current = []
        playStudioChord()
        onTrigger('konami')
        return
      }

      // Secret word outside inputs ("vinyl", "hifi", "unstream")
      if (e.key.length === 1 && /^[a-z]$/i.test(e.key)) {
        chars.current = (chars.current + e.key.toLowerCase()).slice(-12)
        if (SECRET_WORDS.some((w) => chars.current.endsWith(w))) {
          chars.current = ''
          playStudioChord()
          onTrigger('word')
        } else if (TAPE_WORDS.some((w) => chars.current.endsWith(w))) {
          chars.current = ''
          onTrigger('tape')
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onTrigger])
}

interface BurstNote {
  id: number
  x: number
  drift: number
  delay: number
  glyph: string
  lime: boolean
}

const NOTE_GLYPHS = ['♪', '♫', '♩', '◉', '✦']

/** Celebratory non-intrusive acoustic note burst triggered by Easter eggs. */
export function AcousticBurst({ burstId }: { burstId: number }) {
  const reduced = useReducedMotion()
  const [notes, setNotes] = useState<BurstNote[]>([])

  useEffect(() => {
    if (burstId === 0 || reduced) return
    const batch: BurstNote[] = Array.from({ length: 14 }, (_, i) => ({
      id: burstId * 100 + i,
      x: 10 + ((i * 6.4) % 82),
      drift: (i % 2 === 0 ? 1 : -1) * (16 + (i % 4) * 10),
      delay: (i % 5) * 0.055,
      glyph: NOTE_GLYPHS[i % NOTE_GLYPHS.length],
      lime: i % 3 === 0,
    }))
    setNotes(batch)
    const timer = window.setTimeout(() => setNotes([]), 2100)
    return () => window.clearTimeout(timer)
  }, [burstId, reduced])

  if (notes.length === 0) return null

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[70] overflow-hidden">
      {notes.map((n) => (
        <motion.span
          key={n.id}
          initial={{ opacity: 0, y: '86vh', x: 0, scale: 0.7 }}
          animate={{
            opacity: [0, 0.95, 0.75, 0],
            y: '14vh',
            x: n.drift,
            scale: [0.7, 1.15, 0.95],
          }}
          transition={{ duration: 1.65, delay: n.delay, ease: EASE_OUT }}
          style={{
            left: `${n.x}%`,
            color: n.lime ? 'var(--signal, var(--color-lime-flash))' : 'var(--color-ink-100)',
            textShadow: n.lime
              ? '0 0 14px color-mix(in srgb, var(--signal, var(--color-lime-flash)) 60%, transparent)'
              : undefined,
          }}
          className="absolute text-lg font-bold"
        >
          {n.glyph}
        </motion.span>
      ))}
    </div>
  )
}

/** Floating subtle pill shown while Studio Mode is active, letting the user
 *  see their Easter egg state and exit cleanly in one click. */
export function StudioModePill({ active, onClose }: { active: boolean; onClose: () => void }) {
  const m = useMessages()
  const reduced = useReducedMotion()

  return (
    <AnimatePresence>
      {active && (
        <motion.button
          type="button"
          onClick={() => {
            playVinylTick(false)
            onClose()
          }}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.94 }}
          transition={SPRING_GENTLE}
          className="fixed bottom-[calc(1.25rem+var(--safe-bottom))] left-1/2 z-40 inline-flex -translate-x-1/2 items-center gap-2 rounded-full border border-[color:var(--signal,var(--color-lime-flash))]/35 bg-ink-900/90 px-3.5 py-2 text-micro font-semibold text-ink-100 shadow-[0_14px_38px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.12)] backdrop-blur-xl transition hover:border-[color:var(--signal,var(--color-lime-flash))]/60 active:scale-95"
        >
          <span className="flex items-end gap-[2px] h-3" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                style={{
                  animationDelay: `${i * 120}ms`,
                  background: 'var(--signal, var(--color-lime-flash))',
                }}
                className="w-[2px] h-full rounded-full animate-eq"
              />
            ))}
          </span>
          <span>{m.easter.studioActive}</span>
        </motion.button>
      )}
    </AnimatePresence>
  )
}

interface TiltSpotlightCardProps {
  children: ReactNode
  className?: string
  /** Max tilt in degrees on hover (fine pointer only). Set 0 for spotlight only. */
  maxTilt?: number
}

/** Opal top-lit glass surface with subtle GPU-accelerated pointer-tracking
 *  specular spotlight and optional micro 3D tilt. Disabled automatically on
 *  touch devices and when `prefers-reduced-motion` is enabled. */
export function TiltSpotlightCard({ children, className, maxTilt = 1.6 }: TiltSpotlightCardProps) {
  const reduced = useReducedMotion()
  const ref = useRef<HTMLDivElement | null>(null)
  const [hovering, setHovering] = useState(false)
  const [styleVars, setStyleVars] = useState({ mx: '50%', my: '0%', rx: '0deg', ry: '0deg' })

  const handleMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (reduced) return
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const px = (e.clientX - rect.left) / rect.width
    const py = (e.clientY - rect.top) / rect.height
    const rx = ((0.5 - py) * maxTilt * 2).toFixed(2)
    const ry = ((px - 0.5) * maxTilt * 2).toFixed(2)
    setStyleVars({
      mx: `${(px * 100).toFixed(1)}%`,
      my: `${(py * 100).toFixed(1)}%`,
      rx: `${rx}deg`,
      ry: `${ry}deg`,
    })
  }

  return (
    <div
      ref={ref}
      onMouseEnter={() => {
        if (!reduced && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
          setHovering(true)
        }
      }}
      onMouseMove={handleMove}
      onMouseLeave={() => {
        setHovering(false)
        setStyleVars({ mx: '50%', my: '0%', rx: '0deg', ry: '0deg' })
      }}
      style={{
        transform:
          !reduced && hovering && maxTilt > 0
            ? `perspective(1100px) rotateX(${styleVars.rx}) rotateY(${styleVars.ry})`
            : undefined,
        transition: hovering
          ? 'transform 120ms cubic-bezier(0.23, 1, 0.32, 1)'
          : 'transform 420ms cubic-bezier(0.23, 1, 0.32, 1)',
      }}
      className={clsx('relative', className)}
    >
      {/* Pointer-following specular sheen */}
      {!reduced && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-20 rounded-[inherit] transition-opacity duration-300"
          style={{
            opacity: hovering ? 1 : 0,
            background: `radial-gradient(360px circle at ${styleVars.mx} ${styleVars.my}, color-mix(in oklab, var(--color-fg) 4.5%, transparent), transparent 65%)`,
          }}
        />
      )}
      {children}
    </div>
  )
}
