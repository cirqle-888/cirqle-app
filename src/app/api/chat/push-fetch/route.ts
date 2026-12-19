import { NextResponse } from 'next/server'
import { getMessagesByPushLink } from '@/app/(dashboard)/dashboard/chat/actions'

/**
 * A chat's newest messages for the Android app's background service, through
 * the short-lived link a chat push carries (lib/push/fetch-link). No sign-in
 * cookie is read or written here: the link alone says who and which chat.
 */
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

export async function GET(req: Request) {
  const query = new URL(req.url).search.replace(/^\?/, '')
  if (query.length > 400) return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400, headers: NO_STORE })
  const res = await getMessagesByPushLink(query)
  return NextResponse.json(res, { status: res.ok ? 200 : 403, headers: NO_STORE })
}
