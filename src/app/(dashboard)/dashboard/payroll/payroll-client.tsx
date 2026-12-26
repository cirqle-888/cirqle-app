'use client'

import { openHtmlWindow } from '@/lib/open-window'
import { DEFAULT_PAYSLIP_FORMAT, type PayslipFormat } from '@/lib/payslip/types'
import { useState, useMemo, useEffect, useCallback, useRef, useSyncExternalStore } from 'react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import Header from '@/components/layout/header'
import { createClient, safeFetchAll } from '@/lib/supabase/client'
import { isMissingPricedSource } from '@/lib/supabase/priced'
import {
  bulkGeneratePayroll, createPayrollRecord, markPayrollPaid, markPayrollUnpaid, closePayrollWithoutPayment,
  holdFromPayslip, releaseHeldAmount,
  toggleRevealSalary, createSalaryAdvance, createCreditEntry, refreshPayrollRecord, recalculatePayrollForMonth,
  convertCredit,
} from './actions'
import {
  buildCreditLedger, stillOwing, overSettled, UNATTRIBUTED,
  type CreditDirection, type CreditMovement,
} from '@/lib/finance/credit-ledger'
import { formatCompact } from '@/lib/calculations/currency'
import { usePrivacy } from "@/contexts/privacy-context"
import { cn } from "@/lib/utils"
import { AlertTriangle, ArrowRight, BarChart2, Calendar, CheckCircle, ChevronDown, ChevronLeft, ChevronRight, Download, ExternalLink, Eye, EyeOff, FileText, Loader2, Mail, Plus, Printer, RefreshCw, TrendingDown, TrendingUp, Wallet, X, Zap, History } from 'lucide-react'
import { sendBulkPayslips } from '@/lib/payslip/actions'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { MonthClose, type CloseRow } from '@/components/payroll/month-close'
import { HeldAmounts, type HoldDraft } from '@/components/payroll/held-amounts'
import { isHeld, isHoldRow, isReleaseRow, holdKeyOf, holdNoteOf } from '@/lib/payroll/holds'
import { useToast, ToastContainer } from '@/components/ui/toast'
import { todayISO } from '@/lib/utils/local-date'
import { rateLabel } from '@/lib/ownership/format'
import Select from '@/components/ui/select'
import { computeNet, payrollRowNet, draftPayslip } from '@/lib/payroll/net'
import type { AdvanceChanges } from '@/lib/payroll/advance-recovery'
import { payrollCsv, recordsFileName } from '@/lib/payroll/records-export'
import { toCsv } from '@/lib/cashbook/bill'
import { pickAdjustmentTarget } from '@/lib/payroll/adjustment-target'

/**
 * The three ways an outstanding credit can end, in the words the business
 * uses for them. `returned` is the only one where cash comes back; the two
 * conversions settle the debt by deciding the money is never coming back —
 * as the owner's share, or as pay already given.
 */
type SettleKind = 'returned' | 'converted_drawings' | 'converted_salary'

/** How each movement reads on the Credits table. */
const CREDIT_TYPE_LABEL: Record<SettleKind | 'given', string> = {
  given: 'given',
  returned: 'returned',
  converted_drawings: 'to drawings',
  converted_salary: 'to salary',
}

const CREDIT_TYPE_STYLE: Record<SettleKind | 'given', string> = {
  given: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
  returned: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
  converted_drawings: 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20',
  converted_salary: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20',
}

const SETTLE_KINDS: { kind: SettleKind; label: string; blurb: string }[] = [
  // It used to say "Record the deposit in the cashbook too". A Credit Returned
  // entry in the Cash Book writes its own line into this ledger, so doing both
  // took the same money off the balance twice.
  { kind: 'returned', label: 'Returned in cash',
    blurb: 'The money came back to the business. Saved here, it lowers the balance and nothing else.' },
  { kind: 'converted_drawings', label: 'Permanent withdrawal',
    blurb: "Keep it as the owner's share. Not an expense — it never touches the P&L." },
  { kind: 'converted_salary', label: 'Paid salary',
    blurb: 'Treat it as pay already given. This DOES become an expense on the P&L.' },
]

// Heavy bulk-generate modal (773 lines) — only mounts when an admin clicks
// the action. Splitting it off the initial payroll chunk reduces the entry
// payload meaningfully; for users who never trigger it, it never downloads.
const BulkGenerateModal = dynamic(
  () => import('@/components/payroll/bulk-generate-modal'),
  { ssr: false },
)

// Payslip preview/send modal — only loads when "Send Payslip" is clicked.
const PayslipModal = dynamic(
  () => import('@/components/payroll/payslip-modal').then(m => m.PayslipModal),
  { ssr: false },
)

// Recharts is lazy-loaded — only fetched when the employee history chart renders.
const PayrollHistoryBar = dynamic(
  () => import('./_charts').then(m => m.PayrollHistoryBar),
  { ssr: false, loading: () => <div className="w-full h-full bg-secondary/30 rounded animate-pulse" /> },
)

// Activity timeline — lazy-loaded so it only fetches when the modal opens.
const EmployeeActivityTimeline = dynamic(
  () => import('./_activity-timeline').then(m => m.EmployeeActivityTimeline),
  { ssr: false, loading: () => <div className="h-16 bg-secondary/30 rounded-xl animate-pulse" /> },
)

// ─── Types ────────────────────────────────────────────────────────────────────

interface Employee {
  id: string
  cqid: string
  name?: string
  email?: string
  role: string
  salary_type: string
  base_salary: number
  performance_rating: number
  is_active: boolean
  reveal_salary: boolean
  salary_day?: number
  bank_details?: any
}

interface PayrollRecord {
  id: string
  employee_id: string
  month: number
  year: number
  // Monetary fields are stripped for viewers without `payroll.view_amounts`,
  // so they're optional at the type level. Workflow fields (status, paid_date,
  // employee join) remain available.
  base_salary?: number
  commission_earned?: number
  /** Corrections owed for already-closed months, paid with this payslip. */
  adjustment_earned?: number
  /** Ownership rewards — revenue/profit share, incentives, bonuses. */
  ownership_earned?: number
  /** One-off bonus keyed to this month, separate from ownership rewards. */
  bonus?: number
  advances_deducted?: number
  other_deductions?: number
  net_salary?: number
  status: string
  paid_date?: string
  employee?: { id: string; cqid: string; name?: string }
}

interface Props {
  /** Active bank accounts for Mark Paid's "Paid from" choice. */
  bankAccounts?: { id: string; name: string; is_default: boolean | null }[]
  employees: Employee[]
  payrollRecords: PayrollRecord[]
  advances: any[]
  credits: any[]
  deductions: any[]
  contributionScores: {
    task_id: string | null
    employee_id: string
    /** Stripped from payload when viewer lacks `contributions.view_earnings`. */
    earnings_inr?: number
    /** This employee's share of the task's pool, as a percentage. */
    score_percentage?: number | null
    /** True when someone typed the earning instead of the pool deriving it. */
    is_manual_override?: boolean | null
    earning_source?: string | null
    calculated_at: string
    task?: { id?: string; task_date: string; title?: string; status?: string } | null
  }[]
  /** Per-programme ownership awards — the lines behind the Ownership total.
   *  Empty for a viewer without payroll.view_amounts. */
  ownershipAwards?: {
    employee_id: string
    booked_month: number
    booked_year: number
    basis: string
    /** Rupees on a money basis; a UNIT COUNT on a per-unit basis. */
    basis_amount_inr: number
    percent: number | null
    /** Flat rupees, or ₹ per unit on a per-unit basis. */
    fixed_amount_inr: number | null
    earned_inr: number
    program_name: string
    rule_label: string | null
  }[]
  /** Prior-period corrections, with the lineage captured at detection time.
   *  Empty for a viewer without payroll.view_amounts. */
  payrollAdjustments?: {
    id: string
    employee_id: string
    source_month: number
    source_year: number
    amount_inr: number
    reason: string
    detected_at: string | null
    settled_month: number | null
    settled_year: number | null
    settled_at: string | null
    breakdown: Record<string, unknown>
  }[]
  allTasks: {
    id: string
    title: string
    task_date: string
    status: string
    /** Absent unless the viewer holds `tasks.view_pricing`. */
    billing_amount_inr?: number | null
    client?: { name: string } | null
    service?: { name: string } | null
  }[]
  /**
   * True when the viewer holds `payroll.view_amounts`. When false, base_salary,
   * commission_earned, net_salary, advance amounts, credit amounts, and
   * deduction amounts are absent from the props (stripped server-side); the
   * client uses this flag to suppress ₹ cards and totals so the UI doesn't
   * render misleading "₹0" placeholders.
   */
  showAmounts: boolean
}

// ─── Constants ────────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const TABS = ['Overview', 'Records', 'Employees', 'Advances', 'Credits']

/** Nothing to listen to: the answer only differs between the server and the browser. */
const noSubscribe = () => () => {}

// ─── Main Component ───────────────────────────────────────────────────────────

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Next salary date for an employee given their salary_day (1-31, default 1) */
function getNextSalaryDate(salaryDay = 1): Date {
  const today = new Date()
  const thisMonth = new Date(today.getFullYear(), today.getMonth(), salaryDay)
  return today <= thisMonth
    ? thisMonth
    : new Date(today.getFullYear(), today.getMonth() + 1, salaryDay)
}

function daysUntil(date: Date): number {
  return Math.ceil((date.getTime() - new Date().setHours(0,0,0,0)) / 86400000)
}

/** Clean avatar text: initials from the (privacy-aware) display name when it's
 *  a real name, otherwise the numeric part of the CQID (e.g. "001"). Keeps the
 *  gradient circles legible instead of cramming the full "CQID001". */
function avatarText(displayName: string | undefined, cqid: string): string {
  const n = (displayName || '').trim()
  if (n && !/^CQID/i.test(n)) {
    const parts = n.split(/\s+/).filter(Boolean)
    return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
  }
  return (cqid || '').replace(/^CQID/i, '') || '–'
}

// ─── Main Component ───────────────────────────────────────────────────────────

/**
 * Earnings stored on a payroll row besides base and commission: prior-period
 * adjustments, ownership rewards and bonus. Shown as one column in Month
 * close; the net itself always comes from payrollRowNet (lib/payroll/net).
 */
function storedExtras(record: { adjustment_earned?: number | null; ownership_earned?: number | null; bonus?: number | null } | null | undefined): number {
  if (!record) return 0
  return (Number(record.adjustment_earned) || 0) + (Number(record.ownership_earned) || 0) + (Number(record.bonus) || 0)
}

/** Who a credit line is against, for the Credits table: a CQID, "Unattributed", or the kind of party. */
function creditEntityLabel(cr: { employee?: { cqid?: string | null } | null; entity_type?: string | null }): string {
  if (cr.employee?.cqid) return cr.employee.cqid
  const type = (cr.entity_type || 'employee').trim()
  if (type === 'employee') return 'Unattributed'
  return type.charAt(0).toUpperCase() + type.slice(1)
}

/** Which of the three make up a payslip's "Other" figure, in words: "ownership + bonus". */
function extrasLabel(record: { adjustment_earned?: number | null; ownership_earned?: number | null; bonus?: number | null }): string {
  return [
    (Number(record.ownership_earned) || 0) !== 0 ? 'ownership' : '',
    (Number(record.adjustment_earned) || 0) !== 0 ? 'correction' : '',
    (Number(record.bonus) || 0) !== 0 ? 'bonus' : '',
  ].filter(Boolean).join(' + ')
}

/** Scores whose task is in the trash — kept for history, never paid. */
function withoutTrashedTasks<T extends { task?: unknown }>(rows: T[]): T[] {
  return rows.filter(r => !(r.task as { deleted_at?: string | null } | null)?.deleted_at)
}

export default function PayrollClient({
  bankAccounts = [],
  employees, payrollRecords, advances, credits, deductions, contributionScores, allTasks,
  ownershipAwards = [],
  payrollAdjustments = [],
  showAmounts,
}: Props) {
  // Suppress to '—' for fields that may have been stripped server-side. Math
  // that uses these fields coalesces to 0 so calculations remain stable.
  const amt = (n: number | undefined | null) => (showAmounts && n != null ? n : null)
  void amt   // kept available for callers that prefer this over inline conditionals
  const now    = new Date()
  const router = useRouter()
  const { dn, isUnlocked } = usePrivacy()
  const { toasts, dismiss, success: toastSuccess, error: toastError } = useToast()

  // ── UI state ──────────────────────────────────────────────────────────────
  const [tab, setTab] = useState('Overview')
  const [viewMonth, setViewMonth] = useState(now.getMonth() + 1)
  const [viewYear, setViewYear]   = useState(now.getFullYear())
  const [selectedEmp, setSelectedEmp]         = useState<Employee | null>(null)
  /** Attendance day drilled into inside the employee modal (YYYY-MM-DD). */
  const [selectedDay, setSelectedDay]         = useState<string | null>(null)
  const [generatePreview, setGeneratePreview] = useState<any[] | null>(null)
  const [payslipModal, setPayslipModal] = useState<{ employeeId: string } | null>(null)
  const [bulkPayslipConfirm, setBulkPayslipConfirm] = useState(false)
  const [bulkSending, setBulkSending] = useState(false)
  // Summary unless Detailed is chosen for this send — same as Send Payslip.
  const [bulkFormat, setBulkFormat] = useState<PayslipFormat>(DEFAULT_PAYSLIP_FORMAT)
  const [confirmModal, setConfirmModal]       = useState<{
    title: string; body: string; confirmLabel: string; onConfirm: () => void
    /** Shows the "Paid from" account picker (Mark Paid only). */
    bankPicker?: boolean
    /** A quieter second choice under the buttons (Mark Paid: close without a Cash Book entry). */
    secondary?: { label: string; hint: string; onClick: () => void }
  } | null>(null)
  // Preselected to the default account; kept across payments in one sitting,
  // so paying five people from Kotak is five clicks, not ten.
  const [paidFromId, setPaidFromId] = useState<string>(
    () => bankAccounts.find(a => a.is_default)?.id ?? bankAccounts[0]?.id ?? '')
  // The confirm callback is captured when the dialog opens, so it reads the
  // choice through a ref rather than a stale copy of the state.
  const paidFromRef = useRef(paidFromId)
  const [saving, setSaving] = useState(false)
  const [showBulkGenerate, setShowBulkGenerate] = useState(false)
  const [refreshingId, setRefreshingId] = useState<string | null>(null)

  // ── Records Tab Filters ───────────────────────────────────────────────────
  const [recordsFilterMonth, setRecordsFilterMonth] = useState('all')
  const [recordsFilterYear, setRecordsFilterYear]   = useState('all')
  const [recordsFilterEmpId, setRecordsFilterEmpId] = useState('all')
  const [recordsFilterStatus, setRecordsFilterStatus] = useState('all')

  // ── Live scores state (starts from server data, updated by realtime + refresh) ──
  // A trashed task's scores stay in the table but are not paid — payroll
  // (computeMonthlyCommissions) skips them, so the cards must too, or a card
  // shows commission the payslip will never carry (CQID004 Sep: ₹5,267 vs ₹5,057).
  const [liveScores, setLiveScores]   = useState(() => withoutTrashedTasks(contributionScores))
  const [refreshing, setRefreshing]   = useState(false)
  const [lastRefresh, setLastRefresh] = useState<Date>(now)
  // False on the server and while the page is being attached in the browser,
  // true straight after. The server's clock is UTC and the browser's is the
  // person's own, so a time printed in the first render never matched: React
  // threw the whole server-rendered screen away on every load ("Hydration
  // failed"). The time is drawn once the page is in the browser, as LiveClock
  // in the header does.
  const inBrowser = useSyncExternalStore(noSubscribe, () => true, () => false)

  // ── Data state ────────────────────────────────────────────────────────────
  const [payroll,    setPayroll]    = useState(payrollRecords)
  // Server-side changes (Recalculate, an award run, another tab) arrive as new
  // props on router.refresh(); without this the cards kept their first copy and
  // a recalculation looked like it changed nothing.
  const [syncedFrom, setSyncedFrom] = useState(payrollRecords)
  if (syncedFrom !== payrollRecords) { setSyncedFrom(payrollRecords); setPayroll(payrollRecords) }
  const [advList,    setAdvList]    = useState(advances)
  const [creditList, setCreditList] = useState(credits)
  const [empList,    setEmpList]    = useState(employees)

  // ── Form state ────────────────────────────────────────────────────────────
  const [showPayrollForm, setShowPayrollForm] = useState(false)
  const [showAdvanceForm, setShowAdvanceForm] = useState(false)
  const [showCreditForm,  setShowCreditForm]  = useState(false)

  const [payForm, setPayForm] = useState({
    employee_id: '', month: now.getMonth() + 1, year: now.getFullYear(),
    base_salary: '', commission_earned: '', advances_deducted: '0', other_deductions: '0', notes: '',
  })
  const [advForm, setAdvForm] = useState({
    employee_id: '', amount: '', advance_date: todayISO(now),
    reason: '', repayment_type: 'deduct_from_salary',
  })
  const [creditForm, setCreditForm] = useState({
    entity_type: 'employee', entity_id: '', credit_type: 'given',
    amount: '', credit_date: todayISO(now), notes: '',
  })

  // Settling an outstanding credit: which balance, and how it ends.
  const [settleFor, setSettleFor] = useState<
    { cqid: string | null; entityId: string | null; outstanding: number } | null
  >(null)
  const [settleForm, setSettleForm] = useState({
    kind: 'returned' as SettleKind, amount: '', date: todayISO(now), note: '',
  })
  const [settleError, setSettleError] = useState<string | null>(null)

  const supabase = createClient()

  // ── Refresh commission scores from DB (client-side fetch) ─────────────────
  // Scope: matches the server payload — last 24 months. The UI only navigates
  // ±5 months from the current view, so anything older is unreachable.
  const refreshScores = useCallback(async () => {
    setRefreshing(true)
    const windowFrom = new Date()
    windowFrom.setMonth(windowFrom.getMonth() - 24)
    // Earnings come from the priced view (lib/supabase/priced). safeFetchAll
    // swallows errors, so the view's presence is probed first.
    const { error: viewMissing } = await supabase.from('contribution_scores_priced').select('task_id').limit(1)
    const query = supabase
      .from(isMissingPricedSource(viewMissing) ? 'contribution_scores' as const : 'contribution_scores_priced' as const)
      .select('task_id, employee_id, earnings_inr, calculated_at, task:tasks(id, task_date, title, status, deleted_at)')
      .gte('calculated_at', windowFrom.toISOString())
      .order('calculated_at', { ascending: false })
      .order('id', { ascending: true })
    const { data } = await safeFetchAll(query)
    if (data) {
      setLiveScores(withoutTrashedTasks(data as any))
      setLastRefresh(new Date())
    }
    setRefreshing(false)
  }, [supabase])

  // ── Supabase Realtime: auto-update when any score changes ─────────────────
  // Debounced: a single batch contribution save can fire dozens of row events.
  // Without debouncing we'd refetch the entire scores table for each event,
  // saturating the connection. 1500 ms is long enough to coalesce a typical
  // save burst, short enough to feel live.
  //
  // EGRESS: refreshScores re-reads 24 months of scores — several pages — and
  // this channel hears EVERY score write by anyone. A Payroll tab left open in
  // the background did that all day for a screen nobody was looking at. Same
  // brake as Invoices: nothing is fetched while the tab is hidden, and one
  // refresh runs when it is looked at again, so it still cannot go stale.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let pendingWhileHidden = false

    // Also the debounce's landing point, so a save burst that ends just as
    // the tab is hidden waits for the return instead of fetching unseen.
    const doRefresh = () => {
      timer = null
      if (document.visibilityState === 'hidden') { pendingWhileHidden = true; return }
      pendingWhileHidden = false
      refreshScores()
    }
    const trigger = () => {
      if (document.visibilityState === 'hidden') { pendingWhileHidden = true; return }
      if (timer) clearTimeout(timer)
      timer = setTimeout(doRefresh, 1500)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && pendingWhileHidden) doRefresh()
    }
    // Unique per mount — a static topic name gets reused (returns the same,
    // already-subscribed channel) if the previous mount's async removeChannel
    // hasn't finished yet, which throws under React Strict Mode's dev
    // double-effect remount.
    const channel = supabase
      .channel(`payroll-scores-live-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contribution_scores' }, trigger)
      .subscribe()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      supabase.removeChannel(channel)
    }
  }, [refreshScores, supabase])

  // ── Computed ──────────────────────────────────────────────────────────────

  const monthKey = `${viewYear}-${String(viewMonth).padStart(2, '0')}`

  /** empId → monthKey → total commission (uses live scores) */
  const commissionByEmpMonth = useMemo(() => {
    const map: Record<string, Record<string, number>> = {}
    liveScores.forEach(s => {
      const dateStr = s.task?.task_date || s.calculated_at?.slice(0, 10) || ''
      const mk = dateStr.slice(0, 7)
      if (!mk) return
      if (!map[s.employee_id]) map[s.employee_id] = {}
      map[s.employee_id][mk] = (map[s.employee_id][mk] || 0) + (s.earnings_inr || 0)
    })
    return map
  }, [liveScores])

  /** empId → commission for selected month */
  const monthCommissions = useMemo(() => {
    const out: Record<string, number> = {}
    empList.forEach(e => { out[e.id] = Math.round(commissionByEmpMonth[e.id]?.[monthKey] || 0) })
    return out
  }, [empList, commissionByEmpMonth, monthKey])

  /** A payslip's commission from live scores for ITS month (not the viewed one). */
  const commissionFor = (record: { employee_id: string; month: number; year: number }) =>
    Math.round(commissionByEmpMonth[record.employee_id]?.[`${record.year}-${String(record.month).padStart(2, '0')}`] || 0)

  const monthPayroll    = useMemo(() => payroll.filter(r => r.month === viewMonth && r.year === viewYear), [payroll, viewMonth, viewYear])

  const filteredRecords = useMemo(() => {
    return payroll.filter(r => {
      if (recordsFilterMonth !== 'all' && r.month.toString() !== recordsFilterMonth) return false
      if (recordsFilterYear !== 'all' && r.year.toString() !== recordsFilterYear) return false
      if (recordsFilterEmpId !== 'all' && r.employee_id !== recordsFilterEmpId) return false
      if (recordsFilterStatus !== 'all' && r.status !== recordsFilterStatus) return false
      return true
    })
  }, [payroll, recordsFilterMonth, recordsFilterYear, recordsFilterEmpId, recordsFilterStatus])
  const processedEmpIds = useMemo(() => new Set(monthPayroll.map(r => r.employee_id)), [monthPayroll])

  /** empId → Set of worked dates (YYYY-MM-DD) in selected month (uses live scores) */
  const attendanceByEmp = useMemo(() => {
    const map: Record<string, Set<string>> = {}
    liveScores.forEach(s => {
      const dateStr = (s.task?.task_date || s.calculated_at?.slice(0, 10) || '').slice(0, 10)
      if (dateStr.startsWith(monthKey)) {
        if (!map[s.employee_id]) map[s.employee_id] = new Set()
        map[s.employee_id].add(dateStr)
      }
    })
    return map
  }, [liveScores, monthKey])

  const scoredTaskIds = useMemo(() => {
    const ids = new Set<string>()
    liveScores.forEach(s => {
      // Use task_id if set, otherwise fall back to the joined task's id
      const tid = s.task_id || (s.task as any)?.id
      if (tid) ids.add(tid)
    })
    return ids
  }, [liveScores])

  /** Completed tasks in selected month that have no contribution scores */
  const missingContribTasks = useMemo(() =>
    allTasks.filter(t => t.task_date?.startsWith(monthKey) && !scoredTaskIds.has(t.id)),
  [allTasks, scoredTaskIds, monthKey])

  const monthStats = useMemo(() => {
    const total   = monthPayroll.reduce((s, r) => s + (r.net_salary || 0), 0)
    const paid    = monthPayroll.filter(r => r.status === 'paid').reduce((s, r) => s + (r.net_salary || 0), 0)
    return { total, paid, pending: total - paid, count: monthPayroll.length, paidCount: monthPayroll.filter(r => r.status === 'paid').length }
  }, [monthPayroll])

  const unprocessedEmps = useMemo(() => empList.filter(e => e.is_active && !processedEmpIds.has(e.id)), [empList, processedEmpIds])

  // ── Helpers ───────────────────────────────────────────────────────────────

  /** 6 months of bar-chart data for an employee (ending at viewMonth) */
  function getEmpHistory(empId: string) {
    return Array.from({ length: 6 }, (_, i) => {
      const d  = new Date(viewYear, viewMonth - 1 - (5 - i), 1)
      const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      const record     = payroll.find(r => r.employee_id === empId && r.month === d.getMonth() + 1 && r.year === d.getFullYear())
      const commission = Math.round(commissionByEmpMonth[empId]?.[mk] || 0)
      return {
        month:      MONTHS[d.getMonth()],
        base:       record?.base_salary      || 0,
        commission: record?.commission_earned ?? commission,
      }
    })
  }

  /** Tasks with contribution scores for this employee in selected month */
  /**
   * This employee's tasks for the month, each paired with the contribution
   * score that produced its earning — so the modal can show not just WHAT was
   * earned but how it was derived (task value × share).
   */
  /** The programme lines making up one employee's Ownership total this month. */
  function getEmpOwnershipAwards(empId: string) {
    return ownershipAwards
      .filter(a => a.employee_id === empId && a.booked_month === viewMonth && a.booked_year === viewYear)
      .sort((a, b) => b.earned_inr - a.earned_inr)
  }

  /** Ownership this month before a payslip exists — the awards it will carry. */
  function monthOwnership(empId: string) {
    return Math.round(getEmpOwnershipAwards(empId).reduce((t, a) => t + (Number(a.earned_inr) || 0), 0))
  }

  /**
   * The adjustments landing on THIS month's payslip for one employee.
   *
   * A settled row belongs to the month it was paid in; an unsettled one is
   * what the next open payroll will pay, which is the month being viewed.
   */
  function getEmpAdjustments(empId: string) {
    // Unsettled rows are listed only under the one payslip that carries them
    // (or, while no payslip does, under a month that has no payslip yet).
    const slips = payroll.filter(r => r.employee_id === empId)
    const target = pickAdjustmentTarget(slips)
    const carriesOpen = target
      ? target.month === viewMonth && target.year === viewYear
      : !slips.some(r => r.month === viewMonth && r.year === viewYear)
    return payrollAdjustments
      .filter(a => {
        if (a.employee_id !== empId) return false
        // Held for later: on no payslip yet (listed under "Held for later").
        if (isHeld(a)) return false
        return a.settled_at
          ? a.settled_month === viewMonth && a.settled_year === viewYear
          : carriesOpen
      })
      .sort((a, b) => (b.source_year - a.source_year) || (b.source_month - a.source_month))
  }

  function getEmpMonthTasks(empId: string) {
    const scoreByTask = new Map<string, typeof liveScores[number]>()
    for (const s of liveScores) {
      if (s.employee_id !== empId) continue
      if (!(s.task?.task_date || s.calculated_at || '').startsWith(monthKey)) continue
      if (s.task_id) scoreByTask.set(s.task_id, s)
    }
    return allTasks
      .filter(t => scoreByTask.has(t.id))
      .map(t => ({ ...t, score: scoreByTask.get(t.id)! }))
      // Biggest earners first — the useful reading order on a pay review.
      .sort((a, b) => (b.score.earnings_inr ?? 0) - (a.score.earnings_inr ?? 0))
  }

  // ── Month navigation ──────────────────────────────────────────────────────

  function navigateMonth(dir: -1 | 1) {
    const d = new Date(viewYear, viewMonth - 1 + dir, 1)
    setViewMonth(d.getMonth() + 1)
    setViewYear(d.getFullYear())
    // The drilled-into day belongs to the month we just left.
    setSelectedDay(null)
  }

  // ── Auto-generate ─────────────────────────────────────────────────────────

  function openGeneratePreview() {
    const preview = unprocessedEmps.map(emp => {
      const commission      = monthCommissions[emp.id] || 0
      const ownership       = monthOwnership(emp.id)
      // Never more advance than the payslip pays before it: the net stops at
      // 0, so the rest would only look recovered. It stays pending for a later
      // payslip. The Overview card shows the same figures (draftPayslip).
      const draft = draftPayslip({ base: emp.base_salary, commission, ownership, pendingAdvances: pendingAdvanceOf(emp.id) })
      return { employee: emp, base_salary: emp.base_salary || 0, commission_earned: commission, ownership_earned: ownership, advances_deducted: draft.advances, advances_left: draft.advancesLeft, other_deductions: 0, net_salary: draft.net }
    })
    setGeneratePreview(preview)
  }

  async function confirmGenerate() {
    if (!generatePreview) return
    setSaving(true)
    const records = generatePreview.map(p => ({
      employee_id: p.employee.id, month: viewMonth, year: viewYear,
      base_salary: p.base_salary, commission_earned: p.commission_earned,
      advances_deducted: p.advances_deducted, other_deductions: p.other_deductions,
      net_salary: p.net_salary, status: 'pending' as const,
    }))
    const result = await bulkGeneratePayroll(records)
    if (result.ok && result.data) {
      setPayroll(p => [...result.data!.rows, ...p]); setGeneratePreview(null)
      applyAdvanceChanges(result.data.advances)
      if (result.warning) toastError('Generated, but check the advances', result.warning, 15000)
    }
    else toastError('Payroll was not generated', result.error)
    setSaving(false)
  }

  /**
   * After a payslip is saved: the advances it recovered, as the server left
   * them. Without this the list kept saying "pending" until the page was
   * reloaded, and Generate for another month took the same advance off again.
   */
  function applyAdvanceChanges(ch?: AdvanceChanges) {
    if (!ch) return
    const repaid = new Set(ch.repaidIds)
    const reduced = new Map(ch.reduced.map(r => [r.id, r]))
    setAdvList(list => [
      ...ch.added,
      ...list.map(a => repaid.has(a.id) ? { ...a, status: 'repaid' } : reduced.has(a.id) ? { ...a, ...reduced.get(a.id) } : a),
    ])
  }

  /** What is still pending against one employee, as this page knows it. */
  function pendingAdvanceOf(employeeId: string): number {
    return advList
      .filter((a: any) => a.employee_id === employeeId && a.status === 'pending')
      .reduce((sum: number, a: any) => sum + (a.amount || 0), 0)
  }

  // ── Mark paid ─────────────────────────────────────────────────────────────

  function confirmMarkPaid(id: string) {
    const record    = payroll.find(r => r.id === id)
    const emp       = empList.find(e => e.id === record?.employee_id)
    const monthName = record ? MONTHS[record.month - 1] : ''
    // Show the live (up-to-date) net amount in the confirmation — from the
    // payslip's OWN month. monthCommissions is the month shown at the top, so
    // a Records-tab row from Apr 2026 showed November's ₹171.
    const liveCommission = record ? commissionFor(record) : 0
    const liveNet = record ? payrollRowNet(record, { commission: liveCommission }) : 0
    const displayNet = liveNet || record?.net_salary || 0
    // Full consequences up front: marking paid also writes the salary expense
    // into the Cash Book (previously only revealed by the Undo dialog), and
    // when the live recompute differs from the saved record, both figures are
    // shown so the owner knows exactly which number is being committed.
    const savedNet = record?.net_salary || 0
    const drifted = liveNet > 0 && savedNet > 0 && Math.round(liveNet) !== Math.round(savedNet)
    setConfirmModal({
      title:        'Mark Salary as Paid',
      body:         `Mark ${dn(emp) || 'this employee'}'s salary for ${monthName} ${record?.year ?? ''} as paid?\n` +
        (drifted
          ? `Current calculation: ₹${liveNet.toLocaleString('en-IN')} (saved record shows ₹${savedNet.toLocaleString('en-IN')} — the current figure is what gets paid).\n`
          : `Net: ₹${displayNet.toLocaleString('en-IN')}.\n`) +
        `Records today as the payment date and adds this amount as a salary expense in the Cash Book.`,
      confirmLabel: 'Mark Paid',
      onConfirm:    () => markPaid(id),
      bankPicker:   true,
      secondary: {
        label: 'Already paid outside the app — close it',
        hint:  `Keeps the saved ₹${savedNet.toLocaleString('en-IN')} and marks it paid on the last day of its month. Nothing is added to the Cash Book.`,
        onClick: () => closeWithoutPayment(id),
      },
    })
  }

  async function closeWithoutPayment(id: string) {
    setConfirmModal(null)
    const result = await closePayrollWithoutPayment(id)
    if (result.ok && result.data) {
      setPayroll(p => p.map(r => r.id === id ? { ...r, ...result.data!.updates } : r))
      toastSuccess('Payslip closed', 'Marked paid. No Cash Book entry was made.')
    } else {
      toastError('Not closed', result.error)
    }
  }

  async function markPaid(id: string) {
    setConfirmModal(null)
    const error = await payOne(id)
    if (error) toastError('Not paid', error)
  }

  /** Pay one payslip. Resolves to why it was not paid, or null when it was. */
  async function payOne(id: string): Promise<string | null> {
    const record = payroll.find(r => r.id === id)
    if (!record) return 'Payslip not found — reload the page.'
    const liveCommission = commissionFor(record)
    const liveNet = payrollRowNet(record, { commission: liveCommission })
    const finalNet = liveNet || record.net_salary || 0
    const emp = empList.find(e => e.id === record.employee_id)
    const result = await markPayrollPaid({
      id,
      employeeId: record.employee_id,
      employeeCqid: emp?.cqid || 'Employee',
      month: record.month,
      year: record.year,
      finalNet,
      liveCommission,
      // finalNet includes these (storedExtras) — they must be sent too, or the
      // payslip is saved with them as ₹0 while its net still counts them, and
      // a prior-period adjustment is never settled (so it would recur).
      liveAdjustment: Number(record.adjustment_earned) || 0,
      liveOwnership: Number(record.ownership_earned) || 0,
      salaryCategory: '001480fa-6ea1-47e5-9461-aef7a914fac5',
      bankAccountId: paidFromRef.current || null,
    })
    if (result.ok && result.data) {
      setPayroll(p => p.map(r => r.id === id ? { ...r, ...result.data!.updates } : r))
      return null
    }
    // The server re-works the figures before paying; when they moved it
    // saves them and pays nothing, so show the fresh numbers and say why.
    if (result.data?.updates) setPayroll(p => p.map(r => r.id === id ? { ...r, ...result.data!.updates } : r))
    return result.error || 'Not paid.'
  }

  // ── Held for later ────────────────────────────────────────────────────────
  const [holdDraft, setHoldDraft] = useState<HoldDraft | null>(null)
  const applyChanged = (changed: { id: string; updates: Record<string, unknown> }[]) =>
    setPayroll(p => p.map(r => { const c = changed.find(x => x.id === r.id); return c ? { ...r, ...c.updates } : r }))

  async function holdAmount(payrollId: string, amount: number, note: string): Promise<string | null> {
    const result = await holdFromPayslip({ payrollId, amount, note })
    if (!result.ok) return result.error || 'Could not hold it.'
    applyChanged(result.data?.changed ?? [])
    router.refresh()   // the held list comes from the server
    toastSuccess('Held for later', `₹${Math.round(amount).toLocaleString('en-IN')} is off this payslip until you choose Pay now.`)
    return null
  }

  async function releaseHeld(key: string): Promise<string | null> {
    const result = await releaseHeldAmount(key)
    if (!result.ok) return result.error || 'Could not release it.'
    applyChanged(result.data?.changed ?? [])
    router.refresh()
    toastSuccess(result.data?.outcome === 'removed' ? 'Hold removed' : 'Added to the next unpaid payslip')
    return null
  }

  function heldFor(empId: string) {
    return payrollAdjustments.filter(a => a.employee_id === empId && isHeld(a) && !a.settled_at).map(a => {
      const key = holdKeyOf(a)
      // "Paid" is about the payslip it was kept back from, not the ledger row:
      // a hold that exactly cancels a correction is never stamped settled.
      const from = payroll.find(r => r.employee_id === empId && r.month === a.source_month && r.year === a.source_year)
      return {
        key, amount: Math.abs(a.amount_inr), note: holdNoteOf(a),
        fromLabel: `${MONTHS[a.source_month - 1]} ${a.source_year}`,
        payslipPaid: !from || from.status === 'paid',
      }
    })
  }

  /** Everyone's month on one line, for Month close. */
  const closeRows: CloseRow[] = empList.filter(e => e.is_active).map(emp => {
    const record = monthPayroll.find(r => r.employee_id === emp.id)
    const prev = viewMonth === 1 ? { m: 12, y: viewYear - 1 } : { m: viewMonth - 1, y: viewYear }
    const last = payroll.find(r => r.employee_id === emp.id && r.month === prev.m && r.year === prev.y)
    const paid = record?.status === 'paid'
    const rewards = record ? (paid ? record.commission_earned || 0 : commissionFor(record)) : 0
    const deductions = record ? (record.advances_deducted || 0) + (record.other_deductions || 0) : 0
    const live = record ? payrollRowNet(record, { commission: rewards }) : 0
    return {
      payrollId: record?.id ?? null, employeeId: emp.id, label: dn(emp) || emp.cqid,
      status: !record ? 'none' : paid ? 'paid' : 'pending',
      base: record?.base_salary || 0, rewards, extras: storedExtras(record), deductions,
      held: heldFor(emp.id).reduce((s, h) => s + h.amount, 0),
      net: !record ? 0 : paid ? record.net_salary || 0 : live || record.net_salary || 0,
      lastNet: last ? last.net_salary || 0 : null,
    }
  })

  function confirmMarkUnpaid(id: string) {
    const record    = payroll.find(r => r.id === id)
    const emp       = empList.find(e => e.id === record?.employee_id)
    const monthName = record ? MONTHS[record.month - 1] : ''
    setConfirmModal({
      title:        'Undo Payment',
      body:         `Mark ${dn(emp) || 'this employee'}'s salary for ${monthName} ${record?.year ?? ''} back to Pending?\nThis will also remove the Cash Book expense entry.`,
      confirmLabel: 'Mark as Pending',
      onConfirm:    () => markUnpaid(id),
    })
  }

  async function markUnpaid(id: string) {
    setConfirmModal(null)
    const result = await markPayrollUnpaid(id)
    if (result.ok) {
      // The restored corrections and net come back with the result.
      setPayroll(p => p.map(r => r.id === id ? { ...r, ...(result.data?.updates ?? {}), status: 'pending', paid_date: undefined } : r))
      // Pending again, but the salary entry stayed in the Cash Book: paying
      // again would count the salary twice, so it stays up long enough to read.
      if (result.warning) toastError('Undone, but check the Cash Book', result.warning, 15000)
    } else {
      toastError('Not undone', result.error)
    }
  }

  async function toggleReveal(empId: string, current: boolean) {
    // A save that failed or was refused used to leave the switch as it was
    // and say nothing, so "Salary hidden" could be pressed, appear to do
    // nothing, and be taken for a slow screen.
    const failed = (why?: string) => toastError(
      current ? 'Salary is still visible' : 'Salary is still hidden',
      why || 'The change could not be saved. Try again.',
    )
    try {
      const result = await toggleRevealSalary(empId, current)
      if (result.ok) setEmpList(e => e.map(emp => emp.id === empId ? { ...emp, reveal_salary: !current } : emp))
      else failed(result.error)
    } catch {
      failed()
    }
  }

  // ── Bulk payslip send (all PAID employees this month) ─────────────────────
  async function handleBulkPayslips() {
    setBulkSending(true)
    const result = await sendBulkPayslips({ month: viewMonth, year: viewYear, format: bulkFormat })
    setBulkSending(false)
    setBulkPayslipConfirm(false)
    if (result.ok && result.data) {
      const { sent, failed } = result.data
      if (failed === 0) toastSuccess(`Payslips sent`, `${sent} payslip${sent !== 1 ? 's' : ''} emailed for ${MONTHS[viewMonth - 1]}`)
      else toastError(`${sent} sent · ${failed} failed`, result.data.results.filter(r => !r.ok).map(r => `${r.cqid}: ${r.error}`).join('; '))
    } else {
      toastError('Bulk send failed', result.error)
    }
  }

  // ── Refresh Payroll ───────────────────────────────────────────────────────

  async function handleRefreshPayroll(id: string) {
    const record = payroll.find(r => r.id === id)
    if (!record || record.status === 'paid') return
    const liveComm = monthCommissions[record.employee_id] || 0
    const liveNet = payrollRowNet(record, { commission: liveComm })
    
    setRefreshingId(id)
    try {
      const result = await refreshPayrollRecord({
        id,
        newCommission: liveComm,
        newNetSalary: liveNet
      })
      if (result.ok && result.data) {
        setPayroll(prev => prev.map(p => p.id === id ? result.data!.row : p))
        // success silent
      } else {
        // The app's own message, as everywhere else on this screen. A browser
        // alert box froze the page until it was dismissed and, in the desktop
        // app, carried the site's address as its title.
        toastError(result.error || 'The payslip could not be refreshed. Try again.')
      }
    } catch (e: any) {
      toastError(e.message || 'The payslip could not be refreshed. Try again.')
    } finally {
      setRefreshingId(null)
    }
  }

  // Whether a pending record's saved figures differ from the live recompute by
  // ≥ ₹1. The rounding tolerance keeps the Refresh affordance from appearing
  // for sub-rupee float noise. Paid records are immutable → never out of sync.
  function payrollOutOfSync(record: any): boolean {
    if (!record || record.status !== 'pending') return false
    const liveComm = monthCommissions[record.employee_id] || 0
    const liveNet = payrollRowNet(record, { commission: liveComm })
    return Math.round(record.commission_earned || 0) !== Math.round(liveComm)
      || Math.round(record.net_salary || 0) !== Math.round(liveNet)
  }

  // ── Exports ───────────────────────────────────────────────────────────────

  function dl(csv: string, name: string) {
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    Object.assign(document.createElement('a'), { href: url, download: name }).click()
    URL.revokeObjectURL(url)
  }

  function exportPayrollCSV() {
    // The payslips the Records tab is showing, with its filters. It used to be
    // the month chosen on the Overview tab, which this tab does not show: with
    // every month on screen and no payslip yet for that month, the file held
    // a header and nothing else.
    const csv = payrollCsv(filteredRecords, id => {
      const emp = empList.find(e => e.id === id)
      const slip = filteredRecords.find(r => r.employee_id === id)
      return { name: dn(emp || slip?.employee) || '', cqid: emp?.cqid || slip?.employee?.cqid || '' }
    })
    dl(csv, recordsFileName(
      { month: recordsFilterMonth, year: recordsFilterYear, employeeId: recordsFilterEmpId, status: recordsFilterStatus },
      id => empList.find(e => e.id === id)?.cqid,
    ))
  }

  function exportAdvancesCSV() {
    const header = ['Employee', 'Amount', 'Date', 'Reason', 'Type', 'Status']
    const rows = advList.map((a: any) => {
      const emp = empList.find(e => e.id === a.employee_id)
      return [dn(emp) || '', a.amount, a.advance_date, a.reason || '', a.repayment_type || '', a.status || '']
    })
    // toCsv doubles a quote inside a reason; the hand-made quoting broke the row there.
    dl(toCsv(header, rows), `advances-${todayISO(now)}.csv`)
  }

  // ── Salary slip ───────────────────────────────────────────────────────────

  function printSalarySlip(record: PayrollRecord) {
    const emp     = empList.find(e => e.id === record.employee_id)
    const empName = dn(emp || record.employee)
    const mon     = MONTHS[record.month - 1]
    const inr  = (n: number) => `₹${(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
    const signed = (n: number) => `${n < 0 ? '−' : '+'} ${inr(Math.abs(n))}`
    const ded  = (record.advances_deducted || 0) + (record.other_deductions || 0)
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/>
<title>Salary Slip — ${empName} — ${mon} ${record.year}</title>
<style>
  body{font-family:-apple-system,Arial,sans-serif;color:#111;padding:32px;max-width:560px;margin:auto}
  h1{font-size:20px;margin:0 0 4px}.sub{color:#666;font-size:13px;margin-bottom:24px}
  table{width:100%;border-collapse:collapse;margin-bottom:16px}
  th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#888;border-bottom:2px solid #e5e7eb;padding:6px 0}
  td{padding:10px 0;border-bottom:1px solid #f3f4f6;font-size:14px}td:last-child{text-align:right;font-weight:600}
  .total td{border-top:2px solid #111;border-bottom:none;font-weight:700;font-size:16px;padding-top:14px}
  .green{color:#16a34a}.red{color:#dc2626}
  .stamp{display:inline-block;border:2px solid #16a34a;color:#16a34a;border-radius:6px;padding:4px 14px;font-weight:700;font-size:13px;margin-top:12px;transform:rotate(-4deg)}
  .pending{border-color:#d97706;color:#d97706}
  @media print{button{display:none}}
</style></head><body>
<h1>Salary Slip</h1><p class="sub">Cirqle Works &nbsp;|&nbsp; ${mon} ${record.year}</p>
<table><tr><th>Employee</th><th>CQID</th><th>Period</th></tr>
<tr><td>${empName}</td><td>${emp?.cqid || '—'}</td><td>${mon} ${record.year}</td></tr></table>
<table><tr><th>Component</th><th>Amount</th></tr>
<tr><td>Base Salary</td><td>${inr(record.base_salary ?? 0)}</td></tr>
<tr class="green"><td>Commission Earned</td><td class="green">+ ${inr(record.commission_earned ?? 0)}</td></tr>
${(record.ownership_earned || 0) !== 0 ? `<tr><td>Ownership</td><td>${signed(record.ownership_earned || 0)}</td></tr>` : ''}
${(record.adjustment_earned || 0) !== 0 ? `<tr><td>Adjustment (earlier months)</td><td>${signed(record.adjustment_earned || 0)}</td></tr>` : ''}
${(record.bonus || 0) !== 0 ? `<tr><td>Bonus</td><td>${signed(record.bonus || 0)}</td></tr>` : ''}
${ded > 0 ? `<tr class="red"><td>Deductions (advance + other)</td><td class="red">− ${inr(ded)}</td></tr>` : ''}
<tr class="total"><td>Net Salary</td><td>${inr(record.net_salary ?? 0)}</td></tr></table>
<div>${record.status === 'paid' ? `<span class="stamp">✓ Paid — ${record.paid_date || ''}</span>` : `<span class="stamp pending">Pending</span>`}</div>
<p style="margin-top:32px;font-size:11px;color:#999">Generated by Cirqle ERP on ${new Date().toLocaleDateString('en-GB')}</p>
<script>window.print()</script></body></html>`
    openHtmlWindow(html, { features: 'width=640,height=800' })
  }

  // ── Payroll form helpers ──────────────────────────────────────────────────

  const netSalary = computeNet({
    base:       parseFloat(payForm.base_salary),
    commission: parseFloat(payForm.commission_earned),
    advances:   parseFloat(payForm.advances_deducted),
    other:      parseFloat(payForm.other_deductions),
  })

  const formMonthKey     = `${payForm.year}-${String(payForm.month).padStart(2, '0')}`
  const selectedEmpForm  = empList.find(e => e.id === payForm.employee_id)
  const scoredCommission = payForm.employee_id
    ? Math.round(commissionByEmpMonth[payForm.employee_id]?.[formMonthKey] || 0)
    : null

  function autoFillFromContributions() {
    if (!payForm.employee_id) return
    setPayForm(p => ({
      ...p,
      commission_earned: String(scoredCommission || 0),
      base_salary: selectedEmpForm?.base_salary ? String(selectedEmpForm.base_salary) : p.base_salary,
    }))
  }

  async function savePayroll(e: React.FormEvent) {
    e.preventDefault(); setSaving(true)
    const result = await createPayrollRecord({
      employee_id: payForm.employee_id, month: payForm.month, year: payForm.year,
      base_salary: parseFloat(payForm.base_salary) || 0,
      commission_earned: parseFloat(payForm.commission_earned) || 0,
      advances_deducted: parseFloat(payForm.advances_deducted) || 0,
      other_deductions:  parseFloat(payForm.other_deductions) || 0,
      net_salary: netSalary,
    })
    if (result.ok && result.data) {
      setPayroll(p => [result.data!.row, ...p]); setShowPayrollForm(false)
      applyAdvanceChanges(result.data.advances)
      if (result.warning) toastError('Saved, but check the advances', result.warning, 15000)
      else if (result.data.note) toastSuccess('Payslip saved', result.data.note)
    }
    else toastError('The payslip was not saved', result.error)
    setSaving(false)
  }

  async function saveAdvance(e: React.FormEvent) {
    e.preventDefault(); setSaving(true)
    const result = await createSalaryAdvance({
      employee_id: advForm.employee_id, amount: parseFloat(advForm.amount) || 0,
      advance_date: advForm.advance_date, reason: advForm.reason,
      repayment_type: advForm.repayment_type,
    })
    if (result.ok && result.data) { setAdvList((a: any[]) => [result.data!.row, ...a]); setShowAdvanceForm(false) }
    else toastError('The advance was not saved', result.error)
    setSaving(false)
  }

  async function saveCredit(e: React.FormEvent) {
    e.preventDefault(); setSaving(true)
    const result = await createCreditEntry({
      entity_type: creditForm.entity_type, entity_id: creditForm.entity_id,
      credit_type: creditForm.credit_type, amount: parseFloat(creditForm.amount) || 0,
      credit_date: creditForm.credit_date, notes: creditForm.notes,
    })
    if (result.ok && result.data) { setCreditList((c: any[]) => [result.data!.row, ...c]); setShowCreditForm(false) }
    else toastError('The credit was not saved', result.error)
    setSaving(false)
  }

  // ── Who still holds money ────────────────────────────────────────────────
  // Derived from the same rows the table below shows, through the same pure
  // function the dashboard and the server action use. One arithmetic, three
  // readers — the balance on screen is the balance the action checks.
  const creditLedger = useMemo(() => buildCreditLedger(
    (creditList as any[])
      .filter(cr => ['given', 'returned', 'converted_drawings', 'converted_salary'].includes(cr.credit_type))
      .map((cr): CreditMovement => ({
        direction: cr.credit_type as CreditDirection,
        employeeCqid: cr.employee?.cqid ?? null,
        amountInr: Number(cr.amount) || 0,
        entryId: cr.id,
        entryDate: cr.credit_date,
        description: cr.notes ?? null,
      })),
  ), [creditList])

  const owing = useMemo(() => stillOwing(creditLedger), [creditLedger])
  // More returned or converted than was ever given. Never money owed, always
  // an entry to check, and counted in the total the box below shows.
  const overReturned = useMemo(() => overSettled(creditLedger), [creditLedger])

  // entity_id to write against, found from the rows that made the balance.
  const entityIdFor = useCallback((cqid: string | null) => {
    const row = (creditList as any[]).find(cr => (cr.employee?.cqid ?? null) === cqid && cr.entity_id)
    return row?.entity_id ?? null
  }, [creditList])

  function openSettle(cqid: string | null, outstanding: number) {
    setSettleFor({ cqid, entityId: entityIdFor(cqid), outstanding })
    // Default to the whole balance — settling in full is the common case,
    // and a partial is one edit away.
    setSettleForm({ kind: 'returned', amount: String(outstanding), date: todayISO(new Date()), note: '' })
    setSettleError(null)
  }

  async function saveSettle(e: React.FormEvent) {
    e.preventDefault()
    if (!settleFor) return
    setSaving(true); setSettleError(null)
    const result = await convertCredit({
      entityId: settleFor.entityId,
      entityType: 'employee',
      kind: settleForm.kind,
      amount: parseFloat(settleForm.amount) || 0,
      date: settleForm.date,
      note: settleForm.note || null,
    })
    if (result.ok && result.data) {
      setCreditList((c: any[]) => [result.data!.row, ...c])
      setSettleFor(null)
      toastSuccess(`Settled \u20b9${(parseFloat(settleForm.amount) || 0).toLocaleString('en-IN')}`)
    } else {
      setSettleError(result.error || 'Could not settle that.')
    }
    setSaving(false)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div>
      <Header
        title="HR & Payroll"
        subtitle="Smart payroll with automatic commission calculation"
        actions={
          <div className="flex items-center gap-2">
            {tab === 'Records' && <>
              <button onClick={exportPayrollCSV} aria-label="Export CSV" className="flex items-center gap-1.5 bg-secondary/50 hover:bg-secondary border border-border/50 text-[13px] font-medium px-3 py-1.5 rounded-lg text-muted-foreground hover:text-foreground transition-colors shadow-sm whitespace-nowrap">
                <Download className="w-4 h-4 shrink-0" /><span className="hidden sm:inline">Export CSV</span>
              </button>
              <button onClick={() => setShowPayrollForm(true)} className="flex items-center gap-1.5 gradient-bg text-white text-[13px] font-medium px-3 py-1.5 rounded-lg hover:opacity-90 whitespace-nowrap shadow-sm">
                <Plus className="w-4 h-4 shrink-0" /> Add Manual
              </button>
            </>}
            {tab === 'Overview' && (
              <button onClick={() => setShowBulkGenerate(true)} className="flex items-center gap-1.5 bg-secondary/50 hover:bg-secondary border border-border/50 text-[13px] font-medium px-3 py-1.5 rounded-lg text-muted-foreground hover:text-foreground transition-colors shadow-sm whitespace-nowrap">
                <Zap className="w-4 h-4 shrink-0" /> Bulk Generate
              </button>
            )}
            {tab === 'Advances' && <>
              <button onClick={exportAdvancesCSV} aria-label="Export CSV" className="flex items-center gap-1.5 bg-secondary/50 hover:bg-secondary border border-border/50 text-[13px] font-medium px-3 py-1.5 rounded-lg text-muted-foreground hover:text-foreground transition-colors shadow-sm whitespace-nowrap">
                <Download className="w-4 h-4 shrink-0" /><span className="hidden sm:inline">Export CSV</span>
              </button>
              <button onClick={() => setShowAdvanceForm(true)} className="flex items-center gap-1.5 gradient-bg text-white text-[13px] font-medium px-3 py-1.5 rounded-lg hover:opacity-90 whitespace-nowrap shadow-sm">
                <Plus className="w-4 h-4 shrink-0" /> Add Advance
              </button>
            </>}
            {tab === 'Credits' && (
              <button onClick={() => setShowCreditForm(true)} className="flex items-center gap-1.5 gradient-bg text-white text-[13px] font-medium px-3 py-1.5 rounded-lg hover:opacity-90 whitespace-nowrap shadow-sm">
                <Plus className="w-4 h-4 shrink-0" /> Add Credit
              </button>
            )}
          </div>
        }
      />

      <div className="p-4 sm:p-6 space-y-4">

        {/* ── Sticky tab bar — stays pinned just below the Header as the
              page scrolls (top offset matches Header height: 68/72px). ── */}
        <div className="sticky top-[68px] sm:top-[72px] z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 py-2 bg-background/80 backdrop-blur-md border-b border-border/50">
          <div className="flex bg-secondary/30 border border-border/50 p-0.5 w-fit overflow-x-auto max-w-full hide-scrollbar rounded-xl">
            {TABS.map(t => (
              <button key={t} onClick={() => setTab(t)}
                className={cn(
                  "px-4 py-1.5 rounded-lg text-[13px] font-medium transition relative whitespace-nowrap",
                  tab === t ? "bg-background text-foreground shadow-sm ring-1 ring-border/50" : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
                )}>
                {t}
                {t === 'Overview' && missingContribTasks.length > 0 &&
                  viewMonth === now.getMonth() + 1 && viewYear === now.getFullYear() && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-white text-[9px] font-bold flex items-center justify-center leading-none shadow-sm ring-2 ring-background">
                    {missingContribTasks.length > 99 ? '99+' : missingContribTasks.length}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* ════════════════════════════════════════════════════
            OVERVIEW TAB
        ════════════════════════════════════════════════════ */}
        {tab === 'Overview' && (
          <div className="space-y-4">

            {/* Month navigation + summary */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button onClick={() => navigateMonth(-1)} aria-label="Previous month" className="p-2 rounded-lg bg-secondary border border-border hover:bg-secondary/80 transition-colors">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-base font-semibold w-32 text-center">{MONTHS[viewMonth - 1]} {viewYear}</span>
                <button onClick={() => navigateMonth(1)} aria-label="Next month" className="p-2 rounded-lg bg-secondary border border-border hover:bg-secondary/80 transition-colors">
                  <ChevronRight className="w-4 h-4" />
                </button>
                {(viewMonth !== now.getMonth() + 1 || viewYear !== now.getFullYear()) && (
                  <button onClick={() => { setViewMonth(now.getMonth() + 1); setViewYear(now.getFullYear()) }}
                    className="text-xs text-primary hover:underline ml-1">
                    This month
                  </button>
                )}
                {/* Live indicator + refresh */}
                <div className="flex items-center gap-1.5 ml-2">
                  <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <span className={`w-1.5 h-1.5 rounded-full ${refreshing ? 'bg-amber-400 animate-pulse' : 'bg-green-400'}`} />
                    {refreshing ? 'Updating…' : inBrowser ? `Live · ${lastRefresh.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'Live'}
                  </span>
                  <button onClick={refreshScores} disabled={refreshing} title="Refresh contribution scores"
                    className="p-1.5 rounded-lg hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40">
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  </button>
                  {/* This writes commission, ownership and net onto every
                      PENDING payslip for the viewed month. As a bare ⚡ icon
                      8px from the harmless refresh it was one mis-click from
                      restating a month; now it is named and confirmed. */}
                  <button
                    onClick={() => setConfirmModal({
                      title: `Recalculate ${MONTHS[viewMonth - 1]} ${viewYear} payroll?`,
                      body: `Re-reads contribution earnings and ownership awards, then updates commission and net on every PENDING payslip for this month. Already-paid payslips are never changed.`,
                      confirmLabel: 'Recalculate month',
                      onConfirm: async () => {
                        // Close first — left open, the dialog hid the result
                        // toast and read as a button that did nothing.
                        setConfirmModal(null)
                        setRefreshing(true)
                        const result = await recalculatePayrollForMonth({
                          month: viewMonth,
                          year: viewYear,
                          source: 'manual_refresh'
                        })
                        setRefreshing(false)
                        if (result.ok) {
                          // Task and contribution edits already recalculate the
                          // month, so "nothing to change" is the usual outcome —
                          // say what was checked so it doesn't read as a dead click.
                          const n = result.data?.updated ?? 0
                          const checked = result.data?.checked ?? 0
                          const label = `${MONTHS[viewMonth - 1]} ${viewYear}`
                          if (checked === 0) {
                            toastSuccess(`${label}: no pending payslips`, 'Only pending payslips are recalculated. Generate payroll first, or this month is already paid.')
                          } else {
                            toastSuccess(
                              n > 0 ? `${label} payroll recalculated` : `${label} payroll is up to date`,
                              n > 0
                                ? `${n} of ${checked} pending payslip${checked !== 1 ? 's' : ''} updated.`
                                : `Checked ${checked} pending payslip${checked !== 1 ? 's' : ''} — commission, ownership and adjustments already match.`,
                            )
                          }
                          router.refresh()
                        } else {
                          toastError('Payroll refresh failed', result.error)
                        }
                      },
                    })}
                    disabled={refreshing}
                    title="Recalculate pending payroll for this month"
                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 text-[11px] font-medium"
                  >
                    <Zap className={`w-3.5 h-3.5 ${refreshing ? 'animate-pulse' : ''}`} />
                    <span className="hidden sm:inline">Recalculate…</span>
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <div className="text-xs px-3 py-1.5 rounded-lg bg-card border border-border">
                  Total: <span className="font-semibold text-foreground">₹{monthStats.total.toLocaleString('en-IN')}</span>
                </div>
                {monthStats.paid > 0 && (
                  <div className="text-xs px-3 py-1.5 rounded-lg bg-green-500/10 border border-green-500/20 text-green-700 dark:text-green-400">
                    Paid: ₹{monthStats.paid.toLocaleString('en-IN')} ({monthStats.paidCount})
                  </div>
                )}
                {monthStats.pending > 0 && (
                  <div className="text-xs px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400">
                    Pending: ₹{monthStats.pending.toLocaleString('en-IN')}
                  </div>
                )}
                {monthStats.paidCount > 0 && (
                  <button
                    onClick={() => setBulkPayslipConfirm(true)}
                    disabled={bulkSending}
                    title={`Email payslips to all ${monthStats.paidCount} paid employee${monthStats.paidCount !== 1 ? 's' : ''}`}
                    className="text-xs px-3 py-1.5 rounded-lg bg-primary/10 border border-primary/25 text-primary hover:bg-primary/20 transition-colors flex items-center gap-1.5 font-medium disabled:opacity-50"
                  >
                    {bulkSending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
                    Send payslips ({monthStats.paidCount})
                  </button>
                )}
              </div>
            </div>

            <MonthClose
              monthLabel={`${MONTHS[viewMonth - 1]} ${viewYear}`}
              rows={closeRows}
              missingCount={missingContribTasks.length}
              checkHref={`/dashboard/contributions/autocheck?month=${viewYear}-${String(viewMonth).padStart(2, '0')}`}
              showAmounts={showAmounts}
              canPay
              bankAccounts={bankAccounts}
              paidFromId={paidFromId}
              onPaidFrom={id => { setPaidFromId(id); paidFromRef.current = id }}
              onGenerate={openGeneratePreview}
              payOne={payOne}
              onSendPayslips={() => setBulkPayslipConfirm(true)}
              onOpenEmployee={id => { const e = empList.find(x => x.id === id); if (e) setSelectedEmp(e) }}
            />

            {/* Missing contributions alert */}
            {missingContribTasks.length > 0 && (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 dark:bg-amber-500/8 dark:border-amber-500/25">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0 dark:text-amber-400" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-amber-700 mb-2 dark:text-amber-700 dark:text-amber-300">
                      {missingContribTasks.length} completed task{missingContribTasks.length !== 1 ? 's' : ''} missing contribution scores in {MONTHS[viewMonth - 1]}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 mb-3">
                      {missingContribTasks.slice(0, 6).map(t => (
                        <div key={t.id} className="flex items-center gap-2 text-xs text-amber-800/80 dark:text-amber-700 dark:text-amber-200/60">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0 dark:bg-amber-500/50" />
                          <span className="truncate">{t.title}</span>
                          <span className="text-amber-700/70 shrink-0 ml-auto dark:text-amber-500/50">{t.task_date}</span>
                        </div>
                      ))}
                      {missingContribTasks.length > 6 && (
                        <p className="text-xs text-amber-700/70 dark:text-amber-500/50">+{missingContribTasks.length - 6} more tasks</p>
                      )}
                    </div>
                    <a href="/dashboard/contributions" className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline dark:text-amber-400">
                      Go to Contributions to add scores <ArrowRight className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              </div>
            )}

            {/* Generate all banner */}
            {unprocessedEmps.length > 0 && (
              <div className="flex items-center justify-between bg-card border border-primary/20 rounded-xl p-4 gap-4">
                <div>
                  <p className="text-sm font-semibold">
                    {unprocessedEmps.length} employee{unprocessedEmps.length !== 1 ? 's' : ''} not yet in payroll for {MONTHS[viewMonth - 1]} {viewYear}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Commission auto-calculated from contribution scores · Advances pre-filled from pending advances
                  </p>
                </div>
                <button onClick={openGeneratePreview}
                  className="flex items-center gap-2 gradient-bg text-white text-sm font-semibold px-5 py-2.5 rounded-lg hover:opacity-90 shrink-0">
                  <Zap className="w-4 h-4" /> Generate All
                </button>
              </div>
            )}

            {/* Employee cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {empList.filter(e => e.is_active).map(emp => {
                const commission = monthCommissions[emp.id] || 0
                const record         = monthPayroll.find(r => r.employee_id === emp.id)
                const workedDays     = attendanceByEmp[emp.id]?.size || 0
                // Before a payslip exists, ownership comes from this month's
                // awards — generating the payslip writes the same amount.
                const ownership      = record ? Number(record.ownership_earned) || 0 : monthOwnership(emp.id)
                // No payslip yet: what Generate would write, pending advance
                // included. The card left the advance out and showed ₹12,000
                // for someone whose payslip then came to ₹0.
                const draft          = draftPayslip({ base: emp.base_salary, commission, ownership, pendingAdvances: pendingAdvanceOf(emp.id) })
                const nextPayDate    = getNextSalaryDate(emp.salary_day || 1)
                const daysToPayday   = daysUntil(nextPayDate)
                const isCurrentMonth = viewMonth === now.getMonth() + 1 && viewYear === now.getFullYear()

                return (
                  <div key={emp.id}
                    className="group bg-card border border-border/40 rounded-2xl p-5 hover:border-primary/20 hover:shadow-sm transition cursor-pointer flex flex-col"
                    onClick={() => setSelectedEmp(emp)}>
                    {/* Card header */}
                    <div className="flex items-start justify-between mb-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl gradient-bg flex items-center justify-center shrink-0 shadow-sm border border-border/50">
                          <span className="text-white text-sm font-bold tracking-wide">{avatarText(dn(emp), emp.cqid)}</span>
                        </div>
                        <div>
                          {/* A real button: the card opens the profile on a
                              click, and a card is not something the keyboard
                              or a screen reader can press. Without this the
                              profile could be opened by mouse only. */}
                          <button type="button" aria-haspopup="dialog"
                            onClick={e => { e.stopPropagation(); setSelectedEmp(emp) }}
                            className="block text-left text-[15px] font-semibold tracking-tight text-foreground rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50">
                            {dn(emp)}
                          </button>
                          <p className="text-[12px] text-muted-foreground capitalize">{emp.role.replace(/_/g, ' ')}</p>
                        </div>
                      </div>
                      {record
                        ? record.status === 'paid'
                          ? <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shrink-0">Paid</span>
                          : <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 shrink-0">Pending</span>
                        : commission > 0 || ownership > 0
                          ? <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 shrink-0">Ready</span>
                          : <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-secondary text-muted-foreground border border-border/50 shrink-0">No data</span>
                      }
                    </div>

                    {/* Breakdown */}
                    <div className="space-y-2 text-[13px] bg-secondary/30 rounded-xl p-3 border border-border/50 mb-4 flex-1">
                      <div className="flex justify-between items-center">
                        <span className="text-muted-foreground">Base</span>
                        <span className="font-medium">₹{(emp.base_salary || 0).toLocaleString('en-IN')}</span>
                      </div>
                      <div className="flex justify-between items-center group/comm">
                        <span className="text-muted-foreground">Commission</span>
                        <div className="flex items-center gap-1.5">
                          <span className={cn("font-medium", commission > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground')}>
                            {commission > 0 ? `+₹${commission.toLocaleString('en-IN')}` : '—'}
                          </span>
                        </div>
                      </div>
                      {/* The lines that made the card's own arithmetic work.
                          Base ₹0 + Commission ₹3,302 printed next to a Net of
                          ₹5,387 with nothing to explain the ₹2,085, so the only
                          way to find out was to open the payslip. Ownership
                          rewards and prior-month corrections were already on
                          the record this page fetches — they were simply never
                          rendered. Shown only when non-zero, so an ordinary
                          commission-only card stays as short as it is now. */}
                      {ownership !== 0 && (
                        <div className="flex justify-between items-center">
                          <span className="text-muted-foreground">Ownership</span>
                          <span className="font-medium text-emerald-600 dark:text-emerald-400">
                            +₹{ownership.toLocaleString('en-IN')}
                          </span>
                        </div>
                      )}
                      {record && (record.adjustment_earned || 0) !== 0 && (
                        <div className="flex justify-between items-center">
                          {/* Signed: a correction can claw back an overpayment
                              as easily as it can pay one out. */}
                          <span className="text-muted-foreground">Adjustment</span>
                          <span className={cn('font-medium', Number(record.adjustment_earned) < 0
                            ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400')}>
                            {Number(record.adjustment_earned) < 0 ? '−' : '+'}₹{Math.abs(Number(record.adjustment_earned)).toLocaleString('en-IN')}
                          </span>
                        </div>
                      )}
                      {record && (record.bonus || 0) !== 0 && (
                        <div className="flex justify-between items-center">
                          <span className="text-muted-foreground">Bonus</span>
                          <span className="font-medium text-emerald-600 dark:text-emerald-400">
                            +₹{Number(record.bonus).toLocaleString('en-IN')}
                          </span>
                        </div>
                      )}
                      {record && (record.advances_deducted || 0) !== 0 && (
                        <div className="flex justify-between items-center">
                          <span className="text-muted-foreground">Advance recovered</span>
                          <span className="font-medium text-red-600 dark:text-red-400">
                            −₹{Number(record.advances_deducted).toLocaleString('en-IN')}
                          </span>
                        </div>
                      )}
                      {!record && draft.advances > 0 && (
                        <div className="flex justify-between items-center">
                          <span className="text-muted-foreground">Advance to recover</span>
                          <span className="font-medium text-red-600 dark:text-red-400">
                            −₹{draft.advances.toLocaleString('en-IN')}
                          </span>
                        </div>
                      )}
                      {record && (record.other_deductions || 0) !== 0 && (
                        <div className="flex justify-between items-center">
                          <span className="text-muted-foreground">Other deductions</span>
                          <span className="font-medium text-red-600 dark:text-red-400">
                            −₹{Number(record.other_deductions).toLocaleString('en-IN')}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between items-center font-semibold text-sm pt-2 mt-1 border-t border-border/60">
                        <span className="flex items-center gap-1.5 text-foreground">
                          Net payable
                        </span>
                        <span className="text-foreground tabular-nums">₹{(record?.net_salary ?? draft.net).toLocaleString('en-IN')}</span>
                      </div>

                      {/* The amount being written used to be invisible: a bare
                          amber icon whose tooltip said only "live commission
                          changed". Both figures are now on screen before the
                          click, so nobody updates a payslip blind. */}
                      {record && payrollOutOfSync(record) && (() => {
                        const liveComm = monthCommissions[record.employee_id] || 0
                        const liveNet = payrollRowNet(record, { commission: liveComm })
                        return (
                          <div className="flex items-center justify-between gap-2 -mt-1 pt-2 text-[11px] text-amber-600 dark:text-amber-400">
                            <span className="min-w-0 truncate">
                              Earnings changed since saved: ₹{Math.round(record.net_salary || 0).toLocaleString('en-IN')} → ₹{Math.round(liveNet).toLocaleString('en-IN')}
                            </span>
                            <button
                              onClick={e => { e.stopPropagation(); handleRefreshPayroll(record.id) }}
                              disabled={refreshingId === record.id}
                              className="shrink-0 inline-flex items-center gap-1 rounded-md border border-amber-500/30 px-1.5 py-0.5 font-medium hover:bg-amber-500/10 disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3 h-3 ${refreshingId === record.id ? 'animate-spin' : ''}`} />
                              Update
                            </button>
                          </div>
                        )
                      })()}
                    </div>

                    {/* Attendance + next payday */}
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground mb-4">
                      {workedDays > 0
                        ? <span className="flex items-center gap-1.5"><Calendar className="w-3.5 h-3.5" /> {workedDays} day{workedDays !== 1 ? 's' : ''} active</span>
                        : <span />
                      }
                      {/* Counted from the browser's own date: between midnight and
                          5:30 am in India the server (UTC) is still on yesterday.
                          Until the page is in the browser the line keeps its place, empty. */}
                      {isCurrentMonth && !record && (inBrowser ? (
                        <span className={`flex items-center gap-1 ${daysToPayday <= 3 ? 'text-amber-600 dark:text-amber-400 font-medium' : ''}`}>
                          Pay {daysToPayday === 0 ? 'today' : daysToPayday === 1 ? 'tomorrow' : `in ${daysToPayday}d`}
                          {' · '}{nextPayDate.getDate()} {MONTHS[nextPayDate.getMonth()]}
                        </span>
                      ) : <span>&nbsp;</span>)}
                    </div>

                    {/* Action buttons */}
                    {record && record.status !== 'paid' && (
                      <div className="flex gap-2 mt-auto">
                        <button onClick={e => { e.stopPropagation(); confirmMarkPaid(record.id) }}
                          className="flex-1 text-[13px] py-2 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 transition-colors font-medium shadow-sm">
                          Mark Paid
                        </button>
                        <button onClick={e => { e.stopPropagation(); setPayslipModal({ employeeId: emp.id }) }}
                          title="Send payslip"
                          className="px-3 py-2 rounded-lg bg-secondary hover:bg-secondary/80 text-muted-foreground hover:text-foreground border border-border/50 transition-colors shadow-sm">
                          <Mail className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                    {record && record.status === 'paid' && (
                      <div className="flex gap-2 mt-auto">
                        <button onClick={e => { e.stopPropagation(); setPayslipModal({ employeeId: emp.id }) }}
                          className="flex-1 text-[13px] py-2 rounded-lg bg-secondary hover:bg-secondary/80 text-foreground border border-border/50 transition-colors font-medium flex items-center justify-center gap-2 shadow-sm">
                          <Mail className="w-4 h-4 text-muted-foreground" /> Send Payslip
                        </button>
                        <button onClick={e => { e.stopPropagation(); confirmMarkUnpaid(record.id) }}
                          title="Undo payment"
                          className="px-3 py-2 rounded-lg text-muted-foreground hover:text-red-600 dark:hover:text-red-400 bg-secondary/30 hover:bg-red-500/10 border border-border/30 hover:border-red-500/20 transition-colors shadow-sm">
                          Undo
                        </button>
                      </div>
                    )}
                    {!record && (
                      <button
                        onClick={e => {
                          e.stopPropagation()
                          setPayForm(p => ({ ...p, employee_id: emp.id, month: viewMonth, year: viewYear, base_salary: String(emp.base_salary || ''), commission_earned: String(commission) }))
                          setShowPayrollForm(true)
                        }}
                        className="w-full text-[13px] py-2 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary border border-primary/20 transition-colors font-medium mt-auto shadow-sm">
                        Add to Payroll
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* ════════════════════════════════════════════════════
            RECORDS TAB
        ════════════════════════════════════════════════════ */}
        {tab === 'Records' && (
          <div className="bg-card border border-border rounded-xl">
            {/* Filter Bar */}
            <div className="px-5 py-4 border-b border-border flex flex-wrap gap-3 bg-secondary/10">
              <Select value={recordsFilterMonth} onChange={e => setRecordsFilterMonth(e.target.value)} aria-label="Filter by month"
                className="text-[13px] bg-background border border-border/50 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition shadow-sm">
                <option value="all">All Months</option>
                {MONTHS.map((m, i) => <option key={m} value={String(i + 1)}>{m}</option>)}
              </Select>
              <Select value={recordsFilterYear} onChange={e => setRecordsFilterYear(e.target.value)} aria-label="Filter by year"
                className="text-[13px] bg-background border border-border/50 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition shadow-sm">
                <option value="all">All Years</option>
                {Array.from(new Set(payroll.map(r => r.year))).sort().reverse().map(y => (
                  <option key={y} value={String(y)}>{y}</option>
                ))}
              </Select>
              <Select value={recordsFilterEmpId} onChange={e => setRecordsFilterEmpId(e.target.value)} aria-label="Filter by employee"
                className="text-[13px] bg-background border border-border/50 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition shadow-sm max-w-[200px] truncate">
                <option value="all">All Employees</option>
                {empList.filter(e => e.is_active).map(e => (
                  <option key={e.id} value={e.id}>{dn(e)}</option>
                ))}
              </Select>
              <Select value={recordsFilterStatus} onChange={e => setRecordsFilterStatus(e.target.value)} aria-label="Filter by status"
                className="text-[13px] bg-background border border-border/50 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition shadow-sm">
                <option value="all">All Status</option>
                <option value="paid">Paid</option>
                <option value="pending">Pending</option>
              </Select>
              {(recordsFilterMonth !== 'all' || recordsFilterYear !== 'all' || recordsFilterEmpId !== 'all' || recordsFilterStatus !== 'all') && (
                <button onClick={() => {
                  setRecordsFilterMonth('all')
                  setRecordsFilterYear('all')
                  setRecordsFilterEmpId('all')
                  setRecordsFilterStatus('all')
                }} className="text-[13px] font-medium text-muted-foreground hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary/50 transition-colors">
                  Clear Filters
                </button>
              )}
            </div>

            {/* Desktop Table View */}
            <div className="hidden lg:block overflow-x-auto">
            {/* Inner columns sit 24px apart, not 40px: the Other column added
                below would otherwise push Undo and Print off the right edge
                of a 1280px window, where the table used to fit. */}
            <table className="w-full text-[13px] min-w-[780px]">
              <thead>
                <tr className="border-b border-border/50 bg-secondary/30">
                  <th className="text-left pl-5 pr-3 py-3.5 font-semibold text-muted-foreground">Employee</th>
                  <th className="text-left px-3 py-3.5 font-semibold text-muted-foreground">Period</th>
                  <th className="text-right px-3 py-3.5 font-semibold text-muted-foreground">Base</th>
                  <th className="text-right px-3 py-3.5 font-semibold text-muted-foreground">Commission</th>
                  {/* Ownership, corrections from earlier months and bonus are
                      in Net. Without this column a row read Base ₹15,000 +
                      Commission ₹500 next to a Net of ₹17,500. */}
                  <th className="text-right px-3 py-3.5 font-semibold text-muted-foreground" title="Ownership, corrections from earlier months and bonus">Other</th>
                  <th className="text-right px-3 py-3.5 font-semibold text-muted-foreground">Deductions</th>
                  <th className="text-right px-3 py-3.5 font-semibold text-foreground">Net Payable</th>
                  <th className="text-left px-3 py-3.5 font-semibold text-muted-foreground">Status</th>
                  <th className="w-12 pl-3 pr-5 py-3.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {filteredRecords.length === 0 && (
                  <tr><td colSpan={9} className="px-5 py-12 text-center text-[13px] text-muted-foreground bg-secondary/5">No payroll records match the filters.</td></tr>
                )}
                {filteredRecords.map(record => {
                  const emp = empList.find(e => e.id === record.employee_id)
                  const ded = (record.advances_deducted || 0) + (record.other_deductions || 0)
                  const extras = storedExtras(record)
                  return (
                    <tr key={record.id} className="hover:bg-secondary/20 transition-colors group">
                      <td className="pl-5 pr-3 py-3">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-lg gradient-bg flex items-center justify-center shrink-0 shadow-sm border border-border/50">
                            <span className="text-white text-[10px] font-bold tracking-wide">{avatarText(dn(emp || record.employee), (emp || record.employee)?.cqid || '')}</span>
                          </div>
                          <div>
                            <p className="font-semibold text-foreground tracking-tight">{dn(emp || record.employee)}</p>
                            <p className="text-[11px] text-muted-foreground">{(emp || record.employee)?.cqid}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-muted-foreground">{MONTHS[record.month - 1]} {record.year}</td>
                      <td className="px-3 py-3 text-right font-medium">₹{(record.base_salary || 0).toLocaleString('en-IN')}</td>
                      <td className="px-3 py-3 text-right font-medium text-emerald-600 dark:text-emerald-400">+₹{(record.commission_earned || 0).toLocaleString('en-IN')}</td>
                      <td className="px-3 py-3 text-right font-medium">
                        {extras !== 0 ? (
                          <>
                            <span className={extras < 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}>
                              {extras < 0 ? '−' : '+'}₹{Math.abs(extras).toLocaleString('en-IN')}
                            </span>
                            <span className="block text-[10px] font-normal text-muted-foreground">{extrasLabel(record)}</span>
                          </>
                        ) : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-3 py-3 text-right font-medium text-red-600 dark:text-red-400">{ded > 0 ? `-₹${ded.toLocaleString('en-IN')}` : '—'}</td>
                      <td className="px-3 py-3 text-right font-semibold text-foreground tabular-nums text-[14px]">₹{(record.net_salary || 0).toLocaleString('en-IN')}</td>
                      <td className="px-3 py-3">
                        {record.status === 'paid'
                          ? <div className="flex items-center gap-2">
                              <span className="text-[11px] font-medium px-2 py-1 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 whitespace-nowrap">Paid {record.paid_date}</span>
                              {/* Shown on hover, and also when the keyboard reaches it
                                  and on a touch screen, where nothing hovers: it was
                                  an invisible button in both. */}
                              <button onClick={() => confirmMarkUnpaid(record.id)} title="Undo payment"
                                className="text-[11px] px-2 py-1 rounded-md text-muted-foreground hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
                                Undo
                              </button>
                            </div>
                          : <button onClick={() => confirmMarkPaid(record.id)} className="text-[11px] font-medium px-2.5 py-1 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 border border-amber-500/20 transition-colors whitespace-nowrap">Mark Paid</button>
                        }
                      </td>
                      <td className="pl-3 pr-5 py-3 text-right">
                        <button onClick={() => printSalarySlip(record)} title="Print salary slip" aria-label="Print salary slip"
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/80 transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
                          <Printer className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>

            {/* Mobile Card View */}
            <div className="lg:hidden flex flex-col p-3 gap-3">
              {filteredRecords.length === 0 && (
                <div className="px-5 py-12 text-center text-[13px] text-muted-foreground bg-secondary/5 rounded-xl border border-border/40">No payroll records match the filters.</div>
              )}
              {filteredRecords.map(record => {
                const emp = empList.find(e => e.id === record.employee_id)
                const ded = (record.advances_deducted || 0) + (record.other_deductions || 0)
                const extras = storedExtras(record)
                return (
                  <div key={record.id} className="bg-card rounded-xl border border-border/50 p-4 flex flex-col gap-3 shadow-sm">
                    <div className="flex justify-between items-start">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg gradient-bg flex items-center justify-center shrink-0 shadow-sm border border-border/50">
                          <span className="text-white text-[10px] font-bold tracking-wide">{avatarText(dn(emp || record.employee), (emp || record.employee)?.cqid || '')}</span>
                        </div>
                        <div>
                          <p className="font-semibold text-sm tracking-tight text-foreground">{dn(emp || record.employee)}</p>
                          <p className="text-[11px] text-muted-foreground">{(emp || record.employee)?.cqid} • {MONTHS[record.month - 1]} {record.year}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button onClick={() => printSalarySlip(record)} title="Print salary slip" aria-label="Print salary slip" className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/80 transition-colors">
                          <Printer className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <div className="bg-secondary/30 rounded-xl p-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[13px] border border-border/50">
                      <div className="text-muted-foreground">Base Salary</div>
                      <div className="text-right font-medium">₹{(record.base_salary || 0).toLocaleString('en-IN')}</div>
                      
                      <div className="text-muted-foreground">Commission</div>
                      <div className="text-right font-medium text-emerald-600 dark:text-emerald-400">+₹{(record.commission_earned || 0).toLocaleString('en-IN')}</div>

                      {extras !== 0 && <>
                        <div className="text-muted-foreground capitalize">{extrasLabel(record)}</div>
                        <div className={cn('text-right font-medium', extras < 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400')}>
                          {extras < 0 ? '−' : '+'}₹{Math.abs(extras).toLocaleString('en-IN')}
                        </div>
                      </>}

                      <div className="text-muted-foreground">Deductions</div>
                      <div className="text-right font-medium text-red-600 dark:text-red-400">{ded > 0 ? `-₹${ded.toLocaleString('en-IN')}` : '—'}</div>
                      
                      <div className="font-semibold pt-2 mt-1 border-t border-border/60 text-foreground">Net Salary</div>
                      <div className="text-right font-bold pt-2 mt-1 border-t border-border/60 text-foreground tabular-nums">₹{(record.net_salary || 0).toLocaleString('en-IN')}</div>
                    </div>
                    <div className="mt-1 flex justify-end">
                      {record.status === 'paid'
                        ? <div className="flex items-center gap-2">
                            <span className="text-[11px] font-medium px-2 py-1 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 whitespace-nowrap">Paid {record.paid_date}</span>
                            <button onClick={() => confirmMarkUnpaid(record.id)} title="Undo payment"
                              className="text-[11px] px-3 py-1.5 rounded-lg text-muted-foreground hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 bg-secondary/30 transition-colors">
                              Undo
                            </button>
                          </div>
                        : <button onClick={() => confirmMarkPaid(record.id)} className="text-[12px] font-medium px-4 py-1.5 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 border border-amber-500/20 transition-colors">Mark Paid</button>
                      }
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* ════════════════════════════════════════════════════
            EMPLOYEES TAB
        ════════════════════════════════════════════════════ */}
        {tab === 'Employees' && (() => {
          // Build month-wise payroll table: last 6 months
          const last6Months = Array.from({ length: 6 }, (_, i) => {
            const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1)
            return { month: d.getMonth() + 1, year: d.getFullYear(), label: `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}` }
          })
          return (
          <div className="space-y-5">

          {/* Month-wise payroll summary table */}
          <div className="bg-card border border-border rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">Month-wise Payroll Summary</h3>
                <p className="text-xs text-muted-foreground mt-0.5">Net pay (paid and pending) per employee · last 6 months</p>
              </div>
            </div>
            <div className="hidden lg:block overflow-auto">
              <table className="w-full text-[13px] border-collapse">
                <thead>
                  <tr className="bg-secondary/30 border-b border-border/50">
                    <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground sticky left-0 bg-secondary/30 min-w-[120px]">Employee</th>
                    {last6Months.map(m => (
                      <th key={`${m.year}-${m.month}`} className={`px-5 py-3.5 text-right font-semibold min-w-[90px] ${m.month === now.getMonth() + 1 && m.year === now.getFullYear() ? 'text-primary' : 'text-muted-foreground'}`}>
                        {m.label}
                      </th>
                    ))}
                    <th className="px-5 py-3.5 text-right font-semibold text-foreground min-w-[90px]">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {empList.filter(e => e.is_active).map(emp => {
                    const monthNets = last6Months.map(m => {
                      const mk = `${m.year}-${String(m.month).padStart(2, '0')}`
                      const rec = payroll.find(r => r.employee_id === emp.id && r.month === m.month && r.year === m.year)
                      const rawComm = Math.round(commissionByEmpMonth[emp.id]?.[mk] || 0)
                      return { 
                        ...m, 
                        net: rec?.net_salary || 0, 
                        status: rec?.status, 
                        commission: rec?.commission_earned ?? rawComm,
                        hasRecord: !!rec
                      }
                    })
                    const totalNet = monthNets.reduce((s, m) => s + m.net, 0)
                    const totalComm = monthNets.reduce((s, m) => s + (!m.hasRecord ? m.commission : 0), 0)
                    const displayTotal = totalNet + totalComm
                    return (
                      <tr key={emp.id} className="hover-gradient-row" onClick={() => setSelectedEmp(emp)}>
                        <td className="px-5 py-3 sticky left-0 bg-transparent align-top z-10 border-r border-border/20 backdrop-blur-md">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-lg gradient-bg flex items-center justify-center shrink-0 shadow-sm border border-border/50">
                              <span className="text-white text-[10px] font-bold tracking-wide">{avatarText(dn(emp), emp.cqid)}</span>
                            </div>
                            <div>
                              <p className="font-semibold text-foreground tracking-tight">{dn(emp)}</p>
                              <p className="text-[11px] text-muted-foreground">{emp.cqid}</p>
                            </div>
                          </div>
                        </td>
                        {monthNets.map(m => (
                          <td key={`${m.year}-${m.month}`} className="px-5 py-3 text-right tabular-nums">
                            {m.hasRecord ? (
                              <div>
                                <p className={`font-semibold ${m.status === 'paid' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                                  {formatCompact(m.net)}
                                </p>
                                {m.commission > 0 && (
                                  <p className="text-[10px] text-muted-foreground">+{formatCompact(m.commission)} comm</p>
                                )}
                              </div>
                            ) : m.commission > 0 ? (
                              <div>
                                <p className="font-semibold text-amber-500/80">
                                  {formatCompact(m.commission)}
                                </p>
                                <p className="text-[10px] text-muted-foreground">pending gen</p>
                              </div>
                            ) : (
                              <span className="text-muted-foreground/30">—</span>
                            )}
                          </td>
                        ))}
                        <td className="px-5 py-3 text-right tabular-nums">
                          <p className="font-bold text-foreground text-[14px]">{displayTotal > 0 ? `${formatCompact(displayTotal)}` : '—'}</p>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-secondary/40 border-t border-border">
                    <td className="px-4 py-3 text-xs font-semibold text-muted-foreground sticky left-0 bg-secondary/40">Monthly Total</td>
                    {last6Months.map(m => {
                      const mk = `${m.year}-${String(m.month).padStart(2, '0')}`
                      const total = empList.filter(e => e.is_active).reduce((s, emp) => {
                        const rec = payroll.find(r => r.employee_id === emp.id && r.month === m.month && r.year === m.year)
                        const rawComm = Math.round(commissionByEmpMonth[emp.id]?.[mk] || 0)
                        return s + (rec ? rec.net_salary || 0 : rawComm)
                      }, 0)
                      return (
                        <td key={`${m.year}-${m.month}`} className="px-4 py-3 text-right text-xs font-bold">
                          {total > 0 ? <span className="gradient-text">{formatCompact(total)}</span> : <span className="text-muted-foreground/30">—</span>}
                        </td>
                      )
                    })}
                    <td className="px-4 py-3 text-right text-xs font-bold gradient-text">
                      {/* The six months shown, not every month loaded — so it
                          equals the sum of the column totals beside it. */}
                      {formatCompact(last6Months.reduce((total, m) => {
                        const mk = `${m.year}-${String(m.month).padStart(2, '0')}`
                        return total + empList.filter(e => e.is_active).reduce((s, emp) => {
                          const rec = payroll.find(r => r.employee_id === emp.id && r.month === m.month && r.year === m.year)
                          return s + (rec ? rec.net_salary || 0 : Math.round(commissionByEmpMonth[emp.id]?.[mk] || 0))
                        }, 0)
                      }, 0))}
                    </td>
                  </tr>
                </tfoot>
            </table>
            </div>

            {/* Mobile Card View */}
            <div className="lg:hidden flex flex-col p-3 gap-3">
              {empList.filter(e => e.is_active).map(emp => {
                const monthNets = last6Months.map(m => {
                  const mk = `${m.year}-${String(m.month).padStart(2, '0')}`
                  const rec = payroll.find(r => r.employee_id === emp.id && r.month === m.month && r.year === m.year)
                  const rawComm = Math.round(commissionByEmpMonth[emp.id]?.[mk] || 0)
                  return { 
                    ...m, 
                    net: rec?.net_salary || 0, 
                    status: rec?.status, 
                    commission: rec?.commission_earned ?? rawComm,
                    hasRecord: !!rec
                  }
                })
                const totalNet = monthNets.reduce((s, m) => s + m.net, 0)
                const totalComm = monthNets.reduce((s, m) => s + (!m.hasRecord ? m.commission : 0), 0)
                const displayTotal = totalNet + totalComm
                return (
                  <div key={emp.id} className="bg-card rounded-xl border border-border/50 p-4 shadow-sm cursor-pointer hover:border-primary/30 transition-colors flex flex-col gap-3" onClick={() => setSelectedEmp(emp)}>
                    <div className="flex items-center justify-between pb-3 border-b border-border/50">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-xl gradient-bg flex items-center justify-center shrink-0 shadow-sm border border-border/50">
                          <span className="text-white text-[11px] font-bold tracking-wide">{avatarText(dn(emp), emp.cqid)}</span>
                        </div>
                        <div>
                          <p className="font-semibold text-[14px] tracking-tight text-foreground">{dn(emp)}</p>
                          <p className="text-[11px] text-muted-foreground">{emp.cqid}</p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] text-muted-foreground mb-0.5">6mo Total</p>
                        <p className="text-[14px] font-bold text-foreground tabular-nums">{displayTotal > 0 ? `${formatCompact(displayTotal)}` : '—'}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {monthNets.map(m => (
                        <div key={`${m.year}-${m.month}`} className="bg-secondary/30 border border-border/50 rounded-lg p-2.5 flex justify-between items-center">
                          <span className="text-[11px] font-medium text-muted-foreground">{m.label}</span>
                          <div className="text-right">
                            {m.hasRecord ? (
                              <div>
                                <p className={`text-[13px] font-semibold ${m.status === 'paid' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                                  {formatCompact(m.net)}
                                </p>
                                {m.commission > 0 && (
                                  <p className="text-[10px] text-muted-foreground">+{formatCompact(m.commission)} comm</p>
                                )}
                              </div>
                            ) : m.commission > 0 ? (
                              <div>
                                <p className="text-[13px] font-semibold text-amber-500/80">
                                  {formatCompact(m.commission)}
                                </p>
                                <p className="text-[10px] text-muted-foreground">pending gen</p>
                              </div>
                            ) : (
                              <span className="text-[11px] text-muted-foreground/30">—</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}

              <div className="bg-secondary/20 rounded-xl border border-border/50 p-4 mt-2 shadow-sm">
                <p className="text-[13px] font-semibold text-muted-foreground mb-3">Company Monthly Totals</p>
                <div className="grid grid-cols-2 gap-2">
                  {last6Months.map(m => {
                    const mk = `${m.year}-${String(m.month).padStart(2, '0')}`
                    const total = empList.filter(e => e.is_active).reduce((s, emp) => {
                      const rec = payroll.find(r => r.employee_id === emp.id && r.month === m.month && r.year === m.year)
                      const rawComm = Math.round(commissionByEmpMonth[emp.id]?.[mk] || 0)
                      return s + (rec ? rec.net_salary || 0 : rawComm)
                    }, 0)
                    return (
                      <div key={`${m.year}-${m.month}`} className="flex justify-between items-center bg-card rounded-lg p-2.5 border border-border/40 shadow-sm">
                        <span className="text-[11px] font-medium text-muted-foreground">{m.label}</span>
                        {total > 0 ? <span className="text-[13px] font-bold text-foreground tabular-nums">{formatCompact(total)}</span> : <span className="text-[11px] text-muted-foreground/30">—</span>}
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
            <div className="px-5 py-2.5 border-t border-border/40 flex gap-4 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-400" /> Paid</span>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-400" /> Pending</span>
              <span className="ml-auto">Click any row to view full profile</span>
            </div>
          </div>

          {/* Employee cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {empList.map(emp => {
              const allTimeBase  = payroll.filter(r => r.employee_id === emp.id).reduce((s, r) => s + (r.base_salary || 0), 0)
              const allTimeComm  = liveScores.filter(s => s.employee_id === emp.id).reduce((s, sc) => s + (sc.earnings_inr || 0), 0)
              const allTimeEarned = allTimeBase + allTimeComm
              const recordCount  = payroll.filter(r => r.employee_id === emp.id).length
              const taskCount    = liveScores.filter(s => s.employee_id === emp.id).length
              const latestRecord = payroll.find(r => r.employee_id === emp.id) // already sorted desc
              const hist         = getEmpHistory(emp.id)
              const trend        = hist.length >= 2 ? hist[hist.length - 1].commission - hist[hist.length - 2].commission : 0

              return (
                  <div key={emp.id}
                    className="group bg-card border border-border/40 rounded-2xl p-5 hover:border-primary/20 hover:shadow-sm transition cursor-pointer flex flex-col"
                    onClick={() => setSelectedEmp(emp)}>
                    <div className="flex items-start justify-between mb-5">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl gradient-bg flex items-center justify-center shrink-0 shadow-sm border border-border/50">
                          <span className="text-white font-bold text-sm tracking-wide">{avatarText(dn(emp), emp.cqid)}</span>
                        </div>
                        <div>
                          <p className="font-semibold text-[15px] tracking-tight text-foreground">{dn(emp)}</p>
                          <p className="text-[12px] text-muted-foreground capitalize">{emp.role.replace(/_/g, ' ')}</p>
                          {isUnlocked && emp.email && <p className="text-[12px] text-muted-foreground">{emp.email}</p>}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1.5">
                        <span className={`text-[10px] font-medium px-2 py-0.5 rounded-md ${emp.is_active ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20' : 'bg-gray-500/10 text-gray-500 border border-gray-500/20'}`}>
                          {emp.is_active ? 'Active' : 'Inactive'}
                        </span>
                        <span className="text-[10px] text-muted-foreground font-medium">{emp.performance_rating}% rating</span>
                      </div>
                    </div>

                    {/* Mini stats */}
                    <div className="grid grid-cols-3 gap-2 text-[13px] mb-5">
                      {[
                        { label: 'Base/mo', value: `${formatCompact(emp.base_salary || 0)}` },
                        { label: 'All-time earned', value: `${formatCompact(allTimeEarned)}` },
                        { label: 'Tasks', value: String(taskCount) },
                      ].map(s => (
                        <div key={s.label} className="bg-secondary/30 border border-border/50 rounded-xl p-3 flex flex-col justify-center text-center">
                          <p className="text-[10px] text-muted-foreground uppercase font-medium mb-1">{s.label}</p>
                          <p className="font-semibold text-foreground">{s.value}</p>
                        </div>
                      ))}
                    </div>

                    {/* Trend + last commission */}
                    {recordCount > 0 && (
                      <div className="flex items-center justify-between text-[13px] mb-5 bg-secondary/20 p-3 rounded-xl border border-border/30">
                        <span className="text-muted-foreground">Last commission</span>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-emerald-600 dark:text-emerald-400">+₹{(latestRecord?.commission_earned || 0).toLocaleString('en-IN')}</span>
                          {trend !== 0 && (
                            trend > 0
                              ? <span className="flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded-md"><TrendingUp className="w-3 h-3" />+₹{Math.abs(trend).toLocaleString('en-IN')}</span>
                              : <span className="flex items-center gap-0.5 text-red-600 dark:text-red-400 bg-red-500/10 px-1.5 py-0.5 rounded-md"><TrendingDown className="w-3 h-3" />-₹{Math.abs(trend).toLocaleString('en-IN')}</span>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between mt-auto">
                      <button onClick={e => { e.stopPropagation(); toggleReveal(emp.id, emp.reveal_salary) }}
                        className={`flex items-center gap-1.5 text-[12px] font-medium px-3 py-1.5 rounded-lg transition-colors border shadow-sm ${emp.reveal_salary ? 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20' : 'bg-secondary text-muted-foreground hover:text-foreground border-border/50'}`}>
                        {emp.reveal_salary ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        {emp.reveal_salary ? 'Salary visible' : 'Salary hidden'}
                      </button>
                      {/* Was a hint shown on hover only. Now the button that
                          opens the profile, shown also to the keyboard and on
                          a touch screen. */}
                      <button type="button" aria-haspopup="dialog"
                        onClick={e => { e.stopPropagation(); setSelectedEmp(emp) }}
                        className="text-[11px] font-medium text-primary rounded-sm opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50">
                        Full profile →
                      </button>
                    </div>
                  </div>
                )
              })}
          </div>
          </div>
          )
        })()}

        {/* ════════════════════════════════════════════════════
            ADVANCES TAB
        ════════════════════════════════════════════════════ */}
        {tab === 'Advances' && (
          <div className="bg-card border border-border rounded-xl">
            <div className="overflow-x-auto">
            <table className="w-full text-[13px] min-w-[500px]">
              <thead>
                <tr className="border-b border-border/50 bg-secondary/30">
                  <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground">Employee</th>
                  <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground">Date</th>
                  <th className="text-right px-5 py-3.5 font-semibold text-muted-foreground">Amount</th>
                  <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground">Reason</th>
                  <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {advList.length === 0 && <tr><td colSpan={5} className="px-5 py-12 text-center text-[13px] text-muted-foreground bg-secondary/5">No advances</td></tr>}
                {advList.map((adv: any) => (
                  <tr key={adv.id} className="hover:bg-secondary/20 transition-colors">
                    <td className="px-5 py-3.5 font-medium text-foreground">{adv.employee?.cqid}</td>
                    <td className="px-5 py-3.5 text-muted-foreground">{adv.advance_date}</td>
                    <td className="px-5 py-3.5 text-right font-semibold text-foreground tabular-nums">₹{(adv.amount || 0).toLocaleString('en-IN')}</td>
                    <td className="px-5 py-3.5 text-muted-foreground">
                      {adv.reason || '—'}
                      {adv.notes && <div className="mt-0.5 text-[11px] whitespace-pre-line">{adv.notes}</div>}
                    </td>
                    <td className="px-5 py-3.5">
                      <span className={`text-[11px] font-medium px-2.5 py-1 rounded-md border ${adv.status === 'repaid' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20' : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20'}`}>
                        {adv.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}

        {/* ════════════════════════════════════════════════════
            CREDITS TAB
        ════════════════════════════════════════════════════ */}
        {tab === 'Credits' && (
          <div className="space-y-4">

          {/* ── Who still holds money, and how to close it out ── */}
          {showAmounts && (owing.length > 0 || overReturned.length > 0) && (
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <div className="flex items-baseline justify-between px-5 py-3.5 border-b border-border/50 bg-secondary/30">
                <h3 className="text-[13px] font-semibold text-foreground">Outstanding credit</h3>
                <span className="text-[13px] text-muted-foreground">
                  Still owed{' '}
                  <span className="font-semibold text-foreground tabular-nums">
                    ₹{creditLedger.totalOutstandingInr.toLocaleString('en-IN')}
                  </span>
                </span>
              </div>
              <div className="divide-y divide-border/40">
                {owing.map(b => (
                  <div key={b.employeeCqid ?? UNATTRIBUTED} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3.5">
                    <div className="min-w-[110px]">
                      <p className="font-medium text-foreground text-[13px]">
                        {b.employeeCqid ?? 'Unattributed'}
                      </p>
                      {b.employeeCqid === null && (
                        <p className="text-[11px] text-muted-foreground">No one recorded against it</p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-muted-foreground tabular-nums">
                      <span>Given <span className="text-foreground">₹{b.givenInr.toLocaleString('en-IN')}</span></span>
                      {b.returnedInr > 0 && <span>Returned <span className="text-foreground">₹{b.returnedInr.toLocaleString('en-IN')}</span></span>}
                      {b.convertedToDrawingsInr > 0 && <span>Drawings <span className="text-foreground">₹{b.convertedToDrawingsInr.toLocaleString('en-IN')}</span></span>}
                      {b.convertedToSalaryInr > 0 && <span>Salary <span className="text-foreground">₹{b.convertedToSalaryInr.toLocaleString('en-IN')}</span></span>}
                    </div>
                    <div className="ml-auto flex items-center gap-3">
                      <span className="text-[13px] font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                        ₹{b.outstandingInr.toLocaleString('en-IN')}
                      </span>
                      <button
                        onClick={() => openSettle(b.employeeCqid, b.outstandingInr)}
                        className="text-[12px] font-medium px-3 py-1.5 rounded-lg bg-secondary hover:bg-secondary/70 border border-border/50 text-foreground transition-colors whitespace-nowrap">
                        Settle
                      </button>
                    </div>
                  </div>
                ))}
                {/* Somebody with more returned than given. The total above
                    counts them (it is given minus settled, over everybody),
                    so they are listed: without this line two people owing
                    ₹45,000 sat under "Still owed ₹30,000" with nothing to say
                    where the ₹15,000 went. */}
                {overReturned.map(b => (
                  <div key={b.employeeCqid ?? UNATTRIBUTED} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3.5 bg-red-500/[0.04]">
                    <div className="min-w-[110px]">
                      <p className="font-medium text-foreground text-[13px]">
                        {b.employeeCqid ?? 'Unattributed'}
                      </p>
                      {b.employeeCqid === null && (
                        <p className="text-[11px] text-muted-foreground">No one recorded against it</p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-muted-foreground tabular-nums">
                      <span>Given <span className="text-foreground">₹{b.givenInr.toLocaleString('en-IN')}</span></span>
                      {b.returnedInr > 0 && <span>Returned <span className="text-foreground">₹{b.returnedInr.toLocaleString('en-IN')}</span></span>}
                      {b.convertedToDrawingsInr > 0 && <span>Drawings <span className="text-foreground">₹{b.convertedToDrawingsInr.toLocaleString('en-IN')}</span></span>}
                      {b.convertedToSalaryInr > 0 && <span>Salary <span className="text-foreground">₹{b.convertedToSalaryInr.toLocaleString('en-IN')}</span></span>}
                    </div>
                    <span className="ml-auto text-[13px] font-semibold text-red-600 dark:text-red-400 tabular-nums">
                      −₹{Math.abs(b.outstandingInr).toLocaleString('en-IN')}
                    </span>
                    <p className="basis-full text-[11px] text-red-700 dark:text-red-300 leading-snug">
                      ₹{Math.abs(b.outstandingInr).toLocaleString('en-IN')} more came back than was given. Check the entries below: a return may be saved twice, or a Credit Given is missing or has no one recorded against it.
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-card border border-border rounded-xl">
            <div className="overflow-x-auto">
            <table className="w-full text-[13px] min-w-[500px]">
              <thead>
                <tr className="border-b border-border/50 bg-secondary/30">
                  <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground">Entity</th>
                  <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground">Date</th>
                  <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground">Type</th>
                  <th className="text-right px-5 py-3.5 font-semibold text-muted-foreground">Amount</th>
                  <th className="text-left px-5 py-3.5 font-semibold text-muted-foreground">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {creditList.length === 0 && <tr><td colSpan={5} className="px-5 py-12 text-center text-[13px] text-muted-foreground bg-secondary/5">No credit entries</td></tr>}
                {creditList.map((cr: any) => (
                  <tr key={cr.id} className="hover:bg-secondary/20 transition-colors">
                    {/* A line with nobody recorded showed the word "employee"
                        here (its entity_type) while the box above called the
                        same money "Unattributed". */}
                    <td className="px-5 py-3.5 font-medium text-foreground">{creditEntityLabel(cr)}</td>
                    <td className="px-5 py-3.5 text-muted-foreground">{cr.credit_date}</td>
                    <td className="px-5 py-3.5">
                      <span className={`text-[11px] font-medium px-2.5 py-1 rounded-md border ${CREDIT_TYPE_STYLE[cr.credit_type as CreditDirection] ?? CREDIT_TYPE_STYLE.returned}`}>
                        {CREDIT_TYPE_LABEL[cr.credit_type as CreditDirection] ?? cr.credit_type}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right font-semibold text-foreground tabular-nums">₹{(cr.amount || 0).toLocaleString('en-IN')}</td>
                    <td className="px-5 py-3.5 text-muted-foreground">{cr.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>

          </div>
        )}

      </div>{/* /p-6 */}

      {/* ════════════════════════════════════════════════════
          EMPLOYEE DETAIL MODAL
      ════════════════════════════════════════════════════ */}
      {selectedEmp && (() => {
        const emp        = selectedEmp
        const history    = getEmpHistory(emp.id)
        const workedDays = attendanceByEmp[emp.id] || new Set<string>()
        const daysInMon  = new Date(viewYear, viewMonth, 0).getDate()
        const empTasks   = getEmpMonthTasks(emp.id)
        const record     = monthPayroll.find(r => r.employee_id === emp.id)
        const commission = monthCommissions[emp.id] || 0
        // A paid payslip shows what it paid, not today's live figure.
        const shownCommission = record?.status === 'paid' ? Number(record.commission_earned) || 0 : commission
        const empOwnership = record ? Number(record.ownership_earned) || 0 : monthOwnership(emp.id)
        // No payslip yet: what Generate would write, as on the card.
        const draft = draftPayslip({ base: emp.base_salary, commission, ownership: empOwnership, pendingAdvances: pendingAdvanceOf(emp.id) })
        const allRecords = payroll.filter(r => r.employee_id === emp.id)
        const totalPaid  = allRecords.filter(r => r.status === 'paid').reduce((s, r) => s + (r.net_salary || 0), 0)

        const closeProfile = () => { setSelectedEmp(null); setSelectedDay(null); setHoldDraft(null) }
        return (
          // The shared dialog: announced by the person's name, Escape and a
          // click outside close it, Tab stays inside, and focus returns to the
          // card or row that opened it. It was a bare div that did none of
          // those. The width is fixed, as before: left to fit its content, the
          // profile would be a different width for each person.
          <ModalOverlay onClose={closeProfile} sheetOnMobile>
            <div className="bg-secondary border border-foreground/15 rounded-t-2xl sm:rounded-2xl w-full sm:w-[42rem] sm:max-w-[calc(100vw-2rem)] max-h-[90dvh] overflow-y-auto shadow-2xl">

              {/* Header */}
              <div className="flex items-center justify-between px-6 py-4 border-b border-foreground/15 sticky top-0 bg-secondary z-10">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl gradient-bg flex items-center justify-center shrink-0">
                    <span className="text-white font-bold text-sm tracking-wide">{avatarText(dn(emp), emp.cqid)}</span>
                  </div>
                  <div>
                    <h2 className="font-semibold">{dn(emp)}</h2>
                    <p className="text-xs text-muted-foreground capitalize">
                      {emp.role.replace(/_/g, ' ')} · ₹{(emp.base_salary || 0).toLocaleString('en-IN')}/mo · {emp.performance_rating}% rating
                    </p>
                  </div>
                </div>
                <button onClick={closeProfile} aria-label="Close" className="text-muted-foreground hover:text-foreground p-1.5 rounded-lg hover:bg-foreground/5">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-6">

                {/* This-month stat row */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: 'Base Salary',  value: `₹${(emp.base_salary || 0).toLocaleString('en-IN')}`, cls: '' },
                    { label: 'Commission',   value: shownCommission > 0 ? `+₹${shownCommission.toLocaleString('en-IN')}` : '—', cls: shownCommission > 0 ? 'text-green-400' : '' },
                    // Same reason as the card: without these, Commission and
                    // Net Payable sit side by side disagreeing, and the only
                    // way to reconcile them was to open the payslip. Each tile
                    // appears only when it carries a figure.
                    ...(empOwnership !== 0
                      ? [{ label: 'Ownership', value: `+₹${empOwnership.toLocaleString('en-IN')}`, cls: 'text-green-400' }]
                      : []),
                    ...((record?.adjustment_earned || 0) !== 0
                      ? [{
                          label: 'Adjustment',
                          value: `${Number(record!.adjustment_earned) < 0 ? '−' : '+'}₹${Math.abs(Number(record!.adjustment_earned)).toLocaleString('en-IN')}`,
                          cls: Number(record!.adjustment_earned) < 0 ? 'text-red-400' : 'text-green-400',
                        }]
                      : []),
                    ...((record?.bonus || 0) !== 0
                      ? [{ label: 'Bonus', value: `+₹${Number(record!.bonus).toLocaleString('en-IN')}`, cls: 'text-green-400' }]
                      : []),
                    ...((record?.advances_deducted || 0) !== 0
                      ? [{ label: 'Advance Recovered', value: `−₹${Number(record!.advances_deducted).toLocaleString('en-IN')}`, cls: 'text-red-400' }]
                      : []),
                    ...(!record && draft.advances > 0
                      ? [{ label: 'Advance to Recover', value: `−₹${draft.advances.toLocaleString('en-IN')}`, cls: 'text-red-400' }]
                      : []),
                    ...((record?.other_deductions || 0) !== 0
                      ? [{ label: 'Other Deductions', value: `−₹${Number(record!.other_deductions).toLocaleString('en-IN')}`, cls: 'text-red-400' }]
                      : []),
                    { label: 'Net Payable',  value: `₹${(record?.net_salary ?? draft.net).toLocaleString('en-IN')}`, cls: 'font-semibold' },
                    { label: 'Active Days',  value: `${workedDays.size} / ${daysInMon}`, cls: 'text-blue-400' },
                  ].map(item => (
                    <div key={item.label} className="bg-foreground/[0.03] border border-foreground/[0.06] rounded-xl p-3">
                      <p className="text-[10px] text-muted-foreground uppercase font-medium mb-1">{item.label}</p>
                      <p className={`text-sm ${item.cls}`}>{item.value}</p>
                      {item.label === 'Net Payable' && (
                        <p className="text-[10px] text-muted-foreground mt-0.5">{MONTHS[viewMonth - 1]} {viewYear}</p>
                      )}
                    </div>
                  ))}
                </div>

                {/* All-time summary */}
                <div className="flex gap-4 text-xs text-muted-foreground">
                  <span>All-time records: <span className="text-foreground font-medium">{allRecords.length}</span></span>
                  <span>Total paid out: <span className="text-green-400 font-medium">₹{totalPaid.toLocaleString('en-IN')}</span></span>
                </div>

                {/* 6-month earnings chart */}
                <div>
                  <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3 flex items-center gap-1.5">
                    <BarChart2 className="w-3.5 h-3.5" /> 6-Month Earnings (Base + Commission)
                  </h3>
                  <div className="h-44">
                    <PayrollHistoryBar data={history} />
                  </div>
                  <div className="flex gap-4 mt-1">
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><span className="w-2.5 h-2.5 rounded-sm bg-indigo-500/80" />Base</span>
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><span className="w-2.5 h-2.5 rounded-sm bg-green-500/80" />Commission</span>
                  </div>
                </div>

                {/* Attendance calendar.

                    The month stepper drives the WHOLE modal (and the page
                    behind it), not just this grid — one month concept, so the
                    commission card can never disagree with the task list
                    below it. */}
                <div>
                  <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3 flex items-center gap-2 flex-wrap">
                    <Calendar className="w-3.5 h-3.5" />
                    Attendance — {MONTHS[viewMonth - 1]} {viewYear}
                    <span className="text-[11px] normal-case font-normal text-muted-foreground/60">
                      {workedDays.size} of {daysInMon} days with contributions
                    </span>
                    <span className="ml-auto flex items-center gap-1">
                      <button onClick={() => navigateMonth(-1)} aria-label="Previous month"
                        className="p-1 rounded-md border border-foreground/10 text-muted-foreground hover:text-foreground hover:bg-foreground/5 transition-colors">
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={() => navigateMonth(1)} aria-label="Next month"
                        className="p-1 rounded-md border border-foreground/10 text-muted-foreground hover:text-foreground hover:bg-foreground/5 transition-colors">
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {Array.from({ length: daysInMon }, (_, i) => {
                      const d       = i + 1
                      const dateStr = `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`
                      const worked  = workedDays.has(dateStr)
                      const isToday = dateStr === todayISO(now)
                      const isOpen  = selectedDay === dateStr
                      // Only a day with work is worth opening; the rest stay
                      // inert rather than offering an empty panel.
                      return (
                        <button key={d} type="button"
                          disabled={!worked}
                          onClick={() => setSelectedDay(isOpen ? null : dateStr)}
                          title={worked ? `${d} ${MONTHS[viewMonth - 1]} — see what was done` : `${d} ${MONTHS[viewMonth - 1]}`}
                          className={`w-7 h-7 rounded-lg flex items-center justify-center text-[10px] font-medium border transition
                            ${isOpen   ? 'bg-green-500/40 text-green-100 border-green-400 ring-2 ring-green-400/40' :
                              worked   ? 'bg-green-500/20 text-green-700 dark:text-green-300 border-green-500/30 hover:bg-green-500/30 cursor-pointer' :
                              isToday  ? 'bg-blue-500/15 text-blue-400 border-blue-500/20 cursor-default' :
                                         'bg-foreground/[0.02] text-muted-foreground/30 border-foreground/[0.04] cursor-default'}`}>
                          {d}
                        </button>
                      )
                    })}
                  </div>
                  <div className="flex gap-5 mt-2.5">
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><span className="w-2.5 h-2.5 rounded-sm bg-green-500/20 border border-green-500/30" /> Has contributions — click to open</span>
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><span className="w-2.5 h-2.5 rounded-sm bg-foreground/[0.02] border border-foreground/[0.04]" /> No data</span>
                  </div>

                  {/* One day's work, in full. */}
                  {selectedDay && (() => {
                    const dayTasks = empTasks.filter(t => t.task_date === selectedDay)
                    const dayEarned = dayTasks.reduce((sum, t) => sum + (t.score.earnings_inr ?? 0), 0)
                    const [, , dd] = selectedDay.split('-')
                    return (
                      <div className="mt-3 rounded-xl border border-green-500/25 bg-green-500/[0.04] p-3">
                        <div className="flex items-center gap-2 mb-2 flex-wrap">
                          <p className="text-xs font-semibold">
                            {Number(dd)} {MONTHS[viewMonth - 1]} {viewYear}
                          </p>
                          <span className="text-[11px] text-muted-foreground">
                            {dayTasks.length} task{dayTasks.length === 1 ? '' : 's'}
                          </span>
                          {showAmounts && dayEarned > 0 && (
                            <span className="ml-auto text-[11px] text-green-400 font-semibold tabular-nums">
                              ₹{Math.round(dayEarned).toLocaleString('en-IN')}
                            </span>
                          )}
                          <button onClick={() => setSelectedDay(null)} aria-label="Close this day"
                            className="text-muted-foreground hover:text-foreground p-0.5 rounded">
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                        {dayTasks.length === 0 ? (
                          // A contribution dated by calculated_at rather than by
                          // the task's own date lands here — say so plainly.
                          <p className="text-[11px] text-muted-foreground">
                            Contributions were recorded on this day, but their tasks are dated differently.
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            {dayTasks.map(t => (
                              <div key={t.id} className="flex items-start gap-2.5">
                                <div className="w-1 h-1 rounded-full bg-green-400 shrink-0 mt-1.5" />
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs truncate">{t.title}</p>
                                  <p className="text-[10px] text-muted-foreground truncate">
                                    {t.client?.name}
                                    {t.service?.name && <> · {t.service.name}</>}
                                    {t.score.score_percentage != null && <> · {t.score.score_percentage}% share</>}
                                  </p>
                                </div>
                                {showAmounts && t.score.earnings_inr != null && (
                                  <span className="text-[11px] text-green-400 font-medium tabular-nums shrink-0">
                                    ₹{Math.round(t.score.earnings_inr).toLocaleString('en-IN')}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })()}
                </div>

                {/* Tasks this month — with what each one actually earned.
                    The commission card above is a single number; this is the
                    line-by-line evidence behind it, which is what a pay query
                    ("why is my commission this?") actually needs. */}
                {/* Ownership breakdown — WHY the Ownership figure is what it
                    is. A lump sum labelled "Ownership +₹2,085" is unauditable:
                    the programme, the basis it was taken on, and the rate are
                    the whole explanation, and they lived only on the payslip.
                    Each line names all three. */}
                {(() => {
                  const awards = getEmpOwnershipAwards(emp.id)
                  if (!awards.length) return null
                  const awardTotal = awards.reduce((sum, a) => sum + a.earned_inr, 0)
                  return (
                    <div>
                      <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3 flex items-center gap-1.5 flex-wrap">
                        <Wallet className="w-3.5 h-3.5" /> Ownership rewards — {MONTHS[viewMonth - 1]}
                        <span className="text-[11px] normal-case font-normal ml-1">{awards.length} programme{awards.length !== 1 ? 's' : ''}</span>
                        <span className="ml-auto text-[11px] normal-case font-normal">
                          <span className="text-green-400 font-semibold tabular-nums">₹{Math.round(awardTotal).toLocaleString('en-IN')}</span>
                        </span>
                      </h3>
                      <div className="space-y-1.5">
                        {awards.map((a, i) => (
                          <div key={`${a.program_name}-${i}`}
                            className="flex items-start gap-3 bg-foreground/[0.02] border border-foreground/[0.05] rounded-lg px-3 py-2">
                            <div className="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 bg-emerald-400" />
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-medium truncate">
                                {a.program_name}
                                {a.rule_label && <span className="text-muted-foreground font-normal"> · {a.rule_label}</span>}
                              </p>
                              {/* The sum in words: rate × what it was taken on.
                                  Via the shared formatter, because a per-unit
                                  award's basis amount is a count, not rupees. */}
                              <p className="text-[10px] text-muted-foreground/80 mt-0.5 tabular-nums">
                                {rateLabel({
                                  basis: a.basis,
                                  basisAmountInr: a.basis_amount_inr,
                                  percent: a.percent,
                                  fixedAmountInr: a.fixed_amount_inr,
                                })}
                                {a.basis !== 'entries' && a.basis_amount_inr > 0 && (
                                  <> · basis ₹{Math.round(a.basis_amount_inr).toLocaleString('en-IN')}</>
                                )}
                              </p>
                            </div>
                            <span className="text-xs font-semibold text-green-400 tabular-nums shrink-0">
                              ₹{Math.round(a.earned_inr).toLocaleString('en-IN')}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )
                })()}

                {/* Prior-period adjustments — the WHY behind a correction.
                    "Adjustment −₹291" on a payslip is the single most alarming
                    line payroll produces, and until now the only way to answer
                    "why?" was to query the database. The lineage below is
                    captured when the adjustment is detected, because a task
                    that is later permanently deleted takes its contribution
                    score with it and cannot be reconstructed afterwards. */}
                {(() => {
                  const adjustments = getEmpAdjustments(emp.id)
                  if (!adjustments.length) return null
                  const adjTotal = adjustments.reduce((sum, a) => sum + a.amount_inr, 0)
                  const money = (n: number) => `₹${Math.round(Math.abs(n)).toLocaleString('en-IN')}`
                  return (
                    <div>
                      <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3 flex items-center gap-1.5 flex-wrap">
                        <History className="w-3.5 h-3.5" /> Prior-period adjustments
                        <span className="text-[11px] normal-case font-normal ml-1">
                          {(() => {
                            const corrections = adjustments.filter(a => !isHoldRow(a) && !isReleaseRow(a)).length
                            const holds = adjustments.length - corrections
                            return [
                              corrections ? `${corrections} correction${corrections !== 1 ? 's' : ''}` : '',
                              holds ? `${holds} held amount${holds !== 1 ? 's' : ''}` : '',
                            ].filter(Boolean).join(' · ')
                          })()}
                        </span>
                        <span className="ml-auto text-[11px] normal-case font-normal">
                          <span className={`font-semibold tabular-nums ${adjTotal < 0 ? 'text-red-400' : 'text-green-400'}`}>
                            {adjTotal < 0 ? '−' : '+'}{money(adjTotal)}
                          </span>
                        </span>
                      </h3>
                      <div className="space-y-2">
                        {adjustments.map(a => {
                          // The two halves of a hold (lib/payroll/holds.ts) are
                          // not corrections: say what they are in one line.
                          if (isHoldRow(a) || isReleaseRow(a)) {
                            return (
                              <div key={a.id} className="flex items-start gap-3 px-3 py-2 bg-foreground/[0.02] border border-foreground/[0.05] rounded-lg">
                                <div className={`w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 ${a.amount_inr < 0 ? 'bg-amber-400' : 'bg-green-400'}`} />
                                <div className="flex-1 min-w-0">
                                  <p className="text-xs font-medium">
                                    {a.amount_inr < 0 ? 'Held for later' : 'Held earlier, paid here'}
                                    {holdNoteOf(a) && <span className="text-muted-foreground font-normal"> · {holdNoteOf(a)}</span>}
                                  </p>
                                  <p className="text-[10px] text-muted-foreground/80 mt-0.5">
                                    {a.amount_inr < 0 ? 'not paid with this payslip' : `kept back from ${MONTHS[a.source_month - 1]} ${a.source_year}`}
                                  </p>
                                </div>
                                <span className={`text-xs font-semibold tabular-nums shrink-0 ${a.amount_inr < 0 ? 'text-amber-600 dark:text-amber-400' : 'text-green-400'}`}>
                                  {a.amount_inr < 0 ? '−' : '+'}{money(a.amount_inr)}
                                </span>
                              </div>
                            )
                          }
                          const b = a.breakdown as {
                            paidCommissionInr?: number; currentEarningsInr?: number
                            removedTasks?: { taskNumber: number | null; title: string | null; taskDate: string | null; earningsInr: number; deletedAt?: string | null; clientName?: string | null }[]
                            changedTasks?: { taskNumber: number | null; title: string | null; taskDate: string | null; fromInr: number; toInr: number; changedByCqid: string | null; changedAt: string; clientName?: string | null }[]
                            unexplainedInr?: number
                          }
                          const removed = b.removedTasks ?? []
                          // Tasks whose share or price changed after the month was
                          // paid, read from the audit trail. Staff-only: the page
                          // withholds this from the employee it is about.
                          const changed = b.changedTasks ?? []
                          const changedNet = Math.round(changed.reduce((sum, c) => sum + (c.toInr - c.fromInr), 0) * 100) / 100
                          // Older rows predate lineage capture. Say that
                          // plainly rather than rendering an empty "why".
                          const hasLineage = 'unexplainedInr' in b
                          const unexplained = Number(b.unexplainedInr ?? 0)
                          return (
                            <details key={a.id} className="group bg-foreground/[0.02] border border-foreground/[0.05] rounded-lg">
                              <summary className="flex items-start gap-3 px-3 py-2 cursor-pointer select-none list-none">
                                <div className={`w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 ${a.amount_inr < 0 ? 'bg-red-400' : 'bg-green-400'}`} />
                                <div className="flex-1 min-w-0">
                                  <p className="text-xs font-medium">
                                    From {MONTHS[a.source_month - 1]} {a.source_year}
                                    <span className="text-muted-foreground font-normal">
                                      {' · '}{a.amount_inr < 0 ? 'overpaid, recovered here' : 'underpaid, added here'}
                                    </span>
                                  </p>
                                  <p className="text-[10px] text-muted-foreground/80 mt-0.5 tabular-nums">
                                    paid {money(b.paidCommissionInr ?? 0)} · now worth {money(b.currentEarningsInr ?? 0)}
                                    {a.detected_at && <> · found {a.detected_at.slice(0, 10)}</>}
                                  </p>
                                </div>
                                <span className={`text-xs font-semibold tabular-nums shrink-0 ${a.amount_inr < 0 ? 'text-red-400' : 'text-green-400'}`}>
                                  {a.amount_inr < 0 ? '−' : '+'}{money(a.amount_inr)}
                                </span>
                                <ChevronDown className="w-3.5 h-3.5 shrink-0 mt-1 text-muted-foreground transition-transform group-open:rotate-180" />
                              </summary>
                              <div className="px-3 pb-3 pt-1 border-t border-foreground/[0.05] space-y-1.5">
                                {removed.length > 0 && (
                                  <>
                                    <p className="text-[10px] uppercase text-muted-foreground/70 pt-1.5">Tasks removed since that month was paid</p>
                                    {removed.map((t, i) => (
                                      <div key={i} className="flex items-start gap-2 text-[11px]">
                                        <span className="text-muted-foreground/60 tabular-nums shrink-0">
                                          {t.taskNumber != null ? `#${t.taskNumber}` : '—'}
                                        </span>
                                        <span className="flex-1 min-w-0 truncate">
                                          {t.title || 'Untitled task'}
                                          {t.clientName && <span className="text-muted-foreground/70"> · {t.clientName}</span>}
                                        </span>
                                        <span className="text-muted-foreground/60 tabular-nums shrink-0">{t.taskDate ?? ''}</span>
                                        <span className="text-red-400/80 tabular-nums shrink-0">−{money(t.earningsInr)}</span>
                                      </div>
                                    ))}
                                  </>
                                )}
                                {changed.length > 0 && (
                                  <>
                                    <p className="text-[10px] uppercase text-muted-foreground/70 pt-1.5">Tasks edited after that month was paid</p>
                                    {changed.map((c, i) => {
                                      const d = c.toInr - c.fromInr
                                      return (
                                        <div key={i} className="text-[11px]">
                                          <div className="flex items-start gap-2">
                                            <span className="text-muted-foreground/60 tabular-nums shrink-0">{c.taskNumber != null ? `#${c.taskNumber}` : '—'}</span>
                                            <span className="flex-1 min-w-0 truncate">{c.title || 'Untitled task'}</span>
                                            <span className="text-muted-foreground tabular-nums shrink-0">{money(c.fromInr)} → {money(c.toInr)}</span>
                                            <span className={`tabular-nums shrink-0 w-14 text-right ${d < 0 ? 'text-red-400/80' : 'text-green-400/80'}`}>{d < 0 ? '−' : '+'}{money(d)}</span>
                                            {d > 0 && !a.settled_at && record && record.status !== 'paid' && (
                                              <button
                                                onClick={() => setHoldDraft({
                                                  amount: String(Math.round(d * 100) / 100),
                                                  note: `${c.taskNumber != null ? `#${c.taskNumber} ` : ''}${c.title || 'Task'}${c.clientName ? ` · ${c.clientName}` : ''}`,
                                                })}
                                                title="Keep this amount back from this payslip and pay it later"
                                                className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded border border-amber-500/30 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10">
                                                Hold
                                              </button>
                                            )}
                                          </div>
                                          <p className="text-[10px] text-muted-foreground/60 pl-7">
                                            {c.clientName ? `${c.clientName} · ` : ''}{c.taskDate ?? ''}{c.taskDate ? ' · ' : ''}contributions edited{c.changedByCqid ? ` by ${c.changedByCqid}` : ''} on {c.changedAt.slice(0, 10)}
                                          </p>
                                        </div>
                                      )
                                    })}
                                  </>
                                )}
                                {!hasLineage ? (
                                  changed.length > 0 ? (
                                    <p className="text-[11px] text-muted-foreground/70 pt-1.5">
                                      {Math.abs(changedNet - a.amount_inr) < 1
                                        ? `These edits account for the full ${money(a.amount_inr)}.`
                                        : `These edits account for ${money(changedNet)} of ${money(a.amount_inr)}; the rest was not recorded.`}
                                    </p>
                                  ) : (
                                    <p className="text-[11px] text-muted-foreground/70 pt-1.5">
                                      This correction predates task-level tracing, so the tasks behind it were not recorded.
                                    </p>
                                  )
                                ) : Math.abs(unexplained) >= 1 && (
                                  <p className="text-[11px] text-amber-400/80 pt-1.5">
                                    {money(unexplained)} is not explained by a removed task — most often a task that was
                                    deleted permanently (which erases its score) or one that was re-priced or re-scored.
                                  </p>
                                )}
                                {hasLineage && removed.length === 0 && changed.length === 0 && Math.abs(unexplained) < 1 && (
                                  <p className="text-[11px] text-muted-foreground/70 pt-1.5">
                                    No removed tasks recorded — the month&rsquo;s earnings changed by re-pricing or re-scoring.
                                  </p>
                                )}
                              </div>
                            </details>
                          )
                        })}
                      </div>
                    </div>
                  )
                })()}

                {showAmounts && (
                  <HeldAmounts
                    held={heldFor(emp.id)}
                    canHold={!!record && record.status !== 'paid'}
                    payable={record ? record.net_salary || 0 : 0}
                    draft={holdDraft}
                    onDraft={setHoldDraft}
                    onHold={(amount, note) => record ? holdAmount(record.id, amount, note) : Promise.resolve('No payslip for this month yet.')}
                    onRelease={releaseHeld}
                  />
                )}

                {empTasks.length > 0 && (() => {
                  const taskEarned = empTasks.reduce((sum, t) => sum + (t.score.earnings_inr ?? 0), 0)
                  // Earnings can exist without a matching task row (a task
                  // outside the fetch window). Say so rather than letting the
                  // list silently disagree with the commission card.
                  const unlisted = Math.round(commission - taskEarned)
                  return (
                  <div>
                    <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3 flex items-center gap-1.5 flex-wrap">
                      <FileText className="w-3.5 h-3.5" /> Task earnings — {MONTHS[viewMonth - 1]}
                      <span className="text-[11px] normal-case font-normal ml-1">{empTasks.length} tasks</span>
                      {showAmounts && (
                        <span className="ml-auto text-[11px] normal-case font-normal">
                          <span className="text-muted-foreground">from tasks </span>
                          <span className="text-green-400 font-semibold tabular-nums">₹{Math.round(taskEarned).toLocaleString('en-IN')}</span>
                        </span>
                      )}
                    </h3>

                    <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                      {empTasks.map(t => {
                        const earned = t.score.earnings_inr
                        const share  = t.score.score_percentage
                        const value  = t.billing_amount_inr
                        return (
                        <div key={t.id} className="flex items-start gap-3 bg-foreground/[0.02] border border-foreground/[0.05] rounded-lg px-3 py-2">
                          <div className={`w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 ${
                            t.status === 'paid'      ? 'bg-green-400'  :
                            t.status === 'invoiced'  ? 'bg-blue-400'   :
                            t.status === 'delivered' ? 'bg-purple-400' : 'bg-amber-400'
                          }`} />
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-medium truncate">{t.title}</p>
                            <p className="text-[11px] text-muted-foreground truncate">
                              {t.client?.name}
                              {t.service?.name && <> · {t.service.name}</>}
                              {' · '}{t.task_date}
                            </p>
                            {/* How the money was derived. Each part is shown
                                only when the viewer is allowed to see it, so a
                                partial permission set degrades to fewer facts
                                rather than to a misleading figure. */}
                            {(value != null || share != null) && (
                              <p className="text-[10px] text-muted-foreground/80 mt-0.5 tabular-nums">
                                {value != null && <>Task ₹{Math.round(value).toLocaleString('en-IN')}</>}
                                {value != null && share != null && ' · '}
                                {share != null && <>{share}% share</>}
                                {t.score.is_manual_override && (
                                  <span className="ml-1.5 text-amber-400">manual override</span>
                                )}
                              </p>
                            )}
                          </div>
                          <div className="shrink-0 text-right">
                            {showAmounts && earned != null && (
                              <p className="text-xs font-semibold text-green-400 tabular-nums">
                                ₹{Math.round(earned).toLocaleString('en-IN')}
                              </p>
                            )}
                            <span className={`inline-block mt-0.5 text-[10px] px-1.5 py-0.5 rounded ${
                              t.status === 'paid'     ? 'bg-green-500/15 text-green-400' :
                              t.status === 'invoiced' ? 'bg-blue-500/15 text-blue-400'  : 'bg-secondary text-muted-foreground'
                            }`}>{t.status}</span>
                            {/* Open this task on the Contributions page to check and confirm the shares. */}
                            <a href={`/dashboard/contributions?highlight=${t.id}`} target="_blank" rel="noopener noreferrer"
                              title="Check this task's contributions"
                              className="mt-1 flex items-center justify-end gap-1 text-[10px] text-muted-foreground hover:text-foreground">
                              Check <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </div>
                        )
                      })}
                    </div>

                    {showAmounts && Math.abs(unlisted) >= 1 && (
                      <p className="text-[10px] text-muted-foreground mt-2">
                        {unlisted > 0
                          ? `₹${unlisted.toLocaleString('en-IN')} of this month's commission comes from earnings whose task isn't listed above (its task is not marked done yet, or is older than the task window).`
                          : `The listed tasks total ₹${Math.abs(unlisted).toLocaleString('en-IN')} more than the commission card — recalculate payroll to resync.`}
                      </p>
                    )}
                  </div>
                  )
                })()}

                {/* Activity timeline */}
                <div className="bg-foreground/[0.02] border border-foreground/[0.06] rounded-xl p-4">
                  <EmployeeActivityTimeline employeeId={emp.id} />
                </div>

                {/* Footer actions */}
                <div className="flex gap-2 pt-2 border-t border-foreground/15">
                  {record ? (
                    <>
                      <button onClick={() => printSalarySlip(record)}
                        className="flex items-center gap-1.5 bg-foreground/[0.04] hover:bg-foreground/[0.07] border border-foreground/15 text-sm px-4 py-2 rounded-lg transition-colors">
                        <Printer className="w-3.5 h-3.5" /> Print Slip
                      </button>
                      {record.status !== 'paid' && (
                        <>
                          {payrollOutOfSync(record) && (
                            <button onClick={() => handleRefreshPayroll(record.id)} disabled={refreshingId === record.id}
                              className="flex items-center gap-1.5 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/20 text-amber-500 text-sm font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50">
                              <RefreshCw className={`w-3.5 h-3.5 ${refreshingId === record.id ? 'animate-spin' : ''}`} /> 
                              {refreshingId === record.id ? 'Refreshing...' : 'Refresh Payroll'}
                            </button>
                          )}
                          <button onClick={() => { setSelectedEmp(null); confirmMarkPaid(record.id) }}
                            className="flex items-center gap-1.5 bg-green-600 hover:bg-green-500 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors">
                            <CheckCircle className="w-3.5 h-3.5" /> Mark Paid
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    <button
                      onClick={() => {
                        setSelectedEmp(null)
                        setPayForm(p => ({ ...p, employee_id: emp.id, month: viewMonth, year: viewYear, base_salary: String(emp.base_salary || ''), commission_earned: String(commission) }))
                        setShowPayrollForm(true)
                      }}
                      className="flex items-center gap-1.5 gradient-bg text-white text-sm font-medium px-4 py-2 rounded-lg hover:opacity-90">
                      <Plus className="w-3.5 h-3.5" /> Add to Payroll for {MONTHS[viewMonth - 1]}
                    </button>
                  )}
                </div>

              </div>
            </div>
          </ModalOverlay>
        )
      })()}

      {/* ════════════════════════════════════════════════════
          GENERATE PREVIEW MODAL
      ════════════════════════════════════════════════════ */}
      {generatePreview && (
        <ModalOverlay onClose={() => setGeneratePreview(null)} sheetOnMobile>
          <div className="bg-secondary border border-foreground/15 rounded-t-2xl sm:rounded-2xl w-full max-w-xl shadow-2xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-foreground/15">
              <div>
                <h2 className="font-semibold">Generate Payroll — {MONTHS[viewMonth - 1]} {viewYear}</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Review auto-calculated values for {generatePreview.length} employee{generatePreview.length !== 1 ? 's' : ''}
                </p>
              </div>
              <button onClick={() => setGeneratePreview(null)} aria-label="Close" className="text-muted-foreground hover:text-foreground">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5">
              {/* Generate-payroll preview — 5 numeric columns in a
                  sheetOnMobile modal with no prior overflow containment;
                  wrapped so any overflow scrolls within the table instead of
                  the whole confirm sheet. */}
              <div className="overflow-x-auto">
              <table className="w-full text-sm mb-4 min-w-[440px]">
                <thead>
                  <tr className="text-xs text-muted-foreground border-b border-foreground/15">
                    <th className="text-left pb-2.5">Employee</th>
                    <th className="text-right pb-2.5">Base</th>
                    <th className="text-right pb-2.5">Commission</th>
                    <th className="text-right pb-2.5">Deductions</th>
                    <th className="text-right pb-2.5 font-semibold text-foreground">Net</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {generatePreview.map((p, i) => (
                    <tr key={i}>
                      <td className="py-2.5">
                        <p className="font-medium text-xs">{dn(p.employee)}</p>
                        <p className="text-[10px] text-muted-foreground">{p.employee.cqid}</p>
                      </td>
                      <td className="py-2.5 text-right text-xs text-muted-foreground">₹{p.base_salary.toLocaleString('en-IN')}</td>
                      <td className="py-2.5 text-right text-xs text-green-400">
                        +₹{p.commission_earned.toLocaleString('en-IN')}
                        {p.ownership_earned > 0 && (
                          <span className="block text-[10px] text-muted-foreground">+₹{p.ownership_earned.toLocaleString('en-IN')} ownership</span>
                        )}
                      </td>
                      <td className="py-2.5 text-right text-xs text-red-400">
                        {p.advances_deducted > 0 ? `-₹${p.advances_deducted.toLocaleString('en-IN')}` : '—'}
                        {p.advances_left > 0 && (
                          <span className="block ml-auto max-w-[6.5rem] sm:max-w-none text-[10px] leading-tight text-muted-foreground">₹{p.advances_left.toLocaleString('en-IN')} of advance stays pending</span>
                        )}
                      </td>
                      <td className="py-2.5 text-right text-sm font-semibold">₹{p.net_salary.toLocaleString('en-IN')}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-foreground/20">
                    <td className="pt-3 text-xs font-semibold">Total</td>
                    <td className="pt-3 text-right text-xs text-muted-foreground">₹{generatePreview.reduce((s, p) => s + p.base_salary, 0).toLocaleString('en-IN')}</td>
                    <td className="pt-3 text-right text-xs text-green-400">+₹{generatePreview.reduce((s, p) => s + p.commission_earned, 0).toLocaleString('en-IN')}</td>
                    <td className="pt-3 text-right text-xs text-red-400">-₹{generatePreview.reduce((s, p) => s + p.advances_deducted, 0).toLocaleString('en-IN')}</td>
                    <td className="pt-3 text-right text-sm font-bold">₹{generatePreview.reduce((s, p) => s + p.net_salary, 0).toLocaleString('en-IN')}</td>
                  </tr>
                </tfoot>
              </table>
              </div>
              <p className="text-xs text-muted-foreground mb-4">
                Commission from contribution scores · Ownership from this month’s awards · Advances auto-deducted from pending salary advances, up to what the payslip pays · All records created as <span className="text-amber-400">Pending</span>
              </p>
              <div className="flex gap-2">
                <button onClick={() => setGeneratePreview(null)}
                  className="flex-1 py-2.5 rounded-xl border border-foreground/15 text-sm text-muted-foreground hover:text-foreground hover:border-foreground/20 transition-colors">
                  Cancel
                </button>
                <button onClick={confirmGenerate} disabled={saving}
                  className="flex-1 py-2.5 rounded-xl gradient-bg text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2">
                  {saving ? 'Creating…' : <><Zap className="w-4 h-4" /> Confirm & Generate</>}
                </button>
              </div>
            </div>
          </div>
        </ModalOverlay>
      )}

      {/* ════════════════════════════════════════════════════
          PAYROLL FORM MODAL
      ════════════════════════════════════════════════════ */}
      {showPayrollForm && (
        <ModalOverlay onClose={() => setShowPayrollForm(false)} sheetOnMobile>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full max-w-lg shadow-2xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="font-semibold">Add Payroll Record</h2>
              <button onClick={() => setShowPayrollForm(false)} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={savePayroll} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">Employee *</label>
                <Select value={payForm.employee_id}
                  onChange={e => {
                    const emp = empList.find(emp => emp.id === e.target.value)
                    setPayForm(p => ({ ...p, employee_id: e.target.value, base_salary: emp?.base_salary ? String(emp.base_salary) : p.base_salary }))
                  }}
                  required className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/50">
                  <option value="">Select employee</option>
                  {empList.filter(e => e.is_active).map(e => <option key={e.id} value={e.id}>{e.cqid}</option>)}
                </Select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Month</label>
                  <Select value={payForm.month} onChange={e => setPayForm(p => ({ ...p, month: parseInt(e.target.value) }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none">
                    {MONTHS.map((m, i) => <option key={i} value={i + 1}>{m}</option>)}
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Year</label>
                  <input type="number" value={payForm.year} onChange={e => setPayForm(p => ({ ...p, year: parseInt(e.target.value) }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" />
                </div>
              </div>
              {/* Auto-fill banner */}
              {payForm.employee_id && (
                <div className={`rounded-xl px-4 py-3 flex items-center gap-3 ${scoredCommission && scoredCommission > 0 ? 'bg-green-500/10 border border-green-500/20' : 'bg-secondary border border-border'}`}>
                  <div className="flex-1">
                    <p className="text-xs font-semibold">
                      {scoredCommission && scoredCommission > 0
                        ? `Commission from contributions: ₹${scoredCommission.toLocaleString('en-IN')}`
                        : `No contribution scores for ${MONTHS[payForm.month - 1]} ${payForm.year}`}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      {scoredCommission && scoredCommission > 0 ? 'Click Auto-fill to populate fields' : 'Add scores in the Contributions page first'}
                    </p>
                  </div>
                  {scoredCommission != null && scoredCommission > 0 && (
                    <button type="button" onClick={autoFillFromContributions}
                      className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg gradient-bg text-white hover:opacity-90 shrink-0">
                      <Zap className="w-3.5 h-3.5" /> Auto-fill
                    </button>
                  )}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Base Salary</label>
                  <input type="number" min="0" step="0.01" value={payForm.base_salary} onChange={e => setPayForm(p => ({ ...p, base_salary: e.target.value }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="0.00" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1.5">
                    Commission
                    {!!payForm.commission_earned && !!scoredCommission && Math.round(parseFloat(payForm.commission_earned)) === scoredCommission && <CheckCircle className="w-3 h-3 text-green-400" />}
                  </label>
                  <input type="number" min="0" step="0.01" value={payForm.commission_earned} onChange={e => setPayForm(p => ({ ...p, commission_earned: e.target.value }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="0.00" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Advance Deductions</label>
                  <input type="number" min="0" step="0.01" value={payForm.advances_deducted} onChange={e => setPayForm(p => ({ ...p, advances_deducted: e.target.value }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="0.00" />
                  {payForm.employee_id && pendingAdvanceOf(payForm.employee_id) > 0 && (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Pending advances: ₹{pendingAdvanceOf(payForm.employee_id).toLocaleString('en-IN')}. A smaller amount recovers that much and leaves the rest pending.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Other Deductions</label>
                  <input type="number" min="0" step="0.01" value={payForm.other_deductions} onChange={e => setPayForm(p => ({ ...p, other_deductions: e.target.value }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="0.00" />
                </div>
              </div>
              <div className="bg-secondary rounded-lg px-4 py-3 flex justify-between">
                <span className="text-sm text-muted-foreground">Net Salary</span>
                <span className="font-bold text-green-400">₹{netSalary.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => setShowPayrollForm(false)} className="flex-1 bg-secondary text-sm font-medium py-2.5 rounded-lg hover:bg-secondary/80">Cancel</button>
                <button type="submit" disabled={saving} className="flex-1 gradient-bg text-white text-sm font-medium py-2.5 rounded-lg hover:opacity-90 disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* ════════════════════════════════════════════════════
          ADVANCE FORM MODAL
      ════════════════════════════════════════════════════ */}
      {showAdvanceForm && (
        <ModalOverlay onClose={() => setShowAdvanceForm(false)} sheetOnMobile>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full max-w-sm shadow-2xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="font-semibold">Salary Advance</h2>
              <button onClick={() => setShowAdvanceForm(false)} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={saveAdvance} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">Employee *</label>
                <Select value={advForm.employee_id} onChange={e => setAdvForm(p => ({ ...p, employee_id: e.target.value }))} required className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none">
                  <option value="">Select</option>
                  {empList.filter(e => e.is_active).map(e => <option key={e.id} value={e.id}>{e.cqid}</option>)}
                </Select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Amount</label>
                  <input type="number" min="0.01" step="0.01" value={advForm.amount} onChange={e => setAdvForm(p => ({ ...p, amount: e.target.value }))} required className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="0.00" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Date</label>
                  <input type="date" value={advForm.advance_date} onChange={e => setAdvForm(p => ({ ...p, advance_date: e.target.value }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">Reason</label>
                <input type="text" value={advForm.reason} onChange={e => setAdvForm(p => ({ ...p, reason: e.target.value }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="Optional" />
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => setShowAdvanceForm(false)} className="flex-1 bg-secondary text-sm font-medium py-2.5 rounded-lg hover:bg-secondary/80">Cancel</button>
                <button type="submit" disabled={saving} className="flex-1 gradient-bg text-white text-sm font-medium py-2.5 rounded-lg hover:opacity-90 disabled:opacity-50">{saving ? '…' : 'Save'}</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* ════════════════════════════════════════════════════
          CREDIT FORM MODAL
      ════════════════════════════════════════════════════ */}
      {showCreditForm && (
        <ModalOverlay onClose={() => setShowCreditForm(false)} sheetOnMobile>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full max-w-sm shadow-2xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="font-semibold">Credit Entry</h2>
              <button onClick={() => setShowCreditForm(false)} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={saveCredit} className="p-6 space-y-4">
              <div className="flex gap-2">
                {(['given', 'returned'] as const).map(t => (
                  <button key={t} type="button" onClick={() => setCreditForm(p => ({ ...p, credit_type: t }))}
                    className={`flex-1 py-2 rounded-lg text-sm font-medium transition-colors ${creditForm.credit_type === t ? 'gradient-bg text-white' : 'bg-secondary text-muted-foreground'}`}>
                    {t === 'given' ? 'Credit Given' : 'Credit Returned'}
                  </button>
                ))}
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">To / From</label>
                <Select value={creditForm.entity_id} onChange={e => setCreditForm(p => ({ ...p, entity_id: e.target.value }))} required className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none">
                  <option value="">Select</option>
                  {empList.map(e => <option key={e.id} value={e.id}>{e.cqid}</option>)}
                </Select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Amount</label>
                  <input type="number" min="0.01" step="0.01" value={creditForm.amount} onChange={e => setCreditForm(p => ({ ...p, amount: e.target.value }))} required className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="0.00" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Date</label>
                  <input type="date" value={creditForm.credit_date} onChange={e => setCreditForm(p => ({ ...p, credit_date: e.target.value }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">Notes</label>
                <input type="text" value={creditForm.notes} onChange={e => setCreditForm(p => ({ ...p, notes: e.target.value }))} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="Optional" />
              </div>
              {/* Every Cash Book entry in a credit category writes its own
                  line here. Nothing on this form said so, and the same money
                  typed in both places is counted twice. */}
              <p className="text-[11px] text-muted-foreground leading-relaxed bg-secondary/40 border border-border/50 rounded-lg px-3 py-2">
                {creditForm.credit_type === 'returned'
                  ? 'A Credit Returned entry in the Cash Book already adds its line here. Add a return here only for money that is not entered there, or it is counted twice.'
                  : 'A Credit Given entry in the Cash Book already adds its line here. Add it here only for money that is not entered there, or it is counted twice.'}
              </p>
              <div className="flex gap-3">
                <button type="button" onClick={() => setShowCreditForm(false)} className="flex-1 bg-secondary text-sm font-medium py-2.5 rounded-lg hover:bg-secondary/80">Cancel</button>
                <button type="submit" disabled={saving} className="flex-1 gradient-bg text-white text-sm font-medium py-2.5 rounded-lg hover:opacity-90 disabled:opacity-50">{saving ? '…' : 'Save'}</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* ════════════════════════════════════════════════════
          SETTLE CREDIT MODAL
      ════════════════════════════════════════════════════ */}
      {settleFor && (
        <ModalOverlay onClose={() => setSettleFor(null)} sheetOnMobile>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full max-w-md shadow-2xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <div>
                <h2 className="font-semibold">Settle credit</h2>
                <p className="text-[12px] text-muted-foreground">
                  {settleFor.cqid ?? 'Unattributed'} · ₹{settleFor.outstanding.toLocaleString('en-IN')} outstanding
                </p>
              </div>
              <button onClick={() => setSettleFor(null)} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={saveSettle} className="p-6 space-y-4">

              <div className="space-y-2">
                {SETTLE_KINDS.map(k => (
                  <button key={k.kind} type="button"
                    onClick={() => setSettleForm(p => ({ ...p, kind: k.kind }))}
                    className={`w-full text-left px-3.5 py-2.5 rounded-lg border transition-colors ${
                      settleForm.kind === k.kind
                        ? 'border-foreground/25 bg-secondary'
                        : 'border-border/50 hover:bg-secondary/40'}`}>
                    <p className="text-[13px] font-medium text-foreground">{k.label}</p>
                    <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">{k.blurb}</p>
                  </button>
                ))}
              </div>

              <div>
                <div className="flex items-baseline justify-between mb-1.5">
                  <label className="block text-xs font-medium text-muted-foreground">Amount</label>
                  <div className="flex gap-1.5">
                    <button type="button"
                      onClick={() => setSettleForm(p => ({ ...p, amount: String(settleFor.outstanding) }))}
                      className="text-[11px] px-2 py-0.5 rounded-md bg-secondary hover:bg-secondary/70 text-muted-foreground">Full</button>
                    <button type="button"
                      onClick={() => setSettleForm(p => ({ ...p, amount: String(Math.round(settleFor.outstanding / 2 * 100) / 100) }))}
                      className="text-[11px] px-2 py-0.5 rounded-md bg-secondary hover:bg-secondary/70 text-muted-foreground">Half</button>
                  </div>
                </div>
                <input type="number" min="0.01" step="0.01" max={settleFor.outstanding}
                  value={settleForm.amount}
                  onChange={e => setSettleForm(p => ({ ...p, amount: e.target.value }))}
                  required
                  className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" />
                <p className="text-[11px] text-muted-foreground mt-1">
                  Leaves ₹{Math.max(0, Math.round((settleFor.outstanding - (parseFloat(settleForm.amount) || 0)) * 100) / 100).toLocaleString('en-IN')} still owed.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Date</label>
                  <input type="date" value={settleForm.date}
                    onChange={e => setSettleForm(p => ({ ...p, date: e.target.value }))}
                    className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Note</label>
                  <input type="text" value={settleForm.note}
                    onChange={e => setSettleForm(p => ({ ...p, note: e.target.value }))}
                    className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none" placeholder="Optional" />
                </div>
              </div>

              {/* A conversion moves no cash. Saying so here stops somebody
                  adding a matching cashbook entry and paying it twice.

                  A return is the other way round: the Cash Book's own Credit
                  Returned entry already writes a line here (see
                  plannedCreditRows), so this note must not send anybody to
                  record the same money in both places. */}
              <p className="text-[11px] text-muted-foreground leading-relaxed bg-secondary/40 border border-border/50 rounded-lg px-3 py-2">
                {settleForm.kind === 'returned'
                  ? 'Record a return in one place only. A Credit Returned entry in the Cash Book puts the money in the bank account and lowers this balance by itself. Saving it here as well would count it twice.'
                  : 'No cash moves — it left when the credit was given. Do not add a cashbook entry for this.'}
              </p>

              {settleError && (
                <p className="text-[12px] text-red-500 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{settleError}</p>
              )}

              <div className="flex gap-3">
                <button type="button" onClick={() => setSettleFor(null)} className="flex-1 bg-secondary text-sm font-medium py-2.5 rounded-lg hover:bg-secondary/80">Cancel</button>
                <button type="submit" disabled={saving} className="flex-1 gradient-bg text-white text-sm font-medium py-2.5 rounded-lg hover:opacity-90 disabled:opacity-50">{saving ? '…' : 'Settle'}</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* ════════════════════════════════════════════════════
          CONFIRM MODAL
      ════════════════════════════════════════════════════ */}
      {confirmModal && (
        // The shared dialog. This was a bare div: nothing told a screen reader
        // that a question had opened, Escape did not cancel it, and the
        // keyboard stayed on the page behind, so Tab and Enter could press a
        // second "Mark Paid" under the question. Now it is announced by its
        // title, Escape and a click outside cancel, Tab stays inside, and
        // focus returns to the button that opened it.
        <ModalOverlay onClose={() => setConfirmModal(null)} zIndex="z-[200]">
          <div className="bg-secondary border border-foreground/15 rounded-2xl shadow-2xl w-[24rem] max-w-full p-5">
            <h3 className="font-semibold text-sm mb-2">{confirmModal.title}</h3>
            <p className="text-sm text-muted-foreground mb-5 leading-relaxed whitespace-pre-line">{confirmModal.body}</p>
            {confirmModal.bankPicker && bankAccounts.length > 0 && (
              <label className="block mb-5 -mt-2">
                <span className="block text-xs font-medium text-muted-foreground mb-1.5">Paid from</span>
                <Select
                  value={paidFromId}
                  onChange={e => { setPaidFromId(e.target.value); paidFromRef.current = e.target.value }}
                  className="w-full bg-background border border-foreground/15 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-green-500/60">
                  {bankAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </Select>
              </label>
            )}
            <div className="flex gap-2">
              <button onClick={() => setConfirmModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-foreground/15 text-sm font-medium text-muted-foreground hover:text-foreground hover:border-foreground/20 transition-colors">
                Cancel
              </button>
              <button onClick={confirmModal.onConfirm}
                className="flex-1 py-2.5 rounded-xl bg-green-600 hover:bg-green-500 text-white text-sm font-semibold transition-colors">
                {confirmModal.confirmLabel}
              </button>
            </div>
            {confirmModal.secondary && (
              <div className="mt-4 pt-3 border-t border-foreground/10 text-center">
                <button onClick={confirmModal.secondary.onClick}
                  className="text-xs font-medium text-muted-foreground hover:text-foreground underline underline-offset-2 transition-colors">
                  {confirmModal.secondary.label}
                </button>
                <p className="mt-1 text-[11px] text-muted-foreground/80 leading-snug">{confirmModal.secondary.hint}</p>
              </div>
            )}
          </div>
        </ModalOverlay>
      )}

      {/* ════════════════════════════════════════════════════
          BULK GENERATE MODAL
      ════════════════════════════════════════════════════ */}
      {showBulkGenerate && (
        <BulkGenerateModal
          employees={empList}
          existingPayroll={payroll.map(p => ({ employee_id: p.employee_id, month: p.month, year: p.year }))}
          contributionScores={liveScores}
          allTasks={allTasks}
          onClose={() => setShowBulkGenerate(false)}
          onGenerated={newRecords => {
            setPayroll(prev => [...newRecords, ...prev])
            setShowBulkGenerate(false)
          }}
        />
      )}
      {/* ════════════════════════════════════════════════════
          PAYSLIP PREVIEW / SEND MODAL
      ════════════════════════════════════════════════════ */}
      {payslipModal && (
        <PayslipModal
          employeeId={payslipModal.employeeId}
          month={viewMonth}
          year={viewYear}
          monthLabel={`${MONTHS[viewMonth - 1]} ${viewYear}`}
          onClose={() => setPayslipModal(null)}
          onSent={to => toastSuccess('Payslip sent', `Emailed to ${to}`)}
        />
      )}

      {/* ════════════════════════════════════════════════════
          BULK PAYSLIP CONFIRM
      ════════════════════════════════════════════════════ */}
      {bulkPayslipConfirm && (
        <ModalOverlay onClose={() => setBulkPayslipConfirm(false)}>
          <div className="bg-card border border-border rounded-2xl w-full max-w-sm shadow-2xl p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                <Mail className="w-5 h-5 text-primary" />
              </div>
              <div>
                <p className="font-semibold">Send all payslips?</p>
                <p className="text-sm text-muted-foreground">
                  Emails a branded payslip (with PDF) to all {monthStats.paidCount} paid employee{monthStats.paidCount !== 1 ? 's' : ''} for {MONTHS[viewMonth - 1]} {viewYear}.
                </p>
              </div>
            </div>
            <div role="radiogroup" aria-label="Payslip format" className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-secondary p-1">
              {(['summary', 'detailed'] as const).map(f => (
                <button key={f} type="button" role="radio" aria-checked={bulkFormat === f} onClick={() => setBulkFormat(f)}
                  className={`rounded-md py-1.5 text-sm font-medium transition-colors ${bulkFormat === f ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                  {f === 'detailed' ? 'Detailed' : 'Summary'}
                </button>
              ))}
            </div>
            <p className="-mt-2 text-[11px] text-muted-foreground">
              {bulkFormat === 'detailed' ? 'Each earning on its own line.' : 'One Total Earnings figure — no breakdown.'}
            </p>
            <div className="flex gap-3">
              <button onClick={() => setBulkPayslipConfirm(false)} disabled={bulkSending}
                className="flex-1 bg-secondary text-sm font-medium py-2.5 rounded-lg hover:bg-secondary/80 transition-colors disabled:opacity-50">
                Cancel
              </button>
              <button onClick={handleBulkPayslips} disabled={bulkSending}
                className="flex-1 bg-primary text-primary-foreground text-sm font-medium py-2.5 rounded-lg hover:opacity-90 disabled:opacity-50 transition flex items-center justify-center gap-2">
                {bulkSending ? <><Loader2 className="w-4 h-4 animate-spin" /> Sending…</> : <>Send all</>}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      <ToastContainer toasts={toasts} onDismiss={dismiss} />
    </div>
  )
}
