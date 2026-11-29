import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { calculateCommission } from '@/lib/calculations/commission'
import { getEffectivePerformanceRating } from '@/lib/calculations/performance-history'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PREVIEW_READ_ONLY } from '@/lib/permissions/preview'
import { isMonthFinalized } from '@/lib/payroll/compute'
import { fetchAll, fetchAllIn } from '@/lib/supabase/server'
import { resolveEarning } from '@/lib/agreements/resolve-earning'
import type { CommissionAgreement } from '@/lib/agreements/resolve-earning'
import { invalidateAnalyticsForDates } from '@/lib/analytics/invalidate'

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

    // 1. Fetch reference data
    const [
      employeesRes, groupsRes, parametersRes, toolsRes, toolServicesRes, groupServicesRes, pricingRes, historyRes, ratesRes, agreementsRes
    ] = await Promise.all([
      supabase.from('employees').select('id, cqid, performance_rating, role'),
      // Active-only — must match the scoring UIs and recalcTaskCommissions
      // (integrity.ts), which all operate on active groups/params/tools.
      supabase.from('contribution_groups').select('*').eq('is_active', true),
      supabase.from('parameters').select('*').eq('is_active', true),
      supabase.from('tools').select('*').eq('is_active', true),
      supabase.from('tool_services').select('tool_id, service_id'),
      supabase.from('group_services').select('group_id, service_id'),
      // HISTORICAL READER CONTRACT — DELIBERATE: no is_active filter (unlike
      // the groups/parameters/tools queries above, which are operational).
      // is_active governs what may be SOLD, never what was EARNED — filtering
      // here would reprice every past task on a deactivated pair.
      fetchAll(supabase.from('client_service_pricing').select('client_id, service_id, commission_percentage').order('client_id').order('service_id')),
      supabase.from('employee_performance_history').select('*').order('effective_from', { ascending: false }),
      supabase.from('exchange_rates').select('currency, rate_to_inr'),
      supabase.from('employee_commission_agreements').select('*').eq('is_active', true)
    ])

    const employees = employeesRes.data || []
    const groups = groupsRes.data || []
    const parameters = parametersRes.data || []
    const tools = toolsRes.data || []
    const toolServices = toolServicesRes.data || []
    const groupServices = groupServicesRes.data || []
    const pricingMatrix = pricingRes.data || []
    const performanceHistory = historyRes.data || []
    const rates = (ratesRes?.data || []).reduce((acc: any, r: any) => ({ ...acc, [r.currency]: Number(r.rate_to_inr) || 1 }), { INR: 1 })
    const agreements = (agreementsRes?.data || []) as CommissionAgreement[]

    // 2. Fetch tasks in date range with their raw contributions, tool usage, and previous scores
    // Paged, not a bare select: this route takes an arbitrary date range, and a
    // wide one matches far more than the 1,000 rows PostgREST returns by
    // default. Truncation here is invisible and expensive — the tasks that fell
    // off the end keep their stale earnings while the caller is told the
    // recalculation succeeded.
    const { data: allTasksInRange } = await fetchAll(
      supabase
        .from('tasks')
        .select('id, client_id, service_id, billing_amount_inr, task_date, status')
        .gte('task_date', dateFrom)
        .lte('task_date', dateTo)
        .order('id')
    )
    if (!allTasksInRange || allTasksInRange.length === 0) {
      return NextResponse.json({ updated: 0, message: 'No tasks found in date range' })
    }

    // HISTORICAL EARNINGS PROTECTION — this route accepts an arbitrary
    // dateFrom/dateTo and rewrites earnings_inr for every task in it, so a
    // range spanning a paid month would silently restate money already paid
    // out. Checked once per distinct month rather than per task.
    const monthKeys = new Set(
      allTasksInRange.map(t => String(t.task_date || '').slice(0, 7)).filter(k => /^\d{4}-\d{2}$/.test(k))
    )
    const finalized = new Set<string>()
    for (const key of monthKeys) {
      const [y, m] = key.split('-').map(Number)
      if (await isMonthFinalized(supabase as any, m, y)) finalized.add(key)
    }
    // A task with a null or malformed task_date cannot be proven safe, so it
    // is skipped rather than recomputed — fail closed, matching the
    // isTaskMonthProtected helper used by the single-task writers.
    const tasks = allTasksInRange.filter(t => {
      const key = String(t.task_date || '').slice(0, 7)
      return /^\d{4}-\d{2}$/.test(key) && !finalized.has(key)
    })
    const skippedFinalized = allTasksInRange.length - tasks.length
    if (tasks.length === 0) {
      return NextResponse.json({
        updated: 0,
        message: `All ${skippedFinalized} task(s) in range fall in finalized payroll months — nothing recalculated.`,
      })
    }

    const taskIds = tasks.map(t => t.id)

    // Chunked AND paged (fetchAllIn). A bare `.in(taskIds)` loses rows two ways
    // at this size: the id list overflows the request URL, and the response is
    // capped at 1,000 rows regardless.
    //
    // The contribution_scores read is the one that must never come back short.
    // Every score is matched into `scoresByTaskEmp` below, and a score missing
    // from that map is treated as brand new — which skips the
    // `is_manual_override` guard and overwrites a hand-set figure with a
    // recomputed one, with no previous_* values recorded to undo it.
    const [contribsRes, taskToolsRes, scoresRes] = await Promise.all([
      fetchAllIn(
        ids => supabase.from('contributions').select('task_id, employee_id, parameter_id, value').in('task_id', ids).gt('value', 0).order('task_id'),
        taskIds,
      ),
      fetchAllIn(
        ids => supabase.from('task_tools').select('task_id, tool_id').in('task_id', ids).order('task_id'),
        taskIds,
      ),
      fetchAllIn(
        ids => supabase.from('contribution_scores').select('*').in('task_id', ids).order('task_id'),
        taskIds,
      ),
    ])

    const allContribs = contribsRes.data || []
    const allTaskTools = taskToolsRes.data || []
    const oldScores = scoresRes.data || []

    const byTask: Record<string, typeof allContribs> = {}
    allContribs.forEach(c => {
      if (!byTask[c.task_id]) byTask[c.task_id] = []
      byTask[c.task_id].push(c)
    })

    const toolsByTask: Record<string, Set<string>> = {}
    allTaskTools.forEach(tt => {
      if (!toolsByTask[tt.task_id]) toolsByTask[tt.task_id] = new Set()
      toolsByTask[tt.task_id].add(tt.tool_id)
    })

    const scoresByTaskEmp: Record<string, typeof oldScores[0]> = {}
    oldScores.forEach(s => {
      scoresByTaskEmp[`${s.task_id}:${s.employee_id}`] = s
    })

    // 3. Process each task
    let updateCount = 0
    let insertCount = 0
    let totalProcessed = 0

    const upsertBatch: any[] = []

    for (const task of tasks) {
      const contribs = byTask[task.id]
      if (!contribs || contribs.length === 0) continue // Skip tasks without contributions

      // If filtering by employee, only process tasks where this employee contributed
      if (employeeId && !contribs.some(c => c.employee_id === employeeId)) continue

      const linkedGroupIds = groupServices
        .filter(gs => gs.service_id === task.service_id)
        .map(gs => gs.group_id)
      const taskGroups = linkedGroupIds.length > 0
        ? groups.filter(g => linkedGroupIds.includes(g.id))
        : groups
      const taskParams = parameters.filter(p => taskGroups.some(g => g.id === p.group_id))

      const pricing = pricingMatrix.find(
        p => p.client_id === task.client_id && p.service_id === task.service_id
      )
      const commPct = pricing?.commission_percentage ?? 50

      const usedToolIds = toolsByTask[task.id] || new Set()
      const linkedToolIds = toolServices
        .filter(ts => ts.service_id === task.service_id)
        .map(ts => ts.tool_id)
      const taskToolsForCalc = tools
        .filter(t => linkedToolIds.length > 0 ? linkedToolIds.includes(t.id) : true)
        .map(t => ({ tool: t, used: usedToolIds.has(t.id) }))

      const contribArray = contribs.map(c => ({
        id: '', task_id: c.task_id, parameter_id: c.parameter_id,
        employee_id: c.employee_id, value: c.value,
        locked: false, created_at: '', updated_at: '',
      }))

      // Apply historical performance
      const effectiveEmployees = employees.map(emp => ({
        ...emp,
        performance_rating: getEffectivePerformanceRating(emp.id, task.task_date, performanceHistory, emp.performance_rating)
      }))

      try {
        const result = calculateCommission({
          taskId: task.id,
          billingAmountINR: task.billing_amount_inr || 0,
          serviceCommissionPct: commPct,
          employees: effectiveEmployees as any,
          groups: taskGroups as any,
          parameters: taskParams as any,
          toolsUsed: taskToolsForCalc,
          contributions: contribArray as any,
        })

        totalProcessed++

        if (result.employeeEarnings.length > 0) {
          const toolPct = taskToolsForCalc.reduce((sum, t) => sum + (t.used ? Number((t.tool as any).fixed_percentage || 0) : 0), 0)
          const pool = (task.billing_amount_inr || 0) * commPct / 100
          const remainingPool = pool * (1 - toolPct / 100)

          result.employeeEarnings.forEach(e => {
            const oldScore = scoresByTaskEmp[`${task.id}:${e.employeeId}`]
            
            // Recompute what performance rating was used for this run
            const perfUsed = getEffectivePerformanceRating(e.employeeId, task.task_date, performanceHistory, employees.find(em => em.id === e.employeeId)?.performance_rating ?? 100)

            if (oldScore && oldScore.is_manual_override) {
              // Do not recalculate manually locked override scores
              return;
            }

            const resolved = resolveEarning({
              employeeId: e.employeeId,
              taskDate: task.task_date!,
              clientId: task.client_id,
              serviceId: task.service_id,
              normalEarning: e.earnings,
              isManualOverride: false,
              agreements,
              billingAmountInr: task.billing_amount_inr || 0,
              remainingPool,
              rates
            })

            if (oldScore) {
              const hasDiff = 
                Math.abs((oldScore.earnings_inr || 0) - resolved.earnings_inr) > 0.01 ||
                Math.abs((oldScore.score_percentage || 0) - e.scorePercentage) > 0.01 ||
                (oldScore as any).earning_source !== resolved.earning_source ||
                (oldScore as any).agreement_id !== resolved.agreement_id

              if (hasDiff) {
                // Keep history of previous values
                upsertBatch.push({
                  task_id: task.id,
                  employee_id: e.employeeId,
                  score_percentage: e.scorePercentage,
                  earnings_inr: resolved.earnings_inr,
                  earning_source: resolved.earning_source,
                  agreement_id: resolved.agreement_id,
                  // We map previous_earnings_inr to previous_earnings because 
                  // previous_earnings is the correct column name.
                  previous_earnings: oldScore.earnings_inr || 0,
                  
                  previous_performance_rating: (oldScore as any).previous_performance_rating ?? null,
                  recalculated_at: new Date().toISOString(),
                  recalculated_by: user.employeeId
                })
                updateCount++
              }
            } else {
              // Completely new score
              upsertBatch.push({
                task_id: task.id,
                employee_id: e.employeeId,
                score_percentage: e.scorePercentage,
                earnings_inr: resolved.earnings_inr,
                earning_source: resolved.earning_source,
                agreement_id: resolved.agreement_id
                // No previous values to log since it didn't exist
              })
              insertCount++
            }
          })
        }
      } catch (err) {
        console.error(`Failed to calculate task ${task.id}:`, err)
      }
    }

    // Upsert the results
    if (upsertBatch.length > 0) {
      // Chunking upserts
      const BATCH_SIZE = 500
      for (let i = 0; i < upsertBatch.length; i += BATCH_SIZE) {
        const chunk = upsertBatch.slice(i, i + BATCH_SIZE)
        const { error } = await supabase.from('contribution_scores').upsert(chunk, {
          onConflict: 'task_id,employee_id'
        })
        if (error) {
          console.error("Upsert chunk error:", error)
          return NextResponse.json({ error: error.message }, { status: 500 })
        }
      }
    }

    // Earnings for these months just changed, so the dashboard's cached
    // per-employee aggregates are wrong. `finalized` months were never
    // recomputed above, so they are not cleared here either — a closed book
    // must not move. Best-effort: a failed bust is a stale figure for up to a
    // day; a throw here would fail a recalculation that already committed.
    try {
      await invalidateAnalyticsForDates(
        [...monthKeys].filter(k => !finalized.has(k)).map(k => `${k}-01`))
    } catch { /* the 24h TTL still applies */ }

    return NextResponse.json({
      success: true,
      totalProcessed,
      updated: updateCount,
      inserted: insertCount,
      // Surfaced so a caller can tell "nothing changed" from "we declined to
      // touch already-paid months".
      skippedFinalized,
    })

  } catch (error: any) {
    console.error('Recalc API Error:', error)
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 })
  }
}
