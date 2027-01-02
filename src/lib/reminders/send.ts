/**
 * Pending-work reminders — sending one.
 *
 * Every side effect comes in through `deps`, so the whole decision is tested
 * without a database or a push service (send.test.ts). The real ones are in
 * send-run.ts.
 *
 * Two channels, both inside Cirqle:
 *   notify — a notification on the person's bell, pushed to their phone and
 *            browser.
 *   chat   — a message from "System" in the direct chat between the sender
 *            and the person, pushed like any chat message.
 * Nothing here sends to WhatsApp: the WhatsApp listener only listens.
 *
 * A person with nothing pending is never messaged.
 */
import {
  cleanNote, hasPending, needsAttentionToday, pendingHeadline, reminderNotification, reminderText,
  type PersonPending, type ReminderChannel,
} from './pending'

export const MY_WORK_PATH = '/dashboard/my-work'

export interface ReminderSender { employeeId: string; cqid: string }

export interface ReminderDeps {
  /** Files the notification and pushes it. `duplicate` = this exact reminder (same key) was already filed. */
  notify: (input: {
    employeeId: string; title: string; message: string; link: string; sourceKey: string | null
  }) => Promise<{ ok: boolean; duplicate?: boolean; error?: string }>
  /** The direct chat between the signed-in sender and this person, made if there is none. */
  openDm: (otherEmployeeId: string) => Promise<{ ok: true; conversationId: string } | { ok: false; error: string }>
  /** Posts the reminder in that chat as a system message. `muted` = the person silenced this chat. */
  postToDm: (input: {
    conversationId: string; body: string; to: string; sentBy: string
  }) => Promise<{ ok: boolean; muted?: boolean; error?: string }>
  push: (employeeId: string, payload: { title: string; body: string; url: string; tag: string }) => Promise<void>
  now: () => string
}

export type SendOutcome =
  | { result: 'sent'; channel: ReminderChannel; at: string; headline: string }
  | { result: 'skipped'; reason: 'nothing-pending' | 'already-reminded' }
  | { result: 'failed'; error: string }

export interface SendOptions {
  channel: ReminderChannel
  /** A line from whoever sends it. */
  note?: string | null
  /** Who pressed Send. Null for the automatic run, which can only notify. */
  sender: ReminderSender | null
  /** Set by the automatic run so the same morning's reminder is filed once. */
  sourceKey?: string | null
  /** "https://app.cirqle.work" — for the link in a chat message. */
  appUrl?: string | null
}

/** The chat message, whole: what the person reads, and what the preview shows before it is sent. */
export function chatReminderBody(p: PersonPending, o: { note?: string | null; appUrl?: string | null; senderCqid: string }): string {
  const base = (o.appUrl ?? '').replace(/\/$/, '')
  return [
    reminderText(p, { style: 'plain', note: o.note, link: base ? `${base}${MY_WORK_PATH}` : null }),
    '',
    `Sent by ${o.senderCqid} from Reminders.`,
  ].join('\n')
}

export async function sendReminder(p: PersonPending, o: SendOptions, deps: ReminderDeps): Promise<SendOutcome> {
  if (!hasPending(p)) return { result: 'skipped', reason: 'nothing-pending' }
  const headline = pendingHeadline(p.counts)
  const note = cleanNote(o.note)

  if (o.channel === 'notify') {
    const n = reminderNotification(p, note)
    const filed = await deps.notify({
      employeeId: p.employeeId, title: n.title, message: n.message, link: MY_WORK_PATH, sourceKey: o.sourceKey ?? null,
    })
    if (filed.duplicate) return { result: 'skipped', reason: 'already-reminded' }
    if (!filed.ok) return { result: 'failed', error: filed.error || 'The notification could not be saved.' }
    return { result: 'sent', channel: 'notify', at: deps.now(), headline }
  }

  if (!o.sender) return { result: 'failed', error: 'A chat message needs someone to send it.' }
  if (o.sender.employeeId === p.employeeId) {
    return { result: 'failed', error: 'You cannot send yourself a chat message. Use Notification instead.' }
  }
  const dm = await deps.openDm(p.employeeId)
  if (!dm.ok) return { result: 'failed', error: dm.error }
  const body = chatReminderBody(p, { note, appUrl: o.appUrl, senderCqid: o.sender.cqid })
  const posted = await deps.postToDm({ conversationId: dm.conversationId, body, to: p.employeeId, sentBy: o.sender.employeeId })
  if (!posted.ok) return { result: 'failed', error: posted.error || 'The chat message could not be posted.' }
  if (!posted.muted) {
    await deps.push(p.employeeId, {
      title: `Pending work reminder · ${o.sender.cqid}`,
      body: headline,
      url: `/dashboard/chat?c=${dm.conversationId}`,
      tag: `msg:${dm.conversationId}`,
    }).catch(() => {})
  }
  return { result: 'sent', channel: 'chat', at: deps.now(), headline }
}

// ── The automatic morning run ────────────────────────────────────────────────

/**
 * company_settings key. On unless an admin has switched it off: with no row
 * (never set) everyone with late, due or waiting work hears about it each
 * morning. 'on' is on; 'off' or any other saved value is off.
 */
export const DAILY_KEY = 'pending_reminders_daily'
export const dailyOn = (value: string | null | undefined): boolean => value == null || value === '' || value === 'on'

const DAILY_BATCH = 5

export interface DailySummary { people: number; sent: number; skipped: number; failed: number; errors: string[] }

/**
 * One notification each to everyone who has late or due work, or someone
 * waiting on their answer. Work that is only due later does not raise a
 * daily nudge: a reminder every morning about next week is how reminders
 * come to be ignored.
 */
export async function sendDailyReminders(people: readonly PersonPending[], today: string, deps: ReminderDeps): Promise<DailySummary> {
  const out: DailySummary = { people: people.length, sent: 0, skipped: 0, failed: 0, errors: [] }
  const due = people.filter(needsAttentionToday)
  out.skipped = people.length - due.length
  // A few at a time: each send waits (briefly) on the push services.
  for (let i = 0; i < due.length; i += DAILY_BATCH) {
    const batch = due.slice(i, i + DAILY_BATCH)
    const results = await Promise.all(batch.map(p =>
      sendReminder(p, { channel: 'notify', sender: null, sourceKey: `daily:${today}` }, deps)
        .catch((err): SendOutcome => ({ result: 'failed', error: err instanceof Error ? err.message : 'failed' }))))
    results.forEach((r, n) => {
      if (r.result === 'sent') out.sent++
      else if (r.result === 'skipped') out.skipped++
      else { out.failed++; if (out.errors.length < 3) out.errors.push(`${batch[n].cqid}: ${r.error}`.slice(0, 160)) }
    })
  }
  return out
}
