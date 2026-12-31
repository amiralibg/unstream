import {
  Suspense,
  lazy,
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence } from 'motion/react'
import { Download, X } from 'lucide-react'
import clsx from 'clsx'
import signalWaveUrl from './assets/signal.png'
import { BrandEmblem } from './components/BrandEmblem'
import { AcousticBurst, StudioModePill, useSecretCode } from './components/WebEasterEggs'
import { HeroBadge } from './components/HeroBadge'
import { HeroCassette, HeroRecord } from './components/HeroRecord'
import { playStudioChord } from './lib/webSynth'
import {
  checkForAppUpdates,
  installUpdateAndRelaunch,
  isDesktop,
  isLocal,
  notifyDownloadComplete,
  setWindowProgress,
} from './lib/desktop'
import {
  apiError,
  getArtist,
  isCanceled,
  isCatalogUrl,
  mergeResults,
  resolveUrl,
  searchCatalog,
  streamSearch,
  type ArtistDetail,
  type Collection,
  type SearchPage,
  type SearchResult,
} from './lib/api'
import { UrlForm } from './components/UrlForm'
import { DownloadPromo } from './components/DownloadPromo'
import { CollectionView } from './components/CollectionView'
import { CollectionSkeleton } from './components/CollectionSkeleton'
import { ResultsSkeleton, SearchResults } from './components/SearchResults'
import { BackButton, ErrorNote, SharedArrival } from './components/Notices'
import { buttonStyle, DesktopPage, EmptyState } from './components/DesktopPage'
import { ArtistView } from './components/ArtistView'
import { DownloadsDock } from './components/DownloadsDock'
import { LanguagePicker } from './components/LanguagePicker'
import { SettingsSheet } from './components/SettingsSheet'
import { DesktopCommandPalette } from './components/DesktopCommandPalette'
import { DesktopTitleBar } from './components/DesktopTitleBar'
import { PlayerBar } from './components/PlayerBar'
import { DockedQueueRail } from './components/QueuePanel'
import { PlayerProvider } from './lib/player'
import { DESKTOP_TABS, DesktopSidebar, type DesktopTab } from './components/DesktopSidebar'

// The desktop views are the largest components in the
// tree and none of them exists on the web. Splitting them keeps them out of
// the browser bundle entirely, and on the desktop they load from a local
// server the moment a tab is first opened — which is to say, instantly.
const Discover = lazy(() => import('./components/Discover'))
const DesktopLibraryView = lazy(() =>
  import('./components/DesktopLibraryView').then((m) => ({ default: m.DesktopLibraryView })),
)
const DesktopDownloadsView = lazy(() =>
  import('./components/DesktopDownloadsView').then((m) => ({ default: m.DesktopDownloadsView })),
)
const DesktopPlaylistsView = lazy(() =>
  import('./components/DesktopPlaylistsView').then((m) => ({ default: m.DesktopPlaylistsView })),
)
const DesktopSettingsView = lazy(() =>
  import('./components/DesktopSettingsView').then((m) => ({ default: m.DesktopSettingsView })),
)
const KaraokeView = lazy(() =>
  import('./components/KaraokeView').then((m) => ({ default: m.KaraokeView })),
)
import { SettingsIcon } from './components/icons'
import { RecentSearches } from './components/RecentSearches'
import { DownloadsProvider, useDownloads } from './lib/downloads'
import { LocaleProvider, useMessages } from './lib/i18n'
import type { Messages } from './lib/locales/en'
import { clearRecentSearches, recentSearches, rememberSearch } from './lib/recent'
import { ToastProvider, useToast } from './lib/toast'

/** What's on screen. A stack, so "back" walks search → artist → album. */
type View =
  | {
      type: 'search'
      query: string
      results: SearchResult[]
      /** Highest page fetched so far; infinite scroll asks for page + 1. */
      page: number
      hasMore: boolean
    }
  | { type: 'artist'; artist: ArtistDetail }
  | { type: 'collection'; url: string; collection: Collection }

/** What the back button says, named by the view it returns *to*. */
const backLabel = (type: View['type'], m: Messages): string =>
  type === 'search' ? m.nav.backToResults : type === 'artist' ? m.nav.backToArtist : m.nav.back

/** Animates its children to and from zero height. `grid-template-rows`
 *  1fr→0fr is the only way to transition to `height: auto`; the inner div does
 *  the clipping. `visibility` is in the transition list on purpose — it keeps
 *  collapsed copy out of the tab order and away from screen readers, but flips
 *  only at the end of the duration, so the content fades rather than vanishing
 *  the instant the collapse starts. */
function Collapsible({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      className={clsx(
        '-mx-4 grid transition-[grid-template-rows,margin] duration-300 ease-out-expo sm:-mx-8',
        open ? '-my-4 grid-rows-[1fr]' : 'my-0 grid-rows-[0fr]',
      )}
    >
      <div
        className={clsx(
          'min-h-0 overflow-hidden px-4 transition-[opacity,visibility] duration-300 ease-out-expo sm:px-8',
          open ? 'opacity-100' : 'invisible opacity-0',
        )}
      >
        <div className="py-4">{children}</div>
      </div>
    </div>
  )
}

const isTypingTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

/** Toasts when a download job flips to finished, wherever the user is.
 *  On desktop it also drives the native dock/taskbar progress bar — the
 *  web shell's DownloadsDock does the same, but the desktop shell never
 *  mounts it, so this is where the desktop's progress lives. */
function DownloadNotifier() {
  const { entries } = useDownloads()
  const { push } = useToast()
  const m = useMessages()
  const finishedState = useRef<Map<string, boolean>>(new Map())

  useEffect(() => {
    if (!isDesktop()) return
    const active = entries.filter((e) => !(e.expired || (e.job?.finished ?? false)))
    if (active.length === 0) {
      void setWindowProgress(null)
      return
    }
    let settled = 0
    let total = 0
    for (const entry of entries) {
      const job = entry.job
      total += job?.total ?? entry.tracks.length
      if (job) {
        settled += job.done + job.failed
        for (const track of job.tracks) {
          if (track.status === 'downloading' || track.status === 'tagging') {
            settled += track.progress
          }
        }
      }
    }
    void setWindowProgress(total > 0 ? Math.min(1, settled / total) : 0)
  }, [entries])

  useEffect(() => {
    for (const entry of entries) {
      const finished = entry.job?.finished ?? false
      const was = finishedState.current.get(entry.jobId)
      if (finished && was === false) {
        const done = entry.job!.done
        const failed = entry.job!.failed
        if (entry.job!.cancelled > 0) {
          push(m.notify.cancelled(entry.name, done), 'info')
        } else if (done > 0 && failed === 0) {
          push(m.notify.ready(entry.name, done), 'success')
          if (isDesktop()) void notifyDownloadComplete(entry.name, m.notify.ready(entry.name, done))
        } else if (done > 0) {
          push(m.notify.partial(entry.name, done, failed), 'info')
          if (isDesktop())
            void notifyDownloadComplete(entry.name, m.notify.partial(entry.name, done, failed))
        } else {
          push(m.notify.failed(entry.name), 'error')
        }
      }
      finishedState.current.set(entry.jobId, finished)
    }
  }, [entries, push, m])

  return null
}

function DesktopIntegrations({ onUrl }: { onUrl: (url: string) => void }) {
  const onUrlRef = useRef(onUrl)
  onUrlRef.current = onUrl
  const { push } = useToast()
  const m = useMessages()
  const pushRef = useRef(push)
  pushRef.current = push
  const mRef = useRef(m)
  mRef.current = m
  const didCheckForUpdates = useRef(false)

  useEffect(() => {
    if (!isDesktop() || didCheckForUpdates.current) return
    didCheckForUpdates.current = true
    // Defer the update check so it never competes with cold launch or first search.
    const timer = setTimeout(() => {
      void checkForAppUpdates().then((result) => {
        if (!result?.available || !result.version) return
        pushRef.current(mRef.current.settings.updateAvailable(result.version), 'info', {
          label: mRef.current.settings.installUpdate,
          onClick: () => {
            void installUpdateAndRelaunch().catch(() => {
              pushRef.current(mRef.current.settings.updateFailed, 'error')
            })
          },
        })
      })
    }, 4000)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!isDesktop()) return
    let unlistenDeep: (() => void) | undefined
    let unlistenDrop: (() => void) | undefined
    let unlistenBackendErr: (() => void) | undefined

    void import('@tauri-apps/api/event').then(({ listen }) => {
      listen<string>('deep-link', (e) => {
        const url = typeof e.payload === 'string' ? e.payload : ''
        if (url) onUrlRef.current(url)
      }).then((fn) => {
        unlistenDeep = fn
      })
      listen<string>('backend-error', (e) => {
        console.error('[Desktop] backend-error:', e.payload)
        pushRef.current(mRef.current.errors.noAnswer, 'error')
      }).then((fn) => {
        unlistenBackendErr = fn
      })
    })

    void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) => {
      try {
        getCurrentWebview()
          .onDragDropEvent((event) => {
            if (event.payload.type === 'drop') {
              const paths = event.payload.paths
              for (const p of paths) {
                if (isCatalogUrl(p)) {
                  onUrlRef.current(p)
                  break
                }
              }
            }
          })
          .then((fn) => {
            unlistenDrop = fn
          })
      } catch {
        // ignore
      }
    })

    return () => {
      unlistenDeep?.()
      unlistenDrop?.()
      unlistenBackendErr?.()
    }
  }, [])

  return null
}

function OfflineBanner() {
  const m = useMessages()
  const [online, setOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  )
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  if (online) return null
  return (
    <div className="sticky top-0 z-30 flex items-center justify-center gap-2 bg-danger px-4 py-2 text-xs font-medium text-white">
      <span className="size-2 animate-pulse rounded-full bg-white" />
      {m.banner.offline}
    </div>
  )
}

function YouTubeDisabledBanner() {
  const m = useMessages()
  const [closed, setClosed] = useState(false)
  const isYouTubeDisabled =
    typeof window !== 'undefined' &&
    (window as unknown as { __UNSTREAM_CONFIG__?: { youtubeDisabled?: boolean } })
      .__UNSTREAM_CONFIG__?.youtubeDisabled === true
  const desktop = isDesktop()

  if (!isYouTubeDisabled || desktop || isLocal() || closed) return null

  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-panel border border-fg/[0.09] bg-ink-900/95 p-3.5 text-xs text-ink-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] animate-fade-up">
      <div className="flex items-center gap-2.5">
        <span
          className="grid size-5 shrink-0 place-items-center rounded-full text-micro font-bold text-black"
          style={{ background: 'var(--signal, var(--color-lime-flash))' }}
        >
          !
        </span>
        <span className="leading-relaxed text-ink-200">{m.banner.youtubeDisabled}</span>
      </div>
      <div className="flex items-center gap-2 shrink-0 ms-auto">
        <a
          href="/download"
          className="rounded-full bg-lime-flash px-3.5 py-1.5 text-xs font-semibold text-lime-ink transition hover:bg-lime-soft active:scale-95"
        >
          {m.banner.getApp}
        </a>
        <button
          type="button"
          onClick={() => setClosed(true)}
          aria-label={m.settings.close}
          className="grid size-7 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.08] hover:text-ink-100"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  )
}

function Shell() {
  const [stack, setStack] = useState<View[]>([])
  const [initialParams] = useState(() => new URLSearchParams(window.location.search))
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [desktopTab, showDesktopTab] = useState<DesktopTab>(() =>
    ['url', 'artist', 'q'].some((key) => initialParams.has(key)) ? 'search' : 'discover',
  )
  // As a transition, so the tab being left stays up for the moment the next
  // one's file takes, instead of a blank panel standing in for it.
  const setDesktopTab = useCallback(
    (tab: DesktopTab) => startTransition(() => showDesktopTab(tab)),
    [],
  )
  const [openPlaylist, setOpenPlaylist] = useState<string | null>(null)
  // Set when a failure sends the person to Settings: the Connection card
  // scrolls into view and runs its test without being asked.
  const [connectionFocus, setConnectionFocus] = useState(false)
  const openConnectionSettings = () => {
    setConnectionFocus(true)
    setDesktopTab('settings')
  }

  const { push } = useToast()
  const queryClient = useQueryClient()
  const [studioMode, setStudioMode] = useState(false)
  const [burstId, setBurstId] = useState(0)
  // The record is a cassette for the rest of the visit, once asked for.
  const [tape, setTape] = useState(false)

  const pendingRef = useRef<AbortController | null>(null)
  const loadMoreAbortRef = useRef<AbortController | null>(null)
  const nextSignal = () => {
    pendingRef.current?.abort()
    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    pendingRef.current = controller
    return controller.signal
  }
  const cancelPending = useCallback(() => {
    pendingRef.current?.abort()
    pendingRef.current = null
    searchAbortRef.current?.abort()
    searchAbortRef.current = null
    loadMoreAbortRef.current?.abort()
    loadMoreAbortRef.current = null
  }, [])

  const resolve = useMutation({
    mutationFn: (url: string) => {
      const signal = nextSignal()
      return queryClient.fetchQuery({
        queryKey: ['resolve', url.trim()],
        queryFn: () => resolveUrl(url, signal),
        staleTime: 3 * 60_000,
      })
    },
  })
  // Sources answer one by one, and each answer replaces the list on screen —
  // until the person starts using it. From then on new results only join the
  // end: a row must not move out from under a pointer.
  const touchedRef = useRef(false)
  const showResults = useCallback((query: string, page: SearchPage) => {
    setStack((s) => {
      const fresh: View = {
        type: 'search',
        query,
        results: page.results,
        page: page.page,
        hasMore: page.has_more,
      }
      const at = s.findIndex((v) => v.type === 'search' && v.query === query)
      if (at === -1) return [fresh]
      const current = s[at]
      if (current.type !== 'search') return s
      const merged = touchedRef.current ? mergeResults(current.results, page.results) : page.results
      return s.with(at, { ...fresh, results: merged })
    })
  }, [])
  const searchAbortRef = useRef<AbortController | null>(null)
  const search = useMutation({
    mutationFn: ({ query }: { query: string }) => {
      nextSignal() // whatever was opening is no longer wanted
      searchAbortRef.current?.abort()
      const controller = new AbortController()
      searchAbortRef.current = controller
      touchedRef.current = false
      return streamSearch(query, (page) => showResults(query, page), controller.signal)
    },
  })
  const artist = useMutation({
    mutationFn: (id: string) => {
      const signal = nextSignal()
      return queryClient.fetchQuery({
        queryKey: ['artist', id],
        queryFn: () => getArtist(id, signal),
        staleTime: 5 * 60_000,
      })
    },
  })

  const [loadingMore, setLoadingMore] = useState(false)
  const loadingMoreRef = useRef(false)

  const [focusPulse, setFocusPulse] = useState(0)
  const [recent, setRecent] = useState(recentSearches)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [karaokeOpen, setKaraokeOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)

  const m = useMessages()
  const desktopMode = isDesktop()

  const [sharedArrival, setSharedArrival] = useState<
    null | { kind: 'url' | 'artist' } | { kind: 'q'; query: string }
  >(null)

  const leaveSharedArrival = () => {
    setSharedArrival(null)
    setStack([])
    resetErrors()
  }

  const wantsFocusRef = useRef(false)
  useEffect(() => {
    if (sharedArrival || !wantsFocusRef.current) return
    wantsFocusRef.current = false
    inputRef.current?.focus()
  }, [sharedArrival])

  const resetErrors = () => {
    resolve.reset()
    search.reset()
    artist.reset()
  }

  const openCollection = (url: string, pushView: boolean) => {
    resolve.mutate(url, {
      onSuccess: (collection) => {
        const view: View = { type: 'collection', url, collection }
        setStack((s) => (pushView ? [...s, view] : [view]))
      },
    })
  }

  const handleSubmit = (input: string) => {
    resetErrors()
    setSharedArrival(null)
    setRecent(rememberSearch(input))
    if (desktopMode) setDesktopTab('search')
    if (!desktopMode && /^(cassette|mixtape|کاست|نوار کاست)$/i.test(input.trim())) {
      setTape(true)
    } else if (!desktopMode && /^(unstream|gole yakh|گل یخ|vinyl|گرامافون)$/i.test(input.trim())) {
      playStudioChord()
      setBurstId((n) => n + 1)
    }

    if (isCatalogUrl(input)) {
      openCollection(input, false)
    } else {
      search.mutate({ query: input })
    }
  }

  const handlePick = (result: SearchResult) => {
    resetErrors()
    if (result.kind === 'artist' && result.source === 'deezer') {
      artist.mutate(result.id, {
        onSuccess: (data) => setStack((s) => [...s, { type: 'artist', artist: data }]),
      })
    } else {
      openCollection(result.url, true)
    }
  }

  const goBack = useCallback(() => setStack((s) => s.slice(0, -1)), [])

  const openCollectionRef = useRef(openCollection)
  openCollectionRef.current = openCollection
  const stackRef = useRef(stack)
  stackRef.current = stack
  const goBackRef = useRef(goBack)
  goBackRef.current = goBack
  const pushRef = useRef(push)
  pushRef.current = push
  const busyRef = useRef(false)
  const mRef = useRef(m)
  mRef.current = m

  const loadMore = useCallback(async () => {
    const top = stackRef.current.at(-1)
    if (top?.type !== 'search' || !top.hasMore || loadingMoreRef.current) return

    loadingMoreRef.current = true
    setLoadingMore(true)
    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    loadMoreAbortRef.current = controller
    try {
      const next = await searchCatalog(top.query, top.page + 1, controller.signal)
      setStack((s) => {
        const current = s.at(-1)
        if (current?.type !== 'search' || current.query !== top.query) return s
        return [
          ...s.slice(0, -1),
          {
            ...current,
            results: mergeResults(current.results, next.results),
            page: next.page,
            hasMore: next.has_more,
          },
        ]
      })
    } catch (err) {
      if (!isCanceled(err)) pushRef.current(apiError(err, mRef.current), 'error')
    } finally {
      loadingMoreRef.current = false
      setLoadingMore(false)
    }
  }, [])

  const bootstrapped = useRef(false)
  useEffect(() => {
    if (bootstrapped.current) return
    bootstrapped.current = true
    const url = initialParams.get('url')
    const artistId = initialParams.get('artist')
    const q = initialParams.get('q')
    if (url && isCatalogUrl(url)) {
      setSharedArrival({ kind: 'url' })
      openCollection(url, false)
    } else if (artistId) {
      setSharedArrival({ kind: 'artist' })
      artist.mutate(artistId, {
        onSuccess: (data) => setStack([{ type: 'artist', artist: data }]),
      })
    } else if (q) {
      setSharedArrival({ kind: 'q', query: q })
      search.mutate({ query: q })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const focusSearch = (select = false) => {
      if (desktopMode) {
        setPaletteOpen(true)
        return
      }
      setFocusPulse((p) => p + 1)
      if (!inputRef.current) {
        wantsFocusRef.current = true
        setSharedArrival(null)
        return
      }
      inputRef.current.focus()
      if (select) inputRef.current.select()
    }

    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target)) return
      const text = e.clipboardData?.getData('text')?.trim()
      if (text && isCatalogUrl(text)) {
        e.preventDefault()
        setSharedArrival(null)
        setRecent(rememberSearch(text))
        if (desktopMode) setDesktopTab('search')
        pushRef.current(mRef.current.notify.linkDetected, 'info')
        openCollectionRef.current(text, false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (desktopMode && (e.metaKey || e.altKey) && !e.shiftKey && !e.ctrlKey) {
        const tab = DESKTOP_TABS[Number(e.key) - 1]
        if (tab) {
          e.preventDefault()
          setDesktopTab(tab)
          return
        }
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        focusSearch(true)
        return
      }
      if (e.key === 'Escape') {
        if (busyRef.current) {
          cancelPending()
          return
        }
        if (isTypingTarget(e.target)) {
          ;(e.target as HTMLElement).blur()
          return
        }
        goBackRef.current()
        return
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault()
        focusSearch(false)
      }
    }
    document.addEventListener('paste', onPaste)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('paste', onPaste)
      window.removeEventListener('keydown', onKey)
    }
  }, [cancelPending, desktopMode, setDesktopTab])

  // Once the first source has answered there is something to read, and the
  // page stops being busy; `search.isPending` stays true until the last one.
  const searchedFor = search.isPending ? search.variables.query : null
  const awaitingResults =
    searchedFor !== null && !stack.some((v) => v.type === 'search' && v.query === searchedFor)
  const busy = resolve.isPending || artist.isPending || awaitingResults
  busyRef.current = busy || search.isPending
  const error = [resolve.error, search.error, artist.error].find((e) => e && !isCanceled(e)) ?? null
  const view = stack.at(-1)
  const previous = stack.at(-2)
  const landing = stack.length === 0 && !busy && !error
  const searchOnScreen = stack.findLast((v) => v.type === 'search')?.query

  // The hero stays through a first search, so its record can be seen working,
  // and gives way when there is something to read.
  const heroOpen = stack.length === 0 && !error

  const goHome = () => {
    setStack([])
    setSharedArrival(null)
    resetErrors()
    if (desktopMode) setDesktopTab('search')
  }

  const viewKey = !view
    ? 'home'
    : view.type === 'collection'
      ? `collection:${view.url}`
      : view.type === 'artist'
        ? `artist:${view.artist.id}`
        : `search:${view.query}`

  // Split so the website never downloads them, then fetched here as soon as
  // the app is idle: a tab must not wait for a file.
  useEffect(() => {
    if (!desktopMode) return
    const timer = setTimeout(() => {
      void import('./components/DesktopLibraryView')
      void import('./components/DesktopDownloadsView')
      void import('./components/DesktopPlaylistsView')
      void import('./components/DesktopSettingsView')
      void import('./components/KaraokeView')
    }, 200)
    return () => clearTimeout(timer)
  }, [desktopMode])

  const handleDesktopUrl = useCallback(
    (url: string) => {
      if (!isCatalogUrl(url)) return
      setSharedArrival(null)
      setRecent(rememberSearch(url))
      if (desktopMode) setDesktopTab('search')
      push(m.notify.linkDetected, 'info')
      openCollection(url, false)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [push, m, desktopMode],
  )

  const toggleStudio = useCallback(() => {
    const next = !studioMode
    setStudioMode(next)
    if (next) {
      setBurstId((n) => n + 1)
      push(m.easter.studioUnlocked, 'success')
    } else {
      push(m.easter.studioOff, 'info')
    }
  }, [studioMode, m.easter.studioOff, m.easter.studioUnlocked, push])

  const handleSecretTrigger = useCallback(
    (source: 'konami' | 'word' | 'tape') => {
      if (desktopMode) return
      if (source === 'tape') {
        setTape(true)
        push(m.easter.cassetteOn, 'success')
        return
      }
      setStudioMode(true)
      setBurstId((n) => n + 1)
      push(source === 'konami' ? m.easter.konamiUnlocked : m.easter.studioUnlocked, 'success')
    },
    [desktopMode, m.easter, push],
  )

  useSecretCode(handleSecretTrigger)

  const viewBody = busy ? (
    awaitingResults ? (
      <ResultsSkeleton />
    ) : (
      <CollectionSkeleton />
    )
  ) : view ? (
    <div key={viewKey} className="animate-fade-up">
      {view.type === 'search' && (
        <SearchResults
          query={view.query}
          results={view.results}
          searching={searchedFor === view.query}
          hasMore={view.hasMore}
          loadingMore={loadingMore}
          onLoadMore={loadMore}
          onPick={handlePick}
          onTouch={() => (touchedRef.current = true)}
        />
      )}
      {view.type === 'artist' && <ArtistView artist={view.artist} onPick={handlePick} />}
      {view.type === 'collection' && (
        <CollectionView key={view.url} url={view.url} collection={view.collection} />
      )}
    </div>
  ) : null

  const arrival = sharedArrival && (
    <SharedArrival
      arrival={sharedArrival}
      failed={error !== null}
      busy={busy}
      onLeave={leaveSharedArrival}
    />
  )

  // ==========================================
  // DESKTOP APP SHELL (Sidebar + Views)
  // ==========================================
  if (desktopMode) {
    return (
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-shell text-ink-100 select-none">
        <DesktopIntegrations onUrl={handleDesktopUrl} />
        <DesktopTitleBar
          onOpenPalette={() => setPaletteOpen(true)}
          query={desktopTab === 'search' ? (searchedFor ?? searchOnScreen) : undefined}
          busy={busy || search.isPending}
          onCancel={cancelPending}
        />
        <OfflineBanner />

        <PlayerProvider>
          <div className="flex flex-1 min-h-0 overflow-hidden max-sm:contents">
            {/* Native Desktop Sidebar */}
            <DesktopSidebar
              activeTab={desktopTab}
              onSelectTab={(tab) => {
                setConnectionFocus(false)
                setDesktopTab(tab)
                // Nothing found yet: the tab is a place to start typing.
                if (tab === 'search' && landing) setPaletteOpen(true)
              }}
              onFixConnection={openConnectionSettings}
              activePlaylist={openPlaylist}
              onOpenPlaylist={(id) => {
                setOpenPlaylist(id)
                setDesktopTab('playlists')
              }}
              recent={recent}
              onPickRecent={handleSubmit}
            />

            <div className="desktop-content flex-1 min-h-0 min-w-0 overflow-hidden bg-panel sm:me-2 sm:mb-2 sm:rounded-panel">
              <Suspense fallback={<div className="h-full bg-panel" />}>
                {desktopTab === 'discover' ? (
                  <Discover onOpen={handleSubmit} onSearch={() => setDesktopTab('search')} />
                ) : desktopTab === 'downloads' ? (
                  <DesktopDownloadsView
                    onGoToSearch={() => setDesktopTab('search')}
                    onOpenSettings={openConnectionSettings}
                  />
                ) : desktopTab === 'library' ? (
                  <DesktopLibraryView />
                ) : desktopTab === 'playlists' ? (
                  <DesktopPlaylistsView selectedId={openPlaylist} onSelect={setOpenPlaylist} />
                ) : desktopTab === 'settings' ? (
                  <DesktopSettingsView focusConnection={connectionFocus} />
                ) : (
                  <DesktopPage
                    title={
                      previous ? (
                        <BackButton label={backLabel(previous.type, m)} onClick={goBack} />
                      ) : (
                        m.desktopNav.search
                      )
                    }
                  >
                    {arrival}
                    {error && <ErrorNote error={error} onFix={openConnectionSettings} />}
                    {landing ? (
                      <EmptyState
                        title={m.desktopNav.searchLanding}
                        hint={
                          <>
                            {m.desktopNav.searchLandingHint}
                            <span className="mt-1 block text-ink-300" dir="ltr">
                              Spotify, Apple Music, Deezer, YouTube, SoundCloud
                            </span>
                          </>
                        }
                      >
                        <RecentSearches
                          items={recent}
                          onPick={handleSubmit}
                          onClear={() => setRecent(clearRecentSearches())}
                        />
                      </EmptyState>
                    ) : (
                      viewBody
                    )}
                  </DesktopPage>
                )}
              </Suspense>
            </div>

            <AnimatePresence initial={false}>
              {queueOpen && <DockedQueueRail onClose={() => setQueueOpen(false)} />}
            </AnimatePresence>
          </div>

          {paletteOpen && (
            <DesktopCommandPalette
              onClose={() => setPaletteOpen(false)}
              onSelectTab={(tab) => setDesktopTab(tab)}
              onSubmit={(input) => handleSubmit(input)}
              recent={recent}
              initial={desktopTab === 'search' ? searchOnScreen : ''}
            />
          )}
          <PlayerBar
            onExpand={() => setKaraokeOpen(true)}
            queueOpen={queueOpen}
            onQueueChange={setQueueOpen}
          />
          <AnimatePresence>
            {karaokeOpen && (
              <Suspense fallback={null}>
                <KaraokeView onClose={() => setKaraokeOpen(false)} />
              </Suspense>
            )}
          </AnimatePresence>
          <DownloadNotifier />
        </PlayerProvider>
      </div>
    )
  }

  // ==========================================
  // WEB SITE / BROWSER SHELL (Desktop-matched)
  // ==========================================
  return (
    <div className="safe-x relative flex h-screen flex-col overflow-hidden bg-ink-950 text-ink-100">
      <OfflineBanner />

      <div className="relative flex-1 min-h-0 overflow-y-auto flex flex-col justify-between">
        {/* Subtle architectural dithered acoustic wave matching Desktop Discover */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[380px] overflow-hidden"
        >
          {studioMode && (
            <div
              className="absolute -top-36 left-1/2 h-[340px] w-[min(86vw,48rem)] -translate-x-1/2 rounded-full blur-3xl transition-opacity duration-700"
              style={{
                background:
                  'radial-gradient(ellipse at top, color-mix(in srgb, var(--signal, var(--color-lime-flash)) 10%, transparent), transparent 68%)',
              }}
            />
          )}
          <div
            className="absolute top-14 left-1/2 h-[210px] w-[min(94vw,52rem)] -translate-x-1/2 transition-opacity duration-700"
            style={{
              opacity: !heroOpen ? 0 : studioMode ? 0.24 : 0.1,
              background: studioMode ? 'var(--signal, var(--color-lime-flash))' : 'var(--color-fg)',
              WebkitMaskImage: `url(${signalWaveUrl})`,
              maskImage: `url(${signalWaveUrl})`,
              WebkitMaskRepeat: 'no-repeat',
              maskRepeat: 'no-repeat',
              WebkitMaskPosition: 'center',
              maskPosition: 'center',
              WebkitMaskSize: 'contain',
              maskSize: 'contain',
            }}
          />
        </div>

        <div className="relative z-10">
          {/* Floating Matte Pill Navbar */}
          <header className="mx-auto w-full max-w-4xl select-none px-4 pt-[calc(0.75rem+var(--safe-top))] sm:px-7">
            <div className="flex items-center gap-2 py-1.5">
              <div className="flex items-center gap-2.5">
                <BrandEmblem
                  studioMode={studioMode}
                  onToggleStudio={toggleStudio}
                  className="cursor-pointer hover:scale-105 active:scale-95"
                />
                <button
                  type="button"
                  onClick={goHome}
                  disabled={landing}
                  aria-label={m.app.home}
                  className="rounded-ctl pe-1 font-display text-body font-semibold text-ink-100 transition hover:text-ink-200 disabled:cursor-default"
                >
                  {m.app.name}
                </button>
              </div>

              <div className="ms-auto flex items-center gap-1">
                <LanguagePicker compact />
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  aria-label={m.settings.open}
                  title={m.settings.label}
                  aria-haspopup="dialog"
                  className={clsx(buttonStyle.icon, 'tap-target')}
                >
                  <SettingsIcon className="size-4.5" />
                </button>
                {!isLocal() && (
                  <a href="/download" className={clsx(buttonStyle.primary, 'ms-1')}>
                    <Download className="size-3.5" strokeWidth={2.25} />
                    <span className="max-sm:sr-only">{m.download.eyebrow}</span>
                  </a>
                )}
              </div>
            </div>
          </header>

          {settingsOpen && <SettingsSheet onClose={() => setSettingsOpen(false)} />}

          <main className="mx-auto w-full max-w-4xl flex-1 px-5 pb-24 sm:px-8">
            {arrival ?? (
              <section
                className={clsx(
                  'transition-[padding] duration-300 ease-out-expo',
                  heroOpen ? 'pt-8 pb-6 sm:pt-14 sm:pb-8' : 'pt-4 pb-6',
                )}
              >
                <YouTubeDisabledBanner />
                <Collapsible open={heroOpen}>
                  <div className="flex items-center justify-between gap-8">
                    <div className="min-w-0 flex-1">
                      <HeroBadge />
                      <h1 className="mt-3 animate-fade-up font-display text-[clamp(2.35rem,6.4vw,3.75rem)] leading-[1.12] font-bold tracking-tight text-balance text-ink-100 [animation-delay:60ms] rtl:leading-[1.35] rtl:tracking-normal">
                        {m.hero.titleLine1}
                        <br />
                        <span className="text-ink-400">{m.hero.titleLine2}</span>
                      </h1>
                      <p className="mt-5 max-w-md animate-fade-up text-body leading-relaxed text-pretty text-ink-300 [animation-delay:110ms]">
                        {m.hero.blurb}
                      </p>
                    </div>
                    <div className="hidden shrink-0 animate-fade-up md:block [animation-delay:150ms]">
                      {tape ? (
                        <HeroCassette busy={busy} onPick={handleSubmit} />
                      ) : (
                        <HeroRecord busy={busy} onPick={handleSubmit} />
                      )}
                    </div>
                  </div>
                </Collapsible>

                <UrlForm
                  className={clsx(
                    'animate-fade-up transition-[margin] duration-300 ease-out-expo [animation-delay:180ms]',
                    heroOpen && 'mt-8',
                  )}
                  loading={busy}
                  onSubmit={handleSubmit}
                  onCancel={cancelPending}
                  inputRef={inputRef}
                  focusPulse={focusPulse}
                />

                <Collapsible open={landing}>
                  <p className="hidden pt-2 text-mini text-ink-400 pointer-fine:block">
                    {m.hero.shortcutBefore}{' '}
                    <kbd className="rounded-ctl bg-fg/[0.07] px-1.5 py-0.5 font-sans text-micro text-ink-200">
                      /
                    </kbd>{' '}
                    {m.hero.shortcutAfter}
                  </p>
                  <RecentSearches
                    items={recent}
                    onPick={handleSubmit}
                    onClear={() => setRecent(clearRecentSearches())}
                  />
                </Collapsible>
              </section>
            )}
            {error && <ErrorNote error={error} />}

            {landing && !isLocal() && <DownloadPromo />}

            {previous && !busy && (
              <div className="mb-4">
                <BackButton label={backLabel(previous.type, m)} onClick={goBack} />
              </div>
            )}
            {!(heroOpen && busy) && viewBody}
          </main>

          <footer className="mx-auto w-full max-w-4xl shrink-0 px-5 py-6 sm:px-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                dir="ltr"
                className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-xs text-ink-400"
              >
                <span>Built by</span>
                <a
                  href="https://x.com/_amiralibgi"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.03] px-2.5 py-1 font-medium text-ink-200 transition hover:border-fg/[0.18] hover:bg-fg/[0.08] hover:text-ink-100"
                >
                  <img
                    src="/amirali.jpg"
                    alt=""
                    loading="lazy"
                    className="size-4 rounded-full object-cover"
                  />
                  amiralibgi
                </a>
                <span>&amp;</span>
                <a
                  href="https://x.com/yazdanctx"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.03] px-2.5 py-1 font-medium text-ink-200 transition hover:border-fg/[0.18] hover:bg-fg/[0.08] hover:text-ink-100"
                >
                  <img
                    src="/yazdan.jpg"
                    alt=""
                    loading="lazy"
                    className="size-4 rounded-full object-cover"
                  />
                  yazdanctx
                </a>
                <span aria-hidden="true" className="text-ink-600">
                  ·
                </span>
                <a
                  href="https://github.com/amiralibg/unstream/graphs/contributors"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-ink-300 transition hover:text-ink-100"
                >
                  Contributors
                </a>
              </div>
            </div>
          </footer>
        </div>
      </div>

      <AcousticBurst burstId={burstId} />
      <StudioModePill active={studioMode} onClose={() => setStudioMode(false)} />
      <DownloadNotifier />
      <DownloadsDock />
    </div>
  )
}

export default function App() {
  return (
    <LocaleProvider>
      <ToastProvider>
        <DownloadsProvider>
          <Shell />
        </DownloadsProvider>
      </ToastProvider>
    </LocaleProvider>
  )
}
