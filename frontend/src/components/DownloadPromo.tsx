import { Download, Play } from 'lucide-react'
import { useDirectional, useMessages } from '../lib/i18n'
import { isLocal } from '../lib/desktop'
import { BrandEmblem } from './BrandEmblem'
import { TiltSpotlightCard } from './WebEasterEggs'
import clsx from 'clsx'

/** The landing page's gateway onto `/download`: an Opal top-lit frosted glass
 *  card with a miniature preview of the desktop Island Pill player, giving
 *  visitors an immediate taste of the native desktop experience. */
export function DownloadPromo() {
  const m = useMessages()
  const { Forward, forwardNudge } = useDirectional()
  if (isLocal()) return null

  return (
    <section
      aria-label={m.download.title}
      className="mt-12 animate-fade-up [animation-delay:280ms]"
    >
      <TiltSpotlightCard
        maxTilt={1.5}
        className="overflow-hidden rounded-[24px] border border-fg/[0.09] bg-ink-900/95 p-5 shadow-[0_12px_36px_color-mix(in_oklab,var(--color-shade)_24%,transparent),inset_0_1px_0_rgba(255,255,255,0.06)] sm:p-6"
      >
        <div className="relative z-10 flex flex-wrap items-center gap-x-4 gap-y-4">
          <BrandEmblem className="size-11 rounded-[14px]" />
          <div className="min-w-0 flex-1 basis-48">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-lg font-bold tracking-tight text-ink-100">
                {m.download.title}
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-fg/[0.1] bg-fg/[0.05] px-2 py-0.5 text-[10px] font-semibold text-ink-300">
                <span
                  className="size-1.5 rounded-full"
                  style={{ background: 'var(--signal, var(--color-lime-flash))' }}
                />
                macOS · Win · Linux
              </span>
            </div>
            <p className="mt-1 text-mini leading-relaxed text-ink-300">{m.download.promoBlurb}</p>
          </div>
          <a
            href="/download"
            className="group inline-flex shrink-0 items-center gap-2 rounded-full bg-lime-flash px-5 py-2.5 text-mini font-semibold text-lime-ink shadow-sm transition duration-200 hover:bg-lime-soft active:scale-[0.97]"
          >
            <Download className="size-4" strokeWidth={2.25} />
            <span>{m.banner.getApp}</span>
            <Forward className={clsx('size-3.5 transition-transform duration-200', forwardNudge)} />
          </a>
        </div>

        {/* Miniature Desktop Island Pill Preview Strip */}
        <div
          dir="ltr"
          aria-hidden="true"
          className="relative z-10 mt-5 flex items-center justify-between gap-3 rounded-full border border-fg/[0.09] bg-ink-950/75 px-3 py-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="relative grid size-7 shrink-0 place-items-center rounded-full border border-fg/[0.12] bg-ink-800">
              <span
                className="size-2.5 rounded-full"
                style={{ background: 'var(--signal, var(--color-lime-flash))' }}
              />
            </span>
            <div className="min-w-0">
              <p className="truncate text-[11px] font-semibold text-ink-100 leading-tight">
                Gole Yakh (گل یخ)
              </p>
              <p className="truncate text-[10px] text-ink-400 leading-tight">
                Kourosh Yaghmaei · 320 kbps
              </p>
            </div>
          </div>

          {/* Center progress hairline with lime --signal */}
          <div className="hidden flex-1 max-w-[200px] items-center gap-2 sm:flex">
            <span className="font-mono text-[10px] text-ink-500 tabular-nums">1:42</span>
            <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-fg/[0.1]">
              <div
                className="h-full w-[58%] rounded-full"
                style={{
                  background: 'var(--signal, var(--color-lime-flash))',
                  boxShadow:
                    '0 0 10px color-mix(in srgb, var(--signal, var(--color-lime-flash)) 60%, transparent)',
                }}
              />
            </div>
            <span className="font-mono text-[10px] text-ink-500 tabular-nums">3:42</span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-end gap-[2px] h-3.5">
              {[45, 90, 65, 100, 55].map((h, i) => (
                <span
                  key={i}
                  style={{
                    height: `${h}%`,
                    animationDelay: `${i * 110}ms`,
                    background:
                      i === 2 ? 'var(--signal, var(--color-lime-flash))' : 'var(--color-ink-300)',
                  }}
                  className="w-[2px] rounded-full animate-eq"
                />
              ))}
            </div>
            <span className="grid size-6 place-items-center rounded-full bg-lime-flash text-lime-ink">
              <Play className="size-2.5 fill-current ms-0.5" />
            </span>
          </div>
        </div>
      </TiltSpotlightCard>
    </section>
  )
}
