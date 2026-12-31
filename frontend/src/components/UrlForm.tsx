import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ClipboardPaste, Link2, Search, X } from 'lucide-react'
import clsx from 'clsx'
import { isCatalogUrl } from '../lib/api'
import { useDirectional, useLocale, useMessages } from '../lib/i18n'
import { SPRING_SNAPPY } from '../lib/motion'
import './record.css'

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
        'relative flex items-center gap-2 rounded-full bg-ink-900 p-2 ps-5 ring-1 ring-fg/[0.12]',
        'shadow-[0_8px_24px_color-mix(in_oklab,var(--color-shade)_14%,transparent)]',
        'transition-shadow duration-200 focus-within:ring-2 focus-within:ring-fg/[0.35]',
        className,
      )}
      onSubmit={(e) => {
        e.preventDefault()
        if (input.trim() && !loading) onSubmit(input.trim())
        else inputEl.current?.focus()
      }}
    >
      {pulsing && (
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-px animate-focus-pulse rounded-full"
        />
      )}

      {/* Leading icon or live detected platform badge */}
      <AnimatePresence mode="wait" initial={false}>
        {loading ? (
          <motion.span
            key="record"
            initial={reduced ? false : { opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.6 }}
            transition={SPRING_SNAPPY}
            className="-ms-0.5 shrink-0"
          >
            <span className="record-mini" />
          </motion.span>
        ) : source ? (
          <motion.span
            key={source.name}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.85, x: -4 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
            transition={SPRING_SNAPPY}
            dir="ltr"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-fg/[0.07] px-2.5 py-1 text-micro font-semibold text-ink-100"
          >
            <span className="size-1.5 rounded-full" style={{ background: source.color }} />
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
          'min-w-0 flex-1 bg-transparent text-body text-ink-100 placeholder:text-ink-400 focus:outline-none',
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
          className="tap-target grid size-8 shrink-0 place-items-center rounded-full text-ink-400 transition hover:bg-fg/[0.08] hover:text-ink-100 active:scale-90"
        >
          <ClipboardPaste className="size-3.5" />
        </button>
      )}

      {loading ? (
        <div className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-fg/[0.06] pe-1.5 ps-4 text-mini font-medium text-ink-200">
          <span role="status">{isUrl ? m.form.opening : m.form.searching}</span>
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
          className={clsx(
            'group flex h-10 shrink-0 items-center gap-1.5 rounded-full px-5 text-mini font-semibold max-sm:w-10 max-sm:px-0 justify-center',
            'bg-lime-flash text-lime-ink transition duration-200 active:scale-[0.97]',
            'hover:bg-lime-soft',
          )}
        >
          <span className="max-sm:sr-only">{isUrl ? m.form.open : m.form.search}</span>
          <Forward className={clsx('size-4 transition-transform duration-200', forwardNudge)} />
        </button>
      )}
    </form>
  )
}
