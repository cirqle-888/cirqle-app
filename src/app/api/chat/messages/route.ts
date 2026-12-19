import { NextResponse } from 'next/server'
import { getChangesSince, getMessages } from '@/app/(dashboard)/dashboard/chat/actions'

/**
 * A page of a chat's messages, read over a plain request.
 *
 * WHY NOT THE SERVER ACTION: the browser sends server actions one at a time
 * (Next.js queues them), and a page refresh sits in the same queue. Opening a
 * chat is a READ, yet it waited behind whatever else the page had asked for:
 * the read receipts, the presence beat, the list refresh the phone app runs
 * each time it comes to the front. That wait, not the query, was most of the
 * five to eight seconds a chat could sit on its grey placeholder. A fetch to
 * a route waits for nobody.
 *
 * It runs the very same getMessages(): signed in, chat access, a member of
 * that chat, "cleared for me" respected, read receipts written after the
 * reply when `opening` is set.
 *
 * `opening` marks the chat read, which a GET should not do for a stranger's
 * <img> tag: the request must carry the x-cirqle-read header, which another
 * site cannot send without a CORS preflight this route never answers.
 */
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NO_STORE = { 'Cache-Control': 'private, no-store' }

export async function GET(req: Request) {
  if (req.headers.get('x-cirqle-read') !== '1') {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400, headers: NO_STORE })
  }
  const url = new URL(req.url)
  const conversationId = url.searchParams.get('c') ?? ''
  if (!UUID.test(conversationId)) {
    return NextResponse.json({ ok: false, error: 'Which chat?' }, { status: 400, headers: NO_STORE })
  }
  // Catching up from the chat's sync position: only what changed after it.
  const since = url.searchParams.get('since')
  if (since !== null) {
    if (since.length > 40 || Number.isNaN(Date.parse(since))) {
      return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400, headers: NO_STORE })
    }
    return NextResponse.json(await getChangesSince(conversationId, since), { headers: NO_STORE })
  }
  // The paging cursor is a timestamp the server handed out earlier.
  const before = url.searchParams.get('before')
  if (before !== null && (before.length > 40 || Number.isNaN(Date.parse(before)))) {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400, headers: NO_STORE })
  }
  const res = await getMessages(conversationId, before, { opening: url.searchParams.get('opening') === '1' })
  // 200 either way: the body says whether it worked, exactly as the action does.
  return NextResponse.json(res, { headers: NO_STORE })
}
