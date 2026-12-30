import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  Check,
  ChevronDown,
  Copy,
  Disc3,
  Download,
  ExternalLink,
  FolderDown,
  FolderOpen,
  HardDrive,
  ListMusic,
  Mic2,
  Music,
  Orbit,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Zap,
} from 'lucide-react'
import clsx from 'clsx'
import signalWaveUrl from '../assets/signal.png'
import { LocaleProvider, useDirectional, useMessages } from '../lib/i18n'
import { EASE_OUT, SPRING_SNAPPY } from '../lib/motion'
import { isLocal } from '../lib/desktop'
import { RELEASES_URL, detectArm, detectOS, filesFor, useRelease, type OS } from '../lib/release'
import { ToastProvider, useToast } from '../lib/toast'
import { playNote, playVinylTick } from '../lib/webSynth'
import { AppleIcon, LinuxIcon, WindowsIcon } from './icons'
import { BrandEmblem } from './BrandEmblem'
import { LanguagePicker } from './LanguagePicker'
import { PalettePicker } from './PalettePicker'
import { ThemePicker } from './ThemePicker'
import {
  AcousticBurst,
  BpmTapper,
  StudioModePill,
  TiltSpotlightCard,
  useSecretCode,
} from './WebEasterEggs'

const MAC_QUARANTINE_CMD = 'sudo xattr -cr /Applications/Unstream.app'
const MAC_RESIGN_CMD = 'sudo codesign --force --deep --sign - /Applications/Unstream.app'
const LINUX_APPIMAGE_CMD = 'chmod +x Unstream_*.AppImage && ./Unstream_*.AppImage'
const LINUX_DEB_CMD = 'sudo apt install ./Unstream_*.deb'

const SURFACE_CARD =
  'border border-fg/[0.085] bg-ink-900/95 shadow-[0_10px_30px_color-mix(in_oklab,var(--color-shade)_22%,transparent),inset_0_1px_0_rgba(255,255,255,0.05)]'

function CopyButton({
  text,
  label,
  copiedLabel,
}: {
  text: string
  label: string
  copiedLabel: string
}) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true)
            playNote(5, 0.028)
            window.setTimeout(() => setCopied(false), 1600)
          })
          .catch(() => {})
      }}
      aria-label={label}
      className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.1] bg-fg/[0.05] px-3 py-1 text-micro font-medium text-ink-200 transition hover:border-fg/[0.2] hover:bg-fg/[0.1] hover:text-ink-100 active:scale-95"
    >
      {copied ? (
        <>
          <Check
            className="size-3 animate-pop"
            style={{ color: 'var(--signal, var(--color-lime-flash))' }}
          />
          <span style={{ color: 'var(--signal, var(--color-lime-flash))' }}>{copiedLabel}</span>
        </>
      ) : (
        <>
          <Copy className="size-3 text-ink-400" />
          <span>{label}</span>
        </>
      )}
    </button>
  )
}

const OS_ICONS = { mac: AppleIcon, windows: WindowsIcon, linux: LinuxIcon } as const

function CommandBlock({ command, caption }: { command: string; caption: string }) {
  const t = useMessages().download
  return (
    <div className="overflow-hidden rounded-[18px] border border-fg/[0.09] bg-ink-950/75 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
      <div className="flex items-center justify-between gap-3 border-b border-fg/[0.07] px-4 py-2">
        <span className="text-micro text-ink-400">{caption}</span>
        <CopyButton text={command} label={t.copy} copiedLabel={t.copied} />
      </div>
      <div dir="ltr" className="overflow-x-auto p-4 font-mono text-mini text-ink-100">
        <span
          className="me-2 font-bold select-none"
          style={{ color: 'var(--signal, var(--color-lime-flash))' }}
        >
          $
        </span>
        <code className="select-all">{command}</code>
      </div>
    </div>
  )
}

function GuideStep({ n, children }: { n: number; children: ReactNode }) {
  const m = useMessages()
  return (
    <li className="flex gap-3.5">
      <span className="grid size-6 shrink-0 place-items-center rounded-full border border-fg/[0.12] bg-fg/[0.06] text-micro font-bold text-ink-100 tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
        {m.app.num(n)}
      </span>
      <div className="min-w-0 flex-1 space-y-3 pt-0.5 text-mini leading-relaxed text-ink-300">
        {children}
      </div>
    </li>
  )
}

function FirstLaunchGuide({ initialOs }: { initialOs: OS }) {
  const t = useMessages().download
  const reduced = useReducedMotion()
  const pillId = useId()
  const [os, setOs] = useState<OS>(initialOs)
  const tabs: { id: OS; label: string }[] = [
    { id: 'mac', label: t.mac },
    { id: 'windows', label: t.windows },
    { id: 'linux', label: t.linux },
  ]

  return (
    <section aria-labelledby="first-launch" className="mt-16 sm:mt-20">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-xl">
          <h2 id="first-launch" className="font-display text-2xl font-bold text-ink-100">
            {t.guideTitle}
          </h2>
          <p className="mt-2 text-mini leading-relaxed text-ink-300 text-pretty">
            {t.guideSubtitle}
          </p>
        </div>
        <div
          role="radiogroup"
          aria-label={t.guideTabs}
          className="flex items-center gap-0.5 rounded-full border border-fg/[0.09] bg-fg/[0.04] p-1"
        >
          {tabs.map((tab) => {
            const Icon = OS_ICONS[tab.id]
            const active = os === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setOs(tab.id)}
                className={clsx(
                  'relative flex h-8 items-center gap-1.5 rounded-full px-3.5 text-micro font-semibold transition-colors duration-150',
                  active ? 'text-ink-100' : 'text-ink-400 hover:text-ink-100',
                )}
              >
                {active && (
                  <motion.span
                    layoutId={pillId}
                    transition={reduced ? { duration: 0.01 } : SPRING_SNAPPY}
                    className="absolute inset-0 rounded-full bg-fg/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                  />
                )}
                <Icon className="relative z-10 size-3.5" />
                <span className="relative z-10">{tab.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className={clsx('mt-6 overflow-hidden rounded-[24px] p-5 sm:p-6', SURFACE_CARD)}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.ol
            key={os}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{ duration: 0.2, ease: EASE_OUT }}
            className="space-y-6"
          >
            {os === 'mac' && (
              <>
                <GuideStep n={1}>
                  <p>{t.macStepInstall}</p>
                  <CommandBlock command={MAC_QUARANTINE_CMD} caption="Terminal" />
                </GuideStep>
                <GuideStep n={2}>
                  <p>{t.macStepResign}</p>
                  <CommandBlock command={MAC_RESIGN_CMD} caption={t.resignCaption} />
                </GuideStep>
                <GuideStep n={3}>
                  <p>{t.macStepOpen}</p>
                </GuideStep>
              </>
            )}
            {os === 'windows' && (
              <>
                <GuideStep n={1}>
                  <p>{t.winStepInstall}</p>
                </GuideStep>
                <GuideStep n={2}>
                  <p>{t.winStepSmartScreen}</p>
                </GuideStep>
              </>
            )}
            {os === 'linux' && (
              <>
                <GuideStep n={1}>
                  <p>{t.linuxStepAppImage}</p>
                  <CommandBlock command={LINUX_APPIMAGE_CMD} caption="Terminal" />
                </GuideStep>
                <GuideStep n={2}>
                  <p>{t.linuxStepDeb}</p>
                  <CommandBlock command={LINUX_DEB_CMD} caption="Terminal" />
                </GuideStep>
              </>
            )}
          </motion.ol>
        </AnimatePresence>
      </div>
    </section>
  )
}

function Troubleshooting() {
  const t = useMessages().download
  const reduced = useReducedMotion()
  const [openIndex, setOpenIndex] = useState<number | null>(0)

  return (
    <section aria-labelledby="troubleshooting" className="mt-16 sm:mt-20">
      <h2 id="troubleshooting" className="font-display text-2xl font-bold text-ink-100">
        {t.faqTitle}
      </h2>
      <p className="mt-2 text-mini text-ink-300">{t.faqSubtitle}</p>
      <div
        className={clsx(
          'mt-6 divide-y divide-fg/[0.07] overflow-hidden rounded-[24px]',
          SURFACE_CARD,
        )}
      >
        {t.faq.map((item, idx) => {
          const isOpen = openIndex === idx
          return (
            <div key={item.q}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpenIndex(isOpen ? null : idx)}
                className="flex w-full items-center justify-between gap-4 px-5 py-4 text-start text-body font-semibold text-ink-100 transition-colors hover:bg-fg/[0.04]"
              >
                <span className="text-pretty">{item.q}</span>
                <ChevronDown
                  className={clsx(
                    'size-4 shrink-0 text-ink-400 transition-transform duration-200',
                    isOpen && 'rotate-180 text-ink-100',
                  )}
                />
              </button>
              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div
                    initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    animate={reduced ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    transition={{ duration: 0.22, ease: EASE_OUT }}
                    className="overflow-hidden"
                  >
                    <p className="px-5 pb-5 text-mini leading-relaxed text-ink-300 text-pretty">
                      {item.a}
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )
        })}
      </div>
    </section>
  )
}

type ShowcaseView = 'discover' | 'lyrics' | 'galaxy'

const LYRIC_LINES = [
  'غم میونِ دو تا چشمونِ قشنگت لونه کرده…',
  'دلم از دستِ زمونه، دیگه دلگیر و بی‌قراره…',
  'شبِ تاریک و سیاه، پر از ابرهای سفیده…',
  'تو بیا که شبِ من، با تو مهتابی و روشنه…',
]

/** Interactive, 3D-tilting showcase of the redesigned pure-black Desktop App:
 *  - Lowered macOS traffic lights & borderless rounded #0d0d0d content card
 *  - Clickable Discover / Lyrics / Galaxy tabs with spring transitions
 *  - Live playable floating Island Pill bottom player with synced lyrics! */
function DesktopAppShowcase({ studioMode }: { studioMode: boolean }) {
  const m = useMessages()
  const reduced = useReducedMotion()
  const navPillId = useId()
  const [view, setView] = useState<ShowcaseView>('discover')
  const [playing, setPlaying] = useState(true)
  const [progress, setProgress] = useState(44)
  const [lyricStep, setLyricStep] = useState(1)

  useEffect(() => {
    if (!playing || reduced) return
    const timer = window.setInterval(() => {
      setProgress((p) => (p >= 96 ? 12 : p + 2))
      setLyricStep((s) => (s + 1) % LYRIC_LINES.length)
    }, 2400)
    return () => window.clearInterval(timer)
  }, [playing, reduced])

  const navItems: { id: ShowcaseView; label: string; icon: typeof Orbit }[] = [
    { id: 'discover', label: m.easter.showcaseTabs.discover, icon: Orbit },
    { id: 'lyrics', label: m.easter.showcaseTabs.lyrics, icon: Mic2 },
    { id: 'galaxy', label: m.easter.showcaseTabs.galaxy, icon: Disc3 },
  ]

  const togglePlay = () => {
    setPlaying((p) => {
      const next = !p
      playVinylTick(next)
      return next
    })
  }

  return (
    <div className="relative mx-auto w-full max-w-4xl select-none">
      {/* Subtle rim glow only when Studio Mode is active */}
      {studioMode && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -inset-3 -z-10 rounded-[2.2rem] blur-2xl"
          style={{
            background:
              'radial-gradient(ellipse at 50% 25%, color-mix(in srgb, var(--signal, var(--color-lime-flash)) 10%, transparent), transparent 68%)',
          }}
        />
      )}

      <TiltSpotlightCard
        maxTilt={1.5}
        className="overflow-hidden rounded-[24px] border border-fg/[0.11] bg-shell shadow-[0_24px_70px_color-mix(in_oklab,var(--color-shade)_42%,transparent),inset_0_1px_0_rgba(255,255,255,0.07)]"
      >
        {/* Titlebar — matches DesktopTitleBar with lowered macOS dots */}
        <div dir="ltr" className="flex h-11 items-center justify-between px-4">
          <div className="flex items-center gap-2">
            <span className="size-3 rounded-full bg-[#ff5f56]/90" />
            <span className="size-3 rounded-full bg-[#ffbd2e]/90" />
            <span className="size-3 rounded-full bg-[#27c93f]/90" />
          </div>

          {/* Centered frosted pill search trigger */}
          <div className="flex h-7 w-full max-w-xs items-center justify-between gap-2 rounded-full border border-fg/[0.08] bg-fg/[0.04] px-3 text-[11px] text-ink-400">
            <div className="flex items-center gap-1.5 truncate">
              <Search className="size-3 text-ink-400" />
              <span className="truncate">{m.palette.placeholder}</span>
            </div>
            <kbd className="shrink-0 rounded bg-fg/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-ink-300">
              ⌘K
            </kbd>
          </div>

          <div className="hidden items-center gap-1.5 sm:flex">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.1] bg-fg/[0.04] px-2.5 py-0.5 text-[10px] font-medium text-ink-300">
              <span
                className="size-1.5 rounded-full"
                style={{ background: 'var(--signal, var(--color-lime-flash))' }}
              />
              320 kbps
            </span>
          </div>
        </div>

        {/* Window Interior — Sidebar + Borderless Floating Rounded Content Card */}
        <div className="flex flex-col px-2.5 pb-2.5 sm:flex-row sm:gap-2">
          {/* Borderless Desktop Sidebar */}
          <aside className="hidden w-44 shrink-0 flex-col justify-between px-1.5 py-2 sm:flex">
            <div className="space-y-4">
              <div className="flex items-center gap-2 px-2">
                <BrandEmblem size="sm" studioMode={playing || studioMode} />
                <span className="font-display text-mini font-bold text-ink-100">{m.app.name}</span>
              </div>

              <nav className="space-y-1 text-mini">
                {navItems.map((item) => {
                  const Icon = item.icon
                  const active = view === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setView(item.id)
                        playNote(item.id === 'discover' ? 0 : item.id === 'lyrics' ? 2 : 4, 0.024)
                      }}
                      className={clsx(
                        'relative flex w-full items-center gap-2.5 rounded-full px-3 py-2 text-start transition-colors',
                        active ? 'font-semibold text-ink-100' : 'text-ink-400 hover:text-ink-200',
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId={navPillId}
                          transition={reduced ? { duration: 0.01 } : SPRING_SNAPPY}
                          className="absolute inset-0 rounded-full border border-fg/[0.1] bg-fg/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]"
                        />
                      )}
                      <Icon
                        className="relative z-10 size-3.5"
                        style={
                          active ? { color: 'var(--signal, var(--color-lime-flash))' } : undefined
                        }
                      />
                      <span className="relative z-10">{item.label}</span>
                    </button>
                  )
                })}

                <div className="flex items-center gap-2.5 rounded-full px-3 py-2 text-ink-500">
                  <FolderDown className="size-3.5" />
                  <span>{m.desktopNav.downloads}</span>
                </div>
                <div className="flex items-center gap-2.5 rounded-full px-3 py-2 text-ink-500">
                  <ListMusic className="size-3.5" />
                  <span>{m.desktopNav.library}</span>
                </div>
                <div className="flex items-center gap-2.5 rounded-full px-3 py-2 text-ink-500">
                  <Settings className="size-3.5" />
                  <span>{m.desktopNav.settings}</span>
                </div>
              </nav>
            </div>

            <div
              dir="ltr"
              className="mt-4 rounded-[14px] border border-fg/[0.07] bg-fg/[0.03] px-2.5 py-2 text-[10px] text-ink-400"
            >
              <div className="flex items-center gap-1.5 text-ink-200">
                <HardDrive
                  className="size-3"
                  style={{ color: 'var(--signal, var(--color-lime-flash))' }}
                />
                <span className="font-medium">Local Library</span>
              </div>
              <p className="mt-0.5 truncate font-mono text-ink-500">~/Music/Unstream</p>
            </div>
          </aside>

          {/* Rounded #0d0d0d Main Desktop Content Card */}
          <div className="relative min-w-0 flex-1 overflow-hidden rounded-[18px] border border-fg/[0.07] bg-ink-900/95 p-4 sm:p-5">
            {/* Mobile view switcher pills inside showcase */}
            <div className="mb-3 flex items-center gap-1 rounded-full border border-fg/[0.08] bg-fg/[0.04] p-1 sm:hidden">
              {navItems.map((item) => {
                const active = view === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setView(item.id)}
                    className={clsx(
                      'flex-1 rounded-full py-1 text-[11px] font-semibold transition',
                      active ? 'bg-fg/[0.14] text-ink-100' : 'text-ink-400',
                    )}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>

            {/* Interactive View Area */}
            <div className="min-h-[255px]">
              <AnimatePresence mode="wait" initial={false}>
                {view === 'discover' && (
                  <motion.div
                    key="discover"
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.2, ease: EASE_OUT }}
                    className="relative"
                  >
                    {/* Dithered signal wave header */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-2 inset-x-0 h-20 opacity-20"
                      style={{
                        background: 'var(--color-fg)',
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

                    <div className="relative z-10 flex items-center justify-between">
                      <h3 className="font-display text-lg font-bold text-ink-100">
                        {m.easter.showcaseTabs.discover}
                      </h3>
                      <span className="inline-flex items-center gap-1 rounded-full border border-fg/[0.08] bg-fg/[0.04] px-2.5 py-0.5 text-[10px] font-medium text-ink-300">
                        <span
                          className="size-1.5 rounded-full"
                          style={{ background: 'var(--signal, var(--color-lime-flash))' }}
                        />
                        For You
                      </span>
                    </div>

                    {/* Two Daily Picks — matte obsidian cards with vinyl peek */}
                    <div className="relative z-10 mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {[
                        {
                          title: 'Gole Yakh',
                          artist: 'Kourosh Yaghmaei',
                          meta: 'Psychedelic Rock · 1973',
                          sleeve: '#181c14',
                          accent: '#c8f24f',
                        },
                        {
                          title: 'In Rainbows',
                          artist: 'Radiohead',
                          meta: 'Alternative · 2007',
                          sleeve: '#1e1612',
                          accent: '#e08b5a',
                        },
                      ].map((pick) => (
                        <div
                          key={pick.title}
                          dir="ltr"
                          className="group/pick flex items-center justify-between gap-3 rounded-[16px] border border-fg/[0.08] bg-fg/[0.03] p-3.5 transition hover:border-fg/[0.15] hover:bg-fg/[0.045]"
                        >
                          <div className="min-w-0">
                            <p className="text-[10px] text-ink-400">{pick.meta}</p>
                            <p className="mt-0.5 truncate font-display text-sm font-bold text-ink-100">
                              {pick.title}
                            </p>
                            <p className="truncate text-[11px] text-ink-400">{pick.artist}</p>
                          </div>
                          <div className="relative size-14 shrink-0">
                            <span
                              style={{ background: pick.sleeve }}
                              className="absolute inset-y-1 end-0 size-12 rounded-full border border-white/15 transition-transform duration-300 group-hover/pick:translate-x-2.5"
                            />
                            <span
                              style={{ background: pick.sleeve }}
                              className="relative z-10 grid size-14 place-items-center rounded-[11px] border border-white/12 shadow-md"
                            >
                              <span
                                className="grid size-6 place-items-center rounded-full border"
                                style={{
                                  borderColor: `color-mix(in srgb, ${pick.accent} 45%, transparent)`,
                                }}
                              >
                                <span
                                  className="size-1.5 rounded-full"
                                  style={{ background: pick.accent }}
                                />
                              </span>
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Fortnightly 5-album strip with distinct muted editorial covers */}
                    <div className="mt-3.5 grid grid-cols-3 gap-2 sm:grid-cols-5" dir="ltr">
                      {[
                        {
                          title: 'Random Access…',
                          artist: 'Daft Punk',
                          bg: '#191712',
                          mark: '#d9b85b',
                          mono: 'RAM',
                        },
                        {
                          title: 'Kind of Blue',
                          artist: 'Miles Davis',
                          bg: '#121821',
                          mark: '#6c9cd9',
                          mono: 'KOB',
                        },
                        {
                          title: 'Blonde',
                          artist: 'Frank Ocean',
                          bg: '#151b16',
                          mark: '#8ec497',
                          mono: 'BLD',
                        },
                        {
                          title: 'Mezzanine',
                          artist: 'Massive Attack',
                          bg: '#18181a',
                          mark: '#b4b4bc',
                          mono: 'MZN',
                        },
                        {
                          title: 'OK Computer',
                          artist: 'Radiohead',
                          bg: '#151a1d',
                          mark: '#84b5c4',
                          mono: 'OKC',
                        },
                      ].map((alb, i) => (
                        <div
                          key={alb.title}
                          className={clsx(
                            'rounded-[12px] border border-fg/[0.07] bg-fg/[0.025] p-2 transition hover:border-fg/[0.15]',
                            i >= 3 && 'hidden sm:block',
                          )}
                        >
                          <div
                            style={{ background: alb.bg }}
                            className="relative flex aspect-square flex-col justify-between overflow-hidden rounded-[8px] border border-white/[0.08] p-2"
                          >
                            <span
                              className="size-2 rounded-full"
                              style={{ background: alb.mark }}
                            />
                            <span className="font-mono text-[9px] font-bold tracking-widest text-white/55">
                              {alb.mono}
                            </span>
                          </div>
                          <p className="mt-1.5 truncate text-[10px] font-semibold text-ink-200">
                            {alb.title}
                          </p>
                          <p className="truncate text-[9px] text-ink-500">{alb.artist}</p>
                        </div>
                      ))}
                    </div>
                  </motion.div>
                )}

                {view === 'lyrics' && (
                  <motion.div
                    key="lyrics"
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.2, ease: EASE_OUT }}
                    className="grid grid-cols-1 items-center gap-4 py-2 sm:grid-cols-[150px_1fr]"
                  >
                    {/* Split-screen vinyl art */}
                    <div className="mx-auto flex flex-col items-center">
                      <div className="relative size-28 sm:size-32">
                        <span
                          className={clsx(
                            'absolute inset-y-2 -end-4 size-24 rounded-full border border-white/15 bg-ink-950 shadow-xl sm:size-28',
                            !reduced && playing && 'animate-[spin_8s_linear_infinite]',
                          )}
                        />
                        <div className="relative z-10 grid size-full place-items-center rounded-[18px] border border-fg/[0.12] bg-ink-950 shadow-xl">
                          <Music
                            className="size-9"
                            style={{ color: 'var(--signal, var(--color-lime-flash))' }}
                          />
                        </div>
                      </div>
                      <p dir="ltr" className="mt-3 text-xs font-bold text-ink-100">
                        Gole Yakh
                      </p>
                      <p dir="ltr" className="text-[10px] text-ink-400">
                        Kourosh Yaghmaei
                      </p>
                    </div>

                    {/* Depth-blurred live synced lyrics */}
                    <div className="space-y-2.5 text-start">
                      <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-ink-400">
                        <Mic2
                          className="size-3"
                          style={{ color: 'var(--signal, var(--color-lime-flash))' }}
                        />
                        LRC Synchronized
                      </span>
                      <div className="space-y-2">
                        {LYRIC_LINES.map((line, idx) => {
                          const active = idx === lyricStep
                          const dist = Math.abs(idx - lyricStep)
                          return (
                            <p
                              key={line}
                              dir="rtl"
                              onClick={() => setLyricStep(idx)}
                              style={{
                                opacity: active ? 1 : dist === 1 ? 0.5 : 0.22,
                                filter: active
                                  ? 'blur(0px)'
                                  : dist === 1
                                    ? 'blur(0.4px)'
                                    : 'blur(1.2px)',
                                transform: active ? 'scale(1.02)' : 'scale(1)',
                              }}
                              className={clsx(
                                'cursor-pointer rounded-[10px] px-2.5 py-1 text-mini transition-all duration-300',
                                active
                                  ? 'bg-fg/[0.06] font-bold text-ink-100'
                                  : 'font-medium text-ink-400 hover:opacity-80',
                              )}
                            >
                              {line}
                            </p>
                          )
                        })}
                      </div>
                    </div>
                  </motion.div>
                )}

                {view === 'galaxy' && (
                  <motion.div
                    key="galaxy"
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.2, ease: EASE_OUT }}
                    className="relative h-[245px] overflow-hidden rounded-[14px] border border-fg/[0.07] bg-ink-950/60"
                  >
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                      className="absolute inset-0 size-full"
                    >
                      <path
                        d="M50 48 Q34 26 22 34"
                        fill="none"
                        stroke="rgba(255,255,255,0.16)"
                        strokeWidth="1.5"
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        d="M50 48 Q66 28 79 34"
                        fill="none"
                        stroke="rgba(200,242,79,0.38)"
                        strokeWidth="2"
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        d="M50 48 Q38 72 28 76"
                        fill="none"
                        stroke="rgba(255,255,255,0.14)"
                        strokeWidth="1.4"
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        d="M50 48 Q65 72 74 74"
                        fill="none"
                        stroke="rgba(255,255,255,0.14)"
                        strokeWidth="1.4"
                        vectorEffect="non-scaling-stroke"
                      />
                    </svg>
                    {[
                      { name: 'Kourosh Yaghmaei', plays: '18', x: '50%', y: '48%', main: true },
                      { name: 'Radiohead', plays: '12', x: '22%', y: '34%', main: false },
                      { name: 'Daft Punk', plays: '14', x: '79%', y: '34%', main: false },
                      { name: 'Miles Davis', plays: '9', x: '28%', y: '76%', main: false },
                      { name: 'Frank Ocean', plays: '7', x: '74%', y: '74%', main: false },
                    ].map((node) => (
                      <div
                        key={node.name}
                        style={{ left: node.x, top: node.y }}
                        className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1"
                      >
                        <span
                          className={clsx(
                            'grid place-items-center rounded-full border shadow-lg',
                            node.main
                              ? 'size-13 border-[color:var(--signal,var(--color-lime-flash))]/60 bg-ink-900'
                              : 'size-10 border-fg/[0.15] bg-ink-900/90',
                          )}
                        >
                          <Disc3
                            className={clsx(
                              node.main ? 'size-6' : 'size-4 text-ink-300',
                              !reduced &&
                                playing &&
                                node.main &&
                                'animate-[spin_7s_linear_infinite]',
                            )}
                            style={
                              node.main
                                ? { color: 'var(--signal, var(--color-lime-flash))' }
                                : undefined
                            }
                          />
                        </span>
                        <span
                          dir="ltr"
                          className="rounded-full bg-ink-950/80 px-2 py-0.5 text-[10px] font-semibold text-ink-200 whitespace-nowrap"
                        >
                          {node.name}
                        </span>
                      </div>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Interactive Floating Island Pill Bottom Player */}
            <div
              dir="ltr"
              className="mt-4 flex items-center justify-between gap-3 rounded-full border border-fg/[0.1] bg-ink-950/90 px-3 py-2 shadow-[0_10px_28px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.08)]"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={clsx(
                    'grid size-8 shrink-0 place-items-center rounded-full border border-fg/[0.16] bg-ink-950',
                    !reduced && playing && 'animate-[spin_6s_linear_infinite]',
                  )}
                >
                  <span
                    className="size-2.5 rounded-full"
                    style={{ background: 'var(--signal, var(--color-lime-flash))' }}
                  />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-ink-100 leading-tight">
                    Gole Yakh (گل یخ)
                  </p>
                  <p className="truncate text-[10px] text-ink-400 leading-tight">
                    Kourosh Yaghmaei
                  </p>
                </div>
              </div>

              {/* Center transport + interactive progress beam */}
              <div className="flex flex-1 max-w-[230px] flex-col items-center gap-1">
                <div className="flex items-center gap-3 text-ink-300">
                  <SkipBack className="size-3.5 opacity-60" />
                  <button
                    type="button"
                    onClick={togglePlay}
                    aria-label={playing ? 'Pause preview' : 'Play preview'}
                    className="grid size-7 place-items-center rounded-full bg-lime-flash text-lime-ink transition hover:scale-105 active:scale-90"
                  >
                    {playing ? (
                      <Pause className="size-3.5 fill-current" />
                    ) : (
                      <Play className="size-3.5 fill-current ms-0.5" />
                    )}
                  </button>
                  <SkipForward className="size-3.5 opacity-60" />
                </div>
                <div className="hidden h-1 w-full overflow-hidden rounded-full bg-fg/[0.12] sm:block">
                  <div
                    className="h-full rounded-full transition-[width] duration-700 ease-out"
                    style={{
                      width: `${progress}%`,
                      background: 'var(--signal, var(--color-lime-flash))',
                    }}
                  />
                </div>
              </div>

              {/* Right live bars */}
              <div className="hidden items-end gap-[2px] h-3.5 pe-1 sm:flex">
                {[45, 95, 60, 100, 50].map((h, i) => (
                  <span
                    key={i}
                    style={{
                      height: `${playing ? h : 28}%`,
                      animationDelay: `${i * 110}ms`,
                      background:
                        i === 2 ? 'var(--signal, var(--color-lime-flash))' : 'var(--color-ink-300)',
                    }}
                    className={clsx(
                      'w-[2px] rounded-full transition-[height] duration-300',
                      playing && 'animate-eq',
                    )}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </TiltSpotlightCard>

      <p className="mt-3 text-center text-micro text-ink-400">{m.easter.showcaseClickHint}</p>
    </div>
  )
}

function Shell() {
  const m = useMessages()
  const t = m.download
  const { Back } = useDirectional()
  const { push } = useToast()
  const { release, failed, loading, reload, pick } = useRelease()
  const [detectedOs] = useState<OS>(detectOS)
  const [arm] = useState<boolean | null>(detectArm)
  const [selectedVariant, setSelectedVariant] = useState<string | null>(null)
  const [studioMode, setStudioMode] = useState(false)
  const [burstId, setBurstId] = useState(0)
  const local = isLocal()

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

  const handleSecret = useCallback(
    (source: 'konami' | 'word') => {
      setStudioMode(true)
      setBurstId((n) => n + 1)
      push(source === 'konami' ? m.easter.konamiUnlocked : m.easter.studioUnlocked, 'success')
    },
    [m.easter.konamiUnlocked, m.easter.studioUnlocked, push],
  )

  useSecretCode(handleSecret)

  const files = release ? filesFor(release.version) : null

  const hasAsset = useCallback(
    (fileName: string) => {
      if (!release) return true
      if (!release.live) return true
      return release.assets.some((a) => a.name === fileName)
    },
    [release],
  )

  const osVariants = useMemo(() => {
    if (!files) return []
    if (detectedOs === 'mac') {
      return [
        {
          id: 'mac-arm',
          label: t.appleSilicon,
          detail: 'Apple Silicon (M1–M4)',
          file: files.macArm,
          ext: '.dmg',
          available: hasAsset(files.macArm),
        },
        {
          id: 'mac-intel',
          label: t.intel,
          detail: 'Intel 64-bit',
          file: files.macIntel,
          ext: '.dmg',
          available: hasAsset(files.macIntel),
        },
      ]
    }
    if (detectedOs === 'windows') {
      return [
        {
          id: 'win-x64-exe',
          label: `${t.bit64} ${t.setupInstaller}`,
          detail: t.variantExe,
          file: files.winX64Exe,
          ext: '.exe',
          available: hasAsset(files.winX64Exe),
        },
        {
          id: 'win-x64-msi',
          label: `${t.bit64} MSI`,
          detail: t.variantMsi,
          file: files.winX64Msi,
          ext: '.msi',
          available: hasAsset(files.winX64Msi),
        },
        {
          id: 'win-arm-exe',
          label: `${t.arm64} ${t.setupInstaller}`,
          detail: t.variantArmExe,
          file: files.winArmExe,
          ext: '.exe',
          available: hasAsset(files.winArmExe),
        },
      ]
    }
    return [
      {
        id: 'lin-x64-app',
        label: `${t.bit64} ${t.portableImage}`,
        detail: 'AppImage',
        file: files.linX64App,
        ext: '.AppImage',
        available: hasAsset(files.linX64App),
      },
      {
        id: 'lin-x64-deb',
        label: `${t.bit64} ${t.package}`,
        detail: 'Debian / Ubuntu',
        file: files.linX64Deb,
        ext: '.deb',
        available: hasAsset(files.linX64Deb),
      },
      {
        id: 'lin-arm-app',
        label: `${t.arm64} ${t.portableImage}`,
        detail: 'ARM64 AppImage',
        file: files.linArmApp,
        ext: '.AppImage',
        available: hasAsset(files.linArmApp),
      },
    ]
  }, [files, detectedOs, t, hasAsset])

  const activeVariant = useMemo(() => {
    if (selectedVariant) {
      const match = osVariants.find((v) => v.id === selectedVariant)
      if (match) return match
    }
    if (detectedOs === 'mac') {
      const armVariant = osVariants[0]
      const intelVariant = osVariants[1]
      if (arm === false && intelVariant?.available) return intelVariant
      return armVariant ?? osVariants[0]
    }
    if (detectedOs === 'windows') {
      return arm === true ? (osVariants[2] ?? osVariants[0]) : osVariants[0]
    }
    if (detectedOs === 'linux') {
      return arm === true ? (osVariants[2] ?? osVariants[0]) : osVariants[0]
    }
    return osVariants[0] ?? null
  }, [selectedVariant, osVariants, detectedOs, arm])

  const activeDownloadUrl = activeVariant?.file ? pick(activeVariant.file) : null
  const isAvailable = activeVariant?.available ?? false

  const allPlatforms = useMemo(() => {
    if (!files) return []
    return [
      {
        id: 'mac' as const,
        name: t.mac,
        icon: AppleIcon,
        archs: [
          {
            title: t.appleSilicon,
            subtitle: 'Apple Silicon (M1/M2/M3/M4)',
            links: [
              { label: '.dmg', name: files.macArm, ext: 'DMG', available: hasAsset(files.macArm) },
            ],
          },
          {
            title: t.intel,
            subtitle: t.intelProcessor,
            links: [
              {
                label: '.dmg',
                name: files.macIntel,
                ext: 'DMG',
                available: hasAsset(files.macIntel),
              },
            ],
          },
        ],
      },
      {
        id: 'windows' as const,
        name: t.windows,
        icon: WindowsIcon,
        archs: [
          {
            title: t.bit64,
            subtitle: 'Windows 10, 11 (x64)',
            links: [
              {
                label: `.exe · ${t.setupInstaller}`,
                name: files.winX64Exe,
                ext: 'EXE',
                available: hasAsset(files.winX64Exe),
              },
              {
                label: '.msi',
                name: files.winX64Msi,
                ext: 'MSI',
                available: hasAsset(files.winX64Msi),
              },
            ],
          },
          {
            title: t.arm64,
            subtitle: 'Snapdragon & ARM64',
            links: [
              {
                label: `.exe · ${t.setupInstaller}`,
                name: files.winArmExe,
                ext: 'EXE',
                available: hasAsset(files.winArmExe),
              },
              {
                label: '.msi',
                name: files.winArmMsi,
                ext: 'MSI',
                available: hasAsset(files.winArmMsi),
              },
            ],
          },
        ],
      },
      {
        id: 'linux' as const,
        name: t.linux,
        icon: LinuxIcon,
        archs: [
          {
            title: t.bit64,
            subtitle: t.linuxX64,
            links: [
              {
                label: `.AppImage · ${t.portableImage}`,
                name: files.linX64App,
                ext: 'AppImage',
                available: hasAsset(files.linX64App),
              },
              {
                label: `.deb · ${t.package}`,
                name: files.linX64Deb,
                ext: 'DEB',
                available: hasAsset(files.linX64Deb),
              },
            ],
          },
          {
            title: t.arm64,
            subtitle: 'AArch64 / ARM64',
            links: [
              {
                label: `.AppImage · ${t.portableImage}`,
                name: files.linArmApp,
                ext: 'AppImage',
                available: hasAsset(files.linArmApp),
              },
              {
                label: `.deb · ${t.package}`,
                name: files.linArmDeb,
                ext: 'DEB',
                available: hasAsset(files.linArmDeb),
              },
            ],
          },
        ],
      },
    ]
  }, [files, t, hasAsset])

  const PrimaryIcon = OS_ICONS[detectedOs]
  const detectedOsName = { mac: t.mac, windows: t.windows, linux: t.linux }[detectedOs]

  const features = [
    { icon: ShieldCheck, title: t.featureLocalTitle, desc: t.featureLocalDesc },
    { icon: Zap, title: t.featureAudioTitle, desc: t.featureAudioDesc },
    { icon: Music, title: t.featureLyricsTitle, desc: t.featureLyricsDesc },
    { icon: FolderOpen, title: t.featurePlayerTitle, desc: t.featurePlayerDesc },
  ]

  return (
    <div className="safe-x relative flex min-h-screen flex-col overflow-x-hidden bg-ink-950 text-ink-100">
      {/* Subtle architectural dithered acoustic wave */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[400px] overflow-hidden"
      >
        {studioMode && (
          <div
            className="absolute -top-36 left-1/2 h-[340px] w-[min(86vw,50rem)] -translate-x-1/2 rounded-full blur-3xl transition-opacity duration-700"
            style={{
              background:
                'radial-gradient(ellipse at top, color-mix(in srgb, var(--signal, var(--color-lime-flash)) 10%, transparent), transparent 68%)',
            }}
          />
        )}
        <div
          className="absolute top-16 left-1/2 h-[220px] w-[min(94vw,54rem)] -translate-x-1/2 transition-opacity duration-700"
          style={{
            opacity: studioMode ? 0.24 : 0.1,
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

      <div className="relative z-10 flex-1">
        {/* Floating Matte Pill Header */}
        <header className="mx-auto w-full max-w-5xl px-4 pt-[calc(1rem+var(--safe-top))] sm:px-5 sm:pt-[calc(1.35rem+var(--safe-top))] select-none">
          <div className="flex items-center justify-between gap-2 rounded-full border border-fg/[0.09] bg-ink-900/90 p-1.5 ps-2 pe-2 shadow-[0_8px_24px_color-mix(in_oklab,var(--color-shade)_22%,transparent),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl">
            <div className="flex items-center gap-2.5">
              <BrandEmblem
                studioMode={studioMode}
                onToggleStudio={toggleStudio}
                className="cursor-pointer hover:scale-105 active:scale-95"
              />
              <a
                href="/"
                aria-label={m.app.home}
                className="font-display text-[16px] font-semibold tracking-tight text-ink-100 transition hover:text-ink-200"
              >
                {m.app.name}
              </a>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2">
              <a
                href="/"
                className="group hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-mini font-medium text-ink-300 transition hover:bg-fg/[0.07] hover:text-ink-100 active:scale-[0.98] sm:inline-flex"
              >
                <Back className="size-3.5 transition-transform duration-200 group-hover:-translate-x-0.5" />
                {t.backHome}
              </a>
              <PalettePicker compact className="hidden md:flex" />
              <ThemePicker compact className="hidden sm:flex" />
              <LanguagePicker compact />
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noreferrer"
                title="GitHub Releases"
                className="grid size-8 place-items-center rounded-full border border-fg/[0.09] bg-fg/[0.04] text-ink-300 transition hover:border-fg/[0.18] hover:bg-fg/[0.09] hover:text-ink-100"
              >
                <ExternalLink className="size-3.5" />
              </a>
            </div>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="mx-auto w-full max-w-4xl px-5 pt-6 pb-20">
          {/* Mobile Back Link */}
          <div className="mb-4 sm:hidden">
            <a
              href="/"
              className="group inline-flex items-center gap-1.5 rounded-full border border-fg/[0.08] bg-fg/[0.04] px-3 py-1 text-mini font-medium text-ink-300 transition hover:text-ink-100"
            >
              <Back className="size-3.5 transition-transform duration-200 group-hover:-translate-x-0.5" />
              {t.backHome}
            </a>
          </div>

          {/* Hero Section */}
          <section className="pt-4 pb-2 text-center sm:pt-8">
            <div className="inline-flex animate-fade-up items-center gap-2 rounded-full border border-fg/[0.11] bg-fg/[0.045] px-3.5 py-1 text-mini font-semibold text-ink-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
              <span
                className="size-1.5 rounded-full animate-pulse"
                style={{
                  background: 'var(--signal, var(--color-lime-flash))',
                  boxShadow:
                    '0 0 8px color-mix(in srgb, var(--signal, var(--color-lime-flash)) 75%, transparent)',
                }}
              />
              <span>{t.eyebrow}</span>
              <span className="size-1 rounded-full bg-fg/25" />
              <span dir="ltr" className="text-ink-300">
                {release ? t.version(release.version) : t.latest}
              </span>
            </div>

            <h1 className="mt-5 animate-fade-up font-display text-[clamp(2.3rem,6.5vw,4.1rem)] font-bold leading-[1.12] tracking-tight text-balance text-ink-100 [animation-delay:60ms]">
              {t.heroTitle}
            </h1>

            <p className="mx-auto mt-4 max-w-2xl animate-fade-up text-body leading-relaxed text-ink-300 text-pretty [animation-delay:120ms]">
              {t.heroSubtitle}
            </p>

            {local && (
              <div className="mx-auto mt-4 inline-flex animate-fade-up items-center gap-2 rounded-full border border-fg/[0.1] bg-fg/[0.05] px-4 py-1.5 text-mini text-ink-200 [animation-delay:150ms]">
                <Check
                  className="size-3.5 shrink-0"
                  style={{ color: 'var(--signal, var(--color-lime-flash))' }}
                />
                <span>{t.runningLocally}</span>
              </div>
            )}
          </section>

          {/* Primary CTA Spotlight Card */}
          {loading && !release ? (
            <div
              className={clsx(
                'mx-auto mt-8 max-w-xl animate-pulse space-y-4 rounded-[26px] p-8',
                SURFACE_CARD,
              )}
              aria-hidden="true"
            >
              <div className="mx-auto h-6 w-48 rounded-full bg-fg/[0.08]" />
              <div className="h-14 w-full rounded-full bg-fg/[0.08]" />
              <div className="mx-auto h-4 w-32 rounded-full bg-fg/[0.06]" />
            </div>
          ) : failed && !release ? (
            <div className="mx-auto mt-8 max-w-xl animate-fade-up rounded-[24px] border border-danger/25 bg-danger/10 p-6 text-center">
              <p className="text-mini text-ink-100">{t.failed}</p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void reload()}
                  className="rounded-full border border-fg/[0.16] bg-fg/[0.05] px-4 py-2 text-mini font-medium text-ink-100 transition hover:bg-fg/[0.1] active:scale-[0.98]"
                >
                  {t.retry}
                </button>
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-full bg-lime-flash px-4 py-2 text-mini font-semibold text-lime-ink transition hover:bg-lime-soft active:scale-[0.98]"
                >
                  {t.viewAll}
                </a>
              </div>
            </div>
          ) : (
            <section
              aria-label={t.title}
              className="mx-auto mt-8 max-w-xl animate-fade-up [animation-delay:180ms]"
            >
              <TiltSpotlightCard
                maxTilt={1.4}
                className={clsx('overflow-hidden rounded-[24px] p-6 sm:p-7', SURFACE_CARD)}
              >
                {/* Platform detection header */}
                <div className="flex items-center justify-between gap-3 border-b border-fg/[0.08] pb-5">
                  <div className="flex items-center gap-3">
                    <span className="grid size-11 shrink-0 place-items-center rounded-[14px] border border-fg/[0.12] bg-fg/[0.05] text-ink-100">
                      <PrimaryIcon className="size-5" />
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-body font-bold text-ink-100">{detectedOsName}</span>
                        <span className="inline-flex items-center gap-1 rounded-full border border-fg/[0.1] bg-fg/[0.05] px-2 py-0.5 text-micro font-semibold text-ink-200">
                          <span
                            className="size-1.5 rounded-full"
                            style={{ background: 'var(--signal, var(--color-lime-flash))' }}
                          />
                          {t.yourPlatform}
                        </span>
                      </div>
                      <p className="text-mini text-ink-400">
                        {activeVariant?.label ?? detectedOsName}
                      </p>
                    </div>
                  </div>

                  {release && (
                    <span
                      dir="ltr"
                      className="hidden rounded-full border border-fg/[0.09] bg-fg/[0.04] px-3 py-1 font-mono text-micro text-ink-300 sm:inline-block"
                    >
                      v{release.version}
                    </span>
                  )}
                </div>

                {/* Primary Download Button — crisp white pill in mono dark */}
                <div className="mt-5">
                  {isAvailable && activeDownloadUrl ? (
                    <a
                      href={activeDownloadUrl}
                      aria-label={
                        activeVariant?.file
                          ? t.downloadFor(activeVariant.file)
                          : t.downloadForPlatform(detectedOsName)
                      }
                      className="group relative flex items-center justify-between gap-3 overflow-hidden rounded-[20px] bg-lime-flash px-5 py-4 font-bold text-lime-ink shadow-lg transition duration-200 hover:bg-lime-soft active:scale-[0.985]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-black/10 transition-transform duration-200 group-hover:translate-y-0.5">
                          <Download className="size-4.5" strokeWidth={2.4} />
                        </span>
                        <div className="min-w-0 text-start">
                          <div className="text-body font-bold leading-tight">
                            {t.downloadForPlatform(detectedOsName)}
                          </div>
                          {activeVariant?.file && (
                            <div
                              dir="ltr"
                              className="mt-0.5 truncate font-mono text-micro font-medium opacity-70"
                            >
                              {activeVariant.file}
                            </div>
                          )}
                        </div>
                      </div>

                      {activeVariant?.ext && (
                        <span className="shrink-0 rounded-full bg-black/10 px-3 py-1 font-mono text-mini font-semibold">
                          {activeVariant.ext}
                        </span>
                      )}
                    </a>
                  ) : (
                    <a
                      href={RELEASES_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="group relative flex items-center justify-between gap-3 overflow-hidden rounded-[20px] border border-fg/[0.12] bg-fg/[0.06] px-5 py-4 font-bold text-ink-100 transition duration-200 hover:border-fg/[0.22] hover:bg-fg/[0.1] active:scale-[0.985]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-fg/[0.08] text-ink-200">
                          <ExternalLink className="size-4.5" />
                        </span>
                        <div className="min-w-0 text-start">
                          <div className="text-body font-bold leading-tight">{t.viewAll}</div>
                          <div className="mt-0.5 truncate text-micro text-ink-400">
                            {t.notPackaged(activeVariant?.label ?? '', release?.version ?? '')}
                          </div>
                        </div>
                      </div>
                      <ExternalLink className="size-4 shrink-0 text-ink-400" />
                    </a>
                  )}
                </div>

                {/* Architecture Selector */}
                {osVariants.length > 1 && (
                  <div className="mt-4 border-t border-fg/[0.07] pt-4">
                    <p className="mb-2.5 text-micro font-semibold uppercase tracking-wider text-ink-400">
                      {t.otherOptionsFor(detectedOsName)}
                    </p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {osVariants.map((variant) => {
                        const isSelected = activeVariant?.id === variant.id
                        return (
                          <button
                            key={variant.id}
                            type="button"
                            onClick={() => setSelectedVariant(variant.id)}
                            className={clsx(
                              'relative flex flex-col items-start rounded-[14px] border p-2.5 text-start text-mini transition',
                              isSelected
                                ? 'border-fg/[0.22] bg-fg/[0.09] text-ink-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                                : 'border-fg/[0.07] bg-fg/[0.025] text-ink-300 hover:border-fg/[0.14] hover:bg-fg/[0.05] hover:text-ink-100',
                            )}
                          >
                            <div className="flex w-full items-center justify-between gap-1">
                              <span className="font-semibold">{variant.label}</span>
                              {isSelected && (
                                <span
                                  className="size-1.5 shrink-0 rounded-full"
                                  style={{ background: 'var(--signal, var(--color-lime-flash))' }}
                                />
                              )}
                            </div>
                            <span className="mt-0.5 font-mono text-micro text-ink-400">
                              {variant.detail}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                <p className="mt-4 flex items-center justify-center gap-1.5 text-micro text-ink-400">
                  <RefreshCw className="size-3" aria-hidden="true" />
                  {t.autoUpdates}
                </p>
              </TiltSpotlightCard>
            </section>
          )}

          {/* Interactive Redesigned Desktop Showcase */}
          <section className="mt-14 sm:mt-16 animate-fade-up [animation-delay:240ms]">
            <DesktopAppShowcase studioMode={studioMode} />
          </section>

          {/* Features Highlights Grid (Opal Bento) */}
          <section className="mt-16 sm:mt-20">
            <div className="mb-6">
              <h2 className="font-display text-2xl font-bold text-ink-100">{t.featuresTitle}</h2>
              <p className="mt-2 text-mini text-ink-300">{t.featuresSubtitle}</p>
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              {features.map((feat) => {
                const Icon = feat.icon
                return (
                  <TiltSpotlightCard
                    key={feat.title}
                    maxTilt={1.4}
                    className={clsx(
                      'rounded-[22px] p-5 transition-colors hover:border-fg/[0.15]',
                      SURFACE_CARD,
                    )}
                  >
                    <span className="mb-3.5 grid size-10 place-items-center rounded-[13px] border border-fg/[0.09] bg-fg/[0.04] text-ink-100">
                      <Icon
                        className="size-4.5"
                        style={{ color: 'var(--signal, var(--color-lime-flash))' }}
                      />
                    </span>
                    <h3 className="font-display text-body font-bold text-ink-100">{feat.title}</h3>
                    <p className="mt-1.5 text-mini leading-relaxed text-ink-300">{feat.desc}</p>
                  </TiltSpotlightCard>
                )
              })}
            </div>
          </section>

          {/* All Platforms Matrix */}
          {release && (
            <section className="mt-16 sm:mt-20">
              <div className="mb-6">
                <h2 className="font-display text-2xl font-bold text-ink-100">
                  {t.allPlatformsTitle}
                </h2>
                <p className="mt-2 text-mini text-ink-300">{t.allPlatformsSubtitle}</p>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {allPlatforms.map((platform) => {
                  const PlatformIcon = platform.icon
                  const isCurrentOs = platform.id === detectedOs

                  return (
                    <div
                      key={platform.id}
                      className={clsx(
                        'flex flex-col rounded-[22px] p-5 transition',
                        SURFACE_CARD,
                        isCurrentOs ? 'border-fg/[0.18]' : 'hover:border-fg/[0.14]',
                      )}
                    >
                      <div className="flex items-center justify-between border-b border-fg/[0.08] pb-4">
                        <div className="flex items-center gap-2.5">
                          <span className="grid size-9 place-items-center rounded-[12px] border border-fg/[0.1] bg-fg/[0.05] text-ink-100">
                            <PlatformIcon className="size-4.5" />
                          </span>
                          <span className="text-body font-bold text-ink-100">{platform.name}</span>
                        </div>

                        {isCurrentOs && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-fg/[0.1] bg-fg/[0.05] px-2 py-0.5 text-micro font-semibold text-ink-200">
                            <span
                              className="size-1.5 rounded-full"
                              style={{ background: 'var(--signal, var(--color-lime-flash))' }}
                            />
                            {t.yourPlatform}
                          </span>
                        )}
                      </div>

                      <div className="mt-4 flex-1 space-y-4">
                        {platform.archs.map((arch) => (
                          <div key={arch.title} className="space-y-2">
                            <div>
                              <p className="text-mini font-semibold text-ink-200">{arch.title}</p>
                              <p className="text-micro text-ink-400">{arch.subtitle}</p>
                            </div>

                            <div className="flex flex-wrap gap-2">
                              {arch.links.map((link) => {
                                const url = pick(link.name)
                                if (!link.available || !url) {
                                  return (
                                    <span
                                      key={link.name}
                                      className="inline-flex items-center gap-1 rounded-full border border-fg/[0.06] bg-fg/[0.02] px-3 py-1 text-micro text-ink-500 line-through"
                                      title={t.unavailable}
                                    >
                                      {link.label}
                                    </span>
                                  )
                                }

                                return (
                                  <a
                                    key={link.name}
                                    href={url}
                                    aria-label={t.downloadFor(link.name)}
                                    className="group inline-flex items-center gap-1.5 rounded-full border border-fg/[0.1] bg-fg/[0.05] px-3 py-1.5 text-mini font-medium text-ink-200 transition hover:border-fg/[0.22] hover:bg-fg/[0.1] hover:text-ink-100 active:scale-[0.97]"
                                  >
                                    <Download className="size-3.5 transition-transform duration-200 group-hover:translate-y-0.5" />
                                    <span dir="ltr">{link.label}</span>
                                  </a>
                                )
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          <FirstLaunchGuide initialOs={detectedOs} />

          <Troubleshooting />

          {/* GitHub releases & verification */}
          <div className="mt-12 space-y-3 text-center">
            <div className="flex flex-wrap items-center justify-center gap-3">
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.1] bg-fg/[0.04] px-4 py-2 text-mini font-medium text-ink-200 transition hover:border-fg/[0.2] hover:bg-fg/[0.08] hover:text-ink-100"
              >
                {t.viewAll}
                <ExternalLink className="size-3.5" />
              </a>

              {(failed || (release && !release.live)) && (
                <button
                  type="button"
                  onClick={() => void reload()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-fg/[0.1] bg-fg/[0.04] px-4 py-2 text-mini font-medium text-ink-200 transition hover:border-fg/[0.2] hover:bg-fg/[0.08] hover:text-ink-100 active:scale-95"
                >
                  <RefreshCw className="size-3.5" />
                  {t.retry}
                </button>
              )}
            </div>
          </div>
        </main>

        {/* Site Footer */}
        <footer className="mx-auto w-full max-w-4xl border-t border-fg/[0.06] px-5 py-6">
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

            <BpmTapper />
          </div>
        </footer>
      </div>

      <AcousticBurst burstId={burstId} />
      <StudioModePill active={studioMode} onClose={() => setStudioMode(false)} />
    </div>
  )
}

export default function DownloadPage() {
  return (
    <LocaleProvider>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </LocaleProvider>
  )
}
