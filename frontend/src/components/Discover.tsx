import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  ListPlus,
  ArrowUpRight,
  ArrowRight,
  ChevronDown,
  Orbit,
  Play,
  Search,
  Radio,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react'
import { useCoverColor } from '../lib/coverColor'
import { useLocale } from '../lib/i18n'
import { useListeningHistory } from '../lib/listening'
import { EASE_OUT, SPRING_SNAPPY } from '../lib/motion'
import { useEdition } from '../lib/useEdition'
import { usePlayer } from '../lib/player'
import { recommendationQueueItem, useAddToPlaylist } from '../lib/playlists'
import type { DiscoveryAlbum } from '../lib/api'
import { Artwork } from './Artwork'
import { ListeningMap } from './ListeningMap'
import './discover.css'

const QUICK_ARTISTS = [
  'Radiohead',
  'Frank Ocean',
  'Daft Punk',
  'Billie Eilish',
  'Pink Floyd',
  'Lana Del Rey',
  'Tame Impala',
]

function DailyPickCard({
  album,
  because,
  onOpen,
}: {
  album: DiscoveryAlbum
  because: string
  onOpen: () => void
}) {
  const ambient = useCoverColor(album.cover_url, album.id)
  const meta = [album.genre, album.release_date.slice(0, 4)].filter(Boolean).join(' · ')
  return (
    <button
      className="pick"
      title={because + ' ' + album.seed}
      onClick={onOpen}
      style={
        ambient
          ? ({
              '--pick-tint': ambient.primary,
              '--pick-tint-2': ambient.secondary,
            } as React.CSSProperties)
          : undefined
      }
    >
      <span className="pick-art">
        <span className="vinyl-peek" aria-hidden="true" />
        <Artwork
          className="relative z-10 aspect-square w-full shadow-[0_14px_34px_rgba(0,0,0,0.55)]"
          rounded="rounded-[14px]"
          src={album.cover_url ?? undefined}
        />
      </span>
      <span className="pick-body">
        {meta && (
          <span className="pick-chip">
            <Sparkles size={11} />
            <bdi>{meta}</bdi>
          </span>
        )}
        <strong dir="auto">{album.title}</strong>
        <bdi>{album.artist}</bdi>
        <small className="pick-reason">
          {because} <bdi>{album.seed}</bdi>
        </small>
      </span>
      <span className="pick-arrow" aria-hidden="true">
        <ArrowUpRight size={16} />
      </span>
    </button>
  )
}

function Notes({ albums }: { albums: DiscoveryAlbum[] }) {
  const { locale, m } = useLocale()
  const reduced = useReducedMotion()
  const [open, setOpen] = useState(false)
  const ordered = albums.toSorted((a, b) => a.release_date.localeCompare(b.release_date))
  const first = ordered[0],
    last = ordered.at(-1)!
  const genres = [...new Set(albums.flatMap((a) => (a.genre ? [a.genre] : [])))]
  const years = ordered.map((a) => a.release_date.slice(0, 4)).filter(Boolean)
  const span = Number(years.at(-1)) - Number(years[0])
  const fa = locale === 'fa'
  return (
    <div className="notes">
      <button
        type="button"
        className="notes-trigger"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{m.discovery.read}</span>
        <ChevronDown
          size={16}
          className="transition-transform duration-250"
          style={{ transform: open ? 'rotate(180deg)' : undefined }}
        />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={reduced ? { opacity: 1 } : { height: 'auto', opacity: 1 }}
            exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.28, ease: EASE_OUT }}
            className="overflow-hidden"
          >
            <article>
              <h3>{fa ? 'از کجا شروع کنیم؟' : 'Where to start'}</h3>
              <p>
                {fa ? 'اول به' : 'Start with'} <bdi>{first.title}</bdi> {fa ? 'از' : 'by'}{' '}
                <bdi>{first.artist}</bdi>.
                {first !== last && (
                  <>
                    {' '}
                    {fa ? 'بعد برو سراغ' : 'Then jump to'} <bdi>{last.title}</bdi>{' '}
                    {fa ? 'از' : 'by'} <bdi>{last.artist}</bdi>.{' '}
                    {span > 0 &&
                      (fa
                        ? `بین انتشار این دو آلبوم ${m.app.num(span)} سال فاصله‌ست. `
                        : `The two releases are ${span} years apart. `)}
                    {fa
                      ? 'به شروع هر دو آلبوم گوش بده. کدوم صدا زودتر توجهت رو جلب می‌کنه؟'
                      : 'Compare the opening tracks. Which sound catches your ear first, and what takes its place when the second track starts?'}
                  </>
                )}
              </p>
              {ordered.length > 2 && (
                <p>
                  {fa
                    ? 'بین این دو، به ترتیب سال انتشار برگرد به '
                    : 'Between those two, work forward through '}
                  {ordered.slice(1, -1).map((album, index) => (
                    <span key={album.id}>
                      {index > 0 && (fa ? '، ' : ', ')}
                      <bdi>{album.title}</bdi> {fa ? 'از' : 'by'} <bdi>{album.artist}</bdi>{' '}
                      {album.release_date && <>({m.app.num(album.release_date.slice(0, 4))})</>}
                    </span>
                  ))}
                  .{' '}
                  {fa
                    ? 'دیزر این هنرمندها رو به خاطر ارتباطشون با این اسم‌ها پیشنهاد داده'
                    : 'Deezer connects this selection to'}{' '}
                  <bdi>{[...new Set(ordered.map((a) => a.seed))].join(' / ')}</bdi>.
                </p>
              )}
              {genres.length > 0 && (
                <p>
                  {fa ? 'سبک‌ها در دیزر' : 'Genres on Deezer'} · <bdi>{genres.join(' / ')}</bdi>
                </p>
              )}
            </article>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export default function Discover({
  onOpen,
  onSearch,
}: {
  onOpen: (value: string) => void
  onSearch: () => void
}) {
  const { locale, m } = useLocale()
  const reduced = useReducedMotion()
  const t = m.discovery
  const { history, enabled, setEnabled, clear, storageError } = useListeningHistory()
  const [artist, setArtist] = useState('')
  const [input, setInput] = useState('')
  const [galaxy, setGalaxy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [controls, setControls] = useState(false)
  const {
    profile,
    issue,
    query,
    forget,
    day,
    storageError: editionError,
  } = useEdition(history, artist)
  const { playQueue, current, playing } = usePlayer()
  const client = useQueryClient()
  const save = useAddToPlaylist()
  const empty = !profile.length && !artist
  const queue =
    issue?.mix.map((track) => ({ ...recommendationQueueItem(track), auto: false })) ?? []
  function explore(name: string) {
    setArtist(name.trim())
    setInput('')
    setGalaxy(false)
  }
  const form = (
    <form
      className="artist-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (input.trim()) explore(input)
      }}
    >
      <Search size={18} />
      <input
        aria-label={t.artist}
        placeholder={t.artist}
        maxLength={160}
        value={input}
        onChange={(e) => setInput(e.target.value)}
      />
      <button className="action round" aria-label={t.go} title={t.go} disabled={!input.trim()}>
        <ArrowRight size={16} className="rtl:rotate-180" />
      </button>
    </form>
  )
  return (
    <main className="discovery">
      <div className="spread">
        <header>
          <h1>{m.desktopNav.discover}</h1>
          <div className="header-actions">
            <nav className="segment-nav" aria-label={m.desktopNav.discover}>
              <button type="button" aria-pressed={!galaxy} onClick={() => setGalaxy(false)}>
                {!galaxy && (
                  <motion.span
                    layoutId="discover-tab-pill"
                    className="tab-pill"
                    transition={reduced ? { duration: 0.12 } : SPRING_SNAPPY}
                  />
                )}
                <span>{t.personal}</span>
              </button>
              <button type="button" aria-pressed={galaxy} onClick={() => setGalaxy(true)}>
                {galaxy && (
                  <motion.span
                    layoutId="discover-tab-pill"
                    className="tab-pill"
                    transition={reduced ? { duration: 0.12 } : SPRING_SNAPPY}
                  />
                )}
                <Orbit size={15} />
                <span>{t.galaxy}</span>
              </button>
            </nav>
            <button
              className="quiet"
              aria-expanded={controls}
              aria-label={t.record}
              onClick={() => setControls(!controls)}
            >
              <SlidersHorizontal size={17} />
            </button>
          </div>
        </header>
        {!enabled && <p className="paused-note">{t.paused}</p>}
        {(storageError || editionError) && <p role="alert">{t.storageError}</p>}
        <AnimatePresence initial={false}>
          {controls && (
            <motion.section
              className="privacy overflow-hidden"
              initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
              animate={reduced ? { opacity: 1 } : { height: 'auto', opacity: 1 }}
              exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
              transition={{ duration: 0.24, ease: EASE_OUT }}
            >
              <label>
                <input type="checkbox" checked={enabled} onChange={() => setEnabled(!enabled)} />{' '}
                {t.record}
              </label>
              <p>{t.privacy}</p>
              {!!history.length &&
                (confirm ? (
                  <div>
                    {t.confirm}{' '}
                    <button
                      onClick={() => {
                        clear()
                        forget()
                        explore('')
                        client.removeQueries({ queryKey: ['discovery'] })
                        setConfirm(false)
                      }}
                    >
                      {t.clear}
                    </button>{' '}
                    <button onClick={() => setConfirm(false)}>{t.cancel}</button>
                  </div>
                ) : (
                  <button onClick={() => setConfirm(true)}>{t.clear}</button>
                ))}
            </motion.section>
          )}
        </AnimatePresence>
        {galaxy ? (
          <section>
            {profile.length ? (
              <ListeningMap history={history} onExplore={explore} />
            ) : (
              <div className="map-empty" aria-label={t.details} role="group">
                <span className="map-emblem" aria-hidden="true">
                  <Orbit size={24} />
                </span>
                <p>{t.details}</p>
                <button className="action" onClick={onSearch}>
                  {t.search}
                </button>
              </div>
            )}
            {!!history.length && (
              <>
                <h2 className="mt-8 mb-3">{t.recent}</h2>
                <div className="recent-group">
                  {history.slice(0, 50).map((x, i) => (
                    <button
                      className="listen"
                      key={i}
                      onClick={() => onOpen(x.artist + ' ' + x.title)}
                    >
                      <Artwork className="size-10" src={x.coverUrl} />
                      <span className="listen-meta">
                        <strong dir="auto">{x.title}</strong>
                        <bdi>{x.artist}</bdi>
                      </span>
                      <small>{new Date(x.playedAt).toLocaleDateString(locale)}</small>
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>
        ) : empty ? (
          <section className="welcome">
            <div className="record" aria-hidden="true">
              <Radio size={34} />
            </div>
            <div>
              <h2>{t.start}</h2>
              {enabled && <p>{t.hint}</p>}

              {form}
              <div className="quick-chips" aria-label={t.artist}>
                {QUICK_ARTISTS.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className="quick-chip"
                    onClick={() => explore(name)}
                  >
                    <bdi>{name}</bdi>
                  </button>
                ))}
              </div>
              <button className="link" onClick={onSearch}>
                {t.search}
                <ArrowUpRight size={16} />
              </button>
            </div>
          </section>
        ) : (
          <>
            {artist && (
              <button
                className="seed-back"
                aria-label={t.reset + ' · ' + artist}
                title={t.reset}
                onClick={() => explore('')}
              >
                <ArrowRight size={15} className="ltr:rotate-180" /> <bdi>{artist}</bdi>
              </button>
            )}
            {query.isFetching && (
              <div className="discover-skeleton" role="status" aria-label={t.loading}>
                <div className="daily">
                  <div className="shimmer skel-pick" />
                  <div className="shimmer skel-pick" />
                </div>
                <div className="sleeves mt-8">
                  {Array.from({ length: 5 }, (_, i) => (
                    <div key={i} className="shimmer aspect-square rounded-[16px]" />
                  ))}
                </div>
              </div>
            )}
            {query.isError && (
              <p role="alert">
                {t.error}{' '}
                <button className="link" onClick={() => query.refetch()}>
                  {t.retry}
                </button>
              </p>
            )}
            {issue && issue.day !== day && <p>{t.stale}</p>}
            {issue &&
              (!issue.daily.length || !issue.feature.length || !issue.mix.length) &&
              !query.isFetching &&
              !query.isError && (
                <button className="link" onClick={() => query.refetch()}>
                  {t.retry}
                </button>
              )}
            {issue && issue.daily.length > 0 && (
              <section>
                <h2>{t.daily}</h2>
                <div className="daily">
                  {issue.daily.map((a) => (
                    <DailyPickCard
                      key={a.id}
                      album={a}
                      because={t.because}
                      onOpen={() => onOpen(a.url)}
                    />
                  ))}
                </div>
              </section>
            )}
            {issue && issue.feature.length > 0 && (
              <section>
                <h2>{t.issue}</h2>
                <div className="sleeves">
                  {issue.feature.map((a) => (
                    <button
                      key={a.id}
                      title={t.because + ' ' + a.seed}
                      onClick={() => onOpen(a.url)}
                    >
                      <span className="sleeve-art">
                        <span className="vinyl-peek" aria-hidden="true" />
                        <Artwork
                          className="relative z-10 aspect-square w-full shadow-[0_10px_28px_rgba(0,0,0,0.45)]"
                          rounded="rounded-[14px]"
                          src={a.cover_url ?? undefined}
                        />
                      </span>
                      <strong dir="auto">{a.title}</strong>
                      <bdi>{a.artist}</bdi>
                    </button>
                  ))}
                </div>
                <Notes albums={issue.feature} />
              </section>
            )}
            {!!queue.length && (
              <section>
                <div className="mix-heading">
                  <h2 className="flex-1">{t.mix}</h2>
                  <button
                    className="quiet"
                    aria-label={m.playlists.addAllTo}
                    title={m.playlists.addAllTo}
                    disabled={save.isPending}
                    onClick={() =>
                      save.mutate({
                        target: {
                          create: t.mix + ' · ' + new Date().toLocaleDateString(locale),
                        },
                        songs: queue.flatMap((x) => (x.song ? [x.song] : [])),
                      })
                    }
                  >
                    <ListPlus size={18} />
                  </button>
                  <button
                    className="action round"
                    aria-label={t.play}
                    title={t.play}
                    onClick={() => playQueue(queue, 0)}
                  >
                    <Play size={16} fill="currentColor" />
                  </button>
                </div>
                <div className="mix">
                  {queue.map((x, i) => (
                    <button
                      key={x.id}
                      className="listen"
                      aria-current={playing && current?.id === x.id}
                      onClick={() => playQueue(queue, i)}
                    >
                      <Artwork className="size-11" src={x.coverUrl} />
                      <span className="listen-meta">
                        <strong dir="auto">{x.title}</strong>
                        <bdi>{x.artist}</bdi>
                      </span>
                      <Play size={15} className="listen-end" />
                    </button>
                  ))}
                </div>
              </section>
            )}
            {!query.isFetching &&
              !query.isError &&
              !issue?.daily.length &&
              !issue?.feature.length &&
              !queue.length && <p>{t.empty}</p>}
            {form}
          </>
        )}
      </div>
    </main>
  )
}
