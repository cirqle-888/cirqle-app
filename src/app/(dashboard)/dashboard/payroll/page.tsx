import { createAdminClient, fetchAll, stablePaginationQuery } from '@/lib/supabase/server'
import { loadCurrentUser } from '@/lib/permissions/check'
import {
  financialVisibility,
  stripPayrollListAmounts,
  stripAmountList,
  stripScoreListEarnings,
} from '@/lib/permissions/strip'
import PayrollClient from './payroll-client'
import { loadAdjustmentChanges, forViewer, type AdjustmentChange } from '@/lib/payroll/adjustment-changes'

export const dynamic = 'force-dynamic'

export default async function PayrollPage() {
  // Route is permission-gated by middleware (`payroll.view`); only authorized
  // users reach this code path. Per-field ₹ visibility is governed by the
  // `payroll.view_amounts` perm — viewers without it can still see the
  // payroll status flow (Draft / Reviewed / Paid) and approve transitions,
  // but salary/commission/advance/deduction amounts are stripped server-side.
  const me = await loadCurrentUser().catch(() => null)
  const vis = financialVisibility(me)
  const supabase = createAdminClient()
  const now = new Date()
  const currentYear = now.getFullYear()

  // 24-month window for scores history. Payroll's 6-month employee chart only
  // ever looks at viewMonth ± 5 months, so anything beyond 24 is dead weight.
  const scoresWindowFrom = new Date()
  scoresWindowFrom.setMonth(scoresWindowFrom.getMonth() - 24)
  const scoresWindowFromStr = scoresWindowFrom.toISOString()

  const [employeesRes, payrollRes, advancesRes, creditRes, deductionsRes, scoresRes, tasksRes, awardsRes, adjustmentsRes, bankAccountsRes] = await Promise.all([
    fetchAll(stablePaginationQuery(
      supabase.from('employees').select('*').order('cqid')
    )),
    // Payroll: cap at 60 months (5 years) — older months can't be navigated to
    // via the UI's prev/next chevrons within a reasonable session.
    fetchAll(stablePaginationQuery(
      supabase
        .from('payroll')
        .select('*, employee:employees(id, cqid)')
        .order('year', { ascending: false })
        .order('month', { ascending: false })
        .limit(60 * 30) // worst-case 30 employees × 60 months
    )),
    fetchAll(stablePaginationQuery(
      supabase
        .from('salary_advances')
        .select('*, employee:employees(id, cqid)')
        .order('advance_date', { ascending: false })
    )),
    fetchAll(stablePaginationQuery(
      supabase
        .from('credit_ledger')
        .select('*, employee:employees(id, cqid)')
        .order('credit_date', { ascending: false })
    )),
    fetchAll(stablePaginationQuery(
      supabase
        .from('deductions')
        .select('*, employee:employees(id, cqid)')
        .order('created_at', { ascending: false })
    )),
    // Scores within the analytics window (24 months). Older scores can never
    // surface in the UI which only navigates ±5 months from current.
    fetchAll(stablePaginationQuery(
      supabase
        .from('contribution_scores')
        .select('task_id, employee_id, earnings_inr, score_percentage, is_manual_override, earning_source, calculated_at, task:tasks(id, task_date, title, status, deleted_at)')
        .gte('calculated_at', scoresWindowFromStr)
        .order('calculated_at', { ascending: false })
    )),
    // Completed tasks for missing-contributions detection — already bounded.
    // 'delivered' is excluded: contribution scoring is prompted only once a task
    // is Completed (done), keeping commission tied to the billable state.
    fetchAll(stablePaginationQuery(
      supabase
        .from('tasks')
        .select('id, title, task_date, status, billing_amount_inr, client:clients(name), service:services!service_id(name)')
        .in('status', ['done', 'invoiced', 'paid'])
        // Trashed tasks are not work anybody still owes a score for. Without
        // this the Overview warned "7 completed tasks missing contribution
        // scores in Aug" and listed seven DELETED variants — two of them the
        // same title twice — sending someone to score rows that no longer
        // exist. Every sibling page (clients, ranking, recurring) already
        // filters this; payroll was the one that did not.
        .is('deleted_at', null)
        .gte('task_date', `${currentYear - 1}-01-01`)
        .order('task_date', { ascending: false })
    )),
    // Per-programme ownership awards — the lines BEHIND the "Ownership" total
    // on a payslip ("Accounts · 2% of collected · ₹679"). Without them the
    // payroll screen could show that someone earned ₹2,085 of ownership but
    // not one word about which programme, on what basis, at what rate — the
    // payslip was the only place that said. The whole table is a handful of
    // rows (one per programme, per employee, per month), so it is fetched
    // outright rather than per-month like payroll itself.
    fetchAll(stablePaginationQuery(
      supabase
        .from('ownership_awards')
        .select('employee_id, booked_month, booked_year, basis, basis_amount_inr, percent, fixed_amount_inr, earned_inr, breakdown, program:ownership_programs(name)')
        .order('booked_year', { ascending: false })
        .order('booked_month', { ascending: false })
    )),
    // Prior-period adjustments, with the lineage captured when they were
    // detected. An "Adjustment −₹291" line is otherwise unexplainable from
    // the app at all — the only way to ask WHY was to query the database.
    fetchAll(stablePaginationQuery(
      supabase
        .from('payroll_adjustments')
        .select('id, employee_id, source_month, source_year, amount_inr, reason, breakdown, detected_at, settled_month, settled_year, settled_at')
        .order('source_year', { ascending: false })
        .order('source_month', { ascending: false })
    )),
    // "Paid from" on Mark Paid. Small table; the default account is
    // preselected. In the batch — it waited on nothing, and used to be one
    // more round trip after everything else on the page had finished.
    supabase
      .from('bank_accounts')
      .select('id, name, is_default')
      .eq('is_active', true)
      .order('display_order'),
  ])


  // Server-side strip when the viewer lacks `payroll.view_amounts`. Money
  // fields (base_salary, commission_earned, net_salary, advance amounts,
  // credit amounts, deduction amounts, contribution earnings_inr) are
  // removed from the payload before it ever reaches the client. The viewer
  // still sees employee + status data so they can manage workflow.
  const payrollRecords = stripPayrollListAmounts(payrollRes.data || [], vis.payrollAmounts)
  const advances       = stripAmountList(advancesRes.data || [], vis.payrollAmounts)
  const credits        = stripAmountList(creditRes.data || [], vis.payrollAmounts)
  const deductions     = stripAmountList(deductionsRes.data || [], vis.payrollAmounts)
  // Scores' earnings_inr is gated by contributions.view_earnings (orthogonal
  // perm — a payroll-amount viewer might or might not also see contribution
  // earnings, depending on designation).
  const contributionScores = stripScoreListEarnings(
    (scoresRes.data || []) as any[],
    vis.contributionEarnings,
  )

  // Task billing value is pricing data, not payroll data — gate it on the same
  // permission the Tasks page uses rather than letting it ride in on
  // payroll.view_amounts. Without it the modal simply omits the derivation row.
  const allTasks = (tasksRes.data || []).map((t: Record<string, unknown>) =>
    vis.tasksPricing ? t : { ...t, billing_amount_inr: undefined })

  // Ownership awards are payroll money. A viewer without payroll.view_amounts
  // gets none of them rather than a stripped shell — the rows exist only to
  // carry amounts, so an amount-less award says nothing worth rendering.
  const ownershipAwards = vis.payrollAmounts
    ? (awardsRes.data || []).map((a: Record<string, unknown>) => ({
        employee_id:      a.employee_id as string,
        booked_month:     a.booked_month as number,
        booked_year:      a.booked_year as number,
        basis:            a.basis as string,
        basis_amount_inr: Number(a.basis_amount_inr || 0),
        percent:          a.percent == null ? null : Number(a.percent),
        // The rate. On a per-unit basis it is ₹ per unit, and `basis_amount_inr`
        // above is a COUNT rather than rupees.
        fixed_amount_inr: a.fixed_amount_inr == null ? null : Number(a.fixed_amount_inr),
        earned_inr:       Number(a.earned_inr || 0),
        program_name:     ((a.program as { name?: string } | null)?.name)
          ?? String((a.breakdown as Record<string, unknown> | null)?.programName ?? 'Ownership reward'),
        rule_label:       ((a.breakdown as Record<string, unknown> | null)?.ruleLabel as string) ?? null,
      }))
    : []

  // Adjustments are payroll money, so they follow the same rule as awards: a
  // viewer without payroll.view_amounts gets none rather than a stripped shell.
  // Task-level "which edits caused this" — read from the audit trail for every
  // correction, including ones recorded before it was captured. Admin/payroll
  // eyes only: the employee a correction is about never receives it.
  const paidDates = new Map((payrollRes.data || []).map((p: { employee_id: string; month: number; year: number; status: string; paid_date: string | null }) =>
    [`${p.employee_id}|${p.month}|${p.year}`, p.status === 'paid' ? p.paid_date : null]))
  const changesByAdj = new Map<string, AdjustmentChange[]>()
  if (vis.payrollAmounts) {
    // Together, not one after another. Each correction without stored lineage
    // reads the audit trail for its own employee and month, and nothing one
    // of them learns is needed by the next — in a loop of awaits the page
    // paid for them in sequence, one round trip (or more) per correction.
    await Promise.all(((adjustmentsRes.data || []) as Record<string, unknown>[]).map(async a => {
      const stored = (a.breakdown as { changedTasks?: AdjustmentChange[] } | null)?.changedTasks
      const found = stored ?? await loadAdjustmentChanges(
        supabase, String(a.employee_id), Number(a.source_month), Number(a.source_year),
        (() => { const d = paidDates.get(`${a.employee_id}|${a.source_month}|${a.source_year}`); return d ? `${d}T00:00:00Z` : undefined })(),
      )
      changesByAdj.set(String(a.id), forViewer(found, {
        viewerEmployeeId: me?.employeeId ?? null, subjectEmployeeId: String(a.employee_id), viewerIsAdmin: me?.isAdmin ?? false,
      }))
    }))
  }
  // Which client each task in a correction was for — "#2070 Flex Design" alone
  // does not say whose work it was. Read now rather than stored with the
  // correction, so older corrections get it too and a renamed client reads
  // as it is today. One read, only when there is something to label.
  type TaskLine = { taskId?: string; clientName?: string | null }
  const linesOf = (a: Record<string, unknown>): TaskLine[] => [
    ...(((a.breakdown as { removedTasks?: TaskLine[] } | null)?.removedTasks) ?? []),
    ...(changesByAdj.get(String(a.id)) ?? []),
  ]
  const clientByTask = new Map<string, string | null>()
  if (vis.payrollAmounts) {
    const ids = [...new Set(((adjustmentsRes.data || []) as Record<string, unknown>[])
      .flatMap(linesOf).map(l => l.taskId).filter((id): id is string => !!id))]
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await supabase.from('tasks').select('id, client:clients(name)').in('id', ids.slice(i, i + 200))
      for (const t of (data ?? []) as { id: string; client: { name?: string | null } | { name?: string | null }[] | null }[]) {
        const c = Array.isArray(t.client) ? t.client[0] : t.client
        clientByTask.set(t.id, c?.name ?? null)
      }
    }
  }
  const withClient = <T extends TaskLine>(lines: T[] | undefined): T[] | undefined =>
    lines?.map(l => ({ ...l, clientName: (l.taskId && clientByTask.get(l.taskId)) || null }))

  const payrollAdjustments = vis.payrollAmounts
    ? (adjustmentsRes.data || []).map((a: Record<string, unknown>) => ({
        id:            a.id as string,
        employee_id:   a.employee_id as string,
        source_month:  Number(a.source_month),
        source_year:   Number(a.source_year),
        amount_inr:    Number(a.amount_inr || 0),
        reason:        String(a.reason || ''),
        detected_at:   (a.detected_at as string) ?? null,
        settled_month: a.settled_month == null ? null : Number(a.settled_month),
        settled_year:  a.settled_year == null ? null : Number(a.settled_year),
        settled_at:    (a.settled_at as string) ?? null,
        breakdown:     {
          ...((a.breakdown as Record<string, unknown>) ?? {}),
          removedTasks: withClient((a.breakdown as { removedTasks?: TaskLine[] } | null)?.removedTasks),
          changedTasks: withClient(changesByAdj.get(String(a.id)) ?? []) ?? [],
        },
      }))
    : []

  const bankAccounts = (bankAccountsRes.data || []) as { id: string; name: string; is_default: boolean | null }[]

  return (
    <PayrollClient
      bankAccounts={bankAccounts}
      // Every column is read (pay settings vary by employee), but the real name
      // is removed here, before anything is handed to the browser.
      employees={(employeesRes.data || []).map(row => { const out = { ...row }; delete out.name; return out })}
      payrollRecords={payrollRecords}
      advances={advances}
      credits={credits}
      deductions={deductions}
      contributionScores={contributionScores}
      allTasks={allTasks as any[]}
      ownershipAwards={ownershipAwards}
      payrollAdjustments={payrollAdjustments}
      showAmounts={vis.payrollAmounts}
    />
  )
}
