import { useMemo, useState } from 'react'
import { libraryCoverUrl } from '../lib/api'
import { taste } from '../lib/discovery'
import { faNumerals, useMessages } from '../lib/i18n'
import type { Listen } from '../lib/listening'
import { usePlayer, type QueueItem } from '../lib/player'
import './listening-map.css'

const artistKey = (name: string) => name.split(', ')[0].normalize('NFKC').trim().toLowerCase()

// Keep the most frequently played artist near the middle. Each slot has
// room for one record and a two-line caption, even in a narrow container.
const layouts = [
  [],
  [[0]],
  [[0, 1]],
  [[1, 0, 2]],
  [
    [0, 2],
    [3, 1],
  ],
  [
    [1, 0, 3],
    [4, 2],
  ],
  [
    [2, 0, 4],
    [5, 3, 1],
  ],
  [
    [1, 4],
    [3, 0, 2],
    [5, 6],
  ],
  [
    [3, 1, 5],
    [2, 0, 4],
    [7, 6],
  ],
  [
    [3, 1, 5],
    [2, 0, 4],
    [7, 6, 8],
  ],
]

function buildMap(history: Listen[], queue: QueueItem[]) {
  const profile = taste(history, Date.now()).slice(0, 9)
  const layout = layouts[profile.length]
  const positions: { x: number; y: number }[] = []
  layout.forEach((row, r) =>
    row.forEach((index, c) => {
      const offset = row.length === 1 ? 0 : (c + r) % 2 ? -0.055 : 0.055
      positions[index] = {
        x: ((c + 0.5) * 100) / row.length,
        y: ((r + 0.38 + offset) * 100) / layout.length,
      }
    }),
  )
  const artists = new Map(profile.map(({ artist }, index) => [artistKey(artist), index]))
  const covers = new Map<number, string>()
  const local = new Map<number, string>()
  const links = new Map<string, { from: number; to: number; count: number }>()
  let previous: number | undefined
  for (const item of history) {
    const index = artists.get(artistKey(item.artist))
    if (index !== undefined) {
      if (item.coverUrl && !covers.has(index)) covers.set(index, item.coverUrl)
      if (!item.id.startsWith('stream:') && !local.has(index)) {
        local.set(index, libraryCoverUrl(item.id))
      }
      if (previous !== undefined && previous !== index) {
        const from = Math.min(index, previous)
        const to = Math.max(index, previous)
        const key = from + '-' + to
        const link = links.get(key) ?? { from, to, count: 0 }
        link.count++
        links.set(key, link)
      }
    }
    // An artist outside the top nine breaks the sequence too.
    previous = index
  }
  for (const song of queue) {
    const index = artists.get(artistKey(song.artist))
    if (index !== undefined && song.coverUrl && !covers.has(index)) covers.set(index, song.coverUrl)
  }
  const max = Math.max(...profile.map((x) => x.plays))
  const nodes = profile.map(({ artist, plays }, i) => ({
    ...positions[i],
    artist,
    plays,
    cover: covers.get(i) ?? local.get(i),
    size: 0.58 + 0.42 * Math.sqrt(plays / max),
  }))
  return { nodes, links, rows: layout.length }
}

function RecordLabel({ artist, cover }: { artist: string; cover?: string }) {
  const [broken, setBroken] = useState<string>()
  if (cover && broken !== cover) {
    return <img src={cover} alt="" referrerPolicy="no-referrer" onError={() => setBroken(cover)} />
  }
  const initials = artist
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
  return (
    <span className="record-label" dir="auto">
      {initials}
    </span>
  )
}

export function ListeningMap({
  history,
  onExplore,
}: {
  history: Listen[]
  onExplore: (artist: string) => void
}) {
  const t = useMessages().discovery
  const { queue, current } = usePlayer()
  const { nodes, links, rows } = useMemo(() => buildMap(history, queue), [history, queue])
  if (!rows) return null
  return (
    <div className="listening-map" role="group" aria-label={t.details}>
      <div style={{ height: `calc(${rows} * clamp(148px, 32cqw, 198px))` }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {Array.from(links, ([id, { from, to, count }]) => {
            const a = nodes[from],
              b = nodes[to]
            const dx = b.x - a.x,
              dy = b.y - a.y
            const cx = (a.x + b.x) / 2 - dy * 0.16,
              cy = (a.y + b.y) / 2 + dx * 0.16
            return (
              <path
                key={id}
                d={`M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`}
                vectorEffect="non-scaling-stroke"
                strokeWidth={Math.min(2.5, Math.sqrt(count))}
              />
            )
          })}
        </svg>
        {nodes.map(({ artist, plays, x, y, cover, size }) => (
          <button
            key={artist}
            type="button"
            style={{
              left: x + '%',
              top: y + '%',
              width: `calc(${size} * clamp(68px, 18cqw, 108px))`,
            }}
            title={artist + ' · ' + t.plays(plays)}
            aria-current={
              current && artistKey(current.artist) === artistKey(artist) ? 'true' : undefined
            }
            onClick={() => onExplore(artist)}
          >
            <span className="map-record" aria-hidden="true">
              <RecordLabel artist={artist} cover={cover} />
            </span>
            <span className="map-caption">
              <bdi className={faNumerals(artist)}>{artist}</bdi>
              <small>{t.plays(plays)}</small>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
