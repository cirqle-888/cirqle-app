'use client'

// ─────────────────────────────────────────────────────────────────────────────
// Admin dashboard — streamed analytics
//
// This is the heavy, below-the-fold half of the admin dashboard. It is rendered
// inside a <Suspense> boundary in `dashboard-client.tsx`, and the two biggest
// queries (`analyticsViewPromise` = 36mo aggregates + the live month, and
// `earningsPromise` = per-employee earnings aggregates) arrive here as unresolved
// promises** that we unwrap with React's `use()`. Until they resolve, the shell
// (header, period selector, Today's Focus, Expected-Cash hero) is already
// painted and interactive; this section streams in when the data is ready.
//
// Every calculation (`useMemo`) and every rendered element below is an
// unmodified move from the previous monolithic `DashboardClient` — only the
// data-fetch timing changed.
// ─────────────────────────────────────────────────────────────────────────────

import { Suspense, useState, useMemo, useCallback, use } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { matchesDateFilter, getDateFilterLabel } from '@/components/ui/date-filter'
import { sliceView, type AnalyticsView } from '@/lib/analytics/view'
import { dateFilterWindow, dateFilterWindows } from '@/lib/analytics/window'
import { sliceEarnings, sliceEarningsMulti, type EarningsAggregate } from '@/lib/analytics/earnings'
import type { DateFilterValue } from '@/components/ui/date-filter'
import {
  TrendingUp, TrendingDown, DollarSign, Clock, AlertTriangle,
  ClipboardList, ArrowRight, CheckCircle, ChevronRight,
  FileText, BarChart2, BarChart3, Calendar, Star, Users, Trophy, Briefcase,
} from 'lucide-react'
import { usePrivacy } from '@/contexts/privacy-context'
import {
  fmt, fmtFull, fmtDate, daysLate, daysToGo, getPeriodKey, getPeriodLabel,
  StatusBadge, IncomeOutflowBar, JobsDoneBar, DashboardTrendGraph,
  WEEKDAY, MONTH_NAMES, FULL_MONTHS,
} from './dashboard-utils'
import type { Granularity, PulseTab, DrawerType } from './dashboard-utils'
import { cashFlowContribution, cashFlowTotals, operatingRows } from '@/lib/finance/cash-flow'
import { DepartmentFlowsPanel } from './_department-flows'
import { PendingPayPanel } from './_pending-pay-panel'
import { monthStartISO, monthEndISO, todayISO } from '@/lib/utils/local-date'
import type { DepartmentFacts } from '@/lib/dashboard/department-facts'

// ─────────────────────────────────────────────────────────────────────────────
// Props
// ─────────────────────────────────────────────────────────────────────────────
interface DashboardAnalyticsProps {
  // Heavy, deferred queries — passed as unresolved promises, unwrapped with use()
  analyticsViewPromise: Promise<AnalyticsView>
  departmentFactsPromise: Promise<DepartmentFacts | null>
  pendingPayPromise: Promise<Record<string, import('@/lib/dashboard/pending-pay').PendingPay>>
  earningsPromise: Promise<EarningsAggregate>
  // Light data (already awaited on the server, needed for the analytics widgets)
  stats: {
    totalBilled: number; totalPaid: number; outstanding: number; outstandingThisMonth: number; bankBalance: number
    overdueCount: number; overdueAmount: number
    dueCount: number; dueAmount: number
    toBeInvoicedCount: number; toBeInvoicedAmount: number
    totalExpectedCash: number; totalDues: number
    /** Credit given that is still owed — see lib/finance/credit-ledger.ts. */
    creditOutstanding?: number
  }
  invoices: any[]; overdueInvoices: any[]; dueInvoices: any[]
  allCashbook: any[]; activeTasks: any[]; toBeInvoiced: any[]
  employees: any[]; payrollRecords: any[]
  // Shared state owned by the shell
  dateFilter: DateFilterValue
  granularity: Granularity
  setDrawer: React.Dispatch<React.SetStateAction<DrawerType>>
  displayFull?: boolean
  /** Company Ops strip (Finance Engine) — null pre-scope-migration. */
  companyOps?: import('@/lib/finance/kpis').CompanyOpsStrip | null
}

// ─────────────────────────────────────────────────────────────────────────────
// Main streamed component
// ─────────────────────────────────────────────────────────────────────────────
export default function DashboardAnalytics({
  analyticsViewPromise, departmentFactsPromise, pendingPayPromise, earningsPromise,
  stats, invoices, overdueInvoices, dueInvoices, allCashbook,
  activeTasks, toBeInvoiced, employees, payrollRecords,
  dateFilter, granularity, setDrawer, displayFull,
  companyOps = null,
}: DashboardAnalyticsProps) {
  // ── Unwrap the streamed promises (suspends until resolved) ──────────────────
  // History arrives pre-aggregated from cache, the current month live; the
  // seam is sealed in buildView, so nothing below knows which half it reads.
  const view = use(analyticsViewPromise)
  const earnings          = use(earningsPromise)
  const pendingPay        = use(pendingPayPromise)

  const f = displayFull ? fmtFull : fmt
  const router = useRouter()

  const { dn } = usePrivacy()
  const [pulseTab, setPulseTab] = useState<PulseTab>('trends')

  const periodLabel = dateFilter ? getDateFilterLabel(dateFilter) : 'All time'

  // ── Cashbook filtered by dateFilter ───────────────────────────────────────
  const filteredCashbook = useMemo(() => {
    if (!dateFilter) return allCashbook
    return allCashbook.filter(e => matchesDateFilter(e.entry_date, dateFilter))
  }, [allCashbook, dateFilter])

  // Income / outflow, not movement: internal transfers count as neither, a
  // returned payment nets against what it returns, and credit given/returned,
  // capital and drawings are not income or spending (lib/finance/cash-flow).
  // The Cash Flow list still shows every entry.
  const opCashbook = useMemo(() => operatingRows(allCashbook), [allCashbook])
  const opFiltered = useMemo(() => operatingRows(filteredCashbook), [filteredCashbook])
  const { inflow: periodInflow, outflow: periodOutflow, net: netCash } = cashFlowTotals(opFiltered)
  const deptWindow = useMemo(() => dateFilterWindow(dateFilter), [dateFilter])
  // The Departments panel can also pick its own period; its outflow has to be
  // the operating outflow of that same window.
  const outflowFor = useCallback((w: { from: string; to: string } | null) => cashFlowTotals(
    w ? opCashbook.filter(e => e.entry_date >= w.from && e.entry_date <= w.to) : opCashbook,
  ).outflow, [opCashbook])

  // ── Trend chart data ───────────────────────────────────────────────────────
  const trendData = useMemo(() => {
    const map: Record<string, { inflow: number; outflow: number; taskValue: number; taskCount: number }> = {}
    const src = dateFilter ? opFiltered : opCashbook
    src.forEach(e => {
      const k = getPeriodKey(e.entry_date, granularity)
      if (!k) return
      if (!map[k]) map[k] = { inflow: 0, outflow: 0, taskValue: 0, taskCount: 0 }
      const c = cashFlowContribution(e)
      map[k].inflow  += c.inflow
      map[k].outflow += c.outflow
    })
    // Day totals, not task rows — same buckets, a fraction of the payload.
    const daySrc = dateFilter ? view.days.filter(d => matchesDateFilter(d.date, dateFilter)) : view.days
    daySrc.forEach(d => {
      const k = getPeriodKey(d.date, granularity)
      if (!k) return
      if (!map[k]) map[k] = { inflow: 0, outflow: 0, taskValue: 0, taskCount: 0 }
      map[k].taskValue += d.value
      map[k].taskCount += d.count
    })
    return Object.entries(map)
      .sort(([a],[b]) => a.localeCompare(b))
      .map(([k, v]) => ({
        period: getPeriodLabel(k, granularity),
        inflow: Math.round(v.inflow), outflow: Math.round(v.outflow),
        net: Math.round(v.inflow - v.outflow),
        taskValue: Math.round(v.taskValue), taskCount: v.taskCount,
      }))
      .slice(-24) // last 24 periods
  }, [opCashbook, opFiltered, view, dateFilter, granularity])

  // ── Current period vs previous comparison ─────────────────────────────────
  const periodComparison = useMemo(() => {
    const cur = trendData[trendData.length - 1]
    const prev = trendData[trendData.length - 2]
    if (!cur) return null
    const incomeChange = prev?.inflow ? Math.round(((cur.inflow - prev.inflow) / prev.inflow) * 100) : null
    const taskChange   = prev?.taskCount ? cur.taskCount - prev.taskCount : null
    const valueChange  = prev?.taskValue ? Math.round(((cur.taskValue - prev.taskValue) / prev.taskValue) * 100) : null
    return { cur, prev, incomeChange, taskChange, valueChange }
  }, [trendData])

  // ── Insights analytics ─────────────────────────────────────────────────────
  // The window the whole panel reads. Without a filter it is the full 36
  // months; with one, day rows narrow it exactly.
  const scoped = useMemo(() => {
    // Several windows when months with gaps are ticked (Jan + Mar).
    const w = dateFilterWindows(dateFilter)
    return w ? sliceView(view, w) : { ...view, clientSplitExact: true }
  }, [view, dateFilter])

  // ── Cashbook insights (one-pass replacement for bestMonth + bestWeekday + avgDailyIncome) ──
  // Previously this section ran 3 separate full scans of `allCashbook` (which
  // can be thousands of rows). Collapsing to one pass keeps render time linear
  // in the input regardless of how many derived stats we surface.
  const cashbookInsights = useMemo(() => {
    const monthInflow:   Record<string, number> = {}
    const weekdayInflow: Record<number, number> = {}
    const inflowDays = new Set<string>()
    let totalInflow = 0

    for (const e of opCashbook) {
      // Income only: not a transfer leg, and a refunded receipt subtracts.
      const amt = cashFlowContribution(e).inflow
      if (amt === 0) continue
      if (amt > 0) inflowDays.add(e.entry_date)
      totalInflow += amt
      const monthKey = e.entry_date?.slice(0, 7)
      if (monthKey) monthInflow[monthKey] = (monthInflow[monthKey] || 0) + amt
      if (e.entry_date) {
        const wd = new Date(e.entry_date + 'T12:00:00').getDay()
        weekdayInflow[wd] = (weekdayInflow[wd] || 0) + amt
      }
    }

    let bestMonth: { label: string; amount: number } | null = null
    let topMonth: [string, number] | null = null
    for (const entry of Object.entries(monthInflow)) {
      if (!topMonth || entry[1] > topMonth[1]) topMonth = entry as [string, number]
    }
    if (topMonth) {
      const [y, m] = topMonth[0].split('-')
      bestMonth = { label: `${MONTH_NAMES[parseInt(m) - 1]} ${y}`, amount: topMonth[1] }
    }

    let bestWeekday: { label: string; amount: number } | null = null
    let topWd: [string, number] | null = null
    for (const entry of Object.entries(weekdayInflow)) {
      if (!topWd || entry[1] > topWd[1]) topWd = entry as [string, number]
    }
    if (topWd) bestWeekday = { label: WEEKDAY[parseInt(topWd[0])], amount: topWd[1] }

    const avgDailyIncome = inflowDays.size > 0 ? totalInflow / inflowDays.size : 0

    return { bestMonth, bestWeekday, avgDailyIncome }
  }, [opCashbook])
  const { bestMonth, bestWeekday, avgDailyIncome } = cashbookInsights

  // ── Task insights: top clients and revenue by work type ────────────────────
  // Both come straight off the scoped view, already split by client and by
  // service and already using billable revenue only — waived work is worth its
  // price internally but brought nothing in, so it must not lift a client up
  // this ranking. That rule lives in the aggregate (isBillableTask), not here.
  const taskInsights = useMemo(() => ({
    topClients: scoped.byClient.slice(0, 10),
    revenueByWorkType: scoped.byService.slice(0, 10),
  }), [scoped])
  const { topClients, revenueByWorkType } = taskInsights

  // Revenue by season/month (calendar month, all-time)
  const revenueByMonth = useMemo(() => {
    const map: Record<number, number> = {}
    for (const m of view.months) {
      const idx = Number(m.month.slice(5, 7)) - 1
      if (idx < 0 || idx > 11) continue
      map[idx] = (map[idx] || 0) + m.revenue
    }
    return Array.from({ length: 12 }, (_, i) => ({ month: FULL_MONTHS[i], revenue: map[i] || 0 }))
      .sort((a, b) => b.revenue - a.revenue)
  }, [view])

  // Client outstanding — the same invoices and INR figures as the Outstanding
  // card: sent and part-paid only (a draft is not owed yet, a written-off or
  // cancelled one no longer is), foreign currency at its INR snapshot.
  const clientDues = useMemo(() => {
    const map: Record<string, { name: string; outstanding: number; invoiceCount: number }> = {}
    invoices.forEach(inv => {
      if (!['sent', 'partial', 'overdue'].includes(inv.status)) return
      const id = inv.client?.id; const name = inv.client?.name
      if (!id || !name) return
      if (!map[id]) map[id] = { name, outstanding: 0, invoiceCount: 0 }
      map[id].outstanding += Math.max(0, (inv.total_amount_inr ?? inv.total_amount ?? 0) - (inv.paid_amount_inr ?? inv.paid_amount ?? 0))
      map[id].invoiceCount++
    })
    return Object.values(map).filter(c => c.outstanding > 0).sort((a, b) => b.outstanding - a.outstanding)
  }, [invoices])

  // ── Jobs vs Payroll monthly ────────────────────────────────────────────────
  const jobsVsPayroll = useMemo(() => {
    const taskMap: Record<string, { value: number; count: number }> = {}
    // Already bucketed by month by the aggregate — no per-row walk needed.
    for (const m of view.months) {
      taskMap[m.month] = { value: m.taskValue, count: m.taskCount }
    }
    // Group payroll by month
    const payMap: Record<string, number> = {}
    payrollRecords.forEach(p => {
      const k = `${p.year}-${String(p.month).padStart(2,'0')}`
      payMap[k] = (payMap[k] || 0) + (p.net_salary || 0)
    })
    // Group inflow/outflow by month
    const cashMap: Record<string, { inflow: number; outflow: number }> = {}
    opCashbook.forEach(e => {
      const k = e.entry_date?.slice(0, 7)
      if (!k) return
      if (!cashMap[k]) cashMap[k] = { inflow: 0, outflow: 0 }
      const c = cashFlowContribution(e)
      cashMap[k].inflow  += c.inflow
      cashMap[k].outflow += c.outflow
    })
    // Merge all months
    const months = new Set([...Object.keys(taskMap), ...Object.keys(payMap), ...Object.keys(cashMap)])
    const rows = [...months].sort((a, b) => b.localeCompare(a)).slice(0, 24).map((k, i, arr) => {
      const [y, m] = k.split('-')
      const jobs = taskMap[k]?.value || 0
      const payroll = payMap[k] || 0
      const inflow = cashMap[k]?.inflow || 0
      const outflow = cashMap[k]?.outflow || 0
      const profit = jobs - payroll
      const pct = jobs > 0 ? Math.round((profit / jobs) * 100) : 0
      const netCashVal = inflow - outflow
      // cash change vs prev month
      const prevKey = arr[i + 1]
      const prevNet = prevKey ? (cashMap[prevKey]?.inflow || 0) - (cashMap[prevKey]?.outflow || 0) : 0
      const cashChange = prevNet !== 0 ? Math.round(((netCashVal - prevNet) / Math.abs(prevNet)) * 100) : null
      return {
        key: k,
        label: `${MONTH_NAMES[parseInt(m)-1]} ${y}`,
        payroll: Math.round(payroll),
        jobsDone: Math.round(jobs),
        jobCount: taskMap[k]?.count || 0,
        profit: Math.round(profit),
        pct,
        inflow: Math.round(inflow),
        outflow: Math.round(outflow),
        netCash: Math.round(netCashVal),
        cashChange,
      }
    })
    return rows
  }, [view, payrollRecords, opCashbook])

  // ── Team earnings for period ───────────────────────────────────────────────
  // The deduplication (newest calculation per employee+task) and the
  // task_date-only rule now live in `aggregateEarnings`, where they are held by
  // tests, rather than being re-derived here over 5,000 rows on every filter
  // change. Creatives credited = Σ (quantity × score% ÷ 100), unchanged.
  const thisMonthKey = todayISO().slice(0, 7)
  const monthLabel = `${MONTH_NAMES[parseInt(thisMonthKey.slice(5, 7)) - 1]} ${thisMonthKey.slice(0, 4)}`
  const monthSlice = useMemo(() => sliceEarnings(earnings, { from: monthStartISO(), to: monthEndISO() }), [earnings])
  const teamEarnings = useMemo(() => {
    const slice = sliceEarningsMulti(earnings, dateFilterWindows(dateFilter))
    return employees.map(emp => {
      const t = slice.byEmployee.get(emp.id)
      return {
        ...emp,
        earnings: t?.earningsInr ?? 0,
        taskCount: t?.taskCount ?? 0,
        creatives: t?.creatives ?? 0,
        // To be paid: unpaid payslips plus this month's earnings so far. A balance
        // owed today, so neither follows the period filter.
        pendingSlipsInr: pendingPay[emp.id]?.slipsTotalInr ?? 0,
        thisMonthInr: monthSlice.byEmployee.get(emp.id)?.earningsInr ?? 0,
      }
    })
  }, [employees, earnings, dateFilter, pendingPay, monthSlice])
  const toPay = (e: { pendingSlipsInr: number; thisMonthInr: number }) => e.pendingSlipsInr + e.thisMonthInr
  const totalPendingPay = teamEarnings.reduce((s, e) => s + toPay(e), 0)
  const [payOpen, setPayOpen] = useState<string | null>(null)
  const payEmp = teamEarnings.find(e => e.id === payOpen) ?? null

  // ── Admin production totals (per-period across the whole company) ──────────
  // Studio output, not employee credit — independent of contribution scores.
  // `taskCount` counts tasks, `creativeCount` sums their quantity; both are
  // carried per DAY by the view, so a partial-month window stays exact.
  const productionTotals = useMemo(() => {
    // Both figures are day-exact, so a mid-month window is honest here.
    return { tasks: scoped.taskCount, creatives: scoped.creativeCount }
  }, [scoped])

  // The days the window really covers, up to today. "Per Day" used to divide
  // by a flat 30 for any filter (so "this week" read ~4× too low) and by 365
  // with none, while the data then spans up to 36 months — and called that
  // "this year". This month on the 9th is 9 days; no filter is the span the
  // data covers.
  const productionDays = useMemo(() => {
    const today = todayISO()
    const span = (from: string, to: string) => {
      const end = to < today ? to : today
      if (end < from) return 0
      return Math.round((Date.parse(`${end}T12:00:00`) - Date.parse(`${from}T12:00:00`)) / 86_400_000) + 1
    }
    // Ticked months with gaps count only their own days.
    const ws = dateFilterWindows(dateFilter)
    if (ws) return Math.max(1, ws.reduce((s, w) => s + span(w.from, w.to), 0))
    const from = view.days.reduce((min, d) => (d.date < min ? d.date : min), today)
    return Math.max(1, span(from, today))
  }, [dateFilter, view])

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <>
      {/* ── KPI Cards ─────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        <KpiCard label="Total Billed"    value={f(stats.totalBilled)}       icon={<DollarSign className="w-3.5 h-3.5"/>} color="purple" trend={periodComparison ? { pct: periodComparison.valueChange } : null} />
        <KpiCard label="Collected"       value={f(stats.totalPaid)}          icon={<CheckCircle className="w-3.5 h-3.5"/>} color="green"  trend={periodComparison ? { pct: periodComparison.incomeChange } : null} />
        <KpiCard label="Bank Balance"    value={f(stats.bankBalance)}        icon={<TrendingUp className="w-3.5 h-3.5"/>}  color={stats.bankBalance >= 0 ? 'teal' : 'red'} sub="net cash" />
        <KpiCard label="Outstanding"     value={f(stats.outstanding)}        icon={<Clock className="w-3.5 h-3.5"/>}       color={stats.outstanding > 0 ? 'orange' : 'green'} sub={`${f(stats.outstandingThisMonth)} this month`} />
        <KpiCard label="Overdue"         value={f(stats.overdueAmount)}      icon={<AlertTriangle className="w-3.5 h-3.5"/>} color="red"    badge={stats.overdueCount} trend={stats.overdueCount > 0 ? { pct: null, invert: true } : null} clickable onClick={() => setDrawer('overdue')} />
        {/* Every draft not sent yet, due or not. Opens Invoices filtered to
            exactly these, so the list matches the number. (It used to open a
            drawer of every done task — a different thing from the card.) */}
        <KpiCard label="Drafts Not Sent" value={f(stats.toBeInvoicedAmount)} icon={<FileText className="w-3.5 h-3.5"/>}  color="yellow" badge={stats.toBeInvoicedCount} clickable onClick={() => router.push('/dashboard/invoices?status=unsent')} />
      </div>

      {/* ── Business Trends graph (Finance Engine) ─────── */}
      {/* Jobs / inflow / outflow / bank balance with per-series toggles and a
          period-over-period comparison overlay. Fed entirely from the two
          datasets already on the page (all-time cashbook + analytics tasks). */}
      {/* Day totals stand in for task rows: each carries the day's value and
          its job count (without the count, every DAY counted as one job). */}
      <DashboardTrendGraph
        cashbook={allCashbook}
        tasks={view.days.map(d => ({ task_date: d.date, billing_amount_inr: d.value, count: d.count }))}
        fmt={f} />

      {/* ── Departments: job value, billed, inflow, outflow by service category ── */}
      <Suspense fallback={null}>
        <DepartmentFlowsPanel
          factsPromise={departmentFactsPromise}
          window={deptWindow}
          // Months ticked with gaps: this panel reads one window, first month
          // to last, so its outflow is that same window's.
          outflowInr={(dateFilterWindows(dateFilter)?.length ?? 0) > 1 ? outflowFor(deptWindow) : periodOutflow}
          outflowFor={outflowFor}
          periodLabel={periodLabel}
          fmt={f} />
      </Suspense>

      {/* ── Company Ops (Finance Engine) ───────────────── */}
      {/* Company-scoped money only — fully separate from client billing above.
          One slim row, not six more cards: the full breakdown is the Company
          Operations report, which this links to. */}
      {companyOps && (
        <section className="bg-card border border-border rounded-2xl px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Company · this month</h3>
            <Link href="/dashboard/reports/company-ops" className="text-xs text-primary hover:underline shrink-0">
              Company Operations →
            </Link>
          </div>
          <dl className="mt-2 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-x-4 gap-y-2">
            {([
              ['Company spend', f(companyOps.opexInr), ''],
              ['Payroll', f(companyOps.payrollInr), ''],
              ['Marketing', f(companyOps.marketingInr), ''],
              ['Software', f(companyOps.softwareInr), ''],
              ['Burn rate', f(companyOps.burnRateInr), 'text-red-500'],
              ['Runway', companyOps.runwayMonths == null ? '—' : `${companyOps.runwayMonths} mo`,
                companyOps.runwayMonths != null && companyOps.runwayMonths < 3 ? 'text-red-500' : 'text-emerald-600 dark:text-emerald-400'],
            ] as [string, string, string][]).map(([label, value, tone]) => (
              <div key={label} className="min-w-0">
                <dt className="text-[11px] text-muted-foreground truncate">{label}</dt>
                <dd className={`text-sm font-semibold tabular-nums truncate ${tone}`}>{value}</dd>
              </div>
            ))}
          </dl>
          {companyOps.untriagedCount > 0 && (
            <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">
              {companyOps.untriagedCount} {companyOps.untriagedCount === 1 ? 'entry needs' : 'entries need'} a category before these are exact.
            </p>
          )}
        </section>
      )}

      {/* ── Production Output ─────────────────────────── */}
      {/* Distinct from financial KPIs — measures studio output (volume), not money. */}
      {/* Tasks = job count. Creatives = sum of task.quantity (pages/posts produced). */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <KpiCard label="Tasks"      value={productionTotals.tasks.toLocaleString('en-IN')}                                              icon={<ClipboardList className="w-3.5 h-3.5"/>} color="purple" sub="in period" />
        <KpiCard label="Creatives"  value={productionTotals.creatives.toLocaleString('en-IN', { maximumFractionDigits: 0 })}            icon={<BarChart3 className="w-3.5 h-3.5"/>}      color="teal"   sub="pages/posts produced" />
        <KpiCard label="Avg/Task"   value={productionTotals.tasks > 0 ? (productionTotals.creatives/productionTotals.tasks).toFixed(1) : '—'} icon={<BarChart2 className="w-3.5 h-3.5"/>}     color="orange" sub="creatives per task" />
        <KpiCard label="Per Day"    value={productionTotals.tasks > 0 ? (productionTotals.creatives / productionDays).toFixed(1) : '—'} icon={<TrendingUp className="w-3.5 h-3.5"/>} color="green" sub={dateFilter ? `creatives a day, ${productionDays} days` : 'creatives a day, all time'} />
      </div>

      {/* ── Business Pulse tabs ───────────────────────── */}
      <section>
        <div className="flex items-center gap-1 mb-4 bg-secondary rounded-xl p-1 w-fit flex-wrap">
          {([
            { key: 'trends', label: 'Trends', icon: <BarChart2 className="w-3.5 h-3.5" /> },
            { key: 'invoices', label: 'Invoice Status', icon: <FileText className="w-3.5 h-3.5" /> },
            { key: 'performance', label: 'Performance', icon: <TrendingUp className="w-3.5 h-3.5" /> },
            { key: 'insights', label: 'Insights', icon: <Trophy className="w-3.5 h-3.5" /> },
          ] as { key: PulseTab; label: string; icon: React.ReactNode }[]).map(({ key, label, icon }) => (
            <button key={key} onClick={() => setPulseTab(key)}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium transition ${pulseTab === key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
              {icon} {label}
            </button>
          ))}
        </div>

        {/* TRENDS TAB ─────────────────────────────────── */}
        {pulseTab === 'trends' && (
          <div className="space-y-4">
            {/* Comparison stats */}
            {periodComparison && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <StatChange label="Income" current={periodComparison.cur.inflow} prev={periodComparison.prev?.inflow} pct={periodComparison.incomeChange} format={f} />
                <StatChange label="Outflow" current={periodComparison.cur.outflow} prev={periodComparison.prev?.outflow} pct={null} format={f} invert />
                <StatChange label="Job Count" current={periodComparison.cur.taskCount} prev={periodComparison.prev?.taskCount} pct={periodComparison.taskChange} format={String} />
                <StatChange label="Job Value" current={periodComparison.cur.taskValue} prev={periodComparison.prev?.taskValue} pct={periodComparison.valueChange} format={f} />
              </div>
            )}

            {/* Period by period (month on month, quarter on quarter…). Not the
                same as the Business Trends graph above, which follows one
                period day by day: these bars compare the periods themselves. */}
            <div className="bg-card border border-border rounded-xl p-4">
              <p className="text-xs font-semibold text-muted-foreground mb-3 uppercase tracking-wider">Income vs Outflow ({granularity})</p>
              <IncomeOutflowBar data={trendData} fmt={f} />
            </div>

            <div className="bg-card border border-border rounded-xl p-4">
              <p className="text-xs font-semibold text-muted-foreground mb-3 uppercase tracking-wider">Jobs Done ({granularity})</p>
              <JobsDoneBar data={trendData} fmt={f} />
            </div>

            {/* Trend data — cards on phones (no horizontal scroll needed to read
                6 numeric columns), the original table preserved from md: up. */}
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-border"><p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Period Summary</p></div>

              <div className="md:hidden divide-y divide-border/50">
                {[...trendData].reverse().map((row, i) => (
                  <div key={i} className="px-4 py-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-medium text-foreground text-sm">{row.period}</span>
                      <span className={`font-semibold text-sm ${row.net >= 0 ? 'text-green-500' : 'text-red-500'}`}>{f(row.net)}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                      <div className="flex justify-between"><span className="text-muted-foreground">Income</span><span className="text-green-500 font-medium">{f(row.inflow)}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">Outflow</span><span className="text-red-500 font-medium">{f(row.outflow)}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">Job Value</span><span className="text-foreground font-medium">{f(row.taskValue)}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">Count</span><span className="text-muted-foreground">{row.taskCount}</span></div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-xs">
                  <thead><tr className="border-b border-border bg-secondary/40">
                    <th className="text-left px-4 py-2 text-muted-foreground font-medium">Period</th>
                    <th className="text-right px-4 py-2 text-muted-foreground font-medium">Income</th>
                    <th className="text-right px-4 py-2 text-muted-foreground font-medium">Outflow</th>
                    <th className="text-right px-4 py-2 text-muted-foreground font-medium">Net</th>
                    <th className="text-right px-4 py-2 text-muted-foreground font-medium">Job Value</th>
                    <th className="text-right px-4 py-2 text-muted-foreground font-medium">Count</th>
                  </tr></thead>
                  <tbody className="divide-y divide-border/50">
                    {[...trendData].reverse().map((row, i) => (
                      <tr key={i} className="group hover:bg-muted/50 transition-colors">
                        <td className="px-4 py-3 font-medium text-foreground">{row.period}</td>
                        <td className="px-4 py-3 text-right text-green-500 font-medium">{f(row.inflow)}</td>
                        <td className="px-4 py-3 text-right text-red-500 font-medium">{f(row.outflow)}</td>
                        <td className={`px-4 py-3 text-right font-semibold ${row.net >= 0 ? 'text-green-500' : 'text-red-500'}`}>{f(row.net)}</td>
                        <td className="px-4 py-3 text-right text-foreground font-medium">{f(row.taskValue)}</td>
                        <td className="px-4 py-3 text-right text-muted-foreground">{row.taskCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* INVOICE STATUS TAB ──────────────────────────── */}
        {pulseTab === 'invoices' && (
          <div className="space-y-4">
            {/* Summary row */}
            <div className="grid grid-cols-3 gap-3">
              <div className="bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3 cursor-pointer hover:border-red-500/40 transition-colors" onClick={() => setDrawer('overdue')}>
                <p className="text-xs text-red-400 font-semibold">Overdue Invoices</p>
                <p className="text-xl font-bold text-foreground mt-0.5">{stats.overdueCount}</p>
                <p className="text-xs text-red-400 mt-0.5">{f(stats.overdueAmount)}</p>
              </div>
              <div className="bg-yellow-500/10 border border-yellow-500/20 rounded-xl px-4 py-3 cursor-pointer hover:border-yellow-500/40 transition-colors" onClick={() => setDrawer('due')}>
                <p className="text-xs text-yellow-400 font-semibold">Due Invoices</p>
                <p className="text-xl font-bold text-foreground mt-0.5">{stats.dueCount}</p>
                <p className="text-xs text-yellow-400 mt-0.5">{f(stats.dueAmount)}</p>
              </div>
              <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl px-4 py-3 cursor-pointer hover:border-blue-500/40 transition-colors" onClick={() => router.push('/dashboard/invoices?status=unsent')}>
                <p className="text-xs text-blue-400 font-semibold">Drafts Not Sent</p>
                <p className="text-xl font-bold text-foreground mt-0.5">{stats.toBeInvoicedCount}</p>
                <p className="text-xs text-blue-400 mt-0.5">{f(stats.toBeInvoicedAmount)}</p>
              </div>
            </div>

            {/* Overdue table */}
            <InvoiceTable title="OVERDUE INVOICES" color="red" invoices={overdueInvoices} showDaysLate />
            {/* Due table */}
            <InvoiceTable title="DUE INVOICES" color="yellow" invoices={dueInvoices} showDaysToGo />
            {/* To be invoiced */}
            <TaskInvoiceTable title="TO BE INVOICED" tasks={toBeInvoiced} />

            {/* Client outstanding list */}
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Outstanding by Client</p>
                <p className="text-xs text-muted-foreground">{clientDues.length} clients</p>
              </div>
              <div className="divide-y divide-border/50">
                {clientDues.length === 0 ? (
                  <p className="px-4 py-6 text-center text-sm text-muted-foreground">No outstanding amounts</p>
                ) : clientDues.map((c, i) => (
                  <div key={i} className="flex items-center gap-3 px-4 py-3 hover:bg-muted/30 transition-colors">
                    <span className="text-[11px] font-medium text-muted-foreground w-5 shrink-0">{i+1}</span>
                    <p className="text-sm font-medium text-foreground flex-1">{c.name}</p>
                    <span className="text-xs text-muted-foreground">{c.invoiceCount} inv</span>
                    <span className="text-sm font-semibold text-orange-500">{fmtFull(c.outstanding)}</span>
                  </div>
                ))}
                {clientDues.length > 0 && (
                  <div className="flex items-center gap-3 px-4 py-3 bg-secondary/50 border-t border-border">
                    <span className="text-xs font-semibold text-foreground flex-1">Total Outstanding</span>
                    <span className="text-sm font-bold text-orange-500">{fmtFull(clientDues.reduce((s,c) => s+c.outstanding, 0))}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* PERFORMANCE TAB ─────────────────────────────── */}
        {pulseTab === 'performance' && (
          <div className="space-y-4">
            {/* Totals row */}
            {jobsVsPayroll.length > 0 && (() => {
              const totals = jobsVsPayroll.reduce((acc, r) => ({
                payroll: acc.payroll + r.payroll,
                jobsDone: acc.jobsDone + r.jobsDone,
                profit: acc.profit + r.profit,
                inflow: acc.inflow + r.inflow,
                outflow: acc.outflow + r.outflow,
                netCash: acc.netCash + r.netCash,
              }), { payroll: 0, jobsDone: 0, profit: 0, inflow: 0, outflow: 0, netCash: 0 })
              const pct = totals.jobsDone > 0 ? Math.round((totals.profit/totals.jobsDone)*100) : 0
              return (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-card border border-border rounded-xl px-4 py-3"><p className="text-[11px] text-muted-foreground">Total Payroll</p><p className="text-lg font-bold text-red-400 mt-0.5">{f(totals.payroll)}</p></div>
                  <div className="bg-card border border-border rounded-xl px-4 py-3"><p className="text-[11px] text-muted-foreground">Total Jobs Done</p><p className="text-lg font-bold text-green-400 mt-0.5">{f(totals.jobsDone)}</p></div>
                  <div className="bg-card border border-border rounded-xl px-4 py-3"><p className="text-[11px] text-muted-foreground">Total Profit</p><p className={`text-lg font-bold mt-0.5 ${totals.profit >= 0 ? 'text-green-400' : 'text-red-400'}`}>{f(totals.profit)}</p></div>
                  <div className="bg-card border border-border rounded-xl px-4 py-3"><p className="text-[11px] text-muted-foreground">Avg Profit %</p><p className="text-lg font-bold mt-0.5">{pct}%</p></div>
                </div>
              )
            })()}

            {/* Jobs vs Payroll table */}
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-border"><p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Jobs vs Payroll  ·  Inflow vs Outflow</p></div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs min-w-[700px]">
                  <thead><tr className="border-b border-border bg-secondary/40">
                    <th className="text-left px-3 py-2.5 text-muted-foreground font-medium">Month</th>
                    <th className="text-right px-3 py-2.5 text-muted-foreground font-medium">Payroll</th>
                    <th className="text-right px-3 py-2.5 text-muted-foreground font-medium">Jobs Done</th>
                    <th className="text-right px-3 py-2.5 text-muted-foreground font-medium">Profit</th>
                    <th className="text-right px-3 py-2.5 text-muted-foreground font-medium">%</th>
                    <th className="text-right px-3 py-2.5 text-muted-foreground font-medium border-l border-border/50">Inflow</th>
                    <th className="text-right px-3 py-2.5 text-muted-foreground font-medium">Outflow</th>
                    <th className="text-right px-3 py-2.5 text-muted-foreground font-medium">Net Cash</th>
                    <th className="text-right px-3 py-2.5 text-muted-foreground font-medium">Change%</th>
                  </tr></thead>
                  <tbody className="divide-y divide-border/40">
                    {jobsVsPayroll.map((row, i) => (
                      <tr key={i} className="group hover:bg-muted/50 transition-colors">
                        <td className="px-3 py-3 font-medium text-foreground">{row.label}</td>
                        <td className="px-3 py-3 text-right text-muted-foreground">{row.payroll ? f(row.payroll) : '—'}</td>
                        <td className="px-3 py-3 text-right text-green-500 font-medium">{row.jobsDone ? f(row.jobsDone) : '—'}</td>
                        <td className={`px-3 py-3 text-right font-semibold ${row.profit >= 0 ? 'text-green-500' : 'text-red-500'}`}>{row.profit ? f(row.profit) : '—'}</td>
                        <td className={`px-3 py-3 text-right font-semibold ${row.pct >= 50 ? 'text-green-500' : row.pct >= 30 ? 'text-yellow-500' : 'text-red-500'}`}>{row.jobsDone ? `${row.pct}%` : '—'}</td>
                        <td className="px-3 py-3 text-right text-green-500 font-medium border-l border-border/30">{row.inflow ? f(row.inflow) : '—'}</td>
                        <td className="px-3 py-3 text-right text-red-500 font-medium">{row.outflow ? f(row.outflow) : '—'}</td>
                        <td className={`px-3 py-3 text-right font-semibold ${row.netCash >= 0 ? 'text-green-500' : 'text-red-500'}`}>{f(row.netCash)}</td>
                        <td className={`px-3 py-3 text-right text-[11px] font-medium ${row.cashChange == null ? 'text-muted-foreground' : row.cashChange >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                          {row.cashChange == null ? '—' : `${row.cashChange >= 0 ? '+' : ''}${row.cashChange}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* INSIGHTS TAB ───────────────────────────────── */}
        {pulseTab === 'insights' && (
          <div className="space-y-4">
            {/* Records */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {bestMonth && (
                <div className="bg-card border border-border rounded-xl px-5 py-4">
                  <div className="flex items-center gap-2 mb-2"><Trophy className="w-4 h-4 text-yellow-400" /><p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Best Month</p></div>
                  <p className="text-base font-bold">{bestMonth.label}</p>
                  <p className="text-sm text-green-400 font-semibold mt-0.5">{fmtFull(bestMonth.amount)}</p>
                </div>
              )}
              {bestWeekday && (
                <div className="bg-card border border-border rounded-xl px-5 py-4">
                  <div className="flex items-center gap-2 mb-2"><Star className="w-4 h-4 text-blue-400" /><p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Best Weekday</p></div>
                  <p className="text-base font-bold">{bestWeekday.label}</p>
                  <p className="text-sm text-green-400 font-semibold mt-0.5">{fmtFull(bestWeekday.amount)}</p>
                </div>
              )}
              <div className="bg-card border border-border rounded-xl px-5 py-4">
                <div className="flex items-center gap-2 mb-2"><Calendar className="w-4 h-4 text-purple-400" /><p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Avg Daily Income</p></div>
                <p className="text-base font-bold">{fmtFull(avgDailyIncome)}</p>
                <p className="text-xs text-muted-foreground mt-0.5">per active day</p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Top clients */}
              <RankTable title="Top Clients" icon={<Users className="w-3.5 h-3.5 text-blue-400"/>} rows={topClients.map(c => ({ label: c.name, value: c.revenue, sub: `${c.count} jobs` }))} />
              {/* Revenue by work type */}
              <RankTable title="Revenue by Work Type" icon={<Briefcase className="w-3.5 h-3.5 text-purple-400"/>} rows={revenueByWorkType.map(s => ({ label: s.name, value: s.revenue, sub: `${s.count} jobs` }))} />
              {/* Revenue by season/month */}
              <RankTable title="Revenue by Season/Month" icon={<Calendar className="w-3.5 h-3.5 text-green-400"/>} rows={revenueByMonth.filter(r => r.revenue > 0).map(r => ({ label: r.month, value: r.revenue, sub: '' }))} />
            </div>
          </div>
        )}
      </section>

      {/* ── Bottom: Active Tasks + Cash + Team ─────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-card border border-border rounded-xl shadow-sm">
          <div className="px-4 py-3.5 border-b border-border flex items-center justify-between">
            <h2 className="font-semibold text-sm">Active Tasks</h2>
            <button onClick={() => setDrawer('active')} className="text-xs font-medium text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors">View all <ChevronRight className="w-3 h-3" /></button>
          </div>
          <div className="divide-y divide-border/60">
            {activeTasks.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">No active tasks</p>
            ) : activeTasks.slice(0, 7).map(t => (
              <div key={t.id} className="flex items-center gap-3 px-4 py-3 hover:bg-muted/50 transition-colors group">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate group-hover:text-primary transition-colors">{t.title}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t.client?.name || '—'}{t.service ? ` · ${t.service.name}` : ''}</p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {t.billing_amount_inr > 0 && <span className="text-xs text-muted-foreground font-mono">{f(t.billing_amount_inr)}</span>}
                  <StatusBadge status={t.status} />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          {/* Cash flow */}
          <div className="bg-card border border-border rounded-xl shadow-sm">
            <div className="px-4 py-3.5 border-b border-border flex items-center justify-between">
              <div>
                <h2 className="font-semibold text-sm">Cash Flow</h2>
                <p className="text-[11px] text-muted-foreground mt-0.5 font-medium">In: <span className="text-green-500">{f(periodInflow)}</span> · Out: <span className="text-red-500">{f(periodOutflow)}</span></p>
              </div>
              <Link href="/dashboard/cashbook" className="text-xs font-medium text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors">Cash Book <ArrowRight className="w-3 h-3" /></Link>
            </div>
            <div className="divide-y divide-border/60 max-h-56 overflow-y-auto">
              {filteredCashbook.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">No entries for this period</p>
              ) : filteredCashbook.slice(-10).reverse().map((e, i) => (
                <div key={i} className="px-4 py-2.5 flex items-center gap-3 hover:bg-muted/30 transition-colors">
                  <div className="flex-1 min-w-0"><p className="text-xs font-medium text-foreground truncate">{e.description || (e.type==='inflow' ? 'Income' : 'Expense')}</p><p className="text-[11px] text-muted-foreground/80 mt-0.5">{fmtDate(e.entry_date)}</p></div>
                  <span className={`text-sm font-semibold shrink-0 ${e.type==='inflow' ? 'text-green-500' : 'text-red-500'}`}>{e.type==='inflow' ? '+' : '−'}{f(e.amount_inr||0)}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Team earnings */}
          {employees.length > 0 && (
            <div className="bg-card border border-border rounded-xl shadow-sm">
              <div className="px-4 py-3.5 border-b border-border flex items-center justify-between">
                <div><h2 className="font-semibold text-sm">Team Earnings</h2><p className="text-[11px] text-muted-foreground mt-0.5 font-medium">{periodLabel}{totalPendingPay > 0 && <> · <span className="text-amber-500">{f(totalPendingPay)} to be paid</span></>}</p></div>
                <Link href="/dashboard/reports" className="text-xs font-medium text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors">Reports <BarChart2 className="w-3 h-3" /></Link>
              </div>
              <div className="p-3 flex flex-wrap gap-2.5">
                {teamEarnings.map((emp, i) => {
                  const colors = ['from-violet-500 to-purple-600','from-blue-500 to-cyan-500','from-emerald-500 to-green-600','from-orange-500 to-amber-500','from-pink-500 to-rose-500','from-teal-500 to-cyan-600']
                  return (
                    <div key={emp.id} className="flex items-center gap-2.5 bg-secondary/60 border border-border/50 px-3.5 py-2.5 rounded-xl hover:border-primary/30 transition-colors">
                      <div className={`w-8 h-8 rounded-full bg-gradient-to-br ${colors[i%colors.length]} flex items-center justify-center shrink-0 shadow-sm`}>
                        <span className="text-white text-[10px] font-bold">{emp.cqid?.replace('CQID','') || '?'}</span>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-foreground leading-tight">{dn(emp)}</p>
                        <p className={`text-[11px] font-bold leading-tight mt-0.5 ${emp.earnings > 0 ? 'text-green-500' : 'text-muted-foreground'}`}>
                          {emp.earnings > 0 ? f(emp.earnings) : emp.taskCount > 0 ? `${emp.taskCount} tasks` : 'No data'}
                        </p>
                        {toPay(emp) > 0 && (
                          <button type="button" onClick={() => setPayOpen(payOpen === emp.id ? null : emp.id)}
                            className="text-[11px] font-semibold leading-tight mt-1 text-amber-500 hover:underline text-left"
                            title="Click to see what makes up this amount">
                            {f(toPay(emp))} to be paid ▾
                          </button>
                        )}
                        {emp.taskCount > 0 && (
                          <p className="text-[10px] text-muted-foreground leading-tight mt-0.5 font-medium">
                            {emp.taskCount} task{emp.taskCount === 1 ? '' : 's'} · {emp.creatives.toLocaleString('en-IN', { maximumFractionDigits: 1 })} creative{emp.creatives === 1 ? '' : 's'}
                          </p>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
              {payEmp && (
                <PendingPayPanel who={dn(payEmp)} pending={pendingPay[payEmp.id]} thisMonthInr={payEmp.thisMonthInr}
                  monthLabel={monthLabel} fmt={f} onClose={() => setPayOpen(null)} />
              )}
            </div>
          )}
        </div>
      </div>
    </>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-components (analytics-only presentationals)
// ─────────────────────────────────────────────────────────────────────────────
function KpiCard({ label, value, icon, color, sub, badge, trend, onClick, clickable }: {
  label: string; value: string; icon: React.ReactNode; color: string
  sub?: string; badge?: number; trend?: { pct: number | null; invert?: boolean } | null
  onClick?: () => void; clickable?: boolean
}) {
  const cm: Record<string, string> = { purple:'bg-purple-500/15 text-purple-400', green:'bg-green-500/15 text-green-400', orange:'bg-orange-500/15 text-orange-400', red:'bg-red-500/15 text-red-400', yellow:'bg-yellow-500/15 text-yellow-400', teal:'bg-teal-500/15 text-teal-400' }
  const Tag = clickable ? 'button' : 'div'

  const showTrend = trend && trend.pct != null
  const positive  = showTrend ? (trend!.invert ? trend!.pct! < 0 : trend!.pct! > 0) : false
  const neutral   = showTrend && trend!.pct === 0

  return (
    <Tag onClick={onClick} className={`bg-card border border-border shadow-sm rounded-xl p-4 ${clickable ? 'hover:border-primary/30 hover:shadow-md hover:bg-muted/30 transition text-left w-full cursor-pointer' : ''}`}>
      <div className="flex items-center justify-between mb-3">
        <p className="text-xs text-muted-foreground font-medium uppercase tracking-wider">{label}</p>
        <div className={`w-7 h-7 rounded-lg flex items-center justify-center ${cm[color] || cm.purple}`}>{icon}</div>
      </div>
      <div className="flex items-end gap-2">
        <p className="text-2xl font-bold tracking-tight text-foreground leading-none">{value}</p>
        {badge != null && badge > 0 && <span className={`text-[10px] font-bold mb-0.5 px-2 py-0.5 rounded-full ${cm[color]}`}>{badge}</span>}
      </div>
      <div className="flex items-center gap-1.5 mt-2">
        {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
        {showTrend && !neutral && (
          <span className={`text-[11px] font-medium flex items-center gap-1 ${positive ? 'text-green-500' : 'text-red-500'}`}>
            {positive ? <TrendingUp className="w-3.5 h-3.5"/> : <TrendingDown className="w-3.5 h-3.5"/>}
            {Math.abs(trend!.pct!)}% vs prev
          </span>
        )}
        {showTrend && neutral && (
          <span className="text-[11px] text-muted-foreground/50 font-medium">= last mo.</span>
        )}
      </div>
    </Tag>
  )
}

function StatChange({ label, current, prev, pct, format, invert }: { label: string; current: number; prev?: number; pct: number | null; format: (n: number) => string; invert?: boolean }) {
  const positive = pct != null ? (invert ? pct < 0 : pct > 0) : null
  return (
    <div className="bg-card border border-border rounded-xl px-4 py-3">
      <p className="text-[11px] text-muted-foreground mb-1">{label}</p>
      <p className="text-lg font-bold">{format(current)}</p>
      {pct != null && (
        <p className={`text-[11px] font-semibold mt-0.5 flex items-center gap-0.5 ${positive ? 'text-green-400' : 'text-red-400'}`}>
          {positive ? <TrendingUp className="w-3 h-3"/> : <TrendingDown className="w-3 h-3"/>}
          {pct > 0 ? '+' : ''}{pct}{typeof pct === 'number' ? '%' : ''} vs prev
        </p>
      )}
      {prev != null && pct == null && <p className="text-[11px] text-muted-foreground mt-0.5">prev: {format(prev)}</p>}
    </div>
  )
}

function InvoiceTable({ title, color, invoices, showDaysLate, showDaysToGo }: { title: string; color: string; invoices: any[]; showDaysLate?: boolean; showDaysToGo?: boolean }) {
  const headerColors: Record<string, string> = { red: 'bg-red-500/15 text-red-400 border-red-500/20', yellow: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/20' }
  // INR base for the company-wide due total (foreign invoices carry *_inr snapshots).
  const totalDue = invoices.reduce((s, i) => s + ((i.total_amount_inr ?? i.total_amount ?? 0) - (i.paid_amount_inr ?? i.paid_amount ?? 0)), 0)
  return (
    <div className="bg-card border border-border rounded-xl overflow-hidden">
      <div className={`px-4 py-3 border-b border-border flex items-center justify-between ${headerColors[color]}`}>
        <p className="text-xs font-bold uppercase tracking-wider">{title}</p>
        <div className="flex items-center gap-3 text-xs font-semibold">
          <span>{invoices.length} invoices</span>
          <span>Total: {fmtFull(totalDue)}</span>
        </div>
      </div>
      {invoices.length === 0 ? (
        <p className="px-4 py-5 text-center text-sm text-muted-foreground">None</p>
      ) : (
        <>
          <div className="md:hidden divide-y divide-border/40">
            {invoices.map((inv, i) => {
              const owed = (inv.total_amount||0) - (inv.paid_amount||0)
              const days = inv.due_date ? (showDaysLate ? daysLate(inv.due_date) : -daysToGo(inv.due_date)) : null
              return (
                <div key={i} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="font-mono font-medium text-foreground text-sm truncate">{inv.invoice_number || `#${inv.id?.slice(0,6)}`}</span>
                    {days != null && (
                      <span className={`shrink-0 px-2.5 py-1 rounded-full text-[10px] font-semibold ${showDaysLate ? 'bg-red-500/15 text-red-500' : 'bg-yellow-500/15 text-yellow-500'}`}>
                        {showDaysLate ? `${days}d late` : `${Math.abs(days)}d to go`}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-foreground font-medium mb-1.5 truncate">{inv.client?.name || '—'}</p>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Invoiced {fmtFull(inv.total_amount||0)}</span>
                    <span className={`font-semibold ${color==='red' ? 'text-red-500' : 'text-yellow-500'}`}>{fmtFull(owed)} due</span>
                  </div>
                </div>
              )
            })}
          </div>
          <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-xs min-w-[500px]">
            <thead><tr className="border-b border-border bg-secondary/30">
              <th className="text-left px-4 py-2 text-muted-foreground font-medium">Invoice #</th>
              <th className="text-left px-4 py-2 text-muted-foreground font-medium">Client</th>
              <th className="text-right px-4 py-2 text-muted-foreground font-medium">Invoiced</th>
              <th className="text-right px-4 py-2 text-muted-foreground font-medium">Outstanding</th>
              <th className="text-right px-4 py-2 text-muted-foreground font-medium">Status</th>
            </tr></thead>
            <tbody className="divide-y divide-border/40">
              {invoices.map((inv, i) => {
                const owed = (inv.total_amount||0) - (inv.paid_amount||0)
                const days = inv.due_date ? (showDaysLate ? daysLate(inv.due_date) : -daysToGo(inv.due_date)) : null
                return (
                  <tr key={i} className="group hover:bg-muted/50 transition-colors">
                    <td className="px-4 py-3 font-mono font-medium text-foreground">{inv.invoice_number || `#${inv.id?.slice(0,6)}`}</td>
                    <td className="px-4 py-3 font-medium text-foreground">{inv.client?.name || '—'}</td>
                    <td className="px-4 py-3 text-right text-muted-foreground">{fmtFull(inv.total_amount||0)}</td>
                    <td className={`px-4 py-3 text-right font-semibold ${color==='red' ? 'text-red-500' : 'text-yellow-500'}`}>{fmtFull(owed)}</td>
                    <td className="px-4 py-3 text-right">
                      {days != null && (
                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-semibold ${showDaysLate ? 'bg-red-500/15 text-red-500' : 'bg-yellow-500/15 text-yellow-500'}`}>
                          {showDaysLate ? `${days}d late` : `${Math.abs(days)}d to go`}
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
        </>
      )}
    </div>
  )
}

function TaskInvoiceTable({ title, tasks }: { title: string; tasks: any[] }) {
  const total = tasks.reduce((s, t) => s + (t.billing_amount_inr||0), 0)
  return (
    <div className="bg-card border border-border rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-border bg-blue-500/10 border-blue-500/20 flex items-center justify-between">
        <p className="text-xs font-bold uppercase tracking-wider text-blue-400">{title}</p>
        <div className="flex items-center gap-3 text-xs font-semibold text-blue-400">
          <span>{tasks.length} tasks</span>
          <span>Total: {fmtFull(total)}</span>
        </div>
      </div>
      {tasks.length === 0 ? (
        <p className="px-4 py-5 text-center text-sm text-muted-foreground">None</p>
      ) : (
        <>
          <div className="md:hidden divide-y divide-border/40">
            {tasks.map((t, i) => (
              <div key={i} className="px-4 py-3">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-medium text-foreground text-sm truncate">{t.title || '—'}</span>
                  <span className="shrink-0 font-semibold text-blue-500 text-sm">{fmtFull(t.billing_amount_inr||0)}</span>
                </div>
                <p className="text-xs text-muted-foreground truncate">{t.client?.name || '—'} · {t.task_date ? fmtDate(t.task_date) : '—'}</p>
              </div>
            ))}
          </div>
          <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-xs min-w-[400px]">
            <thead><tr className="border-b border-border bg-secondary/30">
              <th className="text-left px-4 py-2 text-muted-foreground font-medium">Task</th>
              <th className="text-left px-4 py-2 text-muted-foreground font-medium">Client</th>
              <th className="text-left px-4 py-2 text-muted-foreground font-medium">Date</th>
              <th className="text-right px-4 py-2 text-muted-foreground font-medium">Amount</th>
            </tr></thead>
            <tbody className="divide-y divide-border/40">
              {tasks.map((t, i) => (
                <tr key={i} className="group hover:bg-muted/50 transition-colors">
                  <td className="px-4 py-3 font-medium text-foreground max-w-[180px] truncate">{t.title || '—'}</td>
                  <td className="px-4 py-3 font-medium text-foreground">{t.client?.name || '—'}</td>
                  <td className="px-4 py-3 text-muted-foreground">{t.task_date ? fmtDate(t.task_date) : '—'}</td>
                  <td className="px-4 py-3 text-right font-semibold text-blue-500">{fmtFull(t.billing_amount_inr||0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}
    </div>
  )
}

function RankTable({ title, icon, rows }: { title: string; icon: React.ReactNode; rows: { label: string; value: number; sub: string }[] }) {
  const maxVal = rows[0]?.value || 1
  return (
    <div className="bg-card border border-border rounded-xl overflow-hidden">
      <div className="px-4 py-3.5 border-b border-border flex items-center gap-2">
        {icon}
        <p className="text-xs font-semibold">{title}</p>
      </div>
      <div className="divide-y divide-border/50">
        {rows.length === 0 ? (
          <p className="px-4 py-5 text-center text-sm text-muted-foreground">No data</p>
        ) : rows.map((row, i) => (
          <div key={i} className="px-4 py-3 hover:bg-muted/30 transition-colors">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-[10px] text-muted-foreground w-4 shrink-0 font-medium">{i+1}</span>
              <span className="text-xs font-medium text-foreground flex-1 truncate">{row.label}</span>
              <span className="text-xs font-semibold text-foreground shrink-0">{fmtFull(row.value)}</span>
            </div>
            <div className="ml-6 h-1.5 bg-secondary rounded-full overflow-hidden">
              <div className="h-full bg-primary/80 rounded-full" style={{ width: `${Math.round((row.value/maxVal)*100)}%` }} />
            </div>
            {row.sub && <p className="text-[10px] text-muted-foreground ml-6 mt-1 font-medium">{row.sub}</p>}
          </div>
        ))}
      </div>
    </div>
  )
}
