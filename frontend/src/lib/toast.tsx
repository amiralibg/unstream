import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react'
import clsx from 'clsx'
import { isDesktop } from './desktop'
import { useMessages } from './i18n'

export type ToastKind = 'success' | 'error' | 'info'

export interface ToastAction {
  label: string
  onClick: () => void
}

interface Toast {
  id: number
  message: string
  kind: ToastKind
  action?: ToastAction
  leaving?: boolean
}

interface ToastContextValue {
  push: (message: string, kind?: ToastKind, action?: ToastAction) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

const KIND_ICON = {
  success: (
    <CircleCheck
      className="size-4 shrink-0"
      style={{ color: 'var(--signal, var(--color-lime-flash))' }}
    />
  ),
  error: <CircleAlert className="size-4 shrink-0 text-danger" />,
  info: <Info className="size-4 shrink-0 text-ink-300" />,
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(1)
  const m = useMessages()

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)))
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 200)
  }, [])

  const push = useCallback(
    (message: string, kind: ToastKind = 'info', action?: ToastAction) => {
      const id = nextId.current++
      setToasts((prev) => [...prev.slice(-2), { id, message, kind, action }])
      // Actionable toasts (like "new version") wait for the user.
      if (!action) setTimeout(() => dismiss(id), 4500)
    },
    [dismiss],
  )

  const contextValue = useMemo(() => ({ push }), [push])

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      {/* Full-bleed on phones (a 20rem card floating in a 24rem viewport reads
          as a misplaced desktop element), a corner card from sm up. The dock
          FAB shares the bottom edge on mobile, so the stack lifts above it
          via --dock-lift, which DownloadsDock sets while it has jobs; from sm
          up the dock sits in the opposite corner and the lift is dropped. */}
      <div
        aria-live="polite"
        className={clsx(
          'pointer-events-none fixed inset-x-3 bottom-[calc(0.75rem+var(--safe-bottom)+var(--dock-lift,0px))] z-60 flex flex-col gap-2 sm:inset-x-auto sm:start-5 sm:w-80',
          // Clear of the player, whose song name sits in this same corner.
          isDesktop() ? 'sm:bottom-28' : 'sm:bottom-[calc(1.25rem+var(--safe-bottom))]',
        )}
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={clsx(
              'pointer-events-auto flex items-center gap-2.5 rounded-panel border bg-ink-900/92 px-4 py-3 text-mini text-ink-100 shadow-[0_16px_42px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.1)] backdrop-blur-xl transition-all duration-200',
              toast.kind === 'success'
                ? 'border-[color:var(--signal,var(--color-lime-flash))]/35'
                : toast.kind === 'error'
                  ? 'border-danger/40'
                  : 'border-fg/[0.12]',
              toast.leaving ? 'translate-y-1 scale-[0.97] opacity-0' : 'animate-toast-in',
            )}
          >
            {KIND_ICON[toast.kind]}
            <span className="min-w-0 flex-1" dir="auto">
              {toast.message}
            </span>
            {toast.action && (
              <button
                onClick={() => {
                  dismiss(toast.id)
                  toast.action!.onClick()
                }}
                className="tap-target shrink-0 rounded-ctl px-1.5 py-0.5 font-medium text-lime-flash transition hover:text-lime-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime-flash"
              >
                {toast.action.label}
              </button>
            )}
            <button
              onClick={() => dismiss(toast.id)}
              aria-label={m.notify.close}
              className="tap-target grid size-5 shrink-0 place-items-center rounded text-ink-400 transition hover:text-ink-100"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>')
  return ctx
}
