'use client'

/**
 * Visibility Manager — one table per kind of item. Columns are brands and
 * (optionally) their departments; each cell says whether the row shows there.
 *
 *   faint ✓  shown automatically (it buys from / works with that brand)
 *   green ✓  ticked Show — always shown here
 *   red ✕    ticked Hide — never shown here
 *   ·        not shown
 *
 * Employees are different: a tick puts the person on that brand or department
 * (their real access), so it is a plain on/off.
 *
 * Changes save straight away (optimistic; undone on error). People by CQID.
 */

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Check, Eye, Search, X } from 'lucide-react'
import { useToast, ToastContainer } from '@/components/ui/toast'
import Select from '@/components/ui/select'
import type { MatrixPlace, MatrixRow, VisibilityMatrix } from '@/lib/visibility/matrix-load'
import { itemKey, placeKey, type VisItemType, type VisMode } from '@/lib/visibility/rules'
import { setEmployeePlace, setPlaceOnlyTicked, setVisibilityCell, setVisibilityCells } from './actions'

type Tab = 'client' | 'partner' | 'service' | 'employee'

const TABS: { key: Tab; label: string; hint: string }[] = [
  { key: 'client', label: 'Clients', hint: 'A client shows in a brand automatically when it buys that brand’s services. Tick Show to add it somewhere else, Hide to keep it out.' },
  { key: 'partner', label: 'Business partners', hint: 'A partner shows in a brand automatically when one of its clients is in that brand. Turn on “Only ticked” for a brand that should see only the partners you pick.' },
  { key: 'service', label: 'Services', hint: 'A service shows in its own brand and department automatically. Tick Show to offer it in another one too, Hide to keep it out of lists there.' },
  { key: 'employee', label: 'Employees', hint: 'A tick puts the person on that brand (all its departments) or on one department. This is their real access: what they can open follows it.' },
]

const PAGE = 200

export function VisibilityManager(props: VisibilityMatrix) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const { toasts, dismiss, toastError } = useToast()
  const [tab, setTab] = useState<Tab>('client')
  const [q, setQ] = useState('')
  const [brandFilter, setBrandFilter] = useState<string>('all')
  const [showDepts, setShowDepts] = useState(false)
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [limit, setLimit] = useState(PAGE)

  // Local copies, changed optimistically.
  const [rules, setRules] = useState<Map<string, VisMode>>(() => new Map(props.rules.map(r => [cellId(r.item_type, r.item_id, placeKey(r.place_type, r.place_id)), r.mode])))
  const [strict, setStrict] = useState<Set<string>>(() => new Set(props.settings.filter(s => s.only_ticked).map(s => `${s.item_type}@${placeKey(s.place_type, s.place_id)}`)))
  const [assigned, setAssigned] = useState<Map<string, Set<string>>>(() => new Map(props.employees.map(e => [e.id, new Set(e.auto)])))
  const [busy, setBusy] = useState(false)

  const brands = props.places.filter(p => p.type === 'brand')
  const columns = props.places.filter(p =>
    (brandFilter === 'all' || p.brandId === brandFilter) && (p.type === 'brand' || showDepts || brandFilter !== 'all'))

  const rows: MatrixRow[] = tab === 'client' ? props.clients : tab === 'partner' ? props.partners : tab === 'service' ? props.services : props.employees
  const itemType = tab === 'employee' ? null : tab as VisItemType

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return rows.filter(r => {
      if (needle && !(`${r.label} ${r.sub ?? ''}`.toLowerCase().includes(needle))) return false
      if (onlyChanged && itemType) return props.places.some(p => rules.has(cellId(itemType, r.id, p.key)))
      return true
    })
  }, [rows, q, onlyChanged, itemType, rules, props.places])

  async function save(fn: () => Promise<{ ok: boolean; error?: string }>, undo: () => void) {
    setBusy(true)
    try {
      const res = await fn()
      if (!res.ok) { undo(); toastError('Not saved', res.error) }
      else startTransition(() => router.refresh())
    } catch (e) {
      undo(); toastError('Not saved', e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  // ── Clients / partners / services ─────────────────────────────────────────
  function effective(type: VisItemType, row: MatrixRow, place: MatrixPlace): { shown: boolean; mode: VisMode | null; inherited: boolean } {
    const own = rules.get(cellId(type, row.id, place.key)) ?? null
    const brandKey = placeKey('brand', place.brandId)
    const fromBrand = place.type === 'department' ? rules.get(cellId(type, row.id, brandKey)) ?? null : null
    const mode = own ?? fromBrand
    const isStrict = strict.has(`${type}@${place.key}`) || (place.type === 'department' && strict.has(`${type}@${brandKey}`))
    const shown = mode === 'show' ? true : mode === 'hide' ? false : !isStrict && row.auto.includes(place.key)
    return { shown, mode: own, inherited: !own && !!fromBrand }
  }

  function cycle(type: VisItemType, row: MatrixRow, place: MatrixPlace) {
    const id = cellId(type, row.id, place.key)
    const cur = rules.get(id) ?? null
    // What the cell shows with no tick of its own (automatic, or the brand's tick).
    const autoShown = (() => {
      const without = new Map(rules); without.delete(id)
      const brandKey = placeKey('brand', place.brandId)
      const fromBrand = place.type === 'department' ? without.get(cellId(type, row.id, brandKey)) ?? null : null
      if (fromBrand) return fromBrand === 'show'
      const isStrict = strict.has(`${type}@${place.key}`) || (place.type === 'department' && strict.has(`${type}@${brandKey}`))
      return !isStrict && row.auto.includes(place.key)
    })()
    // Auto → the opposite of what it shows now → the other → Auto.
    const next: VisMode | null = cur === null ? (autoShown ? 'hide' : 'show') : cur === 'show' ? (autoShown ? null : 'hide') : (autoShown ? 'show' : null)
    const apply = (m: VisMode | null) => setRules(prev => { const n = new Map(prev); if (m) n.set(id, m); else n.delete(id); return n })
    apply(next)
    void save(() => setVisibilityCell(type, row.id, place.type, place.id, next), () => apply(cur))
  }

  function setColumn(type: VisItemType, place: MatrixPlace, mode: VisMode | null, list: MatrixRow[]) {
    const before = new Map(rules)
    setRules(prev => {
      const n = new Map(prev)
      for (const r of list) { const id = cellId(type, r.id, place.key); if (mode) n.set(id, mode); else n.delete(id) }
      return n
    })
    void save(
      () => setVisibilityCells(list.map(r => ({ itemType: type, itemId: r.id, placeType: place.type, placeId: place.id })), mode),
      () => setRules(before),
    )
  }

  function toggleStrict(type: VisItemType, place: MatrixPlace) {
    const k = `${type}@${place.key}`
    const on = !strict.has(k)
    const apply = (v: boolean) => setStrict(prev => { const n = new Set(prev); if (v) n.add(k); else n.delete(k); return n })
    apply(on)
    void save(() => setPlaceOnlyTicked(place.type, place.id, type, on), () => apply(!on))
  }

  // ── Employees ─────────────────────────────────────────────────────────────
  function toggleEmployee(row: MatrixRow, place: MatrixPlace) {
    const on = !assigned.get(row.id)?.has(place.key)
    const apply = (v: boolean) => setAssigned(prev => {
      const n = new Map(prev); const s = new Set(n.get(row.id) ?? [])
      if (v) s.add(place.key); else s.delete(place.key)
      n.set(row.id, s); return n
    })
    apply(on)
    void save(() => setEmployeePlace(row.id, place.type, place.id, on), () => apply(!on))
  }

  const shownRows = filtered.slice(0, limit)
  const tabInfo = TABS.find(t => t.key === tab)!

  return (
    <div className="space-y-4">
      <ToastContainer toasts={toasts} onDismiss={dismiss} />

      {!props.installed && (
        <div className="flex gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>Show / Hide ticks need one database step first (<code>supabase/migrations/20261225100000_visibility_rules.sql</code>). Until then you can look, and the Employees tab already works.</p>
        </div>
      )}

      <nav className="flex flex-wrap gap-1 border-b border-border" aria-label="What to manage">
        {TABS.map(t => {
          const n = t.key === 'client' ? props.clients.length : t.key === 'partner' ? props.partners.length : t.key === 'service' ? props.services.length : props.employees.length
          return (
            <button key={t.key} onClick={() => { setTab(t.key); setLimit(PAGE); setOnlyChanged(false) }}
              className={`border-b-2 px-3 py-2 text-sm font-medium ${tab === t.key ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
              {t.label} <span className="text-xs text-muted-foreground">{n}</span>
            </button>
          )
        })}
      </nav>

      <div className="flex gap-2 rounded-xl border border-border bg-card p-3 text-xs text-muted-foreground">
        <Eye className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div className="space-y-1">
          <p>{tabInfo.hint}</p>
          {itemType && (
            <p className="flex flex-wrap items-center gap-3">
              <Legend><Mark kind="auto" /> automatic</Legend>
              <Legend><Mark kind="show" /> ticked Show</Legend>
              <Legend><Mark kind="hide" /> ticked Hide</Legend>
              <Legend><Mark kind="none" /> not shown</Legend>
              <span>Tap a box to change it. A brand’s tick also applies to its departments unless the department has its own.</span>
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input className="w-full rounded-lg border border-border bg-card py-2 pl-9 pr-3 text-sm" placeholder={`Find ${tabInfo.label.toLowerCase()}`} value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE) }} />
        </div>
        <Select aria-label="Brand" value={brandFilter} onChange={e => setBrandFilter(e.target.value)} className="rounded-lg border border-border bg-card px-3 py-2 text-sm">
          <option value="all">All brands</option>
          {brands.map(b => <option key={b.id} value={b.id}>{b.name} + departments</option>)}
        </Select>
        {brandFilter === 'all' && (
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={showDepts} onChange={e => setShowDepts(e.target.checked)} /> Show departments
          </label>
        )}
        {itemType && (
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={onlyChanged} onChange={e => setOnlyChanged(e.target.checked)} /> Only changed rows
          </label>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-card">
            <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <th className="sticky left-0 z-20 min-w-[220px] bg-card px-3 py-2 font-medium">{tabInfo.label} ({filtered.length})</th>
              {columns.map(p => (
                <th key={p.key} className={`px-2 py-2 text-center font-medium ${p.type === 'brand' ? 'border-l border-border' : ''}`}>
                  <span className={`inline-flex items-center gap-1 ${p.type === 'department' ? 'normal-case text-[11px] font-normal' : ''}`}>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: p.color ?? '#7c3aed' }} />
                    {p.name}
                  </span>
                </th>
              ))}
            </tr>
            {itemType && (
              <tr className="border-b border-border text-[11px] text-muted-foreground">
                <th className="sticky left-0 z-20 bg-card px-3 py-1.5 text-left font-normal">Only show ticked here</th>
                {columns.map(p => {
                  const on = strict.has(`${itemType}@${p.key}`)
                  return (
                    <th key={p.key} className={`px-2 py-1.5 text-center font-normal ${p.type === 'brand' ? 'border-l border-border' : ''}`}>
                      <label className="inline-flex cursor-pointer items-center gap-1" title={on ? 'Only ticked rows show here' : 'Automatic rows show here too'}>
                        <input type="checkbox" disabled={busy || !props.installed} checked={on} onChange={() => toggleStrict(itemType, p)} />
                        {on ? 'On' : 'Off'}
                      </label>
                      <ColumnMenu disabled={busy || !props.installed || !filtered.length}
                        onPick={m => setColumn(itemType, p, m, filtered)} count={filtered.length} />
                    </th>
                  )
                })}
              </tr>
            )}
          </thead>
          <tbody>
            {shownRows.length === 0 && (
              <tr><td colSpan={columns.length + 1} className="py-8 text-center text-sm text-muted-foreground">Nothing matches.</td></tr>
            )}
            {shownRows.map(r => (
              <tr key={r.id} className="border-b border-border/60 last:border-0 hover:bg-secondary/40">
                <td className="sticky left-0 z-[5] bg-card px-3 py-1.5">
                  <div className="font-medium">{r.label}</div>
                  {r.sub && <div className="text-[11px] text-muted-foreground">{r.sub}</div>}
                </td>
                {columns.map(p => {
                  if (!itemType) {
                    const mine = assigned.get(r.id) ?? new Set<string>()
                    const on = mine.has(p.key)
                    const viaBrand = p.type === 'department' && mine.has(placeKey('brand', p.brandId))
                    return (
                      <td key={p.key} className={`px-2 py-1.5 text-center ${p.type === 'brand' ? 'border-l border-border' : ''}`}>
                        <button type="button" disabled={busy}
                          onClick={() => toggleEmployee(r, p)}
                          aria-label={`${r.label} on ${p.name}`}
                          title={on ? `On ${p.name} — tap to take off` : viaBrand ? `Has it through the whole brand` : `Tap to put on ${p.name}`}
                          className="inline-flex">
                          <Mark kind={on ? 'show' : viaBrand ? 'auto' : 'none'} />
                        </button>
                      </td>
                    )
                  }
                  const e = effective(itemType, r, p)
                  const kind = e.mode === 'show' ? 'show' : e.mode === 'hide' ? 'hide' : e.inherited ? (e.shown ? 'show-soft' : 'hide-soft') : e.shown ? 'auto' : 'none'
                  return (
                    <td key={p.key} className={`px-2 py-1.5 text-center ${p.type === 'brand' ? 'border-l border-border' : ''}`}>
                      <button type="button" disabled={busy || !props.installed}
                        onClick={() => cycle(itemType, r, p)}
                        aria-label={`${r.label} in ${p.name}: ${e.shown ? 'shown' : 'not shown'}`}
                        title={`${e.shown ? 'Shown' : 'Not shown'} in ${p.name}${e.mode ? ` (ticked ${e.mode === 'show' ? 'Show' : 'Hide'})` : e.inherited ? ' (from the brand)' : ' (automatic)'} — tap to change`}
                        className="inline-flex">
                        <Mark kind={kind} />
                      </button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {filtered.length > limit && (
        <div className="text-center">
          <button className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-secondary" onClick={() => setLimit(l => l + PAGE)}>
            Show more ({filtered.length - limit} left)
          </button>
        </div>
      )}
    </div>
  )
}

function cellId(type: VisItemType, id: string, place: string) {
  return `${itemKey(type, id)}|${place}`
}

function Legend({ children }: { children: React.ReactNode }) {
  return <span className="inline-flex items-center gap-1">{children}</span>
}

type MarkKind = 'auto' | 'show' | 'hide' | 'none' | 'show-soft' | 'hide-soft'

function Mark({ kind }: { kind: MarkKind }) {
  const base = 'inline-flex h-6 w-6 items-center justify-center rounded-md border text-xs'
  switch (kind) {
    case 'show': return <span className={`${base} border-emerald-600 bg-emerald-600 text-white`}><Check className="h-3.5 w-3.5" /></span>
    case 'hide': return <span className={`${base} border-red-500 bg-red-500 text-white`}><X className="h-3.5 w-3.5" /></span>
    case 'show-soft': return <span className={`${base} border-emerald-500/60 text-emerald-600`}><Check className="h-3.5 w-3.5" /></span>
    case 'hide-soft': return <span className={`${base} border-red-400/60 text-red-500`}><X className="h-3.5 w-3.5" /></span>
    case 'auto': return <span className={`${base} border-border bg-secondary text-muted-foreground`}><Check className="h-3.5 w-3.5" /></span>
    default: return <span className={`${base} border-dashed border-border text-muted-foreground/50`}>·</span>
  }
}

function ColumnMenu({ onPick, disabled, count }: { onPick: (m: VisMode | null) => void; disabled: boolean; count: number }) {
  return (
    <Select
      aria-label="Set the whole column"
      disabled={disabled}
      value=""
      onChange={e => {
        const v = e.target.value
        if (!v) return
        onPick(v === 'auto' ? null : (v as VisMode))
      }}
      className="mt-1 block w-full rounded border border-border bg-card px-1 py-0.5 text-[10px]"
    >
      <option value="">All {count} rows…</option>
      <option value="show">Show all</option>
      <option value="hide">Hide all</option>
      <option value="auto">Back to automatic</option>
    </Select>
  )
}
