import type { DiscoveryPool } from './api'
import type { Listen } from './listening'

export function localDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
}

const key = (name: string) => name.normalize('NFKC').trim().toLowerCase()
const primary = (name: string) => name.split(', ')[0].trim()

export function taste(history: Listen[], now: number) {
  const profile = new Map<
    string,
    { artist: string; plays: number; weight: number; latest: number }
  >()
  for (const row of history) {
    const artist = primary(row.artist)
    if (!artist || artist.length > 160) continue
    const entry = profile.get(key(artist)) ?? { artist, plays: 0, weight: 0, latest: row.playedAt }
    entry.plays++
    entry.weight += 2 ** (-Math.max(0, now - row.playedAt) / (21 * 86400000))
    profile.set(key(artist), entry)
  }
  return [...profile.values()].sort((a, b) => b.weight - a.weight)
}

// Cycle through artists before repeating one, rotating their records independently.
function rotate<T>(items: T[], artist: (x: T) => string, offset: number, count: number) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = key(artist(item))
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(item)
  }
  const rows = [...groups.values()]
  const result: T[] = []
  for (let round = 0; result.length < Math.min(count, items.length); round++) {
    for (let i = 0; i < rows.length && result.length < count; i++) {
      const row = rows[(offset + i) % rows.length]
      if (round < row.length) result.push(row[(offset + round) % row.length])
    }
  }
  return result
}

export type Issue = {
  day: number
  daily: DiscoveryPool['albums']
  feature: DiscoveryPool['albums']
  mix: DiscoveryPool['tracks']
}
export function edition(pool: DiscoveryPool, history: Listen[], day: number, saved?: Issue): Issue {
  const keep = saved && Math.floor(saved.day / 14) === Math.floor(day / 14) ? saved : undefined
  const pinned = keep?.day === day ? keep.daily : []
  const heard = new Set(history.map((x) => key(primary(x.artist)) + '|' + key(x.title)))
  const known = new Set(history.map((x) => key(primary(x.artist)) + '|' + key(x.album)))
  const albums = pool.albums.filter((a) => !known.has(key(a.artist) + '|' + key(a.title)))
  const fortnight = Math.floor(day / 14)
  const feature = keep?.feature.length
    ? keep.feature
    : rotate(
        albums
          .filter((a) => !pinned.some((b) => b.id === a.id))
          .toSorted((a, b) => b.release_date.localeCompare(a.release_date)),
        (a) => a.artist,
        fortnight,
        Math.min(5, Math.max(0, albums.length - 2)),
      )
  const rest = albums.filter((a) => !feature.some((b) => b.id === a.id))
  const fresh = rest.filter((a) => !saved?.daily.some((b) => a.id === b.id))
  const daily = pinned.length
    ? pinned
    : rotate(fresh.length >= 2 ? fresh : rest, (a) => a.artist, day, 2)
  const songs = pool.tracks.filter(
    (t) => !t.file_id && !heard.has(key(t.artists[0]) + '|' + key(t.title)),
  )
  return {
    day,
    daily,
    feature,
    mix: keep?.mix.length ? keep.mix : rotate(songs, (t) => t.artists[0], fortnight, 16),
  }
}
