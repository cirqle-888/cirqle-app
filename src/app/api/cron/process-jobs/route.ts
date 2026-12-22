import { NextResponse } from 'next/server'
import { processJobs } from '@/lib/jobs/worker'
import { createAdminClient } from '@/lib/supabase/server'
import { logCronRun } from '@/lib/cron/log'
import { isCronAuthorized } from '@/lib/auth/cron'


export const dynamic = 'force-dynamic'
// The worker stops taking new jobs after 45 s, but a job it already started
// can run past that (one overran 60 s on 2026-12-19). 120 s leaves headroom, the
// same way the sibling crons set a budget under their maxDuration.
export const maxDuration = 120

/**
 * Queue processing cron. Runs ONCE A DAY, at 04:00 UTC (vercel.json:
 * `0 4 * * *` — Vercel Hobby allows nothing more frequent), not every minute
 * as this comment used to say. So a queued job can wait up to a day for this
 * route; anything that must run sooner has to be run by whoever queued it
 * (reports do: see lib/reporting/process-job.ts).
 *
 * Each run first requeues jobs whose worker went silent, then processes the
 * queue for up to 45 seconds.
 */
export async function GET(req: Request) {
  if (!isCronAuthorized(req)) {
    return new NextResponse('Unauthorized', { status: 401 })
  }

  const workerId = crypto.randomUUID()
  // Hoisted out of the try so the catch below can still record the failure.
  const admin = createAdminClient()

  try {
    // 1. Requeue stale jobs first
    await admin.rpc('requeue_stale_jobs', { p_timeout_minutes: 5 })

    // 2. Process jobs for up to 45 seconds
    const maxDurationMs = 45000
    const processed = await processJobs(workerId, maxDurationMs)

    await logCronRun(admin, 'process-jobs', true, { processed, workerId })
    return NextResponse.json({ 
      ok: true, 
      message: `Worker ${workerId} processed ${processed} jobs` 
    })
  } catch (error: any) {
    console.error(`[Worker ${workerId}] Queue processing failed:`, error)
    await logCronRun(admin, 'process-jobs', false, { workerId }, error?.message ?? String(error))
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
