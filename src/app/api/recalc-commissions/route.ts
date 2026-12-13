import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PREVIEW_READ_ONLY } from '@/lib/permissions/preview'
import { fetchAll, fetchAllIn } from '@/lib/supabase/server'
import { recalcTaskEarnings } from '@/lib/contributions/recalc'
import { invalidateAnalyticsForDates } from '@/lib/analytics/invalidate'

/**
 * Settings → Bulk recalculate commissions. Picks the tasks in the date range
 * (optionally only those one employee worked on) and hands them to
 * recalcTaskEarnings — the same calculation as contribution save, task edit
 * and payroll. Paid or locked months are left unchanged by that function.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await loadCurrentUser()
    if (user?.isViewAs) return NextResponse.json({ error: PREVIEW_READ_ONLY }, { status: 403 })
    if (!user || (!user.isAdmin && !hasPermission(user, 'settings_write'))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await req.json()
    const { dateFrom, dateTo, employeeId } = body
    if (!dateFrom || !dateTo) {
      return NextResponse.json({ error: 'dateFrom and dateTo are required' }, { status: 400 })
    }

    const supabase = createAdminClient()

    // Paged: a wide range matches more than PostgREST's 1,000-row default.
    const { data: tasksInRange, error: tasksErr } = await fetchAll(
      supabase
        .from('tasks')
        .select('id')
        .gte('task_date', dateFrom)
        .lte('task_date', dateTo)
        .order('id')
    )
    if (tasksErr) return NextResponse.json({ error: tasksErr.message }, { status: 500 })
    let taskIds: string[] = (tasksInRange ?? []).map((t: { id: string }) => t.id)
    if (taskIds.length === 0) {
      return NextResponse.json({ updated: 0, message: 'No tasks found in date range' })
    }

    if (employeeId) {
      const { data: mine, error: mineErr } = await fetchAllIn(
        ids => supabase.from('contributions').select('task_id').eq('employee_id', employeeId).in('task_id', ids).order('task_id'),
        taskIds,
      )
      if (mineErr) return NextResponse.json({ error: mineErr.message }, { status: 500 })
      const worked = new Set((mine ?? []).map((c: { task_id: string }) => c.task_id))
      taskIds = taskIds.filter(id => worked.has(id))
    }

    const res = await recalcTaskEarnings(supabase, taskIds, { userId: user.employeeId })
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 500 })

    // Earnings for these months changed, so the dashboard's cached
    // per-employee aggregates are stale. Only months that were actually
    // rewritten (never a paid or locked one). Best-effort.
    try {
      await invalidateAnalyticsForDates(res.changedMonths.map(k => `${k}-01`))
    } catch { /* the 24h TTL still applies */ }

    return NextResponse.json({
      success: true,
      totalProcessed: res.processed,
      updated: res.updated,
      removed: res.deleted,
      skippedFinalized: res.skippedFinalized,
    })
  } catch (error) {
    console.error('Recalc API Error:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Internal Server Error' }, { status: 500 })
  }
}
