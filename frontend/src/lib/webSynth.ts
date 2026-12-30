/** Subtle Web Audio API synthesizer for user-gesture micro-interactions and
 *  Easter eggs. Strictly silent until explicitly triggered by a click/key
 *  gesture, very low gain so it feels tactile and studio-grade rather than loud. */

let ctx: AudioContext | null = null

function audioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!ctx) ctx = new Ctor()
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {})
  }
  return ctx
}

/** Soft pentatonic pluck when tapping the brand emblem or BPM tapper. */
export function playNote(step = 0, gainPeak = 0.045) {
  const ac = audioContext()
  if (!ac) return
  // D minor pentatonic across two octaves — warm, moody, late-night vinyl feel.
  const freqs = [293.66, 349.23, 392.0, 440.0, 523.25, 587.33, 698.46, 783.99]
  const freq = freqs[((step % freqs.length) + freqs.length) % freqs.length]
  const now = ac.currentTime

  const osc = ac.createOscillator()
  const filter = ac.createBiquadFilter()
  const gain = ac.createGain()

  osc.type = 'triangle'
  osc.frequency.setValueAtTime(freq, now)

  filter.type = 'lowpass'
  filter.frequency.setValueAtTime(1600, now)
  filter.frequency.exponentialRampToValueAtTime(420, now + 0.28)

  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.32)

  osc.connect(filter)
  filter.connect(gain)
  gain.connect(ac.destination)

  osc.start(now)
  osc.stop(now + 0.34)
}

/** Warm lo-fi studio chord arpeggio when unlocking Studio Mode or Konami. */
export function playStudioChord() {
  const ac = audioContext()
  if (!ac) return
  // Dm9 arpeggio: D4, F4, A4, C5, E5
  const notes = [293.66, 349.23, 440.0, 523.25, 659.25]
  const now = ac.currentTime

  notes.forEach((freq, i) => {
    const start = now + i * 0.055
    const osc = ac.createOscillator()
    const filter = ac.createBiquadFilter()
    const gain = ac.createGain()

    osc.type = 'sine'
    osc.frequency.setValueAtTime(freq, start)

    filter.type = 'lowpass'
    filter.frequency.setValueAtTime(2200, start)

    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(0.04, start + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.72)

    osc.connect(filter)
    filter.connect(gain)
    gain.connect(ac.destination)

    osc.start(start)
    osc.stop(start + 0.75)
  })
}

/** Crisp tactile vinyl needle drop / gentle scratch chirp. */
export function playVinylTick(pitchUp = true) {
  const ac = audioContext()
  if (!ac) return
  const now = ac.currentTime

  const osc = ac.createOscillator()
  const gain = ac.createGain()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(pitchUp ? 190 : 310, now)
  osc.frequency.exponentialRampToValueAtTime(pitchUp ? 420 : 140, now + 0.075)

  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.exponentialRampToValueAtTime(0.035, now + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085)

  osc.connect(gain)
  gain.connect(ac.destination)

  osc.start(now)
  osc.stop(now + 0.095)
}
