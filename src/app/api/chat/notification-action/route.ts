import { NextResponse } from 'next/server'
import { sendMessage, markRead, markDelivered } from '@/app/(dashboard)/dashboard/chat/actions'

/**
 * The buttons on a chat push notification: "Reply" (typed inline on the phone)
 * and "Mark as read"; and "delivered", sent by the service worker the moment a
 * chat push arrives. Called by public/push-sw.js with the signed-in person's
 * cookies, so the ordinary chat checks apply: a member of that chat, allowed
 * to post there.
 *
 * A route handler rather than a server action: a service worker has no
 * React tree to call an action from. JSON only, so another site cannot send
 * it without a CORS preflight.
 */
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(req: Request) {
  if (!(req.headers.get('content-type') || '').includes('application/json')) {
    return NextResponse.json({ ok: false, error: 'JSON only.' }, { status: 415 })
  }
  let body: { action?: unknown; conversationId?: unknown; text?: unknown }
  try {
    const raw = await req.text()
    if (raw.length > 8000) return NextResponse.json({ ok: false, error: 'Too long.' }, { status: 413 })
    body = JSON.parse(raw)
  } catch { return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400 }) }
  const conversationId = typeof body.conversationId === 'string' && UUID.test(body.conversationId) ? body.conversationId : null
  if (!conversationId) return NextResponse.json({ ok: false, error: 'Which chat?' }, { status: 400 })

  if (body.action === 'delivered') {
    // The push reached the phone: that chat's messages are delivered.
    const res = await markDelivered(conversationId)
    return NextResponse.json(res, { status: res.ok ? 200 : 403 })
  }
  if (body.action === 'read') {
    const res = await markRead(conversationId)
    return NextResponse.json(res, { status: res.ok ? 200 : 403 })
  }
  if (body.action === 'reply') {
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 4000) : ''
    if (!text) return NextResponse.json({ ok: false, error: 'Nothing to send.' }, { status: 400 })
    const res = await sendMessage(conversationId, text)
    return NextResponse.json(res.ok ? { ok: true } : res, { status: res.ok ? 200 : 403 })
  }
  return NextResponse.json({ ok: false, error: 'Unknown action.' }, { status: 400 })
}
