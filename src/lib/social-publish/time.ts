/**
 * Publishing times in the CLIENT's timezone.
 *
 * A post is stored as one UTC instant plus the IANA zone it was chosen in
 * (Asia/Kolkata, Asia/Dubai …), so "7:30 PM" means 7:30 PM where the client's
 * audience is, whatever zone the person scheduling is in. Pure: the clock is
 * always passed in, so tests run on a fake one.
 */

export const DEFAULT_TIMEZONE = 'Asia/Kolkata'
/** Matches the existing composer rule: at least five minutes ahead. */
export const LEAD_MINUTES = 5
/** The evening slot used when a client has no posting slots or best times. */
export const FALLBACK_EVENING = '19:30'

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (!tz) return false
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true } catch { return false }
}

interface Parts { year: number; month: number; day: number; hour: number; minute: number; weekday: number }

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

export function zonedParts(instant: Date, tz: string): Parts {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  })
  const p: Record<string, string> = {}
  for (const x of f.formatToParts(instant)) p[x.type] = x.value
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour % 24, minute: +p.minute, weekday: WEEKDAYS[p.weekday] ?? 0,
  }
}

/** The zone's offset from UTC at this instant, in minutes (IST = +330). */
function offsetMinutes(instant: Date, tz: string): number {
  const p = zonedParts(instant, tz)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  return Math.round((asUtc - Math.floor(instant.getTime() / 60000) * 60000) / 60000)
}

/**
 * The UTC instant of a wall-clock date and time in a zone. Handles zones with
 * daylight saving by re-checking the offset at the candidate instant.
 */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const guess = Date.UTC(y, m - 1, d, hh, mm)
  let off = offsetMinutes(new Date(guess), tz)
  let at = guess - off * 60000
  const off2 = offsetMinutes(new Date(at), tz)
  if (off2 !== off) { off = off2; at = guess - off * 60000 }
  return new Date(at)
}

export function localDate(instant: Date, tz: string): string {
  const p = zonedParts(instant, tz)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return t.toISOString().slice(0, 10)
}

/** Short zone name for display: IST, GST, or the offset. */
export function zoneAbbrev(tz: string, at: Date): string {
  if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') return 'IST'
  if (tz === 'Asia/Dubai' || tz === 'Asia/Muscat') return 'GST'
  const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })
    .formatToParts(at).find(p => p.type === 'timeZoneName')?.value
  return name ?? tz
}

/** "Today 7:30 PM IST", "Tomorrow 9:00 AM GST", "Fri 27 Dec 7:30 PM IST". */
export function formatWhen(instant: Date, tz: string, now: Date): string {
  const p = zonedParts(instant, tz)
  const today = localDate(now, tz)
  const day = localDate(instant, tz)
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12
  const clock = `${h12}:${String(p.minute).padStart(2, '0')} ${p.hour < 12 ? 'AM' : 'PM'}`
  let dayLabel: string
  if (day === today) dayLabel = 'Today'
  else if (day === addDays(today, 1)) dayLabel = 'Tomorrow'
  else {
    dayLabel = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(instant)
  }
  return `${dayLabel} ${clock} ${zoneAbbrev(tz, instant)}`
}

export interface SlotInput { weekday: number; time: string; active?: boolean }
export interface BestTimeInput { weekday: number; time: string }

export type SuggestionKey = 'planned' | 'next_slot' | 'tonight' | 'tomorrow'
export interface TimeChoice {
  key: SuggestionKey
  label: string
  /** "Planned", "Best time" (only with the client's own data) or "Suggested". */
  basis: 'Planned' | 'Best time' | 'Suggested' | 'Slot'
  at: string
  display: string
}

export interface SuggestInput {
  now: Date
  tz: string
  plannedDate?: string | null
  plannedTime?: string | null
  slots?: SlotInput[]
  bestTimes?: BestTimeInput[]
  /** An offer's last day (local date). Nothing after it is offered. */
  expiresOn?: string | null
}

function hhmm(t: string): string { return t.slice(0, 5) }

export function suggestTimes(input: SuggestInput): TimeChoice[] {
  const { now, tz } = input
  const earliest = now.getTime() + LEAD_MINUTES * 60000
  const out: TimeChoice[] = []
  const seen = new Set<number>()
  const okAt = (at: Date) => {
    if (at.getTime() < earliest) return false
    if (input.expiresOn && localDate(at, tz) > input.expiresOn) return false
    return true
  }
  const push = (key: SuggestionKey, label: string, basis: TimeChoice['basis'], at: Date) => {
    if (!okAt(at) || seen.has(at.getTime())) return
    seen.add(at.getTime())
    out.push({ key, label, basis, at: at.toISOString(), display: formatWhen(at, tz, now) })
  }

  if (input.plannedDate) {
    push('planned', 'Planned time', 'Planned', zonedToUtc(input.plannedDate, hhmm(input.plannedTime || FALLBACK_EVENING), tz))
  }

  const today = localDate(now, tz)
  const slots = (input.slots ?? []).filter(s => s.active !== false)
  const best = input.bestTimes ?? []
  const pool = slots.length ? slots.map(s => ({ ...s, basis: 'Slot' as const })) : best.map(b => ({ ...b, basis: 'Best time' as const }))
  if (pool.length) {
    outer: for (let i = 0; i < 8; i++) {
      const date = addDays(today, i)
      const wd = new Date(`${date}T00:00:00Z`).getUTCDay()
      const todays = pool.filter(s => s.weekday === wd).sort((a, b) => a.time.localeCompare(b.time))
      for (const s of todays) {
        const at = zonedToUtc(date, hhmm(s.time), tz)
        if (okAt(at)) { push('next_slot', 'Next available', s.basis, at); break outer }
      }
    }
  }

  push('tonight', 'Tonight', 'Suggested', zonedToUtc(today, FALLBACK_EVENING, tz))
  push('tomorrow', 'Tomorrow', 'Suggested', zonedToUtc(addDays(today, 1), FALLBACK_EVENING, tz))
  return out
}

export type WhenProblem = 'invalid' | 'too_soon' | 'expired' | 'too_far'

/** Why a chosen instant cannot be scheduled, or null. */
export function checkWhen(atIso: string, now: Date, opts?: { tz?: string; expiresOn?: string | null }): WhenProblem | null {
  const at = new Date(atIso)
  if (Number.isNaN(at.getTime())) return 'invalid'
  if (at.getTime() < now.getTime() + LEAD_MINUTES * 60000) return 'too_soon'
  if (opts?.expiresOn && localDate(at, opts.tz ?? DEFAULT_TIMEZONE) > opts.expiresOn) return 'expired'
  if (at.getTime() > now.getTime() + 75 * 86400000) return 'too_far'
  return null
}

export const WHEN_PROBLEM_TEXT: Record<WhenProblem, string> = {
  invalid: 'Pick a valid date and time.',
  too_soon: `Pick a time at least ${LEAD_MINUTES} minutes from now, or use Publish now.`,
  expired: 'The offer in this design ends before that time. Pick an earlier time or update the design.',
  too_far: 'That is more than 75 days ahead. Pick a nearer date.',
}

/** The client's zone: their saved preset, else their country, else India. */
export function timezoneForClient(preset: string | null | undefined, country: string | null | undefined): string {
  if (isValidTimeZone(preset)) return preset
  const c = (country ?? '').trim().toLowerCase()
  if (['uae', 'united arab emirates', 'dubai', 'abu dhabi', 'sharjah'].includes(c)) return 'Asia/Dubai'
  if (['oman'].includes(c)) return 'Asia/Muscat'
  if (['saudi arabia', 'ksa', 'qatar', 'kuwait', 'bahrain'].includes(c)) return 'Asia/Riyadh'
  return DEFAULT_TIMEZONE
}
