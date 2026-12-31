import { useEffect, useRef, useState } from 'react'
import { useMessages } from '../lib/i18n'
import { playNote } from '../lib/webSynth'

/** The line above the headline. Tap it in time with whatever is in your head
 *  and, four beats in, it tells you the tempo. */
export function HeroBadge() {
  const m = useMessages()
  const [bpm, setBpm] = useState<number | null>(null)
  const [beat, setBeat] = useState(0)
  const taps = useRef<number[]>([])
  const reset = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (reset.current) window.clearTimeout(reset.current)
    },
    [],
  )

  const tap = () => {
    const now = performance.now()
    taps.current = [...taps.current.filter((t) => now - t < 2600), now].slice(-9)
    setBeat((b) => b + 1)
    playNote(taps.current.length - 1, 0.025)
    const n = taps.current.length
    if (n >= 4) {
      const measured = Math.round((60_000 * (n - 1)) / (now - taps.current[0]))
      if (measured >= 40 && measured <= 240) setBpm(measured)
    }
    if (reset.current) window.clearTimeout(reset.current)
    reset.current = window.setTimeout(() => {
      taps.current = []
      setBpm(null)
    }, 5000)
  }

  return (
    <button
      type="button"
      onClick={tap}
      className="-ms-2 inline-flex h-8 animate-fade-up cursor-default items-center gap-2 rounded-full px-2 text-mini text-ink-300"
    >
      <span
        key={beat}
        aria-hidden="true"
        className={beat > 0 ? 'size-2 animate-pop rounded-full' : 'size-2 rounded-full'}
        style={{ background: 'var(--signal, var(--color-lime-flash))' }}
      />
      {bpm ? <span className="tabular-nums">{m.easter.bpm(bpm)}</span> : m.easter.heroBadge}
    </button>
  )
}
