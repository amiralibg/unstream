import { useMemo, useState } from 'react'
import { Disc3, LoaderCircle, MicVocal, Pause, Play } from 'lucide-react'
import clsx from 'clsx'
import type { ResultKind, SearchResult, Source } from '../lib/api'
import { fmtDuration } from '../lib/format'
import {
  faNumerals,
  localizeSubtitle,
  useDirectional,
  useMessages,
  useStartAlign,
} from '../lib/i18n'
import type { Messages } from '../lib/locales/en'
import { useOptionalPlayer } from '../lib/player'
import { resultQueueItem } from '../lib/playlists'
import { Artwork, PlayOverlay } from './Artwork'
import { buttonStyle, EmptyState } from './DesktopPage'
import { QuickDownload } from './QuickDownload'
import { Segmented } from './Segmented'

interface Props {
  query: string
  /** Best first. While `searching`, more may still arrive. */
  results: SearchResult[]
  searching: boolean
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onPick: (result: SearchResult) => void
  /** The person has started using the list, so it must stop rearranging
   *  itself under them as later answers come in. */
  onTouch?: () => void
}

/** Someone's upload rather than a catalog's entry: worth saying, since the
 *  title and the recording are whatever they made of them. */
const UPLOADS: Partial<Record<Source, string>> = { youtube: 'YouTube', soundcloud: 'SoundCloud' }

const KINDS: { kind: ResultKind; preview: number }[] = [
  { kind: 'track', preview: 5 },
  { kind: 'artist', preview: 6 },
  { kind: 'album', preview: 5 },
  { kind: 'playlist', preview: 5 },
]

const kindCopy = (kind: ResultKind, m: Messages) => m.results.kinds[kind]

type Tab = 'all' | ResultKind

function TrackList({ items, onPick }: { items: SearchResult[]; onPick: Props['onPick'] }) {
  const m = useMessages()
  const startAlign = useStartAlign()
  const player = useOptionalPlayer()

  const play = (at: number) => {
    if (!player) return
    const item = resultQueueItem(items[at])
    if (player.current?.id === item.id) player.toggle()
    else player.playQueue(items.map(resultQueueItem), at)
  }

  return (
    <ul className="-mx-2.5">
      {items.map((item, i) => {
        const id = player ? resultQueueItem(item).id : undefined
        const active = player !== null && player.current?.id === id
        const cover = (
          <Artwork
            src={item.cover_url ?? undefined}
            hasCover={Boolean(item.cover_url)}
            flight={id}
            className="size-10"
            iconClassName="size-4"
            overlay={player ? <PlayOverlay active={active} playing={player.playing} /> : undefined}
          />
        )
        return (
          <li
            key={item.dedup_key}
            className={clsx(
              'group flex h-14 items-center gap-3 rounded-btn ps-2.5 pe-1.5',
              active ? 'bg-fg/[0.07]' : 'hover:bg-fg/[0.045]',
            )}
          >
            {player && (
              <button
                type="button"
                onClick={() => play(i)}
                aria-label={m.results.play(item.name)}
                className="rounded-ctl"
              >
                {cover}
              </button>
            )}
            <button
              type="button"
              onClick={() => onPick(item)}
              className="flex h-full min-w-0 flex-1 items-center gap-3 text-start"
            >
              {!player && cover}
              {/* dir on the wrapper, not the lines: the title picks the
                  direction and the subtitle follows it, so a Persian track
                  doesn't sit right-aligned above a left-aligned artist. */}
              <span className={clsx('min-w-0 flex-1', startAlign)} dir="auto">
                <span
                  className={clsx(
                    'block truncate text-mini font-medium text-ink-100',
                    faNumerals(item.name),
                  )}
                >
                  {item.name}
                </span>
                {item.subtitle && (
                  <span className="block truncate text-micro text-ink-400">
                    {localizeSubtitle(item.subtitle, m)}
                  </span>
                )}
              </span>
              {UPLOADS[item.source] && (
                <span className="shrink-0 text-micro text-ink-400">{UPLOADS[item.source]}</span>
              )}
              {Boolean(item.duration_ms) && (
                <span
                  dir="ltr"
                  className="hidden w-10 shrink-0 text-end text-micro tabular-nums text-ink-400 sm:block"
                >
                  {fmtDuration(item.duration_ms!, m)}
                </span>
              )}
            </button>
            {item.kind === 'track' && <QuickDownload result={item} />}
          </li>
        )
      })}
    </ul>
  )
}

function CardGrid({
  items,
  round,
  onPick,
}: {
  items: SearchResult[]
  round?: boolean
  onPick: Props['onPick']
}) {
  const m = useMessages()
  const startAlign = useStartAlign()
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-x-4 gap-y-5">
      {items.map((item) => (
        <li key={item.dedup_key}>
          <button
            type="button"
            onClick={() => onPick(item)}
            className={clsx('group block w-full rounded-btn', startAlign)}
            dir="auto"
          >
            <span
              className={clsx(
                'relative block aspect-square overflow-hidden bg-fg/[0.05] ring-1 ring-fg/[0.08]',
                round ? 'rounded-full' : 'rounded-btn',
              )}
            >
              {item.cover_url ? (
                <img
                  src={item.cover_url}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="size-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
                />
              ) : (
                <span className="grid size-full place-items-center text-ink-500">
                  {round ? <MicVocal className="size-6" /> : <Disc3 className="size-6" />}
                </span>
              )}
            </span>
            <span
              className={clsx(
                'mt-2 block truncate text-mini font-medium text-ink-100',
                round && 'text-center',
                faNumerals(item.name),
              )}
            >
              {item.name}
            </span>
            {item.subtitle && (
              <span
                className={clsx('block truncate text-micro text-ink-400', round && 'text-center')}
              >
                {localizeSubtitle(item.subtitle, m)}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The answer, when there is one: what was asked for, large, with the songs
 *  beside it. Most searches end here. */
function TopResult({ result, onPick }: { result: SearchResult; onPick: Props['onPick'] }) {
  const m = useMessages()
  const player = useOptionalPlayer()
  const item = result.kind === 'track' && player ? resultQueueItem(result) : null
  return (
    <div className="flex items-center gap-4 md:block">
      <button
        type="button"
        onClick={() => onPick(result)}
        className={clsx(
          'group relative block w-24 shrink-0 md:w-full',
          result.kind === 'artist' ? 'rounded-full' : 'rounded-btn',
        )}
        aria-label={result.name}
      >
        <Artwork
          src={result.cover_url ?? undefined}
          hasCover={Boolean(result.cover_url)}
          flight={item?.id}
          rounded={result.kind === 'artist' ? 'rounded-full' : 'rounded-btn'}
          className="aspect-square w-full"
          iconClassName="size-8"
        />
      </button>
      <div className="min-w-0 md:mt-4" dir="auto">
        <p className="text-micro text-ink-400">{kindCopy(result.kind, m).one}</p>
        <button
          type="button"
          onClick={() => onPick(result)}
          className={clsx(
            'line-clamp-2 max-w-full text-start font-display text-lg leading-snug font-bold text-ink-100',
            faNumerals(result.name),
          )}
        >
          {result.name}
        </button>
        <p className="truncate text-mini text-ink-300">{localizeSubtitle(result.subtitle, m)}</p>
        {result.kind === 'track' && (
          <div className="mt-3 flex items-center gap-1">
            {item && player && (
              <button
                type="button"
                onClick={() =>
                  player.current?.id === item.id ? player.toggle() : player.playQueue([item], 0)
                }
                className={buttonStyle.primary}
              >
                {player.current?.id === item.id && player.playing ? (
                  <Pause className="size-3.5 fill-current" />
                ) : (
                  <Play className="size-3.5 translate-x-px fill-current" />
                )}
                {player.current?.id === item.id && player.playing ? m.player.pause : m.player.play}
              </button>
            )}
            <QuickDownload result={result} />
          </div>
        )}
      </div>
    </div>
  )
}

export function SearchResults({
  query,
  results,
  searching,
  hasMore,
  loadingMore,
  onLoadMore,
  onPick,
  onTouch,
}: Props) {
  const [tab, setTab] = useState<Tab>('all')
  const m = useMessages()
  const { ForwardChevron, forwardNudge } = useDirectional()

  const grouped = useMemo(() => {
    const map = new Map<ResultKind, SearchResult[]>()
    for (const r of results) {
      const list = map.get(r.kind) ?? []
      list.push(r)
      map.set(r.kind, list)
    }
    return map
  }, [results])

  if (results.length === 0) {
    return (
      <EmptyState
        title={
          <>
            {m.results.emptyBefore} <span dir="auto">{m.app.quote(query)}</span>{' '}
            {m.results.emptyAfter}
          </>
        }
        hint={m.results.emptyHint}
      />
    )
  }

  const present = KINDS.filter(({ kind }) => grouped.has(kind))
  const top = results[0]
  const tracks = grouped.get('track') ?? []
  // Beside a song that is itself the top result, list the ones after it.
  const beside = tracks.filter((t) => t !== top).slice(0, 5)
  const activeKind = tab === 'all' ? null : tab

  return (
    <section
      aria-label={`${m.results.resultsFor} ${query}`}
      onPointerDownCapture={onTouch}
      onWheelCapture={onTouch}
      onKeyDownCapture={onTouch}
    >
      <div className="flex items-center gap-3 overflow-x-auto pb-5 [scrollbar-width:none]">
        <Segmented
          label={m.results.filter}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all' as Tab, content: m.results.all },
            ...present.map(({ kind }) => ({
              value: kind as Tab,
              content: kindCopy(kind, m).label,
            })),
          ]}
        />
        <p role="status" className="text-micro whitespace-nowrap text-ink-400">
          {searching && (
            <span className="inline-flex animate-breathe items-center gap-1.5">
              {m.results.stillLooking}
            </span>
          )}
        </p>
      </div>

      {tab === 'all' ? (
        <div className="space-y-9">
          <div className="grid gap-x-8 gap-y-6 md:grid-cols-[12rem_minmax(0,1fr)]">
            <TopResult result={top} onPick={onPick} />
            {beside.length > 0 && (
              <div className="min-w-0">
                <TrackList items={beside} onPick={onPick} />
                {tracks.length > beside.length + 1 && (
                  <button
                    type="button"
                    onClick={() => setTab('track')}
                    className="group mt-1 flex h-9 items-center gap-0.5 text-mini font-medium text-ink-300 hover:text-ink-100"
                  >
                    {m.results.showAll(tracks.length)}
                    <ForwardChevron
                      className={clsx('size-3.5 transition-transform duration-200', forwardNudge)}
                    />
                  </button>
                )}
              </div>
            )}
          </div>
          {present
            .filter(({ kind }) => kind !== 'track')
            // Whichever kind answers the query best comes first, and one that
            // only matched by accident waits behind its tab.
            .map((section) => ({ ...section, best: grouped.get(section.kind)?.[0].score ?? 1 }))
            .filter(({ best }) => best >= 0.5)
            .sort((a, b) => b.best - a.best)
            .map(({ kind, preview }) => {
              const items = (grouped.get(kind) ?? []).filter((r) => r !== top)
              if (items.length === 0) return null
              return (
                <div key={kind}>
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-body font-semibold text-ink-100">
                      {kindCopy(kind, m).label}
                    </h2>
                    {items.length > preview && (
                      <button
                        type="button"
                        onClick={() => setTab(kind)}
                        className="flex h-8 items-center text-mini font-medium text-ink-300 hover:text-ink-100"
                      >
                        {m.results.showAll(items.length)}
                      </button>
                    )}
                  </div>
                  <CardGrid
                    items={items.slice(0, preview)}
                    round={kind === 'artist'}
                    onPick={onPick}
                  />
                </div>
              )
            })}
        </div>
      ) : tab === 'track' ? (
        <TrackList items={tracks} onPick={onPick} />
      ) : (
        <CardGrid items={grouped.get(tab) ?? []} round={tab === 'artist'} onPick={onPick} />
      )}

      {/* Paging is manual: one page asks four providers, so it only runs when
          someone wants it, from inside the category they want more of. */}
      {activeKind && (
        <div className="flex items-center justify-center pt-6">
          {loadingMore ? (
            <span className="flex h-9 items-center gap-2 text-mini text-ink-400">
              <LoaderCircle className="size-3.5 animate-spin" />
              {m.results.searchingDeeper}
            </span>
          ) : hasMore ? (
            <button
              type="button"
              onClick={onLoadMore}
              className="h-9 rounded-full bg-fg/[0.06] px-4 text-mini font-medium text-ink-200 transition-colors hover:bg-fg/[0.1] hover:text-ink-100"
            >
              {kindCopy(activeKind, m).more}
            </button>
          ) : (
            <span className="text-mini text-ink-400">
              {kindCopy(activeKind, m).exhausted(grouped.get(activeKind)?.length ?? 0)}
            </span>
          )}
        </div>
      )}
    </section>
  )
}

/** The shape of the results while the first source is still answering. */
export function ResultsSkeleton() {
  return (
    <div aria-hidden className="grid gap-x-8 gap-y-6 md:grid-cols-[12rem_minmax(0,1fr)]">
      <div className="flex items-center gap-4 md:block">
        <div className="shimmer aspect-square w-24 shrink-0 rounded-btn md:w-full" />
        <div className="grow space-y-2 md:mt-4">
          <div className="shimmer h-4 w-2/3 rounded" />
          <div className="shimmer h-3 w-1/2 rounded" />
        </div>
      </div>
      <div>
        {[52, 40, 60, 44, 48].map((width) => (
          <div key={width} className="flex h-14 items-center gap-3">
            <div className="shimmer size-10 rounded-ctl" />
            <div className="flex-1 space-y-2">
              <div className="shimmer h-3 rounded" style={{ width: `${width}%` }} />
              <div className="shimmer h-2.5 rounded" style={{ width: `${width * 0.55}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
