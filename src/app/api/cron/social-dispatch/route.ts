import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isCronAuthorized } from '@/lib/auth/cron'
import { dispatchNow } from '@/lib/social-publish/run'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * The minute-by-minute social dispatcher. Woken by the database
 * (supabase/optional/social_dispatch_minute.sql) so scheduled posts go out
 * on time with every app closed. Writes a one-row heartbeat each run instead
 * of a cron_runs row per minute. Authenticated with CRON_SECRET.
 */
export async function GET(req: Request) {
  if (!isCronAuthorized(req)) return new NextResponse('Unauthorized', { status: 401 })
  try {
    const summary = await dispatchNow(createAdminClient(), { budgetMs: 40_000 })
    return NextResponse.json({ ok: true, claimed: summary.claimed, published: summary.published, failed: summary.failed, waiting: summary.waiting })
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : 'dispatch failed' }, { status: 500 })
  }
}
