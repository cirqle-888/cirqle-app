'use client'

import { openHtmlWindow } from '@/lib/open-window'
import { resolveBrandingUrl } from '@/lib/utils/branding'
import { useState, useMemo, useCallback, useEffect, useRef } from 'react'
import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { usePrivacy } from '@/contexts/privacy-context'
import { useCopy } from '@/lib/hooks/use-copy'
import Header from '@/components/layout/header'
import { RequestApprovalDialog } from '@/components/approvals/request-approval-dialog'
import { ActiveFilterChips } from '@/components/ui/active-filter-chips'
import { SavedViews } from '@/components/ui/saved-views'
import { useScrollRestore } from '@/lib/lists/use-scroll-restore'
import { TokenizedSearch, type SearchFacet } from '@/components/ui/tokenized-search'
import { recordMatchesFacets, type FacetFieldDef } from '@/lib/search/match-facets'
import {
  generateInvoiceNumber,
  getInvoiceDateForTaskMonth,
  buildBillingPeriod,
  toSequenceMonth,
  formatLocalDate,
} from '@/lib/invoices/numbering'
import { createClient } from '@/lib/supabase/client'
import { viaPriced, isMissingPricedSource } from '@/lib/supabase/priced'
import { compareInvoiceItems, formatBillingPeriod, getStatusColor, getStatusLabel, isDueToSend, isEditable, isOverdue, nextActionFor } from '@/lib/utils/invoice'
import { publicInvoiceUrl, buildInvoiceShareText, whatsappShareUrl, buildBankDetailsText, bankDetailsFromSettings, hasBankDetails } from '@/lib/invoices/share'
import { allInvoicesCsv, selectedInvoicesCsv } from '@/lib/invoices/export-csv'
import { exportCoverageNote } from '@/lib/invoices/list-limit'
import { leavingHref } from '@/lib/invoices/leave-guard'
import { generateSelectionRefusal, manualInvoiceRefusal, paymentExcess, previousBalanceFrom, selectionTotal } from '@/lib/invoices/form-checks'
import { readFailure, writeFailure } from '@/lib/invoices/checked-write'
import { discountEntryCurrency, joinCurrencyTotals, totalsByCurrency } from '@/lib/invoices/by-currency'
import { TEMPLATE_KEYS } from '@/lib/messaging/templates'
import { renderInvoiceHtml } from '@/lib/invoices/render-html'
import type { AgreementBreakdown } from '@/lib/packages/invoice-breakdown'
import { formatCurrency, getCurrencySymbol, round2 } from '@/lib/calculations/currency'
import CurrencyAmountInput, { type RateSource } from '@/components/ui/currency-amount-input'
import {
  FileText, Plus, X, ChevronRight, CheckCircle, Send, CreditCard,
  Trash2, AlertTriangle, Clock, Eye, Lock, Zap, Download, RefreshCw, RotateCw, ListRestart, Undo2,
  Calendar, Building2, IndianRupee, MoreHorizontal, Search, Filter,
  Printer, TrendingUp, BadgeCheck, Receipt, Edit2, History, Tag, Percent, ChevronDown, ChevronUp, ArrowDownToLine, Gift, ExternalLink, Copy,
  Wallet, ShoppingBag, Share2, Landmark, Layers, ListTree, Check, AlertCircle,
  Maximize2, Minimize2, ZoomIn, ZoomOut, ListPlus, PanelLeftOpen, PanelLeftClose, Columns2, BarChart3,
} from 'lucide-react'
import { logFollowup } from "./follow-ups/actions"
import { recordInvoicePayment, setInvoicesStatus, deleteInvoiceAction, saveInvoiceTotals, removeInvoiceLine, setInvoiceLinePrice, addManualInvoiceLine, serverResyncInvoiceTasks, getInvoiceDetails, setInvoiceServiceColumn, setClientServiceColumnDefault, previewInvoiceRefresh, applyInvoiceRefresh, addTasksToInvoice, tasksAlreadyBilled, invoicesCoveringMonths, removeInvoiceDiscountLog } from "./actions"
import type { MissedTask, BilledOn, CoveringInvoice } from '@/lib/invoices/missed-tasks'
import { addsToExisting } from '@/lib/invoices/covering'
import type { LineRemoval, LineUpdate } from '@/lib/invoices/refresh-diff'

import Combobox from '@/components/ui/combobox'
import AppSelect from '@/components/ui/app-select'
import { OverflowMenu } from '@/components/ui/overflow-menu'
import { InvoicePreviewFrame, type PreviewZoom } from '@/components/invoices/invoice-preview-frame'
import { FilterDropdown } from '@/components/ui/filter-dropdown'
import { useToast, ToastContainer } from '@/components/ui/toast'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useRole } from '@/contexts/role-context'
import { useCreateShortcut } from '@/lib/hooks/use-create-shortcut'
import { computeMarkup, type MarkupType } from '@/lib/finance/markup'
import { usePermissions } from '@/contexts/permission-context'
import { PERMS, RECORD_PAYMENT_PERMS } from '@/lib/permissions/keys'
import { unitPriceOf } from '@/lib/invoices/line-math'
import { showServiceColumn, serviceColumnSource } from '@/lib/invoices/service-column'
import type { Currency } from '@/types'
import { cn } from '@/lib/utils'
import { ModalOverlay } from '@/components/ui/modal-overlay'

// Client edit modal only mounts when the user opens it from an invoice's
// client menu. Split off the invoices chunk.
const ClientEditModal = dynamic(
  () => import('@/components/ui/client-edit-modal').then(m => m.ClientEditModal),
  { ssr: false },
)

// Invoice-side entry point into the existing cashbook allocation engine. Only
// mounts when the user opens it from an invoice. See the component for details.
const AllocateFromCashbookModal = dynamic(
  () => import('@/components/invoices/allocate-from-cashbook-modal'),
  { ssr: false },
)

// Add cashbook outflow expenses to an invoice as billable line items.
const AddExpenseModal = dynamic(
  () => import('@/components/invoices/add-expense-modal'),
  { ssr: false },
)

const ReceiptModal = dynamic(
  () => import('@/components/cashbook/receipt-modal'),
  { ssr: false },
)
import type { ReceiptInput } from '@/components/cashbook/receipt-modal'
import { addDaysISO, lastDayOfMonthISO, monthStartISO, todayISO } from '@/lib/utils/local-date'
import { outstandingAmount } from '@/lib/finance/invoice-revenue'
import Select from '@/components/ui/select'
import { isNative } from '@/lib/native'
import { useBackClose } from '@/lib/mobile/back-stack'

// ─── Types ────────────────────────────────────────────────────────────────────
interface StatementLedgerRow {
  invoiceNumber?: string
  client?: string
  date?: string
  type?: string
  description?: string
  details?: string
  amount?: number
  balance?: number
}

interface TaskRef {
  id: string; title: string; task_date: string
  status: string; billing_amount_inr: number; currency: string
}
interface ServiceRef { id: string; name: string }
interface InvoiceItem {
  id: string; invoice_id: string; task_id?: string
  description: string; service_id?: string
  quantity: number; unit_price: number; total: number
  currency: string; display_order: number
  task?: TaskRef; service?: ServiceRef
}
interface Payment {
  id: string; amount?: number; payment_date: string
  payment_method: string; reference?: string; notes?: string
  // FX: amount is in the invoice/payment currency; amount_inr is the INR base.
  currency?: string; exchange_rate?: number; amount_inr?: number
  rate_source?: string; rate_date?: string
  // Not columns on `payments` — populated only for a payment just recorded in
  // this session (see handlePayment), from the auto-created cashbook entry.
  // For payments loaded from the server, the receipt looks these up from the
  // linked cashbook_entries row instead (see findLinkedCashbookEntry below).
  receipt_number?: string | null
  bank_account_name?: string | null
}
interface Invoice {
  id: string; invoice_number: string; client_id: string
  status: string; issue_date: string; due_date?: string
  billing_period_start?: string; billing_period_end?: string
  currency: Currency
  // Monetary fields are optional because they are stripped from the server
  // payload for users without `billing.view_amounts` /
  // `billing.view_line_pricing`. UI helpers (fmt, balanceDue) must tolerate
  // the missing values and render a neutral placeholder.
  // total_amount / paid_amount are in the INVOICE currency; *_inr are the INR
  // base snapshots used for company accounting/reporting.
  total_amount?: number; paid_amount?: number
  exchange_rate?: number; total_amount_inr?: number; paid_amount_inr?: number
  subtotal?: number; tax_rate?: number; tax_amount?: number
  discount_amount?: number; previous_balance?: number
  notes?: string; created_at: string; updated_at: string
  expenses_mode?: string   // 'mode_a' | 'mode_b' | 'mode_c' — client display style
  /** Service column override. null/undefined = follow the client's default. */
  show_service_column?: boolean | null
  client?: { id: string; name: string; code: string; business_partner_id?: string | null; phone?: string; email?: string; address?: string
    /** The client's standing rule for the printed Service column. */
    invoice_show_services?: boolean | null }
  items?: InvoiceItem[]
  payments?: Payment[]
  // Client expense items billed via cashbook outflow entries.
  expense_items?: {
    id: string
    cashbook_entry_id: string
    description: string
    amount: number           // billing amount (what client sees)
    amount_inr: number
    currency: string
    original_amount?: number
    original_amount_inr?: number
    markup_type?: string
    markup_value?: number
    markup_amount?: number
    notes?: string | null
  }[]
  // Active cashbook→invoice allocations. If any exist, this invoice is paid via
  // the allocation path and must NOT also take a direct "Record Payment".
  // allocated_amount + cashbook_entry are loaded for the relationship display.
  /**
   * Row count from `invoice_items(count)`. Present on every invoice from the
   * list query; `items` is NOT — see ensureDetails.
   */
  item_count?: { count: number }[]
  cashbook_invoice_allocations?: {
    id: string
    deleted_at?: string | null
    allocated_amount?: number
    cashbook_entry?: {
      id: string; reference?: string | null; entry_date?: string; description?: string | null
      receipt_number?: string | null
      bank_account?: { name: string } | null
    } | null
  }[]
}

interface Props {
  /** A page alert (unpriced clients/services), drawn under the page title rather than above it. */
  notice?: React.ReactNode
  initialInvoices: Invoice[]
  clients: { id: string; name: string; code: string; phone?: string; email?: string; address?: string; default_currency?: string; business_partner_id?: string | null }[]
  /** Business partners, for the list's partner filter. */
  partners?: { id: string; name: string; code: string | null }[]
  /** Draft (trial) clients — never offered for invoicing until approved. */
  draftClientIds?: string[]
  bankAccounts: { id: string; name: string; is_default?: boolean }[]
  cashbookCategories: { id: string; name: string }[]
  services: { id: string; name: string }[]
  companySettings: Record<string, string>
  exchangeRates: { currency: string; rate_to_inr: number; rate_date?: string }[]
  /** invoice_id → the agreements in force that month, with the work each covered. */
  agreementBreakdowns?: Record<string, AgreementBreakdown[]>
  /**
   * Per-field financial visibility resolved server-side from the user's
   * permission set. When `amounts` is false, total_amount/paid_amount and
   * payment.amount have already been stripped from `initialInvoices`; the
   * client uses this flag to suppress the corresponding UI cells/columns.
   */
  visibility: {
    amounts:     boolean
    /**
     * `billing.view_totals` — the portfolio position across every invoice:
     * total outstanding, how many are overdue, draft value.
     *
     * Separate from `amounts`, which is per-invoice. Someone chasing payment
     * needs each client's balance to write a reminder; that is a different
     * question from what the company is owed in total, and the two are
     * wanted by different people.
     */
    totals:      boolean
    linePricing: boolean
  }
}

// ─── Constants ────────────────────────────────────────────────────────────────
const CURRENCIES: Currency[] = ['INR', 'AED', 'SAR', 'USD', 'QAR', 'GBP', 'EUR']
const PAYMENT_METHODS = ['bank_transfer', 'cash', 'upi', 'cheque', 'online', 'other']
const METHOD_LABEL: Record<string, string> = {
  bank_transfer: 'Bank Transfer', cash: 'Cash', upi: 'UPI',
  cheque: 'Cheque', online: 'Online', other: 'Other',
}
const STATUS_PIPELINE = ['draft', 'reviewed', 'sent', 'partial', 'paid']
const STATUS_GROUPS = {
  active: ['draft', 'reviewed', 'sent', 'partial', 'overdue'],
  closed: ['paid', 'cancelled', 'bad_debt'],
}

// ─── Helper ───────────────────────────────────────────────────────────────────
// Tolerant formatter: returns a neutral placeholder when the value was
// stripped server-side (user lacks billing.view_amounts or .view_line_pricing).
// This is the ONLY display path for invoice money in this file, so a single
// `n == null` check guarantees the UI never tries to render hidden values.
/** Narrowest invoice panel that still fits details and the preview side by
 *  side (about 320px each, line rows wrapping as on a phone). A laptop with
 *  the list and an expanded menu open gives ~670px. */
const SPLIT_MIN_WIDTH = 640

/**
 * The status the Invoices list opens on: the drafts that are due to go out.
 *
 * Billing is a queue, not an archive — "what do I have to send today?" is the
 * question somebody opens this page with, and the whole list of 30 invoices
 * is the answer to a different one. The chip above the list names the filter
 * and removes it in one click, so nothing is hidden, just ordered.
 *
 * Only ever applied to the Active tab: Closed and All are deliberate requests
 * for something else, and the tab buttons clear the status filter anyway.
 */
const DEFAULT_STATUS_FILTER = 'to_send'

/**
 * `?status=all` — "I cleared the status filter on purpose".
 *
 * Without a value for it, an empty filter and a missing parameter look the
 * same in a URL, so clearing the filter and reloading would hand back the
 * default and look like the page ignoring the click.
 */
const STATUS_ANY = 'all'
/** Statuses that have not gone to the client yet. */
const UNSENT = ['draft', 'reviewed']

/** Next preview zoom step up (+1) or down (-1) from the scale now in use. */
const ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2]
function stepZoom(current: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find(z => z > current + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
  return [...ZOOM_STEPS].reverse().find(z => z < current - 0.01) ?? ZOOM_STEPS[0]
}

function fmt(n: number | undefined | null, currency: Currency = 'INR') {
  if (n == null) return '—'
  return formatCurrency(n, currency)
}
function fmtDate(d?: string) {
  if (!d) return '—'
  return new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })
}
function balanceDue(inv: Invoice): number {
  // For users without `billing.view_amounts` the server strips both fields,
  // so this evaluates to 0. Display sites use `fmt()` which already returns
  // '—' for undefined values, so the user sees a neutral placeholder rather
  // than a misleading "₹0".
  return Math.max(0, (inv.total_amount ?? 0) - (inv.paid_amount ?? 0))
}
/** Display variant — returns the field-stripped sentinel so fmt() can show '—'. */
function balanceDueDisplay(inv: Invoice): number | undefined {
  if (inv.total_amount == null || inv.paid_amount == null) return undefined
  return Math.max(0, inv.total_amount - inv.paid_amount)
}
// INR-base helpers for COMPANY-WIDE rollups (KPI cards) — never mix currencies.
// Per-invoice display stays in the invoice currency via fmt(n, inv.currency).
// Falls back to the raw amount for INR invoices / pre-migration rows.
/**
 * Line-item count for a list row.
 *
 * Prefers the loaded `items` (fresher — an edit updates it immediately) and
 * falls back to the `invoice_items(count)` aggregate the list query ships for
 * invoices whose detail has not been pulled in yet.
 */
function taskCountOf(inv: Invoice): number {
  if (Array.isArray(inv.items)) return inv.items.length
  return inv.item_count?.[0]?.count ?? 0
}
function invTotalInr(inv: Invoice): number { return inv.total_amount_inr ?? inv.total_amount ?? 0 }
function invPaidInr(inv: Invoice): number { return inv.paid_amount_inr ?? inv.paid_amount ?? 0 }
/**
 * ₹ still owed. A PAID invoice owes nothing: a foreign invoice is settled in
 * its own currency, and any gap between its ₹ snapshot and the ₹ that
 * arrived is a realised FX gain/loss, not a balance (migration 20261022120000).
 */
function balanceDueInr(inv: Invoice): number {
  if (inv.status === 'paid') return 0
  return Math.max(0, invTotalInr(inv) - invPaidInr(inv))
}
// True when this invoice is paid through the cashbook-allocation path. Such an
// invoice must not also take a direct "Record Payment" (the two would clobber).
function hasActiveAllocations(inv: Invoice): boolean {
  return (inv.cashbook_invoice_allocations || []).some(a => !a.deleted_at)
}
/**
 * The already-billed invoices a Generate row shows, from what the server said.
 * Every entry is a live invoice — tasksAlreadyBilled has already dropped the
 * cancelled ones — so a non-empty list is always a real duplicate risk.
 */
function genConflictsOf(billed: BilledOn[] | undefined): { id: string; invoice_number: string; status: string }[] {
  return (billed || []).map(b => ({ id: b.invoice_id, invoice_number: b.invoice_number, status: b.status }))
}

// `payments` has no receipt_number / bank_account of its own — recordInvoicePayment
// auto-creates a matching cashbook_entries inflow (same invoice, date, amount) for
// every direct payment, and THAT row carries the generated receipt number + bank
// account. Correlate a payment back to its entry the same way the "Cash Book
// Allocation" list above already does (date + amount), so the receipt can pull
// the real receipt number and bank name instead of a generic fallback.
function findLinkedCashbookEntry(inv: Invoice, p: Payment) {
  return (inv.cashbook_invoice_allocations || [])
    .filter(a => !a.deleted_at && a.cashbook_entry)
    .find(a => a.cashbook_entry!.entry_date === p.payment_date && a.allocated_amount === (p.amount_inr ?? p.amount))
    ?.cashbook_entry
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function InvoicesClient({ notice, initialInvoices, clients, partners = [], draftClientIds = [], bankAccounts, cashbookCategories, services, companySettings, exchangeRates, visibility, agreementBreakdowns }: Props) {
  // Coming back from a record lands where the list was left, not at the top.
  // See lib/lists/scroll-restore for the rules.
  useScrollRestore('invoices')

  const showAmounts     = visibility.amounts
  const showTotals      = visibility.totals
  const showLinePricing = visibility.linePricing
  const supabase = createClient()
  const { toasts, dismiss, success, error: toastError } = useToast()
  const { role } = useRole()
  const { can, user: permUser } = usePermissions()
  /**
   * May this person produce a CLIENT-FACING document?
   *
   * The PDF is for the client, so it has to carry real prices. A role without
   * billing.view_line_pricing has `unit_price` stripped from every item before
   * it ever reaches the browser, so the invoice it would generate shows a dash
   * in every price cell. That is not a degraded document, it is a wrong one —
   * and it would go out under the company's name.
   *
   * So the answer is not "render it anyway" and not "crash" (which is what it
   * used to do): it is to say plainly that the prices are hidden from them and
   * which permission changes that.
   */
  const canSharePdf =
    permUser.isAdmin || (can(PERMS.BILLING_VIEW_AMOUNTS) && can(PERMS.BILLING_VIEW_LINE_PRICING))
  /**
   * Mirrors the server's RECORD_PAYMENT_PERMS exactly. The button used to be
   * gated on invoice status alone, so it was offered to everyone and then
   * refused — the person filled in amount, date, bank and method before the
   * app said "Permission denied." A control that cannot work should not be
   * presented as though it can.
   */
  const canRecordPayment =
    permUser.isAdmin || RECORD_PAYMENT_PERMS.some(k => can(k))
  const noShareReason =
    'Invoice prices are hidden from your role, so the PDF would show a dash in every '
    + 'price. Ask an admin for "View line pricing" to send invoices to clients.'
  const { dn } = usePrivacy()
  const [copiedInvNum, copyInvNum] = useCopy()

  // ── State ──────────────────────────────────────────────────────────────────
  const [invoices, setInvoices] = useState<Invoice[]>(initialInvoices.map(inv => ({
    ...inv,
    subtotal: (inv as any).subtotal || ((inv.total_amount || 0) + ((inv as any).discount_amount || 0) - ((inv as any).tax_amount || 0) - ((inv as any).previous_balance || 0)),
    tax_rate: inv.tax_rate ?? 0,
    tax_amount: inv.tax_amount ?? 0,
    discount_amount: inv.discount_amount ?? 0,
    previous_balance: inv.previous_balance ?? 0,
  })))
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [selectedId, setSelectedId] = useState<string | null>(searchParams.get('id') || null)
  // Invoice id currently being rendered to a PDF file for download (see downloadInvoicePdf).
  const [downloadingInvId, setDownloadingInvId] = useState<string | null>(null)
  // "Include other outstanding invoices" toggle for Preview/Download — per-invoice,
  // NEVER persisted to the DB (see buildInvoiceHtml / toggleIncludeOutstanding).
  // Deliberately distinct from the existing Prev. Balance auto-fill, which writes
  // a permanent value onto the invoice's own total_amount.
  const [includeOutstanding, setIncludeOutstanding] = useState<Set<string>>(new Set())
  const [otherOutstandingByInvoice, setOtherOutstandingByInvoice] = useState<Record<string, number>>({})
  const [loadingOutstandingId, setLoadingOutstandingId] = useState<string | null>(null)

  const [filterStatus, setFilterStatus] = useState<string>(() => {
    const q = searchParams.get('status')
    if (q) return q === STATUS_ANY ? '' : q
    // No parameter at all = a fresh open, which starts on the send queue.
    return (searchParams.get('tab') || 'active') === 'active' ? DEFAULT_STATUS_FILTER : ''
  })
  const [filterClient, setFilterClient] = useState<string>(searchParams.get('client') || '')
  // Business partner → every client they brought in. A partner pays for
  // several clients at once, so this is how their open invoices are found.
  const [filterPartner, setFilterPartner] = useState<string>(searchParams.get('partner') || '')
  // The cash book is where a receipt is recorded; without edit rights there
  // the Receive payment button would open a form the user cannot save.
  const canReceive = can('cashbook.edit') && !permUser.isViewAs
  const partnerClientIds = useMemo(() => new Set(
    filterPartner ? clients.filter(c => c.business_partner_id === filterPartner).map(c => c.id) : [],
  ), [clients, filterPartner])
  // The invoice's own client decides, not only the active-client list above:
  // a partner's client that has since been made inactive still owes its
  // invoices, and leaving them out understated what the partner has to pay.
  const inPartner = useCallback((inv: Invoice) =>
    inv.client?.business_partner_id === filterPartner || partnerClientIds.has(inv.client_id),
  [filterPartner, partnerClientIds])
  const [groupByClient, setGroupByClient] = useState(false)
  const [sortBy, setSortBy] = useState(searchParams.get('sort') || 'workflow')
  const [searchFacets, setSearchFacets] = useState<SearchFacet[]>(() => {
    try { const raw = searchParams.get('sf'); return raw ? JSON.parse(raw) : [] } catch { return [] }
  })
  
  useEffect(() => {
    // `initialInvoices` no longer carries `items` or cashbook allocations —
    // those are fetched per invoice by ensureDetails. So this sync can NOT be a
    // plain reset any more: it would throw away everything already loaded while
    // `detailLoaded` still counted it as loaded, and the detail panel would sit
    // on "0 items" for an invoice that has items until a full page reload.
    // That is exactly what happened — every router.refresh() (realtime events,
    // and the ?id= URL sync on each selection) silently emptied the panel.
    //
    // Carry the loaded detail across the refresh so nothing disappears...
    setInvoices(prev => {
      const carried = new Map(
        prev.filter(i => i.items !== undefined).map(i => [i.id, i]),
      )
      return initialInvoices.map(i => {
        const old = carried.get(i.id)
        return old
          ? { ...i, items: old.items, cashbook_invoice_allocations: old.cashbook_invoice_allocations }
          : i
      })
    })

    // ...but the refresh exists precisely BECAUSE the lines may have changed (a
    // task hitting 'done' adds one), so the carried copy is now suspect. Marking
    // every invoice's detail stale makes the effect below refetch the one on
    // screen; until it lands the panel keeps showing the previous lines rather
    // than flashing an empty state.
    setDetailLoaded(new Set())
    setMissedByInv({})
    setChangesByInv({})
  }, [initialInvoices])

  // ── Supabase Realtime: keep the invoice list live ─────────────────────────
  // The task → invoice sync is fully server-side (a task hitting 'done' creates/
  // updates its client-month draft line; un-doing or deleting it removes the
  // line). This subscription pushes that change to an already-open Invoices page
  // so it never goes stale — router.refresh() re-runs the server component and
  // flows fresh data through the initialInvoices effect above, preserving all
  // local UI state (open panel, filters, selection).
  //
  // Debounced: a batch generate (or a multi-line retotal) fires many row events;
  // 1200 ms coalesces the burst into a single refetch while still feeling live.
  // Unique channel name per mount so React Strict Mode's dev double-effect
  // remount doesn't collide with an in-flight removeChannel.
  //
  // EGRESS: `router.refresh()` re-runs the 500-invoice server query above —
  // by far the heaviest response in the app. Three unfiltered whole-table
  // subscriptions meant ANY invoice_items write by ANY user (every task hitting
  // 'done' writes one) re-downloaded the whole list into EVERY open tab. Two
  // brakes now sit in front of that:
  //   1. a much longer debounce, so a batch generate coalesces into one refetch;
  //   2. a hard skip while the tab is hidden — a backgrounded Invoices tab is
  //      the single worst offender, and the visibilitychange handler below
  //      refreshes once on return so it still can't go stale.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let pendingWhileHidden = false

    const doRefresh = () => { timer = null; pendingWhileHidden = false; router.refresh() }
    const trigger = () => {
      if (document.visibilityState === 'hidden') { pendingWhileHidden = true; return }
      if (timer) clearTimeout(timer)
      timer = setTimeout(doRefresh, 4000)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && pendingWhileHidden) doRefresh()
    }

    const channel = supabase
      .channel(`invoices-live-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, trigger)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoice_items' }, trigger)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoice_expense_items' }, trigger)
      .subscribe()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      supabase.removeChannel(channel)
    }
  }, [supabase, router])

  const [searchDraft, setSearchDraft] = useState('')
  const activeFacets = useMemo<SearchFacet[]>(
    () => searchDraft.trim() ? [...searchFacets, { field: 'any', op: 'contains' as const, text: searchDraft.trim() }] : searchFacets,
    [searchFacets, searchDraft],
  )
  const [tab, setTab] = useState<'active' | 'closed' | 'all'>((searchParams.get('tab') as any) || 'active')

  const idFromUrl = searchParams.get('id')
  useEffect(() => {
    if (idFromUrl && idFromUrl !== selectedId) {
      setSelectedId(idFromUrl)
      setPanelMode('detail')
    }
  }, [idFromUrl])

  useEffect(() => {
    const params = new URLSearchParams(searchParams.toString())

    if (filterStatus) params.set('status', filterStatus); else params.set('status', STATUS_ANY)
    if (filterClient) params.set('client', filterClient); else params.delete('client')
    if (filterPartner) params.set('partner', filterPartner); else params.delete('partner')
    if (sortBy !== 'workflow') params.set('sort', sortBy); else params.delete('sort')
    if (searchFacets.length) params.set('sf', JSON.stringify(searchFacets)); else params.delete('sf')
    if (tab && tab !== 'active') params.set('tab', tab); else params.delete('tab')
    if (selectedId) params.set('id', selectedId); else params.delete('id')

    const newQueryString = params.toString()
    if (newQueryString !== searchParams.toString()) {
      // The native History API, not router.replace: these params are UI state
      // only (page.tsx reads none of them), and router.replace re-ran the whole
      // server page on every selection. Its fresh payload then reset the open
      // invoice's lines, so the preview vanished and reloaded ~2s after it had
      // appeared. replaceState still updates useSearchParams (Next docs:
      // "Native History API").
      window.history.replaceState(null, '', `${pathname}?${newQueryString}`)
    }
  }, [filterStatus, filterClient, filterPartner, searchFacets, tab, selectedId, sortBy, pathname, searchParams])
  const [editClientId, setEditClientId] = useState<string | null>(null)

  // Panel modes
  const [panelMode, setPanelMode] = useState<'detail' | 'pay' | 'new' | 'generate' | 'batch_generate' | 'discounts'>('detail')
  useCreateShortcut(can('billing.edit') && !permUser.isViewAs, () => {
    setPanelMode('new')
    setSelectedId(null)
  })
  const [saving, setSaving] = useState(false)
  // Invoice currently being resynced from its tasks — drives the spinner on that row's button.
  const [resyncingId, setResyncingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  // Bulk actions
  const [selectedForBulk, setSelectedForBulk] = useState<Set<string>>(new Set())
  // Agreement breakdowns the user has expanded, keyed `${invoiceId}:${packageId}`.
  // Collapsed by default: the covered work is context, not the bill.
  const [expandedAgreements, setExpandedAgreements] = useState<Set<string>>(new Set())
  // Invoices whose line items / allocations have been pulled in. See ensureDetails.
  const [detailLoaded, setDetailLoaded] = useState<Set<string>>(new Set())
  // Ids whose detail fetch FAILED. Without this the panel had no third state:
  // "not loaded" rendered as a spinner, so a refused or failed fetch span
  // forever with nothing to click and nothing said. See ensureDetails.
  const [detailFailed, setDetailFailed] = useState<Set<string>>(new Set())
  const [isUpdatingBulk, setIsUpdatingBulk] = useState(false)

  // Confirmation modal
  const [confirmModal, setConfirmModal] = useState<{
    title: string; body: string; confirmLabel: string; danger?: boolean; onConfirm: () => void
  } | null>(null)

  // "Allocate From Cash Book" — the invoice this modal is open for, if any.
  const [allocatingInvoice, setAllocatingInvoice] = useState<Invoice | null>(null)

  // "Request approval" — the invoice this dialog is open for, if any.
  const [approvalInvoice, setApprovalInvoice] = useState<{ id: string; invoice_number: string; client_id: string | null } | null>(null)

  // "Add Client Expenses" — the invoice this modal is open for, if any.
  const [addExpenseInvoice, setAddExpenseInvoice] = useState<Invoice | null>(null)

  // Payment form. `amount` is in the payment `currency`; `amountInr` is the
  // INR base; `rate` is rate_to_inr. Defaults to the invoice currency when the
  // pay panel opens (see openPayPanel).
  const defaultBankAccountId = useMemo(() => bankAccounts.find(b => b.is_default)?.id || '', [bankAccounts])

  const [payForm, setPayForm] = useState({
    amount: '', currency: 'INR' as Currency, rate: '', amountInr: '', rateSource: 'settings' as RateSource,
    payment_date: todayISO(),
    payment_method: 'bank_transfer', reference: '', notes: '', bank_account_id: defaultBankAccountId,
  })

  // currency → rate_to_inr, from Settings/exchange_rates (for the FX widget).
  const rateMap = useMemo(() => {
    const m: Record<string, number> = {}
    exchangeRates.forEach(r => { m[r.currency] = r.rate_to_inr })
    return m
  }, [exchangeRates])

  // Creation rate stamped on a new invoice (INR → 1, else the settings rate).
  // total_amount_inr is a DB-generated column (total_amount × exchange_rate), so
  // we only ever need to persist this rate, never the INR snapshot itself.
  // Issue-date book rate snapshotted onto a new invoice. For a foreign currency
  // with no Settings rate we must NOT silently store 1.0 (it makes total_amount_inr
  // and realised FX meaningless). The interactive create path blocks outright; the
  // auto/group paths warn loudly here so the gap is visible rather than silent.
  const creationRate = (cur?: string) => {
    if (!cur || cur === 'INR') return 1
    const r = rateMap[cur]
    if (r && r > 0) return r
    console.warn(`[invoice] No exchange rate for ${cur} — snapshotting 1.0. Set it in Settings → Exchange Rates so FX/INR totals are correct.`)
    return 1
  }

  // New invoice form (manual override)
  const [newForm, setNewForm] = useState({
    client_id: '', currency: 'INR' as Currency,
    issue_date: todayISO(),
    due_date: '', notes: '',
    items: [{ description: '', quantity: 1, unit_price: 0, total: 0, service_id: '' }],
  })

  // Inline edit state for draft items
  const [removingItemId, setRemovingItemId] = useState<string | null>(null)
  // A box that is not tied to state (a line's price or description, tax,
  // discount, previous balance, exchange rate) keeps what was typed even when
  // the save is refused. Bumping its counter remounts that one box, so it
  // shows the saved value again instead of a figure nobody saved.
  const [fieldResets, setFieldResets] = useState<Record<string, number>>({})
  const resetField = (key: string) => setFieldResets(prev => ({ ...prev, [key]: (prev[key] || 0) + 1 }))
  // The "Add manual line item" row at the foot of an invoice's lines.
  const [manualLine, setManualLine] = useState({ description: '', price: '' })
  const [manualLineAdding, setManualLineAdding] = useState(false)
  // Safe force-edit — requires reason before unlocking
  const [forceEditId, setForceEditId]         = useState<string | null>(null)
  const [forceEditReason, setForceEditReason] = useState('')
  // Inline cushion editor on an expense line: which row is open, and the
  // unsaved choice. Null = nobody is editing.
  const [expMarkupDraft, setExpMarkupDraft] = useState<
    { id: string; type: MarkupType; value: string } | null
  >(null)
  const [expMarkupSaving, setExpMarkupSaving] = useState(false)
  const [editReasonModal, setEditReasonModal] = useState<string | null>(null)   // invoice id pending unlock
  const [editReasonInput, setEditReasonInput] = useState('')

  // Change logs for selected invoice
  const [changeLogs, setChangeLogs] = useState<any[]>([])
  const [changeLogsLoading, setChangeLogsLoading] = useState(false)
  // A failed read of the history is not "no edits": say which it is.
  const [changeLogsFailed, setChangeLogsFailed] = useState(false)
  const [showChangeLogs, setShowChangeLogs] = useState(false)

  // Discount calculator
  const [showDiscount, setShowDiscount]         = useState(false)
  const [discountCalc, setDiscountCalc]         = useState<any | null>(null)
  const [discountLoading, setDiscountLoading]   = useState(false)
  const [discountCalcFailed, setDiscountCalcFailed] = useState(false)
  const [manualDiscount, setManualDiscount]     = useState('')
  const [discountReason, setDiscountReason]     = useState('')

  // Advance payment toggle in pay panel
  const [isAdvancePayment, setIsAdvancePayment] = useState(false)

  // Generate invoice from date range
  const [genForm, setGenForm] = useState({
    client_id: '', mode: 'range' as 'range' | 'day',
    date_from: monthStartISO(),
    date_to: todayISO(),
    specific_date: todayISO(),
  })
  const [genTasks, setGenTasks] = useState<any[]>([])
  const [genLoading, setGenLoading] = useState(false)
  // What the last Fetch ended with when it listed nothing: no tasks in the
  // dates, or a read that failed. Null before a fetch and after a change.
  const [genNote, setGenNote] = useState<{ failed: boolean; text: string } | null>(null)
  const [genSelectedIds, setGenSelectedIds] = useState<Set<string>>(new Set())

  // Financial analytics panel
  const [analyticsTab, setAnalyticsTab] = useState<'discounts' | 'bad_debts' | 'overdue' | 'advances' | 'job_losses' | 'expenses'>('discounts')
  const [expenseReport, setExpenseReport]     = useState<any[]>([])
  const [expenseReportLoading, setExpenseReportLoading] = useState(false)
  const [expenseReportLoaded, setExpenseReportLoaded]   = useState(false)
  const [discAnalytics, setDiscAnalytics]               = useState<any[]>([])
  const [discAnalyticsLoading, setDiscAnalyticsLoading] = useState(false)
  const [discAnalyticsLoaded, setDiscAnalyticsLoaded]   = useState(false)
  const [discFilterClient, setDiscFilterClient]         = useState('')
  const [advancePayments, setAdvancePayments]           = useState<any[]>([])
  const [advanceLoading, setAdvanceLoading]             = useState(false)
  const [advanceLoaded, setAdvanceLoaded]               = useState(false)
  const [jobLosses, setJobLosses]                       = useState<any[]>([])
  const [jobLossesLoading, setJobLossesLoading]         = useState(false)
  const [jobLossesLoaded, setJobLossesLoaded]           = useState(false)
  const [analyticsFilterClient, setAnalyticsFilterClient] = useState('')
  const [expandedLossId, setExpandedLossId]               = useState<string | null>(null)
  const [receiptPayment, setReceiptPayment]               = useState<any>(null)
  // Analytics lists whose read FAILED. A failed read used to be kept as an
  // empty list ("No discounts recorded yet") and never tried again.
  const [analyticsFailed, setAnalyticsFailed] = useState<Set<string>>(new Set())
  const markAnalytics = (key: string, failed: boolean) => setAnalyticsFailed(prev => {
    if (prev.has(key) === failed) return prev
    const next = new Set(prev)
    if (failed) next.add(key); else next.delete(key)
    return next
  })
  // Discount entry whose removal is running — one at a time.
  const [removingDiscountId, setRemovingDiscountId] = useState<string | null>(null)

  // Batch generate state
  const [batchGroups, setBatchGroups] = useState<{
    key: string; client_id: string; client_name: string; client_code: string;
    month: string; taskCount: number; total: number; currency: string;
    taskIds: string[]; default_currency?: string
    tasks?: { id: string; title: string; task_date: string; billing_amount_inr: number; currency: string }[]
    expenses?: { id: string; description: string | null; amount_inr: number; entry_date: string }[]
    /** A live invoice already covering this client's month — add to it, don't open another. */
    covering?: CoveringInvoice
  }[]>([])
  // Why late work is being added to an invoice the client already has. Goes to
  // each invoice's edit history, so it has to say something true.
  const [batchReason, setBatchReason] = useState('Work finished after this invoice was sent')
  const [batchExpandedKey, setBatchExpandedKey] = useState<string | null>(null)
  const [batchLoading, setBatchLoading] = useState(false)
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set())
  const [batchGenerating, setBatchGenerating] = useState(false)
  const [batchDone, setBatchDone] = useState(0)
  // Batch panel filters
  const [batchFilterClient, setBatchFilterClient] = useState('')
  const [batchFilterMonthFrom, setBatchFilterMonthFrom] = useState('')
  const [batchFilterMonthTo, setBatchFilterMonthTo] = useState('')
  const [batchFilterMinAmount, setBatchFilterMinAmount] = useState('')
  const [batchSortBy, setBatchSortBy] = useState<'client_asc' | 'month_asc' | 'month_desc' | 'amount_desc'>('month_asc')

  // The invoice document is the default view of an invoice; 'edit' swaps it for
  // the line-item editor. Reset to the document whenever another invoice opens.
  // 'auto' — what an invoice opens on: Details with the live preview beside
  // it when the panel is wide enough, the preview alone when it is not (a
  // phone). The tabs pick 'preview' (document only) or 'edit' (details, still
  // beside the preview when there is room).
  const [detailView, setDetailView] = useState<'auto' | 'preview' | 'edit'>('auto')
  // The panel's own width decides whether two columns fit — not the window,
  // since the list and Focus change how much of the window the panel gets.
  const [detailEl, setDetailEl] = useState<HTMLDivElement | null>(null)
  const [detailWide, setDetailWide] = useState(false)
  useEffect(() => {
    if (!detailEl) return
    const ro = new ResizeObserver(() => setDetailWide(detailEl.clientWidth >= SPLIT_MIN_WIDTH))
    ro.observe(detailEl)
    setDetailWide(detailEl.clientWidth >= SPLIT_MIN_WIDTH)
    return () => ro.disconnect()
  }, [detailEl])

  // Focus: the open invoice takes the whole screen — the list, the overview
  // bar and the page header step aside. Remembered in this browser, because
  // someone checking a month of invoices wants it on for every one of them.
  // Read after mount (not in the initialiser) so the server render matches.
  const [focusMode, setFocusMode] = useState(false)
  useEffect(() => {
    try { setFocusMode(window.localStorage.getItem('invoices-focus') === '1') } catch {}
  }, [])
  function toggleFocus() {
    setFocusMode(prev => {
      const next = !prev
      try { window.localStorage.setItem('invoices-focus', next ? '1' : '0') } catch {}
      return next
    })
  }
  // In Focus, the invoice list can stay beside the open invoice for switching.
  // On by default; the choice is remembered like Focus itself.
  const [focusList, setFocusList] = useState(true)
  useEffect(() => {
    try { setFocusList(window.localStorage.getItem('invoices-focus-list') !== '0') } catch {}
  }, [])
  function toggleFocusList() {
    setFocusList(prev => {
      const next = !prev
      try { window.localStorage.setItem('invoices-focus-list', next ? '1' : '0') } catch {}
      return next
    })
  }
  /**
   * Keep the paper preview beside the editor on a wide panel?
   *
   * OFF by default (changed 2026-11-09). The split used to be forced on by
   * width alone, with no way out: on a wide screen half the panel was a PDF
   * nobody had asked to see, and the lines being edited were squeezed into
   * the other half. Seeing the paper is something you want at a moment — before
   * sending, after a correction — not for every invoice you open.
   *
   * The Preview tab is unaffected and still shows it full width, so nothing
   * is lost; this only decides whether it is there uninvited. Remembered in
   * this browser, like Focus, because it is a working habit rather than a
   * per-invoice choice. Read after mount so the server render matches.
   */
  const [splitPreview, setSplitPreview] = useState(false)
  useEffect(() => {
    try { setSplitPreview(window.localStorage.getItem('invoices-split-preview') === '1') } catch {}
  }, [])
  function toggleSplitPreview() {
    setSplitPreview(prev => {
      const next = !prev
      try { window.localStorage.setItem('invoices-split-preview', next ? '1' : '0') } catch {}
      return next
    })
  }
  const [previewZoom, setPreviewZoom] = useState<PreviewZoom>('width')
  const [previewScale, setPreviewScale] = useState(1)

  // Finished tasks for the open invoice's client that are on no invoice at
  // all — work done late, after its month's invoice went out. Loaded once per
  // invoice; cleared whenever the page refreshes, since a task save can change it.
  const [missedByInv, setMissedByInv] = useState<Record<string, MissedTask[] | 'loading' | 'error'>>({})
  const [missedSel, setMissedSel] = useState<Set<string>>(new Set())
  const [missedReason, setMissedReason] = useState('')
  const [addingMissed, setAddingMissed] = useState(false)
  // Lines whose task changed (or was deleted/cancelled/waived) since they were
  // written — loaded with the missed tasks, same lifetime.
  const [changesByInv, setChangesByInv] = useState<Record<string, { update: LineUpdate[]; remove: LineRemoval[] }>>({})

  // Refresh from tasks dialog: one invoice, a pick of each kind of change.
  const [refreshFor, setRefreshFor] = useState<string | null>(null)
  const [refreshSel, setRefreshSel] = useState<{ add: Set<string>; update: Set<string>; remove: Set<string> }>(
    { add: new Set(), update: new Set(), remove: new Set() })
  const [refreshReason, setRefreshReason] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  // ── Navigation guard: warn before leaving while new invoice form is open ──
  // In-app confirmation. NOT window.confirm: the desktop shell returns false
  // from it immediately without ever drawing a dialog, which silently trapped
  // the user on this page — every sidebar click was refused with no prompt.
  const [leaveGuard, setLeaveGuard] = useState<{ proceed: () => void } | null>(null)
  const newFormDirty = panelMode === 'new' && (
    newForm.client_id !== '' ||
    newForm.notes !== '' ||
    newForm.items.some(it => it.description.trim() !== '' || it.unit_price > 0)
  )
  useEffect(() => {
    if (!newFormDirty) return

    // 1. Browser close / refresh / external navigation
    const beforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', beforeUnload)

    // 2. A link to another page of the app (sidebar, top bar, a tab above the
    // list). Caught on the click, before the router acts, so the question is
    // asked while the form is still here. Replacing history.pushState and
    // replaceState, as this did before, asked on every list filter and after
    // every save, did not ask when a link really left, and kept the old
    // address in the bar (see lib/invoices/leave-guard).
    const onLinkClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!link) return
      const href = leavingHref({
        href: link.href, target: link.target, download: link.hasAttribute('download'),
        button: e.button, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey,
      }, window.location)
      if (!href) return
      e.preventDefault()
      e.stopPropagation()
      setLeaveGuard({ proceed: () => router.push(href) })
    }
    document.addEventListener('click', onLinkClick, true)

    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      document.removeEventListener('click', onLinkClick, true)
      setLeaveGuard(null)
    }
  }, [newFormDirty, router])

  // The phone's Back button, with an invoice or a panel open, returns to the
  // list (what "← Back to invoices" does) instead of leaving the page. A new
  // invoice with something typed in it asks first, like every other way out.
  useBackClose(selectedId !== null || panelMode !== 'detail', () => {
    const toList = () => { setSelectedId(null); setPanelMode('detail') }
    if (newFormDirty) setLeaveGuard({ proceed: toList })
    else toList()
  })

  // Cmd+S / Ctrl+S: create invoice when new panel is open
  const createManualInvoiceRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 's' && panelMode === 'new') {
        e.preventDefault()
        createManualInvoiceRef.current?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [panelMode])

  // Pull line items for whichever invoice is on screen. The detail panel, the
  // preview and the PDF all read `inv.items`, and the list query no longer
  // ships it — so this is what makes the detail view whole. Runs once per
  // invoice; ensureDetails no-ops for anything already loaded.
  useEffect(() => {
    const id = selectedId
    if (id && !detailLoaded.has(id) && !detailFailed.has(id)) void ensureDetails([id])
    // ensureDetails closes over `invoices`; re-running it on every list change
    // would refetch endlessly. `detailLoaded` is the real guard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, detailLoaded, detailFailed])

  // A package fee replaces the lines of the tasks it covers, so those are not
  // "missed" — leave them out using the breakdowns the page already has.
  const packageCoveredIds = useMemo(() => new Set(
    Object.values(agreementBreakdowns || {}).flat().flatMap(ag => ag.covered.map(c => c.id)),
  ), [agreementBreakdowns])

  useEffect(() => {
    if (!selectedId || missedByInv[selectedId] !== undefined) return
    const id = selectedId
    setMissedByInv(prev => ({ ...prev, [id]: 'loading' }))
    previewInvoiceRefresh(id).then(res => {
      setMissedByInv(prev => ({
        ...prev,
        [id]: res.ok ? (res.data?.add || []).filter(t => !packageCoveredIds.has(t.id)) : 'error',
      }))
      if (res.ok && res.data) setChangesByInv(prev => ({ ...prev, [id]: { update: res.data!.update, remove: res.data!.remove } }))
    }).catch(() => setMissedByInv(prev => ({ ...prev, [id]: 'error' })))
  }, [selectedId, missedByInv, packageCoveredIds])

  // ── Derived ────────────────────────────────────────────────────────────────
  const selectedInv = useMemo(() => invoices.find(i => i.id === selectedId) || null, [invoices, selectedId])

  // Tokenized search field map (Invoice # / Client / Amount + operators).
  const INVOICE_FIELDS: Record<string, FacetFieldDef> = useMemo(() => ({
    number: { type: 'text',   get: (inv: any) => inv.invoice_number },
    client: { type: 'text',   get: (inv: any) => inv.client?.name },
    amount: { type: 'number', get: (inv: any) => inv.total_amount_inr ?? inv.total_amount },
  }), [])
  const invoiceGeneric = (inv: any) => `${inv.invoice_number || ''} ${inv.client?.name || ''}`

  const filtered = useMemo(() => {
    const list = invoices.filter(inv => {
      const inTab = tab === 'all'
        ? true
        : tab === 'active'
          ? STATUS_GROUPS.active.includes(inv.status) || (isOverdue(inv.due_date || '', inv.status, inv.issue_date) && inv.status !== 'paid')
          : STATUS_GROUPS.closed.includes(inv.status)
      if (!inTab) return false
      // 'overdue' is never a literal status value — it's derived from due_date
      // vs. today (see isOverdue). Match the same computed state the red
      // "Overdue" badge on each row uses, not a literal status-column equality.
      if (filterStatus === 'overdue') {
        if (!isOverdue(inv.due_date || '', inv.status, inv.issue_date) || inv.status === 'paid') return false
      } else if (filterStatus === 'to_send') {
        // Not a status — the daily question. See isDueToSend.
        if (!isDueToSend(inv, todayISO())) return false
      } else if (filterStatus === 'unsent') {
        // Every unsent draft, due or not (draft + reviewed).
        if (inv.status !== 'draft' && inv.status !== 'reviewed') return false
      } else if (filterStatus === 'sent') {
        // Overdue has its own filter, and a sent-but-late invoice was showing
        // under both. Sent now means "out with the client and still inside its
        // terms"; once it passes its due date it belongs to Overdue alone.
        //
        // Deliberately NOT applied to Partial. "Part-paid" and "late" are
        // different questions, and every partial invoice happens to be overdue
        // right now — so excluding them would empty that filter rather than
        // tidy it.
        if (inv.status !== 'sent') return false
        if (isOverdue(inv.due_date || '', inv.status, inv.issue_date)) return false
      } else if (filterStatus && inv.status !== filterStatus) {
        return false
      }
      if (filterClient && inv.client_id !== filterClient) return false
      if (filterPartner && !inPartner(inv)) return false
      if (activeFacets.length && !recordMatchesFacets(activeFacets, inv, INVOICE_FIELDS, invoiceGeneric)) return false
      return true
    })
    return list.sort((a, b) => {
      if (sortBy === 'newest') return b.issue_date.localeCompare(a.issue_date)
      if (sortBy === 'due') return (a.due_date || '9999').localeCompare(b.due_date || '9999')
      if (sortBy === 'amount' && showAmounts) return balanceDueInr(b) - balanceDueInr(a)
      // Keep draft review first in the default workflow order.
      const ai = STATUS_PIPELINE.indexOf(a.status)
      const bi = STATUS_PIPELINE.indexOf(b.status)
      if (ai !== bi) return ai - bi
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    })
  }, [invoices, tab, filterStatus, filterClient, filterPartner, inPartner, activeFacets, sortBy, showAmounts])

  // Client groups for the list panel — only computed when groupByClient is on.
  // Sorted by group balance-due desc (clients who owe the most surface first);
  // within a group, `filtered`'s existing sort order (drafts first, then newest) is kept.
  type ClientGroup = { clientId: string; clientName: string; invoices: Invoice[]; totalInr: number; balanceInr: number }
  const clientGroups = useMemo<ClientGroup[]>(() => {
    if (!groupByClient) return []
    const map = new Map<string, ClientGroup>()
    for (const inv of filtered) {
      const key = inv.client_id || '—'
      let g = map.get(key)
      if (!g) {
        g = { clientId: key, clientName: inv.client?.name || 'No client', invoices: [], totalInr: 0, balanceInr: 0 }
        map.set(key, g)
      }
      g.invoices.push(inv)
      g.totalInr += invTotalInr(inv)
      // What the client owes: sent and part-paid only, the same rule as the
      // Summary. A draft or a cancelled invoice used to be added in here.
      g.balanceInr += outstandingAmount(inv)
    }
    return [...map.values()].sort((a, b) => b.balanceInr - a.balanceInr || a.clientName.localeCompare(b.clientName))
  }, [filtered, groupByClient])

  // The list in the order it is shown — what Previous / Next step through.
  const navList = useMemo(
    () => groupByClient ? clientGroups.flatMap(g => g.invoices) : filtered,
    [groupByClient, clientGroups, filtered],
  )
  const navIndex = selectedId ? navList.findIndex(i => i.id === selectedId) : -1
  function stepInvoice(dir: 1 | -1) {
    if (navIndex < 0) return
    const next = navList[navIndex + dir]
    if (next) selectInvoice(next.id, { keepView: true })
  }

  // Keep the open invoice in view in the list beside it while stepping.
  useEffect(() => {
    if (!selectedId) return
    document.querySelector(`[data-invoice-row="${selectedId}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [selectedId])

  // J / K step to the next / previous invoice, as in a mail app — never while
  // typing, and not while a dialog is open over the invoice.
  useEffect(() => {
    if (panelMode !== 'detail' || !selectedId || confirmModal || editReasonModal) return
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'j' && e.key !== 'k')) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      e.preventDefault()
      stepInvoice(e.key === 'j' ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // stepInvoice reads navIndex/navList from this render; they are the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelMode, selectedId, navIndex, navList, confirmModal, editReasonModal])

  // Summary stats
  const stats = useMemo(() => {
    // Outstanding is what clients owe: sent and part-paid invoices only, the
    // same figure as the dashboard. Drafts (and reviewed, also unsent) are not
    // owed yet — they were inflating this by their whole value; they are shown
    // on their own beside it.
    const active = invoices.filter(i => outstandingAmount(i) > 0)
    // Counted over every invoice, not the filtered view — the pill has to show
    // the size of the job even while a different filter is on.
    const dueToSend = invoices.filter(i => isDueToSend(i, todayISO()))
    const overdue = invoices.filter(i => isOverdue(i.due_date || '', i.status, i.issue_date))
    return {
      // Company-wide KPI cards are shown in ₹ — sum the INR snapshots, not the
      // raw invoice-currency amounts (which would mix SAR/USD/INR together).
      outstanding: active.reduce((s, i) => s + outstandingAmount(i), 0),
      overdueAmt: overdue.reduce((s, i) => s + balanceDueInr(i), 0),
      toSendCount: dueToSend.length,
      toSendTotal: dueToSend.reduce((s, i) => s + invTotalInr(i), 0),
      overdueCount: overdue.length,
      // Month-wise outstanding dues: unpaid balances of active invoices grouped
      // by due month (fallback: issue month), oldest first.
      monthDues: (() => {
        const map = new Map<string, { label: string; count: number; amount: number }>()
        for (const inv of active) {
          const due = balanceDueInr(inv)
          if (due <= 0) continue
          const d = inv.due_date || inv.issue_date || inv.created_at
          if (!d) continue
          const dt = new Date(d)
          if (isNaN(dt.getTime())) continue
          const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`
          const cur = map.get(key) || {
            label: dt.toLocaleString('en-IN', { month: 'short' }) + ` ’${String(dt.getFullYear()).slice(2)}`,
            count: 0, amount: 0,
          }
          cur.count += 1
          cur.amount += due
          map.set(key, cur)
        }
        return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, v]) => ({ key, ...v }))
      })(),
    }
  }, [invoices])

  // Summary dialog: month by month invoiced / paid / still owed, plus the
  // headline figures. By ISSUE month, ₹ snapshots, cancelled and bad-debt
  // invoices left out — they were never (or no longer are) billable.
  const [showSummary, setShowSummary] = useState(false)
  const [showMonthDues, setShowMonthDues] = useState(false)
  /**
   * The overview lives INSIDE the list's scroller (full-width view), so it
   * scrolls away like any other content and the filter bar below it pins.
   *
   * It used to sit above the scroller and fold on scroll. Folding changed the
   * scroller's height mid-gesture, so the rows jumped under the finger — the
   * worst of it on a phone, where the band was half the screen. Nothing here
   * changes size in response to scrolling any more.
   */
  // Phones: the status / client selects sit behind a Filters button so the
  // pinned bar is two rows, not five.
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  // Height of the pinned filter bar, so group-by-client headers stick just
  // below it instead of sliding underneath.
  const [listToolbarH, setListToolbarH] = useState(0)
  const toolbarObserver = useRef<ResizeObserver | null>(null)
  const listToolbarRef = useCallback((el: HTMLDivElement | null) => {
    toolbarObserver.current?.disconnect()
    toolbarObserver.current = null
    if (!el) return
    const ro = new ResizeObserver(() => setListToolbarH(el.offsetHeight))
    ro.observe(el)
    toolbarObserver.current = ro
    setListToolbarH(el.offsetHeight)
  }, [])
  const summary = useMemo(() => {
    const live = invoices.filter(i => !['cancelled', 'bad_debt'].includes(i.status))
    const thisMonth = todayISO().slice(0, 7)
    const byMonth = new Map<string, { invoiced: number; paid: number; owed: number; count: number; drafts: number }>()
    for (const i of live) {
      const key = (i.issue_date || i.created_at || '').slice(0, 7)
      if (!key) continue
      const m = byMonth.get(key) ?? { invoiced: 0, paid: 0, owed: 0, count: 0, drafts: 0 }
      m.invoiced += invTotalInr(i); m.paid += invPaidInr(i); m.owed += balanceDueInr(i); m.count += 1
      if (UNSENT.includes(i.status)) m.drafts += 1
      byMonth.set(key, m)
    }
    const months = [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([key, v]) => ({
      key, ...v,
      label: new Date(`${key}-01T12:00:00`).toLocaleString('en-IN', { month: 'long', year: 'numeric' }),
    }))
    const sent = live.filter(i => !UNSENT.includes(i.status))
    return {
      months,
      billedThisMonth: byMonth.get(thisMonth)?.invoiced ?? 0,
      draftValue: live.filter(i => UNSENT.includes(i.status)).reduce((s, i) => s + invTotalInr(i), 0),
      draftCount: live.filter(i => UNSENT.includes(i.status)).length,
      dueThisMonth: sent.filter(i => (i.due_date || '').slice(0, 7) === thisMonth).reduce((s, i) => s + balanceDueInr(i), 0),
      totalInvoiced: live.reduce((s, i) => s + invTotalInr(i), 0),
      totalPaid: live.reduce((s, i) => s + invPaidInr(i), 0),
    }
  }, [invoices])

  // ── Actions ────────────────────────────────────────────────────────────────
  /** `keepView`: stay on the current tab — stepping through invoices to check them. */
  function selectInvoice(id: string, opts?: { keepView?: boolean }) {
    if (id !== selectedId) {
      // Reset per-invoice UI state when switching invoices
      if (!opts?.keepView) setDetailView('auto')
      setMissedSel(new Set())
      setMissedReason('')
      setShowDiscount(false)
      setShowChangeLogs(false)
      setChangeLogs([])
      setDiscountCalc(null)
      setManualDiscount('')
      setDiscountReason('')
      setChangeLogsFailed(false)
      setDiscountCalcFailed(false)
      setManualLine({ description: '', price: '' })
      if (forceEditId && forceEditId !== id) lockEdit()
    }
    setSelectedId(id === selectedId ? null : id)
    setPanelMode('detail')
  }

  /**
   * Outcome-bearing status changes confirm first; ordinary progress
   * (draft → reviewed → sent → paid) stays one click.
   *
   * `cancelled` and `bad_debt` write off real revenue, and reverting to
   * `draft` pushes every linked task back to Done where it can be invoiced a
   * second time — all three used to fire from a 10px chip with no warning.
   */
  function requestStatusChange(inv: Invoice, newStatus: string) {
    const linkedTasks = (inv.items || []).filter(li => li.task_id).length
    const amount = fmt(invTotalInr(inv))
    const consequence: Record<string, string> = {
      cancelled: `Writes off ${amount} — the invoice stops counting as revenue or as money owed.`,
      bad_debt: `Marks ${amount} as never going to be collected. It stays on record but stops counting as money owed.`,
      draft: linkedTasks > 0
        ? `${linkedTasks} linked task${linkedTasks === 1 ? '' : 's'} return to Done and can be invoiced again — watch for a duplicate invoice.`
        : 'The invoice returns to Draft and stops counting as sent.',
    }
    if (!consequence[newStatus]) { void updateStatus(inv.id, newStatus); return }
    setConfirmModal({
      title: `Set ${inv.invoice_number} to ${getStatusLabel(newStatus)}?`,
      body: consequence[newStatus],
      confirmLabel: `Set ${getStatusLabel(newStatus)}`,
      danger: newStatus !== 'draft',
      onConfirm: () => { setConfirmModal(null); void updateStatus(inv.id, newStatus) },
    })
  }

  async function updateStatus(invoiceId: string, newStatus: string) {
    if (newStatus === 'paid') {
      const inv = invoices.find(i => i.id === invoiceId)
      const due = inv ? balanceDueInr(inv) : 0
      if (due > 0.5) {
        toastError(`Can't mark Paid — ${fmt(due)} still outstanding. Record the payment or allocation first.`)
        return
      }
    }
    setSaving(true)
    try {
      // Server checks the transition (no cancel/revert with money on it, paid
      // only when settled), fills the due date and syncs the task statuses.
      const res = await setInvoicesStatus([invoiceId], newStatus)
      if (!res.ok || !res.data) { toastError(res.error || 'Could not change status'); return }
      const skip = res.data.skipped[0]
      if (skip) { toastError(`Can't set ${getStatusLabel(newStatus)} — ${skip.reason}`); return }
      const up = res.data.updated[0]
      setInvoices(prev => prev.map(i => i.id === invoiceId
        ? { ...i, status: up.status, due_date: up.due_date ?? i.due_date, updated_at: new Date().toISOString() }
        : i))
      success(`Invoice ${getStatusLabel(newStatus)}`)
    } finally {
      setSaving(false)
    }
  }

  // Totals come back from the server's one re-total (lines + expenses, tax,
  // discount, previous balance, status) — mirror them locally.
  function applyTotals(invoiceId: string, t: { subtotal: number; tax_amount: number; total_amount: number; status: string }, extra: Partial<Invoice> = {}) {
    setInvoices(prev => prev.map(i => i.id === invoiceId
      ? { ...i, ...extra, ...t, total_amount_inr: round2(t.total_amount * (i.exchange_rate || 1)) }
      : i
    ))
  }

  async function removeItem(invoiceId: string, itemId: string) {
    setRemovingItemId(itemId)
    const inv = invoices.find(i => i.id === invoiceId)
    // A sent invoice can lose a line only under Force edit, which logs it.
    if (!inv || !(isEditable(inv.status) || forceEditId === invoiceId)) { setRemovingItemId(null); return }

    const item = inv.items?.find(it => it.id === itemId)
    const res = await removeInvoiceLine(invoiceId, itemId, forceEditId === invoiceId)
    if (!res.ok || !res.data) { toastError(res.error || 'Could not remove the line'); setRemovingItemId(null); return }
    if (forceEditId === invoiceId) await logChange(invoiceId, 'item_removed', item?.description || '', '')
    applyTotals(invoiceId, res.data, { items: (inv.items || []).filter(it => it.id !== itemId) })
    setRemovingItemId(null)
  }

  async function updateTaxRate(invoiceId: string, taxRate: number) {
    const before = invoices.find(i => i.id === invoiceId)?.tax_rate || 0
    const res = await saveInvoiceTotals(invoiceId, { tax_rate: taxRate }, forceEditId === invoiceId)
    if (!res.ok || !res.data) { toastError(res.error || 'Could not save tax'); resetField(`tax-${invoiceId}`); return }
    if (forceEditId === invoiceId && taxRate !== before) await logChange(invoiceId, 'tax_rate', String(before), String(taxRate))
    applyTotals(invoiceId, res.data, { tax_rate: taxRate })
  }

  /**
   * Change one invoice row from the browser and say whether it saved.
   *
   * The table answers a person who may not edit invoices with no error and no
   * row, so every such write asks for the row back and counts it. These
   * writes used to be fired and forgotten: the screen showed the new due
   * date, rate or currency while the database kept the old one.
   */
  async function saveInvoiceRow(invoiceId: string, patch: Record<string, unknown>, what: string): Promise<boolean> {
    const res = await supabase.from('invoices')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', invoiceId)
      .select('id')
    const why = writeFailure(res, what)
    if (why) { toastError(why); return false }
    return true
  }

  async function updateDueDate(invoiceId: string, dueDate: string) {
    if (!(await saveInvoiceRow(invoiceId, { due_date: dueDate || null }, 'the due date'))) return
    setInvoices(prev => prev.map(i => i.id === invoiceId ? { ...i, due_date: dueDate } : i))
  }

  // Manually correct a foreign invoice's exchange rate. total_amount_inr is a
  // generated column (total_amount × exchange_rate) so it recomputes server-side;
  // we mirror it locally for instant display. Lets the user override the
  // auto-fetched Settings rate with the real rate the invoice was billed at.
  async function updateExchangeRate(invoiceId: string, newRate: number) {
    const inv = invoices.find(i => i.id === invoiceId)
    if (!inv || !(newRate > 0)) return
    if (!(await saveInvoiceRow(invoiceId, { exchange_rate: newRate }, 'the exchange rate'))) {
      resetField(`rate-${invoiceId}`)
      return
    }
    if (forceEditId === invoiceId) await logChange(invoiceId, 'exchange_rate', String(inv.exchange_rate ?? 1), String(newRate))
    setInvoices(prev => prev.map(i => i.id === invoiceId
      ? { ...i, exchange_rate: newRate, total_amount_inr: round2((i.total_amount || 0) * newRate) }
      : i
    ))
  }

  async function updateInvoiceCurrency(invoiceId: string, newCurrency: Currency) {
    const inv = invoices.find(i => i.id === invoiceId)
    if (!inv || !isEditable(inv.status)) return
    const newRate = newCurrency === 'INR' ? 1 : (rateMap[newCurrency] || 1)
    if (!(await saveInvoiceRow(invoiceId, { currency: newCurrency, exchange_rate: newRate }, 'the currency'))) return
    // An invoice with no lines changes no line row, so only an error counts here.
    const linesRes = await supabase.from('invoice_items')
      .update({ currency: newCurrency })
      .eq('invoice_id', invoiceId)
      .select('id')
    const linesWhy = linesRes.error ? (linesRes.error.message || 'the save failed') : null
    if (linesWhy) {
      // The picker now shows the new currency, so picking it again does
      // nothing: the way on is through another currency, the way back is the old one.
      toastError(
        `The invoice is now in ${newCurrency}, but its lines still carry ${inv.currency}`,
        `The lines could not be saved (${linesWhy}). Switch to another currency and back to ${newCurrency} to finish, or back to ${inv.currency} to undo.`,
      )
    }
    setInvoices(prev => prev.map(i => i.id === invoiceId
      ? {
          ...i,
          currency: newCurrency,
          exchange_rate: newRate,
          total_amount_inr: round2((i.total_amount || 0) * newRate),
          items: linesWhy ? i.items : (i.items || []).map(it => ({ ...it, currency: newCurrency })),
        }
      : i
    ))
  }

  async function updateExpensesMode(invoiceId: string, mode: string) {
    if (!(await saveInvoiceRow(invoiceId, { expenses_mode: mode }, 'how expenses are shown'))) return
    setInvoices(prev => prev.map(i => i.id === invoiceId ? { ...i, expenses_mode: mode } : i))
  }

  /**
   * Save a rebill cushion onto one expense line and re-total the invoice.
   *
   * The cushion is always applied to the line's COST (original_amount), never
   * to whatever it is currently billed at — otherwise editing 15% twice would
   * compound to 32.25%. Rows created before the markup columns existed have no
   * original_amount, so their current amount IS the cost.
   */
  async function saveExpenseMarkup(inv: Invoice, expId: string, type: MarkupType, rawValue: string) {
    const exp = (inv.expense_items || []).find(e => e.id === expId)
    if (!exp) return
    setExpMarkupSaving(true)

    const cost = exp.original_amount ?? exp.amount ?? 0
    const value = type === 'none' ? 0 : (parseFloat(rawValue) || 0)
    const { billed, markupAmount } = computeMarkup(cost, type, value)
    // amount_inr tracks amount at the invoice's own rate, the same way every
    // other figure on this invoice does.
    const rate = inv.exchange_rate || 1
    const billedInr = round2(billed * rate)

    const saveRes = await supabase.from('invoice_expense_items').update({
      amount: billed,
      amount_inr: billedInr,
      original_amount: cost,
      markup_type: type,
      markup_value: value,
      markup_amount: markupAmount,
    }).eq('id', expId).select('id')
    const saveWhy = writeFailure(saveRes, 'the cushion')

    if (!saveWhy) {
      const newExps = (inv.expense_items || []).map(e => e.id === expId
        ? { ...e, amount: billed, amount_inr: billedInr, original_amount: cost, markup_type: type, markup_value: value, markup_amount: markupAmount }
        : e)
      const res = await saveInvoiceTotals(inv.id)
      if (res.ok && res.data) applyTotals(inv.id, res.data, { expense_items: newExps })
      else toastError(res.error || 'Could not re-total the invoice')
      setExpMarkupDraft(null)
    } else {
      toastError(saveWhy)
    }
    setExpMarkupSaving(false)
  }

  /**
   * Take a rebilled cost off the invoice and re-total it. The delete used to
   * go unchecked: a refused one did nothing and said nothing.
   */
  async function removeExpenseItem(inv: Invoice, expId: string) {
    const res = await supabase.from('invoice_expense_items').delete().eq('id', expId).select('id')
    if (res.error || !res.data?.length) {
      toastError(
        'Could not remove the expense from this invoice',
        res.error?.message || 'Nothing was removed. You may not have permission to edit invoices.',
      )
      return
    }
    const newExps = (inv.expense_items || []).filter(x => x.id !== expId)
    const totals = await saveInvoiceTotals(inv.id)
    if (totals.ok && totals.data) { applyTotals(inv.id, totals.data, { expense_items: newExps }); return }
    // The expense is off the invoice: show that, and say the total is stale.
    setInvoices(prev => prev.map(i => i.id === inv.id ? { ...i, expense_items: newExps } : i))
    toastError(
      'The expense was removed, but the invoice total could not be updated',
      `${totals.error || 'The re-total failed.'} Reload the invoice and check the total before sending it.`,
    )
  }

  async function updateItemDescription(itemId: string, invoiceId: string, description: string) {
    const inv = invoices.find(i => i.id === invoiceId)
    const oldDesc = inv?.items?.find(it => it.id === itemId)?.description || ''
    const res = await supabase.from('invoice_items').update({ description }).eq('id', itemId).select('id')
    const why = writeFailure(res, 'the description')
    if (why) { toastError(why); resetField(`desc-${itemId}`); return }
    if (forceEditId === invoiceId) await logChange(invoiceId, 'item_description', oldDesc, description)
    setInvoices(prev => prev.map(i => i.id === invoiceId
      ? { ...i, items: (i.items || []).map(it => it.id === itemId ? { ...it, description } : it) }
      : i
    ))
  }

  async function updateItemPrice(itemId: string, invoiceId: string, unitPrice: number) {
    const inv = invoices.find(i => i.id === invoiceId)
    const item = inv?.items?.find(it => it.id === itemId)
    if (!item) return
    const oldPrice = item.unit_price
    const res = await setInvoiceLinePrice(invoiceId, itemId, unitPrice, forceEditId === invoiceId)
    if (!res.ok || !res.data) { toastError(res.error || 'Could not save the price'); resetField(`price-${itemId}`); return }
    if (forceEditId === invoiceId) await logChange(invoiceId, 'item_price', String(oldPrice), String(unitPrice))
    const newTotal = round2(unitPrice * (item.quantity || 1))
    applyTotals(invoiceId, res.data, {
      items: (inv!.items || []).map(it => it.id === itemId ? { ...it, unit_price: unitPrice, total: newTotal } : it),
    })
  }

  /** Toggle the Service column for this invoice only. */
  async function toggleServiceColumn(inv: Invoice) {
    const next = !showServiceColumn(inv, inv.client)
    setInvoices(prev => prev.map(i => i.id === inv.id ? { ...i, show_service_column: next } : i))
    const res = await setInvoiceServiceColumn(inv.id, next)
    if (!res.ok) {
      setInvoices(prev => prev.map(i => i.id === inv.id ? { ...i, show_service_column: inv.show_service_column ?? null } : i))
      toastError(res.error || 'Could not save')
    }
  }

  /** Make the current choice this client's standing rule, on every future invoice. */
  async function makeServiceColumnClientDefault(inv: Invoice) {
    const value = showServiceColumn(inv, inv.client)
    const clientId = inv.client?.id
    if (!clientId) return
    setInvoices(prev => prev.map(i => i.client?.id === clientId
      ? { ...i, show_service_column: i.id === inv.id ? null : i.show_service_column,
          client: { ...i.client!, invoice_show_services: value } }
      : i))
    const res = await setClientServiceColumnDefault(clientId, value, inv.id)
    if (!res.ok) toastError(res.error || 'Could not save')
    else success(value ? 'Service column is now the default for this client' : 'Service column off by default for this client')
  }

  /**
   * Add the line typed in the row at the foot of the lines.
   *
   * The row used to keep its text in two variables of one render: after the
   * first add the boxes still showed the old text while the variables were
   * empty again, so a second click did nothing, and a missing description or
   * price was dropped without a word.
   */
  async function addManualItem(invoiceId: string) {
    if (manualLineAdding) return
    const description = manualLine.description.trim()
    const unitPrice = parseFloat(manualLine.price)
    if (!description) { toastError('Describe the line first'); return }
    if (!(unitPrice > 0)) { toastError('Enter a price above 0 for the line'); return }
    const inv = invoices.find(i => i.id === invoiceId)
    if (!inv) return
    setManualLineAdding(true)
    try {
      const res = await addManualInvoiceLine(invoiceId, description, unitPrice, forceEditId === invoiceId)
      if (!res.ok || !res.data) { toastError(res.error || 'Could not add the item'); return }
      if (forceEditId === invoiceId) await logChange(invoiceId, 'item_added', '', `${description} (${unitPrice})`)
      applyTotals(invoiceId, res.data.totals, { items: [...(inv.items || []), res.data.item as unknown as InvoiceItem] })
      setManualLine({ description: '', price: '' })
      success('Item added')
    } finally {
      setManualLineAdding(false)
    }
  }

  // ── Safe edit unlock (with required reason) ───────────────────────────────
  function requestEditUnlock(invoiceId: string) {
    setEditReasonInput('')
    setEditReasonModal(invoiceId)
  }
  function confirmEditUnlock() {
    if (!editReasonInput.trim()) return
    setForceEditId(editReasonModal)
    setForceEditReason(editReasonInput.trim())
    setEditReasonModal(null)
    setEditReasonInput('')
  }
  function lockEdit() {
    setForceEditId(null)
    setForceEditReason('')
  }

  // ── Audit log helper ─────────────────────────────────────────────────────
  async function logChange(invoiceId: string, fieldName: string, oldValue: string, newValue: string) {
    if (!forceEditReason) return
    // The change itself is already saved when this runs. If its history line
    // does not save, say so: Force edit exists so that the reason is on record.
    const res = await supabase.from('invoice_change_logs').insert({
      invoice_id: invoiceId, field_name: fieldName,
      old_value: oldValue, new_value: newValue, reason: forceEditReason,
    }).select('id')
    if (res.error || !res.data?.length) {
      toastError(
        'The change was saved, but not its Edit History line',
        `${res.error?.message || 'The line was refused.'} Do not repeat the change. Note the reason elsewhere: "${forceEditReason}".`,
      )
    }
  }

  async function loadChangeLogs(invoiceId: string) {
    setChangeLogsLoading(true)
    setShowChangeLogs(true)
    const res = await supabase.from('invoice_change_logs')
      .select('*').eq('invoice_id', invoiceId).order('changed_at', { ascending: false })
    setChangeLogsFailed(!!res.error)
    setChangeLogs(res.data || [])
    setChangeLogsLoading(false)
  }

  // ── Discount calculator ──────────────────────────────────────────────────
  async function loadDiscountCalc(clientId: string, invoiceId: string) {
    setDiscountLoading(true)
    const [allInvRes, discLogRes] = await Promise.all([
      supabase.from('invoices').select('total_amount,paid_amount,status,id').eq('client_id', clientId),
      supabase.from('discount_logs').select('discount_amount,discount_percentage,created_at,reason').eq('client_id', clientId).order('created_at', { ascending: false }),
    ])
    if (allInvRes.error || discLogRes.error) {
      setDiscountCalc(null)
      setDiscountCalcFailed(true)
      setDiscountLoading(false)
      return
    }
    setDiscountCalcFailed(false)
    const allInv     = allInvRes.data || []
    const discHistory = discLogRes.data || []
    const otherInv   = allInv.filter(i => i.id !== invoiceId)
    const totalBilled = otherInv.reduce((s, i) => s + (i.total_amount || 0), 0)
    const totalPaid   = otherInv.reduce((s, i) => s + (i.paid_amount  || 0), 0)
    const paymentRate = totalBilled > 0 ? totalPaid / totalBilled : 0
    const invoiceCount = otherInv.length
    const thisInv    = invoices.find(i => i.id === invoiceId)
    const thisTotal  = thisInv?.total_amount || 0
    const totalDiscGiven = discHistory.reduce((s, d) => s + (d.discount_amount || 0), 0)
    const avgInvoice = invoiceCount > 0 ? totalBilled / invoiceCount : 0

    // Suggestion formula
    const loyaltyPct  = Math.min(3, (totalBilled / 50000) * 0.5)        // up to 3% for high volume
    const paymentPct  = paymentRate >= 0.95 ? 2 : paymentRate >= 0.8 ? 1 : 0  // reward good payers
    const volumePct   = invoiceCount >= 20 ? 2 : invoiceCount >= 10 ? 1 : 0    // reward long clients
    const maxPct      = Math.min(15, loyaltyPct + paymentPct + volumePct) // cap at 15%
    const suggestedMax = (thisTotal * maxPct) / 100

    setDiscountCalc({
      totalBilled, totalPaid, paymentRate, invoiceCount, avgInvoice,
      totalDiscGiven, discHistory, thisTotal, maxPct, suggestedMax,
    })
    setDiscountLoading(false)
  }

  /**
   * Keep an invoice's discount log in step with its discount. The invoice
   * holds ONE discount — applying a new one replaces it — so it has one log
   * row: re-applying updates that row instead of adding another, which made
   * analytics count ₹200 then ₹250 as ₹450 given. 0 removes the row.
   */
  /**
   * Returns why the list could not be brought in step, or null. The discount
   * itself is saved before this runs, so the caller says "saved, but". None of
   * these writes used to be looked at, and an unread list was taken for an
   * empty one, which added a second entry for the one discount.
   */
  async function writeDiscountLog(invoiceId: string, clientId: string, amt: number, sub: number, invoiceTotal: number | undefined, reason?: string): Promise<string | null> {
    const refused = (r: { data?: unknown[] | null; error?: { message?: string } | null }) =>
      r.error ? (r.error.message || 'the save failed') : (r.data?.length ? null : 'the entry was refused')
    const existingRes = await supabase.from('discount_logs')
      .select('id').eq('invoice_id', invoiceId).order('created_at', { ascending: false })
    if (existingRes.error) return existingRes.error.message
    const [keep, ...stale] = existingRes.data || []
    setDiscAnalyticsLoaded(false)
    if (stale.length) {
      const { error } = await supabase.from('discount_logs').delete().in('id', stale.map(r => r.id))
      if (error) return error.message
    }
    if (amt <= 0) {
      return keep ? refused(await supabase.from('discount_logs').delete().eq('id', keep.id).select('id')) : null
    }
    const row = {
      discount_amount: amt,
      discount_percentage: sub > 0 ? (amt / sub) * 100 : 0,
      invoice_total: invoiceTotal ?? null,
      ...(reason !== undefined ? { reason } : {}),
    }
    return refused(keep
      ? await supabase.from('discount_logs').update(row).eq('id', keep.id).select('id')
      : await supabase.from('discount_logs').insert({ invoice_id: invoiceId, client_id: clientId, reason: 'No reason provided', ...row }).select('id'))
  }

  /** The discount is on the invoice; its entry in the discount list is not. */
  function discountListNotUpdated(why: string) {
    toastError('The discount was saved, but not its entry in the discount list', `${why}. Do not apply the discount again.`)
  }

  async function applyDiscount(invoiceId: string, clientId: string) {
    const amt = parseFloat(manualDiscount)
    if (!amt || amt <= 0) { toastError('Enter a discount amount'); return }

    const inv = invoices.find(i => i.id === invoiceId)
    if (!inv) return
    const res = await saveInvoiceTotals(invoiceId, { discount_amount: amt }, forceEditId === invoiceId)
    if (!res.ok || !res.data) { toastError(res.error || 'Could not apply the discount'); return }
    if (forceEditId === invoiceId) await logChange(invoiceId, 'discount', String(inv.discount_amount || 0), String(amt))
    // Log discount (reason optional) — replaces this invoice's earlier log.
    const logWhy = await writeDiscountLog(invoiceId, clientId, amt, res.data.subtotal, inv.total_amount, discountReason || 'No reason provided')
    applyTotals(invoiceId, res.data, { discount_amount: amt })
    if (logWhy) discountListNotUpdated(logWhy)
    else success(`Discount of ${fmt(amt, inv.currency)} applied`)
    setManualDiscount(''); setDiscountReason('')
    // Keep discount section open so user can see the result
  }

  // ── Auto previous balance ────────────────────────────────────────────────
  async function autoLoadPrevBalance(invoiceId: string, clientId: string) {
    const inv = invoices.find(i => i.id === invoiceId)
    if (!inv) return
    const res = await supabase.from('invoices')
      .select('total_amount,paid_amount,status,currency')
      .eq('client_id', clientId)
      .in('status', ['sent','partial','overdue'])
      .neq('id', invoiceId)
    // Unread is not "nothing pending".
    const why = readFailure(res, "this client's other invoices")
    if (why) { toastError(why, 'The previous balance was not changed. Try again.'); return }
    // Only what is owed in this invoice's own currency: the figure is added at face value.
    const { pending, count, skipped } = previousBalanceFrom(res.data || [], inv.currency)
    const leftOut = skipped ? ` ${skipped} invoice${skipped === 1 ? '' : 's'} in another currency ${skipped === 1 ? 'was' : 'were'} left out.` : ''
    if (pending <= 0) { toastError(`No pending balance found from previous invoices.${leftOut}`); return }
    if (!(await updatePreviousBalance(invoiceId, pending))) return
    success(`Previous balance ${fmt(pending, inv.currency)} added from ${count} invoice${count === 1 ? '' : 's'}.${leftOut}`)
  }

  /** True when the previous balance was saved. */
  async function updatePreviousBalance(invoiceId: string, prevBal: number): Promise<boolean> {
    const before = invoices.find(i => i.id === invoiceId)?.previous_balance || 0
    const res = await saveInvoiceTotals(invoiceId, { previous_balance: prevBal }, forceEditId === invoiceId)
    if (!res.ok || !res.data) {
      toastError(res.error || 'Could not save previous balance')
      resetField(`prevbal-${invoiceId}`)
      return false
    }
    if (forceEditId === invoiceId && prevBal !== before) await logChange(invoiceId, 'previous_balance', String(before), String(prevBal))
    applyTotals(invoiceId, res.data, { previous_balance: prevBal })
    return true
  }

  async function updateDiscount(invoiceId: string, discount: number) {
    const inv = invoices.find(i => i.id === invoiceId)
    if (!inv) return
    const res = await saveInvoiceTotals(invoiceId, { discount_amount: discount }, forceEditId === invoiceId)
    if (!res.ok || !res.data) { toastError(res.error || 'Could not save the discount'); resetField(`disc-${invoiceId}`); return }
    if (discount !== (inv.discount_amount || 0)) {
      const logWhy = await writeDiscountLog(invoiceId, inv.client_id, discount, res.data.subtotal, inv.total_amount)
      if (forceEditId === invoiceId) await logChange(invoiceId, 'discount', String(inv.discount_amount || 0), String(discount))
      if (logWhy) discountListNotUpdated(logWhy)
    }
    applyTotals(invoiceId, res.data, { discount_amount: discount })
  }

  /**
   * Removing the only entry of an invoice takes its discount off, so ask
   * first. One click on a 12px bin used to do it with no question, on a paid
   * invoice too.
   */
  function requestRemoveDiscountLog(d: any) {
    const amount = fmt(d.discount_amount || 0, discountEntryCurrency(d) as Currency)
    const number = d.invoice?.invoice_number
    setConfirmModal({
      title: 'Remove this discount entry?',
      body: number
        ? `${amount} on ${number}. If this is that invoice's only discount entry, the discount comes off the invoice and its total goes up by ${amount}. An invoice that has been sent is not changed from this list.`
        : `${amount}. The invoice of this entry is no longer there, so only the entry is removed.`,
      confirmLabel: 'Remove entry',
      danger: true,
      onConfirm: () => { setConfirmModal(null); void removeDiscountLog(d.id) },
    })
  }

  async function removeDiscountLog(logId: string) {
    if (removingDiscountId) return
    setRemovingDiscountId(logId)
    try {
      // The server changes the invoice first, under the rule for any change to
      // its totals, and removes the entry only after that worked.
      const res = await removeInvoiceDiscountLog(logId)
      if (!res.ok || !res.data) { toastError(res.error || 'Could not remove the entry'); return }
      const { invoiceId, discount, totals } = res.data
      if (totals) applyTotals(invoiceId, totals, { discount_amount: discount })
      setDiscAnalytics(prev => prev.filter((d: any) => d.id !== logId))
      success(totals ? 'Entry removed and the invoice re-totalled' : 'Entry removed')
    } finally {
      setRemovingDiscountId(null)
    }
  }

  // Derive { rate, amountInr, rateSource } for a foreign amount set
  // programmatically (quick-amount buttons, opening the panel). Preserves an
  // existing manual rate when one is supplied.
  function payFx(amountStr: string, currency: Currency, currentRate?: string): { rate: string; amountInr: string; rateSource: RateSource } {
    if (currency === 'INR') return { rate: '1', amountInr: amountStr, rateSource: 'manual' }
    const hasManual = currentRate !== undefined && currentRate !== '' && (parseFloat(currentRate) || 0) > 0
    const r = hasManual ? parseFloat(currentRate as string) : rateMap[currency]
    const rate = r ? String(r) : ''
    const amountInr = amountStr === '' ? '' : String(round2((parseFloat(amountStr) || 0) * (parseFloat(rate) || 0)))
    return { rate, amountInr, rateSource: hasManual ? 'manual' : (r ? 'settings' : 'manual') }
  }

  // Open the pay panel with the payment currency defaulted to the invoice's.
  function openPayPanel(inv: Invoice) {

    const cur = (inv.currency || 'INR') as Currency
    const fx = payFx('', cur)
    setPayForm(p => ({ ...p, amount: '', currency: cur, rate: fx.rate, amountInr: '', rateSource: fx.rateSource }))
    setIsAdvancePayment(false)
    setPanelMode('pay')
  }

  async function handlePayment(invoiceId: string) {
    const inv = invoices.find(i => i.id === invoiceId)
    if (!inv) return
    const foreign = parseFloat(payForm.amount) || 0
    if (foreign <= 0) { toastError('Enter a valid amount'); return }
    setSaving(true)

    // Everything below runs inside try/finally: if the server action rejects
    // (500, stale action id after a redeploy, dropped connection) the button
    // must not stay stuck on "Saving…" with no explanation.
    try {
      // FX captured for this payment.
      const isBase = payForm.currency === 'INR'
      const rate = isBase ? 1 : (parseFloat(payForm.rate) || rateMap[payForm.currency] || 1)
      const amountInr = isBase ? foreign : (parseFloat(payForm.amountInr) || round2(foreign * rate))
      const rateSource = isBase ? 'manual' : payForm.rateSource
      const rateDate = payForm.payment_date

      // Amount applied to the invoice's outstanding balance, in the INVOICE
      // currency. Usually the payment IS in the invoice currency (1:1); for a
      // cross-currency payment we pivot through INR using the invoice's own rate.
      const invRate = (inv.exchange_rate && inv.exchange_rate > 0) ? inv.exchange_rate : (rateMap[inv.currency] || 1)
      const appliedInvoiceCcy = payForm.currency === inv.currency ? foreign : round2(amountInr / (invRate || 1))

      const noteText = [
        isAdvancePayment ? '[ADVANCE PAYMENT]' : null,
        payForm.notes || null,
      ].filter(Boolean).join(' — ') || null

      const newPaid = round2((inv.paid_amount || 0) + appliedInvoiceCcy)  // invoice currency
      const newPaidInr = round2((inv.paid_amount_inr || 0) + amountInr)   // INR base
      const balance = (inv.total_amount || 0) - newPaid
      const newStatus = balance <= 0 ? 'paid' : 'partial'

      // Find the invoice category
      const invoiceCategoryId = cashbookCategories?.find(c => c.name.toLowerCase().includes('invoice'))?.id || null

      // Call server action — records payment + creates cashbook inflow entry atomically
      const res = await recordInvoicePayment({
        invoiceId,
        invoiceNumber:  inv.invoice_number,
        clientId:       inv.client_id || null,
        clientCode:     inv.client?.code || null,
        clientName:     inv.client?.name || null,
        amount:         foreign,
        currency:       payForm.currency,
        amountInr,
        exchangeRate:   rate,
        rateSource,
        rateDate,
        paymentDate:    payForm.payment_date,
        paymentMethod:  payForm.payment_method,
        reference:      payForm.reference || null,
        notes:          noteText,
        bankAccountId:  payForm.bank_account_id || null,
        newPaid,
        newPaidInr,
        newStatus,
        appliedInvoiceCcy: appliedInvoiceCcy,   // delta for atomic server-side increment
        appliedInr:        amountInr,
        categoryId:     invoiceCategoryId,
      })

      if (!res.ok) { toastError(res.error ?? 'Payment failed'); return }

      // Build a synthetic payment object for optimistic UI update
      const pmt: Payment = {
        id: res.data!.paymentId,
        amount: foreign,
        currency: payForm.currency,
        exchange_rate: rate,
        amount_inr: amountInr,
        rate_source: rateSource as any,
        rate_date: rateDate,
        payment_date: payForm.payment_date,
        payment_method: payForm.payment_method,
        reference: payForm.reference || undefined,
        notes: noteText ?? undefined,
        receipt_number: res.data!.receiptNumber,
        bank_account_name: bankAccounts.find(b => b.id === payForm.bank_account_id)?.name ?? null,
      }

      setInvoices(prev => prev.map(i => i.id === invoiceId
        ? { ...i, paid_amount: newPaid, paid_amount_inr: newPaidInr, status: newStatus, payments: [...(i.payments || []), pmt] }
        : i
      ))
      if (res.warning) {
        // Saved on the invoice, but the Cash Book side is not complete. This
        // used to say "added to Cashbook" all the same. Shown as an error and
        // for long enough to read, because someone has to act on it.
        toastError('Payment saved, but check the Cash Book', res.warning, 15000)
      } else {
        const label = isAdvancePayment ? `Advance ${fmt(foreign, payForm.currency)} recorded` : `Payment of ${fmt(foreign, payForm.currency)} recorded — added to Cashbook`
        // Sending the receipt is the next thing that happens after taking money,
        // and it was four steps away: close the panel, find the payment row in
        // the list, hover it, click a small icon. Offer it here instead, while
        // the payment is still the thing on screen. Longer-lived than a plain
        // toast because it now has something to click — the progress bar shows
        // the window.
        success(label, undefined, 9000, {
          label: 'Send receipt',
          onClick: () => setReceiptPayment({ pmt, invoice: inv }),
        })
      }
      setPayForm({ amount: '', currency: (inv.currency || 'INR') as Currency, rate: '', amountInr: '', rateSource: 'settings', payment_date: todayISO(), payment_method: 'bank_transfer', reference: '', notes: '', bank_account_id: defaultBankAccountId })
      setIsAdvancePayment(false)
      setPanelMode('detail')
    } catch (err: any) {
      // The payment MAY have landed server-side before the transport failed, so
      // tell the user to re-check rather than blindly retrying.
      console.error('[handlePayment] failed:', err)
      toastError(
        'Payment failed',
        `${err?.message || 'Could not reach the server'} — not confirmed. Reload and check the invoice before retrying.`,
      )
    } finally {
      setSaving(false)
    }
  }

  function shareOnWhatsApp(inv: Invoice) {
    const text = buildInvoiceShareText({
      invoiceNumber: inv.invoice_number,
      clientName:    inv.client?.name ?? null,
      companyName:   companySettings.company_name || 'Cirqle Works',
      amount:        inv.total_amount,
      currency:      inv.currency,
      dueDate:       inv.due_date,
      showAmounts,
      link:          publicInvoiceUrl((inv as any).public_token),
      template:      companySettings[TEMPLATE_KEYS.invoiceShare],
    })
    window.open(whatsappShareUrl(text, inv.client?.phone ?? null, { country: (inv.client as { country?: string | null } | null)?.country, currency: inv.currency }), '_blank', 'noopener,noreferrer')
  }

  // "Here is where to pay": the company's own bank details (Settings →
  // Payment Details) with this invoice's number and open balance, straight
  // into WhatsApp to the client's number.
  function shareBankDetails(inv: Invoice) {
    const bank = bankDetailsFromSettings(companySettings)
    if (!hasBankDetails(bank)) {
      toastError('No bank details saved', 'Add them in Settings → Company → Payment Details first.')
      return
    }
    const text = buildBankDetailsText({
      bank,
      companyName:   companySettings.company_name || 'Cirqle Works',
      clientName:    inv.client?.name ?? null,
      invoiceNumber: inv.invoice_number,
      amount:        inv.status === 'paid' ? null : balanceDue(inv),
      currency:      inv.currency,
      showAmounts,
      template:      companySettings[TEMPLATE_KEYS.bankDetails],
    })
    window.open(whatsappShareUrl(text, inv.client?.phone ?? null, { country: (inv.client as { country?: string | null } | null)?.country, currency: inv.currency }), '_blank', 'noopener,noreferrer')
  }

  // Phones have room for the toolbar's main actions only; the rest of what the
  // wider toolbar shows moves into its "…" menu there.
  const [isPhone, setIsPhone] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)')
    const sync = () => setIsPhone(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  /** Open Refresh from tasks with every change ticked — untick what to keep as it is. */
  function openRefresh(inv: Invoice) {
    const missed = Array.isArray(missedByInv[inv.id]) ? missedByInv[inv.id] as MissedTask[] : []
    const ch = changesByInv[inv.id] || { update: [], remove: [] }
    setRefreshSel({
      add: new Set(missed.map(t => t.id)),
      update: new Set(ch.update.map(u => u.itemId)),
      remove: new Set(ch.remove.map(r => r.itemId)),
    })
    setRefreshReason('')
    setRefreshFor(inv.id)
  }

  async function applyRefresh(inv: Invoice) {
    setRefreshing(true)
    try {
      const res = await applyInvoiceRefresh(inv.id, {
        add: [...refreshSel.add], update: [...refreshSel.update], remove: [...refreshSel.remove],
      }, refreshReason.trim() || undefined)
      if (!res.ok) { toastError(res.error || 'Could not refresh the invoice'); return }
      const d = res.data!
      const parts = [
        d.added && `${d.added} added`, d.updated && `${d.updated} updated`, d.removed && `${d.removed} removed`,
      ].filter(Boolean)
      success(parts.length ? `Lines ${parts.join(', ')}` : 'Nothing needed changing', `${inv.invoice_number} refreshed`)
      setRefreshFor(null)
      // The refresh brings back the new lines and totals and re-runs the check.
      router.refresh()
    } finally {
      setRefreshing(false)
    }
  }

  async function addMissedTasks(inv: Invoice) {
    const ids = [...missedSel]
    if (!ids.length) return
    setAddingMissed(true)
    try {
      const res = await addTasksToInvoice(inv.id, ids, missedReason.trim() || undefined)
      if (!res.ok) { toastError(res.error || 'Could not add the tasks'); return }
      const n = res.data?.added || 0
      success(`${n} task${n === 1 ? '' : 's'} added to ${inv.invoice_number}`)
      setMissedSel(new Set())
      setMissedReason('')
      // The refresh brings back the new lines and totals, and clears the
      // missed-task cache so the list is fetched again.
      router.refresh()
    } finally {
      setAddingMissed(false)
    }
  }

  async function handleResync(invoiceId: string) {
    const inv = invoices.find(i => i.id === invoiceId)
    if (!inv || inv.status !== 'draft') return
    setSaving(true)
    setResyncingId(invoiceId)
    try {
      const result = await serverResyncInvoiceTasks(inv.id)
      if (!result.ok) throw new Error(result.error)
      const fees = result.data?.feeLines || 0
      const merged = result.data?.merged ?? []
      success(
        `Processed ${result.data?.syncedTasks || 0} tasks`
          + (fees > 0 ? ` and ${fees} package line${fees === 1 ? '' : 's'}` : '') + '.'
          + (merged.length ? ` Moved in the lines from ${merged.join(', ')}, a duplicate draft for the same month.` : ''),
        `Invoice resynced`,
      )
      // Refresh list to pull updated items
      router.refresh()
    } catch (e: any) {
      toastError(e.message || 'Failed to resync invoice')
    } finally {
      setSaving(false)
      setResyncingId(null)
    }
  }

  // Bulk resync: only draft invoices can be resynced (server action enforces it
  // too), so silently skip non-drafts rather than failing the whole batch.
  // Runs sequentially — each resync rewrites line items and package fee lines,
  // and firing them in parallel races the per-invoice package-line upserts.
  async function handleBulkResync() {
    if (selectedForBulk.size === 0) return
    const targets = invoices.filter(i => selectedForBulk.has(i.id) && i.status === 'draft')
    const skipped = selectedForBulk.size - targets.length
    if (!targets.length) {
      toastError('No draft invoices selected. Only drafts can be resynced.')
      return
    }
    setSaving(true)
    setIsUpdatingBulk(true)
    let okCount = 0, taskCount = 0, feeCount = 0
    const failures: string[] = []
    try {
      for (const inv of targets) {
        setResyncingId(inv.id)
        try {
          const result = await serverResyncInvoiceTasks(inv.id)
          if (!result.ok) throw new Error(result.error)
          okCount++
          taskCount += result.data?.syncedTasks || 0
          feeCount += result.data?.feeLines || 0
        } catch (e: any) {
          failures.push(`${inv.invoice_number || inv.id}: ${e.message || 'failed'}`)
        }
      }
      if (okCount > 0) {
        success(
          `Processed ${taskCount} task${taskCount === 1 ? '' : 's'}`
            + (feeCount > 0 ? ` and ${feeCount} package line${feeCount === 1 ? '' : 's'}` : '')
            + (skipped > 0 ? ` · ${skipped} non-draft skipped` : ''),
          `${okCount} invoice${okCount === 1 ? '' : 's'} resynced`,
        )
      }
      if (failures.length) {
        toastError(`${failures.length} invoice${failures.length === 1 ? '' : 's'} failed: ${failures.slice(0, 3).join('; ')}`)
      }
      router.refresh()
    } finally {
      setResyncingId(null)
      setSaving(false)
      setIsUpdatingBulk(false)
    }
  }

  function confirmDelete(invoiceId: string) {
    const inv = invoices.find(i => i.id === invoiceId)
    // Money on it = paid amount or a live Cash Book allocation (a `payments`
    // row alone is left behind when its Cash Book entry is reversed).
    if (inv && ((inv.paid_amount && inv.paid_amount > 0) || hasActiveAllocations(inv))) {
      toastError(`Invoice has recorded payments and cannot be deleted. Cancel it or reverse the payments first.`)
      return
    }
    if (inv && !isEditable(inv.status)) {
      toastError(`This invoice has been sent. Cancel it instead — its number stays used.`)
      return
    }
    setConfirmModal({
      title: 'Delete Invoice',
      body: `Delete ${inv?.invoice_number ?? 'this invoice'}? This cannot be undone and will revert any linked tasks back to "Done".`,
      confirmLabel: 'Delete Invoice',
      danger: true,
      onConfirm: () => deleteInvoice(invoiceId),
    })
  }

  async function deleteInvoice(invoiceId: string) {
    setConfirmModal(null)
    setDeleting(true)
    try {
      const res = await deleteInvoiceAction(invoiceId)
      if (!res.ok) { toastError(res.error || 'Could not delete'); return }
      setInvoices(prev => prev.filter(i => i.id !== invoiceId))
      if (selectedId === invoiceId) setSelectedId(null)
      success('Invoice deleted')
    } finally {
      setDeleting(false)
    }
  }

  // ── Bulk Status Update ─────────────────────────────────────────────────────
  /**
   * Log "reminder sent" on the selected invoices that are still owed.
   *
   * This used to send an outcome the follow-ups table does not accept
   * ("Awaiting response"), never looked at the answers, and then told the
   * user in a browser alert that every follow-up was logged: none was.
   */
  async function handleBulkLogFollowup() {
    if (selectedForBulk.size === 0) return
    const picked = invoices.filter(i => selectedForBulk.has(i.id))
    // A reminder is for money owed: not a draft, a paid or a cancelled invoice.
    const owed = picked.filter(i => outstandingAmount(i) > 0)
    const notOwed = picked.length - owed.length
    if (owed.length === 0) {
      toastError('No reminder logged', 'None of the selected invoices is waiting for payment.')
      return
    }
    setIsUpdatingBulk(true)
    const failed: string[] = []
    const failedIds = new Set<string>()
    let logged = 0
    try {
      for (const inv of owed) {
        let res: { ok: boolean; error?: string }
        try {
          res = await logFollowup({ invoiceId: inv.id, note: 'Bulk reminder sent', outcome: 'sent' })
        } catch (err) {
          res = { ok: false, error: err instanceof Error ? err.message : 'the request failed' }
        }
        if (res.ok) logged++
        else { failedIds.add(inv.id); failed.push(`${inv.invoice_number}: ${res.error || 'not saved'}`) }
      }
      const skippedNote = notOwed ? ` ${notOwed} not waiting for payment ${notOwed === 1 ? 'was' : 'were'} left out.` : ''
      if (failed.length) {
        toastError(
          `Reminder logged on ${logged} of ${owed.length} invoice${owed.length === 1 ? '' : 's'}.${skippedNote}`,
          failed.slice(0, 5).join(' · '),
        )
        // Keep the ones that failed selected, so they can be tried again.
        setSelectedForBulk(failedIds)
      } else {
        success(`Reminder logged on ${logged} invoice${logged === 1 ? '' : 's'}.${skippedNote}`)
        setSelectedForBulk(new Set())
      }
    } finally {
      setIsUpdatingBulk(false)
    }
  }

  async function handleBulkStatusUpdate(newStatus: string) {
    if (selectedForBulk.size === 0) return
    setIsUpdatingBulk(true)
    try {
      // The server checks each invoice (Mark Reviewed: drafts only; Mark Sent:
      // draft/reviewed; Cancel: nothing paid or allocated) and skips the rest.
      const res = await setInvoicesStatus(Array.from(selectedForBulk), newStatus)
      if (!res.ok || !res.data) { toastError(res.error || 'Bulk update failed'); return }
      const { updated, skipped } = res.data
      const byId = new Map(updated.map(u => [u.id, u]))
      setInvoices(prev => prev.map(i => {
        const u = byId.get(i.id)
        return u ? { ...i, status: u.status, due_date: u.due_date ?? i.due_date } : i
      }))
      setSelectedForBulk(new Set())
      const msg = `Updated ${updated.length} invoice(s) to ${getStatusLabel(newStatus)}`
      if (skipped.length) {
        toastError(`${msg}; ${skipped.length} skipped`, skipped.slice(0, 5).map(s => `${s.invoice_number}: ${s.reason}`).join(' · '))
      } else {
        success(msg)
      }
    } finally {
      setIsUpdatingBulk(false)
    }
  }

  function toggleBulkSelection(e: React.MouseEvent, id: string) {
    e.stopPropagation()
    setSelectedForBulk(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Cancel reuses the same status-update path as Mark Reviewed/Mark Sent above
  // (handleBulkStatusUpdate already handles the due-date + linked-task-status
  // side effects per status) — just a new target status, not a new mechanism.
  function handleBulkCancel() {
    setConfirmModal({
      title: 'Cancel invoices',
      body: `Cancel ${selectedForBulk.size} selected invoice(s)? Invoices with payments are skipped. Their tasks go back to "Done" and can be billed again.`,
      confirmLabel: 'Cancel invoices',
      danger: true,
      onConfirm: () => { setConfirmModal(null); void handleBulkStatusUpdate('cancelled') },
    })
  }

  // Export the CURRENT SELECTION as a CSV (distinct from the existing
  // statement exporter, which exports a date-range/single-client ledger —
  // this is just "what I've got selected right now").
  function exportSelectedCSV() {
    if (selectedForBulk.size === 0) return
    // Built by the shared writer: a client name that starts with "=" is text
    // in the file, not a formula the spreadsheet runs.
    const csv = selectedInvoicesCsv(invoices.filter(i => selectedForBulk.has(i.id)))
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', `invoices_export_${todayISO()}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  // Generate an all-time statement for each DISTINCT client among the
  // current selection — reuses printStatement(overrideClientId) (the exact
  // same generator the single-client "Generate Statement" modal uses) rather
  // than building a second statement renderer. One print tab per client.
  // Hands off to the Statements page rather than generating here. A statement
  // is a running ledger — it needs the client's FULL history for its opening
  // balance, which this page deliberately no longer loads. With one client in
  // the selection it opens pre-selected; with several, it opens on the picker.
  function generateStatementsForSelected() {
    if (selectedForBulk.size === 0) return
    const clientIds = [...new Set(invoices.filter(i => selectedForBulk.has(i.id)).map(i => i.client_id).filter(Boolean))] as string[]
    router.push(clientIds.length === 1
      ? `/dashboard/statements?client=${clientIds[0]}`
      : '/dashboard/statements')
  }

  function toggleSelectAllBulk() {
    const visibleIds = filtered.map(i => i.id)
    setSelectedForBulk(prev => {
      const allSelected = visibleIds.length > 0 && visibleIds.every(id => prev.has(id))
      const next = new Set(prev)
      if (allSelected) {
        visibleIds.forEach(id => next.delete(id))
      } else {
        visibleIds.forEach(id => next.add(id))
      }
      return next
    })
  }

  // Keep ref in sync so Cmd+S can call it
  const createManualInvoice = useCallback(async function createManualInvoiceImpl() {
    if (!newForm.client_id) { toastError('Select a client'); return }
    // Block non-INR invoices when no Settings rate exists — otherwise the rate is
    // silently snapshotted as 1.0, making total_amount_inr and realised FX wrong.
    if (newForm.currency !== 'INR' && !(rateMap[newForm.currency] > 0)) {
      toastError(`No exchange rate for ${newForm.currency}. Add it in Settings → Exchange Rates before invoicing in ${newForm.currency}.`)
      return
    }
    // A row with a price and no description used to be dropped without a
    // word, so the invoice was created for less than the form's total.
    const refusal = manualInvoiceRefusal(newForm.items)
    if (refusal) { toastError(refusal); return }
    setSaving(true)
    try {
      const client = clients.find(c => c.id === newForm.client_id)
      const clientCode = client?.code || 'CLI'
      const invoiceDate = new Date(newForm.issue_date)
      const { invoiceNumber: invNum, sequenceMonth } =
        await generateInvoiceNumber(supabase, invoiceDate, clientCode)

      const validItems = newForm.items.filter(it => it.description.trim())
      const subtotal = validItems.reduce((s, it) => s + (it.total || 0), 0)

      // Base insert with columns that always exist
      const { data: inv, error } = await supabase.from('invoices').insert({
        invoice_number: invNum, client_id: newForm.client_id, status: 'draft',
        issue_date: newForm.issue_date,
        due_date: newForm.due_date || addDaysISO(newForm.issue_date || todayISO(), 30),
        currency: newForm.currency, total_amount: subtotal, paid_amount: 0,
        notes: newForm.notes || null,
      }).select('*, client:clients(id,name,code,phone,email)').single()

      if (error || !inv) { toastError(error?.message || 'The invoice was not created'); return }

      // From here on the invoice exists. A later step that fails takes it out
      // again and leaves the form as typed. These steps used to go unchecked:
      // lines that did not save left a ₹0 invoice and the message "Invoice
      // created", and a failed read-back put an empty row into the list, which
      // took the whole page down.
      const undo = async (what: string, why: string) => {
        const del = await deleteInvoiceAction(inv.id)
        if (del.ok) {
          toastError(`The invoice was not created: ${what}`, `${why} Nothing was kept and your form is still here. Try again.`)
        } else {
          toastError(
            `The invoice was not completed: ${what}`,
            `${why} An unfinished draft ${invNum} was left behind (${del.error || 'it could not be removed'}). Reload the page and delete it. Your form is still here.`,
          )
        }
      }

      const extRes = await supabase.from('invoices').update({
        subtotal, tax_rate: 0, tax_amount: 0, discount_amount: 0, previous_balance: 0,
        invoice_sequence_month: sequenceMonth,
        exchange_rate: creationRate(newForm.currency), paid_amount_inr: 0,
      }).eq('id', inv.id).select('id')
      if (extRes.error || !extRes.data?.length) {
        await undo('its details could not be saved.', extRes.error?.message || 'The update was refused.')
        return
      }

      if (validItems.length) {
        const linesRes = await supabase.from('invoice_items').insert(
          validItems.map((it, idx) => ({
            invoice_id: inv.id, description: it.description, service_id: it.service_id || null,
            quantity: it.quantity, unit_price: it.unit_price, total: it.total,
            currency: newForm.currency, display_order: idx,
          }))
        ).select('id')
        if (linesRes.error || (linesRes.data?.length ?? 0) !== validItems.length) {
          await undo('its lines could not be saved.', linesRes.error?.message || 'The lines were refused.')
          return
        }
      }
      // Subtotal / total from the rows actually saved — never left at 0.
      const totalsRes = await saveInvoiceTotals(inv.id)
      const { data: full } = await supabase.from('invoices')
        .select('*, client:clients(id,name,code), items:invoice_items(*, service:services(id,name)), payments(*)')
        .eq('id', inv.id).single()

      // No read-back: show the row the insert returned. Its lines are not on
      // it, so the detail panel loads them the way it does for any invoice.
      setInvoices(prev => [(full ?? { ...inv, subtotal, total_amount: subtotal }) as any, ...prev])
      if (!totalsRes.ok) {
        toastError(
          `Invoice ${invNum} was created, but its total could not be confirmed`,
          `${totalsRes.error || 'The re-total failed.'} Do not create it again. Use "Reload invoice" and check the total.`,
        )
      }
      setSelectedId(inv.id)
      setPanelMode('detail')
      setNewForm({ client_id: '', currency: 'INR', issue_date: todayISO(), due_date: '', notes: '', items: [{ description: '', quantity: 1, unit_price: 0, total: 0, service_id: '' }] })
      success('Invoice created')
    } finally {
      setSaving(false)
    }
  }, [newForm, clients, invoices, services, saving, toastError, success, supabase, setInvoices, setPanelMode, setNewForm, setSaving])

  useEffect(() => { createManualInvoiceRef.current = createManualInvoice }, [createManualInvoice])

  // ── Generate invoice from date range ──────────────────────────────────────
  async function fetchGenTasks() {
    if (!genForm.client_id) { toastError('Select a client'); return }
    setGenLoading(true); setGenTasks([]); setGenSelectedIds(new Set()); setGenNote(null)
    const from = genForm.mode === 'day' ? genForm.specific_date : genForm.date_from
    const to   = genForm.mode === 'day' ? genForm.specific_date : genForm.date_to

    // Fetch done AND invoiced tasks in range (so we can warn about already-invoiced ones)
    // Prices come from the priced view (lib/supabase/priced).
    const { data: rawTasks, error: tasksErr } = await viaPriced(src => supabase
      .from(src.tasks)
      .select('id, title, task_date, billing_amount, billing_amount_inr, currency, status, quantity, service:services!service_id(name)')
      .eq('client_id', genForm.client_id)
      // Waived work is delivered and paid for internally, but never charged —
      // see lib/tasks/billable.ts. `not.is.false` keeps the pre-flag rows.
      .not('is_billable', 'is', false)
      // Same filters as Batch Generate and Find missed tasks: no trashed
      // tasks, and no package tasks (the package fee line already bills them).
      .is('deleted_at', null)
      .is('package_id', null)
      .in('status', ['done', 'invoiced'])
      .gte('task_date', from)
      .lte('task_date', to)
      .order('task_date'))

    // A failed read and "nothing found" used to end the same way: the list
    // stayed empty under the hint to click Fetch, with no word either way.
    if (tasksErr) {
      setGenNote({ failed: true, text: `Could not load this client's tasks: ${tasksErr.message || 'the read failed'}. This does not mean there are none. Try again.` })
      setGenLoading(false)
      return
    }
    if (!rawTasks?.length) {
      setGenNote({ failed: false, text: from === to
        ? `No finished tasks for this client on ${fmtDate(from)}.`
        : `No finished tasks for this client between ${fmtDate(from)} and ${fmtDate(to)}.` })
      setGenTasks([]); setGenLoading(false)
      return
    }

    // Which tasks are already billed — asked of the server, not of this
    // browser's RLS client, which can only see invoices the signed-in user may
    // read and so reported a clean bill of health for a conflict it could not
    // see. tasksAlreadyBilled drops cancelled invoices, so every entry below
    // is a real conflict. A failed check stops the list rather than offering
    // tasks whose billing status is unknown.
    const taskIds = rawTasks.map((t: any) => t.id)
    const billedRes = await tasksAlreadyBilled(taskIds)
    if (!billedRes.ok) {
      toastError(billedRes.error || 'Could not check which tasks are already billed')
      setGenNote({ failed: true, text: 'Could not check which of the tasks are already billed, so none is listed. Try again.' })
      setGenLoading(false)
      return
    }
    const billed = billedRes.data || {}

    const enriched = rawTasks.map((t: any) => ({
      ...t,
      existing_invoices: genConflictsOf(billed[t.id]),
    }))

    setGenTasks(enriched)
    // Auto-select only tasks on no live invoice. The conflicted ones cannot be
    // ticked at all — see the task list in renderGeneratePanel.
    setGenSelectedIds(new Set(enriched.filter((t: any) => !t.existing_invoices.length).map((t: any) => t.id)))
    setGenLoading(false)
  }

  async function createFromGenTasks() {
    const selected = genTasks.filter(t => genSelectedIds.has(t.id))
    // One invoice, one currency: lines are added up as they stand, so a rupee
    // task ticked beside dollar tasks went onto the dollar invoice as dollars.
    const refusal = generateSelectionRefusal(selected)
    if (refusal) { toastError(refusal); return }
    setSaving(true)
    try {
      // Ask again immediately before writing. The fetched list can be minutes
      // old, and the month-end sync, another window or a colleague can have
      // billed one of these tasks since — the window that let INV-2611-061A
      // repeat lines that were already on INV-2611-061-2 and -3. Nothing is
      // created unless every selected task is still unbilled.
      const recheck = await tasksAlreadyBilled(selected.map(t => t.id))
      if (!recheck.ok) { toastError(recheck.error || 'Could not check which tasks are already billed'); return }
      const nowBilled = recheck.data || {}
      const clash = selected.filter(t => (nowBilled[t.id] || []).length > 0)
      if (clash.length) {
        const rechecked = new Set(selected.map(t => t.id))
        setGenTasks(prev => prev.map(t => rechecked.has(t.id)
          ? { ...t, existing_invoices: genConflictsOf(nowBilled[t.id]) }
          : t))
        setGenSelectedIds(prev => {
          const n = new Set(prev)
          clash.forEach(t => n.delete(t.id))
          return n
        })
        const where = [...new Set(clash.flatMap(t => (nowBilled[t.id] || []).map(b => b.invoice_number)))]
        toastError(`${clash.length} task${clash.length !== 1 ? 's are' : ' is'} already on ${where.join(', ')} — unticked, nothing was created. Open that invoice and use Refresh instead.`)
        return
      }

      const client = clients.find(c => c.id === genForm.client_id)
      const clientCode = client?.code || 'CLI'

      // Billing month = the EARLIEST selected task's own task_date, month-truncated
      // — same convention buildBillingPeriod/the task-done trigger use everywhere
      // else. Previously this used the raw (unstruncated) date-range `from` filter
      // value as billing_period_start, which could land on any day of the month
      // and never match the month-truncated value the trigger writes — silently
      // producing a SECOND draft for a month that already had one.
      const earliestDate = selected.reduce((min, t) => (t.task_date && t.task_date < min ? t.task_date : min), selected[0].task_date || todayISO())
      const taskMonth = earliestDate.slice(0, 7)
      const billingPeriod = buildBillingPeriod(taskMonth)
      const invoiceDate = getInvoiceDateForTaskMonth(taskMonth)

      // Customer invoices bill in the task's OWN currency, so line amounts come
      // from billing_amount (foreign), NOT billing_amount_inr (the internal INR
      // base used only for contributions/payroll/analytics). Fallback keeps
      // legacy rows that only have the INR column working.
      const taskAmt = (t: any) => t.billing_amount ?? t.billing_amount_inr ?? 0
      // Invoice currency follows the tasks (line amounts are in each task's OWN
      // currency via billing_amount), not client.default_currency — which can be
      // unset/stale and would mislabel foreign amounts (e.g. AED) as ₹.
      const invCurrency = selected.find(t => t.currency)?.currency || client?.default_currency || 'INR'

      // One draft per client per billing month — check for an existing draft
      // covering this exact month before creating a new invoice, so re-running
      // Generate for a month that already has an open draft appends to it
      // instead of opening a duplicate.
      // Read as a list: a month can hold a draft per currency, and asking for
      // "the one" draft then failed, which was taken for "no draft" and opened
      // another. A failed read stops here for the same reason.
      const draftsRes = await supabase
        .from('invoices')
        .select('id, invoice_number, discount_amount, tax_amount, previous_balance, currency')
        .eq('client_id', genForm.client_id)
        .eq('status', 'draft')
        .eq('billing_period_start', billingPeriod.billing_period_start)
        .order('created_at', { ascending: true })
      if (draftsRes.error) {
        toastError('Nothing was created', `Could not check for an existing draft of this month (${draftsRes.error.message}). Try again.`)
        return
      }
      const existingDraft = (draftsRes.data || []).find(d => d.currency === invCurrency) ?? null

      let invId: string
      let invNum = ''
      let orderOffset = 0

      if (existingDraft) {
        invId = existingDraft.id
        invNum = existingDraft.invoice_number
        const { count } = await supabase.from('invoice_items').select('id', { count: 'exact', head: true }).eq('invoice_id', invId)
        orderOffset = count || 0
      } else {
        const { invoiceNumber, sequenceMonth } = await generateInvoiceNumber(supabase, invoiceDate, clientCode)
        invNum = invoiceNumber
        const { data: created, error } = await supabase.from('invoices').insert({
          invoice_number: invNum, client_id: genForm.client_id, status: 'draft',
          issue_date: formatLocalDate(invoiceDate),
          total_amount: 0, paid_amount: 0,
          currency: invCurrency,
        }).select('id').single()

        if (error || !created) { toastError(error?.message || 'Failed to create invoice'); return }
        invId = created.id

        // Without its billing month the draft is not found again by the next
        // run for that month, which then opens a second one. So an unsaved
        // period takes the new invoice out again, as Generate in bulk does.
        const periodRes = await supabase.from('invoices').update({
          billing_period_start: billingPeriod.billing_period_start,
          billing_period_end: billingPeriod.billing_period_end,
          tax_rate: 0, tax_amount: 0, discount_amount: 0, previous_balance: 0,
          invoice_sequence_month: sequenceMonth,
          exchange_rate: creationRate(invCurrency), paid_amount_inr: 0,
        }).eq('id', invId).select('id')
        if (periodRes.error || !periodRes.data?.length) {
          const del = await deleteInvoiceAction(invId)
          toastError(
            'Nothing was created',
            `The new invoice's billing month could not be saved (${periodRes.error?.message || 'the update was refused'}).`
              + (del.ok ? '' : ` An unfinished draft ${invNum} was left behind: reload the page and delete it.`),
          )
          return
        }
      }

      const { error: itemsErr } = await supabase.from('invoice_items').insert(
        selected.map((t, idx) => {
          const qty = Number(t.quantity ?? 1)
          const total = taskAmt(t)
          const unit_price = total ? (total / qty) : 0
          return {
            invoice_id: invId, task_id: t.id,
            description: t.title, quantity: qty,
            unit_price: unit_price, total: total,
            currency: t.currency || 'INR', display_order: orderOffset + idx,
          }
        })
      )
      if (itemsErr) {
        // Never leave a freshly created invoice empty — it blocks the month
        // for the next attempt without billing anything.
        const del = existingDraft ? null : await deleteInvoiceAction(invId)
        toastError(
          `Could not add the tasks: ${itemsErr.message}`,
          del && !del.ok ? `An empty draft ${invNum} was left behind: reload the page and delete it.` : 'Nothing was created.',
        )
        return
      }

      // Recompute totals from the actual rows now on the invoice (correct whether
      // this was a fresh invoice or an existing draft we just appended to).
      const totalsRes = await saveInvoiceTotals(invId)

      const { data: full } = await supabase.from('invoices')
        .select('*, client:clients(id,name,code,phone,email,address), items:invoice_items(*, task:tasks(id,title,task_date,status,currency,service:services!service_id(id,name)), service:services(id,name)), payments(*)')
        .eq('id', invId).single()

      const done = existingDraft
        ? `${selected.length} item${selected.length !== 1 ? 's' : ''} added to existing draft ${invNum}`
        : `Invoice ${invNum} created with ${selected.length} item${selected.length !== 1 ? 's' : ''}`
      // The tasks are on the invoice now, whatever happens below: the list is
      // cleared so they are not created a second time.
      setGenTasks([]); setGenSelectedIds(new Set()); setGenNote(null)
      if (!full) {
        // An empty row put into the list here took the whole page down.
        toastError(`${done}, but it could not be shown`, 'Do not create it again. Reload the page to see it.')
        return
      }
      const fullInv = full as any
      // Merged onto the row already in the list, so what it had loaded and
      // this read does not carry (its Cash Book links) is kept.
      setInvoices(prev => existingDraft
        ? prev.map(i => i.id === invId ? { ...i, ...fullInv } : i)
        : [fullInv, ...prev])
      setSelectedId(invId); setPanelMode('detail')
      if (!totalsRes.ok) {
        toastError(`${done}, but the invoice total could not be updated`, `${totalsRes.error || 'The re-total failed.'} Use "Reload invoice" and check the total before sending it.`)
      } else {
        success(done)
      }
    } finally {
      setSaving(false)
    }
  }

  // ── Batch historical invoice generation ──────────────────────────────────
  async function fetchBatchGroups() {
    setBatchLoading(true); setBatchGroups([]); setBatchSelected(new Set()); setBatchDone(0); setBatchExpandedKey(null)

    // Probe whether soft-delete column exists so we can exclude trashed tasks
    const probe = await supabase.from('tasks').select('deleted_at').limit(0)
    const hasSoftDelete = !probe.error

    // Fetch ALL done tasks with pagination — Supabase caps each response at 1000 rows,
    // so we page with .range() in 1000-row chunks until we get a partial page.
    const PAGE = 1000
    const doneTasks: any[] = []
    // Prices come from the priced view; probe it once (lib/supabase/priced).
    const { error: viewMissing } = await supabase.from('tasks_priced').select('id').limit(1)
    const pricedTasks = isMissingPricedSource(viewMissing) ? 'tasks' as const : 'tasks_priced' as const
    for (let page = 0; page < 50; page++) {
      let q = supabase
        .from(pricedTasks)
        .select('id, title, task_date, billing_amount, billing_amount_inr, currency, client_id, client:clients(id, name, code, default_currency)')
        .eq('status', 'done')
        .not('is_billable', 'is', false)      // waived work never reaches an invoice
        // A package task is paid for by its package FEE line, which carries no
        // task_id — so the "already invoiced" check below, which matches on
        // invoice_items.task_id, cannot see it and reported the work as
        // unbilled. This screen then offered to invoice it a second time:
        // Elara Luxe Perfume showed 4 July and 11 August tasks, every one of
        // them already covered by "Social Media Management · 13 included" on a
        // SENT invoice. Generating those would have billed the client twice.
        //
        // Over-allowance tasks are unaffected: they get their own invoice line
        // with a task_id, so the existing check already excludes them.
        .is('package_id', null)
        .order('task_date')
        .range(page * PAGE, (page + 1) * PAGE - 1)
      if (hasSoftDelete) q = q.is('deleted_at', null)
      const { data, error } = await q
      if (error || !data) break
      doneTasks.push(...data)
      if (data.length < PAGE) break   // last page reached
    }
    // Draft (trial) clients' work is never batch-invoiced — the trial isn't
    // billable until someone approves the client on the Clients page.
    if (draftClientIds.length) {
      const drafts = new Set(draftClientIds)
      for (let i = doneTasks.length - 1; i >= 0; i--) {
        if (doneTasks[i].client_id && drafts.has(doneTasks[i].client_id)) doneTasks.splice(i, 1)
      }
    }
    if (!doneTasks.length) { setBatchLoading(false); return }

    // Which ones are already billed — asked of the server rather than of this
    // browser's RLS client, which sees only the invoices the signed-in user may
    // read and so called a task unbilled when the conflict sat on an invoice
    // outside their visibility. Offering such a task here bills it twice.
    const taskIds = doneTasks.map((t: any) => t.id)
    const CHUNK = 500
    const invoicedTaskIds = new Set<string>()
    for (let i = 0; i < taskIds.length; i += CHUNK) {
      const res = await tasksAlreadyBilled(taskIds.slice(i, i + CHUNK))
      if (!res.ok) {
        toastError(res.error || 'Could not check which tasks are already billed')
        setBatchLoading(false)
        return
      }
      for (const id of Object.keys(res.data || {})) invoicedTaskIds.add(id)
    }

    // Filter to only un-invoiced tasks
    const uninvoiced = doneTasks.filter((t: any) => !invoicedTaskIds.has(t.id))

    // Group by client + month — store full task objects for preview
    type BatchGroup = typeof batchGroups[0]
    const groupMap: Record<string, BatchGroup & { tasks: NonNullable<BatchGroup['tasks']> }> = {}
    uninvoiced.forEach((t: any) => {
      const clientId = t.client_id || t.client?.id
      // Internal work (client_id NULL) is Cirqle's own — it must never be
      // swept into an invoice. Without this guard these tasks would group
      // under an undefined client and generate a client-less invoice.
      if (!clientId) return
      const clientName = t.client?.name || 'Unknown'
      const clientCode = t.client?.code || 'CLI'
      const month = t.task_date ? t.task_date.slice(0, 7) : 'unknown'
      // Currency belongs in the key. A client with work in two currencies —
      // Elara Luxe Perfume bills AED but carries INR tasks too — was grouped
      // into ONE row whose total added AED and INR together and labelled the
      // result with whichever currency happened to arrive first. That number
      // meant nothing. Splitting by currency makes each group's total real,
      // and each becomes its own invoice, which is the only way to issue it.
      const taskCurrency = t.currency || t.client?.default_currency || 'INR'
      const key = `${clientId}__${month}__${taskCurrency}`
      if (!groupMap[key]) {
        groupMap[key] = {
          key, client_id: clientId, client_name: clientName,
          client_code: clientCode, month, taskCount: 0, total: 0,
          // Invoice currency MUST match the currency the line amounts are in.
          // Amounts come from each task's billing_amount (its OWN currency), so
          // the invoice currency is driven by the task — NOT client.default_currency,
          // which can be unset/stale and would mislabel e.g. AED amounts as ₹.
          currency: taskCurrency,
          taskIds: [], default_currency: t.client?.default_currency,
          tasks: [],
        }
      }
      groupMap[key].taskCount++
      // Bill in the task's own currency: use billing_amount (foreign), not the
      // internal INR base. Fallback keeps legacy INR-only rows working.
      const amt = t.billing_amount ?? t.billing_amount_inr ?? 0
      groupMap[key].total += amt
      groupMap[key].taskIds.push(t.id)
      groupMap[key].tasks.push({
        id: t.id, title: t.title,
        task_date: t.task_date, billing_amount_inr: amt,
        currency: t.currency || 'INR',
      })
    })

    const groups = Object.values(groupMap).sort((a, b) => {
      if (a.client_name < b.client_name) return -1
      if (a.client_name > b.client_name) return 1
      return a.month < b.month ? -1 : 1
    })

    // Fetch unbilled outflow expenses for all client IDs that appear in groups
    const uniqueClientIds = [...new Set(groups.map(g => g.client_id))]
    const { data: allExpEntries } = await supabase
      .from('cashbook_entries')
      .select('id, client_id, entry_date, description, amount_inr')
      .in('client_id', uniqueClientIds)
      .eq('type', 'outflow')
      .is('deleted_at', null)
      // Ad top-ups are wallet funding, billed as actual spend — never rebilled.
      .is('ad_account_id', null)
    const expEntriesRaw = (allExpEntries || []) as { id: string; client_id: string; entry_date: string; description: string | null; amount_inr: number }[]
    // Find already-billed entries
    const { data: billedExpItems } = expEntriesRaw.length
      ? await supabase.from('invoice_expense_items').select('cashbook_entry_id, invoice:invoices(status)').in('cashbook_entry_id', expEntriesRaw.map(e => e.id))
      : { data: [] }
    const billedExpIds = new Set((billedExpItems || []).filter((b: any) => b.invoice?.status !== 'cancelled').map((b: any) => b.cashbook_entry_id))
    // Attach expenses to matching groups
    for (const g of groups) {
      const [yr, mo] = g.month.split('-').map(Number)
      const monthStart = g.month + '-01'
      const monthEnd = formatLocalDate(new Date(yr, mo, 0))
      g.expenses = expEntriesRaw.filter(e =>
        e.client_id === g.client_id &&
        !billedExpIds.has(e.id) &&
        e.entry_date >= monthStart &&
        e.entry_date <= monthEnd
      )
    }

    // Does an invoice already cover this client's month? Until now only an
    // open DRAFT counted, so a month whose invoice had been sent got a SECOND
    // invoice — which for a client who pays whenever they like is the ordinary
    // case. With this the group adds its tasks to the invoice that exists.
    const covering = await invoicesCoveringMonths(groups.map(g => ({ client_id: g.client_id, month: g.month })))
    if (covering.ok) {
      for (const g of groups) g.covering = covering.data?.[`${g.client_id}__${g.month}`]
    } else {
      // Not fatal — without it every group simply behaves as it always did.
      toastError(covering.error || 'Could not check for invoices already covering these months')
    }

    setBatchGroups(groups)
    setBatchSelected(new Set(groups.map(g => g.key)))
    setBatchLoading(false)
  }

  /**
   * Will this group's tasks go onto an invoice the client already has? The rule
   * itself lives in lib/invoices/covering so the server action and this screen
   * cannot disagree about it.
   */
  function batchAddsToExisting(g: { covering?: CoveringInvoice; currency: string }): CoveringInvoice | undefined {
    return addsToExisting(g.covering, g.currency)
  }

  async function runBatchGenerate() {
    const toGenerate = batchGroups.filter(g => batchSelected.has(g.key))
    if (!toGenerate.length) { toastError('No groups selected'); return }

    const reason = batchReason.trim()
    if (!reason && toGenerate.some(g => batchAddsToExisting(g)?.needsReason)) {
      toastError('Give a reason — it goes to the edit history of every invoice this changes.')
      return
    }

    setBatchGenerating(true); setBatchDone(0)
    let doneCount = 0; let errorCount = 0
    let createdCount = 0; let updatedCount = 0; let addedLines = 0; let expensesLeft = 0

    for (const group of toGenerate) {
      try {
        const invCurrency = group.currency || 'INR'
        const billingPeriod = buildBillingPeriod(group.month)

        // An invoice already covers this month and can still take lines: add
        // them to it rather than opening a second invoice for the same month.
        // addTasksToInvoice is the duplicate-safe path — it re-checks every
        // task with service-role reach and logs the reason to the invoice's
        // edit history — so nothing here writes invoice_items itself.
        const cover = batchAddsToExisting(group)
        if (cover) {
          const res = await addTasksToInvoice(cover.id, group.taskIds, cover.needsReason ? reason : undefined)
          if (!res.ok) { errorCount++; continue }
          // Expenses are deliberately NOT swept onto an invoice the client is
          // already holding: that is a separate charge needing its own look.
          // The group row says so, and they stay on the next scan.
          expensesLeft += (group.expenses || []).length
          addedLines += res.data?.added || 0
          updatedCount++
          doneCount++
          setBatchDone(doneCount)
          continue
        }

        // One draft per client per billing month — check for an existing draft
        // covering this exact month before creating a new invoice (mirrors the
        // same rule the task-done trigger already follows), so re-running Batch
        // Generate never opens a second invoice for a month that already has
        // an open draft.
        const { data: existingDraft } = await supabase
          .from('invoices')
          .select('id, discount_amount, tax_amount, previous_balance, currency')
          .eq('client_id', group.client_id)
          .eq('status', 'draft')
          .eq('billing_period_start', billingPeriod.billing_period_start)
          .maybeSingle()

        let invId: string
        let orderOffset = 0

        if (existingDraft && existingDraft.currency === invCurrency) {
          invId = existingDraft.id
          const { count } = await supabase.from('invoice_items').select('id', { count: 'exact', head: true }).eq('invoice_id', invId)
          orderOffset = count || 0
        } else {
          // Use proper billing cycle: tasks in Aug → invoice issued Sep 1
          const invoiceDate = getInvoiceDateForTaskMonth(group.month)
          const { invoiceNumber: invNum, sequenceMonth } =
            await generateInvoiceNumber(supabase, invoiceDate, group.client_code)

          const issueDateStr = formatLocalDate(invoiceDate)
          const dueDateObj = new Date(invoiceDate); dueDateObj.setDate(dueDateObj.getDate() + 30)
          const dueDateStr = formatLocalDate(dueDateObj)
          const { data: created, error } = await supabase.from('invoices').insert({
            invoice_number: invNum,
            client_id: group.client_id,
            status: 'draft',
            issue_date: issueDateStr,
            due_date: dueDateStr,
            total_amount: 0,
            paid_amount: 0,
            currency: invCurrency,
          }).select('id').single()

          if (error || !created) { errorCount++; continue }
          invId = created.id

          const { error: periodErr } = await supabase.from('invoices').update({
            billing_period_start: billingPeriod.billing_period_start,
            billing_period_end: billingPeriod.billing_period_end,
            invoice_sequence_month: sequenceMonth,
            tax_rate: 0, tax_amount: 0, discount_amount: 0, previous_balance: 0,
            exchange_rate: creationRate(invCurrency), paid_amount_inr: 0,
          }).eq('id', invId)
          if (periodErr) {
            await supabase.from('invoices').delete().eq('id', invId)
            throw periodErr
          }
        }

        // Fetch task details for items. A failed read or insert used to be
        // ignored, leaving a ₹0 invoice with no lines and no billing period
        // (Sea Star Supermarket INV-2610-015) — now it fails the group and
        // removes the invoice it just created.
        const createdHere = !(existingDraft && existingDraft.currency === invCurrency)
        const { data: taskDetails, error: taskErr } = await viaPriced(src => supabase
          .from(src.tasks)
          .select('id, title, billing_amount, billing_amount_inr, currency, quantity')
          .in('id', group.taskIds))
        if (taskErr || !taskDetails?.length) {
          if (createdHere) await supabase.from('invoices').delete().eq('id', invId)
          throw taskErr ?? new Error('No tasks found for this group')
        }

        {
          const { error: itemsErr } = await supabase.from('invoice_items').insert(
            taskDetails.map((t: any, idx: number) => {
              const qty = Number(t.quantity ?? 1)
              const amt = t.billing_amount ?? t.billing_amount_inr ?? 0
              const unit_price = amt ? (amt / qty) : 0
              return {
                invoice_id: invId, task_id: t.id,
                description: t.title, quantity: qty,
                unit_price: unit_price, total: amt,
                currency: t.currency || 'INR', display_order: orderOffset + idx,
              }
            })
          )
          if (itemsErr) {
            if (createdHere) await supabase.from('invoices').delete().eq('id', invId)
            throw itemsErr
          }
        }
        // Auto-add unbilled client expense outflows for the same task month
        const [taskYr, taskMo] = group.month.split('-').map(Number)
        const monthStart = group.month + '-01'
        const monthEnd = lastDayOfMonthISO(taskYr, taskMo)
        const { data: expEntries } = await supabase
          .from('cashbook_entries')
          .select('id, amount_inr, description, currency, amount, markup_type, markup_value')
          .eq('client_id', group.client_id)
          .eq('type', 'outflow')
          .is('deleted_at', null)
          .is('ad_account_id', null) // ad top-ups are billed as actual spend
          .gte('entry_date', monthStart)
          .lte('entry_date', monthEnd)
        if (expEntries?.length) {
          const { data: alreadyBilled } = await supabase
            .from('invoice_expense_items')
            .select('cashbook_entry_id, invoice:invoices(status)')
            .in('cashbook_entry_id', expEntries.map((e: any) => e.id))
          const billedIds = new Set(
            (alreadyBilled || []).filter((b: any) => b.invoice?.status !== 'cancelled').map((b: any) => b.cashbook_entry_id)
          )
          const toAddExp = expEntries.filter((e: any) => !billedIds.has(e.id))
          if (toAddExp.length) {
            const invCur = invCurrency
            const invRate = creationRate(invCur)
            const expRows = toAddExp.map((e: any) => {
              const amtInInvCur = invCur === 'INR' ? e.amount_inr : round2(e.amount_inr / (invRate || 1))
              // The cushion chosen on the entry. A flat one is in the entry's
              // currency, so it is converted alongside the cost it sits on.
              const type = (e.markup_type as MarkupType) || 'none'
              const raw = Number(e.markup_value) || 0
              const value = type === 'fixed' && e.amount ? round2(raw * amtInInvCur / e.amount) : raw
              const marked = computeMarkup(amtInInvCur, type, value)
              return {
                invoice_id: invId,
                cashbook_entry_id: e.id,
                description: e.description || 'Expense',
                amount: marked.billed,
                amount_inr: invCur === 'INR' ? marked.billed : round2(marked.billed * (invRate || 1)),
                currency: invCur,
                original_amount: amtInInvCur,
                original_amount_inr: e.amount_inr,
                markup_type: type,
                markup_value: value,
                markup_amount: marked.markupAmount,
              }
            })
            await supabase.from('invoice_expense_items').insert(expRows)
          }
        }

        // Recompute totals from the actual rows now on the invoice (correct
        // whether this was a fresh invoice or an existing draft appended to).
        await saveInvoiceTotals(invId)

        if (createdHere) createdCount++; else updatedCount++
        doneCount++
        setBatchDone(doneCount)
      } catch { errorCount++ }
    }

    // Reload invoices
    const { data: newInvoices } = await supabase
      .from('invoices')
      .select('*, client:clients(id,name,code,phone,email,address), items:invoice_items(*, task:tasks(id,title,task_date,status,currency,service:services!service_id(id,name)), service:services(id,name)), payments(*)')
      .order('created_at', { ascending: false })

    if (newInvoices) setInvoices(newInvoices.map(inv => ({
      ...inv,
      subtotal: (inv as any).subtotal || ((inv.total_amount || 0) + ((inv as any).discount_amount || 0) - ((inv as any).tax_amount || 0) - ((inv as any).previous_balance || 0)),
      tax_rate: (inv as any).tax_rate ?? 0,
      tax_amount: (inv as any).tax_amount ?? 0,
      discount_amount: (inv as any).discount_amount ?? 0,
      previous_balance: (inv as any).previous_balance ?? 0,
    })))

    setBatchGenerating(false)
    const parts: string[] = []
    if (createdCount) parts.push(`${createdCount} invoice${createdCount !== 1 ? 's' : ''} created`)
    if (updatedCount) parts.push(`${updatedCount} existing invoice${updatedCount !== 1 ? 's' : ''} updated${addedLines ? ` (${addedLines} line${addedLines !== 1 ? 's' : ''})` : ''}`)
    if (!parts.length) parts.push('Nothing to do')
    if (expensesLeft) parts.push(`${expensesLeft} expense${expensesLeft !== 1 ? 's' : ''} left to add by hand`)
    if (errorCount > 0) {
      toastError(`${parts.join(' · ')} — ${errorCount} failed`)
    } else {
      success(parts.join(' · '))
    }
    // Clear generated groups from list
    await fetchBatchGroups()
  }

  // The four lists below used to keep a failed read as an empty list and mark
  // it loaded, so the panel said "No discounts recorded yet" and never asked
  // again. Now a failure is shown as one, and the next visit reads again.
  async function loadDiscountAnalytics(force = false) {
    if (discAnalyticsLoaded && !force) return
    setDiscAnalyticsLoading(true)
    const { data, error } = await supabase
      .from('discount_logs')
      .select('*, invoice:invoices(invoice_number, total_amount, status, currency), client:clients(id, name, code, default_currency)')
      .order('created_at', { ascending: false })
    setDiscAnalyticsLoading(false)
    markAnalytics('discounts', !!error)
    if (error) return
    setDiscAnalytics(data || [])
    setDiscAnalyticsLoaded(true)
  }

  async function loadJobLosses(force = false) {
    if (jobLossesLoaded && !force) return
    setJobLossesLoading(true)

    // Step 1: fetch cancelled tasks — simple join only (no triple-nested alias)
    const { data: tasks, error: tErr } = await viaPriced(src => supabase
      .from(src.tasks)
      .select('id, title, task_date, billing_amount_inr, currency, cancelled_by, cancellation_notes, honor_contributions, loss_amount, completion_pct, client:clients(id, name), service:services!service_id(name)')
      .eq('status', 'cancelled')
      .order('task_date', { ascending: false }))
    if (tErr) {
      console.error('loadJobLosses tasks error:', tErr)
      markAnalytics('job_losses', true)
      setJobLossesLoading(false)
      return
    }

    // Filter in JS — avoids any issues with .gt() on nullable decimal column
    const lostTasks = (tasks || []).filter((t: any) => (t.loss_amount || 0) > 0)

    if (lostTasks.length > 0) {
      // Step 2: fetch contribution_scores for these tasks separately
      const taskIds = lostTasks.map((t: any) => t.id)
      const { data: contribs, error: cErr } = await viaPriced(src => supabase
        .from(src.scores)
        .select('task_id, earnings_inr, employee:employees!employee_id(cqid)')
        .in('task_id', taskIds))
      if (cErr) {
        console.error('loadJobLosses contributions error:', cErr)
        markAnalytics('job_losses', true)
        setJobLossesLoading(false)
        return
      }

      // Merge contributions into tasks
      const contribMap: Record<string, any[]> = {}
      ;(contribs || []).forEach((c: any) => {
        if (!contribMap[c.task_id]) contribMap[c.task_id] = []
        contribMap[c.task_id].push(c)
      })
      const merged = lostTasks.map((t: any) => ({ ...t, contributions: contribMap[t.id] || [] }))
      setJobLosses(merged)
    } else {
      setJobLosses([])
    }

    markAnalytics('job_losses', false)
    setJobLossesLoading(false)
    setJobLossesLoaded(true)
  }

  async function loadAdvancePayments(force = false) {
    if (advanceLoaded && !force) return
    setAdvanceLoading(true)
    const { data, error } = await supabase
      .from('payments')
      .select('*, invoice:invoices(invoice_number, client_id, total_amount, client:clients(id, name))')
      .ilike('notes', '%ADVANCE PAYMENT%')
      .order('payment_date', { ascending: false })
    setAdvanceLoading(false)
    markAnalytics('advances', !!error)
    if (error) return
    setAdvancePayments(data || [])
    setAdvanceLoaded(true)
  }

  async function loadExpenseReport(force = false) {
    if (expenseReportLoaded && !force) return
    setExpenseReportLoading(true)
    const { data, error } = await supabase
      .from('invoice_expense_items')
      .select('*, invoice:invoices(invoice_number, status, currency, client:clients(id, name))')
      .order('created_at', { ascending: false })
    setExpenseReportLoading(false)
    markAnalytics('expenses', !!error)
    if (error) return
    setExpenseReport(data || [])
    setExpenseReportLoaded(true)
  }

  /**
   * Pull `items` + `cashbook_invoice_allocations` for invoices that don't have
   * them yet, and merge into state.
   *
   * The list query ships neither (they were 80% of its payload), so EVERY read
   * of `inv.items` must await this first — otherwise the caller sees an empty
   * array and silently does nothing, which on this screen means an invoice
   * deleted without reverting its tasks, or a statement printed with no lines.
   *
   * Returns the up-to-date rows so callers use the result rather than the
   * `invoices` state they closed over, which React has not updated yet.
   */
  async function ensureDetails(ids: string[]): Promise<Invoice[]> {
    const wanted = [...new Set(ids.filter(Boolean))]
    const missing = wanted.filter(id => !detailLoaded.has(id))

    let merged = invoices
    if (missing.length) {
      const res = await getInvoiceDetails(missing)
      if (!res.ok) {
        toastError(res.error || 'Could not load invoice line items')
        // Record the failure so the panel can offer a retry instead of
        // spinning, and so Preview/Print/Download can refuse to render a
        // document they know is incomplete.
        setDetailFailed(prev => { const n = new Set(prev); missing.forEach(id => n.add(id)); return n })
        return invoices.filter(i => wanted.includes(i.id))
      }
      setDetailFailed(prev => {
        if (!missing.some(id => prev.has(id))) return prev
        const n = new Set(prev); missing.forEach(id => n.delete(id)); return n
      })
      const byId = new Map((res.data || []).map((d: any) => [d.id, d]))
      const applyTo = (list: Invoice[]) => list.map(i => {
        const d = byId.get(i.id)
        return d ? { ...i, items: d.items || [], cashbook_invoice_allocations: d.cashbook_invoice_allocations || [] } : i
      })

      // FUNCTIONAL updater, not setInvoices(<snapshot>.map(...)).
      //
      // `invoices` here is the snapshot from the render that started this call.
      // Clicking through invoices fires overlapping ensureDetails calls, and a
      // slower one finishing second used to write ITS stale snapshot over the
      // faster one's result — silently dropping line items that had already
      // loaded, on an invoice that detailLoaded still counted as loaded. The
      // detail panel then showed "0 items" for an invoice that has items, with
      // no way to recover short of a reload. Merging onto `prev` composes
      // instead of clobbering, so completion order stops mattering.
      setInvoices(prev => applyTo(prev))

      // Only ids the server actually returned. Marking an id loaded when it
      // came back empty is what made that bad state permanent: the guard above
      // then skipped every retry.
      setDetailLoaded(prev => {
        const next = new Set(prev)
        missing.filter(id => byId.has(id)).forEach(id => next.add(id))
        return next
      })

      merged = applyTo(invoices)
    }
    return merged.filter(i => wanted.includes(i.id))
  }

  async function refreshInvoice(invoiceId: string) {
    const { data, error } = await supabase.from('invoices')
      .select('*, client:clients(id,name,code,phone,email), items:invoice_items(*, task:tasks(id,title,task_date,status,currency,service:services!service_id(id,name)), service:services(id,name)), payments(*), cashbook_invoice_allocations(id, deleted_at, allocated_amount, cashbook_entry:cashbook_entries!cashbook_entry_id(id, reference, entry_date, description, receipt_number, bank_account:bank_accounts(name)))')
      .eq('id', invoiceId).single()
    if (error || !data) {
      toastError('Could not reload the invoice', error?.message || 'It may have been removed. What is on screen is the earlier copy.')
      return
    }
    setInvoices(prev => prev.map(i => i.id === invoiceId ? data as any : i))
    setDetailLoaded(prev => new Set(prev).add(invoiceId))
  }

  // ── Invoice print-design helpers ──────────────────────────────────────────
  function buildInvoiceHtml(inv: Invoice, opts?: { autoprint?: boolean; forRaster?: boolean }): string {
    const otherOutstanding = includeOutstanding.has(inv.id) ? (otherOutstandingByInvoice[inv.id] || 0) : undefined
    const agreements = agreementBreakdowns?.[inv.id]
    return renderInvoiceHtml(inv as any, companySettings, { ...opts, otherOutstanding, agreements })
  }

  // "Include other outstanding invoices" toggle — computes the client's live
  // outstanding balance from their OTHER sent/partial/overdue invoices (same
  // query as the existing Prev. Balance auto-fill) and shows it as an extra
  // line on the Preview/PDF only. Never written to the database — toggling
  // off (or closing the modal) discards it.
  async function toggleIncludeOutstanding(inv: Invoice) {
    if (includeOutstanding.has(inv.id)) {
      setIncludeOutstanding(prev => { const n = new Set(prev); n.delete(inv.id); return n })
      return
    }
    setLoadingOutstandingId(inv.id)
    try {
      const { data } = await supabase.from('invoices')
        .select('total_amount,paid_amount,status')
        .eq('client_id', inv.client_id)
        .in('status', ['sent', 'partial', 'overdue'])
        .neq('id', inv.id)
      const pending = (data || []).reduce((s, i) => s + Math.max(0, (i.total_amount || 0) - (i.paid_amount || 0)), 0)
      setOtherOutstandingByInvoice(prev => ({ ...prev, [inv.id]: pending }))
      setIncludeOutstanding(prev => new Set(prev).add(inv.id))
      if (pending <= 0) toastError('No other outstanding balance found for this client')
    } finally {
      setLoadingOutstandingId(null)
    }
  }

  function printInvoice(inv: Invoice) {
    // The phone app has no print dialog: Print gives the invoice PDF, which
    // the share sheet can print, save or send.
    if (isNative()) { void downloadInvoicePdf(inv); return }
    const html = buildInvoiceHtml(inv, { autoprint: true })
    openHtmlWindow(html, { features: 'width=800,height=900' })
  }

  // Genuine file download (distinct from Print, which only offers the OS print
  // dialog's "Save as PDF" — not a real download event). Delegates to the
  // row-aware pagination pipeline in lib/invoices/download-pdf.ts: measures the
  // real row heights, packs whole rows onto A4 pages (never splitting one
  // across a page break), and rasterizes each page separately. jsPDF's .save()
  // triggers a real browser download, so on Cirqle Desktop it lands in the
  // common Downloads shelf like any other file.
  async function downloadInvoicePdf(inv: Invoice) {
    setDownloadingInvId(inv.id)
    try {
      const { downloadInvoicePdf: download } = await import('@/lib/invoices/download-pdf')
      await download(inv as any, companySettings, {
        otherOutstanding: includeOutstanding.has(inv.id) ? (otherOutstandingByInvoice[inv.id] || 0) : undefined,
      })
    } catch (e) {
      console.error('Invoice PDF download failed', e)
      toastError('Could not generate the PDF. Try Print instead.')
    } finally {
      setDownloadingInvId(null)
    }
  }

  function exportInvoicesCSV() {
    // The shared writer: a client name that starts with "=" stays text (it was
    // written as a formula the spreadsheet runs), and the file opens with
    // names in other scripts readable.
    const blob = new Blob([allInvoicesCsv(invoices)], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url
    a.download = `invoices-${todayISO()}.csv`
    a.click(); URL.revokeObjectURL(url)
    // "All" is all this page has loaded: say so when that is not every invoice.
    const coverage = exportCoverageNote(invoices.length)
    if (coverage) success(`Exported ${invoices.length} invoices`, coverage, 9000)
  }

  function resetListFilters() {
    setFilterStatus('')
    setFilterClient('')
    setFilterPartner('')
    setSearchFacets([])
    setSearchDraft('')
  }

  function showInvoiceQueue(status: string) {
    resetListFilters()
    setTab('active')
    setFilterStatus(status)
    setSelectedId(null)
    setPanelMode('detail')
  }

  // ── Render helpers ─────────────────────────────────────────────────────────
  function StatusBadge({ status, className }: { status: string; className?: string }) {
    return (
      <span className={cn(`text-[10px] font-semibold px-2 py-0.5 rounded-full ${getStatusColor(status)}`, className)}>
        {getStatusLabel(status)}
      </span>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────
  // LEFT PANEL — Invoice List
  // ─────────────────────────────────────────────────────────────────────────
  function renderList() {
    return (
      // One scroller for the whole column: the overview scrolls away as part of
      // the content, the filter bar pins at the top. Nothing resizes on scroll.
      <div className="h-full min-h-0 flex-1 overflow-y-auto overscroll-contain bg-card">
        {!showRightPanel && renderOverview()}
        {/* Pinned: this bar stays put while the invoices scroll beneath it,
            so search, filters and bulk actions are never scrolled away. */}
        <div ref={listToolbarRef} className="sticky top-0 z-[2] max-h-[60dvh] overflow-y-auto border-b border-border/60 bg-card px-3 pb-2.5 pt-0 shadow-sm sm:px-4">
          <div className="mb-2 flex items-center gap-4 border-b border-border/50" aria-label="Invoice views">
            {(['active', 'closed', 'all'] as const).map(t => (
              <button key={t} onClick={() => { setTab(t); setFilterStatus('') }} aria-pressed={tab === t}
                className={cn("min-h-10 border-b-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", tab === t ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t === 'active' ? 'Active' : t === 'closed' ? 'Closed' : 'All invoices'}
              </button>
            ))}
          </div>
          <div className="space-y-2">
            <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
            <TokenizedSearch
              facets={searchFacets}
              onFacetsChange={setSearchFacets}
              draft={searchDraft}
              onDraftChange={setSearchDraft}
              placeholder="Search invoice or client…"
              resultCount={filtered.length}
              resultNoun="invoice"
              fields={[
                { key: 'number', label: 'Invoice #', type: 'text' },
                { key: 'client', label: 'Client', type: 'text' },
                ...(showAmounts ? [{ key: 'amount', label: 'Amount ₹', type: 'number' as const }] : []),
              ]}
            />
            </div>
            {/* Phones: filters behind one button, badge = how many are set. */}
            <button type="button" onClick={() => setMobileFiltersOpen(o => !o)} aria-expanded={mobileFiltersOpen} aria-label="Filters"
              className={cn("relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:hidden",
                mobileFiltersOpen ? "border-primary/30 bg-primary/10 text-primary" : "border-border text-muted-foreground")}>
              <Filter className="h-4 w-4" />
              {(filterStatus ? 1 : 0) + (filterClient ? 1 : 0) + (filterPartner ? 1 : 0) > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                  {(filterStatus ? 1 : 0) + (filterClient ? 1 : 0) + (filterPartner ? 1 : 0)}
                </span>
              )}
            </button>
            </div>
            <div className={cn("flex-wrap items-center gap-2 sm:flex", mobileFiltersOpen ? "flex" : "hidden")}>
              <AppSelect aria-label="Filter by invoice status" value={filterStatus} onChange={e => setFilterStatus(e.target.value)} wrapperClassName="min-w-[5.5rem] flex-1" className="text-xs">
                <option value="">All statuses</option>
                {(tab === 'closed' ? ['paid', 'cancelled', 'bad_debt'] : tab === 'all' ? ['to_send', 'unsent', 'draft', 'reviewed', 'sent', 'partial', 'overdue', 'paid', 'cancelled', 'bad_debt'] : ['to_send', 'unsent', 'draft', 'reviewed', 'sent', 'partial', 'overdue']).map(status => <option key={status} value={status}>{getStatusLabel(status)}</option>)}
              </AppSelect>
              {partners.length > 0 && (
                <AppSelect aria-label="Filter by business partner" value={filterPartner}
                  onChange={e => {
                    const id = e.target.value
                    setFilterPartner(id)
                    // A client outside the new partner would empty the list.
                    if (id && filterClient && clients.find(c => c.id === filterClient)?.business_partner_id !== id) setFilterClient('')
                  }}
                  wrapperClassName="min-w-[5.5rem] flex-1" className="text-xs">
                  <option value="">All partners</option>
                  {partners.map(bp => <option key={bp.id} value={bp.id}>{bp.name}</option>)}
                </AppSelect>
              )}
              <AppSelect aria-label="Filter by client" value={filterClient} onChange={e => setFilterClient(e.target.value)} wrapperClassName="min-w-[5.5rem] flex-1" className="text-xs">
                <option value="">{filterPartner ? 'All their clients' : 'All clients'}</option>
                {(filterPartner ? clients.filter(c => partnerClientIds.has(c.id)) : clients).map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
              </AppSelect>
              <button type="button" onClick={() => setGroupByClient(g => !g)} aria-pressed={groupByClient} aria-label="Group invoices by client" title="Group invoices by client"
                className={cn("inline-flex h-9 w-9 items-center justify-center rounded-lg border text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", groupByClient ? "border-primary/30 bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground")}>
                <Layers className="h-4 w-4" />
              </button>
              {/* Saved views and the share link, as icons beside the filters. */}
              <SavedViews compact />
            </div>
          </div>

          {/* Tokenized active filters */}
          <ActiveFilterChips
            chips={[
              ...(filterStatus ? [{ key: 'status', label: 'Status', value: getStatusLabel(filterStatus), onRemove: () => setFilterStatus('') }] : []),
              ...(filterPartner ? [{ key: 'partner', label: 'Partner', value: partners.find(bp => bp.id === filterPartner)?.name || 'Selected', onRemove: () => setFilterPartner('') }] : []),
              ...(filterClient ? [{ key: 'client', label: 'Client', value: invoices.find(i => i.client_id === filterClient)?.client?.name || 'Selected', onRemove: () => setFilterClient('') }] : []),
            ]}
            onClearAll={() => { setFilterStatus(''); setFilterClient(''); setFilterPartner('') }}
          />

          {/* A partner or client is picked: what they owe, and one tap to
              record what they paid — the cash book opens already narrowed to
              them, and "Pay oldest first" there spreads the money by age. */}
          {(filterPartner || filterClient) && canReceive && (() => {
            const open = invoices.filter(i =>
              ['sent', 'partial', 'overdue'].includes(i.status) && balanceDueInr(i) > 0.01 &&
              (!filterClient || i.client_id === filterClient) &&
              (!filterPartner || inPartner(i)))
            const who = filterClient
              ? clients.find(c => c.id === filterClient)?.name
              : partners.find(bp => bp.id === filterPartner)?.name
            const qs = new URLSearchParams({ receive: '1' })
            if (filterPartner) qs.set('partner', filterPartner)
            if (filterClient) qs.set('rclient', filterClient)
            return (
              <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2">
                <p className="min-w-0 text-xs text-muted-foreground">
                  <span className="block truncate font-medium text-foreground">{who || 'Selected'}</span>
                  {open.length} unpaid invoice{open.length !== 1 ? 's' : ''}
                  {showTotals && open.length > 0 && <> · <span className="font-medium tabular-nums text-foreground">{fmt(open.reduce((s, i) => s + balanceDueInr(i), 0))}</span> due</>}
                </p>
                {open.length > 0 && (
                  <Link href={`/dashboard/cashbook?${qs.toString()}`}
                    className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <IndianRupee className="h-3.5 w-3.5" />Receive payment
                  </Link>
                )}
              </div>
            )
          })()}

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" aria-label="Select all visible invoices" className="h-4 w-4 accent-violet-600" disabled={filtered.length === 0}
                ref={el => { if (el) el.indeterminate = filtered.some(i => selectedForBulk.has(i.id)) && !filtered.every(i => selectedForBulk.has(i.id)) }}
                checked={filtered.length > 0 && filtered.every(i => selectedForBulk.has(i.id))} onChange={toggleSelectAllBulk} />
              {filtered.length} invoice{filtered.length !== 1 ? 's' : ''}
            </label>
            <AppSelect aria-label="Sort invoices" value={sortBy} onChange={e => setSortBy(e.target.value)} className="h-8 text-xs" wrapperClassName="w-44 sm:w-36">
              <option value="workflow">Workflow order</option>
              <option value="newest">Newest first</option>
              <option value="due">Due date first</option>
              {showAmounts && <option value="amount">Highest balance</option>}
            </AppSelect>
          </div>

          {/* Bulk Action Bar — wraps onto multiple lines: this list panel is a
              narrow (~300px) master-detail column, not a full-width table, so
              a single-row flex layout silently overflows off-screen once more
              than ~4 buttons are present. */}
          {selectedForBulk.size > 0 && (
            <div className="bg-violet-500/10 border border-violet-500/30 rounded-lg px-3 py-2 mt-2 animate-in slide-in-from-top-2">
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium text-violet-700 dark:text-violet-300">{selectedForBulk.size} selected</span>
                  {/* Summing a hand-picked set is still a portfolio figure — and
                      selecting every row would otherwise rebuild the book total
                      the other gates remove. */}
                  {showTotals && (
                    <span className="text-xs font-bold text-violet-700 dark:text-violet-300 border-l border-violet-500/30 pl-3">
                      Due: {fmt(invoices.filter(i => selectedForBulk.has(i.id)).reduce((s, i) => s + outstandingAmount(i), 0))}
                    </span>
                  )}
                </div>
                <button
                  aria-label="Clear selection"
                  onClick={() => setSelectedForBulk(new Set())}
                  className="p-1 text-muted-foreground hover:text-foreground rounded"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button 
                  onClick={() => handleBulkStatusUpdate('reviewed')}
                  disabled={isUpdatingBulk}
                  className="text-[10px] font-medium bg-background border border-border hover:bg-secondary px-2 py-1 rounded transition-colors disabled:opacity-50"
                >
                  Mark Reviewed
                </button>
                <button
                  onClick={handleBulkLogFollowup}
                  disabled={isUpdatingBulk}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Log Reminder Sent
                </button>
                <button
                  onClick={() => handleBulkStatusUpdate('sent')}
                  disabled={isUpdatingBulk}
                  className="text-[10px] font-medium bg-violet-500 text-white hover:bg-violet-600 px-2 py-1 rounded transition-colors disabled:opacity-50"
                >
                  Mark Sent
                </button>
                <button
                  onClick={handleBulkCancel}
                  disabled={isUpdatingBulk}
                  className="text-[10px] font-medium bg-red-500/10 text-red-400 hover:bg-red-500/20 px-2 py-1 rounded transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleBulkResync}
                  disabled={isUpdatingBulk}
                  title="Rebuild line items from linked tasks for every selected draft invoice"
                  className="text-[10px] font-medium bg-background border border-border hover:bg-secondary px-2 py-1 rounded transition-colors disabled:opacity-50 inline-flex items-center gap-1"
                >
                  <ListRestart className={cn("w-3 h-3", isUpdatingBulk && resyncingId && "animate-spin")} />
                  Resync
                </button>
                <button
                  onClick={exportSelectedCSV}
                  disabled={isUpdatingBulk}
                  title="Export just the selected rows"
                  className="text-[10px] font-medium bg-background border border-border hover:bg-secondary px-2 py-1 rounded transition-colors disabled:opacity-50"
                >
                  Export Selected
                </button>
                <button
                  onClick={generateStatementsForSelected}
                  disabled={isUpdatingBulk}
                  className="text-[10px] font-medium bg-background border border-border hover:bg-secondary px-2 py-1 rounded transition-colors disabled:opacity-50"
                >
                  Statement
                </button>
              </div>
            </div>
          )}
        </div>

        {/* List */}
        <div className="divide-y divide-border/50 pb-24 sm:pb-6">
          {filtered.length === 0 && (
            <div className="flex flex-col items-center px-6 py-14 text-center">
              <div className="mb-4 rounded-2xl bg-secondary p-4"><FileText className="h-7 w-7 text-muted-foreground" /></div>
              <h2 className="text-sm font-semibold">{activeFacets.length || filterStatus || filterClient || filterPartner ? 'No matching invoices' : tab === 'active' ? 'You’re all caught up' : 'No invoices yet'}</h2>
              <p className="mt-2 max-w-xs text-xs leading-relaxed text-muted-foreground">{activeFacets.length || filterStatus || filterClient || filterPartner ? 'Try a different client, status, or search term.' : tab === 'active' ? 'Your active invoices will appear here when there’s work to bill.' : 'Create an invoice or generate one from completed tasks.'}</p>
              {(activeFacets.length > 0 || filterStatus || filterClient || filterPartner) ? <button onClick={resetListFilters} className="mt-4 rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-secondary">Clear filters</button> : can('billing.edit') && !permUser.isViewAs && <button onClick={() => { setPanelMode('new'); setSelectedId(null) }} className="mt-4 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90">Create invoice</button>}
            </div>
          )}
          {groupByClient
            ? clientGroups.map(g => (
                <div key={g.clientId}>
                  <div style={{ top: listToolbarH }} className="sticky z-[1] px-3 py-1.5 bg-secondary/70 backdrop-blur-sm border-y border-border/30 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground truncate">{g.clientName}</span>
                    <span className="flex items-center gap-2 shrink-0 text-[10px] text-muted-foreground">
                      <span>{g.invoices.length} inv</span>
                      {showTotals && g.balanceInr > 0 && <span className="text-red-400 font-medium">₹{g.balanceInr.toLocaleString('en-IN')} due</span>}
                    </span>
                  </div>
                  <div className="divide-y divide-border/50">
                    {g.invoices.map(inv => renderInvoiceRow(inv))}
                  </div>
                </div>
              ))
            : filtered.map(inv => renderInvoiceRow(inv))}
        </div>
      </div>
    )

    function renderInvoiceRow(inv: Invoice) {
      const balance = balanceDue(inv)
      const overdue = isOverdue(inv.due_date || '', inv.status, inv.issue_date)
      const isSelected = selectedInv?.id === inv.id

      return (
        <div key={inv.id} data-invoice-row={inv.id} className={cn("group flex items-center gap-3 border-l-2 px-4 py-0.5 transition-colors duration-300 ease-out sm:px-5",
          isSelected ? "border-primary bg-primary/[0.12]" : "border-transparent hover:bg-primary/[0.09]")}>
          <input type="checkbox" aria-label={`Select invoice ${inv.invoice_number}`} className="h-4 w-4 shrink-0 accent-violet-600"
            checked={selectedForBulk.has(inv.id)} onChange={e => toggleBulkSelection(e as unknown as React.MouseEvent, inv.id)} />
          <button type="button" onClick={() => selectInvoice(inv.id)} aria-pressed={isSelected}
            className={cn("grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 rounded-lg py-2.5 text-left sm:gap-y-2 sm:py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", !showRightPanel && "lg:grid-cols-[minmax(0,1.7fr)_110px_minmax(110px,1fr)_130px]")}>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{inv.client?.name || 'No client'}</span>
              <span className="mt-1 block truncate text-xs text-muted-foreground">{inv.invoice_number}{inv.billing_period_start ? ` · ${formatBillingPeriod(inv.billing_period_start)}` : ''}</span>
            </span>
            <span className={cn("row-start-2", !showRightPanel && "lg:col-start-2 lg:row-start-1")}><StatusBadge status={overdue && inv.status !== 'paid' ? 'overdue' : inv.status} className="inline-flex text-[11px]" /></span>
            <span className={cn("col-start-2 row-start-2 text-right text-[11px] text-muted-foreground", !showRightPanel && "lg:col-start-3 lg:row-start-1 lg:text-left", overdue && "text-red-600 dark:text-red-400")}>
              {inv.status === 'paid' ? 'Payment complete' : ['cancelled', 'bad_debt'].includes(inv.status) ? 'Closed' : inv.due_date ? `Due ${fmtDate(inv.due_date)}` : `Issued ${fmtDate(inv.issue_date)}`}
            </span>
            <span className={cn("col-start-2 row-start-1 text-right", !showRightPanel && "lg:col-start-4")}>
              {showAmounts && <><span className="block text-sm font-semibold tabular-nums">{fmt(balance > 0 ? balance : inv.total_amount, inv.currency)}</span><span className="mt-1 block text-[10px] text-muted-foreground">{balance > 0 && !['draft', 'reviewed', 'cancelled', 'bad_debt'].includes(inv.status) ? 'Balance due' : 'Invoice total'}</span></>}
            </span>
          </button>
          {/* Phones: tapping the row opens it, so the menu only costs width
              the client name needs. */}
          <div className="hidden sm:block">
          <OverflowMenu label={`Actions for ${inv.invoice_number}`} items={[
            { label: 'Open invoice', icon: FileText, onClick: () => selectInvoice(inv.id) },
            { label: 'Copy invoice number', icon: Copy, onClick: () => copyInvNum(inv.invoice_number) },
            ...(role === 'super_admin' ? [{ label: 'Edit client', icon: Building2, onClick: () => setEditClientId(inv.client_id) }] : []),
          ]} />
          </div>
        </div>
      )
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RIGHT PANEL — Invoice Detail
  // ─────────────────────────────────────────────────────────────────────────
  function renderDetail(inv: Invoice) {
    // Line items arrive AFTER first paint now (ensureDetails), so an invoice
    // whose detail hasn't landed yet has `items === undefined` — which is NOT
    // the same as an invoice with zero items. Telling them apart matters on a
    // billing screen: rendering the empty state during the ~1.5s fetch read as
    // "auto-collection produced nothing", inviting someone to re-add lines
    // that already existed.
    const detailFailedHere = detailFailed.has(inv.id)
    const detailPending = !detailLoaded.has(inv.id) && !detailFailedHere
    const knownItemCount = detailPending ? taskCountOf(inv) : (inv.items?.length || 0)
    const forceEdit = forceEditId === inv.id
    const editable = isEditable(inv.status) || forceEdit
    const balance = balanceDue(inv)
    const overdue = isOverdue(inv.due_date || '', inv.status, inv.issue_date)
    // Only a step that can succeed: "Mark Partial" with nothing paid, or "Mark
    // Paid" with a balance, could only ever answer with a refusal.
    const nextAct = nextActionFor(inv)
    const periodLabel = inv.billing_period_start ? formatBillingPeriod(inv.billing_period_start) : null
    const canEditBilling = can('billing.edit') && !permUser.isViewAs
    // What is on screen: split (details + preview), the preview alone, or
    // details alone. The split needs BOTH the room and the viewer's say-so;
    // without it an invoice opens on its lines and the paper is one tab away.
    const view: 'split' | 'preview' | 'edit' = detailView === 'preview' ? 'preview'
      : detailWide && splitPreview ? 'split'
      : detailView === 'edit' ? 'edit'
      : splitPreview ? 'preview' : 'edit'
    const splitEdit = view === 'split'
    const activeTab: 'preview' | 'edit' = view === 'preview' ? 'preview' : 'edit'

    const missedState = missedByInv[inv.id]
    const missed = Array.isArray(missedState) ? missedState : []
    const lineChanges = changesByInv[inv.id] || { update: [], remove: [] }
    const changeCount = lineChanges.update.length + lineChanges.remove.length
    // Where missed work can go: straight onto a draft/reviewed invoice, onto a
    // sent one with a reason, and never onto a settled or closed one.
    const missedNeedsReason = ['sent', 'partial', 'overdue'].includes(inv.status)
    const missedClosed = ['paid', 'cancelled', 'bad_debt'].includes(inv.status)
    const clientDraft = missedClosed
      ? invoices.find(i => i.client_id === inv.client_id && i.status === 'draft' && i.id !== inv.id)
      : undefined

    // Line checks — what to look at before the invoice goes out. A price check
    // only for someone who can see prices; an earlier-month line is noted, not
    // flagged, since adding missed work from a past month is deliberate.
    const lineIssues = new Map<string, string[]>()
    const earlierLines = new Set<string>()
    {
      const lines = inv.items || []
      const byTask = new Map<string, number>()
      const byText = new Map<string, number>()
      const textKey = (it: InvoiceItem) => `${(it.description || '').trim().toLowerCase()}|${it.task?.task_date || ''}`
      for (const it of lines) {
        if (it.task_id) byTask.set(it.task_id, (byTask.get(it.task_id) || 0) + 1)
        if (it.description?.trim()) byText.set(textKey(it), (byText.get(textKey(it)) || 0) + 1)
      }
      for (const it of lines) {
        const found: string[] = []
        if (showLinePricing && !((it.total ?? 0) > 0)) found.push('No price')
        if ((it.task_id && (byTask.get(it.task_id) || 0) > 1) || (byText.get(textKey(it)) || 0) > 1) found.push('Duplicate')
        if (it.task && !['done', 'invoiced'].includes(it.task.status)) found.push(`Task ${getStatusLabel(it.task.status).toLowerCase()}`)
        if (found.length) lineIssues.set(it.id, found)
        const d = it.task?.task_date
        if (d && inv.billing_period_start && d < inv.billing_period_start) earlierLines.add(it.id)
      }
    }
    const issueCounts = new Map<string, number>()
    lineIssues.forEach(list => list.forEach(x => issueCounts.set(x, (issueCounts.get(x) || 0) + 1)))

    return (
      <div ref={setDetailEl} className="flex flex-col h-full overflow-hidden">
        {/* Header — who and when, plus the money at a glance. Everything you
            can DO sits in the toolbar below so this stays a quiet label. */}
        <div className="px-4 pt-3 pb-2 sm:px-5 bg-card shrink-0 flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-[160px] flex-1">
            {/* The row wraps on a phone, so the number is never cut ("INV-270…"). */}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mb-0.5">
              <button
                type="button"
                onClick={() => copyInvNum(inv.invoice_number)}
                title="Copy invoice number"
                className="flex items-center gap-1.5 font-mono text-sm font-medium text-muted-foreground hover:text-foreground transition-colors group sm:min-w-0"
              >
                <span className="whitespace-nowrap sm:truncate">{inv.invoice_number}</span>
                <Copy className={`w-3.5 h-3.5 shrink-0 transition-colors ${copiedInvNum ? 'text-green-500' : 'opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60 [@media(hover:none)]:opacity-60'}`} />
              </button>
              <StatusBadge status={overdue && inv.status !== 'paid' ? 'overdue' : inv.status} className="h-6 px-2.5 text-[11px]" />
              {editable && (
                <span className="text-[10px] uppercase tracking-wider font-semibold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-md">Editable</span>
              )}
            </div>
            <h3 className="text-base sm:text-lg font-bold text-foreground truncate">{inv.client?.name}</h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-0.5 text-xs text-muted-foreground font-medium">
              {periodLabel && <span className="flex items-center gap-1.5"><Calendar className="w-3.5 h-3.5" />{periodLabel}</span>}
              <span className="hidden sm:flex items-center gap-1.5"><span className="opacity-50">Issued</span> {fmtDate(inv.issue_date)}</span>
              {editable ? (
                <span className="flex items-center gap-1.5">
                  <span className="opacity-50">Due</span>
                  <input
                    type="date"
                    aria-label="Due date"
                    value={inv.due_date || ''}
                    onChange={e => { void updateDueDate(inv.id, e.target.value) }}
                    className="bg-transparent border-b border-dashed border-border hover:border-violet-500/60 focus:border-violet-500 focus:outline-none text-xs cursor-pointer text-foreground"
                  />
                </span>
              ) : inv.due_date ? (
                <span className={cn("flex items-center gap-1.5", overdue && inv.status !== 'paid' && 'text-red-600 dark:text-red-400 font-semibold')}>
                  <span className="opacity-50">Due</span> {fmtDate(inv.due_date)}
                </span>
              ) : null}
            </div>
          </div>
          {showAmounts && (
            <div className="text-right shrink-0">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{(inv.paid_amount ?? 0) > 0 ? 'Balance due' : 'Total'}</div>
              <div className="text-lg sm:text-xl font-bold tabular-nums">{fmt((inv.paid_amount ?? 0) > 0 ? balance : inv.total_amount, inv.currency)}</div>
              {(inv.paid_amount ?? 0) > 0 && (
                <div className="text-[11px] text-muted-foreground tabular-nums">of {fmt(inv.total_amount, inv.currency)}</div>
              )}
            </div>
          )}
        </div>

        {/* Toolbar — the two views on the left, the actions that matter now
            on the right, everything else behind the "…". */}
        <div className="px-4 py-2 sm:px-5 border-b border-border/40 bg-card shrink-0 flex flex-wrap items-center gap-1.5 sm:gap-2">
          <div role="tablist" aria-label="Invoice view" className="inline-flex rounded-lg border border-border/60 bg-secondary/40 p-0.5">
            {([
              { id: 'preview', label: 'Preview', icon: Eye },
              { id: 'edit', label: editable ? 'Edit lines' : 'Details', icon: editable ? Edit2 : ListTree },
            ] as const).map(t => (
              <button key={t.id} role="tab" aria-selected={activeTab === t.id} onClick={() => setDetailView(t.id)}
                aria-label={t.label} title={t.label}
                className={cn(
                  "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2.5 sm:px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  activeTab === t.id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                )}>
                <t.icon className="w-3.5 h-3.5" /><span className="hidden sm:inline">{t.label}</span>
                {t.id === 'edit' && (lineIssues.size + missed.length + changeCount) > 0 && (
                  <span title={`${lineIssues.size} line${lineIssues.size === 1 ? '' : 's'} to check · ${missed.length} missed task${missed.length === 1 ? '' : 's'} · ${changeCount} out of date`}
                    className="rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                    {lineIssues.size + missed.length + changeCount}
                  </span>
                )}
              </button>
            ))}
          </div>
          {/* Side-by-side is offered, not imposed: only where there is room
              for it, and only as something to turn on. */}
          {detailWide && (
            <button onClick={toggleSplitPreview} aria-pressed={splitPreview}
              title={splitPreview ? 'Hide the preview beside the lines' : 'Show the preview beside the lines'}
              className={cn(
                "inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                splitPreview
                  ? "border-primary/30 bg-primary/10 text-primary"
                  : "border-border/60 text-muted-foreground hover:text-foreground",
              )}>
              <Columns2 className="w-3.5 h-3.5" /><span className="hidden lg:inline">Split</span>
            </button>
          )}
          <div className="flex-1" />
          {nextAct && (
            <button
              onClick={() => updateStatus(inv.id, nextAct.next)}
              disabled={saving}
              className="min-h-8 py-1.5 px-3.5 bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium rounded-lg flex items-center gap-1.5 transition-colors disabled:opacity-50">
              {nextAct.next === 'reviewed' && <Eye className="hidden sm:block w-3.5 h-3.5" />}
              {nextAct.next === 'sent' && <Send className="hidden sm:block w-3.5 h-3.5" />}
              {nextAct.next === 'partial' && <CreditCard className="hidden sm:block w-3.5 h-3.5" />}
              {nextAct.next === 'paid' && <CheckCircle className="hidden sm:block w-3.5 h-3.5" />}
              {nextAct.label}
            </button>
          )}
          {canRecordPayment && ['sent', 'partial', 'overdue'].includes(inv.status) && (
            <button
              onClick={() => openPayPanel(inv)}
              className="min-h-8 py-1.5 px-3.5 bg-green-600 hover:bg-green-500 text-white text-xs font-medium rounded-lg flex items-center gap-1.5 transition-colors">
              <CreditCard className="hidden sm:block w-3.5 h-3.5" />Record Payment
            </button>
          )}
          <button onClick={() => downloadInvoicePdf(inv)} disabled={!canSharePdf || downloadingInvId === inv.id}
            title={canSharePdf ? 'Download PDF' : noShareReason}
            className="min-h-8 inline-flex items-center gap-1.5 px-3 rounded-lg border border-border text-xs font-medium text-foreground hover:bg-secondary transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent">
            {downloadingInvId === inv.id
              ? <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              : <Download className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">Download</span>
          </button>
          <button
            onClick={() => shareOnWhatsApp(inv)}
            title="Share via WhatsApp"
            aria-label="Share via WhatsApp"
            className="hidden sm:inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-green-600 hover:bg-green-500/10 transition-colors">
            <Share2 className="w-4 h-4" />
          </button>
          <button
            onClick={() => shareBankDetails(inv)}
            title="Send bank details via WhatsApp"
            aria-label="Send bank details via WhatsApp"
            className="hidden sm:inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-green-600 hover:bg-green-500/10 transition-colors">
            <Landmark className="w-4 h-4" />
          </button>
          {focusMode && (
            <button onClick={toggleFocusList} aria-pressed={focusList}
              title={focusList ? 'Hide the invoice list' : 'Show the invoice list beside this invoice'}
              aria-label={focusList ? 'Hide invoice list' : 'Show invoice list'}
              className={cn("hidden lg:inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg border transition-colors",
                focusList ? "border-primary/40 bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground hover:bg-secondary")}>
              {focusList ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
            </button>
          )}
          <button onClick={toggleFocus} aria-pressed={focusMode}
            title={focusMode ? 'Exit focus' : 'Focus — give the invoice the whole screen'}
            aria-label={focusMode ? 'Exit focus' : 'Focus on this invoice'}
            className={cn("hidden sm:inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg border transition-colors",
              focusMode ? "border-primary/40 bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground hover:bg-secondary")}>
            {focusMode ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
          <OverflowMenu label="More invoice actions" items={[
            ...(isPhone ? [
              { label: focusMode ? 'Exit focus' : 'Focus on this invoice', icon: focusMode ? Minimize2 : Maximize2, onClick: toggleFocus },
              { label: 'Share via WhatsApp', icon: Share2, onClick: () => shareOnWhatsApp(inv) },
              { label: 'Send bank details', icon: Landmark, onClick: () => shareBankDetails(inv) },
              { label: 'Include outstanding on PDF', icon: Receipt, onClick: () => toggleIncludeOutstanding(inv),
                badge: includeOutstanding.has(inv.id) ? 'On' : 'Off' },
              { label: 'Service column', icon: Layers, onClick: () => toggleServiceColumn(inv),
                badge: showServiceColumn(inv, inv.client) ? 'On' : 'Off' },
            ] : []),
            { label: 'Print', icon: Printer, onClick: () => printInvoice(inv), disabled: !canSharePdf, separatorBefore: isPhone },
            { label: 'Reload invoice', icon: RotateCw, onClick: () => refreshInvoice(inv.id) },
            ...(inv.status === 'draft' ? [{ label: 'Quick pay', icon: CreditCard, onClick: () => openPayPanel(inv), separatorBefore: true }] : []),
            { label: 'Request approval', icon: CheckCircle, onClick: () => setApprovalInvoice({ id: inv.id, invoice_number: inv.invoice_number, client_id: inv.client_id ?? null }), separatorBefore: inv.status !== 'draft' },
            ...(showAmounts && !STATUS_GROUPS.closed.includes(inv.status) && balanceDueInr(inv) > 0.01
              ? [{ label: 'Allocate from Cash Book', icon: Wallet, onClick: () => setAllocatingInvoice(inv) }] : []),
            ...(!STATUS_GROUPS.closed.includes(inv.status)
              ? [{ label: 'Add expenses', icon: ShoppingBag, onClick: () => setAddExpenseInvoice(inv) }] : []),
            ...(!isEditable(inv.status)
              ? [{ label: forceEdit ? 'Lock editing' : 'Force edit (needs a reason)', icon: forceEdit ? Lock : Edit2,
                  onClick: () => { if (forceEdit) lockEdit(); else { setDetailView('edit'); requestEditUnlock(inv.id) } }, separatorBefore: true }] : []),
            ...(inv.status === 'draft'
              ? [{ label: 'Re-sync lines from tasks', icon: ListRestart, onClick: () => handleResync(inv.id), disabled: saving }] : []),
            ...(canEditBilling && !missedClosed
              ? [{ label: 'Refresh from tasks', icon: RefreshCw, onClick: () => openRefresh(inv),
                  badge: (missed.length + changeCount) || undefined, separatorBefore: inv.status !== 'draft' && isEditable(inv.status) }] : []),
            { label: 'Delete invoice', icon: Trash2, onClick: () => confirmDelete(inv.id), danger: true, separatorBefore: true },
          ]} />
        </div>

        {/* Preview and editor share this row. When the panel is wide enough
            they sit side by side — the default for a newly opened invoice — so
            every correction is seen as the client will see it; otherwise one
            shows at a time. */}
        <div className="flex-1 min-h-0 flex">
        {/* ── Preview — the invoice as the client receives it ─────────────── */}
        {(view === 'preview' || splitEdit) && (() => {
          // A total with no itemised lines is the one output here that can do
          // real damage once printed or sent, so the paper is not drawn (and
          // Print/Download stay off) until the lines are actually in hand.
          // Lines already on screen count as in hand: a page refresh marks every
          // invoice for re-fetch, and hiding the paper meanwhile made it blink.
          const previewReady = detailLoaded.has(inv.id) || (inv.items !== undefined && !detailFailed.has(inv.id))
          const previewFailed = detailFailed.has(inv.id)
          return (
            <div className="order-2 flex-1 min-w-0 min-h-0 flex flex-col bg-secondary/50">
              {!canSharePdf && (
                <div className="shrink-0 px-4 py-2 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400 bg-amber-500/10 border-b border-amber-500/20">
                  {noShareReason}
                </div>
              )}
              <div className="shrink-0 flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-1.5 sm:px-5 border-b border-border/40 text-xs text-muted-foreground">
                <span className="mr-auto hidden sm:inline">Exactly what {inv.client?.name || 'the client'} receives</span>
                <label
                  title="Add the client's other overdue/pending invoices as an extra line on this PDF — not saved to the invoice, for sharing only"
                  className="hidden sm:inline-flex items-center gap-1.5 cursor-pointer font-medium text-foreground">
                  {loadingOutstandingId === inv.id
                    ? <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                    : <input type="checkbox" checked={includeOutstanding.has(inv.id)}
                        onChange={() => toggleIncludeOutstanding(inv)}
                        className="rounded accent-violet-500 cursor-pointer" />}
                  Include outstanding
                </label>
                {/* Persisted, unlike Include outstanding: the shape of a
                    client's invoice is a decision, not a one-off view. */}
                <label
                  title={serviceColumnSource(inv, inv.client) === 'client'
                    ? `On by default for ${inv.client?.name ?? 'this client'}`
                    : 'Show which service each line belongs to'}
                  className="hidden sm:inline-flex items-center gap-1.5 cursor-pointer font-medium text-foreground">
                  <input type="checkbox"
                    checked={showServiceColumn(inv, inv.client)}
                    onChange={() => toggleServiceColumn(inv)}
                    className="rounded accent-violet-500 cursor-pointer" />
                  Service column
                </label>
                {/* Offered only while this invoice disagrees with the client's
                    rule — otherwise it is a button that would change nothing. */}
                {serviceColumnSource(inv, inv.client) === 'invoice' && inv.client?.id && (
                  <button
                    onClick={() => makeServiceColumnClientDefault(inv)}
                    className="rounded-md border border-border/60 px-2 py-0.5 font-medium text-foreground transition-colors hover:bg-foreground/[0.06]">
                    Always for {inv.client?.name ?? 'this client'}
                  </button>
                )}
                <div className="inline-flex items-center rounded-md border border-border/60 bg-card text-[11px] font-medium" aria-label="Preview size">
                  {([['width', 'Fit width'], ['page', 'Whole page']] as const).map(([z, label]) => (
                    <button key={z} onClick={() => setPreviewZoom(z)} aria-pressed={previewZoom === z}
                      className={cn("px-2 py-1 transition-colors first:rounded-l-md", previewZoom === z ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground")}>
                      {label}
                    </button>
                  ))}
                  <button onClick={() => setPreviewZoom(stepZoom(previewScale, -1))} aria-label="Zoom out"
                    className="border-l border-border/60 px-1.5 py-1 text-muted-foreground hover:text-foreground"><ZoomOut className="w-3.5 h-3.5" /></button>
                  <span className="w-9 text-center tabular-nums text-muted-foreground">{Math.round(previewScale * 100)}%</span>
                  <button onClick={() => setPreviewZoom(stepZoom(previewScale, 1))} aria-label="Zoom in"
                    className="px-1.5 py-1 text-muted-foreground hover:text-foreground rounded-r-md"><ZoomIn className="w-3.5 h-3.5" /></button>
                </div>
              </div>
              {(missed.length + changeCount) > 0 && (
                <button onClick={() => (canEditBilling && !missedClosed) ? openRefresh(inv) : setDetailView('edit')}
                  className="shrink-0 flex items-center gap-2 px-4 py-1.5 sm:px-5 text-left text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border-b border-amber-500/20 hover:bg-amber-500/15">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span className="flex-1">
                    {[
                      missed.length && `${missed.length} finished task${missed.length === 1 ? '' : 's'} not on any invoice`,
                      changeCount && `${changeCount} line${changeCount === 1 ? '' : 's'} out of date with ${changeCount === 1 ? 'its task' : 'their tasks'}`,
                    ].filter(Boolean).join(' · ')}
                  </span>
                  <span className="font-semibold underline-offset-2 hover:underline">Review</span>
                </button>
              )}
              <div className="flex-1 min-h-0 overflow-auto px-3 py-4 sm:px-6 sm:py-6">
                {previewReady ? (
                  // key forces a full remount on toggle — changing srcDoc on an
                  // already-mounted iframe doesn't reliably reload its content.
                  <InvoicePreviewFrame
                    key={`${inv.id}-${includeOutstanding.has(inv.id)}`}
                    html={buildInvoiceHtml(inv)}
                    zoom={previewZoom}
                    onScale={setPreviewScale}
                  />
                ) : (
                  <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
                    {previewFailed ? (
                      <>
                        <span className="max-w-sm">
                          The line items for this invoice couldn&apos;t be loaded, so the
                          document would show a total with nothing itemised. It isn&apos;t
                          safe to print or send in that state.
                        </span>
                        <button
                          onClick={() => {
                            setDetailFailed(prev => { const n = new Set(prev); n.delete(inv.id); return n })
                            void ensureDetails([inv.id])
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium transition-colors hover:bg-secondary"
                        >
                          <RefreshCw className="h-3 w-3" />Try again
                        </button>
                      </>
                    ) : (
                      <>
                        <RefreshCw className="h-5 w-5 animate-spin" />
                        <span>Loading line items…</span>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        })()}

        {/* Scrollable body */}
        <div className={cn("order-1 flex-1 min-w-0 overflow-y-auto px-4 py-3 space-y-4", view === 'preview' && "hidden",
          splitEdit && "max-w-[min(680px,50%)] border-r border-border/40")}>

          {/* Where this invoice is in its life, and the manual override. The
              next step itself is the button in the toolbar above. */}
          <div className="bg-foreground/[0.03] rounded-xl border border-border/40 px-3 py-2">
            <div className="flex items-center gap-1 min-w-0" title={`Stage: ${getStatusLabel(inv.status)}`}>
              {STATUS_PIPELINE.map((s, idx) => {
                const pos = STATUS_PIPELINE.indexOf(inv.status)
                const isPast = idx < pos
                const isCurrent = s === inv.status
                return (
                  <div key={s} className="flex items-center">
                    <span className={cn('w-2 h-2 rounded-full shrink-0',
                      isCurrent ? 'bg-violet-500 ring-2 ring-violet-500/30' : isPast ? 'bg-green-500' : 'bg-border')} />
                    {isCurrent && (
                      <span className="ml-1.5 text-[11px] font-semibold text-violet-500 whitespace-nowrap">{getStatusLabel(s)}</span>
                    )}
                    {idx < STATUS_PIPELINE.length - 1 && <span className={cn('w-3 h-px mx-1', isPast ? 'bg-green-500/40' : 'bg-border/60')} />}
                  </div>
                )
              })}
            </div>
            <details className="mt-1.5">
              <summary className="text-[10px] text-muted-foreground cursor-pointer hover:text-foreground list-none flex items-center gap-1 w-fit">
                <MoreHorizontal className="w-3 h-3" /> Change status manually
              </summary>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {['draft', 'reviewed', 'sent', 'partial', 'paid', 'overdue', 'cancelled', 'bad_debt'].map(s => (
                  <button key={s} onClick={() => requestStatusChange(inv, s)}
                    disabled={saving || inv.status === s}
                    title={`Set status to ${getStatusLabel(s)}`}
                    className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors disabled:opacity-30 self-center
                      ${inv.status === s ? getStatusColor(s) : 'border-border/40 text-muted-foreground hover:border-violet-500/50 hover:text-violet-400'}`}>
                    {getStatusLabel(s)}
                  </button>
                ))}
              </div>
            </details>
          </div>


          {forceEdit && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span className="flex-1 min-w-[180px]">
                Correcting a {getStatusLabel(inv.status).toLowerCase()} invoice. Every change goes to Edit history
                with your reason: <span className="font-semibold">{forceEditReason}</span>
              </span>
              <button onClick={lockEdit} className="rounded-md border border-amber-500/40 px-2 py-0.5 font-medium hover:bg-amber-500/15">Done correcting</button>
            </div>
          )}

          {changeCount > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              <RefreshCw className="w-4 h-4 shrink-0" />
              <span className="flex-1 min-w-[200px]">
                {[
                  lineChanges.update.length && `${lineChanges.update.length} line${lineChanges.update.length === 1 ? '' : 's'} whose task changed`,
                  lineChanges.remove.length && `${lineChanges.remove.length} line${lineChanges.remove.length === 1 ? '' : 's'} whose task was deleted, cancelled or waived`,
                ].filter(Boolean).join(' · ')}
              </span>
              {canEditBilling && !missedClosed && (
                <button onClick={() => openRefresh(inv)}
                  className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-500">
                  Review and refresh
                </button>
              )}
            </div>
          )}

          {/* ── Missed tasks — finished work that is on no invoice ──────────
              The fix for "a task was missed last month" used to be deleting
              the invoice and regenerating it. Now the missed tasks are listed
              here and go onto this invoice in one step. */}
          {missedState === 'loading' && (
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground px-1">
              <RefreshCw className="w-3 h-3 animate-spin" />Checking for finished tasks that aren&apos;t billed…
            </div>
          )}
          {missed.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 border-b border-amber-500/20">
                <h4 className="text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <ListPlus className="w-4 h-4" />
                  {missed.length} finished task{missed.length === 1 ? '' : 's'} not on any invoice
                </h4>
                <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                  <input type="checkbox" className="h-3.5 w-3.5 accent-amber-600"
                    checked={missed.every(t => missedSel.has(t.id))}
                    onChange={e => setMissedSel(e.target.checked ? new Set(missed.map(t => t.id)) : new Set())} />
                  Select all
                </label>
              </div>
              <div className="max-h-64 overflow-y-auto divide-y divide-amber-500/10">
                {missed.map(t => (
                  <label key={t.id} className="flex items-start gap-2.5 px-3 py-2 cursor-pointer hover:bg-amber-500/[0.06]">
                    <input type="checkbox" className="mt-0.5 h-3.5 w-3.5 accent-amber-600"
                      checked={missedSel.has(t.id)}
                      onChange={e => setMissedSel(prev => { const n = new Set(prev); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n })} />
                    <span className="flex-1 min-w-0">
                      <span className="block text-xs font-medium text-foreground truncate">{t.title}</span>
                      <span className="flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                        {t.task_date && <span>{fmtDate(t.task_date)}</span>}
                        {t.service_name && <span>{t.service_name}</span>}
                        {t.status === 'invoiced' && <span title="Marked invoiced, but its invoice no longer has it">marked invoiced</span>}
                      </span>
                    </span>
                    {t.billing_amount !== undefined && (
                      <span className="text-xs font-semibold tabular-nums shrink-0">{fmt(t.billing_amount, (t.currency || 'INR') as Currency)}</span>
                    )}
                  </label>
                ))}
              </div>
              <div className="px-3 py-2.5 border-t border-amber-500/20 space-y-2">
                {missedClosed ? (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    <span className="flex-1">This invoice is {getStatusLabel(inv.status).toLowerCase()}, so new lines go on the client&apos;s current draft.</span>
                    {clientDraft && (
                      <button onClick={() => selectInvoice(clientDraft.id)}
                        className="rounded-md border border-border px-2 py-1 font-medium text-foreground hover:bg-secondary">
                        Open {clientDraft.invoice_number}
                      </button>
                    )}
                  </div>
                ) : canEditBilling ? (
                  <>
                    {missedNeedsReason && (
                      <input value={missedReason} onChange={e => setMissedReason(e.target.value)} aria-label="Reason for adding this work to a sent invoice"
                        placeholder="Reason — this invoice was already sent (kept in Edit history)"
                        className="w-full rounded-lg border border-border/60 bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:border-amber-500" />
                    )}
                    <button onClick={() => addMissedTasks(inv)}
                      disabled={addingMissed || missedSel.size === 0 || (missedNeedsReason && !missedReason.trim())}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50">
                      {addingMissed ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                      Add {missedSel.size || ''} to {inv.invoice_number}
                    </button>
                  </>
                ) : (
                  <span className="text-[11px] text-muted-foreground">Ask someone with invoice edit access to add these.</span>
                )}
              </div>
            </div>
          )}

          {/* Client Expenses section — hidden here, expenses now shown inline in LINE ITEMS above */}
          {false && (inv.expense_items || []).length > 0 && (() => {
            const expMode = inv.expenses_mode || companySettings.expense_display_mode || 'mode_a'
            const expTotal = (inv.expense_items || []).reduce((s, e) => s + (e.amount || 0), 0)
            const origTotal = (inv.expense_items || []).reduce((s, e) => s + (e.original_amount || e.amount || 0), 0)
            const markupTotal = (inv.expense_items || []).reduce((s, e) => s + (e.markup_amount || 0), 0)
            return (
              <div className="bg-amber-500/[0.04] rounded-xl border border-amber-500/20 p-3 space-y-2">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-[11px] font-semibold text-amber-700 dark:text-amber-300/90 uppercase tracking-wider flex items-center gap-1.5">
                    <ShoppingBag className="w-3 h-3" />Client Expenses ({(inv.expense_items || []).length})
                  </h4>
                  {/* PDF display mode toggle A/B/C */}
                  {showAmounts && (
                    <div className="flex items-center gap-1 text-[10px]">
                      {[
                        { id: 'mode_a', label: 'A · Clean' },
                        { id: 'mode_b', label: 'B · Breakdown' },
                        { id: 'mode_c', label: 'C · Reimbursable' },
                      ].map(m => (
                        <button key={m.id} onClick={() => updateExpensesMode(inv.id, m.id)}
                          className={`px-2 py-0.5 rounded-full border transition-colors ${expMode === m.id
                            ? 'bg-amber-500/20 border-amber-500/40 text-amber-700 dark:text-amber-300'
                            : 'border-border/30 text-muted-foreground hover:border-border/60'}`}>
                          {m.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {(inv.expense_items || []).map(exp => {
                  const hasMarkup = exp.markup_type !== 'none' && (exp.markup_amount || 0) > 0
                  return (
                    <div key={exp.id} className="text-xs">
                      <div className="flex items-start gap-2">
                        <span className="text-foreground/80 truncate flex-1">{exp.description}</span>
                        {showAmounts && (
                          <span className="font-mono text-amber-700 dark:text-amber-300/90 shrink-0 font-semibold">
                            {fmt(exp.amount, exp.currency as Currency)}
                          </span>
                        )}
                      </div>
                      {hasMarkup && showAmounts && (
                        <div className="text-[10px] text-muted-foreground ml-0 mt-0.5">
                          Cost {fmt(exp.original_amount || 0, exp.currency as Currency)} ·
                          Markup {exp.markup_type === 'percentage'
                            ? `${exp.markup_value}%`
                            : fmt(exp.markup_amount || 0, exp.currency as Currency)} = {fmt(exp.amount, exp.currency as Currency)}
                        </div>
                      )}
                      {exp.notes && <div className="text-[10px] text-muted-foreground/60 italic mt-0.5">{exp.notes}</div>}
                    </div>
                  )
                })}
                {showAmounts && (
                  <div className="pt-1.5 border-t border-amber-500/20 space-y-0.5">
                    {markupTotal > 0 && (
                      <>
                        <div className="flex justify-between text-[10px] text-muted-foreground">
                          <span>Cost basis</span>
                          <span className="font-mono">{fmt(origTotal, inv.currency)}</span>
                        </div>
                        <div className="flex justify-between text-[10px] text-amber-700 dark:text-amber-300/70">
                          <span>Markup earned</span>
                          <span className="font-mono">+{fmt(markupTotal, inv.currency)}</span>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between text-[11px] text-amber-700 dark:text-amber-300/90 font-semibold">
                      <span>Billed to client</span>
                      <span className="font-mono">{fmt(expTotal, inv.currency)}</span>
                    </div>
                  </div>
                )}
              </div>
            )
          })()}

          <div className="mb-6">

          {/* Line items — document-style ledger card: framed header band,
              a column rule, numbered ruled rows and an in-card subtotal, so
              the section reads like the actual invoice the client receives. */}
          <div className="mb-3 rounded-2xl border border-border/60 bg-card overflow-hidden shadow-sm">
            <div className="flex items-center justify-between px-4 py-3 bg-gradient-to-r from-violet-500/[0.08] via-violet-500/[0.02] to-transparent border-b border-border/50">
              <h4 className="text-sm font-semibold text-foreground tracking-tight flex items-center gap-2">
                <span className="w-6 h-6 rounded-lg bg-violet-500/15 flex items-center justify-center shrink-0">
                  <ListTree className="w-3.5 h-3.5 text-violet-500" />
                </span>
                Line Items
                <span className="text-[10px] font-semibold text-violet-600 dark:text-violet-300 bg-violet-500/10 border border-violet-500/20 px-1.5 py-0.5 rounded-full tabular-nums">
                  {knownItemCount + (inv.expense_items?.length || 0)}
                </span>
              </h4>
              <div className="flex items-center gap-2">
                {forceEdit && (
                  <span className="text-[10px] text-amber-500 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full flex items-center gap-1">
                    <Lock className="w-3 h-3" /> Force edit on
                  </span>
                )}
                {!forceEdit && isEditable(inv.status) && (
                  <span className="text-[10px] text-amber-500 flex items-center gap-1 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">
                    <Zap className="w-3 h-3" />Auto-collecting
                  </span>
                )}
              </div>
            </div>
            {!detailPending && !detailFailedHere && (inv.items || []).length > 0 && (
              <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2 text-[11px] border-b border-border/40",
                lineIssues.size ? "bg-amber-500/[0.08] text-amber-800 dark:text-amber-300" : "bg-emerald-500/[0.05] text-emerald-700 dark:text-emerald-400")}>
                {lineIssues.size ? (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-semibold">{lineIssues.size} line{lineIssues.size === 1 ? '' : 's'} to check</span>
                    <span className="opacity-80">{[...issueCounts].map(([k, n]) => `${n} ${k.toLowerCase()}`).join(' · ')}</span>
                  </>
                ) : (
                  <>
                    <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                    {showLinePricing ? 'Every line has a price, no duplicates' : 'No duplicate lines'}
                  </>
                )}
              </div>
            )}
            {/* Column rule — mirrors a printed invoice's table header */}
            <div className="hidden sm:flex items-center gap-3 px-4 py-1.5 text-[9px] font-bold uppercase tracking-widest text-muted-foreground/50 bg-secondary/30 border-b border-border/40">
              <span className="w-5 text-right shrink-0">#</span>
              <span className="flex-1">Description</span>
              <span className="text-right">Amount</span>
            </div>
            <div className="divide-y divide-border/40">
              {detailPending && (
                <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground py-8">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  Loading line items…
                </div>
              )}
              {detailFailedHere && (
                <div className="flex flex-col items-center justify-center gap-2 text-xs py-8 px-4 text-center">
                  <span className="text-muted-foreground">
                    Couldn&apos;t load this invoice&apos;s line items, so they aren&apos;t shown here
                    and the PDF would be incomplete.
                  </span>
                  <button
                    onClick={() => {
                      setDetailFailed(prev => { const n = new Set(prev); n.delete(inv.id); return n })
                      void ensureDetails([inv.id])
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-foreground/[0.06] hover:bg-foreground/10 border border-foreground/15 font-medium transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" />Try again
                  </button>
                </div>
              )}
              {!detailPending && !detailFailedHere && (inv.items || []).length === 0 && (
                <div className="text-xs text-muted-foreground text-center py-8">
                  No items yet — tasks marked &quot;done&quot; auto-appear here
                </div>
              )}
              {/* Copy before sorting — Array#sort mutates, and `inv.items` is React state. */}
              {[...(inv.items || [])].sort(compareInvoiceItems).map((item, idx) => (
                <div key={item.id} className={cn("relative flex flex-wrap items-start gap-x-3 gap-y-1.5 px-4 py-3 transition-colors group",
                  !splitEdit && "sm:flex-nowrap",
                  lineIssues.has(item.id) ? "bg-amber-500/[0.06] hover:bg-amber-500/[0.1]" : "hover:bg-violet-500/[0.04]")}>
                  <span className={cn("absolute left-0 top-0 bottom-0 w-0.5 transition-colors",
                    lineIssues.has(item.id) ? "bg-amber-500" : "bg-violet-500/0 group-hover:bg-violet-500/60")} />
                  <span className="w-5 text-right shrink-0 pt-0.5 text-[10px] font-mono text-muted-foreground/50 tabular-nums select-none">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  {/* On a phone the description takes the full row and the
                      price drops below it, instead of truncating the text. */}
                  <div className={cn("flex-1 min-w-[calc(100%-2rem)]", !splitEdit && "sm:min-w-0")}>
                    {editable ? (
                      <input
                        key={`desc-${item.id}-${fieldResets[`desc-${item.id}`] || 0}`}
                        aria-label={`Description of line ${idx + 1}`}
                        defaultValue={item.description}
                        onBlur={e => { if (e.target.value !== item.description) updateItemDescription(item.id, inv.id, e.target.value) }}
                        className="w-full bg-transparent text-sm font-medium border-b border-transparent hover:border-border/50 focus:border-violet-500/50 focus:outline-none pb-0.5"
                        placeholder="Description…"
                      />
                    ) : (
                      <div className="text-sm font-medium text-foreground truncate">{item.description}</div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[11px] text-muted-foreground">
                      {item.task?.task_date && <span className="flex items-center gap-1"><Calendar className="w-3 h-3" />{fmtDate(item.task.task_date)}</span>}
                      {item.service?.name && <span className="px-1.5 py-0.5 rounded-md bg-secondary text-secondary-foreground">{item.service.name}</span>}
                      {item.task && (
                        <span className={cn("px-1.5 py-0.5 rounded-md", getStatusColor(item.task.status))}>
                          {getStatusLabel(item.task.status)}
                        </span>
                      )}
                      {lineIssues.get(item.id)?.map(x => (
                        <span key={x} className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-300 font-medium">{x}</span>
                      ))}
                      {earlierLines.has(item.id) && (
                        <span className="px-1.5 py-0.5 rounded-md bg-secondary text-muted-foreground" title="Dated before this invoice's billing month">Earlier month</span>
                      )}
                      {/* Straight to the task's edit form, so a title, amount or
                          date can be fixed at the source before the invoice goes
                          out. Back returns here — this page keeps ?id= in the URL. */}
                      {item.task?.id && (
                        <Link
                          href={`/dashboard/tasks?edit=${item.task.id}`}
                          title="Open this task on the Tasks page to edit it"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-violet-600 dark:text-violet-300 hover:bg-violet-500/10 border border-transparent hover:border-violet-500/25 transition-colors">
                          <ExternalLink className="w-3 h-3" />{editable ? 'Edit task' : 'Open task'}
                        </Link>
                      )}
                    </div>
                  </div>
                  {/* The editable field is the RATE, the read-only figure is the
                      LINE TOTAL. They differ whenever quantity > 1, so the total
                      is always spelled out rather than left to be inferred. */}
                  <div className={cn("text-right shrink-0 ml-auto", !splitEdit && "sm:ml-0")}>
                    {editable ? (
                      <input
                        key={`price-${item.id}-${fieldResets[`price-${item.id}`] || 0}`}
                        type="number" min="0" step="0.01"
                        title="Rate per unit"
                        aria-label={`Rate per unit of line ${idx + 1}`}
                        defaultValue={unitPriceOf(item) ?? ''}
                        onBlur={e => {
                          const v = parseFloat(e.target.value)
                          // Blank/garbage would otherwise write NaN to unit_price AND total.
                          const shown = unitPriceOf(item)
                          if (!Number.isFinite(v) || v < 0) { e.target.value = shown === null ? '' : String(shown); return }
                          if (v !== shown) updateItemPrice(item.id, inv.id, v)
                        }}
                        className="w-24 bg-background border border-border/50 rounded-lg px-2 py-1 text-sm text-right focus:outline-none focus:border-violet-500/50 transition-colors"
                      />
                    ) : (
                      <div className="text-sm font-semibold text-foreground">{fmt(item.total, inv.currency)}</div>
                    )}
                    {item.quantity !== 1 && (
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {item.quantity} × {fmt(unitPriceOf(item), inv.currency)}
                        {editable && <> = <span className="font-semibold text-foreground">{fmt(item.total, inv.currency)}</span></>}
                      </div>
                    )}
                  </div>
                  {editable && (
                    <button
                      aria-label={`Remove line ${idx + 1}`}
                      title="Remove item"
                      onClick={e => { e.stopPropagation(); removeItem(inv.id, item.id) }}
                      disabled={removingItemId === item.id}
                      className="sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 p-1.5 text-muted-foreground hover:text-red-500 hover:bg-red-500/10 rounded-lg transition shrink-0 mt-0.5">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
              
              {/* Agreement breakdown — what each package fee actually covered.
                  These tasks have NO invoice line of their own (the fee replaced
                  them), so without this the reader cannot tell what the
                  agreement bought. Shown unpriced, matching the PDF. */}
              {(agreementBreakdowns?.[inv.id] || []).map(ag => {
                const key = `${inv.id}:${ag.packageId}`
                const open = expandedAgreements.has(key)
                return (
                  <div key={`ag-${ag.packageId}`} className="relative bg-emerald-500/[0.04]">
                    <span className="absolute left-0 top-0 bottom-0 w-0.5 bg-emerald-400/70" />
                    <button
                      onClick={() => setExpandedAgreements(prev => {
                        const next = new Set(prev)
                        if (next.has(key)) next.delete(key); else next.add(key)
                        return next
                      })}
                      className="w-full flex items-start gap-3 px-4 py-3 hover:bg-emerald-500/[0.08] transition-colors text-left"
                    >
                      <Gift className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-foreground truncate">{ag.packageName}</span>
                          <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded-full shrink-0">
                            {ag.covered.length} included
                          </span>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {ag.allowance.map(a => (
                            `${a.serviceName}: ${a.delivered}/${a.included}${a.extra > 0 ? ` (+${a.extra} extra)` : ''}`
                          )).join(' · ')}
                          {!ag.feeOnThisInvoice && ' · fee charged earlier'}
                        </div>
                      </div>
                      {open
                        ? <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
                        : <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />}
                    </button>
                    {open && (
                      <div className="pb-2">
                        {ag.covered.length === 0 && (
                          <div className="px-4 pb-2 pl-11 text-[11px] text-muted-foreground italic">
                            No delivered work covered this period.
                          </div>
                        )}
                        {ag.covered.map((t, i) => (
                          <div key={t.id} className="flex items-center gap-2 px-4 py-1.5 pl-11 text-xs hover:bg-emerald-500/[0.06]">
                            <span className="text-muted-foreground/60 tabular-nums w-5 shrink-0">{i + 1}</span>
                            <span className="text-muted-foreground tabular-nums w-20 shrink-0">
                              {t.taskDate ? fmtDate(t.taskDate) : '—'}
                            </span>
                            <span className="text-foreground truncate flex-1">{t.title}</span>
                            <span className="text-emerald-600 dark:text-emerald-400 font-medium shrink-0 flex items-center gap-1">
                              <Check className="w-3 h-3" /> Included
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}

              {/* Expense items inline in line items */}
              {(inv.expense_items || []).map(exp => (
                <div key={`exp-${exp.id}`} className="relative flex items-start gap-3 px-4 py-3 bg-amber-500/[0.04] hover:bg-amber-500/[0.08] transition-colors group">
                  <span className="absolute left-0 top-0 bottom-0 w-0.5 bg-amber-400/70" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <ShoppingBag className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      <div className="text-sm font-medium text-foreground truncate">{exp.description}</div>
                    </div>
                    {exp.markup_type !== 'none' && (exp.markup_amount || 0) > 0 && showAmounts && (
                      <div className="text-[11px] text-muted-foreground ml-5 flex items-center gap-1.5">
                        <span className="opacity-70">Cost {fmt(exp.original_amount || 0, exp.currency as Currency)}</span>
                        <span className="w-1 h-1 rounded-full bg-border"></span>
                        <span className="text-amber-600 dark:text-amber-400">Markup {fmt(exp.markup_amount || 0, exp.currency as Currency)}</span>
                      </div>
                    )}
                    {exp.notes && <div className="text-[11px] text-muted-foreground/70 italic mt-1 ml-5 border-l-2 border-border/50 pl-2">{exp.notes}</div>}

                    {/* ── Inline rebill cushion ─────────────────────────────
                        The margin can be set when the expense is recorded in
                        the Cash Book, but a cost often arrives before anyone
                        has decided what to charge for handling it. This is
                        the second chance, on the line the client will read,
                        rather than a trip through Add Expenses. ── */}
                    {editable && showAmounts && expMarkupDraft?.id === exp.id && (() => {
                      const cost = exp.original_amount ?? exp.amount ?? 0
                      const draft = expMarkupDraft
                      const preview = computeMarkup(cost, draft.type, parseFloat(draft.value) || 0)
                      return (
                        <div className="ml-5 mt-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.05] p-2.5 space-y-2">
                          <div className="flex gap-1.5">
                            {(['none', 'percentage', 'fixed'] as MarkupType[]).map(t => (
                              <button key={t} type="button"
                                onClick={() => setExpMarkupDraft({ ...draft, type: t, value: t === 'none' ? '' : draft.value })}
                                className={`px-2.5 py-1 rounded-full text-[10px] font-medium border transition-colors ${draft.type === t
                                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-700 dark:text-amber-300'
                                  : 'border-border/40 text-muted-foreground hover:border-border'}`}>
                                {t === 'none' ? 'At cost' : t === 'percentage' ? 'Percentage' : 'Flat charge'}
                              </button>
                            ))}
                          </div>
                          {draft.type !== 'none' && (
                            <div className="flex items-center gap-1.5">
                              <input type="number" min="0" step={draft.type === 'percentage' ? '0.5' : '1'}
                                aria-label={draft.type === 'percentage' ? 'Cushion percent' : 'Cushion amount'}
                                value={draft.value}
                                onChange={e => setExpMarkupDraft({ ...draft, value: e.target.value })}
                                placeholder={draft.type === 'percentage' ? '15' : '200'}
                                className="w-24 bg-secondary border border-border rounded-lg px-2 py-1 text-xs focus:outline-none" />
                              <span className="text-[10px] text-muted-foreground">
                                {draft.type === 'percentage' ? '% on top of cost' : 'on top of cost'}
                              </span>
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-muted-foreground">
                              Cost {fmt(cost, exp.currency as Currency)}
                              {preview.markupAmount !== 0 && <> + {fmt(preview.markupAmount, exp.currency as Currency)}</>}
                              {' → '}
                              <span className="font-semibold text-foreground">{fmt(preview.billed, exp.currency as Currency)}</span>
                            </span>
                            <span className="flex gap-1.5 shrink-0">
                              <button type="button" onClick={() => setExpMarkupDraft(null)}
                                className="px-2 py-1 rounded-lg bg-secondary text-[10px] font-medium hover:bg-secondary/80">
                                Cancel
                              </button>
                              <button type="button" disabled={expMarkupSaving}
                                onClick={() => saveExpenseMarkup(inv, exp.id, draft.type, draft.value)}
                                className="px-2 py-1 rounded-lg bg-amber-500/90 text-white text-[10px] font-medium hover:bg-amber-500 disabled:opacity-50">
                                {expMarkupSaving ? 'Saving…' : 'Save'}
                              </button>
                            </span>
                          </div>
                        </div>
                      )
                    })()}
                  </div>
                  <div className="text-right shrink-0">
                    {showAmounts && <div className="text-sm font-semibold text-amber-600 dark:text-amber-400">{fmt(exp.amount, inv.currency as Currency)}</div>}
                    {editable && showAmounts && expMarkupDraft?.id !== exp.id && (
                      <button
                        onClick={() => setExpMarkupDraft({
                          id: exp.id,
                          type: (exp.markup_type as MarkupType) || 'none',
                          value: exp.markup_value ? String(exp.markup_value) : '',
                        })}
                        className="mt-0.5 text-[10px] text-muted-foreground hover:text-amber-600 dark:hover:text-amber-400 transition-colors"
                        title="Set the margin added on top of this cost"
                      >
                        {exp.markup_type && exp.markup_type !== 'none' ? 'Edit cushion' : 'Add cushion'}
                      </button>
                    )}
                  </div>
                  {editable && (
                    <button
                      onClick={() => removeExpenseItem(inv, exp.id)}
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 p-1.5 text-muted-foreground hover:text-red-500 hover:bg-red-500/10 rounded-lg transition shrink-0 mt-0.5"
                      title="Remove expense from invoice"
                      aria-label={`Remove expense ${exp.description || ''} from invoice`.replace(/\s+/g, ' ').trim()}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}

              {/* Add manual item row */}
              {editable && (
                <form
                  onSubmit={e => { e.preventDefault(); void addManualItem(inv.id) }}
                  className="flex gap-3 items-center px-4 py-2.5 bg-secondary/10 border-t border-dashed border-border/50 hover:bg-secondary/20 transition-colors focus-within:bg-violet-500/[0.04] group">
                  <input
                    aria-label="New line description"
                    placeholder="Add manual line item…"
                    value={manualLine.description}
                    onChange={e => setManualLine(m => ({ ...m, description: e.target.value }))}
                    className="flex-1 min-w-0 bg-transparent text-sm font-medium focus:outline-none px-1 placeholder:text-muted-foreground/50"
                  />
                  <input
                    type="number" min="0" step="0.01" placeholder={getCurrencySymbol(inv.currency)}
                    aria-label={`New line price (${inv.currency})`}
                    value={manualLine.price}
                    onChange={e => setManualLine(m => ({ ...m, price: e.target.value }))}
                    className="w-20 bg-background border border-border/50 rounded-lg px-2 py-1 text-sm text-right focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition"
                  />
                  <button
                    type="submit"
                    disabled={manualLineAdding}
                    className="p-1.5 text-violet-500 hover:text-violet-600 hover:bg-violet-500/10 rounded-lg transition-colors border border-transparent group-focus-within:border-violet-500/20 disabled:opacity-50"
                    title="Add item" aria-label="Add item">
                    {manualLineAdding ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  </button>
                </form>
              )}
            </div>
            {/* In-card tally — bridges into the Amounts card below */}
            <div className="flex items-center justify-between px-4 py-2.5 bg-secondary/30 border-t border-border/50">
              <span className="text-[11px] text-muted-foreground font-medium">
                {knownItemCount + (inv.expense_items?.length || 0)} item{(knownItemCount + (inv.expense_items?.length || 0)) !== 1 ? 's' : ''}
              </span>
              <span className="text-sm font-bold tabular-nums">{fmt(inv.subtotal || inv.total_amount, inv.currency)}</span>
            </div>
          </div>

          {/* Amounts — deliberately AFTER the line items: review the work first,
              then the money it adds up to. */}
          <div className="bg-card rounded-xl border border-border/50 p-4 space-y-3">
            {editable && invPaidInr(inv) === 0 && (
              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground font-medium">Invoice Currency</span>
                <Select
                  aria-label="Invoice currency"
                  value={inv.currency}
                  onChange={e => updateInvoiceCurrency(inv.id, e.target.value as Currency)}
                  className="bg-background border border-border/50 rounded-lg px-2.5 py-1 text-xs font-mono font-medium focus:outline-none focus:border-violet-500/50 focus:ring-2 focus:ring-violet-500/20 transition">
                  {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                </Select>
              </div>
            )}
            <div className="flex justify-between items-center text-sm">
              <span className="text-muted-foreground font-medium">Subtotal</span>
              <span className="font-semibold">{fmt(inv.subtotal || inv.total_amount, inv.currency)}</span>
            </div>

            {(companySettings.gst_enabled === 'true' || (inv.tax_rate || 0) > 0) && (
              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground font-medium">GST / Tax</span>
                {editable ? (
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <input
                        type="number" min="0" max="100" step="0.5"
                        key={`tax-${inv.id}-${inv.tax_rate}-${fieldResets[`tax-${inv.id}`] || 0}`}
                        aria-label="GST or tax rate, percent"
                        defaultValue={inv.tax_rate || 0}
                        onBlur={e => updateTaxRate(inv.id, parseFloat(e.target.value) || 0)}
                        className="w-16 bg-background border border-border/50 rounded-md pl-2 pr-4 py-1 text-xs text-right font-medium focus:outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500"
                      />
                      <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">%</span>
                    </div>
                    <span className="text-xs font-semibold w-24 text-right">{fmt(inv.tax_amount || 0, inv.currency)}</span>
                  </div>
                ) : (
                  <span className="font-medium text-muted-foreground">
                    {inv.tax_rate || 0}% = <span className="text-foreground">{fmt(inv.tax_amount || 0, inv.currency)}</span>
                  </span>
                )}
              </div>
            )}

            {(editable || (inv.discount_amount || 0) > 0 || (canEditBilling && !['cancelled', 'bad_debt'].includes(inv.status))) && (
              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground font-medium">Discount</span>
                {editable ? (
                  <div className="flex items-center gap-1.5">
                    {(inv.discount_amount || 0) > 0 && (inv.subtotal || 0) > 0 && (
                      <span className="text-[11px] text-muted-foreground tabular-nums">{(((inv.discount_amount || 0) / (inv.subtotal || 1)) * 100).toFixed(1)}%</span>
                    )}
                    <span className="text-muted-foreground text-xs font-semibold">−{getCurrencySymbol(inv.currency)}</span>
                    <input
                      type="number" min="0"
                      key={`disc-${inv.id}-${inv.discount_amount}-${fieldResets[`disc-${inv.id}`] || 0}`}
                      aria-label={`Discount (${inv.currency})`}
                      defaultValue={inv.discount_amount || 0}
                      onBlur={e => updateDiscount(inv.id, parseFloat(e.target.value) || 0)}
                      className="w-24 bg-background border border-border/50 rounded-md px-2 py-1 text-xs text-right font-medium focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500"
                    />
                  </div>
                ) : (
                  <span className="flex items-center gap-2">
                    <span className="text-orange-500 dark:text-orange-400 font-semibold">
                      {(inv.discount_amount || 0) > 0 ? `−${fmt(inv.discount_amount || 0, inv.currency)}` : '—'}
                    </span>
                    {/* A wrong discount on a sent invoice is corrected here,
                        under Force edit, so the reason is on record. */}
                    {canEditBilling && !['cancelled', 'bad_debt'].includes(inv.status) && (
                      <button onClick={() => requestEditUnlock(inv.id)}
                        className="rounded-md border border-border/60 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-secondary">
                        Correct
                      </button>
                    )}
                  </span>
                )}
              </div>
            )}

            <div className="flex justify-between items-center text-sm">
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground font-medium text-red-500/80 dark:text-red-400/80">Prev. Balance</span>
                {editable && (
                  <button
                    onClick={() => autoLoadPrevBalance(inv.id, inv.client_id)}
                    title="Auto-fill from pending invoices of this client"
                    aria-label="Fill previous balance from this client's pending invoices"
                    className="p-1 text-red-500/60 hover:text-red-500 hover:bg-red-500/10 rounded-md transition-colors">
                    <ArrowDownToLine className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {editable ? (
                <div className="flex items-center gap-1.5">
                  <span className="text-red-500/70 dark:text-red-400/70 text-xs font-semibold">+{getCurrencySymbol(inv.currency)}</span>
                  <input
                    type="number" min="0"
                    key={`prevbal-${inv.id}-${inv.previous_balance}-${fieldResets[`prevbal-${inv.id}`] || 0}`}
                    aria-label={`Previous balance (${inv.currency})`}
                    defaultValue={inv.previous_balance || 0}
                    onBlur={e => updatePreviousBalance(inv.id, parseFloat(e.target.value) || 0)}
                    className="w-24 bg-background border border-border/50 rounded-md px-2 py-1 text-xs text-right font-medium focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500 text-red-600 dark:text-red-400"
                  />
                </div>
              ) : (
                <span className={cn("font-semibold", (inv.previous_balance ?? 0) > 0 ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}>
                  {(inv.previous_balance ?? 0) > 0 ? `+${fmt(inv.previous_balance, inv.currency)}` : '—'}
                </span>
              )}
            </div>

            <div className="border-t border-border/50 pt-3 flex justify-between items-center">
              <span className="font-bold text-foreground">Total</span>
              <span className="font-bold text-lg text-foreground tracking-tight">{fmt(inv.total_amount, inv.currency)}</span>
            </div>

            {inv.currency !== 'INR' && showAmounts && (
              <div className="flex justify-between items-center text-sm bg-foreground/[0.02] p-2 -mx-2 rounded-lg mt-2">
                <span className="text-muted-foreground font-medium text-xs">Exchange rate</span>
                {!['paid', 'cancelled', 'bad_debt'].includes(inv.status) && invPaidInr(inv) === 0 ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground text-[11px] font-medium">1 {inv.currency} = ₹</span>
                    <input
                      type="number" min="0" step="0.0001"
                      key={`rate-${inv.id}-${inv.exchange_rate}-${fieldResets[`rate-${inv.id}`] || 0}`}
                      aria-label={`Exchange rate: rupees for 1 ${inv.currency}`}
                      defaultValue={inv.exchange_rate || ''}
                      onBlur={e => { const v = parseFloat(e.target.value); if (v > 0 && v !== inv.exchange_rate) updateExchangeRate(inv.id, v) }}
                      className="w-24 bg-background border border-border/50 rounded-md px-2 py-0.5 text-xs text-right font-mono focus:outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500"
                    />
                    {(rateMap[inv.currency] || 0) > 0 && Math.abs((inv.exchange_rate || 0) - rateMap[inv.currency]) > 0.0001 && (
                      <button
                        onClick={() => updateExchangeRate(inv.id, rateMap[inv.currency])}
                        title={`Reset to Settings rate ₹${rateMap[inv.currency]}`}
                        aria-label={`Reset to Settings rate ₹${rateMap[inv.currency]}`}
                        className="p-1 text-violet-500/70 hover:text-violet-500 hover:bg-violet-500/10 rounded-md transition-colors">
                        <Undo2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="font-mono text-xs font-medium">1 {inv.currency} = ₹{(inv.exchange_rate || 1).toLocaleString('en-IN')}</span>
                )}
              </div>
            )}
            
            {inv.currency !== 'INR' && showAmounts && (
              <div className="flex justify-between text-[11px] text-muted-foreground px-2">
                <span className="font-medium">Value in ₹ (booked)</span>
                <span className="font-mono font-medium">₹{(inv.total_amount_inr ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
            )}

            {(inv.paid_amount ?? 0) > 0 && (
              <div className="pt-2 space-y-1">
                <div className="flex justify-between text-sm text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-3 py-1.5 rounded-md font-medium">
                  <span>Paid</span>
                  <span>{fmt(inv.paid_amount, inv.currency)}</span>
                </div>
                <div className={cn("flex justify-between text-sm font-semibold px-3 py-1.5 rounded-md", balance > 0 ? "text-amber-600 dark:text-amber-400 bg-amber-500/10" : "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10")}>
                  <span>Balance Due</span>
                  <span>{fmt(balance, inv.currency)}</span>
                </div>
              </div>
            )}
          </div>
          </div>{/* /Invoice preview frame */}



          {/* ── Discount Calculator ─────────────────────────────────────────────── */}
          {(editable || (inv.discount_amount ?? 0) > 0) && (
            <div className="bg-orange-500/5 rounded-xl border border-orange-500/20 overflow-hidden mb-6">
              <button
                onClick={() => {
                  if (!showDiscount) { setShowDiscount(true); loadDiscountCalc(inv.client_id, inv.id) }
                  else setShowDiscount(false)
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-sm font-semibold text-foreground hover:bg-orange-500/10 transition-colors">
                <span className="flex items-center gap-2">
                  <Percent className="w-4 h-4 text-orange-500" />
                  Discount Calculator
                  {(inv.discount_amount ?? 0) > 0 && (
                    <span className="text-orange-600 dark:text-orange-400 font-medium ml-1">({fmt(inv.discount_amount, inv.currency)} applied)</span>
                  )}
                </span>
                {showDiscount ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
              </button>

              {showDiscount && (
                <div className="px-4 pb-4 space-y-4 border-t border-orange-500/20 pt-4 bg-background/50">
                  {discountLoading ? (
                    <div className="py-6 text-center text-sm text-muted-foreground flex flex-col items-center gap-2">
                      <RefreshCw className="w-5 h-5 animate-spin text-orange-500/50" />
                      Analysing client history…
                    </div>
                  ) : discountCalcFailed ? (
                    <div role="alert" className="py-4 text-center text-sm text-red-600 dark:text-red-400">
                      Could not load this client&apos;s billing history, so no discount is suggested.
                      <button type="button" onClick={() => loadDiscountCalc(inv.client_id, inv.id)}
                        className="ml-2 underline font-semibold">Try again</button>
                    </div>
                  ) : discountCalc ? (
                    <>
                      {/* Client stats */}
                      <div className="grid grid-cols-3 gap-3">
                        <div className="bg-card rounded-xl p-3 border border-border/50 text-center shadow-sm">
                          <div className="text-[11px] text-muted-foreground mb-1 uppercase tracking-wider font-semibold">Total Billed</div>
                          <div className="text-sm font-bold text-foreground">{fmt(discountCalc.totalBilled)}</div>
                        </div>
                        <div className="bg-card rounded-xl p-3 border border-border/50 text-center shadow-sm">
                          <div className="text-[11px] text-muted-foreground mb-1 uppercase tracking-wider font-semibold">Payment Rate</div>
                          <div className={`text-sm font-bold ${discountCalc.paymentRate >= 0.95 ? 'text-emerald-500' : discountCalc.paymentRate >= 0.8 ? 'text-amber-500' : 'text-red-500'}`}>
                            {(discountCalc.paymentRate * 100).toFixed(0)}%
                          </div>
                        </div>
                        <div className="bg-card rounded-xl p-3 border border-border/50 text-center shadow-sm">
                          <div className="text-[11px] text-muted-foreground mb-1 uppercase tracking-wider font-semibold">Invoices</div>
                          <div className="text-sm font-bold text-foreground">{discountCalc.invoiceCount}</div>
                        </div>
                      </div>

                      {/* Suggestion */}
                      <div className="bg-orange-500/10 border border-orange-500/20 rounded-xl p-3.5">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-[11px] text-orange-600 dark:text-orange-400 font-bold uppercase tracking-wider flex items-center gap-1.5">
                            <Gift className="w-3.5 h-3.5" />Suggested Max Discount
                          </span>
                          <span className="text-sm font-black text-orange-600 dark:text-orange-400">{discountCalc.maxPct.toFixed(1)}%</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-orange-600/70 dark:text-orange-400/70 font-medium">Up to</span>
                          <span className="text-lg font-black text-orange-500">{fmt(discountCalc.suggestedMax, inv.currency)}</span>
                        </div>
                        {discountCalc.totalDiscGiven > 0 && (
                          <div className="text-[11px] text-orange-600/70 dark:text-orange-400/70 mt-2 font-medium">
                            Previously given: {fmt(discountCalc.totalDiscGiven)} across {discountCalc.discHistory.length} invoice(s)
                          </div>
                        )}
                      </div>

                      {/* Manual apply */}
                      {editable && (
                        <div className="space-y-3">
                          <div className="flex gap-3">
                            <div className="flex-1">
                              <label className="text-xs font-semibold text-foreground mb-1.5 block">Discount Amount ({getCurrencySymbol(inv.currency)})</label>
                              <input
                                type="number" min="0" max={discountCalc.thisTotal}
                                aria-label={`Discount amount (${inv.currency})`}
                                value={manualDiscount}
                                onChange={e => setManualDiscount(e.target.value)}
                                placeholder={`Max ${fmt(discountCalc.suggestedMax, inv.currency)}`}
                                className="w-full bg-background border border-border/50 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500 transition"
                              />
                            </div>
                            <div className="text-center pt-8 text-xs font-medium text-muted-foreground w-16">
                              {manualDiscount && discountCalc.thisTotal > 0
                                ? `${((parseFloat(manualDiscount) / discountCalc.thisTotal) * 100).toFixed(1)}%`
                                : '—'}
                            </div>
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-foreground mb-1.5 block">Reason (optional)</label>
                            <input
                              type="text"
                              aria-label="Reason for the discount (optional)"
                              value={discountReason}
                              onChange={e => setDiscountReason(e.target.value)}
                              placeholder="e.g. Loyalty discount, early payment…"
                              className="w-full bg-background border border-border/50 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500 transition"
                            />
                          </div>
                          <div className="flex gap-3 pt-1">
                            <button
                              onClick={() => setManualDiscount(discountCalc.suggestedMax.toFixed(2))}
                              className="flex-1 py-2 text-xs font-semibold border border-orange-500/30 text-orange-600 dark:text-orange-400 rounded-lg hover:bg-orange-500/10 transition-colors">
                              Use Max ({fmt(discountCalc.suggestedMax, inv.currency)})
                            </button>
                            <button
                              onClick={() => applyDiscount(inv.id, inv.client_id)}
                              disabled={!manualDiscount}
                              className="flex-1 py-2 text-xs font-semibold bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white rounded-lg transition-colors shadow-sm">
                              Apply Discount
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Discount history */}
                      {discountCalc.discHistory.length > 0 && (
                        <div className="pt-2 border-t border-border/40 mt-2">
                          <div className="text-[11px] text-muted-foreground font-bold uppercase tracking-wider mb-2">Discount History</div>
                          <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1">
                            {discountCalc.discHistory.slice(0, 5).map((d: any, i: number) => (
                              <div key={i} className="flex items-center justify-between text-xs p-2 bg-card rounded-lg border border-border/50 shadow-sm">
                                <span className="text-foreground font-medium truncate flex-1 mr-3">{d.reason || 'No reason'}</span>
                                <span className="text-orange-500 font-bold shrink-0">{fmt(d.discount_amount || 0)}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : null}
                </div>
              )}
            </div>
          )}

          {/* ── Change Log ──────────────────────────────────────────────────────── */}
          <div className="bg-secondary/20 rounded-xl border border-border/50 overflow-hidden mb-6">
            <button
              onClick={() => {
                if (!showChangeLogs) loadChangeLogs(inv.id)
                else setShowChangeLogs(false)
              }}
              className="w-full px-4 py-3 flex items-center justify-between text-sm font-semibold text-foreground hover:bg-secondary/30 transition-colors">
              <span className="flex items-center gap-2">
                <History className="w-4 h-4 text-blue-500" />Edit History
              </span>
              {showChangeLogs ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
            </button>
            {showChangeLogs && (
              <div className="px-4 pb-4 border-t border-border/50 pt-3 bg-background/30">
                {changeLogsLoading ? (
                  <div className="py-6 text-center text-sm text-muted-foreground flex flex-col items-center gap-2">
                    <RefreshCw className="w-5 h-5 animate-spin text-blue-500/50" />
                    Loading history…
                  </div>
                ) : changeLogsFailed ? (
                  <div role="alert" className="py-6 text-center text-sm text-red-600 dark:text-red-400">
                    Could not load the edit history. This does not mean there are no edits.
                    <button type="button" onClick={() => loadChangeLogs(inv.id)}
                      className="ml-2 underline font-semibold">Try again</button>
                  </div>
                ) : changeLogs.length === 0 ? (
                  <div className="py-6 text-center text-sm text-muted-foreground">No edits recorded yet</div>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                    {changeLogs.map((log: any) => (
                      <div key={log.id} className="p-3 bg-card rounded-xl border border-border/50 text-xs shadow-sm">
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-blue-600 dark:text-blue-400 font-bold capitalize">{log.field_name.replace(/_/g, ' ')}</span>
                          <span className="text-muted-foreground font-medium">
                            {new Date(log.changed_at).toLocaleDateString('en-IN', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' })}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-muted-foreground mb-1.5">
                          <span className="line-through opacity-70 bg-red-500/10 text-red-600 dark:text-red-400 px-1.5 py-0.5 rounded">{log.old_value || '—'}</span>
                          <ChevronRight className="w-3 h-3 shrink-0" />
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium bg-emerald-500/10 px-1.5 py-0.5 rounded">{log.new_value || '—'}</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground/80 italic">{log.reason}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Payment history */}
          {(() => {
            const payments = inv.payments || []
            const links = (inv.cashbook_invoice_allocations || []).filter(a => !a.deleted_at && a.cashbook_entry)
            
            // Standalone links are cashbook allocations that are NOT represented by a direct payment
            const standaloneLinks = links.filter(link => {
              return !payments.some(p => 
                p.payment_date === link.cashbook_entry!.entry_date &&
                (p.amount_inr || p.amount) === link.allocated_amount
              )
            })

            const hasAnyPayments = payments.length > 0 || standaloneLinks.length > 0

            if (!hasAnyPayments) return null

            // The Cash Book entry behind each payment recorded here, matched the
            // way standaloneLinks is (date and amount), each entry used once.
            const entryOfPayment = new Map<string, string>()
            {
              const used = new Set<string>()
              for (const p of payments) {
                const link = links.find(l => !used.has(l.id)
                  && p.payment_date === l.cashbook_entry!.entry_date
                  && (p.amount_inr || p.amount) === l.allocated_amount)
                if (link) { used.add(link.id); entryOfPayment.set(p.id, link.cashbook_entry!.id) }
              }
            }

            return (
              <div className="mb-6">
                <h4 className="text-sm font-semibold text-foreground tracking-tight flex items-center gap-1.5 mb-3">
                  <span className="text-emerald-500">Payments Received</span>
                  <span className="text-muted-foreground font-normal ml-0.5">({payments.length + standaloneLinks.length})</span>
                </h4>
                <div className="space-y-2">
                  {/* Direct Payments */}
                  {payments.map(p => (
                    <div key={p.id} className="flex items-center justify-between p-3 bg-emerald-500/5 rounded-xl border border-emerald-500/20 text-sm hover:border-emerald-500/40 hover:shadow-sm transition group">
                      <div>
                        <div className="font-bold text-emerald-600 dark:text-emerald-400 mb-1">{fmt(p.amount, (p.currency as Currency) || inv.currency)}</div>
                        <div className="text-xs text-muted-foreground font-medium flex flex-wrap items-center gap-1.5">
                          <span className="flex items-center gap-1"><Calendar className="w-3 h-3" />{fmtDate(p.payment_date)}</span>
                          <span className="w-1 h-1 rounded-full bg-border"></span>
                          <span className="px-1.5 py-0.5 rounded-md bg-secondary text-secondary-foreground">{METHOD_LABEL[p.payment_method] || p.payment_method}</span>
                          {p.reference && (
                            <>
                              <span className="w-1 h-1 rounded-full bg-border"></span>
                              <span className="font-mono text-[11px] bg-secondary/50 px-1 rounded">{p.reference}</span>
                            </>
                          )}
                          {p.currency && p.currency !== 'INR' && p.amount_inr != null && (
                            <>
                              <span className="w-1 h-1 rounded-full bg-border"></span>
                              <span>@ {p.exchange_rate} = {fmt(p.amount_inr, 'INR')}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 ml-2 shrink-0">
                        <button
                          onClick={() => setReceiptPayment({ pmt: p, invoice: inv })}
                          title="Get / share receipt"
                          aria-label="Get or share the receipt"
                          className="p-1.5 rounded-lg hover:bg-emerald-500/10 text-muted-foreground hover:text-emerald-500 transition-colors"
                        >
                          <Receipt className="w-4 h-4" />
                        </button>
                        {/* A payment is changed or reversed in the Cash Book. The bin
                            that stood here could only answer with a refusal, so it
                            is the way to the entry instead. */}
                        {entryOfPayment.has(p.id) && (
                          <a
                            href={`/dashboard/cashbook?client=${inv.client_id}&focus=${entryOfPayment.get(p.id)}`}
                            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 p-1.5 rounded-lg hover:bg-violet-500/10 text-muted-foreground hover:text-violet-500 transition"
                            title="View in Cash Book (change or reverse the payment there)"
                            aria-label="View this payment in the Cash Book"
                          >
                            <ExternalLink className="w-4 h-4" />
                          </a>
                        )}
                      </div>
                    </div>
                  ))}

                  {/* Cash Book Allocations */}
                  {standaloneLinks.map(a => (
                    <div key={a.id} className="flex items-center justify-between p-3 bg-violet-500/5 rounded-xl border border-violet-500/20 text-sm hover:border-violet-500/40 hover:shadow-sm transition group">
                      <div>
                        <div className="font-bold text-emerald-600 dark:text-emerald-400 mb-1">
                          ₹{Number(a.allocated_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        </div>
                        <div className="text-xs text-muted-foreground font-medium flex flex-wrap items-center gap-1.5">
                          <span className="flex items-center gap-1"><Calendar className="w-3 h-3" />{fmtDate(a.cashbook_entry!.entry_date)}</span>
                          <span className="w-1 h-1 rounded-full bg-border"></span>
                          <span className="text-violet-600 dark:text-violet-400">Cash Book Allocation</span>
                          {a.cashbook_entry!.reference && (
                            <>
                              <span className="w-1 h-1 rounded-full bg-border"></span>
                              <span className="font-mono text-[11px] bg-secondary/50 px-1 rounded">{a.cashbook_entry!.reference}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 ml-2 shrink-0">
                        {/* Money that arrived through the Cash Book settles an
                            invoice exactly like a payment recorded here does —
                            311 of the 333 settlements on this system, in fact —
                            but only the other 22 could produce a receipt. The
                            customer does not care which screen it was entered
                            on, so the button belongs on both. */}
                        <button
                          onClick={() => setReceiptPayment({
                            pmt: {
                              id: a.id,
                              amount: a.allocated_amount,
                              amount_inr: a.allocated_amount,
                              currency: 'INR',
                              payment_date: a.cashbook_entry!.entry_date,
                              payment_method: 'bank_transfer',
                              reference: a.cashbook_entry!.reference,
                              receipt_number: a.cashbook_entry!.receipt_number,
                              bank_account_name: a.cashbook_entry!.bank_account?.name ?? null,
                            },
                            invoice: inv,
                          })}
                          title="Get / share receipt"
                          aria-label="Get or share the receipt"
                          className="p-1.5 rounded-lg hover:bg-emerald-500/10 text-muted-foreground hover:text-emerald-500 transition-colors"
                        >
                          <Receipt className="w-4 h-4" />
                        </button>
                        <a
                          href={`/dashboard/cashbook?client=${inv.client_id}&focus=${a.cashbook_entry!.id}`}
                          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 p-1.5 rounded-lg hover:bg-violet-500/10 text-muted-foreground hover:text-violet-500 transition"
                          title="View in Cash Book"
                          aria-label="View this entry in the Cash Book"
                        >
                          <ExternalLink className="w-4 h-4" />
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )
          })()}

          {/* Notes */}
          {inv.notes && (
            <div className="mb-6">
               <h4 className="text-sm font-semibold text-foreground tracking-tight flex items-center gap-1.5 mb-3">
                 <FileText className="w-4 h-4 text-muted-foreground" /> Notes
               </h4>
              <div className="text-sm text-muted-foreground bg-secondary/30 rounded-xl p-4 border border-border/50 leading-relaxed shadow-sm">
                {inv.notes}
              </div>
            </div>
          )}
        </div>
        </div>
      </div>
    )
  }

  // ─────────────────────────────────────────────────────────────────
  // Refresh from tasks — preview every change, apply the ones ticked
  // ─────────────────────────────────────────────────────────────────
  function renderRefreshDialog(inv: Invoice) {
    const missed = Array.isArray(missedByInv[inv.id]) ? missedByInv[inv.id] as MissedTask[] : []
    const ch = changesByInv[inv.id] || { update: [], remove: [] }
    const total = missed.length + ch.update.length + ch.remove.length
    const picked = refreshSel.add.size + refreshSel.update.size + refreshSel.remove.size
    const needsReason = ['sent', 'partial', 'overdue'].includes(inv.status)
    const closed = ['paid', 'cancelled', 'bad_debt'].includes(inv.status)
    const toggle = (kind: 'add' | 'update' | 'remove', id: string) => setRefreshSel(prev => {
      const next = new Set(prev[kind]); if (next.has(id)) next.delete(id); else next.add(id)
      return { ...prev, [kind]: next }
    })
    const FIELD_LABEL: Record<string, string> = { description: 'Title', quantity: 'Qty', price: 'Amount' }
    const WHY_LABEL: Record<string, string> = {
      deleted: 'Task deleted', cancelled: 'Task cancelled', waived: 'Task marked not billable', missing: 'Task no longer exists',
    }
    const show = (field: string, v: string | number | undefined) =>
      v === undefined ? '' : field === 'price' ? fmt(Number(v), inv.currency) : String(v)

    // Rough new total, for someone who can see prices: what the ticked changes
    // add to or take off the subtotal, then tax/discount/previous balance as
    // the invoice already has them. The server recalculates it exactly.
    let estimate: number | null = null
    if (showLinePricing) {
      let delta = 0
      for (const t of missed) if (refreshSel.add.has(t.id)) delta += Number(t.billing_amount || 0)
      for (const u of ch.update) {
        const p = u.changes.find(c => c.field === 'price')
        if (refreshSel.update.has(u.itemId) && p) delta += Number(p.to || 0) - Number(p.from || 0)
      }
      for (const r of ch.remove) if (refreshSel.remove.has(r.itemId)) delta -= Number(r.total || 0)
      const sub = (inv.subtotal || 0) + delta
      const tax = (inv.tax_rate || 0) > 0 ? sub * (inv.tax_rate || 0) / 100 : (inv.tax_amount || 0)
      estimate = Math.max(0, round2(sub + tax - (inv.discount_amount || 0) + (inv.previous_balance || 0)))
    }

    const section = (title: string, count: number, children: React.ReactNode) => count > 0 && (
      <div>
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title} · {count}</div>
        <div className="divide-y divide-border/40 rounded-xl border border-border/50 bg-background">{children}</div>
      </div>
    )
    const row = (key: string, checked: boolean, onChange: () => void, body: React.ReactNode, amount?: React.ReactNode) => (
      <label key={key} className="flex cursor-pointer items-start gap-2.5 px-3 py-2 hover:bg-secondary/40">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-violet-600" checked={checked} onChange={onChange} />
        <span className="min-w-0 flex-1 text-xs">{body}</span>
        {amount !== undefined && <span className="shrink-0 text-xs font-semibold tabular-nums">{amount}</span>}
      </label>
    )

    return (
      <ModalOverlay onClose={() => !refreshing && setRefreshFor(null)} zIndex="z-[300]">
        <div className="flex max-h-[90dvh] w-[min(640px,96vw)] flex-col overflow-hidden rounded-2xl border border-border/60 bg-card shadow-2xl">
          <div className="flex items-start justify-between gap-3 border-b border-border/50 px-5 py-4">
            <div>
              <h3 className="flex items-center gap-2 font-semibold"><RefreshCw className="h-4 w-4 text-violet-500" />Refresh from tasks</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {inv.invoice_number} · {inv.client?.name} — bring the lines in line with the tasks as they are now. Untick anything to keep as it is.
              </p>
            </div>
            <button onClick={() => setRefreshFor(null)} disabled={refreshing} aria-label="Close"
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-4 w-4" /></button>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {total === 0 && (
              <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
                <CheckCircle className="h-6 w-6 text-emerald-500" />
                Every line matches its task, and no finished task is missing.
              </div>
            )}
            {section('Add — finished tasks on no invoice', missed.length, missed.map(t => row(t.id,
              refreshSel.add.has(t.id), () => toggle('add', t.id),
              <>
                <span className="block truncate font-medium">{t.title}</span>
                <span className="text-muted-foreground">{t.task_date ? fmtDate(t.task_date) : ''}{t.service_name ? ` · ${t.service_name}` : ''}</span>
              </>,
              t.billing_amount !== undefined ? `+${fmt(t.billing_amount, (t.currency || 'INR') as Currency)}` : undefined,
            )))}
            {section('Update — the task changed', ch.update.length, ch.update.map(u => row(u.itemId,
              refreshSel.update.has(u.itemId), () => toggle('update', u.itemId),
              <>
                <span className="block truncate font-medium">{u.next.description}</span>
                {u.changes.map(c => (
                  <span key={c.field} className="block text-muted-foreground">
                    {FIELD_LABEL[c.field]}: {c.from === undefined
                      ? 'changed'
                      : <><span className="line-through opacity-70">{show(c.field, c.from)}</span> → <span className="font-medium text-foreground">{show(c.field, c.to)}</span></>}
                  </span>
                ))}
              </>,
            )))}
            {section('Remove — the task is no longer billable', ch.remove.length, ch.remove.map(r => row(r.itemId,
              refreshSel.remove.has(r.itemId), () => toggle('remove', r.itemId),
              <>
                <span className="block truncate font-medium">{r.description || 'Untitled line'}</span>
                <span className="text-red-600 dark:text-red-400">{WHY_LABEL[r.why]}</span>
              </>,
              r.total !== undefined ? `−${fmt(r.total, inv.currency)}` : undefined,
            )))}
          </div>

          <div className="space-y-2.5 border-t border-border/50 px-5 py-3.5">
            {estimate !== null && picked > 0 && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">Invoice total</span>
                <span className="tabular-nums">
                  <span className="text-muted-foreground line-through">{fmt(inv.total_amount, inv.currency)}</span>
                  {' → '}<span className="font-semibold">{fmt(estimate, inv.currency)}</span>
                  {(inv.paid_amount || 0) > estimate && <span className="ml-2 text-amber-600 dark:text-amber-400">less than already paid</span>}
                </span>
              </div>
            )}
            {closed ? (
              <p className="text-xs text-muted-foreground">
                This invoice is {getStatusLabel(inv.status).toLowerCase()}, so its lines can&apos;t change here. Change its status first, or put the work on the client&apos;s current draft.
              </p>
            ) : (
              <>
                {needsReason && total > 0 && (
                  <input value={refreshReason} onChange={e => setRefreshReason(e.target.value)} autoFocus aria-label="Reason for refreshing this sent invoice"
                    placeholder="Reason — this invoice was already sent (kept in Edit history)"
                    className="w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-xs focus:border-violet-500 focus:outline-none" />
                )}
                <div className="flex justify-end gap-2">
                  <button onClick={() => setRefreshFor(null)} disabled={refreshing}
                    className="rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-secondary">Cancel</button>
                  {total > 0 && (
                    <button onClick={() => applyRefresh(inv)}
                      disabled={refreshing || picked === 0 || (needsReason && !refreshReason.trim())}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50">
                      {refreshing && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                      Apply {picked} change{picked === 1 ? '' : 's'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </ModalOverlay>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RIGHT PANEL — Payment Form
  // ─────────────────────────────────────────────────────────────────────────
  function renderPayPanel(inv: Invoice) {
    const balance = balanceDue(inv)
    return (
      <div className="flex flex-col h-full bg-background overflow-hidden">
        <div className="px-5 py-4 border-b border-border/50 flex items-center justify-between bg-card">
          <div>
            <h3 className="font-bold text-base text-foreground tracking-tight">Record Payment</h3>
            <div className="text-xs text-muted-foreground font-medium mt-0.5">{inv.invoice_number} · Balance <span className="text-foreground">{fmt(balance, inv.currency)}</span></div>
          </div>
          <button onClick={() => setPanelMode('detail')} aria-label="Close panel" className="p-2 hover:bg-secondary/80 rounded-xl text-muted-foreground hover:text-foreground transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {/* Amount + currency + rate (3-way synced) */}
          <div className="bg-card border border-border/50 rounded-xl p-4 shadow-sm">
            <label className="text-xs font-semibold text-foreground uppercase tracking-wider mb-2.5 flex items-center gap-1.5"><CreditCard className="w-3.5 h-3.5" /> Amount</label>
            {balance > 0 && (
              <div className="flex gap-2 mb-3 flex-wrap">
                {[balance, balance / 2].filter(v => v > 0).map((v, i) => (
                  <button key={i}
                    onClick={() => setPayForm(p => {
                      const fx = payFx(v.toFixed(2), p.currency, p.rate)
                      return { ...p, amount: v.toFixed(2), rate: fx.rate, amountInr: fx.amountInr, rateSource: fx.rateSource }
                    })}
                    className={`text-xs px-3 py-1.5 rounded-lg border font-medium transition-colors ${parseFloat(payForm.amount) === v ? 'bg-violet-500/10 border-violet-500/40 text-violet-600 dark:text-violet-400' : 'border-border/60 text-muted-foreground hover:bg-secondary/50 hover:border-border hover:text-foreground'}`}>
                    {i === 0 ? 'Full' : 'Half'} {fmt(v, inv.currency)}
                  </button>
                ))}
              </div>
            )}
            <CurrencyAmountInput
              value={{ currency: payForm.currency, amount: payForm.amount, rate: payForm.rate, amountInr: payForm.amountInr, rateSource: payForm.rateSource }}
              onChange={fx => setPayForm(p => ({ ...p, currency: fx.currency, amount: fx.amount, rate: fx.rate, amountInr: fx.amountInr, rateSource: fx.rateSource }))}
              ratesMap={rateMap}
              amountLabel="Payment"
              rateDate={exchangeRates.find(r => r.currency === payForm.currency)?.rate_date}
            />
            {payForm.currency !== inv.currency && (
              <p className="mt-3 text-[11px] text-amber-600 dark:text-amber-400 font-medium bg-amber-500/10 p-2 rounded-lg border border-amber-500/20">
                Paying in {payForm.currency} on a {inv.currency} invoice — the balance is reduced by the ₹ value converted at the invoice rate.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="pay-date" className="text-xs font-semibold text-foreground">Date</label>
              <input id="pay-date" type="date" value={payForm.payment_date}
                onChange={e => setPayForm(p => ({ ...p, payment_date: e.target.value }))}
                className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
              />
            </div>
            {bankAccounts.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">Bank Account <span className="text-muted-foreground font-normal">(optional)</span></label>
                <AppSelect aria-label="Bank account" value={payForm.bank_account_id}
                  onChange={e => setPayForm(p => ({ ...p, bank_account_id: e.target.value }))}>
                  <option value="">— none —</option>
                  {bankAccounts.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </AppSelect>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-foreground block">Method</label>
            <div className="flex flex-wrap gap-2">
              {PAYMENT_METHODS.map(m => (
                <button key={m}
                  onClick={() => setPayForm(p => ({ ...p, payment_method: m }))}
                  className={`text-xs px-3 py-1.5 rounded-lg border font-medium transition shadow-sm ${payForm.payment_method === m ? 'bg-violet-500 border-violet-600 text-white shadow-violet-500/20' : 'bg-card border-border/60 text-muted-foreground hover:bg-secondary hover:border-border hover:text-foreground'}`}>
                  {METHOD_LABEL[m]}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <label htmlFor="pay-reference" className="text-xs font-semibold text-foreground">Reference <span className="text-muted-foreground font-normal">(optional)</span></label>
              <input id="pay-reference" type="text" value={payForm.reference}
                onChange={e => setPayForm(p => ({ ...p, reference: e.target.value }))}
                placeholder="Txn ID / cheque number…"
                className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="pay-notes" className="text-xs font-semibold text-foreground">Notes <span className="text-muted-foreground font-normal">(optional)</span></label>
              <input id="pay-notes" type="text" value={payForm.notes}
                onChange={e => setPayForm(p => ({ ...p, notes: e.target.value }))}
                placeholder="Any notes about this payment…"
                className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
              />
            </div>
          </div>

          {/* Live balance remaining */}
          {(() => {
            // Reduction to the balance, expressed in the invoice currency.
            const invRate = (inv.exchange_rate && inv.exchange_rate > 0) ? inv.exchange_rate : (rateMap[inv.currency] || 1)
            const entered = payForm.currency === inv.currency
              ? (parseFloat(payForm.amount) || 0)
              : round2((parseFloat(payForm.amountInr) || 0) / (invRate || 1))
            const after   = balance - entered
            if (entered <= 0) return null
            // More than is owed is still recorded (an advance is allowed), but it
            // must not read as a plain "Fully paid": ₹2,50,000 typed against
            // ₹25,000 looked exactly like the right amount.
            const excess = paymentExcess(balance, entered)
            if (excess > 0) {
              return (
                <div role="status" className="px-4 py-3 rounded-xl border text-sm shadow-sm bg-amber-500/10 border-amber-500/40 text-amber-700 dark:text-amber-300">
                  <div className="flex items-center justify-between font-bold">
                    <span className="flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />More than the balance due</span>
                    <span className="tabular-nums">+{fmt(excess, inv.currency)}</span>
                  </div>
                  <div className="mt-1 text-xs font-medium">
                    The balance is {fmt(Math.max(0, balance), inv.currency)}. Check the amount, or tick &ldquo;Advance / Excess Payment&rdquo; below if the extra is meant.
                  </div>
                </div>
              )
            }
            return (
              <div className={`flex items-center justify-between px-4 py-3 rounded-xl border text-sm font-bold transition-colors shadow-sm ${
                after <= 0.005
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                  : 'bg-blue-500/10 border-blue-500/30 text-blue-600 dark:text-blue-400'
              }`}>
                <span className="flex items-center gap-1.5">{after <= 0.005 ? <CheckCircle className="w-4 h-4" /> : null}{after <= 0.005 ? 'Fully paid' : 'Remaining after payment'}</span>
                <span className="tabular-nums">
                  {after <= 0.005 ? fmt(0, inv.currency) : fmt(after, inv.currency)}
                </span>
              </div>
            )
          })()}

          {/* Advance payment toggle — a real checkbox, so the keyboard and a
              screen reader reach it (it was a div with a click handler). */}
          {(() => {
            const invRate = (inv.exchange_rate && inv.exchange_rate > 0) ? inv.exchange_rate : (rateMap[inv.currency] || 1)
            const entered = payForm.currency === inv.currency
              ? (parseFloat(payForm.amount) || 0)
              : round2((parseFloat(payForm.amountInr) || 0) / (invRate || 1))
            const excess = paymentExcess(balance, entered)
            return (
              <label className={`flex items-start gap-3 p-4 rounded-xl border transition-colors cursor-pointer shadow-sm focus-within:ring-2 focus-within:ring-amber-500/50 ${isAdvancePayment ? 'bg-amber-500/10 border-amber-500/30' : 'bg-card border-border/50 hover:border-border/80'}`}>
                <input type="checkbox" className="sr-only" checked={isAdvancePayment}
                  onChange={e => setIsAdvancePayment(e.target.checked)} />
                <span aria-hidden="true" className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${isAdvancePayment ? 'bg-amber-500 border-amber-600' : 'border-border/80'}`}>
                  {isAdvancePayment && <Check className="w-3 h-3 text-white stroke-[3]" />}
                </span>
                <span className="block">
                  <span className="text-sm font-bold text-foreground flex items-center gap-1.5 mb-1">
                    <Tag className="w-4 h-4 text-amber-500" />Advance / Excess Payment
                  </span>
                  <span className="block text-xs text-muted-foreground font-medium leading-relaxed">
                    Mark this as an advance or accidental excess payment. It will be noted in payment records for future adjustment.
                  </span>
                  {/* Said only when it is true: it used to show for any amount once ticked. */}
                  {isAdvancePayment && excess > 0 && (
                    <span className="mt-2.5 text-[11px] font-bold uppercase tracking-wider bg-amber-500/20 text-amber-600 dark:text-amber-400 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5" /> Exceeds balance due by {fmt(excess, inv.currency)}
                    </span>
                  )}
                </span>
              </label>
            )
          })()}

          <button
            onClick={() => handlePayment(inv.id)}
            disabled={saving || !payForm.amount}
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2 transition shadow-sm">
            <CreditCard className="w-4 h-4" />
            {saving ? 'Saving…' : isAdvancePayment ? `Record Advance ${payForm.amount ? fmt(parseFloat(payForm.amount), inv.currency) : ''}` : `Record ${payForm.amount ? fmt(parseFloat(payForm.amount), inv.currency) : 'Payment'}`}
          </button>
        </div>
      </div>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RIGHT PANEL — New Invoice Form
  // ─────────────────────────────────────────────────────────────────────────
  function renderNewPanel() {
    function updateNewItem(idx: number, field: string, val: any) {
      setNewForm(prev => {
        const items = [...prev.items]
        items[idx] = { ...items[idx], [field]: val }
        if (field === 'quantity' || field === 'unit_price') {
          items[idx].total = items[idx].quantity * items[idx].unit_price
        }
        return { ...prev, items }
      })
    }
    const total = newForm.items.reduce((s, i) => s + (i.total || 0), 0)

    return (
      <div className="flex flex-col h-full bg-background overflow-hidden">
        <div className="px-5 py-4 border-b border-border/50 flex items-center justify-between bg-card">
          <div>
            <h3 className="font-bold text-base text-foreground tracking-tight flex items-center gap-2">
              <FileText className="w-4 h-4 text-violet-500" />
              Manual Invoice
            </h3>
            <p className="text-[11px] text-muted-foreground font-medium mt-1 leading-tight">For one-off / override invoices. Tasks auto-generate drafts.</p>
          </div>
          <button onClick={() => setPanelMode('detail')} aria-label="Close panel" className="p-2 hover:bg-secondary/80 rounded-xl text-muted-foreground hover:text-foreground transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>
        {/* Unsaved changes banner */}
        {newFormDirty && (
          <div className="flex items-center gap-2 px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/20 text-amber-600 dark:text-amber-400 text-xs font-bold uppercase tracking-wider">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Unsaved changes — navigating away will lose this form</span>
          </div>
        )}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-foreground">Client <span className="text-red-500">*</span></label>
            <Combobox
              options={clients.map(c => ({ id: c.id, label: c.name, sub: c.code }))}
              value={newForm.client_id}
              onChange={v => setNewForm(p => ({ ...p, client_id: v }))}
              placeholder="Select client…"
              sortKey="clients"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="new-issue-date" className="text-xs font-semibold text-foreground">Issue Date</label>
              <input id="new-issue-date" type="date" value={newForm.issue_date}
                onChange={e => setNewForm(p => ({ ...p, issue_date: e.target.value }))}
                className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="new-due-date" className="text-xs font-semibold text-foreground">Due Date</label>
              <input id="new-due-date" type="date" value={newForm.due_date}
                onChange={e => setNewForm(p => ({ ...p, due_date: e.target.value }))}
                className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
              />
            </div>
          </div>

          {/* Line items */}
          <div className="bg-card border border-border/50 rounded-xl p-4 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <label className="text-xs font-semibold text-foreground uppercase tracking-wider">Line Items</label>
              <button onClick={() => setNewForm(p => ({ ...p, items: [...p.items, { description: '', quantity: 1, unit_price: 0, total: 0, service_id: '' }] }))}
                className="text-xs font-bold text-violet-600 dark:text-violet-400 hover:text-violet-500 flex items-center gap-1 px-2 py-1 hover:bg-violet-500/10 rounded-lg transition-colors">
                <Plus className="w-3.5 h-3.5" />Add row
              </button>
            </div>
            <div className="space-y-2.5">
              {newForm.items.map((item, idx) => (
                <div key={idx} className="flex gap-2 items-start group">
                  <input value={item.description} onChange={e => updateNewItem(idx, 'description', e.target.value)}
                    aria-label={`Line ${idx + 1} description`}
                    placeholder="Description…"
                    className="flex-1 bg-background border border-border/50 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition"
                  />
                  <div className="relative">
                    <span className="absolute left-2.5 top-2 text-muted-foreground text-sm font-medium">{getCurrencySymbol(newForm.currency as any)}</span>
                    <input type="number" value={item.unit_price || ''} onChange={e => updateNewItem(idx, 'unit_price', parseFloat(e.target.value) || 0)}
                      aria-label={`Line ${idx + 1} price (${newForm.currency})`}
                      placeholder="0.00"
                      className="w-24 bg-background border border-border/50 rounded-lg pl-7 pr-3 py-2 text-sm text-right focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition font-medium"
                    />
                  </div>
                  {newForm.items.length > 1 && (
                    <button aria-label={`Remove line ${idx + 1}`} title="Remove line" onClick={() => setNewForm(p => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}
                      className="p-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 text-muted-foreground hover:text-red-500 hover:bg-red-500/10 rounded-lg transition shrink-0">
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            
            <div className="flex justify-between items-center text-sm font-bold border-t border-border/50 pt-4 mt-4 text-foreground">
              <span className="uppercase tracking-wider text-xs text-muted-foreground">Total Amount</span>
              <span className="text-base text-violet-600 dark:text-violet-400">{fmt(total, newForm.currency)}</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="new-notes" className="text-xs font-semibold text-foreground">Notes <span className="text-muted-foreground font-normal">(optional)</span></label>
            <textarea id="new-notes" value={newForm.notes} onChange={e => setNewForm(p => ({ ...p, notes: e.target.value }))}
              rows={2} placeholder="Optional notes for this invoice…"
              className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm resize-none focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
            />
          </div>

          <button onClick={createManualInvoice} disabled={saving || !newForm.client_id}
            className="w-full py-3 bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2 transition shadow-sm hover:shadow-violet-500/25 disabled:hover:shadow-none mt-2">
            <FileText className="w-4 h-4" />
            {saving ? 'Creating…' : 'Create Invoice'}
          </button>
        </div>
      </div>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RIGHT PANEL — Generate Invoice (date range / specific day)
  // ─────────────────────────────────────────────────────────────────────────
  function renderGeneratePanel() {
    const genSelected = genTasks.filter(t => genSelectedIds.has(t.id))
    const selectedCount = genSelected.length
    // The total in the tasks' own currency. It was always printed with a rupee
    // sign, and tasks in two currencies were added into one figure.
    const genTotal = selectionTotal(genSelected)
    const genTotalLabel = genTotal ? fmt(genTotal.total, genTotal.currency as Currency) : selectedCount ? 'Two currencies' : fmt(0)
    const genRefusal = selectedCount ? generateSelectionRefusal(genSelected) : null
    return (
      <div className="flex flex-col h-full bg-background overflow-hidden">
        <div className="px-5 py-4 border-b border-border/50 flex items-center justify-between bg-card">
          <div>
            <h3 className="font-bold text-base text-foreground tracking-tight flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-500" />
              Generate Invoice
            </h3>
            <p className="text-[11px] text-muted-foreground font-medium mt-1 leading-tight">Pick a client + period → fetch done tasks → create invoice</p>
          </div>
          <button onClick={() => { setPanelMode('detail'); setGenTasks([]) }} aria-label="Close panel" className="p-2 hover:bg-secondary/80 rounded-xl text-muted-foreground hover:text-foreground transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">

          {/* Client */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-foreground">Client <span className="text-red-500">*</span></label>
            <Combobox
              options={clients.map(c => ({ id: c.id, label: c.name, sub: c.code }))}
              value={genForm.client_id}
              onChange={v => { setGenForm(p => ({ ...p, client_id: v })); setGenTasks([]); setGenNote(null) }}
              placeholder="Select client…"
              sortKey="clients"
            />
          </div>

          {/* Mode toggle */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-foreground">Period Type</label>
            <div className="flex gap-2">
              {(['range', 'day'] as const).map(m => (
                <button key={m} aria-pressed={genForm.mode === m} onClick={() => { setGenForm(p => ({ ...p, mode: m })); setGenNote(null) }}
                  className={`flex-1 py-2 text-sm font-medium rounded-xl border transition shadow-sm ${genForm.mode === m ? 'bg-violet-500 border-violet-600 text-white shadow-violet-500/20' : 'bg-card border-border/60 text-muted-foreground hover:bg-secondary hover:border-border hover:text-foreground'}`}>
                  {m === 'range' ? '📅 Date Range' : '📌 Specific Day'}
                </button>
              ))}
            </div>
          </div>

          {/* Date inputs */}
          {genForm.mode === 'range' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="gen-from" className="text-xs font-semibold text-foreground">From</label>
                <input id="gen-from" type="date" value={genForm.date_from}
                  onChange={e => { setGenForm(p => ({ ...p, date_from: e.target.value })); setGenNote(null) }}
                  className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="gen-to" className="text-xs font-semibold text-foreground">To</label>
                <input id="gen-to" type="date" value={genForm.date_to}
                  onChange={e => { setGenForm(p => ({ ...p, date_to: e.target.value })); setGenNote(null) }}
                  className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="gen-day" className="text-xs font-semibold text-foreground">Date</label>
              <input id="gen-day" type="date" value={genForm.specific_date}
                onChange={e => { setGenForm(p => ({ ...p, specific_date: e.target.value })); setGenNote(null) }}
                className="w-full bg-card border border-border/50 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20 transition shadow-sm"
              />
            </div>
          )}

          {/* Fetch button */}
          <button onClick={fetchGenTasks} disabled={genLoading || !genForm.client_id}
            className="w-full py-3 bg-secondary hover:bg-secondary/80 border border-border/50 text-sm font-bold text-foreground rounded-xl flex items-center justify-center gap-2 transition shadow-sm disabled:opacity-50 mt-2">
            <Search className="w-4 h-4 text-muted-foreground" />
            {genLoading ? 'Fetching…' : 'Fetch Done Tasks'}
          </button>

          {/* Task list */}
          {genTasks.length > 0 && (
            <div className="bg-card border border-border/50 rounded-xl p-4 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Found {genTasks.length} task{genTasks.length !== 1 ? 's' : ''}
                </span>
                <div className="flex gap-2 text-xs font-bold text-violet-600 dark:text-violet-400">
                  {/* "All" means all BILLABLE — a task already on a live invoice
                      is never ticked, by this button or by hand. Selecting all
                      without this filter is how a month got billed twice. */}
                  <button className="hover:text-violet-500 transition-colors"
                    onClick={() => setGenSelectedIds(new Set(genTasks.filter(t => !((t as any).existing_invoices || []).length).map(t => t.id)))}>All</button>
                  <span className="text-border">|</span>
                  <button className="hover:text-violet-500 transition-colors" onClick={() => setGenSelectedIds(new Set())}>None</button>
                </div>
              </div>
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {genTasks.map(task => {
                    // Every entry the server returned is a live invoice, so the
                    // list itself is the conflict — no status filter needed.
                    const activeConflict: any[] = (task as any).existing_invoices || []
                    const hasConflict = activeConflict.length > 0
                    return (
                  <label key={task.id} className={`flex items-start gap-3 p-3 rounded-xl border transition shadow-sm
                    ${hasConflict ? 'bg-amber-500/10 border-amber-500/30 cursor-not-allowed' : genSelectedIds.has(task.id) ? 'bg-violet-500/10 border-violet-500/40 shadow-violet-500/5 cursor-pointer' : 'bg-background border-border/50 hover:border-border/80 cursor-pointer'}`}>
                    {/* An already-billed task is not tickable. There is no case
                        for billing one twice: taking it off the other invoice
                        removes its line, and the conflict with it. */}
                    <input type="checkbox" checked={!hasConflict && genSelectedIds.has(task.id)}
                      disabled={hasConflict}
                      title={hasConflict ? `Already on ${activeConflict.map((inv: any) => inv.invoice_number).join(', ')}` : undefined}
                      onChange={e => setGenSelectedIds(prev => {
                        const n = new Set(prev)
                        e.target.checked ? n.add(task.id) : n.delete(task.id)
                        return n
                      })}
                      className="accent-violet-500 mt-1 w-4 h-4 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold truncate text-foreground">{task.title}</div>
                      <div className="text-xs text-muted-foreground font-medium mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span className="flex items-center gap-1"><Calendar className="w-3 h-3" />{fmtDate(task.task_date)}</span>
                        {task.service?.name && (
                           <>
                             <span className="w-1 h-1 rounded-full bg-border"></span>
                             <span>{task.service.name}</span>
                           </>
                        )}
                        {task.status === 'invoiced' && (
                          <>
                             <span className="w-1 h-1 rounded-full bg-border"></span>
                             <span className="text-amber-500 font-bold">invoiced</span>
                          </>
                        )}
                      </div>
                      {hasConflict && (
                        <div className="mt-2 space-y-1">
                          {activeConflict.map((inv: any) => (
                            <div key={inv.id} className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 bg-amber-500/20 border border-amber-500/30 rounded-lg px-2 py-1 inline-flex items-center gap-1.5 mr-1.5 mb-1">
                              <AlertTriangle className="w-3 h-3" /> Already in {inv.invoice_number} ({inv.status})
                            </div>
                          ))}
                          <div className="text-[11px] text-muted-foreground font-medium">Locked — billing it again would duplicate that line. Open that invoice and use Refresh.</div>
                        </div>
                      )}
                    </div>
                    <span className="text-sm font-bold shrink-0 text-foreground">{fmt(task.billing_amount ?? task.billing_amount_inr ?? 0, task.currency || 'INR')}</span>
                  </label>
                    )
                  })}
              </div>

              {/* Summary + create */}
              <div className="mt-4 pt-4 border-t border-border/50 space-y-4">
                <div className="flex justify-between items-center">
                  <span className="text-sm font-semibold text-muted-foreground">{selectedCount} item{selectedCount !== 1 ? 's' : ''} selected</span>
                  <span className="text-base font-bold text-violet-600 dark:text-violet-400">{genTotalLabel}</span>
                </div>
                {genRefusal && (
                  <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{genRefusal}</span>
                  </div>
                )}
                <button onClick={createFromGenTasks} disabled={saving || selectedCount === 0 || !!genRefusal}
                  className="w-full py-3 bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2 transition shadow-sm hover:shadow-violet-500/25 disabled:hover:shadow-none">
                  <FileText className="w-4 h-4" />
                  {saving ? 'Creating…' : genTotal ? `Create Invoice · ${genTotalLabel}` : 'Create Invoice'}
                </button>
              </div>
            </div>
          )}

          {genTasks.length === 0 && !genLoading && genForm.client_id && (genNote ? (
            <div role={genNote.failed ? 'alert' : 'status'}
              className={cn("text-sm font-medium text-center px-4 py-10 rounded-2xl border border-dashed",
                genNote.failed
                  ? "text-red-600 dark:text-red-400 bg-red-500/5 border-red-500/30"
                  : "text-muted-foreground bg-secondary/30 border-border/60")}>
              {genNote.text}
            </div>
          ) : (
            <div className="text-sm font-medium text-muted-foreground text-center py-12 bg-secondary/30 rounded-2xl border border-dashed border-border/60">
              Click <span className="font-bold text-foreground">&quot;Fetch Done Tasks&quot;</span> to see available tasks
            </div>
          ))}
        </div>
      </div>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RIGHT PANEL — Batch Generate (Historical)
  // ─────────────────────────────────────────────────────────────────────────
  function renderBatchGeneratePanel() {
    // ── Apply filters + sort to raw groups ────────────────────────────────
    const minAmt = parseFloat(batchFilterMinAmount) || 0
    const visibleGroups = batchGroups
      .filter(g => {
        if (batchFilterClient && !g.client_name.toLowerCase().includes(batchFilterClient.toLowerCase())) return false
        if (batchFilterMonthFrom && g.month < batchFilterMonthFrom) return false
        if (batchFilterMonthTo   && g.month > batchFilterMonthTo)   return false
        if (minAmt > 0 && g.total < minAmt) return false
        return true
      })
      .sort((a, b) => {
        if (batchSortBy === 'client_asc')  return a.client_name.localeCompare(b.client_name) || a.month.localeCompare(b.month)
        if (batchSortBy === 'month_desc')  return b.month.localeCompare(a.month) || a.client_name.localeCompare(b.client_name)
        if (batchSortBy === 'amount_desc') return b.total - a.total
        // month_asc (default)
        return a.month.localeCompare(b.month) || a.client_name.localeCompare(b.client_name)
      })

    const selectedGroups = visibleGroups.filter(g => batchSelected.has(g.key))
    const totalInvoices  = selectedGroups.length
    const totalAmount    = selectedGroups.reduce((s, g) => s + g.total, 0)
    // Split the run by what it will actually do, so the button never promises
    // invoices it is not going to create.
    const addGroups      = selectedGroups.filter(g => batchAddsToExisting(g))
    const createCount    = totalInvoices - addGroups.length
    const needsReason    = addGroups.some(g => batchAddsToExisting(g)!.needsReason)
    const runLabel       = [
      createCount ? `Create ${createCount}` : '',
      addGroups.length ? `Update ${addGroups.length}` : '',
    ].filter(Boolean).join(' · ') || 'Nothing selected'

    const hasFilters = batchFilterClient || batchFilterMonthFrom || batchFilterMonthTo || batchFilterMinAmount
    const clearFilters = () => { setBatchFilterClient(''); setBatchFilterMonthFrom(''); setBatchFilterMonthTo(''); setBatchFilterMinAmount('') }

    return (
      <div className="flex flex-col h-full bg-background overflow-hidden">

        {/* Header */}
        <div className="px-5 py-4 border-b border-border/50 flex items-center justify-between bg-card">
          <div>
            <h3 className="font-bold text-base text-foreground tracking-tight flex items-center gap-2">
              <History className="w-4 h-4 text-emerald-500" />Batch Generate
            </h3>
            <p className="text-[11px] text-muted-foreground font-medium mt-1 leading-tight">Finds un-invoiced done tasks and puts them on the right invoice</p>
          </div>
          <button onClick={() => { setPanelMode('detail'); setBatchGroups([]) }} aria-label="Close panel" className="p-2 hover:bg-secondary/80 rounded-xl text-muted-foreground hover:text-foreground transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scan prompt */}
        {batchGroups.length === 0 && !batchLoading && (
          <div className="flex-1 flex flex-col items-center justify-center gap-5 px-6 text-center bg-secondary/30">
            <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 flex items-center justify-center border border-emerald-500/20 shadow-inner">
              <History className="w-8 h-8 text-emerald-500/60" />
            </div>
            <p className="text-sm font-medium text-muted-foreground max-w-[260px] leading-relaxed">
              Scans all <strong>Done</strong> tasks that are on no live invoice and groups them by client and billing month.
              A month whose invoice already went out is <strong>added to that invoice</strong> — only a month with no invoice gets a new one.
            </p>
            <button onClick={fetchBatchGroups}
              className="px-6 py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl transition shadow-sm hover:shadow-emerald-500/25">
              Scan Un-invoiced Tasks
            </button>
          </div>
        )}

        {batchLoading && (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-muted-foreground bg-secondary/30">
            <RefreshCw className="w-6 h-6 animate-spin text-emerald-500/50" />
            <span className="text-sm font-semibold">Scanning tasks…</span>
          </div>
        )}

        {!batchLoading && batchGroups.length > 0 && (
          <>
            {/* ── Filter bar ─────────────────────────────────────────────── */}
            <div className="px-5 pt-4 pb-3 border-b border-border/50 space-y-3 bg-card shadow-sm z-10 relative">

              {/* Row 1: Client search + Sort */}
              <div className="flex gap-3">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                  <input
                    type="text" placeholder="Filter by client…" aria-label="Filter by client" value={batchFilterClient}
                    onChange={e => setBatchFilterClient(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 text-sm bg-background border border-border/50 rounded-xl focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/20 transition shadow-sm"
                  />
                </div>
                <Select aria-label="Sort by" value={batchSortBy} onChange={e => setBatchSortBy(e.target.value as any)}
                  className="text-sm bg-background border border-border/50 rounded-xl px-3 py-2 focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/20 text-foreground font-medium shadow-sm cursor-pointer">
                  <option value="month_asc">Month ↑</option>
                  <option value="month_desc">Month ↓</option>
                  <option value="client_asc">Client A→Z</option>
                  <option value="amount_desc">Amount ↓</option>
                </Select>
              </div>

              {/* Row 2: Month range */}
              <div className="flex gap-3 items-center">
                <Calendar className="w-4 h-4 text-emerald-500/70 shrink-0" />
                <div className="flex gap-2 flex-1">
                  <input type="month" aria-label="From month" value={batchFilterMonthFrom}
                    onChange={e => setBatchFilterMonthFrom(e.target.value)}
                    className="flex-1 text-sm font-medium bg-background border border-border/50 rounded-xl px-3 py-1.5 focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/20 text-foreground transition shadow-sm"
                    title="From month"
                  />
                  <span className="text-muted-foreground/50 text-sm font-medium self-center">→</span>
                  <input type="month" aria-label="To month" value={batchFilterMonthTo}
                    onChange={e => setBatchFilterMonthTo(e.target.value)}
                    className="flex-1 text-sm font-medium bg-background border border-border/50 rounded-xl px-3 py-1.5 focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/20 text-foreground transition shadow-sm"
                    title="To month"
                  />
                </div>
                <div className="relative">
                  <IndianRupee className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                  <input type="number" placeholder="Min ₹" aria-label="Minimum amount in rupees" value={batchFilterMinAmount}
                    onChange={e => setBatchFilterMinAmount(e.target.value)}
                    className="w-24 pl-7 pr-3 py-1.5 text-sm font-medium bg-background border border-border/50 rounded-xl focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/20 transition shadow-sm"
                    title="Minimum invoice amount"
                  />
                </div>
                {hasFilters && (
                  <button onClick={clearFilters} aria-label="Clear all filters" className="p-1.5 text-red-500 hover:bg-red-500/10 rounded-lg transition-colors" title="Clear all filters">
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Quick month shortcuts */}
              <div className="flex gap-2 flex-wrap">
                {[
                  { label: '2023', from: '2023-01', to: '2023-12' },
                  { label: '2024', from: '2024-01', to: '2024-12' },
                  { label: '2025', from: '2025-01', to: '2025-12' },
                  { label: 'Q1 \'25', from: '2025-01', to: '2025-03' },
                  { label: 'Q2 \'25', from: '2025-04', to: '2025-06' },
                  { label: 'Q3 \'25', from: '2025-07', to: '2025-09' },
                  { label: 'Q4 \'25', from: '2025-10', to: '2025-12' },
                ].map(({ label, from, to }) => {
                  const active = batchFilterMonthFrom === from && batchFilterMonthTo === to
                  return (
                    <button key={label}
                      onClick={() => { setBatchFilterMonthFrom(active ? '' : from); setBatchFilterMonthTo(active ? '' : to) }}
                      className={`text-xs font-bold px-2.5 py-1 rounded-lg border transition ${active ? 'bg-emerald-500 border-emerald-600 text-white shadow-emerald-500/20' : 'bg-background border-border/50 text-muted-foreground hover:bg-secondary hover:border-border hover:text-foreground shadow-sm'}`}>
                      {label}
                    </button>
                  )
                })}
              </div>

              {/* Summary + select controls */}
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  {visibleGroups.length} / {batchGroups.length} groups
                  {hasFilters && <span className="text-amber-500 ml-1.5">(filtered)</span>}
                </span>
                <div className="flex gap-3 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                  <button className="hover:text-emerald-500 transition-colors" onClick={() => {
                    const next = new Set(batchSelected)
                    visibleGroups.forEach(g => next.add(g.key))
                    setBatchSelected(next)
                  }}>Select visible</button>
                  <span className="text-border">|</span>
                  <button className="hover:text-emerald-500 transition-colors" onClick={() => {
                    const next = new Set(batchSelected)
                    visibleGroups.forEach(g => next.delete(g.key))
                    setBatchSelected(next)
                  }}>Deselect visible</button>
                  <span className="text-border">|</span>
                  <button onClick={fetchBatchGroups} className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors ml-2 bg-secondary hover:bg-secondary/80 px-2 py-1 rounded-md border border-border/50">
                    <RefreshCw className="w-3 h-3" />Rescan
                  </button>
                </div>
              </div>
            </div>

            {/* ── Groups list ─────────────────────────────────────────────── */}
            <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
              {visibleGroups.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground text-sm font-medium bg-secondary/30 rounded-2xl border border-dashed border-border/60">
                  No groups match the current filters
                </div>
              ) : visibleGroups.map(group => {
                const checked  = batchSelected.has(group.key)
                const expanded = batchExpandedKey === group.key
                const [year, mon] = group.month.split('-')
                const monthLabel = new Date(`${group.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
                // Invoice is issued on the 1st of the NEXT month (billing cycle)
                const invoiceIssueDate = getInvoiceDateForTaskMonth(group.month)
                const invoiceYYMM = toSequenceMonth(invoiceIssueDate)
                const groupTasks = group.tasks || []
                // Where these tasks will actually go. `addsTo` means an invoice
                // the client already has takes them; a covering invoice that is
                // settled or in another currency cannot, so that month gets a
                // supplementary invoice and the row says so.
                const addsTo = batchAddsToExisting(group)
                const blockedCover = !addsTo && group.covering && group.covering.status !== 'draft'
                  ? group.covering : undefined
                return (
                  <div key={group.key}
                    className={`rounded-xl border transition shadow-sm ${checked ? 'bg-emerald-500/5 border-emerald-500/40 shadow-emerald-500/5' : 'bg-card border-border/50 hover:border-border/80'}`}>

                    {/* ── Group header row ── */}
                    <div className="flex items-center gap-3 p-3">
                      <input type="checkbox" checked={checked}
                        onChange={e => {
                          const next = new Set(batchSelected)
                          if (e.target.checked) next.add(group.key); else next.delete(group.key)
                          setBatchSelected(next)
                        }}
                        className="w-4 h-4 accent-emerald-500 cursor-pointer shrink-0"
                      />
                      <div className="flex-1 min-w-0 cursor-pointer" onClick={() => setBatchExpandedKey(expanded ? null : group.key)}>
                        <div className="text-sm font-semibold truncate text-foreground">{group.client_name}</div>
                        <div className="text-xs font-medium text-muted-foreground mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span className="text-foreground/80 bg-secondary px-1.5 py-0.5 rounded text-[10px] uppercase tracking-wider">{monthLabel}</span>
                          <span className="w-1 h-1 rounded-full bg-border"></span>
                          <span>{group.taskCount} task{group.taskCount !== 1 ? 's' : ''}</span>
                          {(group.expenses || []).length > 0 && (
                            <>
                              <span className="w-1 h-1 rounded-full bg-border"></span>
                              <span className="text-amber-500 font-bold">{group.expenses!.length} expense{group.expenses!.length > 1 ? 's' : ''}</span>
                            </>
                          )}
                        </div>
                        {addsTo && (
                          <div className="mt-1.5 text-[10px] font-bold uppercase tracking-wider text-sky-600 dark:text-sky-400 bg-sky-500/10 border border-sky-500/25 rounded-lg px-2 py-1 inline-flex items-center gap-1.5">
                            <RefreshCw className="w-3 h-3" />
                            Adds to {addsTo.invoice_number} ({addsTo.status}) — no new invoice
                          </div>
                        )}
                        {addsTo && (group.expenses || []).length > 0 && (
                          <div className="mt-1 text-[11px] text-muted-foreground font-medium">
                            {group.expenses!.length} expense{group.expenses!.length > 1 ? 's' : ''} stay behind — add them on {addsTo.invoice_number} if they belong there.
                          </div>
                        )}
                        {blockedCover && (
                          <div className="mt-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 bg-amber-500/15 border border-amber-500/25 rounded-lg px-2 py-1 inline-flex items-center gap-1.5">
                            <AlertTriangle className="w-3 h-3" />
                            {blockedCover.invoice_number} is {blockedCover.status} — this becomes a second invoice for {monthLabel}
                          </div>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-sm font-bold text-emerald-600 dark:text-emerald-400">{fmt((addsTo ? group.total : group.total + (group.expenses || []).reduce((s, e) => s + e.amount_inr, 0)), group.currency as any)}</div>
                        <div className="text-[11px] font-mono font-medium mt-0.5">
                          {addsTo
                            ? <span className="text-sky-600 dark:text-sky-400">→ {addsTo.invoice_number}</span>
                            : <span className="text-muted-foreground">INV-{invoiceYYMM}-NNN</span>}
                        </div>
                      </div>
                      {/* Expand toggle */}
                      <button
                        onClick={() => setBatchExpandedKey(expanded ? null : group.key)}
                        title={expanded ? 'Collapse tasks' : 'Preview tasks'}
                        className={`shrink-0 p-1.5 rounded-lg transition-colors ${expanded ? 'text-emerald-500 bg-emerald-500/10' : 'text-muted-foreground hover:text-foreground hover:bg-secondary'}`}>
                        {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>

                    {/* ── Expanded task list ── */}
                    {expanded && (
                      <div className="border-t border-border/50 mx-3 mb-3 pt-3 space-y-1">
                        {groupTasks.length === 0 ? (
                          <p className="text-xs font-medium text-muted-foreground px-2 py-2 bg-secondary/50 rounded-lg text-center">No task details available</p>
                        ) : groupTasks.map((t, i) => (
                          <div key={t.id}
                            className="flex items-center gap-3 px-3 py-2 rounded-lg bg-background hover:bg-secondary/50 transition-colors group border border-transparent hover:border-border/50">
                            <span className="text-[10px] font-bold text-muted-foreground/50 font-mono w-4 text-right shrink-0">{i + 1}</span>
                            <div className="flex-1 min-w-0">
                              <div className="text-xs font-semibold text-foreground/90 truncate">{t.title}</div>
                              <div className="text-[10px] font-medium text-muted-foreground mt-0.5 flex items-center gap-1">
                                <Calendar className="w-3 h-3 text-muted-foreground/70" />
                                {t.task_date ? new Date(t.task_date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'}
                              </div>
                            </div>
                            <div className="text-xs font-bold text-foreground/80 shrink-0 tabular-nums">
                              {t.billing_amount_inr > 0 ? fmt(t.billing_amount_inr, t.currency as any) : <span className="text-muted-foreground/40 font-normal">—</span>}
                            </div>
                          </div>
                        ))}
                        {/* Expense entries for this month */}
                        {(group.expenses || []).map(exp => (
                          <div key={exp.id} className="flex items-center gap-3 px-3 py-2 rounded-lg bg-amber-500/5 border border-amber-500/20">
                            <span className="text-[10px] font-bold text-amber-500/50 font-mono w-4 text-right shrink-0 flex justify-center">
                              <ShoppingBag className="w-3 h-3" />
                            </span>
                            <div className="flex-1 min-w-0">
                              <div className="text-xs font-bold text-amber-600 dark:text-amber-400 truncate">{exp.description || 'Expense'}</div>
                              <div className="text-[10px] font-medium text-muted-foreground mt-0.5 flex items-center gap-1">
                                <Calendar className="w-3 h-3 text-muted-foreground/70" />
                                {exp.entry_date ? new Date(exp.entry_date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'}
                              </div>
                            </div>
                            <div className="text-xs font-bold text-amber-600 dark:text-amber-400 shrink-0 tabular-nums">
                              {fmt(exp.amount_inr, 'INR')}
                            </div>
                          </div>
                        ))}
                        {/* Group total */}
                        <div className="flex items-center justify-between px-3 pt-2.5 mt-2 border-t border-border/50">
                          <span className="text-xs font-semibold text-muted-foreground">{groupTasks.length} tasks{(group.expenses || []).length > 0 ? ` + ${group.expenses!.length} expense${group.expenses!.length > 1 ? 's' : ''}` : ''} · subtotal</span>
                          <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400">{fmt(group.total + (group.expenses || []).reduce((s, e) => s + e.amount_inr, 0), group.currency as any)}</span>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {/* ── Progress bar (while generating) ────────────────────────── */}
            {batchGenerating && (
              <div className="px-5 pb-4 pt-2">
                <div className="bg-card border border-border/50 rounded-xl p-4 shadow-sm relative overflow-hidden">
                  <div className="absolute inset-0 bg-emerald-500/5 animate-pulse"></div>
                  <div className="flex items-center justify-between mb-3 text-xs font-bold text-foreground relative z-10">
                    <span className="flex items-center gap-1.5"><RefreshCw className="w-3.5 h-3.5 text-emerald-500 animate-spin" /> Generating invoices…</span>
                    <span className="text-emerald-600 dark:text-emerald-400">{batchDone} / {totalInvoices}</span>
                  </div>
                  <div className="h-2 bg-secondary rounded-full overflow-hidden relative z-10">
                    <div className="h-full bg-emerald-500 transition-[width] duration-300 rounded-full"
                      style={{ width: totalInvoices > 0 ? `${Math.round((batchDone / totalInvoices) * 100)}%` : '0%' }} />
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {/* ── Footer ───────────────────────────────────────────────────────── */}
        {!batchLoading && batchGroups.length > 0 && (
          <div className="px-5 py-4 border-t border-border/50 space-y-3 bg-card">
            {/* Adding lines to an invoice the client already has is recorded in
                that invoice's edit history, and the history is only worth
                keeping if the reason says something true. One reason covers the
                run; each invoice gets its own log entry. */}
            {needsReason && (
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  Reason for changing {addGroups.length} sent invoice{addGroups.length !== 1 ? 's' : ''}
                </label>
                <input type="text" aria-label="Reason for changing sent invoices" value={batchReason} onChange={e => setBatchReason(e.target.value)}
                  placeholder="Why is this work being added now?"
                  className="w-full px-3 py-2 text-sm bg-background border border-border/50 rounded-xl focus:outline-none focus:border-sky-500/50 focus:ring-1 focus:ring-sky-500/20 transition shadow-sm" />
              </div>
            )}
            <div className="flex items-center justify-between gap-4">
              <div className="text-xs font-medium text-muted-foreground">
                <span className="font-bold text-foreground text-sm">{totalInvoices}</span> selected
                {totalInvoices > 0 && <span className="ml-2 font-bold text-emerald-600 dark:text-emerald-400 text-sm">{fmt(totalAmount)}</span>}
              </div>
              <button onClick={runBatchGenerate} disabled={batchGenerating || totalInvoices === 0 || (needsReason && !batchReason.trim())}
                className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold rounded-xl transition shadow-sm hover:shadow-emerald-500/25 disabled:opacity-50 disabled:hover:shadow-none disabled:cursor-not-allowed">
                <Zap className="w-4 h-4" />
                {batchGenerating ? `Working… (${batchDone}/${totalInvoices})` : runLabel}
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RIGHT PANEL — Statement Generator
  // ─────────────────────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────────────────────
  // RIGHT PANEL — Discount Analytics
  // ─────────────────────────────────────────────────────────────────────────
  function renderDiscountsPanel() {
    // ── Discount tab data ──────────────────────────────────────────────────
    const discRows = discFilterClient
      ? discAnalytics.filter((d: any) => d.client?.id === discFilterClient)
      : discAnalytics
    const totalDiscGiven = discRows.reduce((s: number, d: any) => s + (d.discount_amount || 0), 0)
    // A discount is in its invoice's currency. One figure with a rupee sign
    // added dollars to rupees (₹1,000 and $50 read "₹1,050.00"), so each
    // currency is totalled and written on its own.
    const discLabel = (rows: any[]) => joinCurrencyTotals(
      totalsByCurrency(rows, (d: any) => d.discount_amount, discountEntryCurrency),
      (n, c) => fmt(n, c as Currency), fmt(0))
    const discOneCurrency = totalsByCurrency(discAnalytics, (d: any) => d.discount_amount, discountEntryCurrency).length <= 1
    const loadFailed = (key: string, what: string, retry: () => void) => analyticsFailed.has(key) ? (
      <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2.5 text-xs font-medium text-red-600 dark:text-red-400">
        <span>Could not load {what}. This does not mean there are none.</span>
        <button type="button" onClick={retry}
          className="shrink-0 rounded-md border border-red-500/30 px-2 py-1 font-semibold hover:bg-red-500/10">Try again</button>
      </div>
    ) : null
    const avgDiscPct     = discRows.length > 0
      ? discRows.reduce((s: number, d: any) => s + (d.discount_percentage || 0), 0) / discRows.length : 0
    const discClients = Array.from(new Map(
      discAnalytics.filter((d: any) => d.client).map((d: any) => [d.client.id, d.client])
    ).values())

    // ── Bad debt tab data (from invoices already in state) ─────────────────
    const badDebtInvoices = invoices.filter(i => i.status === 'bad_debt')
    // Grand totals across all clients/currencies → INR. (Per-client rows below
    // keep their own currency.)
    const totalBadDebt    = badDebtInvoices.reduce((s, i) => s + invTotalInr(i), 0)
    const badDebtUnpaid   = badDebtInvoices.reduce((s, i) => s + balanceDueInr(i), 0)
    const bdByClient      = Object.values(
      badDebtInvoices.reduce((map: any, inv) => {
        const id = inv.client_id
        if (!map[id]) map[id] = { name: inv.client?.name || '—', total: 0, unpaid: 0, count: 0, invoices: [], currency: inv.currency || 'INR' }
        map[id].total  += inv.total_amount || 0
        map[id].unpaid += Math.max(0, (inv.total_amount || 0) - (inv.paid_amount || 0))
        map[id].count  += 1
        map[id].invoices.push(inv)
        return map
      }, {})
    ).sort((a: any, b: any) => b.unpaid - a.unpaid)

    // ── Overdue aging tab data ─────────────────────────────────────────────
    // Sent and part-paid only (a draft is not overdue), and every amount below
    // in INR: the buckets used to add AED invoices as rupees while the total
    // beside them converted, so the two disagreed (audit 2026-10-23).
    const overdueInvs = invoices.filter(i => ['sent', 'partial', 'overdue'].includes(i.status)
      && isOverdue(i.due_date || '', i.status, i.issue_date))
    const today       = new Date()
    function ageBucket(dueDate: string) {
      const days = Math.floor((today.getTime() - new Date(dueDate + 'T00:00:00').getTime()) / 86400000)
      if (days <= 30)  return { label: '1–30 days', color: 'text-amber-400', bg: 'bg-amber-500/10 border-amber-500/20' }
      if (days <= 60)  return { label: '31–60 days', color: 'text-orange-400', bg: 'bg-orange-500/10 border-orange-500/20' }
      if (days <= 90)  return { label: '61–90 days', color: 'text-red-400', bg: 'bg-red-500/10 border-red-500/20' }
      return { label: '90+ days', color: 'text-red-600', bg: 'bg-red-600/15 border-red-600/30' }
    }
    const overdueFiltered = analyticsFilterClient
      ? overdueInvs.filter(i => i.client_id === analyticsFilterClient) : overdueInvs
    const totalOverdue  = overdueFiltered.reduce((s, i) => s + balanceDueInr(i), 0)
    const overdueByAge  = overdueFiltered.reduce((map: any, inv) => {
      // No due date → net-30 from the issue date (the same fallback isOverdue uses).
      const due = inv.due_date || addDaysISO(inv.issue_date || todayISO(), 30)
      const b = ageBucket(due).label
      if (!map[b]) map[b] = { ...ageBucket(due), total: 0, count: 0 }
      map[b].total += balanceDueInr(inv)
      map[b].count += 1; return map
    }, {})
    const overdueByClient = Object.values(
      overdueFiltered.reduce((map: any, inv) => {
        const id = inv.client_id
        if (!map[id]) map[id] = { name: inv.client?.name || '—', total: 0, oldest: inv.due_date || '', invoices: [] }
        map[id].total += balanceDueInr(inv)
        if ((inv.due_date || '') < map[id].oldest) map[id].oldest = inv.due_date || ''
        map[id].invoices.push(inv); return map
      }, {})
    ).sort((a: any, b: any) => b.total - a.total)

    // ── Advance payments tab ───────────────────────────────────────────────
    const advFiltered    = analyticsFilterClient
      ? advancePayments.filter((p: any) => p.invoice?.client_id === analyticsFilterClient) : advancePayments
    const totalAdvance   = advFiltered.reduce((s: number, p: any) => s + (p.amount || 0), 0)

    // ── Job losses tab data ────────────────────────────────────────────────
    const lossFiltered   = analyticsFilterClient
      ? jobLosses.filter((j: any) => j.client?.id === analyticsFilterClient) : jobLosses
    const totalLoss      = lossFiltered.reduce((s: number, j: any) => s + (j.loss_amount || 0), 0)
    const lossClients    = Array.from(new Map(
      jobLosses.filter((j: any) => j.client).map((j: any) => [j.client.id, j.client])
    ).values())

    // ── Tab colors ─────────────────────────────────────────────────────────
    const TABS = [
      { id: 'discounts'  as const, label: 'Discounts',  color: 'text-orange-400', active: 'bg-orange-500/20 border-orange-500/40 text-orange-700 dark:text-orange-300', count: discAnalytics.length },
      { id: 'bad_debts'  as const, label: 'Bad Debts',  color: 'text-red-400',    active: 'bg-red-500/20 border-red-500/40 text-red-700 dark:text-red-300',          count: badDebtInvoices.length },
      { id: 'job_losses' as const, label: 'Job Losses', color: 'text-rose-400',   active: 'bg-rose-500/20 border-rose-500/40 text-rose-700 dark:text-rose-300',       count: jobLosses.length },
      { id: 'overdue'    as const, label: 'Overdue',    color: 'text-amber-400',  active: 'bg-amber-500/20 border-amber-500/40 text-amber-700 dark:text-amber-300',    count: overdueInvs.length },
      { id: 'advances'   as const, label: 'Advances',   color: 'text-blue-400',   active: 'bg-blue-500/20 border-blue-500/40 text-blue-700 dark:text-blue-300',       count: advancePayments.length },
      { id: 'expenses'   as const, label: 'Expenses',   color: 'text-amber-400',  active: 'bg-amber-500/20 border-amber-500/40 text-amber-700 dark:text-amber-300',    count: expenseReport.length },
    ]

    return (
      <div className="flex flex-col h-full bg-background overflow-hidden relative">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border/40 flex items-center justify-between shrink-0">
          <div>
            <h3 className="font-semibold text-base flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-violet-400" />Financial Analytics
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">Discounts · Bad debts · Overdue aging · Advances</p>
          </div>
          <button onClick={() => setPanelMode('detail')} aria-label="Close panel" className="p-2 hover:bg-foreground/5 rounded-full text-muted-foreground hover:text-foreground transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab bar */}
        <div className="flex gap-2 px-4 pt-3 pb-0 border-b border-border/40 bg-foreground/[0.01] overflow-x-auto hide-scrollbar shrink-0">
          {TABS.map(t => (
            <button key={t.id}
              onClick={() => {
                setAnalyticsTab(t.id)
                if (t.id === 'advances')  loadAdvancePayments()
                if (t.id === 'job_losses') loadJobLosses()
                if (t.id === 'expenses')  loadExpenseReport()
              }}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-lg border border-b-0 transition-colors shrink-0 ${analyticsTab === t.id ? t.active : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-foreground/5'}`}>
              {t.label}
              {t.count > 0 && (
                <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${analyticsTab === t.id ? 'bg-background/20 shadow-sm' : 'bg-foreground/[0.06]'}`}>{t.count}</span>
              )}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">

          {/* ═══ DISCOUNTS TAB ════════════════════════════════════════════════ */}
          {analyticsTab === 'discounts' && (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-orange-500/10 border border-orange-500/20 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-orange-400/70 mb-0.5">Total Given</div>
                  <div className="text-sm font-bold text-orange-700 dark:text-orange-300">{discLabel(discRows)}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Entries</div>
                  <div className="text-sm font-bold">{discRows.length}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Avg %</div>
                  <div className="text-sm font-bold">{avgDiscPct.toFixed(1)}%</div>
                </div>
              </div>

              {/* Filter */}
              <FilterDropdown
                options={discClients.map((c: any) => {
                  const own = discAnalytics.filter((d: any) => d.client?.id === c.id)
                  return { value: c.id, label: `${c.name} — ${own.length} · ${discLabel(own)}` }
                })}
                value={discFilterClient}
                onChange={setDiscFilterClient}
                placeholder={`All Clients (${discAnalytics.length} entries)`}
                sortKey="clients"
                className="w-full"
                maxLabelWidth="max-w-full"
              />

              {/* Per-client bars */}
              {!discFilterClient && discClients.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider">By Client</div>
                  {discClients.map((c: any) => {
                    const cRows  = discAnalytics.filter((d: any) => d.client?.id === c.id)
                    const cTotal = cRows.reduce((s: number, d: any) => s + (d.discount_amount || 0), 0)
                    const cAvg   = cRows.length > 0 ? cRows.reduce((s: number, d: any) => s + (d.discount_percentage || 0), 0) / cRows.length : 0
                    // A share of the total only means something within one currency.
                    const pct    = discOneCurrency && totalDiscGiven > 0 ? (cTotal / totalDiscGiven) * 100 : 0
                    return (
                      <div key={c.id} onClick={() => setDiscFilterClient(c.id)}
                        className="p-2.5 bg-foreground/[0.02] rounded-lg border border-border/30 hover:border-orange-500/30 cursor-pointer transition-colors">
                        <div className="flex items-center justify-between mb-1.5">
                          <div>
                            <div className="text-xs font-medium">{c.name}</div>
                            <div className="text-[10px] text-muted-foreground">{cRows.length} discount{cRows.length !== 1 ? 's' : ''} · avg {cAvg.toFixed(1)}%</div>
                          </div>
                          <div className="text-sm font-semibold text-orange-400">{discLabel(cRows)}</div>
                        </div>
                        {discOneCurrency && (
                          <div className="h-1 bg-foreground/[0.06] rounded-full overflow-hidden">
                            <div className="h-full bg-orange-400/60 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {/* Entries list */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider">
                    {discFilterClient ? `${discRows.length} entries · ${discLabel(discRows)} total` : 'All Entries'}
                  </div>
                  {discFilterClient && (
                    <button onClick={() => setDiscFilterClient('')} className="text-[10px] text-orange-400 hover:text-orange-700 dark:text-orange-300">Clear ×</button>
                  )}
                </div>
                {loadFailed('discounts', 'the discount entries', () => { void loadDiscountAnalytics(true) })}
                {discAnalyticsLoading ? (
                  <div className="py-8 text-center text-xs text-muted-foreground">Loading…</div>
                ) : discRows.length === 0 ? (
                  analyticsFailed.has('discounts') ? null :
                  <div className="py-8 text-center text-xs text-muted-foreground bg-foreground/[0.02] rounded-xl border border-dashed border-border/40">No discounts recorded yet</div>
                ) : (
                  <div className="space-y-2">
                    {discRows.map((d: any, i: number) => (
                      <div key={d.id || i} className="p-3 bg-foreground/[0.02] rounded-xl border border-border/30 hover:border-orange-500/20 transition-colors">
                        <div className="flex items-start justify-between gap-2 mb-1">
                          <div className="min-w-0">
                            <div className="text-xs font-medium">{d.client?.name || '—'}</div>
                            <div className="text-[10px] text-muted-foreground font-mono">{d.invoice?.invoice_number || '—'}</div>
                          </div>
                          <div className="flex items-start gap-2 shrink-0">
                            <div className="text-right">
                              <div className="text-sm font-bold text-orange-400">{fmt(d.discount_amount || 0, discountEntryCurrency(d) as Currency)}</div>
                              {(d.discount_percentage || 0) > 0 && (
                                <div className="text-[10px] text-muted-foreground">{(d.discount_percentage || 0).toFixed(1)}% off</div>
                              )}
                            </div>
                            {/* Removing an entry can change the invoice's discount, which needs
                                the same right as every other change to it. */}
                            {can('billing.edit') && !permUser.isViewAs && (
                              <button
                                onClick={() => requestRemoveDiscountLog(d)}
                                disabled={removingDiscountId !== null}
                                title="Remove this discount entry"
                                aria-label={`Remove the discount entry of ${d.invoice?.invoice_number || 'this invoice'}`}
                                className="mt-0.5 p-1.5 text-red-400/70 hover:text-red-400 hover:bg-red-500/10 rounded transition-colors disabled:opacity-40">
                                {removingDiscountId === d.id
                                  ? <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                  : <Trash2 className="w-3.5 h-3.5" />}
                              </button>
                            )}
                          </div>
                        </div>
                        {d.reason && d.reason !== 'No reason provided' && (
                          <div className="text-[10px] text-muted-foreground italic bg-foreground/[0.02] px-2 py-1 rounded">{d.reason}</div>
                        )}
                        <div className="text-[10px] text-muted-foreground/50 mt-1">
                          {new Date(d.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ═══ BAD DEBTS TAB ════════════════════════════════════════════════ */}
          {analyticsTab === 'bad_debts' && (
            <>
              {/* Summary */}
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-red-400/70 mb-0.5">Total Written Off</div>
                  <div className="text-sm font-bold text-red-700 dark:text-red-300">{fmt(totalBadDebt)}</div>
                </div>
                <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-red-400/70 mb-0.5">Unrecovered</div>
                  <div className="text-sm font-bold text-red-700 dark:text-red-300">{fmt(badDebtUnpaid)}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Invoices</div>
                  <div className="text-sm font-bold">{badDebtInvoices.length}</div>
                </div>
              </div>

              {badDebtInvoices.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground bg-foreground/[0.02] rounded-xl border border-dashed border-border/40">
                  <BadgeCheck className="w-6 h-6 mx-auto mb-2 opacity-30" />
                  No bad debt invoices — great financial health!
                </div>
              ) : (
                <>
                  {/* By client */}
                  {bdByClient.length > 0 && (
                    <div>
                      <div className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider mb-2">By Client</div>
                      <div className="space-y-1.5">
                        {(bdByClient as any[]).map((c: any, i) => (
                          <div key={i} className="p-2.5 bg-red-500/5 rounded-lg border border-red-500/20">
                            <div className="flex items-center justify-between mb-1">
                              <div>
                                <div className="text-xs font-medium">{c.name}</div>
                                <div className="text-[10px] text-muted-foreground">{c.count} invoice{c.count !== 1 ? 's' : ''}</div>
                              </div>
                              <div className="text-right">
                                <div className="text-sm font-bold text-red-400">{fmt(c.unpaid, c.currency)}</div>
                                {c.total !== c.unpaid && (
                                  <div className="text-[10px] text-muted-foreground">of {fmt(c.total, c.currency)} billed</div>
                                )}
                              </div>
                            </div>
                            {/* Invoice list for this client */}
                            <div className="space-y-1 mt-1.5">
                              {c.invoices.map((inv: Invoice) => (
                                <div key={inv.id} onClick={() => { selectInvoice(inv.id); setPanelMode('detail') }}
                                  className="flex items-center justify-between text-[10px] px-2 py-1 bg-red-500/5 rounded cursor-pointer hover:bg-red-500/10 transition-colors">
                                  <span className="font-mono text-muted-foreground">{inv.invoice_number}</span>
                                  <span className="text-muted-foreground">{fmtDate(inv.issue_date)}</span>
                                  <span className="text-red-400 font-semibold">
                                    {fmt(Math.max(0, (inv.total_amount || 0) - (inv.paid_amount || 0)), inv.currency)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Recovery rate */}
                  {totalBadDebt > 0 && (
                    <div className="bg-foreground/[0.03] rounded-xl border border-border/40 p-3">
                      <div className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider mb-2">Recovery Rate</div>
                      <div className="flex items-center justify-between text-sm mb-1.5">
                        <span className="text-green-400">Recovered</span>
                        <span className="font-semibold text-green-400">{fmt(totalBadDebt - badDebtUnpaid)}</span>
                      </div>
                      <div className="h-2 bg-foreground/[0.06] rounded-full overflow-hidden">
                        <div className="h-full bg-green-500/60 rounded-full transition-[width]"
                          style={{ width: `${totalBadDebt > 0 ? ((totalBadDebt - badDebtUnpaid) / totalBadDebt) * 100 : 0}%` }} />
                      </div>
                      <div className="text-[10px] text-muted-foreground mt-1">
                        {totalBadDebt > 0 ? (((totalBadDebt - badDebtUnpaid) / totalBadDebt) * 100).toFixed(1) : 0}% of bad debt recovered
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {/* ═══ JOB LOSSES TAB ══════════════════════════════════════════════ */}
          {analyticsTab === 'job_losses' && (
            <>
              {/* Header row with refresh */}
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-rose-400">Cancelled Job Losses</span>
                <button
                  onClick={() => loadJobLosses(true)}
                  disabled={jobLossesLoading}
                  className="flex items-center gap-1 px-2 py-1 text-[10px] text-muted-foreground hover:text-foreground bg-foreground/[0.04] hover:bg-foreground/[0.08] border border-border/40 rounded-lg transition-colors disabled:opacity-50">
                  <RefreshCw size={10} className={jobLossesLoading ? 'animate-spin' : ''} />
                  {jobLossesLoading ? 'Loading…' : 'Refresh'}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="bg-rose-500/10 border border-rose-500/20 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-rose-400/70 mb-0.5">Total Loss</div>
                  <div className="text-sm font-bold text-rose-700 dark:text-rose-300">{fmt(totalLoss)}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Jobs</div>
                  <div className="text-sm font-bold">{lossFiltered.length}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Clients</div>
                  <div className="text-sm font-bold">{new Set(lossFiltered.map((j: any) => j.client?.id)).size}</div>
                </div>
              </div>

              {/* By cancellation type */}
              {lossFiltered.length > 0 && (() => {
                const byType = lossFiltered.reduce((m: any, j: any) => {
                  const k = j.cancelled_by || 'unknown'
                  if (!m[k]) m[k] = { total: 0, count: 0 }
                  m[k].total += j.loss_amount || 0; m[k].count += 1; return m
                }, {})
                const typeLabels: any = { client: '👤 Client Cancellation', company: '🏢 Company Decision', no_show: '🚫 No-show', unknown: '❓ Unrecorded' }
                const typeColors: any = { client: 'text-amber-400', company: 'text-blue-400', no_show: 'text-red-400', unknown: 'text-muted-foreground' }
                return (
                  <div className="grid grid-cols-3 gap-1.5">
                    {Object.entries(byType).map(([type, data]: any) => (
                      <div key={type} className="bg-foreground/[0.02] border border-border/30 rounded-lg p-2 text-center">
                        <div className={`text-[10px] font-medium ${typeColors[type]}`}>{typeLabels[type]}</div>
                        <div className="text-xs font-bold mt-0.5">{fmt(data.total)}</div>
                        <div className="text-[9px] text-muted-foreground">{data.count} job{data.count !== 1 ? 's' : ''}</div>
                      </div>
                    ))}
                  </div>
                )
              })()}

              {/* Filter by client — always show when there are any losses */}
              {lossClients.length > 0 && (
                <FilterDropdown
                  options={lossClients.map((c: any) => {
                    const cJobs = jobLosses.filter((j: any) => j.client?.id === c.id)
                    const t = cJobs.reduce((s: number, j: any) => s + (j.loss_amount || 0), 0)
                    return { value: c.id, label: `${c.name} — ${cJobs.length} job${cJobs.length !== 1 ? 's' : ''} · ${fmt(t)}` }
                  })}
                  value={analyticsFilterClient}
                  onChange={setAnalyticsFilterClient}
                  placeholder={`All Clients (${jobLosses.length} jobs · ${fmt(jobLosses.reduce((s: number, j: any) => s + (j.loss_amount || 0), 0))})`}
                  sortKey="clients"
                  className="w-full"
                  maxLabelWidth="max-w-full"
                />
              )}

              {loadFailed('job_losses', 'the job losses', () => { void loadJobLosses(true) })}
              {jobLossesLoading ? (
                <div className="py-8 text-center text-xs text-muted-foreground">Loading job losses…</div>
              ) : lossFiltered.length === 0 ? (
                analyticsFailed.has('job_losses') ? null :
                <div className="py-10 text-center text-xs text-muted-foreground bg-foreground/[0.02] rounded-xl border border-dashed border-border/40">
                  No job losses recorded yet.<br/>
                  <span className="text-[10px] opacity-60">Losses are recorded when you cancel a task and mark employee pay as honored.</span>
                </div>
              ) : (
                <div className="space-y-2">
                  {lossFiltered.map((job: any, i: number) => {
                    const byLabel: any = { client: '👤 Client', company: '🏢 Company', no_show: '🚫 No-show' }
                    return (
                      <div key={job.id || i} className="p-3 bg-rose-500/5 rounded-xl border border-rose-500/20">
                        <div className="flex items-start justify-between gap-2 mb-1.5">
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold">{job.title}</div>
                            <div className="text-[10px] text-muted-foreground mt-0.5 flex items-center gap-2 flex-wrap">
                              <span>{job.client?.name || '—'}</span>
                              {job.service?.name && <span>· {job.service.name}</span>}
                              <span>· {fmtDate(job.task_date)}</span>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-sm font-bold text-rose-400">{fmt(job.loss_amount || 0)}</div>
                            <div className="text-[10px] text-muted-foreground">of {fmt(job.billing_amount_inr || 0)} billed</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap text-[10px]">
                          {job.cancelled_by && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/20">
                              {byLabel[job.cancelled_by] || job.cancelled_by}
                            </span>
                          )}
                          {(job.completion_pct || 0) > 0 && (
                            <span className="text-muted-foreground">{job.completion_pct}% completed</span>
                          )}
                          {job.honor_contributions !== false && (
                            <span className="text-green-400">✓ Employees paid</span>
                          )}
                        </div>
                        {/* Completion bar */}
                        {(job.completion_pct || 0) > 0 && (
                          <div className="mt-2 h-1 bg-foreground/[0.06] rounded-full overflow-hidden">
                            <div className="h-full bg-rose-500/50 rounded-full" style={{ width: `${job.completion_pct}%` }} />
                          </div>
                        )}
                        {job.cancellation_notes && (
                          <div className="text-[10px] text-muted-foreground italic mt-1.5 bg-foreground/[0.02] px-2 py-1 rounded">
                            {job.cancellation_notes}
                          </div>
                        )}

                        {/* Employee earnings breakdown */}
                        {(job.contributions || []).length > 0 && (
                          <div className="mt-2">
                            <button
                              onClick={e => { e.preventDefault(); setExpandedLossId(expandedLossId === job.id ? null : job.id) }}
                              className="text-[10px] text-rose-400/70 hover:text-rose-400 flex items-center gap-1 transition-colors">
                              {expandedLossId === job.id ? '▲' : '▼'}
                              Employee Earnings ({(job.contributions || []).length} employee{(job.contributions || []).length !== 1 ? 's' : ''})
                              · {fmt((job.contributions || []).reduce((s: number, c: any) => s + (c.earnings_inr || 0), 0))} total
                            </button>
                            {expandedLossId === job.id && (
                              <div className="mt-1.5 space-y-1 border-t border-rose-500/15 pt-1.5">
                                {(job.contributions || []).map((c: any, ci: number) => (
                                  <div key={ci} className="flex items-center justify-between text-[10px] px-2 py-1 bg-foreground/[0.03] rounded">
                                    <span className="text-foreground font-medium">
                                      {dn(c.employee) || '—'}
                                    </span>
                                    <span className={job.honor_contributions !== false ? 'text-green-400 font-semibold' : 'text-muted-foreground line-through'}>
                                      {fmt(c.earnings_inr || 0)}
                                      {job.honor_contributions !== false ? ' ✓ paid' : ' ✗ not paid'}
                                    </span>
                                  </div>
                                ))}
                                <div className="flex items-center justify-between text-[10px] px-2 py-1 border-t border-rose-500/15 font-semibold">
                                  <span className="text-rose-400">Total employee cost</span>
                                  <span className="text-rose-400">
                                    {fmt((job.contributions || []).reduce((s: number, c: any) => s + (c.earnings_inr || 0), 0))}
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                        {(job.contributions || []).length === 0 && job.honor_contributions !== false && (
                          <div className="text-[10px] text-muted-foreground mt-1.5 italic">
                            No contribution scores recorded for this task yet
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}

          {/* ═══ OVERDUE AGING TAB ════════════════════════════════════════════ */}
          {analyticsTab === 'overdue' && (
            <>
              {/* Summary */}
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-amber-400/70 mb-0.5">Total Overdue</div>
                  <div className="text-sm font-bold text-amber-700 dark:text-amber-300">{fmt(totalOverdue)}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Invoices</div>
                  <div className="text-sm font-bold">{overdueFiltered.length}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Clients</div>
                  <div className="text-sm font-bold">{overdueByClient.length}</div>
                </div>
              </div>

              {/* Client filter */}
              <FilterDropdown
                options={(overdueByClient as any[]).map((c: any) => ({
                  value: overdueInvs.find((inv: any) => inv.client?.name === c.name)?.client_id || '',
                  label: `${c.name} — ${fmt(c.total)}`,
                }))}
                value={analyticsFilterClient}
                onChange={setAnalyticsFilterClient}
                placeholder="All Clients"
                sortKey="clients"
                className="w-full"
                maxLabelWidth="max-w-full"
              />

              {overdueFiltered.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground bg-foreground/[0.02] rounded-xl border border-dashed border-border/40">
                  <CheckCircle className="w-6 h-6 mx-auto mb-2 opacity-30" />
                  No overdue invoices!
                </div>
              ) : (
                <>
                  {/* Age buckets */}
                  <div>
                    <div className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider mb-2">Aging Buckets</div>
                    <div className="space-y-1.5">
                      {['1–30 days', '31–60 days', '61–90 days', '90+ days'].map(label => {
                        const bucket = overdueByAge[label]
                        if (!bucket) return null
                        return (
                          <div key={label} className={`flex items-center justify-between p-2.5 rounded-lg border ${bucket.bg}`}>
                            <div>
                              <div className={`text-xs font-semibold ${bucket.color}`}>{label}</div>
                              <div className="text-[10px] text-muted-foreground">{bucket.count} invoice{bucket.count !== 1 ? 's' : ''}</div>
                            </div>
                            <div className={`text-sm font-bold ${bucket.color}`}>{fmt(bucket.total)}</div>
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  {/* By client */}
                  <div>
                    <div className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider mb-2">By Client (worst first)</div>
                    <div className="space-y-2">
                      {(overdueByClient as any[]).map((c: any, i) => {
                        const oldest = c.oldest ? Math.floor((today.getTime() - new Date(c.oldest + 'T00:00:00').getTime()) / 86400000) : 0
                        const bucket = c.oldest ? ageBucket(c.oldest) : null
                        return (
                          <div key={i} className="p-2.5 bg-foreground/[0.02] rounded-lg border border-border/30">
                            <div className="flex items-center justify-between mb-1.5">
                              <div>
                                <div className="text-xs font-medium">{c.name}</div>
                                <div className="text-[10px] text-muted-foreground">
                                  {c.invoices.length} invoice{c.invoices.length !== 1 ? 's' : ''}
                                  {oldest > 0 && <span className={` ml-1 ${bucket?.color}`}>· oldest {oldest}d overdue</span>}
                                </div>
                              </div>
                              <div className="text-sm font-bold text-amber-400">{fmt(c.total)}</div>
                            </div>
                            <div className="space-y-1">
                              {c.invoices.sort((a: Invoice, b: Invoice) => (a.due_date || '').localeCompare(b.due_date || '')).map((inv: Invoice) => {
                                const daysOver = inv.due_date
                                  ? Math.floor((today.getTime() - new Date(inv.due_date + 'T00:00:00').getTime()) / 86400000) : 0
                                const bkt = inv.due_date ? ageBucket(inv.due_date) : null
                                return (
                                  <div key={inv.id} onClick={() => { selectInvoice(inv.id); setPanelMode('detail') }}
                                    className="flex items-center justify-between text-[10px] px-2 py-1 bg-foreground/[0.02] rounded cursor-pointer hover:bg-amber-500/10 transition-colors">
                                    <span className="font-mono text-muted-foreground">{inv.invoice_number}</span>
                                    <span className={bkt?.color}>{daysOver}d overdue</span>
                                    <span className="text-amber-400 font-semibold">
                                      {fmt(Math.max(0, (inv.total_amount || 0) - (inv.paid_amount || 0)), inv.currency)}
                                    </span>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {/* ═══ ADVANCES TAB ══════════════════════════════════════════════════ */}
          {analyticsTab === 'advances' && (
            <>
              {/* Client filter */}
              {advancePayments.length > 0 && (() => {
                const advClients = Array.from(new Map(
                  advancePayments.filter((p: any) => p.invoice?.client_id).map((p: any) => [p.invoice.client_id, p.invoice.client])
                ).values()) as any[]
                return advClients.length > 0 ? (
                  <FilterDropdown
                    options={advClients.map((c: any) => {
                      const cPmts = advancePayments.filter((p: any) => p.invoice?.client_id === c.id)
                      const t = cPmts.reduce((s: number, p: any) => s + (p.amount || 0), 0)
                      return { value: c.id, label: `${c.name} — ${cPmts.length} · ${fmt(t)}` }
                    })}
                    value={analyticsFilterClient}
                    onChange={setAnalyticsFilterClient}
                    placeholder="All Clients"
                    sortKey="clients"
                    className="w-full"
                    maxLabelWidth="max-w-full"
                  />
                ) : null
              })()}
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-blue-400/70 mb-0.5">Total Advances</div>
                  <div className="text-sm font-bold text-blue-700 dark:text-blue-300">{fmt(totalAdvance)}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Payments</div>
                  <div className="text-sm font-bold">{advFiltered.length}</div>
                </div>
                <div className="bg-foreground/[0.03] border border-border/40 rounded-xl p-3 text-center">
                  <div className="text-[10px] text-muted-foreground mb-0.5">Clients</div>
                  <div className="text-sm font-bold">{new Set(advFiltered.map((p: any) => p.invoice?.client_id)).size}</div>
                </div>
              </div>

              {loadFailed('advances', 'the advance payments', () => { void loadAdvancePayments(true) })}
              {advanceLoading ? (
                <div className="py-8 text-center text-xs text-muted-foreground">Loading advance payments…</div>
              ) : advFiltered.length === 0 ? (
                analyticsFailed.has('advances') ? null :
                <div className="py-10 text-center text-xs text-muted-foreground bg-foreground/[0.02] rounded-xl border border-dashed border-border/40">
                  No advance payments recorded yet
                </div>
              ) : (
                <div className="space-y-2">
                  {advFiltered.map((p: any, i: number) => (
                    <div key={p.id || i}
                      onClick={() => p.invoice_id && selectInvoice(p.invoice_id)}
                      className="p-3 bg-blue-500/5 rounded-xl border border-blue-500/20 hover:border-blue-500/40 cursor-pointer transition-colors">
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <div className="min-w-0">
                          <div className="text-xs font-medium">{p.invoice?.client?.name || '—'}</div>
                          <div className="text-[10px] text-muted-foreground font-mono">{p.invoice?.invoice_number || '—'}</div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-sm font-bold text-blue-400">{fmt(p.amount || 0)}</div>
                          <div className="text-[10px] text-muted-foreground">{METHOD_LABEL[p.payment_method] || p.payment_method}</div>
                        </div>
                      </div>
                      {p.reference && (
                        <div className="text-[10px] text-muted-foreground">Ref: {p.reference}</div>
                      )}
                      <div className="flex items-center justify-between mt-1">
                        <div className="text-[10px] text-blue-400/60">{fmtDate(p.payment_date)}</div>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setReceiptPayment({ pmt: p, invoice: p.invoice }) }}
                          className="p-1 rounded bg-transparent text-blue-400 hover:text-blue-700 dark:text-blue-300 hover:bg-blue-500/20 transition-colors"
                          title="Generate Receipt"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* ═══ EXPENSES TAB ════════════════════════════════════════════════ */}
          {analyticsTab === 'expenses' && (
            <>
              {loadFailed('expenses', 'the billed expenses', () => { void loadExpenseReport(true) })}
              {expenseReportLoading ? (
                <div className="text-center text-sm text-muted-foreground py-8">Loading…</div>
              ) : analyticsFailed.has('expenses') && expenseReport.length === 0 ? null : (() => {
                const totalOrig   = expenseReport.reduce((s: number, e: any) => s + (e.original_amount || e.amount || 0), 0)
                const totalMarkup = expenseReport.reduce((s: number, e: any) => s + (e.markup_amount || 0), 0)
                const totalBilled = expenseReport.reduce((s: number, e: any) => s + (e.amount || 0), 0)
                return (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="bg-foreground/[0.04] border border-border/40 rounded-xl p-3 text-center">
                        <div className="text-[10px] text-muted-foreground mb-0.5">Original Expenses</div>
                        <div className="text-sm font-bold">₹{totalOrig.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
                      </div>
                      <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3 text-center">
                        <div className="text-[10px] text-amber-400/70 mb-0.5">Markup Earned</div>
                        <div className="text-sm font-bold text-amber-700 dark:text-amber-300">+₹{totalMarkup.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
                      </div>
                      <div className="bg-green-500/10 border border-green-500/20 rounded-xl p-3 text-center">
                        <div className="text-[10px] text-green-400/70 mb-0.5">Rebill Revenue</div>
                        <div className="text-sm font-bold text-green-700 dark:text-green-300">₹{totalBilled.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
                      </div>
                    </div>
                    {expenseReport.length === 0 ? (
                      <div className="text-center text-xs text-muted-foreground py-6 border border-dashed border-border/40 rounded-xl">
                        No billed expenses yet
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {expenseReport.map((e: any) => {
                          const hasMarkup = e.markup_amount > 0
                          return (
                            <div key={e.id} className="flex items-start gap-3 p-2.5 bg-foreground/[0.02] border border-border/30 rounded-xl text-xs">
                              <div className="flex-1 min-w-0">
                                <div className="font-medium truncate">{e.description}</div>
                                <div className="text-[10px] text-muted-foreground mt-0.5">
                                  {e.invoice?.client?.name} · {e.invoice?.invoice_number}
                                </div>
                                {e.notes && <div className="text-[10px] text-muted-foreground/60 italic mt-0.5">{e.notes}</div>}
                              </div>
                              <div className="text-right shrink-0">
                                <div className="font-mono font-semibold text-amber-700 dark:text-amber-300">
                                  {fmt(e.amount, e.currency)}
                                </div>
                                {hasMarkup && (
                                  <div className="text-[10px] text-muted-foreground">
                                    Cost {fmt(e.original_amount, e.currency)} + {fmt(e.markup_amount, e.currency)}
                                  </div>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </>
                )
              })()}
            </>
          )}

        </div>
      </div>
    )
  }

  /**
   * The overview band. Full-width list view: rendered as the first thing in
   * the list's scroller (see renderList), so it scrolls away naturally.
   * Split view: one compact line above both panes, xl and up only.
   *
   * Every width gets one line: the figures as small pills (swipeable on a
   * phone), then By month, Summary and the tools menu. The list is the point
   * of this screen; three tall cards and a toolbar row used to fill it.
   */
  function renderOverview() {
    const toolBtn = "inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-2.5 text-xs font-medium hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3"
    const pill = "inline-flex min-h-9 shrink-0 flex-col items-start whitespace-nowrap rounded-lg border px-2.5 py-1 text-left text-[11px] leading-tight sm:flex-row sm:items-center sm:gap-1.5 sm:px-3 sm:py-0 sm:text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    return (
      <section className={cn("border-b border-border/60 bg-card px-4 sm:px-6",
        showRightPanel ? (focused ? "hidden" : "hidden shrink-0 py-2 xl:block") : "py-2.5")} aria-label="Invoice overview">
        {/* No title of its own: the page Header above already says "Invoices",
            and its tab bar leads to Follow-ups, Statements and Unbilled work
            (the Follow-ups button and "Client statements" item that sat here
            repeated it). */}
        <div className="flex items-center gap-2">
          {/* One line of figures at every width (it used to be a toolbar row,
              then three tall cards, then a month line: about 190px that the
              list, the point of this screen, never got). Overdue and Ready to
              send still filter the list. On a phone the line scrolls sideways. */}
          {!showRightPanel ? (
            <div className="-mx-1 flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-1 py-0.5 hide-scrollbar" role="group" aria-label="Invoice figures">
              {showTotals && (
                <div className={cn(pill, "border-border/60 bg-background")} title="Unpaid balance on sent invoices · INR">
                  <Wallet className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" aria-hidden />
                  <span className="text-muted-foreground">Outstanding</span>
                  <span className="text-sm font-semibold tabular-nums">{fmt(stats.outstanding)}</span>
                </div>
              )}
              {showTotals && (
                <button onClick={() => showInvoiceQueue('overdue')} className={cn(pill, "border-red-400/30 bg-red-500/[0.04] hover:border-red-400/60 hover:bg-red-500/[0.08]")} title="Show the overdue invoices to follow up">
                  <Clock className="hidden h-3.5 w-3.5 sm:block text-red-600 dark:text-red-400" aria-hidden />
                  <span className="text-muted-foreground">Overdue</span>
                  <span className="text-sm font-semibold tabular-nums text-red-600 dark:text-red-400">{fmt(stats.overdueAmt)}</span>
                  <span className="hidden text-muted-foreground sm:inline">· {stats.overdueCount} invoice{stats.overdueCount !== 1 ? 's' : ''}</span>
                  <ChevronRight className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" aria-hidden />
                </button>
              )}
              <button onClick={() => showInvoiceQueue('to_send')} className={cn(pill, "border-primary/20 bg-primary/[0.04] hover:border-primary/50 hover:bg-primary/[0.08]")} title="Review and send due drafts">
                <Send className="hidden h-3.5 w-3.5 text-primary sm:block" aria-hidden />
                <span className="text-muted-foreground">Ready to send</span>
                <span className="text-sm font-semibold tabular-nums">{stats.toSendCount}
                  <span className="ml-1 text-[11px] font-normal text-muted-foreground sm:text-xs">invoice{stats.toSendCount !== 1 ? 's' : ''}{showTotals ? ` · ${fmt(stats.toSendTotal)}` : ''}</span></span>
                <ChevronRight className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" aria-hidden />
              </button>
            </div>
          ) : <div className="flex-1" />}
          <div className="flex shrink-0 items-center gap-2">
            {!showRightPanel && showTotals && stats.monthDues.length > 0 && (
              <button onClick={() => setShowMonthDues(v => !v)} aria-expanded={showMonthDues} className={cn(toolBtn, "hidden sm:inline-flex")}>
                <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", showMonthDues && "rotate-90")} aria-hidden />By month
              </button>
            )}
            {showTotals && (
              <button onClick={() => setShowSummary(true)} aria-label="Summary" className={toolBtn}>
                <BarChart3 className="h-4 w-4" /><span className="hidden sm:inline">Summary</span>
              </button>
            )}
            <OverflowMenu label="Invoice tools" items={[
              ...(can('billing.edit') && !permUser.isViewAs ? [
                // Invoices are generated automatically, so a blank one is a
                // rare need — it lives here rather than as the page's button.
                { label: 'New blank invoice', icon: Plus, onClick: () => { setPanelMode('new'); setSelectedId(null) } },
                { label: 'Generate from tasks', icon: Calendar, onClick: () => { setPanelMode('generate'); setSelectedId(null); setGenTasks([]) } },
                { label: 'Generate in bulk', icon: History, onClick: () => { setPanelMode('batch_generate'); setSelectedId(null); setBatchGroups([]); setBatchDone(0) } },
              ] : []),
              ...(showTotals ? [{ label: 'Financial analytics', icon: TrendingUp, onClick: () => { setPanelMode('discounts'); setSelectedId(null); loadDiscountAnalytics() } }] : []),
              { label: 'Export all invoices (CSV)', icon: Download, onClick: exportInvoicesCSV, separatorBefore: true },
            ]} />
          </div>
        </div>
        {showTotals && stats.monthDues.length > 0 && (
          !showRightPanel && showMonthDues && (
            <div className="mt-2 hidden max-h-24 flex-wrap gap-2 overflow-y-auto text-xs text-muted-foreground sm:flex" aria-label="Outstanding by month">
              {stats.monthDues.map(m => <span key={m.key} className="rounded-md border border-border/60 px-2.5 py-1.5">{m.label}<span className="ml-2 font-medium text-foreground tabular-nums">{fmt(m.amount)}</span></span>)}
            </div>
          )
        )}
      </section>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────
  // MAIN RENDER
  // ─────────────────────────────────────────────────────────────────────────
  const showRightPanel = selectedInv || ['new', 'generate', 'batch_generate', 'discounts'].includes(panelMode)
  // Focus only applies while an invoice is open — with nothing selected the
  // list is the page, so it must not disappear.
  const focused = focusMode && panelMode === 'detail' && !!selectedInv

  return (
    <div className="flex flex-col h-dvh bg-background text-foreground">
      {!focused && <Header title="Invoices" />}
      {!focused && notice}
      <ToastContainer toasts={toasts} onDismiss={dismiss} />

      {leaveGuard && (
        <ConfirmDialog
          title="Leave without creating this invoice?"
          body="The lines, client and notes you entered are discarded. Nothing has been invoiced yet, so the work stays available to invoice later."
          confirmLabel="Discard and leave"
          danger
          onConfirm={() => { const g = leaveGuard; setLeaveGuard(null); g.proceed() }}
          onCancel={() => setLeaveGuard(null)}
        />
      )}

      {/* ── Confirmation question ──
          The shared dialog: named for a screen reader, focus held inside it
          and handed back on close, Escape cancels, and a danger question does
          not put focus on its own confirm button. This was a bare box: focus
          stayed on the chip behind it and Tab walked the page underneath. */}
      {confirmModal && (
        <ConfirmDialog
          title={confirmModal.title}
          body={confirmModal.body}
          confirmLabel={confirmModal.confirmLabel}
          danger={confirmModal.danger}
          onConfirm={confirmModal.onConfirm}
          onCancel={() => setConfirmModal(null)}
        />
      )}

      {/* Split view only; the full-width list renders it inside its scroller. */}
      {showRightPanel && renderOverview()}

      {/* ── Main content ── */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left: list */}
        <div className={`${showRightPanel
          ? (focused ? (focusList ? 'hidden lg:flex lg:w-[320px] lg:shrink-0' : 'hidden') : 'hidden xl:flex xl:w-[370px] xl:shrink-0')
          : 'flex-1 min-w-0'} flex-col border-r border-border shadow-[1px_0_0_0_var(--border),4px_0_12px_-8px_rgba(0,0,0,0.25)] overflow-hidden relative z-[1]`}>
          {renderList()}
        </div>

        {/* Right: detail / payment / new */}
        {/* Nothing selected → no right pane at all; the list above already
            takes the full width. The split only opens once there's something
            to show in it. */}
        {showRightPanel && (
          <div className="min-w-0 flex-1 overflow-hidden flex flex-col">
            {/* Mobile back button */}
            <div className={cn("shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border/40",
              !focused && "xl:hidden")}>
              <button onClick={() => { setSelectedId(null); setPanelMode('detail') }}
                className={cn("flex min-h-9 items-center gap-1 rounded-md px-2 text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  focused && focusList && "lg:invisible")}>
                ← Back to invoices
              </button>
              {/* Step through the list without going back to it. Only for an
                  invoice that is in the current (filtered) list. */}
              {panelMode === 'detail' && navIndex >= 0 && (
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <button onClick={() => stepInvoice(-1)} disabled={navIndex === 0}
                    title="Previous invoice (K)" aria-label="Previous invoice"
                    className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg border border-border hover:bg-secondary hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent">
                    <ChevronUp className="w-4 h-4" />
                  </button>
                  <span className="min-w-[4.5rem] text-center tabular-nums">{navIndex + 1} of {navList.length}</span>
                  <button onClick={() => stepInvoice(1)} disabled={navIndex === navList.length - 1}
                    title="Next invoice (J)" aria-label="Next invoice"
                    className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg border border-border hover:bg-secondary hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent">
                    <ChevronDown className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
            {panelMode === 'new'            && renderNewPanel()}
            {panelMode === 'generate'       && renderGeneratePanel()}
            {panelMode === 'batch_generate' && renderBatchGeneratePanel()}
            {panelMode === 'discounts'      && renderDiscountsPanel()}
            {panelMode === 'detail'    && selectedInv && renderDetail(selectedInv)}
            {panelMode === 'pay'       && selectedInv && renderPayPanel(selectedInv)}
          </div>
        )}
      </div>

      {showSummary && showTotals && (
        <ModalOverlay onClose={() => setShowSummary(false)} zIndex="z-[300]">
          <div className="flex max-h-[90dvh] w-[min(720px,96vw)] flex-col overflow-hidden rounded-2xl border border-border/60 bg-card shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-border/50 px-5 py-4">
              <div>
                <h3 className="flex items-center gap-2 font-semibold"><BarChart3 className="h-4 w-4 text-violet-500" />Invoice summary</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">All amounts in ₹. Cancelled and bad-debt invoices are left out.</p>
              </div>
              <button onClick={() => setShowSummary(false)} aria-label="Close"
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-4 w-4" /></button>
            </div>
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {[
                  { label: 'Billed this month', value: summary.billedThisMonth, hint: 'Invoices issued this month' },
                  { label: 'Outstanding', value: stats.outstanding, hint: 'Unpaid on sent invoices' },
                  { label: 'Overdue', value: stats.overdueAmt, hint: `${stats.overdueCount} invoice${stats.overdueCount === 1 ? '' : 's'} past due date`, tone: 'text-red-600 dark:text-red-400' },
                  { label: 'Due this month', value: summary.dueThisMonth, hint: 'Unpaid, due date in this month' },
                  { label: 'Drafts to send', value: summary.draftValue, hint: `${summary.draftCount} draft or reviewed` },
                  { label: 'Total invoiced', value: summary.totalInvoiced, hint: `${fmt(summary.totalPaid)} collected` },
                ].map(c => (
                  <div key={c.label} className="rounded-xl border border-border/60 bg-background p-3">
                    <div className="text-[11px] text-muted-foreground">{c.label}</div>
                    <div className={cn('mt-1 text-lg font-semibold tabular-nums', c.tone)}>{fmt(c.value)}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">{c.hint}</div>
                  </div>
                ))}
              </div>
              <div>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">By month issued</div>
                <div className="overflow-x-auto rounded-xl border border-border/60">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-secondary/30 text-xs text-muted-foreground">
                        <th className="px-3 py-2 text-left font-medium">Month</th>
                        <th className="px-3 py-2 text-right font-medium">Invoices</th>
                        <th className="px-3 py-2 text-right font-medium">Invoiced</th>
                        <th className="px-3 py-2 text-right font-medium">Paid</th>
                        <th className="px-3 py-2 text-right font-medium">Still owed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {summary.months.map(m => (
                        <tr key={m.key}>
                          <td className="px-3 py-2 font-medium">{m.label}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{m.count}{m.drafts > 0 && <span className="ml-1 text-[11px]">({m.drafts} draft)</span>}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{fmt(m.invoiced)}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-green-600 dark:text-green-500">{fmt(m.paid)}</td>
                          <td className={cn('px-3 py-2 text-right tabular-nums', m.owed > 0.5 && 'font-medium text-amber-600 dark:text-amber-400')}>{fmt(m.owed)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </ModalOverlay>
      )}

      {refreshFor && (() => {
        const inv = invoices.find(i => i.id === refreshFor)
        if (!inv) return null
        return renderRefreshDialog(inv)
      })()}

      {/* ── Edit Reason Modal ─────────────────────────────────────────────────── */}
      {editReasonModal && (
        <ModalOverlay onClose={() => { setEditReasonModal(null); setEditReasonInput('') }}>
          <div className="bg-card border border-border/60 rounded-2xl shadow-2xl p-6 w-full max-w-md mx-4 max-h-[90dvh] overflow-y-auto">
            <div className="flex items-start gap-3 mb-4">
              <div className="w-9 h-9 rounded-xl bg-amber-500/20 flex items-center justify-center shrink-0">
                <Edit2 className="w-4 h-4 text-amber-400" />
              </div>
              <div>
                <h3 className="font-semibold text-foreground">Force Edit Invoice</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  This invoice is locked. Provide a reason to enable editing. All changes will be logged.
                </p>
              </div>
            </div>

            <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3 mb-4 text-xs text-amber-700 dark:text-amber-300">
              ⚠️ Editing a sent/paid invoice overrides system-generated data. Ensure this change is intentional.
            </div>

            <div className="mb-4">
              <label className="text-xs text-muted-foreground mb-1.5 block">Reason for editing *</label>
              <textarea
                autoFocus
                aria-label="Reason for editing"
                value={editReasonInput}
                onChange={e => setEditReasonInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) confirmEditUnlock() }}
                placeholder="e.g. Client requested correction on service description, price adjustment per agreement…"
                rows={3}
                className="w-full bg-background border border-border/40 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-amber-500/50 resize-none placeholder:text-muted-foreground/40"
              />
              <div className="text-[10px] text-muted-foreground mt-1">Ctrl+Enter to confirm</div>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => { setEditReasonModal(null); setEditReasonInput('') }}
                className="flex-1 py-2 border border-border/40 text-sm text-muted-foreground rounded-xl hover:bg-foreground/5 transition-colors">
                Cancel
              </button>
              <button
                onClick={confirmEditUnlock}
                disabled={!editReasonInput.trim()}
                className="flex-1 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors">
                <Edit2 className="w-3.5 h-3.5" />Unlock & Edit
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      {editClientId && (
        <ClientEditModal clientId={editClientId} onClose={() => setEditClientId(null)} />
      )}

      {allocatingInvoice && (
        <AllocateFromCashbookModal
          invoiceId={allocatingInvoice.id}
          invoiceNumber={allocatingInvoice.invoice_number}
          clientId={allocatingInvoice.client_id}
          clientName={allocatingInvoice.client?.name}
          balanceDueInr={balanceDueInr(allocatingInvoice)}
          invoiceCurrency={allocatingInvoice.currency}
          exchangeRate={allocatingInvoice.exchange_rate}
          balanceDueNative={balanceDue(allocatingInvoice)}
          marketRate={rateMap[allocatingInvoice.currency]}
          unsettled={invPaidInr(allocatingInvoice) === 0}
          onClose={() => setAllocatingInvoice(null)}
          onUpdate={() => { setAllocatingInvoice(null); router.refresh() }}
        />
      )}

      {approvalInvoice && (
        <RequestApprovalDialog
          defaults={{ entityType: 'invoice', entityId: approvalInvoice.id, title: `Approve invoice ${approvalInvoice.invoice_number}` }}
          onClose={() => setApprovalInvoice(null)}
          onCreated={() => setApprovalInvoice(null)}
        />
      )}

      {addExpenseInvoice && (
        <AddExpenseModal
          invoiceId={addExpenseInvoice.id}
          invoiceNumber={addExpenseInvoice.invoice_number}
          clientId={addExpenseInvoice.client_id}
          clientName={addExpenseInvoice.client?.name}
          invoiceCurrency={addExpenseInvoice.currency}
          exchangeRate={addExpenseInvoice.exchange_rate || 1}
          existingExpenses={addExpenseInvoice.expense_items || []}
          canMarkup={role === 'super_admin' || role === 'accounts'}
          onClose={() => setAddExpenseInvoice(null)}
          onUpdate={() => { setAddExpenseInvoice(null); router.refresh() }}
        />
      )}

      {receiptPayment && (
        <ReceiptModal
          input={((): ReceiptInput => {
            // Resolved from state, not from the object the opener captured. A
            // receipt opened straight after recording a payment would otherwise
            // print the outstanding balance from BEFORE that payment — the one
            // number on it the customer is most likely to check.
            const snapInv = receiptPayment.invoice
            const inv = invoices.find(i => i.id === snapInv?.id) ?? snapInv
            const snapPmt = receiptPayment.pmt
            const pmt = (inv?.payments || []).find((x: Payment) => x.id === snapPmt.id) ?? snapPmt
            const compact = (pmt.payment_date || '').replace(/-/g, '')
            const legacyNo = `RCPT-${compact}-${pmt.id.slice(-4).toUpperCase()}`
            // `payments` doesn't store its own receipt number / bank account — pull
            // them from the auto-created cashbook entry (real just-recorded payment
            // carries these directly; a payment loaded from the server is matched
            // via findLinkedCashbookEntry).
            const linkedEntry = inv ? findLinkedCashbookEntry(inv, pmt) : undefined

            return {
              receiptNo: pmt.receipt_number || linkedEntry?.receipt_number || legacyNo,
              defaultClientName: inv?.client?.name || '',
              amount: pmt.amount ?? pmt.amount_inr ?? 0,
              currency: pmt.currency,
              dateISO: pmt.payment_date,
              method: pmt.bank_account_name || linkedEntry?.bank_account?.name || pmt.payment_method?.replace(/_/g, ' '),
              reference: pmt.reference,
              invoices: [{
                number: inv?.invoice_number || '—',
                outstanding: inv ? Number(inv.total_amount) - Number(inv.paid_amount || 0) : 0,
              }],
              companyLogoUrl: resolveBrandingUrl(companySettings.logo_url_dark || companySettings.logo_url),
              companyName:    companySettings.company_name,
              companyPhone:   companySettings.company_phone,
              companyWebsite: companySettings.company_website,
            }
          })()}
          onClose={() => setReceiptPayment(null)}
        />
      )}
    </div>
  )
}
