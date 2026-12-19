'use client'

import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { createClient as createSupabaseClient } from '@/lib/supabase/client'
import Header from '@/components/layout/header'
import ClientWorkspaceButton from '@/components/clients/client-workspace-button'
import { useToast, ToastContainer } from '@/components/ui/toast'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import AppSelect from '@/components/ui/app-select'
import { FilterDropdown } from '@/components/ui/filter-dropdown'
import { useBatchSelection } from '@/lib/hooks/use-batch-selection'
import { BatchActionBar, type BatchAction } from '@/components/ui/batch-action-bar'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { BulkOutcomeBar } from '@/components/ui/bulk-outcome-bar'
import { describeBulkPlan, summariseBulkOutcome, type BulkReport } from '@/lib/bulk/outcome'
import { ActiveFilterChips } from '@/components/ui/active-filter-chips'
import {
  NO_DEPARTMENT, filterByDepartments, departmentFilterOptions, selectedDepartmentLabels,
  clientDepartmentIds,
} from '@/lib/clients/department-filter'
import { usePrivacy } from '@/contexts/privacy-context'
import { usePermissions } from '@/contexts/permission-context'
import { canOpenHref } from '@/lib/nav-sections'
import {
  Plus, Search, X, Edit2, Archive, ArchiveRestore, ChevronRight,
  Users2, Award, IndianRupee, AlertTriangle, Settings2, Layers, FlaskConical, CheckCircle2, CheckSquare,
} from 'lucide-react'
import { changedClientFields } from '@/lib/clients/form'
import { createClient, updateClient, deactivateClient, reactivateClient, bulkSetClientDepartment } from '@/app/(dashboard)/dashboard/settings/actions'
import { approveDraftClient } from '@/app/(dashboard)/dashboard/tasks/quick-create-actions'
import type { Currency } from '@/types'
import { nextNumericClientCode } from '@/lib/brands/in-house'

const CURRENCIES: Currency[] = ['AED', 'SAR', 'USD', 'QAR', 'GBP', 'EUR']

// Same colour tokens Settings → Departments writes.
const DEPT_DOT: Record<string, string> = {
  violet: 'bg-violet-500', amber: 'bg-amber-500', blue: 'bg-blue-500',
  emerald: 'bg-emerald-500', rose: 'bg-rose-500', cyan: 'bg-cyan-500',
  orange: 'bg-orange-500', slate: 'bg-slate-400',
}

interface ClientRow {
  id: string
  name: string
  code: string
  contact_name: string | null
  email: string | null
  phone: string | null
  country: string | null
  default_currency: string | null
  is_active: boolean | null
  pricing_pending: boolean
  business_partner_id: string | null
  created_at: string | null
  /** Draft (trial) client — added from a planning screen, not yet approved. */
  is_draft?: boolean | null
  draft_note?: string | null
  draft_created_at?: string | null
  draft_creator?: { name: string | null } | { name: string | null }[] | null
  /**
   * Department override. NULL — the default and the state of every row before
   * 20261011120000 — means "derive it from the services this client buys",
   * which is the original behaviour. See lib/clients/department-filter.
   */
  department_id?: string | null
}

interface ClientStats {
  billed: number; paid: number; outstanding: number
  invoices: number; tasks: number; activeTasks: number; services: number
}

interface Props {
  clients: ClientRow[]
  stats: Record<string, ClientStats>
  services: { id: string; name: string }[]
  /** Active departments, in display order — drives the "group by department" view. */
  departments?: { id: string; name: string; color: string | null; display_order: number }[]
  /** clientId → department ids, DERIVED server-side from what the client buys. */
  clientDepartments?: Record<string, string[]>
  showAmounts: boolean
  canCreate: boolean
  canEdit: boolean
  /** The Pricing Matrix page needs settings.access, which canEdit no longer implies. */
  canPricingMatrix?: boolean
  /** clients.create / settings.access — may turn a draft into a real client. */
  canApproveDraft?: boolean
  /**
   * `clients.department_id` exists (migration 20261011120000). False hides the
   * picker entirely rather than offering a field that silently will not save.
   */
  canSetDepartment?: boolean
  /** The sidebar brand lens, when one is active — the list is already narrowed. */
  brandName?: string | null
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

const draftCreatorName = (c: { draft_creator?: ClientRow['draft_creator'] }) =>
  (Array.isArray(c.draft_creator) ? c.draft_creator[0]?.name : c.draft_creator?.name) || null

export default function ClientsClient({ clients: initialClients, stats, departments = [], clientDepartments = {}, showAmounts, canCreate, canEdit, canPricingMatrix = false, canApproveDraft = false, canSetDepartment = false, brandName = null }: Props) {
  const router = useRouter()
  const toast = useToast()
  const { ds } = usePrivacy()
  const { user, can } = usePermissions()
  // Same rule as the page itself and the sidebar (reports.view) — the button
  // used to show for everyone and bounce most of them back to the dashboard.
  const canRanking = canOpenHref('/dashboard/clients/ranking', can, user.isAdmin, user.unitRoutesOnly ?? false)
  const [clients, setClients] = useState(initialClients)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'active' | 'drafts' | 'archived' | 'all'>('active')
  const [sort, setSort] = useState<'name' | 'outstanding' | 'tasks'>('name')
  const [groupByDept, setGroupByDept] = useState(false)
  /**
   * Narrow the list to one or more departments. Separate from `groupByDept`
   * on purpose: grouping answers "who belongs where?", filtering answers
   * "show me only mine", and the two compose — filter to two departments and
   * group, and you get exactly those two headings.
   */
  const [deptFilter, setDeptFilter] = useState<string[]>([])

  // ── Bulk department change ───────────────────────────────────────────────
  // Same select → action bar → confirm → report → retry flow every other
  // module uses, so there is nothing new to learn here. The department is the
  // only field worth setting in bulk: it is the one that is wrong for a whole
  // group of clients at once, usually right after a department is created.
  const batchSel = useBatchSelection()
  const [bulkDeptOpen, setBulkDeptOpen] = useState(false)
  const [bulkDeptId, setBulkDeptId] = useState<string>('')
  const [bulkConfirm, setBulkConfirm] = useState<{ verb: string; qualifier?: string; run: () => void } | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkReport, setBulkReport] = useState<BulkReport | null>(null)
  const bulkRetryRef = useRef<((ids: string[]) => Promise<void>) | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<Record<string, any>>({})
  // The row as the form opened it: an edit sends only what changed since then,
  // so it cannot write back a value someone else changed meanwhile.
  const [original, setOriginal] = useState<Record<string, unknown>>({})
  const [saving, setSaving] = useState(false)
  const [confirmArchive, setConfirmArchive] = useState<ClientRow | null>(null)

  const filtered = useMemo(() => {
    let pool = clients
    if (filter === 'active')   pool = pool.filter(c => c.is_active !== false)
    if (filter === 'archived') pool = pool.filter(c => c.is_active === false)
    if (filter === 'drafts')   pool = pool.filter(c => c.is_draft && c.is_active !== false)
    // Departments are derived from the services a client buys, so this is an
    // intersection, not an equality — see lib/clients/department-filter.
    pool = filterByDepartments(pool, deptFilter, clientDepartments)
    if (search) {
      const q = search.toLowerCase()
      pool = pool.filter(c =>
        c.name?.toLowerCase().includes(q) || c.code?.toLowerCase().includes(q) ||
        c.email?.toLowerCase().includes(q) || c.contact_name?.toLowerCase().includes(q))
    }
    return [...pool].sort((a, b) => {
      if (sort === 'outstanding') return (stats[b.id]?.outstanding || 0) - (stats[a.id]?.outstanding || 0)
      if (sort === 'tasks')       return (stats[b.id]?.tasks || 0) - (stats[a.id]?.tasks || 0)
      return (a.name || '').localeCompare(b.name || '')
    })
  }, [clients, search, filter, sort, stats, deptFilter, clientDepartments])

  // Portfolio totals for the KPI strip (active clients only).
  const totals = useMemo(() => {
    const active = clients.filter(c => c.is_active !== false)
    let outstanding = 0, pendingPricing = 0, drafts = 0
    for (const c of active) {
      outstanding += stats[c.id]?.outstanding || 0
      if (c.pricing_pending) pendingPricing += 1
      if (c.is_draft) drafts += 1
    }
    return { count: active.length - drafts, outstanding, pendingPricing, drafts }
  }, [clients, stats])

  // ── Draft (trial) clients ───────────────────────────────────────────────
  const [approvingId, setApprovingId] = useState<string | null>(null)
  async function approve(client: ClientRow) {
    setApprovingId(client.id)
    const res = await approveDraftClient(client.id)
    setApprovingId(null)
    if (!res.ok) { toast.error('Could not approve', res.error); return }
    setClients(prev => prev.map(c => c.id === client.id ? { ...c, is_draft: false } : c))
    toast.success(`${client.name} is now a client`, 'Its done work can be invoiced from now on. Waive any free trial tasks first.')
  }

  async function openForm(client?: ClientRow) {
    setEditingId(client?.id ?? null)
    if (client) {
      setForm({ ...client })
      setOriginal({ ...client })
    } else {
      // Auto-suggest the next client code, same scheme the Settings form uses.
      let code = ''
      try {
        const supabase = createSupabaseClient()
        // Plain-number codes only (in-house brand clients use "MEM" etc.).
        const { data } = await supabase.from('clients').select('code')
        code = nextNumericClientCode((data ?? []).map(c => c.code))
      } catch { /* offline — leave blank */ }
      setForm({ is_active: true, code, country: 'India', default_currency: 'INR' })
    }
    setShowForm(true)
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    const res = editingId ? await updateClient(editingId, changedClientFields(form, original)) : await createClient(form)
    setSaving(false)
    if (!res.ok) { toast.error('Failed to save client', res.error); return }
    if (editingId) {
      setClients(prev => prev.map(c => c.id === editingId ? { ...c, ...res.data } : c))
      toast.success('Client updated')
    } else if (res.data) {
      setClients(prev => [...prev, res.data])
      toast.success('Client created', `${res.data.name} · code ${res.data.code}`)
    }
    setShowForm(false)
  }

  /** Apply a bulk outcome: report it, then narrow the selection to the failures. */
  function finishBulk(report: BulkReport) {
    setBulkReport(report.tone === 'success' ? null : report)
    if (report.tone === 'success') {
      toast.success(report.title)
      batchSel.clear()
      return
    }
    if (report.tone === 'failure') toast.error(report.title, report.body)
    // Leave exactly what still needs doing selected, so Retry cannot
    // re-apply to the clients that already took the change.
    batchSel.clear()
    batchSel.setMode(true)
    for (const id of report.retryable) batchSel.toggle(id)
  }

  async function runBulkDepartment(ids: string[], departmentId: string | null) {
    if (!ids.length) return
    setBulkBusy(true)
    const res = await bulkSetClientDepartment(ids, departmentId)
    setBulkBusy(false)
    // A missing migration is not a partial failure — nothing was attempted.
    if (!res.ok && !res.data) { toast.error('Could not change the department', res.error); return }
    const applied = new Set(res.data?.succeeded ?? [])
    setClients(prev => prev.map(c => applied.has(c.id) ? { ...c, department_id: departmentId } : c))
    finishBulk(summariseBulkOutcome(res.data, ids, 'client'))
  }

  function startBulkDepartment() {
    const ids = [...batchSel.selected]
    const chosen = bulkDeptId || null
    bulkRetryRef.current = retryIds => runBulkDepartment(retryIds, chosen)
    const name = departments.find(d => d.id === chosen)?.name
    setBulkDeptOpen(false)
    setBulkConfirm({
      verb: chosen ? 'file' : 'reset',
      qualifier: chosen
        ? `under ${name}`
        : 'to deriving their department from the services they buy',
      run: () => void runBulkDepartment(ids, chosen),
    })
  }

  async function archive(client: ClientRow) {
    const res = await deactivateClient(client.id)
    if (!res.ok) { toast.error('Failed to archive', res.error); return }
    setClients(prev => prev.map(c => c.id === client.id ? { ...c, is_active: false } : c))
    toast.success('Client archived', 'Find it under the Archived filter to restore.')
  }

  async function restore(client: ClientRow) {
    const res = await reactivateClient(client.id)
    if (!res.ok) { toast.error('Failed to restore', res.error); return }
    setClients(prev => prev.map(c => c.id === client.id ? { ...c, is_active: true } : c))
    toast.success('Client restored')
  }

  const inputCls = 'w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground'

  return (
    <>
      <Header
        title={brandName ? `Clients · ${brandName}` : 'Clients'}
        subtitle={`${totals.count} active client${totals.count === 1 ? '' : 's'}${brandName ? ` of ${brandName} — switch to “All brands” in the sidebar to see everyone` : ''}`}
        actions={
          <>
            {canRanking && (
              <Link href="/dashboard/clients/ranking"
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
                <Award className="w-4 h-4" /> Ranking
              </Link>
            )}
            {canPricingMatrix && (
              <Link href="/dashboard/pricing-matrix"
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
                <Settings2 className="w-4 h-4" /> Pricing Matrix
              </Link>
            )}
            {canCreate && (
              <button onClick={() => openForm()}
                className="flex items-center gap-1.5 gradient-bg text-white text-sm font-medium px-4 py-2 rounded-lg hover:opacity-90">
                <Plus className="w-4 h-4" /> Add Client
              </button>
            )}
          </>
        }
      />

      <div className="p-4 md:p-6 space-y-4">
        {/* KPI strip */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          <div className="bg-card border border-border rounded-xl px-4 py-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1"><Users2 className="w-3.5 h-3.5" /> Active clients</div>
            <p className="text-xl font-bold">{totals.count}</p>
          </div>
          {showAmounts && (
            <div className="bg-card border border-border rounded-xl px-4 py-3">
              <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1"><IndianRupee className="w-3.5 h-3.5" /> Total outstanding</div>
              <p className={`text-xl font-bold ${totals.outstanding > 0 ? 'text-amber-400' : ''}`}>{inr(totals.outstanding)}</p>
            </div>
          )}
          <div className="bg-card border border-border rounded-xl px-4 py-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1"><AlertTriangle className="w-3.5 h-3.5" /> Needs pricing</div>
            <p className={`text-xl font-bold ${totals.pendingPricing > 0 ? 'text-amber-400' : ''}`}>{totals.pendingPricing}</p>
          </div>
        </div>

        {/* Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex bg-secondary/30 border border-border/50 rounded-lg p-0.5 shrink-0">
            {(['active', ...(totals.drafts > 0 || filter === 'drafts' ? ['drafts' as const] : []), 'archived', 'all'] as const).map(f => (
              <button key={f} onClick={() => setFilter(f)}
                className={`px-3 py-1.5 text-[13px] font-medium rounded-md transition ${
                  filter === f ? 'bg-background text-foreground shadow-sm ring-1 ring-border/50' : 'text-muted-foreground hover:text-foreground'
                }`}>
                {f === 'active' ? 'Active' : f === 'drafts' ? `Drafts (${totals.drafts})` : f === 'archived' ? 'Archived' : 'All'}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 bg-secondary border border-border/0 hover:border-border rounded-lg px-2.5 py-1.5 flex-1 min-w-[180px] focus-within:border-primary/50 transition-colors">
            <Search className="w-3.5 h-3.5 text-muted-foreground/50 shrink-0" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, code, email…"
              className="bg-transparent text-sm outline-none flex-1 placeholder:text-muted-foreground/40" />
            {search && <button onClick={() => setSearch('')} className="text-muted-foreground/50 hover:text-foreground"><X className="w-3 h-3" /></button>}
          </div>
          <AppSelect value={sort} onChange={e => setSort(e.target.value as any)} className="w-40 shrink-0">
            <option value="name">Sort: Name</option>
            {showAmounts && <option value="outstanding">Sort: Outstanding</option>}
            <option value="tasks">Sort: Most tasks</option>
          </AppSelect>
          {departments.length > 0 && (
            <FilterDropdown
              multiple
              compact
              sortKey="client-departments"
              className="shrink-0"
              placeholder="Department"
              options={departmentFilterOptions(departments)}
              value=""
              onChange={() => {}}
              values={deptFilter}
              onToggle={v => setDeptFilter(prev =>
                prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
              onClear={() => setDeptFilter([])}
            />
          )}
          {canEdit && canSetDepartment && departments.length > 0 && (
            <button onClick={() => { if (batchSel.mode) batchSel.clear(); else batchSel.setMode(true) }}
              className={`flex items-center gap-1.5 text-[13px] font-medium px-3 py-1.5 rounded-lg border transition-colors shrink-0 ${
                batchSel.mode
                  ? 'bg-primary/10 border-primary/30 text-primary'
                  : 'bg-secondary/30 border-border/50 text-muted-foreground hover:text-foreground'
              }`}>
              <CheckSquare className="w-3.5 h-3.5" /> {batchSel.mode ? 'Done' : 'Select'}
            </button>
          )}
          {departments.length > 0 && (
            <button onClick={() => setGroupByDept(g => !g)}
              className={`flex items-center gap-1.5 text-[13px] font-medium px-3 py-1.5 rounded-lg border transition-colors shrink-0 ${
                groupByDept
                  ? 'bg-primary/10 border-primary/30 text-primary'
                  : 'bg-secondary/30 border-border/50 text-muted-foreground hover:text-foreground'
              }`}>
              <Layers className="w-3.5 h-3.5" /> Group: Department
            </button>
          )}
        </div>
        {/* The chosen departments, removable.
            Only past one: the dropdown's own trigger names a single selection
            perfectly well, and repeating it directly underneath is noise. Two
            or more collapse to "N selected" up there, which is the point at
            which you can no longer see what you filtered to. */}
        <ActiveFilterChips
          className="-mt-1"
          chips={deptFilter.length < 2 ? [] : selectedDepartmentLabels(deptFilter, departments).map(d => ({
            key: d.value,
            label: 'Department',
            value: d.label,
            onRemove: () => setDeptFilter(prev => prev.filter(x => x !== d.value)),
          }))}
          onClearAll={() => setDeptFilter([])}
        />

        {(groupByDept || deptFilter.length > 0) && (
          <p className="text-[11px] text-muted-foreground -mt-2">
            Departments are derived from the services each client buys — a client buying from several departments appears under each.
          </p>
        )}

        {/* What the last bulk change did, and a retry for the part it didn't. */}
        <BulkOutcomeBar
          report={bulkReport}
          busy={bulkBusy}
          onRetry={() => { const run = bulkRetryRef.current; if (run && bulkReport) void run(bulkReport.retryable) }}
          onDismiss={() => setBulkReport(null)}
        />

        {/* Select-all, only while selecting. Acts on what is on screen — the
            filters are the selection tool, so "all" means "all of these". */}
        {batchSel.mode && filtered.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground px-1 -mb-1 cursor-pointer w-fit">
            <input
              type="checkbox"
              className="accent-violet-500 w-3.5 h-3.5"
              checked={filtered.length > 0 && filtered.every(c => batchSel.isSelected(c.id))}
              onChange={() => batchSel.toggleAll(filtered.map(c => c.id))}
            />
            Select all {filtered.length} shown
          </label>
        )}

        {/* List */}
        <div className="space-y-2">
          {filtered.length === 0 && (
            <div className="flex flex-col items-center justify-center py-14 border border-dashed border-border/60 rounded-2xl bg-secondary/10">
              <Users2 className="w-8 h-8 text-muted-foreground/40 mb-2" />
              <p className="text-sm font-medium">No clients found</p>
              <p className="text-xs text-muted-foreground mt-1">
                {deptFilter.length > 0
                  ? 'No clients buy from the selected department yet.'
                  : search ? 'Try a different search.'
                  : filter === 'archived' ? 'No archived clients.'
                  : 'Add your first client to get started.'}
              </p>
            </div>
          )}
          {(() => {
            const renderClientRow = (client: ClientRow) => {
            const s = stats[client.id]
            const picked = batchSel.mode && batchSel.isSelected(client.id)
            return (
              <div key={client.id}
                className={`group bg-card border rounded-2xl px-4 md:px-5 py-3.5 flex items-center gap-3 hover:shadow-sm transition cursor-pointer ${
                  picked
                    ? 'border-violet-500/60 bg-violet-500/[0.04] ring-1 ring-violet-500/20'
                    : 'border-border/60 hover:border-primary/25'
                }`}
                // While selecting, the row toggles rather than navigates —
                // otherwise ticking twelve clients means twelve trips back.
                onClick={() => batchSel.mode
                  ? batchSel.toggle(client.id)
                  : router.push(`/dashboard/clients/${client.id}`)}>
                {batchSel.mode && (
                  <input
                    type="checkbox"
                    className="accent-violet-500 w-4 h-4 shrink-0"
                    checked={batchSel.isSelected(client.id)}
                    onChange={() => batchSel.toggle(client.id)}
                    onClick={e => e.stopPropagation()}
                    aria-label={`Select ${client.name}`}
                  />
                )}
                {/* Identity */}
                <div className="w-10 h-10 rounded-xl gradient-bg flex items-center justify-center text-white text-xs font-bold shrink-0">
                  {client.code || client.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold text-sm truncate">{client.name}</p>
                    {client.is_draft && (
                      <span title={client.draft_note || 'Trial client — not invoiced until approved'}
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-300 border border-sky-500/25 shrink-0 inline-flex items-center gap-1">
                        <FlaskConical className="w-3 h-3" />Draft · trial
                      </span>
                    )}
                    {client.pricing_pending && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/25 shrink-0">Needs pricing</span>
                    )}
                    {client.is_active === false && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 shrink-0">Archived</span>
                    )}
                    {client.business_partner_id && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20 shrink-0">Partner-referred</span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground truncate mt-0.5">
                    {[client.contact_name, ds(client.email, '••••@••••'), client.country].filter(Boolean).join(' · ') || '—'}
                  </p>
                  {client.is_draft && (client.draft_note || draftCreatorName(client)) && (
                    <p className="text-[11px] text-sky-700/80 dark:text-sky-300/80 truncate mt-0.5">
                      {[client.draft_note, draftCreatorName(client) && `added by ${draftCreatorName(client)}`].filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>
                {/* Stats */}
                <div className="hidden sm:flex items-center gap-5 shrink-0 text-right">
                  <div>
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Tasks</p>
                    <p className="text-sm font-semibold">{s?.tasks || 0}{(s?.activeTasks || 0) > 0 && <span className="text-blue-400 text-xs font-medium ml-1">({s!.activeTasks} open)</span>}</p>
                  </div>
                  <div>
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Services</p>
                    <p className="text-sm font-semibold">{s?.services || 0}</p>
                  </div>
                  {showAmounts && (
                    <div className="w-24">
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Outstanding</p>
                      <p className={`text-sm font-semibold ${(s?.outstanding || 0) > 0 ? 'text-amber-400' : 'text-muted-foreground'}`}>{inr(s?.outstanding || 0)}</p>
                    </div>
                  )}
                </div>
                {/* Row actions */}
                <div className="flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
                  <ClientWorkspaceButton client={client} />
                  {client.is_draft && canApproveDraft && client.is_active !== false && (
                    <button onClick={() => approve(client)} disabled={approvingId === client.id}
                      title="Make this a real client — from now on its work can be invoiced"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25 hover:bg-emerald-500/15 transition-colors disabled:opacity-50">
                      <CheckCircle2 className="w-3.5 h-3.5" />Approve
                    </button>
                  )}
                  {canEdit && (
                    <button onClick={() => openForm(client)} title="Edit client"
                      className="p-2 rounded-lg hover:bg-secondary text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 transition-opacity">
                      <Edit2 className="w-4 h-4" />
                    </button>
                  )}
                  {canEdit && (client.is_active === false ? (
                    <button onClick={() => restore(client)} title="Restore client"
                      className="p-2 rounded-lg hover:bg-emerald-500/15 text-muted-foreground hover:text-emerald-500 opacity-0 group-hover:opacity-100 transition-opacity">
                      <ArchiveRestore className="w-4 h-4" />
                    </button>
                  ) : (
                    <button onClick={() => setConfirmArchive(client)} title="Archive client"
                      className="p-2 rounded-lg hover:bg-amber-500/15 text-muted-foreground hover:text-amber-400 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Archive className="w-4 h-4" />
                    </button>
                  ))}
                  <ChevronRight className="w-4 h-4 text-muted-foreground/40" />
                </div>
              </div>
            )
            }

            if (!groupByDept) return filtered.map(renderClientRow)

            // Headings follow the filter. Without this, filtering to Branding
            // and grouping still rendered a Social Media heading — because the
            // clients that matched also buy from there — which reads as the
            // filter having failed. When nothing is filtered, every department
            // shows, as before.
            const allSections = [
              ...departments,
              { id: null as any, name: 'No department', color: null },
            ]
            const sections = deptFilter.length === 0
              ? allSections
              : allSections.filter(dep =>
                  dep.id ? deptFilter.includes(dep.id) : deptFilter.includes(NO_DEPARTMENT))
            return sections.map(dep => {
              const rows = filtered.filter(c => {
                // Override first, services otherwise — the same precedence the
                // filter and the form use.
                const deps = clientDepartmentIds(c, clientDepartments)
                return dep.id ? deps.includes(dep.id) : deps.length === 0
              })
              if (rows.length === 0) return null
              return (
                <div key={dep.id ?? 'none'} className="pt-2 first:pt-0">
                  <div className="flex items-center gap-2 mb-2 px-1">
                    <span className={`w-2 h-2 rounded-full ${dep.id ? (DEPT_DOT[dep.color ?? ''] || 'bg-muted-foreground/40') : 'bg-amber-500'}`} />
                    <h3 className={`text-[11px] font-semibold uppercase tracking-wider ${dep.id ? 'text-muted-foreground' : 'text-amber-500'}`}>{dep.name}</h3>
                    <span className="text-[10px] text-muted-foreground/50">{rows.length}</span>
                    <span className="flex-1 h-px bg-border/40" />
                  </div>
                  <div className="space-y-2">{rows.map(renderClientRow)}</div>
                </div>
              )
            })
          })()}
        </div>
      </div>

      {/* Add / Edit modal — essential fields; service pricing lives on the
          detail page + Pricing Matrix, so the form stays quick. */}
      {showForm && (
        <ModalOverlay onClose={() => setShowForm(false)}>
          <div className="bg-card border border-border rounded-2xl w-full max-w-lg shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border sticky top-0 bg-card rounded-t-2xl">
              <h2 className="font-semibold">{editingId ? 'Edit' : 'Add'} Client</h2>
              <button onClick={() => setShowForm(false)} className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={save} className="p-6 space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Client Name *</label>
                  <input value={form.name || ''} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} required className={inputCls} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Code</label>
                  <div className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-sm font-mono font-bold text-primary">{form.code || '—'}</div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Contact Person</label>
                  <input value={form.contact_name || ''} onChange={e => setForm(p => ({ ...p, contact_name: e.target.value }))} className={inputCls} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Phone</label>
                  <input value={form.phone || ''} onChange={e => setForm(p => ({ ...p, phone: e.target.value }))} className={inputCls} />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">Email</label>
                <input type="email" value={form.email || ''} onChange={e => setForm(p => ({ ...p, email: e.target.value }))} className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">Address</label>
                <textarea value={form.address || ''} onChange={e => setForm(p => ({ ...p, address: e.target.value }))} rows={2} className={inputCls + ' resize-none'} />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Country</label>
                  <input value={form.country || ''} onChange={e => setForm(p => ({ ...p, country: e.target.value }))} className={inputCls} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Currency</label>
                  <AppSelect value={form.default_currency || 'INR'} onChange={e => setForm(p => ({ ...p, default_currency: e.target.value }))}>
                    <option value="INR">INR</option>
                    {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </AppSelect>
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">GSTIN</label>
                  <input value={form.gstin || ''} onChange={e => setForm(p => ({ ...p, gstin: e.target.value }))} className={inputCls} placeholder="Optional" />
                </div>
              </div>
              {canSetDepartment && departments.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Department</label>
                  <AppSelect
                    value={form.department_id || ''}
                    onChange={e => setForm(p => ({ ...p, department_id: e.target.value || null }))}
                  >
                    <option value="">From its services (default)</option>
                    {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </AppSelect>
                  {/* Says what the default actually does, and — when an
                      override is set that its services contradict — which
                      departments it would otherwise be in. One of the two is
                      wrong, and the person editing is the one who can tell. */}
                  <p className="text-[11px] text-muted-foreground mt-1.5">
                    {(() => {
                      const derived = (editingId && clientDepartments[editingId]) || []
                      const names = derived
                        .map(id => departments.find(d => d.id === id)?.name)
                        .filter(Boolean)
                        .join(', ')
                      if (!form.department_id) {
                        return names
                          ? `Currently ${names}, from the services it buys.`
                          : 'Buys nothing yet, so it has no department. Pick one to file it anyway.'
                      }
                      return names
                        ? `Overrides its services, which say ${names}.`
                        : 'Filed here regardless of what it buys.'
                    })()}
                  </p>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                Service pricing for this client is managed on their dashboard and in Settings → Pricing Matrix.
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 rounded-lg border border-border text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">Cancel</button>
                <button type="submit" disabled={saving} className="gradient-bg text-white text-sm font-medium px-5 py-2 rounded-lg hover:opacity-90 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Save Client'}
                </button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* ── Bulk action bar ── */}
      {batchSel.mode && (
        <BatchActionBar
          count={batchSel.count}
          onClear={batchSel.clear}
          busy={bulkBusy}
          actions={[
            {
              key: 'department',
              label: 'Set department',
              icon: <Layers className="w-3.5 h-3.5" />,
              tint: 'violet',
              onClick: () => { setBulkDeptId(''); setBulkDeptOpen(true) },
            },
          ] as BatchAction[]}
        />
      )}

      {/* ── Bulk department picker ── */}
      {bulkDeptOpen && (
        <ModalOverlay onClose={() => setBulkDeptOpen(false)}>
          <div className="bg-card border border-border rounded-2xl w-full max-w-sm shadow-2xl p-6 space-y-4">
            <div>
              <h2 className="font-semibold text-sm">
                Set the department on {batchSel.count} client{batchSel.count !== 1 ? 's' : ''}
              </h2>
              <p className="text-xs text-muted-foreground mt-1">
                This overrides what their services say. Clearing it puts them back to
                deriving the department from the services they buy.
              </p>
            </div>
            <AppSelect value={bulkDeptId} onChange={e => setBulkDeptId(e.target.value)}>
              <option value="">Clear the override (derive from services)</option>
              {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </AppSelect>
            <div className="flex justify-end gap-2">
              <button onClick={() => setBulkDeptOpen(false)}
                className="px-4 py-2 rounded-lg border border-border text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">Cancel</button>
              <button onClick={startBulkDepartment} disabled={bulkBusy}
                className="px-4 py-2 rounded-lg bg-violet-600 text-white text-sm font-semibold hover:bg-violet-500 disabled:opacity-50 transition-colors">
                Continue
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      {/* The affected count, before anything is written. */}
      {bulkConfirm && (
        <ConfirmDialog
          title={`Change ${batchSel.count} client${batchSel.count !== 1 ? 's' : ''}?`}
          body={describeBulkPlan(batchSel.count, bulkConfirm.verb, 'client', bulkConfirm.qualifier)}
          confirmLabel="Apply"
          onConfirm={() => { const run = bulkConfirm.run; setBulkConfirm(null); run() }}
          onCancel={() => setBulkConfirm(null)}
        />
      )}

      {/* Archive confirm */}
      {confirmArchive && (
        <ModalOverlay onClose={() => setConfirmArchive(null)}>
          <div className="bg-card border border-border rounded-2xl w-full max-w-sm shadow-2xl p-6">
            <h2 className="font-semibold mb-1.5">Archive {confirmArchive.name}?</h2>
            <p className="text-sm text-muted-foreground mb-5">
              The client is hidden from lists and forms but nothing is deleted — tasks and invoices keep their history, and you can restore any time from the Archived filter.
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmArchive(null)} className="px-4 py-2 rounded-lg border border-border text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">Cancel</button>
              <button onClick={() => { archive(confirmArchive); setConfirmArchive(null) }}
                className="px-4 py-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-400 text-sm font-medium hover:bg-amber-500/25 transition-colors">
                Archive
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      <ToastContainer toasts={toast.toasts} onDismiss={toast.dismiss} />
    </>
  )
}
