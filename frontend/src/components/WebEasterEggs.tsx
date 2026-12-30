import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Disc3, Sparkles, Volume2 } from 'lucide-react'
import clsx from 'clsx'
import { useMessages } from '../lib/i18n'
import { EASE_OUT, SPRING_GENTLE, SPRING_SNAPPY } from '../lib/motion'
import { playNote, playStudioChord, playVinylTick } from '../lib/webSynth'

// ---------------------------------------------------------------------------
// 1. Crate-Digger Interactive Hero Vinyl Disc
// ---------------------------------------------------------------------------

interface CrateRecord {
  title: string
  artist: string
  year: string
  query: string
  accent: string
  labelBg: string
}

const CRATE_RECORDS: CrateRecord[] = [
  {
    title: 'Gole Yakh',
    artist: 'Kourosh Yaghmaei',
    year: '1973',
    query: 'Kourosh Yaghmaei Gole Yakh',
    accent: '#c8f24f',
    labelBg: 'radial-gradient(circle at 35% 30%, #2c3518 0%, #14170c 100%)',
  },
  {
    title: 'In Rainbows',
    artist: 'Radiohead',
    year: '2007',
    query: 'Radiohead In Rainbows',
    accent: '#f97316',
    labelBg: 'radial-gradient(circle at 35% 30%, #431c0d 0%, #190c07 100%)',
  },
  {
    title: 'Random Access Memories',
    artist: 'Daft Punk',
    year: '2013',
    query: 'Daft Punk Random Access Memories',
    accent: '#eab308',
    labelBg: 'radial-gradient(circle at 35% 30%, #3d310c 0%, #161206 100%)',
  },
  {
    title: 'Kind of Blue',
    artist: 'Miles Davis',
    year: '1959',
    query: 'Miles Davis Kind of Blue',
    accent: '#60a5fa',
    labelBg: 'radial-gradient(circle at 35% 30%, #122744 0%, #09111f 100%)',
  },
]

interface HeroVinylProps {
  studioMode: boolean
  onPickRecord?: (query: string) => void
}

/** Tactile matte obsidian vinyl record beside the hero.
 *  - Click once to spin/pause with real rotational momentum
 *  - Double-click to flip through 4 classic crate-digger pressings
 *  - Click the revealed caption pill to search that record in one tap */
export function HeroVinyl({ studioMode, onPickRecord }: HeroVinylProps) {
  const m = useMessages()
  const reduced = useReducedMotion()
  const [spinning, setSpinning] = useState(false)
  const [recordIdx, setRecordIdx] = useState(0)
  const [scratching, setScratching] = useState(false)
  const clickTimer = useRef<number | null>(null)
  const scratchTimer = useRef<number | null>(null)

  const record = CRATE_RECORDS[recordIdx]
  const activeSpin = spinning || studioMode

  useEffect(() => {
    return () => {
      if (clickTimer.current) window.clearTimeout(clickTimer.current)
      if (scratchTimer.current) window.clearTimeout(scratchTimer.current)
    }
  }, [])

  const triggerScratch = useCallback(() => {
    setScratching(true)
    if (scratchTimer.current) window.clearTimeout(scratchTimer.current)
    scratchTimer.current = window.setTimeout(() => setScratching(false), 260)
  }, [])

  const handleClick = () => {
    if (clickTimer.current) {
      // Double click — swap record pressing from the crate!
      window.clearTimeout(clickTimer.current)
      clickTimer.current = null
      const next = (recordIdx + 1) % CRATE_RECORDS.length
      setRecordIdx(next)
      setSpinning(true)
      triggerScratch()
      playNote(next + 2, 0.045)
      return
    }

    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null
      setSpinning((prev) => {
        const next = !prev
        playVinylTick(next)
        return next
      })
      triggerScratch()
    }, 210)
  }

  return (
    <div className="relative flex flex-col items-center pt-2 select-none">
      {/* Barely-there halo only when actively spinning */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-4 rounded-full blur-2xl transition-opacity duration-500"
        style={{
          opacity: activeSpin ? 1 : 0,
          background: `radial-gradient(circle, color-mix(in srgb, ${record.accent} 11%, transparent), transparent 65%)`,
        }}
      />

      {/* Interactive Matte Vinyl Turntable Disc */}
      <motion.button
        type="button"
        onClick={handleClick}
        aria-label={m.easter.vinylHint}
        title={m.easter.vinylHint}
        whileHover={reduced ? undefined : { scale: 1.035 }}
        whileTap={reduced ? undefined : { scale: 0.965 }}
        transition={SPRING_SNAPPY}
        className="group relative grid size-36 place-items-center rounded-full p-0 focus-visible:outline-2 focus-visible:outline-offset-4 sm:size-40"
      >
        {/* Spinning grooved platter */}
        <span
          className={clsx(
            'relative grid size-full place-items-center rounded-full border border-fg/[0.14] shadow-[0_12px_28px_color-mix(in_oklab,var(--color-shade)_34%,transparent),inset_0_1px_0_rgba(255,255,255,0.16)]',
            !reduced && activeSpin && 'animate-[spin_6.5s_linear_infinite]',
            !reduced && scratching && 'scale-[0.97]',
          )}
          style={{
            background: `
              radial-gradient(circle at 50% 50%,
                transparent 0 28%,
                rgba(255,255,255,0.035) 28.5%,
                transparent 29.5%,
                rgba(255,255,255,0.03) 36%,
                transparent 37%,
                rgba(255,255,255,0.035) 45%,
                transparent 46%,
                rgba(255,255,255,0.025) 56%,
                transparent 57%,
                rgba(255,255,255,0.035) 68%,
                transparent 69%,
                rgba(255,255,255,0.03) 80%,
                transparent 81%,
                rgba(255,255,255,0.05) 94%,
                transparent 96%
              ),
              conic-gradient(
                from 25deg,
                #0b0b0b 0deg,
                #1b1b1b 42deg,
                #090909 105deg,
                #171717 195deg,
                #0a0a0a 265deg,
                #202020 315deg,
                #0b0b0b 360deg
              )
            `,
          }}
        >
          {/* Record center label */}
          <span
            className="grid size-14 place-items-center rounded-full border border-white/15 shadow-inner transition-colors duration-500 sm:size-15"
            style={{ background: record.labelBg }}
          >
            {/* Accent ring */}
            <span
              className="grid size-10 place-items-center rounded-full border transition-colors duration-500"
              style={{ borderColor: `color-mix(in srgb, ${record.accent} 55%, transparent)` }}
            >
              {/* Spindle hole */}
              <span className="size-2.5 rounded-full bg-ink-950 ring-1 ring-white/25" />
            </span>
          </span>
        </span>

        {/* Subtle tonearm cue indicator */}
        <span
          aria-hidden="true"
          className={clsx(
            'pointer-events-none absolute top-0.5 end-0.5 grid size-7 place-items-center rounded-full border border-fg/[0.12] bg-ink-900/95 shadow-sm transition-transform duration-300',
            activeSpin ? 'rotate-12 scale-100' : 'rotate-0 scale-95',
          )}
        >
          <span
            className={clsx(
              'size-2 rounded-full transition-colors duration-300',
              activeSpin && 'animate-pulse',
            )}
            style={{
              background: activeSpin ? record.accent : 'var(--color-ink-500)',
              boxShadow: activeSpin ? `0 0 8px ${record.accent}` : undefined,
            }}
          />
        </span>
      </motion.button>

      {/* Interactive Record Crate Label Pill */}
      <AnimatePresence mode="wait">
        <motion.button
          key={record.title}
          type="button"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
          transition={{ duration: 0.22, ease: EASE_OUT }}
          onClick={() => onPickRecord?.(record.query)}
          dir="ltr"
          title={m.easter.vinylSearch(record.title)}
          className="mt-3 inline-flex max-w-[190px] items-center gap-1.5 rounded-full border border-fg/[0.09] bg-fg/[0.04] px-3 py-1 text-[11px] font-medium text-ink-300 backdrop-blur-md transition hover:border-fg/[0.18] hover:bg-fg/[0.08] hover:text-ink-100 active:scale-[0.97]"
        >
          <Disc3
            className={clsx('size-3 shrink-0', !reduced && activeSpin && 'animate-spin')}
            style={{ color: record.accent, animationDuration: '3.2s' }}
          />
          <span className="truncate">{record.title}</span>
          <span className="shrink-0 font-mono text-[10px] text-ink-500">{record.year}</span>
        </motion.button>
      </AnimatePresence>
    </div>
  )
}

// ---------------------------------------------------------------------------
// 2. Konami Code & Secret Keyboard Chord Listener + Floating Particle Burst
// ---------------------------------------------------------------------------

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

export function useSecretCode(onTrigger: (source: 'konami' | 'word') => void) {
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
          <Sparkles
            className="size-3.5"
            style={{ color: 'var(--signal, var(--color-lime-flash))' }}
          />
          <span>{m.easter.studioActive}</span>
        </motion.button>
      )}
    </AnimatePresence>
  )
}

// ---------------------------------------------------------------------------
// 3. Hidden-in-Plain-Sight Footer BPM Tapper
// ---------------------------------------------------------------------------

/** Tiny interactive BPM detector tucked into the footer. Tap in rhythm with
 *  whatever song is in your head — measures live tempo & pulses to the beat! */
export function BpmTapper() {
  const m = useMessages()
  const [bpm, setBpm] = useState<number | null>(null)
  const [beat, setBeat] = useState(0)
  const taps = useRef<number[]>([])
  const resetTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimer.current) window.clearTimeout(resetTimer.current)
    }
  }, [])

  const handleTap = () => {
    const now = performance.now()
    const recent = taps.current.filter((t) => now - t < 2600)
    recent.push(now)
    taps.current = recent.slice(-8)
    setBeat((b) => b + 1)
    playNote(recent.length - 1, 0.025)

    if (recent.length >= 2) {
      let sum = 0
      for (let i = 1; i < recent.length; i++) sum += recent[i] - recent[i - 1]
      const avgMs = sum / (recent.length - 1)
      const measured = Math.round(60000 / avgMs)
      if (measured >= 40 && measured <= 240) setBpm(measured)
    }

    if (resetTimer.current) window.clearTimeout(resetTimer.current)
    resetTimer.current = window.setTimeout(() => {
      taps.current = []
      setBpm(null)
    }, 6500)
  }

  return (
    <button
      type="button"
      onClick={handleTap}
      title={m.easter.bpmHint}
      aria-label={m.easter.bpmHint}
      className="group inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.03] px-2.5 py-1 text-[11px] font-medium text-ink-400 transition hover:border-fg/[0.16] hover:bg-fg/[0.07] hover:text-ink-200 active:scale-95"
    >
      <span
        key={beat}
        aria-hidden="true"
        className="size-1.5 rounded-full transition-transform duration-150"
        style={{
          background: bpm ? 'var(--signal, var(--color-lime-flash))' : 'var(--color-ink-500)',
          boxShadow: bpm
            ? '0 0 8px color-mix(in srgb, var(--signal, var(--color-lime-flash)) 75%, transparent)'
            : undefined,
          transform: beat > 0 ? 'scale(1.35)' : undefined,
        }}
      />
      <Volume2 className="size-3 opacity-60 group-hover:opacity-100" />
      <span dir="ltr" className="font-mono tabular-nums">
        {bpm ? `${bpm} BPM` : 'TAP BPM'}
      </span>
    </button>
  )
}

// ---------------------------------------------------------------------------
// 4. Subtle Pointer-Tracking 3D Tilt & Specular Spotlight Card
// ---------------------------------------------------------------------------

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
