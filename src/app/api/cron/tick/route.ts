import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { deliverDueScheduled } from '@/lib/chat/scheduled'
import { deliverDueReminders } from '@/lib/chat/reminders'
import { deliverDueWorkspaceReminders } from '@/lib/reminders/workspace'
import { logCronRun } from '@/lib/cron/log'
import { isCronAuthorized } from '@/lib/auth/cron'
import { checkListenerQuiet } from '@/lib/whatsapp-listener/watchdog'
import { describeCallerSync, syncCronCaller } from '@/lib/cron/caller-sync'

export const dynamic = 'force-dynamic'

/** When this instance may next ask chat_tick_due() after finding it missing. */
let askAgainAt = 0

/**
 * The minute tick: posts chat messages scheduled for now, chat reminders and
 * personal-workspace reminders whose time has come. Without it they still go out — the next time anyone's chat
 * list refreshes — so this only makes them punctual while nobody has the app
 * open. Vercel's free crons run daily (vercel.json has it once a day as a
 * safety net); for the minute, the database calls this:
 * supabase/optional/pg_cron_minute_tick.sql.
 *
 * Recorded in cron_runs when it delivered something, failed, or is the daily
 * Vercel run — not for every quiet minute, which would be 1,440 rows a day.
 *
 * The daily Vercel run also writes this app's address and cron token where the
 * database's minute jobs read them (lib/cron/caller-sync), so nobody has to
 * paste them: the host stores the token write-only, and the pasted
 * placeholders once left the minute job failing for weeks unseen.
 *
 *   GET /api/cron/tick    Authorization: Bearer <CRON_SECRET>
 */
export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createAdminClient()
  const fromVercel = (req.headers.get('user-agent') || '').startsWith('vercel-cron')

  // Every quarter hour: has the WhatsApp listener gone quiet in working hours? (lib/whatsapp-listener/watchdog)
  if (!fromVercel && new Date().getUTCMinutes() % 15 === 0) {
    await checkListenerQuiet(admin).catch((e: unknown) => console.warn('[tick] listener check failed:', e))
  }

  // The quiet minute — nearly all 1,440 of them a day. One small question to
  // the database ("is anything due?") and out, instead of one read per kind of
  // thing that could be due. Only a plain `false` ends the run here: before
  // migration 034 the function does not exist, and on any error the full
  // check below runs exactly as it always did, so a tick is never skipped by
  // mistake. The daily Vercel run always does the full check (and is logged).
  if (!fromVercel && Date.now() >= askAgainAt) {
    const { data: due, error: dueErr } = await admin.rpc('chat_tick_due')
    if (!dueErr && due === false) {
      return NextResponse.json({ ok: true, scheduled: 0, reminders: 0, workspace: 0, errors: [], at: new Date().toISOString() })
    }
    // The function is not there (migration 034 not run yet): do not ask every
    // minute for something that does not exist — that would cost a request
    // more than before, not one less. Look again in half an hour.
    if (dueErr && (dueErr.code === 'PGRST202' || dueErr.code === '42883')) askAgainAt = Date.now() + 30 * 60_000
  }

  const errors: string[] = []
  const attempt = (name: string, run: Promise<number>) => run.catch((e: unknown) => { errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); return 0 })
  // Once a day, and only on the live site: keep what the minute jobs call with in step with the app.
  const caller = fromVercel ? await syncCronCaller(admin) : null
  if (caller?.state === 'failed') errors.push(`caller: ${caller.error}`)
  const [scheduled, reminders, workspace] = await Promise.all([
    attempt('scheduled', deliverDueScheduled(admin, { force: true })),
    attempt('reminders', deliverDueReminders(admin, { force: true })),
    attempt('workspace', deliverDueWorkspaceReminders(admin, { force: true })),
  ])
  if (scheduled || reminders || workspace || errors.length || fromVercel) {
    await logCronRun(admin, 'tick', errors.length === 0, { scheduled, reminders, workspace, ...(caller ? { caller: describeCallerSync(caller) } : {}) }, errors.join('; ') || undefined)
  }
  return NextResponse.json({ ok: errors.length === 0, scheduled, reminders, workspace, errors, at: new Date().toISOString() })
}
