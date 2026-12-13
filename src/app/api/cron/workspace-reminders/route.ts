import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { deliverDueWorkspaceReminders } from '@/lib/reminders/workspace'
import { logCronRun } from '@/lib/cron/log'

/**
 * Workspace reminders cron — fires a notification (which also web-pushes) for
 * any personal-workspace item whose remind_at has passed and hasn't fired yet.
 * Marks reminded_at so each reminder fires exactly once.
 *
 *   GET /api/cron/workspace-reminders
 *
 * Auth: shared CRON_SECRET bearer, same as the other crons. Vercel's free
 * plan runs crons once a day, so this is only the safety net: reminders land
 * on time from the minute tick (/api/cron/tick) and from chat list refreshes
 * (lib/reminders/workspace.ts).
 */

function authorized(req: NextRequest): boolean {
  const token = process.env.CRON_SECRET
  if (!token) return false
  return (req.headers.get('authorization') || '') === `Bearer ${token}`
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  let fired = 0
  try {
    fired = await deliverDueWorkspaceReminders(admin, { force: true })
  } catch (e) {
    // Table missing (021 not applied) or query error — log and exit cleanly.
    const message = e instanceof Error ? e.message : String(e)
    await logCronRun(admin, 'workspace-reminders', false, undefined, message)
    return NextResponse.json({ ok: false, error: message }, { status: 200 })
  }

  await logCronRun(admin, 'workspace-reminders', true, { fired })
  return NextResponse.json({ ok: true, fired })
}
