/** 0:07, 1:32 — a length or a place in a voice note, from seconds. */
export function clockOf(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 14:05 today, "12 Dec" before that. */
export function timeOrDay(iso: string): string {
  const d = new Date(iso); const now = new Date()
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' })
}
export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The chip between two days of a chat. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((start(now) - start(d)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
}
export const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString()

/** A fixed number of bars from however many the recording has: each the loudest of its stretch. */
export function barsFrom(peaks: number[], count: number): number[] {
  if (peaks.length === 0) return new Array<number>(count).fill(0.08)
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * peaks.length) / count)
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / count))
    let top = 0
    for (let j = from; j < to && j < peaks.length; j++) top = Math.max(top, peaks[j] ?? 0)
    out.push(Math.max(0.08, Math.min(1, top)))
  }
  return out
}

/** A microphone level in decibels (0 is the loudest) as a bar height, 0 to 1. Below −50 dB is silence. */
export const levelOf = (db: number | undefined) => (db === undefined || !Number.isFinite(db) ? 0 : Math.max(0, Math.min(1, (db + 50) / 50)))
