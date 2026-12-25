import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isCronAuthorized } from '@/lib/auth/cron'
import { logCronRun } from '@/lib/cron/log'
import { dispatchNow } from '@/lib/social-publish/run'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * The minute-by-minute social dispatcher. Woken by the database
 * (supabase/optional/social_dispatch_minute.sql) so scheduled posts go out
 * on time with every app closed. Every run updates a one-row heartbeat; a
 * cron_runs row is written only when the run did something or failed, so an
 * idle minute does not add 1,440 rows a day. Authenticated with CRON_SECRET.
 */
export async function GET(req: Request) {
  if (!isCronAuthorized(req)) return new NextResponse('Unauthorized', { status: 401 })
  const admin = createAdminClient()
  try {
    const summary = await dispatchNow(admin, { budgetMs: 40_000 })
    const result = { claimed: summary.claimed, published: summary.published, failed: summary.failed, waiting: summary.waiting }
    if (summary.claimed > 0) await logCronRun(admin, 'social-dispatch', true, result)
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'dispatch failed'
    await logCronRun(admin, 'social-dispatch', false, undefined, message)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
