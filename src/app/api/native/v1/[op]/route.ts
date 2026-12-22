import { NextResponse } from 'next/server'
import {
  getChangesSince, getChatFeed, getMessages, listConversations, markRead, sendMessage,
} from '@/app/(dashboard)/dashboard/chat/actions'
import { saveNativePushToken } from '@/lib/push/native-actions'
import { isFeedCursor } from '@/lib/chat/change-feed'
import { loadCurrentUser } from '@/lib/permissions/check'

/**
 * The native phone app's door to chat (native-app/, React Native).
 *
 * A native app has no pages and cannot call server actions, so each thing it
 * needs is a plain request here. Every one runs the SAME function the website
 * runs (same sign-in check, chat access, membership, "cleared for me"), so the
 * rules cannot drift apart.
 *
 * WHO IS ASKING: the app signs in with Supabase Auth itself and sends its
 * access token as `Authorization: Bearer` (lib/supabase/native-bearer). The
 * server never renews the app's session; the app does that itself. A missing
 * or expired one is a 401 and the app renews and asks again. (App 0.1 sent
 * the token inside a browser's session cookie; that still works.)
 *
 * `x-cirqle-native: 1` is required on every call. Another website cannot send
 * a custom header without a CORS preflight, which this route never answers.
 */
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NO_STORE = { 'Cache-Control': 'private, no-store' }
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE })
const bad = (error = 'Bad request.') => json({ ok: false, error }, 400)
const isStamp = (v: string) => v.length <= 40 && !Number.isNaN(Date.parse(v))

type Ctx = { params: Promise<{ op: string }> }

export async function GET(req: Request, ctx: Ctx) {
  if (req.headers.get('x-cirqle-native') !== '1') return bad()
  const { op } = await ctx.params
  const url = new URL(req.url)

  if (op === 'me') {
    // A failed lookup is not "signed out": the app would drop to its sign-in screen.
    const me = await loadCurrentUser().catch(() => undefined)
    if (me === undefined) return json({ ok: false, error: 'The server had a problem.' }, 503)
    if (!me) return json({ ok: false, error: 'Signed out.' }, 401)
    return json({ ok: true, data: { employeeId: me.employeeId, cqid: me.cqid } })
  }

  // Everything that changed for me in every chat, from a position on.
  if (op === 'sync') {
    const after = url.searchParams.get('after')
    if (after !== null && !isFeedCursor(after)) return bad('Bad sync position.')
    return json(await getChatFeed(after))
  }

  if (op === 'conversations') return json(await listConversations())

  if (op === 'messages') {
    const conversationId = url.searchParams.get('c') ?? ''
    if (!UUID.test(conversationId)) return bad('Which chat?')
    const since = url.searchParams.get('since')
    if (since !== null) {
      if (!isStamp(since)) return bad()
      return json(await getChangesSince(conversationId, since))
    }
    const before = url.searchParams.get('before')
    if (before !== null && !isStamp(before)) return bad()
    return json(await getMessages(conversationId, before, { opening: url.searchParams.get('opening') === '1' }))
  }

  return json({ ok: false, error: 'Not found.' }, 404)
}

export async function POST(req: Request, ctx: Ctx) {
  if (req.headers.get('x-cirqle-native') !== '1') return bad()
  const { op } = await ctx.params
  const input = await req.json().catch(() => null) as Record<string, unknown> | null
  if (!input || typeof input !== 'object') return bad()
  const str = (k: string) => (typeof input[k] === 'string' ? input[k] as string : '')
  const optId = (k: string) => (UUID.test(str(k)) ? str(k) : null)

  if (op === 'send') {
    const conversationId = str('conversationId')
    const body = str('body')
    if (!UUID.test(conversationId)) return bad('Which chat?')
    if (!body.trim() || body.length > 20000) return bad('Nothing to send.')
    // clientId: the id the phone gave the message. A retry after a lost
    // connection sends it again, and it is stored once.
    return json(await sendMessage(conversationId, body, {
      clientId: optId('clientId'), replyToId: optId('replyToId'), parentId: optId('parentId'),
    }))
  }

  if (op === 'read') {
    const conversationId = str('conversationId')
    if (!UUID.test(conversationId)) return bad('Which chat?')
    return json(await markRead(conversationId))
  }

  if (op === 'push-token') {
    const platform = str('platform')
    if (platform !== 'android' && platform !== 'ios') return bad()
    return json(await saveNativePushToken({ token: str('token'), platform, userAgent: str('userAgent') || undefined }))
  }

  return json({ ok: false, error: 'Not found.' }, 404)
}
