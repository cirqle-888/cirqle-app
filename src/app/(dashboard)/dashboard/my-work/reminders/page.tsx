import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { unitLockFor, unitTeamIds } from '@/lib/units/membership'
import { todayISO } from '@/lib/utils/local-date'
import { indiaDayStart } from '@/lib/reminders/pending'
import { loadActiveTeam, loadRemindersSince, loadTeamPending } from '@/lib/reminders/pending-load'
import { DAILY_KEY, dailyOn } from '@/lib/reminders/send'
import RemindersClient, { type ReminderRow } from './reminders-client'

export const dynamic = 'force-dynamic'

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.cirqle.work').replace(/\/$/, '')

/**
 * Reminders — every active person by CQID, what they have pending, and the
 * message each would get. A tab of My Work, for whoever runs the work
 * (requests.manage); a business-unit lead sees only their own unit's team.
 *
 * Opening this page sends nothing. A reminder goes out only when someone
 * presses Send (reminders/actions.ts).
 */
export default async function RemindersPage() {
  const me = await loadCurrentUser()
  if (!me) redirect('/login')
  if (!hasPermission(me, PERMS.REQUESTS_MANAGE)) redirect('/dashboard/my-work')

  const admin = createAdminClient()
  const today = todayISO()
  const [lock, unitTeam, team, reminded, daily] = await Promise.all([
    unitLockFor(admin, me),
    unitTeamIds(admin, me),
    loadActiveTeam(admin),
    loadRemindersSince(admin, indiaDayStart(today)).catch(() => new Map()),
    me.isAdmin
      ? admin.from('company_settings').select('value').eq('key', DAILY_KEY).maybeSingle()
        .then(r => dailyOn((r.data as { value?: string | null } | null)?.value), () => false)
      : Promise.resolve(false),
  ])
  if (lock === 'staff') redirect('/dashboard/my-work')

  const people = team.filter(m => !unitTeam || unitTeam.has(m.id))
  const pending = await loadTeamPending(admin, team, people, today)

  // The whole summary goes to the browser so the preview is built there by the
  // same functions that build the message on the server (lib/reminders).
  const rows: ReminderRow[] = pending.map(p => ({ pending: p, lastReminded: reminded.get(p.employeeId) ?? null }))

  return (
    <RemindersClient
      rows={rows}
      myEmployeeId={me.employeeId}
      myCqid={me.cqid}
      appUrl={APP_URL}
      isAdmin={me.isAdmin}
      dailyOn={daily}
    />
  )
}
