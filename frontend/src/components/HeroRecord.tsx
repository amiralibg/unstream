import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { useReducedMotion } from 'motion/react'
import { ChevronRight, Search } from 'lucide-react'
import clsx from 'clsx'
import { faNumerals, useMessages } from '../lib/i18n'
import { playVinylTick, startScratch } from '../lib/webSynth'
import './record.css'

interface Side {
  title: string
  query: string
}

interface CrateRecord {
  artist: string
  year: string
  /** The paper in the middle, and the ink on it. */
  label: string
  ink: string
  a: Side
  b: Side
}

const CRATE: CrateRecord[] = [
  {
    artist: 'Kourosh Yaghmaei',
    year: '1973',
    label: '#c8f24f',
    ink: '#1d2408',
    a: { title: 'Gole Yakh', query: 'Kourosh Yaghmaei Gole Yakh' },
    b: { title: 'Del Dareh Pir Misheh', query: 'Kourosh Yaghmaei Del Dareh Pir Misheh' },
  },
  {
    artist: 'Radiohead',
    year: '2007',
    label: '#e8622c',
    ink: '#2a0d02',
    a: { title: 'In Rainbows', query: 'Radiohead In Rainbows' },
    b: { title: '4 Minute Warning', query: 'Radiohead 4 Minute Warning' },
  },
  {
    artist: 'Daft Punk',
    year: '2013',
    label: '#e3b341',
    ink: '#2b1f04',
    a: { title: 'Random Access Memories', query: 'Daft Punk Random Access Memories' },
    b: { title: 'Horizon', query: 'Daft Punk Horizon' },
  },
  {
    artist: 'Miles Davis',
    year: '1959',
    label: '#5b8fd6',
    ink: '#071a33',
    a: { title: 'Kind of Blue', query: 'Miles Davis Kind of Blue' },
    b: { title: 'Flamenco Sketches', query: 'Miles Davis Flamenco Sketches alternate take' },
  },
]

/** Degrees a second at the two speeds a turntable has. */
const RPM_33 = 200
const RPM_45 = 270

/** The record beside the headline.
 *
 *  It is a small machine with one rule: whatever is happening on the page
 *  happens to it. Press it and the needle drops. Search, and it changes up to
 *  45 until the answer is in. Take hold of it and it goes where the hand
 *  goes, with the sound that makes, then finds its own speed again. Turn it
 *  over (double-click) and there is a B-side.
 */
export function HeroRecord({ busy, onPick }: { busy: boolean; onPick: (query: string) => void }) {
  const m = useMessages()
  const reduced = useReducedMotion() ?? false
  const [at, setAt] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [playing, setPlaying] = useState(false)
  const discRef = useRef<HTMLSpanElement | null>(null)
  const angle = useRef(0)
  const speed = useRef(0)
  const held = useRef<{ last: number; time: number; moved: number } | null>(null)
  const scratch = useRef<ReturnType<typeof startScratch> | null>(null)
  const clicks = useRef<number | null>(null)

  const record = CRATE[at]
  const side = flipped ? record.b : record.a
  const running = playing || busy
  const target = reduced ? 0 : busy ? RPM_45 : playing ? RPM_33 : 0

  // Runs only while there is movement to show, and never off screen.
  useEffect(() => {
    const disc = discRef.current
    if (!disc) return
    let frame = 0
    let before = 0
    let visible = true
    const tick = (now: number) => {
      const dt = Math.min(0.05, before ? (now - before) / 1000 : 0)
      before = now
      if (!held.current) {
        // A platter has weight: it takes a moment to reach a speed or lose it.
        speed.current += (target - speed.current) * Math.min(1, dt * 2.6)
        if (target === 0 && Math.abs(speed.current) < 1) speed.current = 0
        angle.current += speed.current * dt
      }
      disc.style.transform = `rotate(${angle.current}deg)`
      if (visible && (target !== 0 || speed.current !== 0 || held.current)) {
        frame = requestAnimationFrame(tick)
      } else {
        frame = 0
        before = 0
      }
    }
    const start = () => {
      if (!frame && visible) frame = requestAnimationFrame(tick)
    }
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      start()
    })
    seen.observe(disc)
    disc.addEventListener('record:wake', start)
    start()
    return () => {
      cancelAnimationFrame(frame)
      seen.disconnect()
      disc.removeEventListener('record:wake', start)
    }
  }, [target])

  useEffect(
    () => () => {
      scratch.current?.stop()
      if (clicks.current) window.clearTimeout(clicks.current)
    },
    [],
  )

  const pointerAngle = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const radians = Math.atan2(
      e.clientY - (box.top + box.height / 2),
      e.clientX - (box.left + box.width / 2),
    )
    return (radians * 180) / Math.PI
  }

  const grab = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    held.current = { last: pointerAngle(e), time: performance.now(), moved: 0 }
    discRef.current?.dispatchEvent(new Event('record:wake'))
  }

  const drag = (e: PointerEvent<HTMLButtonElement>) => {
    const hold = held.current
    if (!hold || reduced) return
    const now = performance.now()
    const here = pointerAngle(e)
    const turned = ((here - hold.last + 540) % 360) - 180
    const seconds = Math.max(0.004, (now - hold.time) / 1000)
    angle.current += turned
    // Under the flip, the same hand turns the disc the other way.
    speed.current = speed.current * 0.6 + (turned / seconds) * 0.4
    hold.moved += Math.abs(turned)
    hold.last = here
    hold.time = now
    if (hold.moved > 4) {
      scratch.current ??= startScratch()
      scratch.current.move(speed.current)
    }
  }

  const release = () => {
    const hold = held.current
    held.current = null
    scratch.current?.stop()
    scratch.current = null
    // Let go of a record you were holding still and it does not fly off.
    if (hold && performance.now() - hold.time > 90) speed.current = 0
    speed.current = Math.max(-900, Math.min(900, speed.current))
    dragged.current = (hold?.moved ?? 0) > 6
  }
  const dragged = useRef(false)

  const press = useCallback(() => {
    if (dragged.current) {
      dragged.current = false
      return
    }
    if (clicks.current) {
      window.clearTimeout(clicks.current)
      clicks.current = null
      setFlipped((f) => !f)
      playVinylTick(true)
      return
    }
    clicks.current = window.setTimeout(() => {
      clicks.current = null
      setPlaying((on) => {
        playVinylTick(!on)
        return !on
      })
    }, 230)
  }, [])

  const swap = () => {
    setAt((i) => (i + 1) % CRATE.length)
    setFlipped(false)
    setPlaying(true)
    playVinylTick(true)
  }

  return (
    <div className="record-deck" data-running={running} dir="ltr">
      <button
        type="button"
        className="record-body"
        aria-pressed={playing}
        aria-label={m.easter.vinylHint}
        title={m.easter.vinylHint}
        onClick={press}
        onPointerDown={grab}
        onPointerMove={drag}
        onPointerUp={release}
        onPointerCancel={release}
      >
        <span className="record-flip" data-flipped={flipped}>
          <span ref={discRef} className="record-disc">
            {([record.a, record.b] as const).map((face, i) => (
              <span key={i} className="record-face" data-face={i === 0 ? 'a' : 'b'}>
                <span className="record-grooves" />
                <span
                  key={`${at}-${i}`}
                  className="record-label"
                  style={{ background: record.label, color: record.ink }}
                >
                  <span className="record-label-title">{face.title}</span>
                  <span className="record-label-side">{i === 0 ? 'A' : 'B'}</span>
                </span>
              </span>
            ))}
          </span>
          {/* Light stays where the lamp is; only the vinyl turns under it. */}
          <span className="record-sheen" />
        </span>
      </button>
      <svg className="record-arm" viewBox="0 0 60 150" aria-hidden="true">
        <circle cx="44" cy="16" r="11" className="arm-base" />
        <path d="M44 16 L44 96 L31 126" className="arm-tube" />
        <path d="M34.5 119 L27 136 L20.5 133 L28 116 Z" className="arm-head" />
        <circle cx="44" cy="16" r="4.5" className="arm-pivot" />
      </svg>

      <div className="mt-4 flex items-center justify-center gap-1">
        <button
          type="button"
          onClick={() => onPick(side.query)}
          title={m.easter.vinylSearch(side.title)}
          className="group flex h-9 max-w-[13rem] items-center gap-2 rounded-full px-3 text-mini text-ink-300 transition-colors hover:bg-fg/[0.06] hover:text-ink-100"
        >
          <Search className="size-3.5 shrink-0 text-ink-400" />
          <span key={side.title} className="min-w-0 animate-fade-up truncate">
            {side.title}
          </span>
        </button>
        <button
          type="button"
          onClick={swap}
          aria-label={m.easter.vinylNext}
          title={m.easter.vinylNext}
          className="grid size-9 shrink-0 place-items-center rounded-full text-ink-400 transition-colors hover:bg-fg/[0.06] hover:text-ink-100"
        >
          <ChevronRight className="size-4" />
        </button>
      </div>
      <p className={clsx('text-center text-micro text-ink-400', faNumerals(record.year))}>
        {record.artist}, {record.year}
      </p>
    </div>
  )
}

/** What the record turns into for anyone who types "cassette". Same page,
 *  ten years later. */
export function HeroCassette({ busy, onPick }: { busy: boolean; onPick: (query: string) => void }) {
  const m = useMessages()
  const [playing, setPlaying] = useState(true)
  const song = CRATE[0].a
  return (
    <div className="cassette-deck" data-running={playing || busy} dir="ltr">
      <button
        type="button"
        className="cassette"
        aria-pressed={playing}
        aria-label={m.easter.cassetteHint}
        title={m.easter.cassetteHint}
        onClick={() => {
          setPlaying((on) => !on)
          playVinylTick(!playing)
        }}
        onDoubleClick={() => onPick(song.query)}
      >
        <svg viewBox="0 0 240 152" aria-hidden="true">
          <rect x="1" y="1" width="238" height="150" rx="12" className="tape-shell" />
          <rect x="16" y="14" width="208" height="92" rx="7" className="tape-paper" />
          <rect x="16" y="30" width="208" height="7" className="tape-stripe" />
          <text x="28" y="27" className="tape-text">
            A
          </text>
          <text x="212" y="27" textAnchor="end" className="tape-text">
            C-60
          </text>
          <text x="120" y="98" textAnchor="middle" className="tape-title">
            {song.title}
          </text>
          <rect x="52" y="46" width="136" height="38" rx="19" className="tape-window" />
          {[71, 169].map((x, i) => (
            <g key={x} className="tape-reel" style={{ transformOrigin: `${x}px 65px` }}>
              <circle cx={x} cy="65" r={i === 0 ? 17 : 14} className="tape-wound" />
              <circle cx={x} cy="65" r="9.5" className="tape-hub" />
              {[0, 60, 120].map((turn) => (
                <rect
                  key={turn}
                  x={x - 1.4}
                  y="56.5"
                  width="2.8"
                  height="17"
                  className="tape-tooth"
                  transform={`rotate(${turn} ${x} 65)`}
                />
              ))}
            </g>
          ))}
          <path d="M58 151 L66 118 H174 L182 151 Z" className="tape-foot" />
          {[84, 156].map((x) => (
            <circle key={x} cx={x} cy="135" r="5" className="tape-hole" />
          ))}
        </svg>
      </button>
    </div>
  )
}
