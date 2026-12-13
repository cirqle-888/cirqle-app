/**
 * Web Push sender (VAPID). Fire-and-forget from createNotification so a
 * device that's closed the tab still gets the alert.
 *
 * Fully optional / graceful: if VAPID env isn't set, migration 021 isn't
 * applied, or a subscription is stale (410/404), it degrades to a no-op and
 * prunes dead endpoints. Free — no paid service.
 */

import 'server-only'
import webpush from 'web-push'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendNativePush } from './native-send'
import { HIGH_PRIORITY, type AlertKind } from '@/lib/notifications/alert-kinds'
import { inQuietHours } from '@/lib/notifications/quiet-hours'

let configured: boolean | null = null
function ensureConfigured(): boolean {
  if (configured !== null) return configured
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const priv = process.env.VAPID_PRIVATE_KEY
  const subject = process.env.VAPID_SUBJECT || 'mailto:farooq@cirqle.work'
  if (!pub || !priv) { configured = false; return false }
  try {
    webpush.setVapidDetails(subject, pub, priv)
    configured = true
  } catch { configured = false }
  return configured
}

export interface PushPayload {
  title: string
  body?: string
  url?: string
  tag?: string
  /** An admin marked it urgent: it stays on screen and uses the loud phone channel. */
  urgent?: boolean
  /** Which tone and channel it gets (lib/notifications/alert-kinds). Defaults to message, or urgent. */
  kind?: AlertKind
  /** A chat message: the notification gets Reply and Mark as read buttons for this chat. */
  conversationId?: string
  /**
   * The picture shown with it, as a path on this app (lib/push/icon.ts): the
   * sender or the room, with the Cirqle mark in the corner. Without one the
   * plain app icon shows.
   */
  icon?: string
}

/** The kind a payload is, with `urgent` kept as a shorthand for the older callers. */
export const payloadKind = (p: Pick<PushPayload, 'urgent' | 'kind'>): AlertKind => p.kind ?? (p.urgent ? 'urgent' : 'message')

/** Longest title and body a browser push carries. */
export const PUSH_TITLE_MAX = 120
export const PUSH_BODY_MAX = 300

/** Cut to `max` characters, ending in "…" when something was cut. Never splits a surrogate pair. */
export function clipPushText(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

/**
 * The JSON a browser push carries. Pure.
 *
 * A push service rejects a payload over about 4 KB (413), and that used to be
 * dropped without a word — a long chat message or a pasted brief simply never
 * rang. Title and body are clipped so the whole payload stays well inside it;
 * the full text is in the app, one tap away.
 */
export function buildBrowserPushBody(payload: PushPayload): string {
  return JSON.stringify({
    title: clipPushText(payload.title, PUSH_TITLE_MAX),
    body: clipPushText(payload.body ?? '', PUSH_BODY_MAX),
    url: payload.url ?? '/dashboard',
    tag: payload.tag,
    kind: payloadKind(payload),
    urgent: HIGH_PRIORITY.has(payloadKind(payload)),
    conversationId: payload.conversationId ?? null,
    // Left out entirely when there is none, so the phone falls back to the app icon.
    ...(payload.icon ? { icon: payload.icon } : {}),
  })
}

/**
 * Send a push to every registered device of one employee — browsers (Web Push)
 * and the phone apps (Firebase). Never throws.
 *
 * The name is historical: every caller that alerts a person goes through here,
 * so the phone apps are reached from the same single place.
 */
export async function sendWebPush(employeeId: string, payload: PushPayload): Promise<void> {
  // A plain message at night stays in the app; mentions, urgent and reminders still ring.
  if (payloadKind(payload) === 'message' && inQuietHours()) return
  // Someone archived (or switched off) keeps their devices registered, and a push needs
  // no session: never send them anything, whatever path the alert came from.
  if (!(await isActiveEmployee(employeeId))) return
  await Promise.all([sendBrowserPush(employeeId, payload), sendNativePush(employeeId, payload)])
}

/** Whether this person is still an active, unarchived employee. False when unsure (fails closed). */
async function isActiveEmployee(employeeId: string): Promise<boolean> {
  try {
    const { data } = await createAdminClient()
      .from('employees').select('is_active, is_archived').eq('id', employeeId).maybeSingle()
    return !!data && data.is_active === true && data.is_archived !== true
  } catch { return false }
}

async function sendBrowserPush(employeeId: string, payload: PushPayload): Promise<void> {
  if (!ensureConfigured()) return
  try {
    const admin = createAdminClient()
    const { data: subs, error } = await admin
      .from('push_subscriptions')
      .select('id, endpoint, p256dh, auth')
      .eq('employee_id', employeeId)
    if (error || !subs?.length) return

    const body = buildBrowserPushBody(payload)

    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          body,
          // High urgency: the phone is woken for it instead of batching it for later
          // (Android Doze, iOS low-power). Kept for a day if the phone is off.
          { urgency: 'high', TTL: 24 * 60 * 60 },
        )
        // Awaited: a Supabase query that is not awaited is never sent at all.
        await admin.from('push_subscriptions').update({ last_used_at: new Date().toISOString() }).eq('id', s.id)
      } catch (err: unknown) {
        // 404/410 = subscription expired/unsubscribed → prune it.
        const status = (err as { statusCode?: number })?.statusCode
        if (status === 404 || status === 410) {
          await admin.from('push_subscriptions').delete().eq('id', s.id)
        } else {
          // Anything else (413 too large, 429, 5xx, a network error) used to
          // vanish. Status only — never the payload or the endpoint, which
          // identifies a person's device.
          console.warn(`[push] web push failed: ${status ?? 'no status (network or VAPID error)'}`)
        }
      }
    }))
  } catch { /* push is best-effort */ }
}
