import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createNotification } from '@/lib/notifications/create'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, 'public', any>

let lastRun = 0

/**
 * Send every personal-workspace reminder whose time has come: a bell row plus a
 * phone alert (kind 'reminder', so quiet hours do not hold it back).
 *
 * Runs every minute from /api/cron/tick (when pg_cron calls it), whenever
 * anyone's chat list refreshes, and once a day from
 * /api/cron/workspace-reminders as a safety net. Each item is claimed with a
 * conditional update first, so two runs at once never send it twice.
 */
export async function deliverDueWorkspaceReminders(admin: Admin, opts?: { force?: boolean }): Promise<number> {
  const now = Date.now()
  if (!opts?.force && now - lastRun < 20_000) return 0
  lastRun = now
  const nowIso = new Date(now).toISOString()
  const { data: due, error } = await admin
    .from('workspace_items')
    .select('id')
    .lte('remind_at', nowIso)
    .is('reminded_at', null)
    .eq('is_done', false)
    .order('remind_at', { ascending: true })
    .limit(200)
  if (error) throw new Error(error.message)
  let fired = 0
  for (const { id } of (due ?? []) as { id: string }[]) {
    const { data: item } = await admin
      .from('workspace_items')
      .update({ reminded_at: nowIso })
      .eq('id', id).is('reminded_at', null)
      .select('id, employee_id, title')
      .maybeSingle()
    if (!item) continue // another run claimed it
    await createNotification({
      employeeId: item.employee_id,
      type: 'workspace_reminder',
      title: `⏰ Reminder: ${item.title}`,
      link: '/dashboard/workspace',
      sourceKey: `workspace_reminder:${item.id}`,
      kind: 'reminder',
    })
    fired++
  }
  return fired
}
