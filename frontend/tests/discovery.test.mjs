import test from 'node:test'
import assert from 'node:assert/strict'
import { edition, taste, localDay } from '../src/lib/discovery.ts'
const albums = Array.from({ length: 32 }, (_, i) => ({
  id: String(i),
  artist: 'Artist ' + (i % 8),
  title: 'Record ' + i,
  release_date: '2024-01-01',
}))
const tracks = albums.map((a) => ({ ...a, artists: [a.artist] }))
const pool = { albums, tracks }
test('calendar boundaries and stable personalized sections', () => {
  assert.equal(localDay(new Date(2026, 11, 31, 23, 59)) + 1, localDay(new Date(2027, 0, 1)))
  const first = edition(pool, [], 14)
  assert.equal(first.feature.length, 5)
  assert.equal(first.daily.length, 2)
  assert.equal(first.mix.length, 16)
  const next = edition({ ...pool, albums: albums.toReversed() }, [], 15, first)
  assert.deepEqual(next.feature, first.feature)
  assert.deepEqual(next.mix, first.mix)
  assert.equal(new Set([...next.daily, ...first.daily, ...first.feature].map((x) => x.id)).size, 9)
  const later = edition(pool, [], 28, next)
  assert.notDeepEqual(later.mix, first.mix)
  assert.notDeepEqual(later.feature, first.feature)
})
test('empty and partial responses preserve the mix and recover missing sections', () => {
  const partial = edition({ tracks, albums: [] }, [], 14)
  assert.deepEqual(partial.daily, [])
  const next = edition(pool, [], 14, partial)
  assert.equal(next.daily.length, 2)
  assert.deepEqual(next.mix, partial.mix)
  const empty = edition({ tracks: [], albums: [] }, [], 15, next)
  assert.deepEqual(empty.feature, next.feature)
  assert.deepEqual(empty.mix, next.mix)
  assert.equal(edition({ tracks: [], albums: albums.slice(0, 2) }, [], 14).daily.length, 2)
})
test('recent listens outweigh old plays and known music is filtered', () => {
  const now = Date.now()
  const history = [
    { artist: albums[0].artist, title: tracks[0].title, album: albums[0].title, playedAt: now },
    ...Array(3).fill({ artist: 'Old', title: 'a', album: 'b', playedAt: now - 90 * 86400000 }),
  ]
  assert.equal(taste(history, now)[0].artist, albums[0].artist)
  const issue = edition(pool, history, 14)
  assert.ok(![...issue.daily, ...issue.feature, ...issue.mix].some((x) => x.id === '0'))
})
test('listening threshold, seeking, mute, replay, privacy and storage failures', async () => {
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  })
  const { trackListening, listeningStore: s } = await import('../src/lib/listening.ts')
  const audio = Object.assign(new EventTarget(), { duration: 180, currentTime: 0, volume: 1 })
  trackListening(audio, () => ({ id: '1', artist: 'A', title: 'B', album: 'C' }))
  const emit = (type) => audio.dispatchEvent(new Event(type))
  const hear = (n) => {
    emit('playing')
    for (let i = 0; i < n; i++) {
      audio.currentTime++
      emit('timeupdate')
    }
  }
  const count = () => s.getSnapshot().history.length
  hear(10)
  emit('seeking')
  audio.currentTime = 100
  hear(19)
  assert.equal(count(), 0)
  hear(1)
  hear(30)
  assert.equal(count(), 1)
  emit('ended')
  audio.duration = 20
  audio.currentTime = 0
  hear(10)
  assert.equal(count(), 2)
  emit('loadstart')
  audio.muted = true
  hear(30)
  audio.muted = false
  s.setEnabled(false)
  hear(30)
  assert.equal(count(), 2)
  s.setEnabled(true)
  s.clear()
  assert.equal(count(), 0)
  assert.equal(storage.has('unstream:listening:v1'), false)
  globalThis.localStorage.setItem = () => {
    throw Error('quota')
  }
  s.setEnabled(false)
  assert.equal(s.getSnapshot().storageError, true)
  delete globalThis.localStorage
})
