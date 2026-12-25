import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { logCronRun } from '@/lib/cron/log'
import { isCronAuthorized } from '@/lib/auth/cron'
import { dispatchNow } from '@/lib/social-publish/run'
import { publishSocialPost } from '@/lib/integrations/meta/publish'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * Daily SAFETY NET for the social dispatcher, at 07:00 UTC (vercel.json;
 * Vercel Hobby allows nothing more frequent). On-time posting comes from the
 * minute trigger, /api/cron/social-dispatch, woken by the database
 * (supabase/optional/social_dispatch_minute.sql). If that trigger is off or
 * stale, this run still drains the backlog once a day, with the same lease,
 * reconcile and no-duplicate rules (lib/social-publish/dispatch.ts).
 *
 * Replaces the old loop that took 25 rows and, after 15 minutes, put any row
 * stuck at 'publishing' back to 'scheduled' — which could post it twice.
 */
export async function GET(req: Request) {
  if (!isCronAuthorized(req)) {
    return new NextResponse('Unauthorized', { status: 401 })
  }
  const admin = createAdminClient()
  const started = Date.now()
  let published = 0
  let failed = 0
  let claimed = 0
  try {
    // Several passes, so a backlog bigger than one batch drains in one run.
    while (Date.now() - started < 240_000) {
      const s = await dispatchNow(admin, { budgetMs: 50_000, limit: 25 })
      claimed += s.claimed; published += s.published; failed += s.failed
      if (s.claimed === 0) break
    }
    const summary = { claimed, published, failed }
    await logCronRun(admin, 'social-publisher', failed === 0, summary)
    return NextResponse.json({ ok: true, ...summary })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'publisher failed'
    // Before migration 20261225120000 is applied the claim function does not
    // exist: keep the old daily behaviour rather than stop publishing.
    if (/claim failed/.test(message) && /function|schema cache|does not exist|Could not find/i.test(message)) {
      const legacy = await legacyPublishDue(admin)
      await logCronRun(admin, 'social-publisher', legacy.failed === 0, { ...legacy, mode: 'legacy' })
      return NextResponse.json({ ok: true, mode: 'legacy', ...legacy })
    }
    await logCronRun(admin, 'social-publisher', false, { published, failed }, message)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

/** The pre-migration loop, unchanged in what it publishes. */
async function legacyPublishDue(admin: ReturnType<typeof createAdminClient>): Promise<{ due: number; published: number; failed: number }> {
  const { data: due } = await admin.from('social_posts').select('id')
    .eq('status', 'scheduled').is('deleted_at', null).is('external_media_id', null)
    .lte('scheduled_at', new Date().toISOString()).order('scheduled_at', { ascending: true }).limit(25)
  let published = 0
  let failed = 0
  for (const post of (due ?? []) as { id: string }[]) {
    const r = await publishSocialPost(admin, post.id)
    if (r.ok) published++
    else failed++
  }
  return { due: (due ?? []).length, published, failed }
}
