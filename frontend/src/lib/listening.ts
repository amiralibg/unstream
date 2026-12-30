import { useSyncExternalStore } from 'react'
import type { QueueItem } from './player'

export interface Listen {
  id: string
  title: string
  artist: string
  album: string
  coverUrl?: string
  playedAt: number
}

const HISTORY_KEY = 'unstream:listening:v1'
const ENABLED_KEY = 'unstream:listening:enabled'
const LIMIT = 1000

function readHistory(): Listen[] {
  try {
    const rows = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')
    if (!Array.isArray(rows)) return []
    return rows
      .slice(0, LIMIT)
      .filter(
        (row) =>
          row &&
          typeof row.id === 'string' &&
          typeof row.title === 'string' &&
          typeof row.artist === 'string' &&
          typeof row.album === 'string' &&
          Number.isFinite(row.playedAt) &&
          row.playedAt > 0,
      )
  } catch {
    return []
  }
}

function readEnabled() {
  try {
    return localStorage.getItem(ENABLED_KEY) !== '0'
  } catch {
    return true
  }
}

let revision = 0
let state = { history: readHistory(), enabled: readEnabled(), storageError: false }
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function update(next: typeof state) {
  try {
    if (next.enabled !== state.enabled) {
      localStorage.setItem(ENABLED_KEY, next.enabled ? '1' : '0')
    }
    if (next.history !== state.history) {
      if (next.history.length) localStorage.setItem(HISTORY_KEY, JSON.stringify(next.history))
      else localStorage.removeItem(HISTORY_KEY)
    }
  } catch {
    next.storageError = true
  }
  revision++
  state = next
  listeners.forEach((listener) => listener())
}

function clear() {
  update({ ...state, history: [] })
}

function setEnabled(enabled: boolean) {
  if (enabled !== state.enabled) update({ ...state, enabled })
}

export const listeningStore = { getSnapshot: () => state, clear, setEnabled }
export function useListeningHistory() {
  return { ...useSyncExternalStore(subscribe, listeningStore.getSnapshot), clear, setEnabled }
}

/** Bind once to the full-track player. Only forward movement between audible
 * samples counts. Seeking or restoring a session starts a fresh baseline.
 * A natural repeat gets a new play, but scrubbing back can't credit it twice. */
export function trackListening(audio: HTMLAudioElement, current: () => QueueItem | undefined) {
  let previous: number | null = null
  let heard = 0
  let counted = false
  let snapshot = revision

  function reset() {
    previous = null
    heard = 0
    counted = false
  }

  audio.addEventListener('loadstart', reset)
  audio.addEventListener('ended', reset)
  audio.addEventListener('playing', () => {
    previous = audio.currentTime
  })
  for (const event of ['seeking', 'pause', 'volumechange', 'waiting', 'error']) {
    audio.addEventListener(event, () => {
      previous = null
    })
  }
  audio.addEventListener('timeupdate', () => {
    if (counted) return
    // A clear or privacy toggle also discards any partial listening credit.
    if (snapshot !== revision) {
      snapshot = revision
      previous = null
      heard = 0
    }
    if (!state.enabled || audio.paused || audio.seeking || audio.muted || audio.volume === 0) {
      previous = null
      return
    }
    const delta = audio.currentTime - (previous ?? audio.currentTime)
    previous = audio.currentTime
    if (delta <= 0 || delta > 5) return
    heard += delta
    const item = current()
    if (!item) return
    const duration = audio.duration > 0 ? audio.duration : item.duration_ms / 1000
    if (heard < (duration > 0 ? Math.min(30, duration / 2) : 30)) return
    counted = true
    const { id, title, artist, album } = item
    const coverUrl =
      item.coverUrl && /^(https:\/\/[^/]+\.dzcdn\.net\/|\/api\/library\/)/i.test(item.coverUrl)
        ? item.coverUrl
        : undefined
    const listen = { id, title, artist, album, coverUrl, playedAt: Date.now() }
    update({ ...state, history: [listen, ...state.history].slice(0, LIMIT) })
    snapshot = revision
  })
}
