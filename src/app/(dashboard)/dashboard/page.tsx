import { createAdminClient, fetchAll, fetchAllParallel, stablePaginationQuery, columnExists } from '@/lib/supabase/server'
import { buildCreditLedger, creditSalaryJournalLines, fetchCreditMovements } from '@/lib/finance/credit-ledger'
import { getHistoricalAnalytics, getHistoricalEarnings } from '@/lib/analytics/cache'
import { mergeEarnings, type EarningsAggregate, type ScoreRow } from '@/lib/analytics/earnings'
import { buildView, type AnalyticsView } from '@/lib/analytics/view'
import { fetchJournalLines } from '@/lib/finance/journal'
import { computeCompanyOpsStrip, type CompanyOpsStrip } from '@/lib/finance/kpis'
import { recognisedRevenue, collectedAmount, badDebtLoss } from '@/lib/finance/invoice-revenue'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { navSections, isNavItemVisible } from '@/lib/nav-sections'
import { redirect } from 'next/navigation'
import { getPendingPricing } from '@/lib/pricing/pending'
import { PricingPendingBanner } from '@/components/pricing/pricing-pending-banner'
import { summarizeFollowups } from '@/lib/followups/grouping'
import { getMyNotifications } from '@/app/api/notifications/actions'
import DashboardClient from './dashboard-client'
import { toISODate, todayISO } from '@/lib/utils/local-date'
import { isDueToSend } from '@/lib/utils/invoice'
import { buildActionQueue, type ActionQueueItem } from '@/lib/dashboard/action-queue'
import { loadDepartmentFacts, type DepartmentFacts } from '@/lib/dashboard/department-facts'
import { operatingRows } from '@/lib/finance/cash-flow'
import { pendingPayByEmployee, type PendingPay } from '@/lib/dashboard/pending-pay'
import { loadUnitsStrip, type UnitsStrip } from '@/lib/units/dashboard-strip'
import { NEW_REQUEST_STATUSES } from '@/lib/requests/core'

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  // Service-role client for data — every query below is explicitly gated by
  // `isAdmin` or scoped by `employee_id = employeeId` at the application layer,
  // matching what RLS previously enforced. Saves the async cookies() hop and
  // the per-query RLS planning overhead on the database side.
  const supabase = createAdminClient()

  const todayStr = todayISO()
  // Analytics window: last 36 months — prevents unbounded 50K+ row fetches.
  // The dashboard "best month" insight operates within this window.
  const analyticsFrom = new Date()
  analyticsFrom.setMonth(analyticsFrom.getMonth() - 36)
  const analyticsFromStr =toISODate( analyticsFrom)
  // Display-widget window: last 90 days. Used by the active-tasks / to-be-invoiced
  // / unscored-done widgets which are intentionally "recent work" lists — older
  // rows would never surface in the UI anyway. Caps an otherwise unbounded fetch
  // of every non-cancelled task ever created.
  const displayFrom = new Date()
  displayFrom.setDate(displayFrom.getDate() - 90)
  const displayFromStr =toISODate( displayFrom)

  const me = await loadCurrentUser().catch(() => null)
  const isAdmin = me?.isAdmin ?? false
  const employeeId = me?.employeeId

  // `dashboard.view` gates this page. A user without it never sees a
  // "no access" notice — telling someone about a page they can't open is
  // noise. Send them to the first page their role DOES open, in sidebar
  // order (for a Designer, My Work). Safe from loops: the layout's denied-
  // route guard only ever redirects TO /dashboard, and the target here is a
  // page `isNavItemVisible` has already passed. The notice below is only for
  // the edge case of a role that opens nothing at all.
  const canViewDashboard = isAdmin || hasPermission(me, PERMS.DASHBOARD_VIEW)
  if (!canViewDashboard) {
    // A sidebar ROW first (My Work, Requests, Tasks…), not a tab or a page
    // with no row; any page they may open only if no row is theirs at all.
    const opens = (i: (typeof navSections)[number]['items'][number]) =>
      i.href !== '/dashboard' && isNavItemVisible(i, key => hasPermission(me, key), isAdmin)
    const items = navSections.flatMap(s => s.items)
    const landing = items.find(i => !i.tabOf && !i.hideInSidebar && opens(i)) ?? items.find(opens)
    if (landing) redirect(landing.href)
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
        <h1 className="text-lg font-semibold text-foreground">Nothing to show yet</h1>
        <p className="text-sm text-muted-foreground mt-1.5 max-w-sm">
          Your account hasn&apos;t been given access to any pages. Ask an admin to set up your role.
        </p>
      </div>
    )
  }

  // `dashboard.view_analytics` gates the employee KPI cards / breakdown /
  // activity chart further down (see dashboard-client.tsx). Admins bypass.
  const canViewAnalytics = isAdmin || hasPermission(me, PERMS.DASHBOARD_VIEW_ANALYTICS)

  // ── Streamed analytics promises ──────────────────────────────────────────────
  // The two heaviest queries (36-month analytics tasks + contribution scores) are
  // NOT awaited here. We kick the promises off eagerly — so their network round-
  // trips start immediately, in parallel with the awaited light queries below —
  // and pass them UNRESOLVED through to the client, where <Suspense> + React
  // `use()` unwrap them. This lets the dashboard shell (hero, today's focus,
  // period controls) paint before these queries finish. The resolved data is
  // byte-for-byte identical to before; only WHEN it lands on the client changes.
  // EGRESS: history comes from a CACHE, the current month comes live.
  //
  // This query used to pull every task of the last 36 months on every load —
  // and again on every router.refresh() a realtime event triggered. Months 2
  // through 36 cannot change, so almost all of it was the same bytes over and
  // over, and it GREW with every month of trading. Measured against
  // production (1,974 tasks): 634.7 KB per load became 6.4 KB, a 99% cut.
  // A cache rebuild costs 408 KB once per 24 hours, or once per back-dated
  // write into a closed month.
  //
  // The split is the whole design: the CURRENT month is never cached, because
  // a stale "this month" is the one staleness nobody would tolerate. Closed
  // months are cached for 24 hours and busted the moment a back-dated write
  // lands in one (src/lib/analytics/invalidate).
  //
  // `days` inside each aggregate keeps the trend graph and the short date
  // filters working at full daily resolution without carrying task rows.
  const currentMonth = todayISO().slice(0, 7)
  const analyticsFromMonth = analyticsFromStr.slice(0, 7)

  const analyticsViewPromise: Promise<AnalyticsView> = isAdmin
    ? Promise.all([
        getHistoricalAnalytics(analyticsFromMonth, currentMonth),
        fetchAll(supabase
          .from('tasks')
          .select('billing_amount_inr, quantity, task_date, status, is_billable, client_id, service_id')
          .not('status', 'eq', 'cancelled')
          // Deleted work is not done work. Without this the Job Value, Count,
          // Jobs Done chart and period comparisons all counted soft-deleted
          // tasks, so the dashboard read HIGHER than every money engine (which
          // all filter deleted_at) — July 2026 showed ₹28,650 against the
          // ownership basis of ₹26,500, a ₹2,150 gap of six deleted tasks.
          .is('deleted_at', null)
          .gte('task_date', `${currentMonth}-01`)
          .order('task_date', { ascending: true })),
        fetchAll(supabase.from('clients').select('id, name')),
        fetchAll(supabase.from('services').select('id, name')),
      ]).then(([historical, tasksRes, clientsRes, servicesRes]) => {
        type Named = { id: string; name: string }
        const clientById = new Map<string, Named>(
          ((clientsRes.data || []) as Named[]).map(c => [c.id, { id: c.id, name: c.name }]))
        const serviceById = new Map<string, Named>(
          ((servicesRes.data || []) as Named[]).map(x => [x.id, { id: x.id, name: x.name }]))
        type Row = {
          billing_amount_inr: number | null; quantity: number | null; task_date: string | null
          status: string | null; is_billable: boolean | null
          client_id: string | null; service_id: string | null
        }
        const live = ((tasksRes.data || []) as Row[]).map(t => ({
          task_date: t.task_date,
          billing_amount_inr: t.billing_amount_inr,
          quantity: t.quantity,
          is_billable: t.is_billable,
          status: t.status,
          client: t.client_id ? clientById.get(t.client_id) ?? null : null,
          service_id: t.service_id,
          service: t.service_id ? serviceById.get(t.service_id) ?? null : null,
        }))
        return buildView(historical, live)
      })
    : Promise.resolve(buildView([], []))

  // ── Team earnings ──────────────────────────────────────────────────────────
  // The largest query on this page: 5,470 score rows and 1.5 MB on the wire,
  // every load, to render four numbers per employee. Closed months are cached
  // as per-employee aggregates and only the current month is read live —
  // measured against production, 1,592 KB became 5 KB, a 99.7% cut.
  //
  // ADMIN ONLY. `unstable_cache` has no user in its key, so the employee
  // branch below must stay live and `employee_id`-scoped; caching it under a
  // shared key would serve one employee's earnings to another. See
  // `getHistoricalEarnings` for the full reasoning.
  //
  // `earningsDaysFrom` is how far back per-day detail is kept. Every preset
  // filter that cuts a month in half — today, yesterday, last 7, last 30 —
  // lands inside it; older whole months are answered from month rows.
  const earningsDaysFrom = (() => {
    const d = new Date(todayISO() + 'T12:00:00')
    d.setDate(d.getDate() - 62)
    return d.toISOString().slice(0, 10)
  })()

  const earningsPromise: Promise<EarningsAggregate> = isAdmin
    ? Promise.all([
        getHistoricalEarnings(analyticsFromMonth, currentMonth, earningsDaysFrom),
        // The live month, by TASK date — never `calculated_at`, which records
        // when the sum ran rather than when the work happened.
        fetchAll(supabase
          .from('contribution_scores')
          .select('employee_id, score_percentage, earnings_inr, task:tasks!inner(id, quantity, task_date)')
          .gte('tasks.task_date', `${currentMonth}-01`)
          .is('tasks.deleted_at', null)
          .not('tasks.status', 'eq', 'cancelled')
          .order('calculated_at', { ascending: false })
          .order('id', { ascending: true })),
      ]).then(([historical, liveRes]) =>
        mergeEarnings(historical, (liveRes.data || []) as unknown as ScoreRow[]))
    : Promise.resolve({ months: [], days: [], daysFrom: earningsDaysFrom })

  // Employee view only — their own rows, in full, because that view lists
  // individual contributions rather than totalling them.
  const scoresPromise: Promise<any[]> = isAdmin
    ? Promise.resolve([])
    : fetchAll(supabase
        .from('contribution_scores')
        .select('task_id, employee_id, score_percentage, earnings_inr, calculated_at, task:tasks!inner(id, quantity, task_date)')
        .eq('employee_id', employeeId)
        // As payroll: deleted tasks never count, and a cancelled task counts
        // unless it was cancelled with "do not honor" (a blank choice keeps scores).
        .is('tasks.deleted_at', null)
        .or('status.neq.cancelled,honor_contributions.is.null,honor_contributions.is.true', { referencedTable: 'tasks' })
        .gte('calculated_at', analyticsFromStr)
        .order('calculated_at', { ascending: false })
        .order('id', { ascending: true })).then(r => r.data || [])

  // Migration 20261016100000 — selecting a column that does not exist would
  // fail the whole cash-book query, so ask first.
  const hasReversalColumn = isAdmin && await columnExists(supabase, 'cashbook_entries', 'reversal_of')

  // ── Everything below the main batch used to run AFTER it, one await at a
  // time: credit movements, pending pricing, notifications, requests, the
  // billing queue, my actions, the finance journal — seven more round trips
  // in a row, each ~50 ms on Vercel and ~380 ms from a laptop. None of them
  // needs the batch's results, so they start here and land with it. Only the
  // follow-up counts genuinely need the invoices, and they stay after.
  const canSeePricing = isAdmin || !!me?.permissions?.has('tasks.view_pricing')
  const canReviewRequests = isAdmin
    || hasPermission(me, PERMS.REQUESTS_REVIEW)
    || hasPermission(me, PERMS.REQUESTS_MANAGE)
  const canSeeInvoices = isAdmin || hasPermission(me, PERMS.BILLING_VIEW_INVOICES)

  // Admin only. Every figure it feeds (credit outstanding, total expected cash,
  // the Company Ops strip) is admin-only on screen, but `stats` is serialised
  // into the page for whoever opens it — so reading this for a non-admin with
  // dashboard access shipped the company's credit total in the payload.
  const creditMovementsPromise: Promise<Awaited<ReturnType<typeof fetchCreditMovements>>> = isAdmin
    ? fetchCreditMovements(supabase)
    : Promise.resolve([])
  const pendingPricingPromise = canSeePricing
    ? getPendingPricing(supabase)
    : Promise.resolve({ clients: [], services: [], total: 0 })
  // Notifications are the viewer's OWN unread mail, addressed to them by id.
  // Gating that on isAdmin was simply a bug: an employee never saw a count for
  // messages that were already theirs to read.
  const notifPromise = getMyNotifications(5).catch(() => null)
  const pendingRequestsPromise: Promise<{ count: number; items: { id: string; title: string }[] }> = canReviewRequests
    ? (async () => {
        try {
          // The Requests page's New tab list, counted exactly (not capped).
          const { data: reqRows, count } = await supabase
            .from('task_requests')
            .select('id, title', { count: 'exact' })
            .in('status', NEW_REQUEST_STATUSES)
            .order('created_at', { ascending: true })
            .limit(3)
          return { count: count ?? reqRows?.length ?? 0, items: reqRows || [] }
        } catch { return { count: 0, items: [] } /* table not migrated yet */ }
      })()
    : Promise.resolve({ count: 0, items: [] })
  // Billing buckets for a non-admin who holds billing.view_invoices.
  //
  // Counts and invoice numbers only — never an amount column. The queue needs
  // "twelve are overdue", not what they are worth, and selecting no money
  // fields means this cannot leak a portfolio total to someone holding
  // view_invoices without view_totals. Admins already have both figures from
  // the full invoice fetch, so this runs only for everyone else.
  const billingQueuePromise = (!isAdmin && canSeeInvoices)
    ? (async () => {
        try {
          // Sent and part-paid only, as for admins: a draft is not overdue, and
          // written-off invoices are `bad_debt` (there is no `written_off`).
          const [overdueRes, draftRes] = await Promise.all([
            supabase.from('invoices')
              .select('invoice_number, due_date', { count: 'exact' })
              .in('status', ['sent', 'partial', 'overdue'])
              .lt('due_date', todayStr)
              .order('due_date', { ascending: true })
              .limit(3),
            supabase.from('invoices')
              .select('invoice_number', { count: 'exact' })
              .eq('status', 'draft')
              .order('issue_date', { ascending: true })
              .limit(3),
          ])
          return {
            overdue: overdueRes.count ?? 0,
            drafts: draftRes.count ?? 0,
            overdueSample: (overdueRes.data || []).map((r: { invoice_number: string | null }) => r.invoice_number).filter((n): n is string => !!n),
            draftSample: (draftRes.data || []).map((r: { invoice_number: string | null }) => r.invoice_number).filter((n): n is string => !!n),
          }
        } catch { return { overdue: 0, drafts: 0, overdueSample: [] as string[], draftSample: [] as string[] } }
      })()
    : Promise.resolve({ overdue: 0, drafts: 0, overdueSample: [] as string[], draftSample: [] as string[] })
  // ── My pending actions (employee view) ───────────────────────────────────
  // What needs THIS employee's attention right now: open tasks assigned to
  // them + done tasks where they haven't logged their contribution yet.
  // Bounded to the 90-day display window like the other widgets.
  const myActionsPromise: Promise<{ active: any[]; needContribution: any[] }> = (!isAdmin && employeeId)
    ? (async () => {
        try {
          const { data: assigns } = await supabase
            .from('task_assignments')
            .select('task_id, task:tasks!inner(id, task_number, title, status, task_date, deleted_at, client:clients(id, name))')
            .eq('employee_id', employeeId)
            .is('task.deleted_at', null)
            .gte('task.task_date', displayFromStr)
          const rows = (assigns || []).map((a: any) => a.task).filter(Boolean)
          const ids = rows.map((t: any) => t.id)
          let contributed = new Set<string>()
          if (ids.length) {
            const { data: contribs } = await supabase
              .from('contributions')
              .select('task_id')
              .eq('employee_id', employeeId)
              .gt('value', 0)
              .in('task_id', ids)
            contributed = new Set((contribs || []).map((c: any) => c.task_id))
          }
          return {
            active: rows
              .filter((t: any) => t.status === 'pending' || t.status === 'in_progress')
              .sort((a: any, b: any) => (a.task_date || '').localeCompare(b.task_date || '')),
            needContribution: rows
              .filter((t: any) => t.status === 'done' && !contributed.has(t.id))
              .sort((a: any, b: any) => (b.task_date || '').localeCompare(a.task_date || '')),
          }
        } catch { return { active: [], needContribution: [] } /* defensive — widget simply stays hidden */ }
      })()
    : Promise.resolve({ active: [], needContribution: [] })
  // Company Ops strip inputs (Finance Engine). Admin-only. Trailing 4 months
  // covers the 3-month burn window. Tolerant of the unapplied scope migration
  // — a null journal hides the strip.
  const stripFrom = (() => { const now = new Date(); return toISODate(new Date(now.getFullYear(), now.getMonth() - 3, 1)) })()
  const journalPromise = isAdmin
    ? fetchJournalLines(supabase, { from: stripFrom }).catch(() => null)
    : Promise.resolve(null)

  // Cashbook — admin only, all-time for accurate bank balance calculation.
  // Filter out soft-deleted entries so deleted/edited entries don't appear
  // in the dashboard Cash Flow widget or distort the bank balance.
  // transfer_ref / reversal_of let the Income and Outflow figures leave out
  // internal transfers and net returned payments, and the category's
  // statement section lets them leave out credit, capital and drawings
  // (lib/finance/cash-flow). Bank balance still sums every row.
  //
  // Its own promise, started here, for two reasons. The pages are requested
  // together instead of one after another (the table is past 1,000 rows, so
  // fetchAll was a chain of round trips inside the batch the shell waits on).
  // And the department panel below needs these rows: handed the promise, it
  // starts its own reads NOW, beside the batch, instead of after it.
  const cashbookPromise: ReturnType<typeof fetchAll> = isAdmin
    ? fetchAllParallel(() => supabase
        .from('cashbook_entries')
        .select(`id, type, amount_inr, entry_date, description, transfer_ref${hasReversalColumn ? ', reversal_of' : ''}, category:cashbook_categories(statement_section)`)
        .is('deleted_at', null)
        .order('entry_date', { ascending: true })
        .order('id', { ascending: true }), 4)
    : Promise.resolve({ data: [] })

  // Department panel — streamed like the analytics view, so it never holds up
  // the shell. Null (panel hidden) for non-admins or if a read fails.
  const departmentFactsPromise: Promise<DepartmentFacts | null> = isAdmin
    ? loadDepartmentFacts(
        supabase,
        cashbookPromise.then(r => operatingRows((r.data || []) as any[])),
        analyticsFromStr,
      ).catch(e => {
        console.error('[dashboard] department facts:', e instanceof Error ? e.message : e)
        return null
      })
    : Promise.resolve(null)

  // Units this month (Departments & Brands) — streamed the same way; hidden
  // (null) for non-admins, when there are no units, or if a read fails.
  const unitsStripPromise: Promise<UnitsStrip | null> = isAdmin
    ? loadUnitsStrip(supabase, [{ from: todayISO().slice(0, 7), to: todayISO().slice(0, 7) }]).catch(e => {
        console.error('[dashboard] units strip:', e instanceof Error ? e.message : e)
        return null
      })
    : Promise.resolve(null)

  // Payslips generated but not yet paid, per employee — what the company still
  // owes the team. A balance, not a period figure, so it ignores the date
  // filter. Admin only; a failed read just hides the line. Streamed, and
  // started here so it does not wait for the batch it never depended on.
  const pendingPayPromise: Promise<Record<string, PendingPay>> = isAdmin
    ? Promise.resolve(fetchAll(supabase.from('payroll')
        .select('employee_id, month, year, payslip_number, net_salary, commission_earned, ownership_earned')
        .eq('status', 'pending')
        .order('year').order('month').order('id')))
        .then(res => {
          if (res.error) throw new Error(res.error.message)
          return pendingPayByEmployee((res.data || []) as any[])
        })
        .catch(e => {
          console.error('[dashboard] pending pay:', e instanceof Error ? e.message : e)
          return {}
        })
    : Promise.resolve({})

  // Invoices — admin only. Its own promise so the follow-up read, the one
  // thing that genuinely needs the invoice ids, starts the moment they land
  // rather than after the slowest member of the batch.
  const invoicesPromise: ReturnType<typeof fetchAll> = isAdmin
    ? fetchAll(supabase
        .from('invoices')
        .select('id, invoice_number, total_amount, paid_amount, total_amount_inr, paid_amount_inr, exchange_rate, status, currency, due_date, issue_date, client:clients(id, name)')
        .order('due_date', { ascending: true })
        .order('id', { ascending: true }))
    : Promise.resolve({ data: [] })

  // ── Follow-up widget counts (admin only) ─────────────────────────────────────
  // Uses the SAME classifier as the Follow-ups page so counts never drift.
  // Defensive: if invoice_followups doesn't exist yet, fu is null → counts fall
  // back to status-only buckets (drafts→to-send, overdue→urgent), still useful.
  const followupCountsPromise: Promise<{ needsSent: number; urgent: number; regular: number }> = isAdmin
    ? invoicesPromise.then(async res => {
        const pendingForFollowup = (res.data || []).filter(i =>
          ['draft', 'reviewed', 'sent', 'partial', 'overdue'].includes(i.status))
        if (!pendingForFollowup.length) return { needsSent: 0, urgent: 0, regular: 0 }
        const { data: fu } = await supabase
          .from('invoice_followups')
          .select('id, invoice_id, promised_date, next_followup_date, created_at')
          .in('invoice_id', pendingForFollowup.map(i => i.id))
        return summarizeFollowups(pendingForFollowup as any[], (fu || []) as any[])
      })
    : Promise.resolve({ needsSent: 0, urgent: 0, regular: 0 })

  // Only fetch invoices, cashbook, and all payroll history if admin
  const [
    invoicesRes,
    exchangeRatesRes,
    cashbookRes,
    displayTasksRes,
    employeesRes,
    scoredTaskIdsRes,
    todayTasksRes,
    payrollRes,
    creditMovements,
    pendingPricing,
    notifRes,
    pendingRequests,
    billingQueue,
    myActions,
    journal,
    followupCounts,
  ] = await Promise.all([
    invoicesPromise,

    // Live exchange rates — used by the FX toggle on the dashboard (pure UI, no DB writes).
    // Small table (~10 rows), negligible overhead. Non-admins get an empty array.
    isAdmin
      ? supabase.from('exchange_rates').select('currency, rate_to_inr')
      : Promise.resolve({ data: [] }),

    cashbookPromise,

    // Display tasks (used for widgets: active, overdue, to-be-invoiced) — admin only.
    // Bounded to 90 days because the widgets surface "recent work" and would never
    // show older rows in the UI anyway. Without this cap, the query was pulling
    // every non-cancelled task ever — easily 10k+ rows on a mature account.
    isAdmin
      ? fetchAll(stablePaginationQuery(supabase
          .from('tasks')
          .select('id, title, status, billing_amount_inr, task_date, client:clients(id, name), service:services!service_id(id, name)')
          .not('status', 'eq', 'cancelled')
          .is('deleted_at', null)
          .gte('task_date', displayFromStr)
          .order('task_date', { ascending: false })))
      : Promise.resolve({ data: [] }),

    isAdmin
      ? fetchAll(stablePaginationQuery(supabase
          .from('employees')
          .select('id, cqid, performance_rating, role')
          .eq('is_active', true)
          .order('cqid')))
      : Promise.resolve({ data: [] }),

    // Scored task IDs — used to detect "unscored done tasks" in displayTasks.
    //
    // Only the scores of tasks inside the display window. This used to read
    // every score of the last 36 months to answer a question about the last
    // 90 days: 5,683 rows on 15 Nov 2026, six pages fetched ONE AFTER ANOTHER
    // (~2.3 s from a laptop) inside the batch the dashboard shell waits on —
    // the single slowest thing on the page, and growing every month. The
    // display tasks are all dated on or after `displayFromStr`, so their
    // scores are exactly the ones this filter keeps; pages are requested
    // together.
    isAdmin
      ? fetchAllParallel(() => supabase.from('contribution_scores')
          .select('task_id, tasks!inner(task_date)')
          .gte('tasks.task_date', displayFromStr)
          .order('id', { ascending: true }), 3)
      : Promise.resolve({ data: [] }),

    // Today's tasks — admin dashboard widget only
    isAdmin
      ? supabase
          .from('tasks')
          .select('id, title, status, billing_amount_inr, task_date, client:clients(id, name), service:services!service_id(id, name)')
          .eq('task_date', todayStr)
          // Same omission as the analytics query above — a task deleted today
          // would still sit in the Today's Focus widget asking to be worked on.
          .is('deleted_at', null)
          .order('status')
      : Promise.resolve({ data: [] }),

    // Payroll: if employee, only their own (last 36 months); admin gets 24 most recent.
    isAdmin
      ? supabase
          .from('payroll')
          .select('month, year, base_salary, commission_earned, net_salary, status')
          .order('year', { ascending: false })
          .order('month', { ascending: false })
          .limit(24)
      : supabase
          .from('payroll')
          .select('month, year, base_salary, commission_earned, net_salary, status')
          .eq('employee_id', employeeId)
          .eq('status', 'paid')
          .order('year', { ascending: false })
          .order('month', { ascending: false })
          .limit(36),
    creditMovementsPromise,
    pendingPricingPromise,
    notifPromise,
    pendingRequestsPromise,
    billingQueuePromise,
    myActionsPromise,
    journalPromise,
    followupCountsPromise,
  ])

  const invoices           = invoicesRes.data || []
  const exchangeRates      = exchangeRatesRes.data || []
  const allCashbook        = cashbookRes.data || []
  const displayTasks       = displayTasksRes.data || []
  const employees          = employeesRes.data || []
  const scoredTaskIds      = new Set((scoredTaskIdsRes.data || []).map((r: any) => r.task_id))
  const todayTasks         = todayTasksRes.data || []
  const payrollRecords     = payrollRes.data || []

  const today = new Date()

  // ── Bank balance ────────────────────────────────────────────────────────────
  const bankBalance = allCashbook.reduce((s, e) =>
    e.type === 'inflow' ? s + (e.amount_inr || 0) : s - (e.amount_inr || 0), 0)

  // ── Credit given, still owed ────────────────────────────────────────────
  //
  // Money lent out is money expected back, which makes it expected cash in
  // exactly the way an unpaid invoice is. It is NOT in the bank balance —
  // the cash already left — so without this it vanishes from the figure
  // entirely: out of the bank, out of P&L (correctly, a loan is not a
  // cost), and out of what the business expects to have.
  //
  // Only the OUTSTANDING part. A credit converted to the owner's share or
  // to somebody's pay is spent, not owed, and counting it here would
  // promise cash that is never arriving.
  const creditOutstanding = buildCreditLedger(creditMovements).totalOutstandingInr

  // ── Invoice stats (no double-counting) ──────────────────────────────────────
  // Sent/partial/overdue = money already claimed, waiting collection
  const sentInvoices     = invoices.filter(i => ['sent', 'partial', 'overdue'].includes(i.status))
  const draftInvoices    = invoices.filter(i => ['draft', 'reviewed'].includes(i.status))
  const paidInvoices     = invoices.filter(i => i.status === 'paid')

  // Company financial summaries are always in INR. Use the INR snapshot columns
  // (total_amount_inr / paid_amount_inr) so foreign-currency invoices are not
  // summed as if they were rupees. Falls back to the raw amount for INR invoices
  // and pre-migration rows (where the snapshot equals the invoice-currency value).
  const invTotalInr = (i: any) => i.total_amount_inr ?? i.total_amount ?? 0
  const invPaidInr  = (i: any) => i.paid_amount_inr ?? i.paid_amount ?? 0

  // Revenue we may honestly claim: a written-off invoice counts only for what it
  // actually collected, and unsent drafts aren't revenue at all. Counting a
  // write-off at full value here used to overstate the headline by the loss.
  const totalBilled   = invoices.reduce((s, i) => s + recognisedRevenue(i), 0)
  const totalPaid     = invoices.reduce((s, i) => s + collectedAmount(i), 0)
  const badDebtInr    = invoices.reduce((s, i) => s + badDebtLoss(i), 0)
  // Outstanding = unpaid from invoices already sent to clients (not drafts)
  const outstanding   = sentInvoices.reduce((s, i) => s + Math.max(0, invTotalInr(i) - invPaidInr(i)), 0)
  // Sub-figure: outstanding from invoices ISSUED this calendar month — shows
  // current-month receivable activity without hiding older receivables from
  // the headline Outstanding total.
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1)
  const outstandingThisMonth = sentInvoices.reduce((s, i) => {
    const iss = i.issue_date ? new Date(i.issue_date) : null
    if (!iss || isNaN(iss.getTime()) || iss < monthStart) return s
    return s + Math.max(0, invTotalInr(i) - invPaidInr(i))
  }, 0)

  // To be invoiced = draft + reviewed totals (prepared but not sent yet)
  const toBeInvoicedAmount = draftInvoices.reduce((s, i) => s + invTotalInr(i), 0)
  // Of those, the ones due to send today — the same rule as Invoices' "Ready to
  // send" and Business Health (isDueToSend). Smart Focus is a to-do list, so it
  // counts these: next month's drafts are still collecting work.
  const readyDrafts = draftInvoices.filter(i => isDueToSend(i, todayISO()))
  const readyToSendAmount = readyDrafts.reduce((s, i) => s + invTotalInr(i), 0)

  const effectiveDue = (i: any): Date => {
    if (i.due_date) { const d = new Date(i.due_date); if (!isNaN(d.getTime())) return d }
    if (i.issue_date) { const d = new Date(i.issue_date); if (!isNaN(d.getTime())) { d.setDate(d.getDate() + 30); return d } }
    return new Date(8640000000000000) // far future — never overdue
  }
  // Only invoices the client has received can be overdue. A draft past its
  // date is still To Be Invoiced; counting it here too put the same money in
  // two cards (INV-2611-015, ₹7,750, 2026-10-23).
  const overdueInvoices  = sentInvoices.filter(i => effectiveDue(i) < today)
  const dueInvoices      = invoices.filter(i => ['sent','partial'].includes(i.status) && effectiveDue(i) >= today)

  // ── Task stats ───────────────────────────────────────────────────────────────
  // toBeInvoiced = done tasks not yet in any invoice (billing_cycle=none clients)
  const toBeInvoiced     = displayTasks.filter(t => t.status === 'done' && (t.billing_amount_inr || 0) > 0)
  const unscoredDoneTasks = displayTasks.filter(t => t.status === 'done' && !scoredTaskIds.has(t.id))
  const activeTasks      = displayTasks.filter(t => t.status === 'pending' || t.status === 'in_progress')

  // ── Action-queue extras ─────────────────────────────────────────────────────
  // Everything else this section needs (overdueInvoices, draftInvoices,
  // unscoredDoneTasks, payrollRecords) is ALREADY computed above — these are
  // the only genuinely new, lightweight reads.
  //
  // These used to sit behind `if (isAdmin)`, which left the two roles the
  // agency actually runs on with an empty dashboard: an accounts person could
  // not see the overdue queue that is their whole job, and a manager could not
  // see the approvals queued on them by name. Each read is now gated on the
  // permission that governs the data it returns.
  const notifications: { rows: any[]; unreadCount: number } =
    (notifRes?.ok && notifRes.data) ? notifRes.data : { rows: [], unreadCount: 0 }
  const draftInvoicesSample = readyDrafts.slice(0, 3).map(i => `${i.invoice_number} — ${i.client?.name || ''}`)

  const payrollPendingCount = isAdmin ? payrollRecords.filter((p: any) => p.status === 'pending').length : 0

  // The non-admin action queue. Admins keep the existing Smart Focus grid,
  // which is already wired to the full dataset they fetch above; this fills the
  // gap for everyone else, from the same buckets and in the same order.
  const actionQueue: ActionQueueItem[] = isAdmin ? [] : buildActionQueue(
    {
      isAdmin,
      billing: canSeeInvoices,
      requestsReview: canReviewRequests,
      payroll: hasPermission(me, PERMS.PAYROLL_VIEW),
      contributionsAll: hasPermission(me, PERMS.CONTRIBUTIONS_VIEW_ALL),
      hasEmployeeRecord: !!employeeId,
    },
    {
      overdueInvoices: billingQueue.overdue,
      draftsToSend: billingQueue.drafts,
      requestsAwaiting: pendingRequests.count,
      myContributions: myActions.needContribution.length,
      myTasks: myActions.active.length,
      unreadNotifications: notifications.unreadCount,
    },
    {
      overdue_invoices: billingQueue.overdueSample,
      drafts_to_send: billingQueue.draftSample,
      requests_awaiting: pendingRequests.items.map(r => r.title),
      my_contributions: myActions.needContribution.slice(0, 3).map((t: { title: string }) => t.title),
      my_tasks: myActions.active.slice(0, 3).map((t: { title: string }) => t.title),
    },
  )

  // ── Company Ops strip (Finance Engine) ────────────────────────────────────
  // Admin-only. Trailing 4 months covers the 3-month burn window; untriaged
  // count is window-scoped (the Company Operations report shows the full queue).
  // Tolerant of the unapplied scope migration — the strip simply stays hidden.
  let companyOps: CompanyOpsStrip | null = null
  if (isAdmin && journal) {
    try {
      const now = new Date()
      const thisMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
      // Credit converted to salary is payroll spend with no cashbook entry.
      // The Company Operations report adds it the same way; leaving it out
      // here is how this strip and that report end up disagreeing.
      companyOps = computeCompanyOpsStrip(
        // Same window as the journal fetch — an older conversion would add a
        // month the strip never meant to cover.
        [...journal, ...creditSalaryJournalLines(creditMovements).filter(l => l.date >= stripFrom)],
        { month: thisMonthKey, bankBalanceInr: bankBalance },
      )
    } catch { /* finance engine unavailable (pre-migration) — strip hidden */ }
  }

  return (
    <>
    {/* The pricing alert goes under the page title (DashboardClient's
        notice slot), not above the whole header bar. */}
    <DashboardClient
      notice={canSeePricing ? <PricingPendingBanner clients={pendingPricing.clients} services={pendingPricing.services} /> : null}
      invoices={invoices as any[]}
      overdueInvoices={overdueInvoices as any[]}
      dueInvoices={dueInvoices as any[]}
      allCashbook={allCashbook as any[]}
      displayTasks={displayTasks as any[]}
      analyticsViewPromise={analyticsViewPromise}
      departmentFactsPromise={departmentFactsPromise}
      unitsStripPromise={unitsStripPromise}
      pendingPayPromise={pendingPayPromise}
      todayTasks={todayTasks as any[]}
      unscoredDoneTasks={unscoredDoneTasks as any[]}
      activeTasks={activeTasks.slice(0, 12) as any[]}
      toBeInvoiced={toBeInvoiced as any[]}
      employees={employees as any[]}
      scoresPromise={scoresPromise}
      earningsPromise={earningsPromise}
      payrollRecords={payrollRecords as any[]}
      todayStr={todayStr}
      pendingContribCount={myActions.needContribution.length}
      myActions={myActions}
      stats={{
        totalBilled,
        totalPaid,
        badDebtInr,
        outstanding,
        outstandingThisMonth,
        bankBalance,
        overdueCount:        overdueInvoices.length,
        overdueAmount:       overdueInvoices.reduce((s, i) => s + Math.max(0, invTotalInr(i) - invPaidInr(i)), 0),
        dueCount:            dueInvoices.length,
        dueAmount:           dueInvoices.reduce((s, i) => s + (invTotalInr(i) - invPaidInr(i)), 0),
        toBeInvoicedCount:   draftInvoices.length,
        toBeInvoicedAmount,
        readyToSendCount:    readyDrafts.length,
        readyToSendAmount,
        creditOutstanding,
        totalExpectedCash:   bankBalance + outstanding + toBeInvoicedAmount + creditOutstanding,
        totalDues:           overdueInvoices.length + dueInvoices.length + toBeInvoiced.length,
      }}
      exchangeRates={exchangeRates as any[]}
      isAdmin={isAdmin}
      followupCounts={followupCounts}
      notifications={notifications}
      pendingRequests={pendingRequests}
      draftInvoicesSample={draftInvoicesSample}
      actionQueue={actionQueue}
      payrollPendingCount={payrollPendingCount}
      companyOps={companyOps}
      canViewAnalytics={canViewAnalytics}
    />
    </>
  )
}
