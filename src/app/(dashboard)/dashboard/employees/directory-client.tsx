'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, ExternalLink, Filter, Plus, RotateCcw, Search, X } from 'lucide-react'
import Header from '@/components/layout/header'
import AppSelect from '@/components/ui/app-select'
import { OverflowMenu } from '@/components/ui/overflow-menu'
import { useBackClose } from '@/lib/mobile/back-stack'
import { nameFor } from '@/lib/utils/employee-display'
import { usePermissions } from '@/contexts/permission-context'
import type { DirectoryData, ProfileData } from '@/lib/employees/load'
import {
  filterDirectory, nextActionFor, viewCounts, NEXT_ACTION_LABEL,
  type DirectoryFilters, type DirectoryRow, type NextAction, type ViewFilter,
} from '@/lib/employees/search'
import { ACCESS_LABEL, type AppAccess } from '@/lib/employees/status'
import { AccessPill, EmployeeIdentity, EmploymentPill, StatusPill, expiryLabel, btn, inputCls } from '@/components/employees/bits'
import { ProfileHeader, OverviewFacts, nextStepText } from '@/components/employees/profile-summary'
import { InviteLinkDialog } from '@/components/employees/invite-dialog'
import { AddEmployeeSheet } from '@/components/employees/add-employee-sheet'
import { getQuickProfile, prepareInvite } from './actions'

const PAGE = 100
const VIEWS: { id: ViewFilter; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'all', label: 'All' },
  { id: 'archived', label: 'Archived' },
  { id: 'attention', label: 'Needs attention' },
]
const ACCESS_FILTERS: AppAccess[] = ['no_login', 'invite_pending', 'invite_expired', 'registered', 'disabled', 'needs_attention']

export default function DirectoryClient({ data }: { data: DirectoryData | null }) {
  const router = useRouter()
  const pathname = usePathname()
  const sp = useSearchParams()
  usePermissions() // registers this viewer's visible names before rows render
  const [, startTransition] = useTransition()

  // Filters live in the URL, so Back, a reload or a shared link keeps them.
  const filters: DirectoryFilters = {
    view: (VIEWS.some(v => v.id === sp.get('view')) ? sp.get('view') : 'active') as ViewFilter,
    q: sp.get('q') ?? '',
    designation: sp.get('d') ?? '',
    category: sp.get('c') ?? '',
    service: sp.get('s') ?? '',
    access: (sp.get('a') ?? '') as AppAccess | '',
  }
  const panelId = sp.get('p')
  const [q, setQ] = useState(filters.q)
  const [limit, setLimit] = useState(PAGE)
  const [showFilters, setShowFilters] = useState(!!(filters.designation || filters.category || filters.service || filters.access))
  const [adding, setAdding] = useState(false)
  const [invite, setInvite] = useState<{ cqid: string; url: string; expiresAt: string } | null>(null)
  const [rowBusy, setRowBusy] = useState<string | null>(null)
  const [rowError, setRowError] = useState<string | null>(null)

  const setParams = useCallback((next: Record<string, string | null>) => {
    const u = new URLSearchParams(sp.toString())
    for (const [k, v] of Object.entries(next)) { if (v) u.set(k, v); else u.delete(k) }
    const qs = u.toString()
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }))
  }, [sp, pathname, router])

  // Debounced search → URL.
  useEffect(() => {
    if (q === filters.q) return
    const t = setTimeout(() => setParams({ q: q.trim() ? q : null }), 200)
    return () => clearTimeout(t)
  }, [q]) // eslint-disable-line react-hooks/exhaustive-deps

  // A person may finish registering in another tab: refresh when this one is looked at again.
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') router.refresh() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [router])

  const rows = useMemo(() => data?.rows ?? [], [data])
  const counts = useMemo(() => viewCounts(rows), [rows])
  const shown = useMemo(() => filterDirectory(rows, { ...filters, q }, nameFor), [rows, q, filters.view, filters.designation, filters.category, filters.service, filters.access]) // eslint-disable-line react-hooks/exhaustive-deps
  // Back to the first page whenever the search or a filter changes.
  const filterKey = [q, filters.view, filters.designation, filters.category, filters.service, filters.access].join('|')
  const [seenFilterKey, setSeenFilterKey] = useState(filterKey)
  if (filterKey !== seenFilterKey) { setSeenFilterKey(filterKey); setLimit(PAGE) }
  const secondaryActive = !!(filters.designation || filters.category || filters.service || filters.access)
  const anyFilter = !!(q.trim() || secondaryActive || filters.view !== 'active')

  const caps = data?.caps
  const can = { invite: !!caps?.canInvite, review: !!caps?.canReview, edit: !!caps?.canEdit }

  const reset = () => { setQ(''); setParams({ q: null, view: null, d: null, c: null, s: null, a: null }) }

  const runNext = async (row: DirectoryRow, action: NextAction) => {
    setRowError(null)
    if (action === 'invite' || action === 'renew_invite') {
      setRowBusy(row.id)
      const r = await prepareInvite(row.id).catch(() => ({ ok: false as const, error: 'Could not prepare the invitation. Try again.' }))
      setRowBusy(null)
      if (!r.ok) { setRowError(`${row.cqid}: ${r.error}`); return }
      setInvite({ cqid: row.cqid, url: r.data.url, expiresAt: r.data.expiresAt })
      router.refresh()
      return
    }
    if (action === 'review') { router.push(`/dashboard/employees/${row.id}#corrections`); return }
    if (action === 'finish_setup') { router.push(`/dashboard/employees/${row.id}?edit=work`); return }
    setParams({ p: row.id })
  }

  if (!data || !caps) {
    return (
      <>
        <Header title="Employees" />
        <div className="mx-auto max-w-3xl p-6">
          <div role="alert" className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-5 text-sm">
            <p className="font-medium">Employees could not be loaded.</p>
            <p className="mt-1 text-muted-foreground">This is a loading problem, not an empty list. Check your connection and try again.</p>
            <button className={`${btn.secondary} mt-3`} onClick={() => router.refresh()}><RotateCcw className="h-4 w-4" aria-hidden /> Try again</button>
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      <Header
        title="Employees"
        subtitle={<span>{counts.active} active{caps.seesEveryone ? '' : ' · people you work with'}</span>}
        actions={caps.canCreate ? (
          <button className={btn.primary} onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> Add employee</button>
        ) : undefined}
      />

      <div className="mx-auto w-full max-w-7xl px-3 pb-10 pt-3 sm:px-6">
        {data.partial.length > 0 && (
          <p role="status" className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
            <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden />
            Some details could not be loaded ({data.partial.join(', ')}). What you see may be incomplete.
          </p>
        )}

        {/* Search and views */}
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <label className="relative flex-1">
            <span className="sr-only">Search employees</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder={caps.canSeeContacts ? 'Search CQID, name, email or phone' : 'Search CQID or name'}
              className={`${inputCls} pl-9`}
              inputMode="search"
              autoComplete="off"
            />
            {q && (
              <button type="button" onClick={() => setQ('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground">
                <X className="h-4 w-4" aria-hidden />
              </button>
            )}
          </label>
          <div className="flex items-center gap-2 overflow-x-auto">
            <div role="tablist" aria-label="Which employees" className="flex shrink-0 rounded-lg border border-border bg-muted/40 p-0.5">
              {VIEWS.filter(v => v.id !== 'attention' || counts.attention > 0 || filters.view === 'attention').map(v => (
                <button key={v.id} role="tab" aria-selected={filters.view === v.id}
                  onClick={() => setParams({ view: v.id === 'active' ? null : v.id })}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${filters.view === v.id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'} ${v.id === 'attention' && counts.attention ? 'text-amber-700 dark:text-amber-300' : ''}`}>
                  {v.label} <span className="tabular-nums opacity-70">{counts[v.id]}</span>
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setShowFilters(s => !s)} aria-expanded={showFilters}
              className={`${btn.secondary} shrink-0 py-1.5 text-xs ${secondaryActive ? 'border-primary/40 text-primary' : ''}`}>
              <Filter className="h-3.5 w-3.5" aria-hidden /> Filters{secondaryActive ? ' · on' : ''}
            </button>
            {anyFilter && <button type="button" onClick={reset} className={`${btn.ghost} shrink-0 py-1.5 text-xs`}>Reset</button>}
          </div>
        </div>

        {showFilters && (
          <div className="mt-2 grid grid-cols-1 gap-2 rounded-xl border border-border bg-card p-3 sm:grid-cols-2 lg:grid-cols-4">
            <FilterSelect label="Designation" value={filters.designation ?? ''} onChange={v => setParams({ d: v })}
              options={[{ id: 'none', name: 'No designation' }, ...data.designations]} />
            <FilterSelect label="Department" value={filters.category ?? ''} onChange={v => setParams({ c: v })} options={data.categories} />
            <FilterSelect label="Direct service" value={filters.service ?? ''} onChange={v => setParams({ s: v })} options={data.services} />
            <FilterSelect label="App access" value={filters.access ?? ''} onChange={v => setParams({ a: v })}
              options={ACCESS_FILTERS.map(a => ({ id: a, name: ACCESS_LABEL[a] }))} />
          </div>
        )}

        {rowError && <p role="alert" className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{rowError}</p>}

        <p className="mt-3 text-xs text-muted-foreground" aria-live="polite">
          {shown.length === rows.length ? `${rows.length} people` : `${shown.length} of ${rows.length} people`}
        </p>

        {/* List */}
        {rows.length === 0 ? (
          <Empty title="No employees yet" body={caps.seesEveryone ? 'Add the first person to get started.' : 'You see people who share a service with you. None share one yet.'} />
        ) : shown.length === 0 ? (
          <Empty title="Nobody matches" body="Try a CQID like CQID004, or reset the filters." action={<button className={btn.secondary} onClick={reset}>Reset filters</button>} />
        ) : (
          <>
            {/* Desktop table */}
            <div className="mt-2 hidden overflow-hidden rounded-xl border border-border bg-card md:block">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/30 text-left text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 font-medium">Employee</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Designation</th>
                    <th scope="col" className="hidden px-3 py-2.5 font-medium lg:table-cell">Department or services</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">App access</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {shown.slice(0, limit).map(r => {
                    const action = nextActionFor(r, can)
                    return (
                      <tr key={r.id} className={`group cursor-pointer hover:bg-muted/40 ${panelId === r.id ? 'bg-primary/5' : ''}`}
                        onClick={() => setParams({ p: r.id })}>
                        <td className="px-4 py-2.5">
                          <button type="button" className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded-md"
                            onClick={e => { e.stopPropagation(); setParams({ p: r.id }) }} aria-label={`Open ${nameFor(r.cqid)}`}>
                            <EmployeeIdentity cqid={r.cqid} avatarUrl={r.avatarUrl} />
                          </button>
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground">{r.designation?.name ?? <span className="text-amber-700 dark:text-amber-300">Not set</span>}</td>
                        <td className="hidden px-3 py-2.5 lg:table-cell"><Assignments row={r} /></td>
                        <td className="px-3 py-2.5"><EmploymentPill value={r.employment} /></td>
                        <td className="px-3 py-2.5">
                          <AccessPill value={r.access} title={r.warnings.join(' ')} />
                          {r.inviteExpiresAt && <span className="ml-1.5 text-[11px] text-muted-foreground" suppressHydrationWarning>{expiryLabel(r.inviteExpiresAt)}</span>}
                        </td>
                        <td className="px-3 py-2.5 text-right" onClick={e => e.stopPropagation()}>
                          <RowActions row={r} action={action} busy={rowBusy === r.id} onRun={runNext} onOpen={() => setParams({ p: r.id })} />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Phone list: identity, designation, status and next action first */}
            <ul className="mt-2 space-y-2 md:hidden">
              {shown.slice(0, limit).map(r => {
                const action = nextActionFor(r, can)
                return (
                  <li key={r.id} className="rounded-xl border border-border bg-card p-3">
                    <button type="button" className="w-full text-left" onClick={() => setParams({ p: r.id })}>
                      <EmployeeIdentity cqid={r.cqid} avatarUrl={r.avatarUrl} size={40} sub={r.designation?.name ?? 'No designation'} />
                    </button>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <EmploymentPill value={r.employment} />
                      <AccessPill value={r.access} />
                      {r.attention.filter(a => a.kind !== 'invite_expired' && a.kind !== 'no_designation').map(a => <StatusPill key={a.kind} tone="warn">{a.label}</StatusPill>)}
                    </div>
                    {action !== 'open' && (
                      <div className="mt-2">
                        <button className={`${btn.secondary} w-full py-2`} disabled={rowBusy === r.id} onClick={() => void runNext(r, action)}>
                          {rowBusy === r.id ? 'Working…' : NEXT_ACTION_LABEL[action]}
                        </button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>

            {shown.length > limit && (
              <div className="mt-3 flex justify-center">
                <button className={btn.secondary} onClick={() => setLimit(l => l + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more</button>
              </div>
            )}
          </>
        )}
      </div>

      {panelId && <QuickPanel id={panelId} onClose={() => setParams({ p: null })} />}
      {adding && caps && (
        <AddEmployeeSheet caps={caps} designations={data.designations} categories={data.categories} services={data.services}
          onClose={() => setAdding(false)}
          onCreated={(id) => { setAdding(false); router.refresh(); setParams({ p: id }) }} />
      )}
      {invite && <InviteLinkDialog {...invite} onClose={() => setInvite(null)} />}
    </>
  )
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string | null) => void; options: { id: string; name: string }[] }) {
  return (
    <label className="block text-xs text-muted-foreground">
      <span className="mb-1 block">{label}</span>
      <AppSelect value={value} onChange={e => onChange(e.target.value || null)}>
        <option value="">Any</option>
        {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
      </AppSelect>
    </label>
  )
}

function Assignments({ row }: { row: DirectoryRow }) {
  const [open, setOpen] = useState(false)
  const labels = [...row.categories.map(c => ({ ...c, kind: 'Department' })), ...row.services.map(s => ({ ...s, kind: 'Service' }))]
  if (!labels.length) return <span className="text-xs text-muted-foreground">{row.isAdminDesignation ? 'All (admin)' : 'None'}</span>
  const first = open ? labels : labels.slice(0, 2)
  return (
    <span className="flex flex-wrap items-center gap-1">
      {first.map(l => (
        <span key={`${l.kind}-${l.id}`} title={l.kind} className={`max-w-[11rem] truncate rounded-md px-1.5 py-0.5 text-[11px] ${l.kind === 'Department' ? 'bg-primary/10 text-primary' : 'bg-muted text-foreground'}`}>{l.name}</span>
      ))}
      {labels.length > 2 && (
        <button type="button" onClick={e => { e.stopPropagation(); setOpen(o => !o) }} className="rounded-md px-1 text-[11px] text-muted-foreground hover:text-foreground" aria-expanded={open}>
          {open ? 'less' : `+${labels.length - 2}`}
        </button>
      )}
    </span>
  )
}

function RowActions({ row, action, busy, onRun, onOpen }: { row: DirectoryRow; action: NextAction; busy: boolean; onRun: (r: DirectoryRow, a: NextAction) => void; onOpen: () => void }) {
  const router = useRouter()
  return (
    <span className="inline-flex items-center gap-1">
      {action !== 'open' && (
        <button type="button" className={`${btn.secondary} py-1 text-xs`} disabled={busy} onClick={() => onRun(row, action)}>
          {busy ? 'Working…' : NEXT_ACTION_LABEL[action]}
        </button>
      )}
      <OverflowMenu label={`More for ${row.cqid}`} items={[
        { label: 'Quick view', onClick: onOpen },
        { label: 'Open full profile', icon: ExternalLink, onClick: () => router.push(`/dashboard/employees/${row.id}`) },
        { label: 'Copy CQID', onClick: () => { void navigator.clipboard?.writeText(row.cqid) } },
      ]} />
    </span>
  )
}

function Empty({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="mt-3 rounded-2xl border border-dashed border-border p-8 text-center">
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{body}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

/**
 * Right-hand quick profile on desktop, a full-screen sheet on a phone. It
 * shows the same header and facts as the full profile and links there for
 * editing, so there is one editor, not two.
 */
function QuickPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; p: ProfileData }>({ status: 'loading' })
  const reqRef = useRef(0)
  const closeRef = useRef<HTMLButtonElement>(null)
  useBackClose(true, onClose)

  // Show "loading" as soon as another person is picked (adjusted during render).
  const [seenId, setSeenId] = useState(id)
  if (id !== seenId) { setSeenId(id); setState({ status: 'loading' }) }

  useEffect(() => {
    const n = ++reqRef.current
    getQuickProfile(id)
      .then(r => { if (n === reqRef.current) setState(r.ok ? { status: 'ok', p: r.data } : { status: 'error', error: r.error }) })   // ignore stale answers
      .catch(() => { if (n === reqRef.current) setState({ status: 'error', error: 'Could not load this profile. Try again.' }) })
  }, [id])

  useEffect(() => { closeRef.current?.focus() }, [id])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <aside aria-label="Employee quick view"
      className="fixed inset-0 z-50 flex flex-col bg-background md:inset-y-0 md:left-auto md:right-0 md:w-[420px] md:border-l md:border-border md:shadow-2xl">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <span className="text-xs font-medium text-muted-foreground">Quick view</span>
        <div className="flex items-center gap-1">
          <Link href={`/dashboard/employees/${id}`} className={`${btn.ghost} py-1 text-xs`}>Full profile <ExternalLink className="h-3.5 w-3.5" aria-hidden /></Link>
          <button ref={closeRef} type="button" onClick={onClose} className={`${btn.ghost} p-1.5`} aria-label="Close quick view"><X className="h-4 w-4" aria-hidden /></button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {state.status === 'loading' && (
          <div className="space-y-3" aria-busy="true">
            <div className="flex items-center gap-3"><div className="h-12 w-12 animate-pulse rounded-xl bg-muted" /><div className="h-4 w-32 animate-pulse rounded bg-muted" /></div>
            <div className="h-24 animate-pulse rounded-xl bg-muted" />
          </div>
        )}
        {state.status === 'error' && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{state.error}</p>}
        {state.status === 'ok' && <QuickBody p={state.p} />}
      </div>
    </aside>
  )
}

function QuickBody({ p }: { p: ProfileData }) {
  const step = nextStepText(p)
  return (
    <div className="space-y-4">
      <ProfileHeader p={p} compact />
      {step && <p className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">{step}</p>}
      <OverviewFacts p={p} />
      <div>
        <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Services</h3>
        {p.assignments.effective.length ? (
          <ul className="flex flex-wrap gap-1">
            {p.assignments.effective.slice(0, 12).map(s => (
              <li key={s.id} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px]" title={s.direct ? 'Assigned directly' : `Included through ${s.viaCategories.join(', ')}`}>{s.name}</li>
            ))}
            {p.assignments.effective.length > 12 && <li className="px-1 text-[11px] text-muted-foreground">+{p.assignments.effective.length - 12} more</li>}
          </ul>
        ) : <p className="text-xs text-muted-foreground">{p.isAdminDesignation ? 'Admins see every service.' : 'No services assigned.'}</p>}
      </div>
      {p.work && (
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label="Open tasks" value={p.work.openTasks} />
          <Stat label="Open requests" value={p.work.openRequests} />
          <Stat label="Overdue" value={p.work.overdue} warn={p.work.overdue > 0} />
        </div>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        <Link href={`/dashboard/employees/${p.id}`} className={btn.primary}>Open full profile</Link>
        {p.caps.canEdit && <Link href={`/dashboard/employees/${p.id}?edit=contact`} className={btn.secondary}>Edit details</Link>}
      </div>
    </div>
  )
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className={`rounded-lg border p-2 ${warn ? 'border-amber-500/30 bg-amber-500/5' : 'border-border'}`}>
      <div className="text-base font-semibold tabular-nums">{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  )
}
