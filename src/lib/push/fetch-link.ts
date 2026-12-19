/**
 * The short-lived link a chat push carries, so the phone app can fetch that
 * chat's newest messages while it is closed (mobile/native/android/java/
 * CirqleMessagingService.java → /api/chat/push-fetch).
 *
 * WHY NOT THE SIGN-IN COOKIES: a closed app's background service could send
 * them, but the server would renew the session in its answer, and a renewal
 * the WebView never saw signs the person out the next time it opens. The
 * link proves itself instead: one person, one chat, for FETCH_LINK_MINUTES,
 * signed with a key only the server has. It shows no more than the push it
 * travels in already says about that chat, and only for a short while.
 *
 * Pure apart from the key, which tests pass in.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

/** How long a link works: a phone in deep sleep can get its push some minutes late. */
export const FETCH_LINK_MINUTES = 30

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The signing key, made from the service key with a purpose of its own. Null when the server has none. */
export function fetchLinkKey(): Buffer | null {
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY
  return base ? createHmac('sha256', base).update('cirqle:push-fetch:v1').digest() : null
}

const sign = (key: Buffer, e: string, c: string, x: string) =>
  createHmac('sha256', key).update(`${e}.${c}.${x}`).digest('base64url')

/** The link's query (e, c, x, s) for this person and chat. */
export function makeFetchQuery(key: Buffer, employeeId: string, conversationId: string, now: number = Date.now()): string {
  const x = String(Math.floor(now / 1000) + FETCH_LINK_MINUTES * 60)
  const q = new URLSearchParams({ e: employeeId, c: conversationId, x, s: sign(key, employeeId, conversationId, x) })
  return q.toString()
}

/** Who and which chat a link is for, or null when it is not one of ours or has run out. */
export function readFetchQuery(key: Buffer, params: URLSearchParams, now: number = Date.now()): { employeeId: string; conversationId: string } | null {
  const e = params.get('e') ?? ''
  const c = params.get('c') ?? ''
  const x = params.get('x') ?? ''
  const s = params.get('s') ?? ''
  if (!UUID.test(e) || !UUID.test(c) || !/^\d{1,12}$/.test(x) || !s) return null
  if (Number(x) * 1000 < now) return null
  if (Number(x) * 1000 > now + (FETCH_LINK_MINUTES + 5) * 60_000) return null
  const want = Buffer.from(sign(key, e, c, x))
  const got = Buffer.from(s)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  return { employeeId: e, conversationId: c }
}
