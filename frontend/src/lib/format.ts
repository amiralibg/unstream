import type { Messages } from './locales/en'

/** A song's length as m:ss, in the locale's digits. */
export function fmtDuration(durationMs: number, m: Messages): string {
  if (!durationMs || durationMs <= 0) return '--:--'
  const total = Math.round(durationMs / 1000)
  const min = Math.floor(total / 60)
  const sec = String(total % 60).padStart(2, '0')
  return `${m.app.num(min)}:${m.app.num(sec)}`
}
