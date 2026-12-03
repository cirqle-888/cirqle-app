import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { deliverDueScheduled } from '@/lib/chat/scheduled'
import { deliverDueReminders } from '@/lib/chat/reminders'
import { logCronRun } from '@/lib/cron/log'

export const dynamic = 'force-dynamic'

/**
 * The minute tick: posts chat messages scheduled for now and reminders whose
 * time has come. Without it they still go out — the next time anyone's chat
 * list refreshes — so this only makes them punctual while nobody has the app
 * open. Vercel's free crons run daily (vercel.json has it once a day as a
 * safety net); for the minute, the database calls this:
 * supabase/optional/pg_cron_minute_tick.sql.
 *
 * Recorded in cron_runs when it delivered something, failed, or is the daily
 * Vercel run — not for every quiet minute, which would be 1,440 rows a day.
 *
 *   GET /api/cron/tick    Authorization: Bearer <CRON_SECRET>
 */
export async function GET(req: NextRequest) {
  const token = process.env.CRON_SECRET
  if (!token || (req.headers.get('authorization') || '') !== `Bearer ${token}`) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createAdminClient()
  const errors: string[] = []
  const attempt = (name: string, run: Promise<number>) => run.catch((e: unknown) => { errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); return 0 })
  const [scheduled, reminders] = await Promise.all([
    attempt('scheduled', deliverDueScheduled(admin, { force: true })),
    attempt('reminders', deliverDueReminders(admin, { force: true })),
  ])
  const fromVercel = (req.headers.get('user-agent') || '').startsWith('vercel-cron')
  if (scheduled || reminders || errors.length || fromVercel) {
    await logCronRun(admin, 'tick', errors.length === 0, { scheduled, reminders }, errors.join('; ') || undefined)
  }
  return NextResponse.json({ ok: errors.length === 0, scheduled, reminders, errors, at: new Date().toISOString() })
}
