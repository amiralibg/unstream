import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ClipboardPaste, Link2, LoaderCircle, Search, X } from 'lucide-react'
import clsx from 'clsx'
import { isCatalogUrl } from '../lib/api'
import { useDirectional, useLocale, useMessages } from '../lib/i18n'
import { SPRING_SNAPPY } from '../lib/motion'

interface Props {
  loading: boolean
  onSubmit: (input: string) => void
  /** Abandons the request `loading` is describing. */
  onCancel: () => void
  className?: string
  inputRef?: RefObject<HTMLInputElement | null>
  /** Bumped by the parent each time a keyboard shortcut focuses this form —
   *  the value is meaningless, the change is the signal. */
  focusPulse?: number
}

interface DetectedSource {
  name: string
  color: string
}

function detectSource(value: string): DetectedSource | null {
  if (/open\.spotify\.com\//i.test(value)) return { name: 'Spotify', color: '#1ed760' }
  if (/deezer\.com\//i.test(value)) return { name: 'Deezer', color: '#a238ff' }
  if (/music\.apple\.com\//i.test(value)) return { name: 'Apple Music', color: '#fa2d48' }
  if (/(music\.|www\.|m\.)?(youtube\.com\/|youtu\.be\/)/i.test(value))
    return { name: 'YouTube', color: '#ff3b30' }
  if (/(www\.|m\.|on\.)?soundcloud\.com\//i.test(value))
    return { name: 'SoundCloud', color: '#ff5500' }
  return null
}

export function UrlForm({
  loading,
  onSubmit,
  onCancel,
  className,
  inputRef,
  focusPulse = 0,
}: Props) {
  const [input, setInput] = useState('')
  const isUrl = isCatalogUrl(input)
  const source = useMemo(() => (isUrl ? detectSource(input) : null), [input, isUrl])
  const m = useMessages()
  const { dir } = useLocale()
  const { Forward, forwardNudge } = useDirectional()
  const reduced = useReducedMotion()

  const ownInputRef = useRef<HTMLInputElement | null>(null)
  const inputEl = inputRef ?? ownInputRef
  useEffect(() => {
    if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      inputEl.current?.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [pulsing, setPulsing] = useState(false)
  useEffect(() => {
    if (focusPulse === 0) return
    setPulsing(true)
    const timer = setTimeout(() => setPulsing(false), 600)
    return () => clearTimeout(timer)
  }, [focusPulse])

  const canReadClipboard =
    typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function'

  const handlePasteClick = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (!text) return
      setInput(text)
      if (isCatalogUrl(text) && !loading) {
        onSubmit(text)
      } else {
        inputEl.current?.focus()
      }
    } catch {
      inputEl.current?.focus()
    }
  }

  return (
    <form
      className={clsx(
        'group/form relative flex items-center gap-2 rounded-full border border-fg/[0.1] bg-ink-900/95 p-2 ps-4',
        'shadow-[0_10px_30px_color-mix(in_oklab,var(--color-shade)_24%,transparent),inset_0_1px_0_rgba(255,255,255,0.06)]',
        'transition duration-200 focus-within:border-fg/[0.24]',
        'focus-within:shadow-[0_12px_34px_color-mix(in_oklab,var(--color-shade)_30%,transparent),0_0_0_3px_color-mix(in_oklab,var(--color-fg)_5%,transparent)]',
        className,
      )}
      onSubmit={(e) => {
        e.preventDefault()
        if (input.trim() && !loading) onSubmit(input.trim())
      }}
    >
      {/* Subtle focus hairline on top edge */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-12 -top-px h-px opacity-0 transition-opacity duration-300 group-focus-within/form:opacity-60"
        style={{
          background:
            'linear-gradient(90deg, transparent, color-mix(in srgb, var(--signal, var(--color-lime-flash)) 45%, transparent), transparent)',
        }}
      />

      {pulsing && (
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-px animate-focus-pulse rounded-full"
        />
      )}

      {/* Leading icon or live detected platform badge */}
      <AnimatePresence mode="wait" initial={false}>
        {source ? (
          <motion.span
            key={source.name}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.85, x: -4 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
            transition={SPRING_SNAPPY}
            dir="ltr"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-fg/[0.12] bg-fg/[0.06] px-2.5 py-1 text-[11px] font-semibold text-ink-100"
          >
            <span
              className="size-1.5 rounded-full"
              style={{
                background: source.color,
                boxShadow: `0 0 8px ${source.color}`,
              }}
            />
            {source.name}
          </motion.span>
        ) : (
          <motion.span
            key="search-icon"
            initial={reduced ? false : { opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
            transition={{ duration: 0.14 }}
            className="flex shrink-0 items-center"
          >
            {isUrl ? (
              <Link2
                className="size-4 shrink-0"
                style={{ color: 'var(--signal, var(--color-lime-flash))' }}
              />
            ) : (
              <Search
                className={clsx(
                  'size-4 shrink-0 transition-colors duration-200',
                  input.trim() ? 'text-ink-100' : 'text-ink-400',
                )}
              />
            )}
          </motion.span>
        )}
      </AnimatePresence>

      <input
        ref={inputEl}
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        dir="auto"
        placeholder={m.form.placeholder}
        spellCheck={false}
        className={clsx(
          'min-w-0 flex-1 bg-transparent text-body text-ink-100 placeholder:text-ink-500 focus:outline-none',
          dir === 'rtl' ? 'text-right placeholder-shown:[direction:rtl]' : 'text-left',
        )}
      />

      {!loading && input.length > 0 && (
        <button
          type="button"
          onClick={() => {
            setInput('')
            inputEl.current?.focus()
          }}
          title={m.form.clear}
          aria-label={m.form.clear}
          className="tap-target grid size-8 shrink-0 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.08] hover:text-ink-100 active:scale-90"
        >
          <X className="size-3.5" />
        </button>
      )}

      {!loading && input.length === 0 && canReadClipboard && (
        <button
          type="button"
          onClick={() => void handlePasteClick()}
          title={m.form.paste}
          aria-label={m.form.paste}
          className="tap-target grid size-8 shrink-0 place-items-center rounded-full border border-fg/[0.08] bg-fg/[0.04] text-ink-400 transition hover:border-fg/[0.18] hover:bg-fg/[0.08] hover:text-ink-100 active:scale-90"
        >
          <ClipboardPaste className="size-3.5" />
        </button>
      )}

      {loading ? (
        <div className="flex shrink-0 items-center gap-1.5 rounded-full border border-fg/[0.1] bg-fg/[0.06] py-1.5 pe-1.5 ps-3.5 text-mini font-medium text-ink-200">
          <LoaderCircle
            className="size-4 animate-spin"
            style={{ color: 'var(--signal, var(--color-lime-flash))' }}
          />
          <span>{isUrl ? m.form.opening : m.form.searching}</span>
          <button
            type="button"
            onClick={onCancel}
            title={isUrl ? m.form.cancelOpen : m.form.cancelSearch}
            aria-label={isUrl ? m.form.cancelOpen : m.form.cancelSearch}
            className="tap-target grid size-7 place-items-center rounded-full text-ink-400 transition duration-200 hover:bg-fg/[0.1] hover:text-ink-100 active:scale-90"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : (
        <button
          type="submit"
          disabled={!input.trim()}
          className={clsx(
            'group flex shrink-0 items-center gap-1.5 rounded-full px-4.5 py-2.5 text-mini font-semibold',
            'bg-lime-flash text-lime-ink transition duration-200 active:scale-[0.97]',
            'hover:bg-lime-soft shadow-sm',
            'disabled:cursor-not-allowed disabled:opacity-35',
          )}
        >
          {isUrl ? m.form.open : m.form.search}
          <Forward className={clsx('size-4 transition-transform duration-200', forwardNudge)} />
        </button>
      )}
    </form>
  )
}
