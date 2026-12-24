/**
 * Two small autopilot jobs for the social media team.
 *
 *  1. Old planned posts: every morning, planned posts whose date passed
 *     STALE_AFTER_DAYS ago and that nobody started are listed to the admins,
 *     so a lead decides: do it, cancel it, or move it to a new date. Nothing
 *     is changed by the job itself.
 *  2. Monthly team report: on the 1st, last month's Team Work Report (with
 *     each person's count) is posted in the Social Media department chat
 *     room, and the admins get a link to it. Nothing goes to clients.
 */
import type { Admin } from '@/lib/mcp/shared'
import { notifyAdmins } from '@/lib/notifications/create'
import { loadDepartments, loadTeamWorkReport } from '@/lib/reports/team-work-load'
import { headline, teamWorkText } from '@/lib/reports/team-work'
import {
  NOT_STARTED, STALE_AFTER_DAYS, monthlyReportMonth, pickStalePosts, staleSummary,
  type PlannedRequestRow,
} from './social-team-rules'
import { addDays } from './social-rules'

// ── 1. Old planned posts nobody started ──────────────────────────────────────

export async function flagStalePosts(admin: Admin, today: string) {
  const { data, error } = await admin.from('task_requests')
    .select('id, ref_no, title, status, social_meta, client:clients(name)')
    .not('social_meta', 'is', null)
    .in('status', [...NOT_STARTED])
    // Older than a year is history, not something to chase.
    .gte('created_at', addDays(today, -365))
    .limit(1000)
  if (error) return { ok: false as const, error: error.message }

  const stale = pickStalePosts((data || []) as unknown as PlannedRequestRow[], today)
  if (!stale.length) return { ok: true as const, stale: 0 }

  await notifyAdmins({
    type: 'autopilot_stale_posts',
    title: `${stale.length} planned post${stale.length === 1 ? '' : 's'} ${STALE_AFTER_DAYS}+ days past date, not started`,
    message: `${staleSummary(stale)}. For each: do it, cancel it, or move it to a new date.`,
    link: '/dashboard/requests',
    sourceKey: `autopilot_stale_posts:${today}`,
  })
  return { ok: true as const, stale: stale.length, oldest: stale[0].date }
}

// ── 2. Monthly team report in the department room ────────────────────────────

const REPORT_SOURCE = 'team_work_monthly'

export async function postMonthlyTeamReport(admin: Admin, today: string) {
  const month = monthlyReportMonth(today)
  if (!month) return { ok: true as const, skipped: 'only on the 1st' }

  const departments = await loadDepartments(admin)
  const dept = departments.find(d => /social/i.test(d.name))
  if (!dept) return { ok: true as const, skipped: 'no Social Media department' }

  const report = await loadTeamWorkReport(admin, month, dept, departments)
  const text = teamWorkText(report, { showTeam: true })
  const link = `/dashboard/reports/team-work?month=${month}&dept=${dept.id}`

  // The department's own rooms (category 'department', linked to it).
  const { data: rooms } = await admin.from('conversations')
    .select('id').eq('category', 'department').eq('department_id', dept.id).is('archived_at', null)
  const posted: string[] = []
  for (const room of (rooms || []) as { id: string }[]) {
    // Once per room per month, even if the run is repeated.
    const { data: already } = await admin.from('messages').select('id')
      .eq('conversation_id', room.id).eq('metadata->>source', REPORT_SOURCE).eq('metadata->>month', month).limit(1)
    if (already?.length) continue
    const { error } = await admin.from('messages').insert({
      conversation_id: room.id,
      // No sender: the chat shows it as from "System".
      sender_id: null,
      kind: 'text',
      body: `${text}\n\nFull report: ${link}`,
      metadata: { source: REPORT_SOURCE, month },
    })
    if (!error) posted.push(room.id)
  }

  await notifyAdmins({
    type: 'autopilot_team_report',
    title: `${report.department} report for ${report.monthLabel} is ready`,
    message: `${headline(report)}${posted.length ? ' Posted in the team chat.' : ' No team chat room is linked to this department, so it was not posted in chat.'}`,
    link,
    sourceKey: `autopilot_team_report:${month}`,
  })
  return { ok: true as const, month, department: report.department, rooms: posted.length }
}
