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

/** A needle dragged through a groove: noise whose pitch and loudness follow
 *  the hand. Quiet, and silent the moment the record stops moving. */
export function startScratch(): { move: (degreesPerSecond: number) => void; stop: () => void } {
  const ac = audioContext()
  if (!ac) return { move: () => {}, stop: () => {} }
  const buffer = ac.createBuffer(1, ac.sampleRate, ac.sampleRate)
  const data = buffer.getChannelData(0)
  let last = 0
  for (let i = 0; i < data.length; i++) {
    // Pink-ish rather than white: vinyl has a body, static does not.
    last = last * 0.86 + (Math.random() * 2 - 1) * 0.14
    data[i] = last * 3
  }
  const noise = ac.createBufferSource()
  noise.buffer = buffer
  noise.loop = true
  const tone = ac.createBiquadFilter()
  tone.type = 'bandpass'
  tone.Q.value = 2.4
  tone.frequency.value = 400
  const gain = ac.createGain()
  gain.gain.value = 0
  noise.connect(tone)
  tone.connect(gain)
  gain.connect(ac.destination)
  noise.start()
  return {
    move(speed) {
      const pace = Math.min(1, Math.abs(speed) / 900)
      const now = ac.currentTime
      // Forward and back sound different, which is the whole of the trick.
      const base = speed >= 0 ? 520 : 380
      tone.frequency.setTargetAtTime(base + pace * 1500, now, 0.015)
      noise.playbackRate.setTargetAtTime(0.4 + pace * 1.6, now, 0.015)
      gain.gain.setTargetAtTime(pace * 0.09, now, 0.012)
    },
    stop() {
      const now = ac.currentTime
      gain.gain.setTargetAtTime(0, now, 0.03)
      noise.stop(now + 0.25)
    },
  }
}
