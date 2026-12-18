import { useSyncExternalStore } from 'react'

/** One shared Audio element for 30-second previews — starting a preview
 *  stops the previous one, like any music UI. */

let currentId: string | null = null
let loading = false
let audio: HTMLAudioElement | null = null

const listeners = new Set<() => void>()
const startHooks = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function ensureAudio(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio()
    audio.addEventListener('ended', () => {
      currentId = null
      loading = false
      emit()
    })
    audio.addEventListener('error', () => {
      currentId = null
      loading = false
      emit()
    })
    audio.addEventListener('waiting', () => {
      loading = true
      emit()
    })
    audio.addEventListener('playing', () => {
      loading = false
      emit()
    })
  }
  return audio
}

/** Register a callback fired whenever a 30s preview begins playing — used by
 *  PlayerProvider so full-track playback pauses automatically. */
export function onPreviewStart(cb: () => void): () => void {
  startHooks.add(cb)
  return () => {
    startHooks.delete(cb)
  }
}

/** Stop any active preview clip — called when full-track playback begins. */
export function stopPreview(): void {
  if (!audio && currentId === null) return
  if (audio && !audio.paused) audio.pause()
  if (currentId !== null || loading) {
    currentId = null
    loading = false
    emit()
  }
}

export function togglePreview(id: string, url: string) {
  const el = ensureAudio()
  if (currentId === id) {
    el.pause()
    currentId = null
    loading = false
    emit()
    return
  }
  for (const cb of startHooks) cb()
  currentId = id
  loading = true
  emit()
  // Resume a paused clip instead of restarting it; anything else reloads.
  if (el.src !== url) el.src = url
  el.play().catch(() => {
    currentId = null
    loading = false
    emit()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Per-row selector returning a primitive (0 = idle, 1 = loading, 2 = playing)
 *  so starting or stopping a preview only re-renders the affected row(s),
 *  never every track in a 500-row collection. */
export function usePreviewStatus(id: string): 0 | 1 | 2 {
  return useSyncExternalStore(subscribe, () => {
    if (currentId !== id) return 0
    return loading ? 1 : 2
  })
}

export function usePlayingPreviewId(): string | null {
  return useSyncExternalStore(subscribe, () => currentId)
}

export function usePreviewLoading(): boolean {
  return useSyncExternalStore(subscribe, () => loading)
}
