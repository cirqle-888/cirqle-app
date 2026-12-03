/**
 * Reminder words, pure: the message body a reminder is posted as, the push
 * title, and the preset times the dialog offers. Shared by the server
 * (lib/chat/reminders.ts) and the dialog; tested in reminder-text.test.ts.
 */

export const REMINDER_TITLE_MAX = 500
export const REMINDER_NOTE_MAX = 4000

/** The text of the chat message a reminder is posted as. */
export function reminderBody(title: string, note?: string | null, forHandles: readonly string[] = []): string {
  const t = `⏰ Reminder: ${title.trim()}`
  const n = (note ?? '').trim()
  const who = forHandles.length ? `For ${forHandles.map(h => `@${h}`).join(' ')}` : ''
  return [t, n, who].filter(Boolean).join('\n')
}

/** The push notification for a reminder: it names the room so a phone's lock screen says where. */
export function reminderPush(title: string, room: string | null): { title: string; body: string } {
  return { title: room ? `⏰ Reminder · ${room}` : '⏰ Reminder', body: title.trim() }
}

/** Checks the dialog and the server both make. */
export function validateReminder(input: { title: string; note?: string | null; remindAt: string | null }, now = Date.now()):
  { ok: true; title: string; note: string | null; at: number | null } | { ok: false; error: string } {
  const title = (input.title || '').trim()
  if (!title) return { ok: false, error: 'Say what the reminder is for.' }
  if (title.length > REMINDER_TITLE_MAX) return { ok: false, error: `Keep the reminder under ${REMINDER_TITLE_MAX} characters.` }
  const note = (input.note ?? '').trim() || null
  if (note && note.length > REMINDER_NOTE_MAX) return { ok: false, error: 'The note is too long.' }
  if (input.remindAt === null) return { ok: true, title, note, at: null }
  const at = new Date(input.remindAt).getTime()
  if (!Number.isFinite(at)) return { ok: false, error: 'Pick a date and time.' }
  if (at < now - 60_000) return { ok: false, error: 'That time has passed. Pick a later one, or send it now.' }
  if (at > now + 366 * 86_400_000) return { ok: false, error: 'Pick a time within the next year.' }
  return { ok: true, title, note, at }
}

/** Quick picks for when a reminder should go off. */
export function reminderPresets(now: Date): [label: string, at: Date][] {
  const inAnHour = new Date(now.getTime() + 3_600_000)
  const today6 = new Date(now); today6.setHours(18, 0, 0, 0)
  const tomorrow9 = new Date(now); tomorrow9.setDate(now.getDate() + 1); tomorrow9.setHours(9, 0, 0, 0)
  const out: [string, Date][] = [['In 1 hour', inAnHour]]
  if (today6.getTime() > now.getTime() + 15 * 60_000) out.push(['Today 6:00 pm', today6])
  out.push(['Tomorrow 9:00 am', tomorrow9])
  return out
}

/** "Post on Instagram: Diwali reel" — a reminder for a planned social post, the morning of its day. */
export function postReminder(item: { title: string | null; platforms?: string[] | null; scheduledDate: string }, hour = 9): { title: string; remindAt: Date } {
  const where = (item.platforms ?? []).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(', ')
  const title = `Post ${where ? `on ${where}` : 'today'}: ${(item.title ?? '').trim() || 'planned post'}`
  const [y, m, d] = item.scheduledDate.split('-').map(Number)
  const remindAt = new Date(y, (m || 1) - 1, d || 1, hour, 0, 0, 0)
  return { title, remindAt }
}
