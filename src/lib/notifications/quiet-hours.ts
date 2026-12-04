/**
 * Quiet hours: a plain chat message at night should not ring phones. It still
 * lands in the app and its badge; only the device push for ordinary messages
 * is held back. Mentions, urgent messages and reminders ring regardless — a
 * person chose to interrupt someone, or asked to be woken.
 *
 * One setting for the whole team (the agency works in one city), read from
 * the environment so a deployment can change it without a release:
 *   CHAT_QUIET_HOURS="21-8"   (start hour to end hour, local time; unset = 21-8; "off" = none)
 *   CHAT_TIMEZONE="Asia/Kolkata"
 */

export interface QuietHours { start: number; end: number }

export const DEFAULT_QUIET: QuietHours = { start: 21, end: 8 }
export const DEFAULT_TIMEZONE = 'Asia/Kolkata'

/** "21-8" → { start: 21, end: 8 }; anything unreadable → the default; "off" → null. */
export function parseQuietHours(value: string | undefined | null): QuietHours | null {
  if (!value) return DEFAULT_QUIET
  const v = value.trim().toLowerCase()
  if (v === 'off' || v === 'none' || v === '0') return null
  const m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(v)
  if (!m) return DEFAULT_QUIET
  const start = Number(m[1]), end = Number(m[2])
  if (start > 23 || end > 23 || start === end) return DEFAULT_QUIET
  return { start, end }
}

/** The hour of the day (0–23) in a time zone. */
export function hourIn(date: Date, timeZone: string): number {
  try {
    const h = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone }).format(date)
    return Number(h) % 24
  } catch { return date.getHours() }
}

/** Is this hour inside the window? A window may cross midnight (21 → 8). */
export function hourInQuiet(hour: number, quiet: QuietHours): boolean {
  return quiet.start < quiet.end ? hour >= quiet.start && hour < quiet.end : hour >= quiet.start || hour < quiet.end
}

/** Server side: now, with the deployment's setting. */
export function inQuietHours(now = new Date(), env: NodeJS.ProcessEnv = process.env): boolean {
  const quiet = parseQuietHours(env.CHAT_QUIET_HOURS)
  if (!quiet) return false
  return hourInQuiet(hourIn(now, env.CHAT_TIMEZONE || DEFAULT_TIMEZONE), quiet)
}

/** When quiet hours next end, from now: the morning to offer "send at". */
export function nextQuietEnd(now = new Date(), quiet: QuietHours = DEFAULT_QUIET): Date {
  const d = new Date(now)
  d.setHours(quiet.end, 0, 0, 0)
  if (d.getTime() <= now.getTime() + 60_000) d.setDate(d.getDate() + 1)
  return d
}

/** 8 → "8 am", 0 → "12 am", 13 → "1 pm": how the end of quiet hours is said. */
export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'am' : 'pm'}`
}
