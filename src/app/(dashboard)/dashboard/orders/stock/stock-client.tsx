'use client'

/** Stock — the interactive client. Every write goes through actions.ts. */

import { useState } from 'react'
import { Copy, History, Loader2, Package, Pencil, Plus, Trash2, X } from 'lucide-react'
import Header from '@/components/layout/header'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import AppSelect from '@/components/ui/app-select'
import { EmptyState } from '@/components/ui/empty-state'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ToastContainer, useToast } from '@/components/ui/toast'
import { coloursOf } from '@/lib/shop/hamper-options'
import type { ShopStock } from '@/lib/shop/load-stock'
import { STOCK_GROUPS, STOCK_REASON_LABEL, stockState, useKeys as listUseKeys, useLabel as labelOfUse, type StockItem } from '@/lib/shop/stock'
import { changeStock, deleteStockItem, saveStockItem, stockHistory, type StockMove } from './actions'

const INPUT = 'w-full h-9 px-3 rounded-lg bg-secondary text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary'
const n2 = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const TONE = {
  uncounted: { label: 'Not counted', cls: 'bg-secondary text-muted-foreground' },
  short: { label: 'Not enough', cls: 'bg-red-500/15 text-red-400' },
  low: { label: 'Low', cls: 'bg-orange-500/15 text-orange-400' },
  ok: { label: 'Enough', cls: 'bg-green-500/15 text-green-500' },
}

export default function StockClient({ data, canWork }: { data: ShopStock | null; canWork: boolean }) {
  const toast = useToast()
  const [stock, setStock] = useState<StockItem[]>(data?.stock ?? [])
  const [count, setCount] = useState<StockItem | null>(null)
  const [edit, setEdit] = useState<StockItem | 'new' | null>(null)
  const [remove, setRemove] = useState<StockItem | null>(null)
  const open = data?.open ?? {}
  const rows = stock.map(s => ({ s, st: stockState(s, open) }))
  const buy = rows.filter(r => r.st.buy > 0)
  const boxes = coloursOf(data?.options ?? [], 'box'), ribbons = coloursOf(data?.options ?? [], 'ribbon')
  const put = (s: StockItem) => setStock(prev => (prev.some(x => x.id === s.id) ? prev.map(x => (x.id === s.id ? s : x)) : [...prev, s]))

  return (
    <>
      <Header title="Stock" subtitle="Boxes, ribbons and everything that goes into an order"
        actions={data && canWork ? <Button size="sm" onClick={() => setEdit('new')}><Plus className="w-4 h-4 mr-1.5" /> Add item</Button> : undefined} />
      <div className="px-4 sm:px-6 pb-16 max-w-[1100px] mx-auto w-full space-y-4">
        {!data ? (
          <Card><CardContent className="p-0"><EmptyState icon={Package} title="Stock is not switched on yet" body="The stock tables have not been created in the database. Ask the admin to run the checklist and stock migration." /></CardContent></Card>
        ) : (
          <>
            {buy.length > 0 && (
              <Card><CardContent className="p-3">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-sm font-semibold">To buy</span>
                  <Button size="sm" variant="ghost" onClick={async () => {
                    try { await navigator.clipboard.writeText(buy.map(r => `${r.s.name}: ${n2(r.st.buy)} ${r.s.unit}`).join('\n')); toast.success('List copied') } catch { toast.error('Could not copy') }
                  }}><Copy className="w-4 h-4 mr-1" /> Copy list</Button>
                </div>
                <div className="grid sm:grid-cols-2 gap-x-6">
                  {buy.map(({ s, st }) => <div key={s.id} className="flex justify-between gap-3 py-1 text-sm"><span>{s.name}</span><span className="tabular-nums font-medium">{n2(st.buy)} {s.unit}</span></div>)}
                </div>
              </CardContent></Card>
            )}

            {STOCK_GROUPS.filter(g => rows.some(r => r.s.grp === g)).map(g => (
              <section key={g}>
                <h2 className="text-xs font-semibold text-muted-foreground mb-1.5">{g}</h2>
                <Card><CardContent className="p-0 divide-y divide-border/60">
                  {rows.filter(r => r.s.grp === g).map(({ s, st }) => (
                    <div key={s.id} className="flex items-center gap-3 px-3 py-2.5">
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium truncate">{s.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {Object.keys(s.uses).length ? `${st.needed > 0 ? `Open orders need ${n2(st.needed)}` : 'No open order needs it'}` : 'Counted by hand only'}
                          {s.low_at > 0 ? ` · warn at ${n2(s.low_at)}` : ''}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-semibold tabular-nums">{s.counted_at ? `${n2(s.on_hand)} ${s.unit}` : '–'}</div>
                        <span className={`inline-flex px-1.5 py-0.5 rounded text-[11px] font-medium ${TONE[st.tone].cls}`}>{TONE[st.tone].label}</span>
                      </div>
                      {canWork && <Button size="sm" variant="secondary" onClick={() => setCount(s)}>{s.counted_at ? 'Update' : 'Count'}</Button>}
                      {canWork && <button type="button" aria-label={`Edit ${s.name}`} onClick={() => setEdit(s)} className="w-7 h-7 grid place-items-center rounded text-muted-foreground hover:bg-secondary"><Pencil className="w-4 h-4" /></button>}
                    </div>
                  ))}
                </CardContent></Card>
              </section>
            ))}
            {stock.length === 0 && <Card><CardContent className="p-0"><EmptyState icon={Package} title="No stock items yet" body="Add the first box, ribbon or gift item." /></CardContent></Card>}
          </>
        )}
      </div>

      {count && <CountModal item={count} onClose={() => setCount(null)} onSave={async (reason, amount, note) => {
        const res = await changeStock(count.id, reason, amount, note)
        if (!res.ok || !res.data) { toast.error('Could not save', res.error); return }
        put({ ...count, on_hand: res.data.on_hand, counted_at: reason === 'used' ? count.counted_at : new Date().toISOString() })
        toast.success(`${count.name}: ${n2(res.data.on_hand)} ${count.unit}`)
        setCount(null)
      }} />}

      {edit && <EditModal item={edit === 'new' ? null : edit} keys={listUseKeys(boxes, ribbons).map(k => ({ key: k, label: labelOfUse(k, boxes, ribbons) }))}
        onClose={() => setEdit(null)}
        onDelete={edit === 'new' ? undefined : () => { setRemove(edit); setEdit(null) }}
        onSave={async input => {
          const res = await saveStockItem(input)
          if (!res.ok || !res.data) { toast.error('Could not save', res.error); return }
          put(res.data); toast.success('Saved'); setEdit(null)
        }} />}

      {remove && <ConfirmDialog title="Delete this stock item?" body={`${remove.name} will leave the list and orders will stop counting it.`} confirmLabel="Delete" danger
        onCancel={() => setRemove(null)}
        onConfirm={async () => {
          const t = remove; setRemove(null)
          const res = await deleteStockItem(t.id)
          if (!res.ok) toast.error('Could not delete', res.error); else setStock(prev => prev.filter(x => x.id !== t.id))
        }} />}
      <ToastContainer toasts={toast.toasts} onDismiss={toast.dismiss} />
    </>
  )
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="bg-card w-full sm:max-w-md sm:rounded-2xl rounded-t-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-border sticky top-0 bg-card z-10">
          <h2 className="text-base font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-4 space-y-3">{children}</div>
      </div>
    </ModalOverlay>
  )
}

function CountModal({ item, onClose, onSave }: { item: StockItem; onClose: () => void; onSave: (reason: 'bought' | 'used' | 'count', amount: string, note: string) => Promise<void> }) {
  const [reason, setReason] = useState<'bought' | 'used' | 'count'>(item.counted_at ? 'bought' : 'count')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [moves, setMoves] = useState<StockMove[] | 'loading' | null>(null)
  const choices = item.counted_at ? (['bought', 'used', 'count'] as const) : (['count'] as const)
  return (
    <Sheet title={item.name} onClose={onClose}>
      <p className="text-sm text-muted-foreground">{item.counted_at ? `Now: ${n2(item.on_hand)} ${item.unit}` : 'Count what you have now and type it here.'}</p>
      {choices.length > 1 && (
        <div className="grid grid-cols-3 gap-1.5">
          {choices.map(r => <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={`min-h-9 px-2 py-1 rounded-lg text-sm font-medium ${reason === r ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'}`}>{STOCK_REASON_LABEL[r]}</button>)}
        </div>
      )}
      <label className="block"><span className="text-xs text-muted-foreground">{reason === 'bought' ? 'How many came in' : reason === 'used' ? 'How many went out' : 'How many there are'} ({item.unit})</span>
        <input autoFocus value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" className={`${INPUT} mt-1`} /></label>
      <label className="block"><span className="text-xs text-muted-foreground">Note</span><input value={note} onChange={e => setNote(e.target.value)} maxLength={200} placeholder="Shop, reason…" className={`${INPUT} mt-1`} /></label>
      <div className="flex justify-between gap-2">
        <Button size="sm" variant="ghost" onClick={async () => { setMoves('loading'); const res = await stockHistory(item.id); setMoves(res.data ?? []) }}><History className="w-4 h-4 mr-1" /> History</Button>
        <Button size="sm" disabled={amount.trim() === '' || !(Number(amount) >= 0) || saving} onClick={async () => { setSaving(true); await onSave(reason, amount, note); setSaving(false) }}>{saving && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />} Save</Button>
      </div>
      {moves === 'loading' ? <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /> : moves && (
        <div className="rounded-lg border border-border divide-y divide-border/60 text-xs">
          {moves.length === 0 && <div className="px-3 py-2 text-muted-foreground">No changes yet.</div>}
          {moves.map(m => (
            <div key={m.id} className="flex justify-between gap-3 px-3 py-1.5">
              <span>{STOCK_REASON_LABEL[m.reason]}{m.order_no ? ` (${m.order_no})` : ''}{m.note ? `: ${m.note}` : ''}<span className="text-muted-foreground"> · {new Date(m.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}{m.cqid ? ` · ${m.cqid}` : ''}</span></span>
              <span className="tabular-nums whitespace-nowrap">{m.change > 0 ? '+' : ''}{n2(m.change)} → {n2(m.balance)}</span>
            </div>
          ))}
        </div>
      )}
    </Sheet>
  )
}

function EditModal({ item, keys, onClose, onSave, onDelete }: {
  item: StockItem | null; keys: { key: string; label: string }[]
  onClose: () => void; onSave: (i: Parameters<typeof saveStockItem>[0]) => Promise<void>; onDelete?: () => void
}) {
  const [name, setName] = useState(item?.name ?? '')
  const [grp, setGrp] = useState<string>(item?.grp ?? 'Boxes')
  const [unit, setUnit] = useState(item?.unit ?? 'pieces')
  const [low, setLow] = useState(item?.low_at ? String(item.low_at) : '')
  const [note, setNote] = useState(item?.note ?? '')
  const [uses, setUses] = useState<[string, string][]>(Object.entries(item?.uses ?? {}).map(([k, v]) => [k, String(v)]))
  const [saving, setSaving] = useState(false)
  const label = (k: string) => keys.find(x => x.key === k)?.label ?? k
  return (
    <Sheet title={item ? 'Edit stock item' : 'Add stock item'} onClose={onClose}>
      <label className="block"><span className="text-xs text-muted-foreground">Name *</span><input value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="Navy hamper box" className={`${INPUT} mt-1`} /></label>
      <div className="grid grid-cols-3 gap-2">
        <label className="block"><span className="text-xs text-muted-foreground">Group</span><AppSelect wrapperClassName="mt-1" value={grp} onChange={e => setGrp(e.target.value)}>{STOCK_GROUPS.map(g => <option key={g} value={g}>{g}</option>)}</AppSelect></label>
        <label className="block"><span className="text-xs text-muted-foreground">Counted in</span><input value={unit} onChange={e => setUnit(e.target.value)} maxLength={20} className={`${INPUT} mt-1`} /></label>
        <label className="block"><span className="text-xs text-muted-foreground">Warn me at</span><input value={low} onChange={e => setLow(e.target.value)} inputMode="decimal" placeholder="0" className={`${INPUT} mt-1`} /></label>
      </div>
      <div>
        <div className="text-xs text-muted-foreground mb-1">Used by, and how many for each one</div>
        <div className="space-y-1.5">
          {uses.map(([k, v], i) => (
            <div key={k} className="flex items-center gap-2 text-sm">
              <span className="flex-1">{label(k)}</span>
              <input value={v} aria-label={`How many for ${label(k)}`} inputMode="decimal" onChange={e => setUses(uses.map((u, x) => (x === i ? [k, e.target.value] : u)))} className={`${INPUT} !w-20 text-right`} />
              <button type="button" aria-label={`Remove ${label(k)}`} onClick={() => setUses(uses.filter((_, x) => x !== i))} className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
          ))}
          <AppSelect value="" aria-label="Add what uses it" onChange={e => { if (e.target.value) setUses([...uses, [e.target.value, '1']]) }}>
            <option value="">Add what uses it…</option>
            {keys.filter(k => !uses.some(u => u[0] === k.key)).map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
          </AppSelect>
        </div>
        <p className="text-[11px] text-muted-foreground mt-1">Orders take it out of stock by this, and the website stops offering what has run out.</p>
      </div>
      <label className="block"><span className="text-xs text-muted-foreground">Note</span><input value={note} onChange={e => setNote(e.target.value)} maxLength={300} placeholder="Where we buy it" className={`${INPUT} mt-1`} /></label>
      <div className="flex items-center justify-between">
        {onDelete ? <button type="button" onClick={onDelete} className="inline-flex items-center gap-1.5 text-sm text-red-400 hover:text-red-300"><Trash2 className="w-4 h-4" /> Delete</button> : <span />}
        <Button size="sm" disabled={!name.trim() || saving} onClick={async () => {
          setSaving(true)
          await onSave({ id: item?.id ?? null, name, grp, unit, low_at: low, uses: Object.fromEntries(uses.map(([k, v]) => [k, Number(v)])), note })
          setSaving(false)
        }}>{saving && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />} Save</Button>
      </div>
    </Sheet>
  )
}
