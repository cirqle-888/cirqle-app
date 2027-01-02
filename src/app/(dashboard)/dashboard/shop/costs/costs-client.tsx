'use client'

/**
 * Costs & Plans — the interactive client. Reads arrive as props from the server
 * page; writes go through actions.ts. All sums come from lib/shop/costing.
 */

import { useState } from 'react'
import Header from '@/components/layout/header'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import AppSelect from '@/components/ui/app-select'
import { EmptyState } from '@/components/ui/empty-state'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ToastContainer, useToast } from '@/components/ui/toast'
import { Calculator, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react'
import { addonCost, hasTarget, itemLabel, planCost, type Costing, type CostPlan } from '@/lib/shop/costing'
import { deleteCosting, saveCosting, type CostingInput } from './actions'

const INPUT = 'w-full h-9 px-3 rounded-lg bg-secondary text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary'
const rupees = (n: number) => (n < 0 ? '−₹' : '₹') + Math.abs(Math.round(n)).toLocaleString('en-IN')
const unit = (n: number) => '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const percent = (m: number | null) => (m === null ? '' : ` (${Math.round(m * 100)}%)`)

export default function CostsClient({ costings: initial, notSetUp }: { costings: Costing[]; notSetUp: boolean }) {
  const toast = useToast()
  const [costings, setCostings] = useState(initial)
  const [edit, setEdit] = useState<Costing | 'new' | null>(null)
  const [remove, setRemove] = useState<Costing | null>(null)

  async function store(input: CostingInput) {
    const res = await saveCosting(input)
    if (!res.ok || !res.data) { toast.error('Could not save', res.error); return }
    const saved = res.data
    setCostings(prev => (input.id ? prev.map(c => (c.id === saved.id ? saved : c)) : [...prev, saved]))
    setEdit(null)
    toast.success(`${saved.name} saved`)
  }

  async function confirmRemove(c: Costing) {
    setRemove(null)
    const res = await deleteCosting(c.id)
    if (!res.ok) { toast.error('Could not delete it', res.error); return }
    setCostings(prev => prev.filter(x => x.id !== c.id))
    setEdit(null)
    toast.success(`${c.name} deleted`)
  }

  return (
    <>
      <Header
        title="Costs & Plans"
        subtitle="What each Memoura hamper costs, its plans and prices"
        actions={notSetUp ? undefined : (
          <Button size="sm" onClick={() => setEdit('new')}><Plus className="w-4 h-4 mr-1.5" /> Add hamper</Button>
        )}
      />

      <div className="px-4 sm:px-6 pt-4 pb-16 max-w-[1100px] mx-auto w-full space-y-6">
        {notSetUp ? (
          <Card><CardContent className="p-0">
            <EmptyState icon={Calculator} title="Costs & Plans is not switched on yet" body="Its table has not been created in the database. Ask the admin to run the shop costings migration." />
          </CardContent></Card>
        ) : costings.length === 0 ? (
          <Card><CardContent className="p-0">
            <EmptyState icon={Calculator} title="No hampers yet" body="Add a hamper with its plans, prices and what each item costs."
              action={{ label: 'Add hamper', onClick: () => setEdit('new') }} />
          </CardContent></Card>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">For the team only. Customers and the website never see this page. Changing a price here does not change the website.</p>
            {costings.map(c => <Hamper key={c.id} c={c} onEdit={() => setEdit(c)} />)}
          </>
        )}
      </div>

      {edit && (
        <CostingModal key={edit === 'new' ? 'new' : edit.id} costing={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)} onSave={store} onDelete={edit === 'new' ? undefined : () => setRemove(edit)} />
      )}
      {remove && (
        <ConfirmDialog danger title={`Delete ${remove.name}?`} body="Its plans, prices and costs will no longer show on this page." confirmLabel="Delete"
          onConfirm={() => confirmRemove(remove)} onCancel={() => setRemove(null)} />
      )}
      <ToastContainer toasts={toast.toasts} onDismiss={toast.dismiss} />
    </>
  )
}

function Hamper({ c, onEdit }: { c: Costing; onEdit: () => void }) {
  const targets = hasTarget(c)
  return (
    <section aria-label={c.name}>
      <div className="flex items-start justify-between gap-3 mb-2">
        <div>
          <h2 className="text-base font-semibold">{c.name}</h2>
          {c.note && <p className="text-xs text-muted-foreground mt-0.5 max-w-[75ch]">{c.note}</p>}
        </div>
        <Button variant="secondary" size="sm" onClick={onEdit} aria-label={`Edit ${c.name}`}><Pencil className="w-3.5 h-3.5 mr-1.5" /> Edit</Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {c.plans.map(p => <PlanCard key={p.key} c={c} plan={p} targets={targets} />)}
      </div>

      {c.items.length > 0 && (
        <Card className="mt-3"><CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-xs text-muted-foreground border-b border-border">
                <th scope="col" className="text-left font-medium px-3 py-2 min-w-[110px]">Item</th>
                <th scope="col" className="text-right font-medium px-3 py-2 whitespace-nowrap">Cost now</th>
                {targets && <th scope="col" className="text-right font-medium px-3 py-2">Target</th>}
                {c.plans.map(p => <th key={p.key} scope="col" className="text-right font-medium px-3 py-2 whitespace-nowrap">{p.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {c.items.map((i, n) => (
                <tr key={n} className="border-b border-border/50">
                  <th scope="row" className="text-left font-normal px-3 py-1.5">
                    {i.name}{i.estimate && <span className="block sm:inline sm:ml-1.5 text-[11px] text-muted-foreground">Estimate</span>}
                  </th>
                  <td className="text-right px-3 py-1.5">{unit(i.now)}</td>
                  {targets && <td className="text-right px-3 py-1.5 text-muted-foreground">{i.target === null ? '–' : unit(i.target)}</td>}
                  {c.plans.map(p => <td key={p.key} className="text-right px-3 py-1.5">{i.qty[p.key] ? (i.qty[p.key] === 0.5 ? '½' : i.qty[p.key]) : <span className="text-muted-foreground">–</span>}</td>)}
                </tr>
              ))}
              <tr>
                <th scope="row" colSpan={targets ? 3 : 2} className="text-left font-normal text-muted-foreground px-3 py-2">Making charge</th>
                {c.plans.map(p => <td key={p.key} className="text-right px-3 py-2">{unit(p.labour)}</td>)}
              </tr>
              <tr className="border-t border-border font-medium">
                <th scope="row" colSpan={targets ? 3 : 2} className="text-left font-medium px-3 py-2">Total cost, with {c.waste_pct}% for waste</th>
                {c.plans.map(p => <td key={p.key} className="text-right px-3 py-2">{planCost(c, p).known ? rupees(planCost(c, p).total) : '–'}</td>)}
              </tr>
            </tbody>
          </table>
        </CardContent></Card>
      )}

      {c.addons.length > 0 && (
        <Card className="mt-3"><CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-xs text-muted-foreground border-b border-border">
                <th scope="col" className="text-left font-medium px-3 py-2">Optional extras, added to the price</th>
                <th scope="col" className="text-right font-medium px-3 py-2 whitespace-nowrap">Cost now</th>
                <th scope="col" className="text-right font-medium px-3 py-2 whitespace-nowrap">Extra price</th>
                <th scope="col" className="text-right font-medium px-3 py-2">Left</th>
              </tr>
            </thead>
            <tbody>
              {c.addons.map((a, n) => {
                const k = addonCost(c, a)
                return (
                  <tr key={n} className="border-b border-border/50 last:border-0">
                    <th scope="row" className="text-left font-normal px-3 py-1.5">{a.name}
                      <span className="block text-[11px] text-muted-foreground">{[a.status === 'proposed' && 'Proposed price', a.estimate && 'estimated cost'].filter(Boolean).join(', ')}</span>
                    </th>
                    <td className="text-right px-3 py-1.5">{unit(a.cost)}</td>
                    <td className="text-right px-3 py-1.5 font-medium">+{unit(a.price)}</td>
                    <td className={`text-right px-3 py-1.5 ${k.belowLowest ? 'text-red-400' : 'text-green-500'}`}>{rupees(k.left)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </CardContent></Card>
      )}
    </section>
  )
}

function PlanCard({ c, plan, targets }: { c: Costing; plan: CostPlan; targets: boolean }) {
  const now = planCost(c, plan), aim = planCost(c, plan, 'target')
  const inside = c.items.filter(i => i.qty[plan.key]).map(i => itemLabel(i.name, i.qty[plan.key]))
  return (
    <Card><CardContent className="p-3 flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h3 className="text-sm font-medium">{plan.name}</h3>
        <span className={`text-[11px] px-2 py-0.5 rounded-full ${plan.status === 'confirmed' ? 'bg-green-500/15 text-green-500' : 'bg-orange-500/15 text-orange-400'}`}>
          {plan.status === 'confirmed' ? 'Confirmed' : 'Proposed'}
        </span>
      </div>
      <div className="text-2xl font-semibold tabular-nums mt-1">{rupees(plan.price)}</div>
      <div className="text-xs text-muted-foreground">
        {plan.delivery === 'free' ? 'Free delivery' : 'Courier extra'}{plan.courier !== null && `, about ${rupees(plan.courier)}`}
      </div>
      {now.known ? (
        <>
          <dl className="mt-3 text-sm tabular-nums space-y-1">
            <Line label="Cost now" value={rupees(now.total)} />
            <Line label="Left" value={rupees(now.left) + percent(now.margin)} tone={now.belowLowest ? 'text-red-400' : 'text-green-500'} />
            {targets && <Line label="Left at target costs" value={rupees(aim.left) + percent(aim.margin)} />}
          </dl>
          {now.belowLowest && <p className="text-[11px] text-red-400 mt-1">Too low. Charge at least {rupees(now.lowestPrice)} to keep 10%.</p>}
          {plan.delivery === 'free' && plan.courier === null && <p className="text-[11px] text-orange-400 mt-1">Courier cost is not added yet.</p>}
          <p className="text-xs text-muted-foreground mt-3 pt-2 border-t border-border/50">{inside.join(', ')}</p>
        </>
      ) : <p className="text-xs text-muted-foreground mt-3">No item costs added yet.</p>}
    </CardContent></Card>
  )
}

function Line({ label, value, tone = '' }: { label: string; value: string; tone?: string }) {
  return <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{label}</dt><dd className={`font-medium ${tone}`}>{value}</dd></div>
}

// ── Edit form ────────────────────────────────────────────────────────────────

interface PlanDraft { key: string; name: string; price: string; status: string; labour: string; delivery: string; courier: string }
interface ItemDraft { id: number; name: string; now: string; target: string; estimate: boolean; qty: Record<string, string> }

interface AddonDraft { id: number; name: string; cost: string; price: string; status: string; estimate: boolean }

const nextId = (rows: { id: number }[]) => Math.max(-1, ...rows.map(r => r.id)) + 1
const str = (n: number | null) => (n === null ? '' : String(n))
const newPlan = (taken: string[]): PlanDraft => {
  let n = taken.length + 1
  while (taken.includes(`plan-${n}`)) n++
  return { key: `plan-${n}`, name: '', price: '', status: 'proposed', labour: '', delivery: 'extra', courier: '' }
}

function CostingModal({ costing, onClose, onSave, onDelete }: {
  costing: Costing | null
  onClose: () => void
  onSave: (input: CostingInput) => Promise<void>
  onDelete?: () => void
}) {
  const [name, setName] = useState(costing?.name ?? '')
  const [note, setNote] = useState(costing?.note ?? '')
  const [waste, setWaste] = useState(String(costing?.waste_pct ?? 5))
  const [plans, setPlans] = useState<PlanDraft[]>(() => costing
    ? costing.plans.map(p => ({ ...p, price: str(p.price), labour: str(p.labour), courier: str(p.courier) }))
    : [newPlan([])])
  const [items, setItems] = useState<ItemDraft[]>(() => (costing?.items ?? []).map((i, id) => ({
    id, name: i.name, now: str(i.now), target: str(i.target), estimate: i.estimate,
    qty: Object.fromEntries(Object.entries(i.qty).map(([k, v]) => [k, String(v)])),
  })))
  const [addons, setAddons] = useState<AddonDraft[]>(() => (costing?.addons ?? []).map((a, id) => ({ ...a, id, cost: str(a.cost), price: str(a.price) })))
  const [saving, setSaving] = useState(false)

  const setAddon = (id: number, patch: Partial<AddonDraft>) => setAddons(prev => prev.map(a => (a.id === id ? { ...a, ...patch } : a)))
  const setPlan = (key: string, patch: Partial<PlanDraft>) => setPlans(prev => prev.map(p => (p.key === key ? { ...p, ...patch } : p)))
  const setItem = (id: number, patch: Partial<ItemDraft>) => setItems(prev => prev.map(i => (i.id === id ? { ...i, ...patch } : i)))

  const notNumber = (v: string) => v.trim() !== '' && !(Number(v) >= 0)
  const problem = !name.trim() ? 'Give the hamper a name.'
    : plans.length === 0 ? 'Add at least one plan.'
    : plans.some(p => !p.name.trim() || !(Number(p.price) > 0)) ? 'Every plan needs a name and a price.'
    : items.some(i => !i.name.trim()) ? 'Every item needs a name.'
    : addons.some(a => !a.name.trim() || !(Number(a.price) > 0)) ? 'Every optional extra needs a name and a price.'
    : notNumber(waste) || addons.some(a => notNumber(a.cost)) || plans.some(p => notNumber(p.labour) || notNumber(p.courier))
      || items.some(i => notNumber(i.now) || notNumber(i.target) || plans.some(p => notNumber(i.qty[p.key] ?? ''))) ? 'Use numbers only for amounts.'
    : null

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="bg-card w-full sm:max-w-3xl sm:rounded-2xl rounded-t-2xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-border sticky top-0 bg-card z-10">
          <h2 className="text-base font-semibold">{costing ? `Edit ${costing.name}` : 'Add hamper'}</h2>
          <button onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-4 space-y-5">
          <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
            <Field label="Hamper name *"><input value={name} onChange={e => setName(e.target.value)} maxLength={80} className={INPUT} /></Field>
            <Field label="Waste (%)"><input value={waste} onChange={e => setWaste(e.target.value)} inputMode="decimal" className={INPUT} /></Field>
          </div>
          <Field label="Note"><textarea value={note} onChange={e => setNote(e.target.value)} maxLength={500} rows={2} className={INPUT.replace('h-9 px-3', 'px-3 py-2')} /></Field>

          <div>
            <h3 className="text-sm font-medium mb-2">Plans and prices</h3>
            <div className="space-y-3">
              {plans.map(p => (
                <div key={p.key} className="rounded-lg border border-border p-3">
                  <div className="grid grid-cols-2 sm:grid-cols-[1.2fr_0.9fr_1.4fr_0.8fr_1fr_0.8fr] gap-3">
                    <Field label="Plan *"><input value={p.name} onChange={e => setPlan(p.key, { name: e.target.value })} maxLength={40} className={INPUT} /></Field>
                    <Field label="Price (₹) *"><input value={p.price} onChange={e => setPlan(p.key, { price: e.target.value })} inputMode="decimal" className={INPUT} /></Field>
                    <Field label="Price is"><AppSelect value={p.status} onChange={e => setPlan(p.key, { status: e.target.value })}>
                      <option value="confirmed">Confirmed</option><option value="proposed">Proposed</option>
                    </AppSelect></Field>
                    <Field label="Making (₹)"><input value={p.labour} onChange={e => setPlan(p.key, { labour: e.target.value })} inputMode="decimal" className={INPUT} /></Field>
                    <Field label="Delivery"><AppSelect value={p.delivery} onChange={e => setPlan(p.key, { delivery: e.target.value })}>
                      <option value="extra">Extra</option><option value="free">Free</option>
                    </AppSelect></Field>
                    <Field label="Courier (₹)"><input value={p.courier} onChange={e => setPlan(p.key, { courier: e.target.value })} inputMode="decimal" className={INPUT} /></Field>
                  </div>
                  {plans.length > 1 && (
                    <button type="button" onClick={() => setPlans(prev => prev.filter(x => x.key !== p.key))} className="mt-2 text-xs text-red-400 hover:text-red-300">Remove {p.name || 'plan'}</button>
                  )}
                </div>
              ))}
            </div>
            {plans.length < 8 && (
              <Button variant="secondary" size="sm" className="mt-2" onClick={() => setPlans(prev => [...prev, newPlan(prev.map(p => p.key))])}><Plus className="w-4 h-4 mr-1.5" /> Add plan</Button>
            )}
          </div>

          <div>
            <h3 className="text-sm font-medium">What goes in, and what it costs</h3>
            <p className="text-[11px] text-muted-foreground mb-2">Enter the cost of one, then how many each plan uses. Leave a plan empty if it does not have the item.</p>
            <div className="space-y-3">
              {items.map(i => (
                <div key={i.id} className="rounded-lg border border-border p-3 space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-[1fr_110px_110px] gap-3">
                    <div className="col-span-2 sm:col-span-1"><Field label="Item *"><input value={i.name} onChange={e => setItem(i.id, { name: e.target.value })} maxLength={80} className={INPUT} /></Field></div>
                    <Field label="Cost now (₹)"><input value={i.now} onChange={e => setItem(i.id, { now: e.target.value })} inputMode="decimal" className={INPUT} /></Field>
                    <Field label="Target (₹)"><input value={i.target} onChange={e => setItem(i.id, { target: e.target.value })} inputMode="decimal" className={INPUT} /></Field>
                  </div>
                  <div className="grid grid-cols-4 gap-3">
                    {plans.map(p => (
                      <Field key={p.key} label={p.name || 'Plan'}><input value={i.qty[p.key] ?? ''} onChange={e => setItem(i.id, { qty: { ...i.qty, [p.key]: e.target.value } })} inputMode="decimal" placeholder="0" aria-label={`${i.name || 'Item'} in ${p.name || 'plan'}`} className={INPUT} /></Field>
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input type="checkbox" checked={i.estimate} onChange={e => setItem(i.id, { estimate: e.target.checked })} /> Estimate, no bill yet
                    </label>
                    <button type="button" onClick={() => setItems(prev => prev.filter(x => x.id !== i.id))} className="text-xs text-red-400 hover:text-red-300">Remove item</button>
                  </div>
                </div>
              ))}
            </div>
            {items.length < 60 && (
              <Button variant="secondary" size="sm" className="mt-2"
                onClick={() => setItems(prev => [...prev, { id: nextId(prev), name: '', now: '', target: '', estimate: true, qty: {} }])}>
                <Plus className="w-4 h-4 mr-1.5" /> Add item
              </Button>
            )}
          </div>

          <div>
            <h3 className="text-sm font-medium">Optional extras</h3>
            <p className="text-[11px] text-muted-foreground mb-2">Things a customer can add to any plan. Each one raises the price by its own amount.</p>
            <div className="space-y-3">
              {addons.map(a => (
                <div key={a.id} className="rounded-lg border border-border p-3 space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-[1fr_100px_110px_130px] gap-3">
                    <div className="col-span-2 sm:col-span-1"><Field label="Extra *"><input value={a.name} onChange={e => setAddon(a.id, { name: e.target.value })} maxLength={80} className={INPUT} /></Field></div>
                    <Field label="Cost (₹)"><input value={a.cost} onChange={e => setAddon(a.id, { cost: e.target.value })} inputMode="decimal" className={INPUT} /></Field>
                    <Field label="Extra price (₹) *"><input value={a.price} onChange={e => setAddon(a.id, { price: e.target.value })} inputMode="decimal" className={INPUT} /></Field>
                    <Field label="Price is"><AppSelect value={a.status} onChange={e => setAddon(a.id, { status: e.target.value })}>
                      <option value="confirmed">Confirmed</option><option value="proposed">Proposed</option>
                    </AppSelect></Field>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input type="checkbox" checked={a.estimate} onChange={e => setAddon(a.id, { estimate: e.target.checked })} /> Estimate, no bill yet
                    </label>
                    <button type="button" onClick={() => setAddons(prev => prev.filter(x => x.id !== a.id))} className="text-xs text-red-400 hover:text-red-300">Remove extra</button>
                  </div>
                </div>
              ))}
            </div>
            {addons.length < 30 && (
              <Button variant="secondary" size="sm" className="mt-2"
                onClick={() => setAddons(prev => [...prev, { id: nextId(prev), name: '', cost: '', price: '', status: 'proposed', estimate: true }])}>
                <Plus className="w-4 h-4 mr-1.5" /> Add extra
              </Button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 p-4 border-t border-border sticky bottom-0 bg-card">
          {onDelete ? <button type="button" onClick={onDelete} className="inline-flex items-center gap-1.5 text-sm text-red-400 hover:text-red-300"><Trash2 className="w-4 h-4" /> Delete</button> : <span />}
          <span className="flex items-center gap-2">
            {problem && <span className="text-xs text-orange-400">{problem}</span>}
            <Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" disabled={!!problem || saving} onClick={async () => {
              setSaving(true)
              await onSave({ id: costing?.id ?? null, updatedAt: costing?.updated_at ?? null, name, note, waste_pct: waste, plans, items, addons })
              setSaving(false)
            }}>
              {saving && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />} Save
            </Button>
          </span>
        </div>
      </div>
    </ModalOverlay>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="text-xs text-muted-foreground">{label}</span><div className="mt-1">{children}</div></label>
}
