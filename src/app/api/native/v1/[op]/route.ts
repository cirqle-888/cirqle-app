import { NextResponse } from 'next/server'
import {
  createAttachmentUploadUrl, deleteMessage, editMessage, getAttachmentUrl, getChangesSince, getChatFeed, getMessage,
  getMessages, listConversations, markDelivered, markRead, markVoicePlayed, sendFileMessage, sendMessage,
  sendVoiceMessage, toggleReaction,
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

  // One message, read again: after a reaction, which the database does not announce.
  if (op === 'message') {
    const id = url.searchParams.get('id') ?? ''
    if (!UUID.test(id)) return bad('Which message?')
    return json(await getMessage(id))
  }

  // A fresh link to a picture, file or voice note whose old link has run out.
  if (op === 'attachment-url') {
    const id = url.searchParams.get('id') ?? ''
    if (!UUID.test(id)) return bad('Which file?')
    return json(await getAttachmentUrl(id, { download: url.searchParams.get('download') === '1' }))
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
  const num = (k: string) => (typeof input[k] === 'number' && Number.isFinite(input[k]) ? input[k] as number : null)
  // A path the server handed out for an upload: never a web address, never "..".
  const path = (k: string) => (str(k).length <= 400 && !str(k).includes('..') && !/^[a-z]+:\/\//i.test(str(k)) ? str(k) : '')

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

  // Step 1 of sending a file or a voice note: where to upload it.
  if (op === 'upload-url') {
    const conversationId = str('conversationId')
    const sizeBytes = num('sizeBytes')
    if (!UUID.test(conversationId)) return bad('Which chat?')
    if (sizeBytes === null || sizeBytes <= 0) return bad('Empty file.')
    return json(await createAttachmentUploadUrl({ conversationId, fileName: str('fileName').slice(0, 200), sizeBytes }))
  }

  // Step 2, a voice note: the recording is in storage, make the message.
  if (op === 'send-voice') {
    const conversationId = str('conversationId')
    const storagePath = path('storagePath')
    const durationMs = num('durationMs')
    if (!UUID.test(conversationId)) return bad('Which chat?')
    if (!storagePath || durationMs === null) return bad('Nothing to send.')
    const peaks = Array.isArray(input.peaks) ? input.peaks.slice(0, 64).map(p => Number(p) || 0) : []
    return json(await sendVoiceMessage({
      conversationId, storagePath, durationMs, peaks, sizeBytes: num('sizeBytes') ?? 0,
      mimeType: str('mimeType').slice(0, 120) || undefined, replyToId: optId('replyToId'), clientId: optId('clientId'),
    }))
  }

  // Step 2, a picture or any other file.
  if (op === 'send-file') {
    const conversationId = str('conversationId')
    const storagePath = path('storagePath')
    const sizeBytes = num('sizeBytes')
    if (!UUID.test(conversationId)) return bad('Which chat?')
    if (!storagePath || sizeBytes === null || sizeBytes <= 0) return bad('Nothing to send.')
    const side = (k: string) => { const v = num(k); return v !== null && v > 0 && v < 100_000 ? Math.round(v) : null }
    return json(await sendFileMessage({
      conversationId, storagePath, sizeBytes, fileName: str('fileName').slice(0, 200) || 'file',
      mimeType: str('mimeType').slice(0, 120) || null, caption: str('caption').slice(0, 20000) || undefined,
      width: side('width'), height: side('height'), clientId: optId('clientId'),
    }))
  }

  if (op === 'react') {
    const messageId = str('messageId')
    const emoji = str('emoji')
    if (!UUID.test(messageId)) return bad('Which message?')
    if (!emoji || emoji.length > 16) return bad('Which reaction?')
    return json(await toggleReaction(messageId, emoji))
  }

  if (op === 'played') {
    const messageId = str('messageId')
    if (!UUID.test(messageId)) return bad('Which message?')
    return json(await markVoicePlayed(messageId))
  }

  // "It reached this phone": the sender's second tick.
  if (op === 'delivered') {
    const conversationId = optId('conversationId')
    if (str('conversationId') && !conversationId) return bad('Which chat?')
    return json(await markDelivered(conversationId ?? undefined))
  }

  if (op === 'delete') {
    const messageId = str('messageId')
    if (!UUID.test(messageId)) return bad('Which message?')
    return json(await deleteMessage(messageId))
  }

  if (op === 'edit') {
    const messageId = str('messageId')
    const body = str('body')
    if (!UUID.test(messageId)) return bad('Which message?')
    if (!body.trim() || body.length > 20000) return bad('Nothing to save.')
    return json(await editMessage(messageId, body))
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
