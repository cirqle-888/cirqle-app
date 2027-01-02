'use client'

/** One order's checklist (what has to be made, packed and sent) and the stock it uses. */

import { useState } from 'react'
import { Check, ChevronDown, Loader2, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { taskProgress, type OrderTask, type ShopOrder } from '@/lib/orders/orders'
import { READY_NOTES, orderContents } from '@/lib/orders/kits'
import { orderLines } from '@/lib/shop/stock'
import type { ShopStock } from '@/lib/shop/load-stock'
import { addTask, deleteTask, makeChecklist, returnStock, saveTaskLines, setTaskDone, takeStock } from './checklist-actions'

const INPUT = 'w-full h-9 px-3 rounded-lg bg-secondary text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary'
const n2 = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })

export default function OrderChecklist({ order, canWork, shopStock, onPatch, onError }: {
  order: ShopOrder
  canWork: boolean
  shopStock: ShopStock
  onPatch: (p: Partial<ShopOrder>) => void
  onError: (title: string, detail?: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [openLines, setOpenLines] = useState<string | null>(null)
  const [extra, setExtra] = useState('')
  const tasks = order.tasks ?? []
  const p = taskProgress(tasks)
  const sections = [...new Set(tasks.map(t => t.section))]
  const put = (t: OrderTask) => onPatch({ tasks: tasks.map(x => (x.id === t.id ? t : x)) })

  async function tick(t: OrderTask) {
    put({ ...t, done: !t.done })
    const res = await setTaskDone(order.id, t.id, !t.done)
    if (!res.ok || !res.data) { put(t); onError('Could not save the tick', res.error) } else put(res.data)
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border">
        <div className="px-3 py-2.5 border-b border-border">
          <div className="flex items-center justify-between text-sm font-medium"><span>Checklist</span>{p.total > 0 && <span className={`tabular-nums ${p.done === p.total ? 'text-green-500' : 'text-muted-foreground'}`}>{p.done === p.total ? 'All done' : `${p.done} of ${p.total}`}</span>}</div>
          {p.total > 0 && <div className="h-1.5 mt-2 rounded-full bg-secondary overflow-hidden"><div className="h-full bg-green-500 transition-[width]" style={{ width: `${(p.done / p.total) * 100}%` }} /></div>}
        </div>

        {p.total === 0 ? (
          <div className="p-3 text-sm text-muted-foreground flex items-center justify-between gap-3">
            This order has no checklist yet.
            {canWork && <Button size="sm" disabled={busy} onClick={async () => {
              setBusy(true)
              const res = await makeChecklist(order.id)
              setBusy(false)
              if (!res.ok || !res.data) onError('Could not make the checklist', res.error); else onPatch({ tasks: res.data })
            }}>Make checklist</Button>}
          </div>
        ) : sections.map(s => {
          const list = tasks.filter(t => t.section === s), done = list.every(t => t.done)
          return (
            <div key={s} className="px-3 py-2 border-b border-border/60">
              <div className={`text-xs font-semibold mb-0.5 flex items-center gap-1.5 ${done ? 'text-green-500' : 'text-foreground'}`}>{s}{done && <Check className="w-3.5 h-3.5" />}</div>
              {list.map(t => (
                <div key={t.id}>
                  <div className="flex items-center gap-2 group">
                    <label className="flex items-center gap-2.5 flex-1 min-w-0 py-1.5 text-sm cursor-pointer">
                      <input type="checkbox" className="w-4 h-4 shrink-0" checked={t.done} disabled={!canWork} onChange={() => tick(t)} />
                      <span className={t.done ? 'text-muted-foreground line-through' : ''}>{t.title}</span>
                    </label>
                    {t.done && t.done_cqid && <span className="text-[11px] text-muted-foreground tabular-nums">{t.done_cqid}</span>}
                    {t.lines && (
                      <button type="button" aria-expanded={openLines === t.id} onClick={() => setOpenLines(openLines === t.id ? null : t.id)} className="inline-flex items-center gap-1 text-xs text-primary whitespace-nowrap">
                        {t.lines.length > 1 ? `${t.lines.filter(Boolean).length} of ${t.lines.length} written` : t.lines[0] ? 'See the words' : 'Add the words'}
                        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${openLines === t.id ? 'rotate-180' : ''}`} />
                      </button>
                    )}
                    {canWork && !t.done && (
                      <button type="button" aria-label={`Remove step: ${t.title}`} className="text-muted-foreground/50 hover:text-red-400" onClick={async () => {
                        const res = await deleteTask(order.id, t.id)
                        if (!res.ok) onError('Could not remove the step', res.error); else onPatch({ tasks: tasks.filter(x => x.id !== t.id) })
                      }}><Trash2 className="w-3.5 h-3.5" /></button>
                    )}
                  </div>
                  {t.lines && openLines === t.id && <Lines key={t.updated_at} orderId={order.id} task={t} canWork={canWork} onSaved={put} onError={onError} />}
                </div>
              ))}
            </div>
          )
        })}
        {p.total > 0 && canWork && (
          <form className="flex gap-2 p-2.5" onSubmit={async e => {
            e.preventDefault()
            if (!extra.trim() || busy) return
            setBusy(true)
            const res = await addTask(order.id, 'Also to do', extra)
            setBusy(false)
            if (!res.ok || !res.data) onError('Could not add the step', res.error); else { onPatch({ tasks: [...tasks, res.data] }); setExtra('') }
          }}>
            <input value={extra} onChange={e => setExtra(e.target.value)} maxLength={160} placeholder="Add another step" aria-label="Add another step" className={INPUT} />
            <Button size="sm" type="submit" variant="secondary" disabled={!extra.trim() || busy}><Plus className="w-4 h-4" /></Button>
          </form>
        )}
      </div>

      <StockUsed order={order} canWork={canWork} shopStock={shopStock} onPatch={onPatch} onError={onError} />
    </div>
  )
}

/** The texts of one step: the 30 notes, or the words on a card. */
function Lines({ orderId, task, canWork, onSaved, onError }: { orderId: string; task: OrderTask; canWork: boolean; onSaved: (t: OrderTask) => void; onError: (title: string, detail?: string) => void }) {
  const [lines, setLines] = useState<string[]>(task.lines ?? [])
  const [saving, setSaving] = useState(false)
  const many = lines.length > 1
  const dirty = JSON.stringify(lines) !== JSON.stringify(task.lines)
  return (
    <div className="rounded-lg bg-secondary/40 p-2.5 mb-2 space-y-1.5">
      {many && canWork && lines.some(l => !l.trim()) && (
        <Button size="sm" variant="secondary" onClick={() => setLines(lines.map((l, i) => (l.trim() ? l : READY_NOTES[i] ?? '')))}>Fill the empty ones with our ready notes</Button>
      )}
      <div className={many ? 'max-h-72 overflow-y-auto space-y-1.5 pr-1' : ''}>
        {lines.map((l, i) => (
          <div key={i} className="flex items-center gap-2">
            {many && <span className="w-5 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>}
            <input value={l} disabled={!canWork} maxLength={300} aria-label={many ? `Note ${i + 1}` : task.title} onChange={e => setLines(lines.map((x, k) => (k === i ? e.target.value : x)))} className={INPUT} />
          </div>
        ))}
      </div>
      {canWork && (
        <Button size="sm" disabled={!dirty || saving} onClick={async () => {
          setSaving(true)
          const res = await saveTaskLines(orderId, task.id, lines, task.updated_at)
          setSaving(false)
          if (!res.ok || !res.data) onError('Could not save', res.error); else onSaved(res.data)
        }}>{saving && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />} {many ? 'Save notes' : 'Save words'}</Button>
      )}
    </div>
  )
}

function StockUsed({ order, canWork, shopStock, onPatch, onError }: {
  order: ShopOrder; canWork: boolean; shopStock: ShopStock
  onPatch: (p: Partial<ShopOrder>) => void; onError: (title: string, detail?: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const contents = orderContents(order)
  const lines = orderLines(shopStock.stock, contents)
  const taken = !!order.stock_taken_at
  // A box or ribbon colour with no stock item would silently never be counted.
  const missing = Object.keys(contents).filter(k => k.includes(':') && !shopStock.stock.some(s => s.uses[k]))
    .map(k => { const [kind, id] = k.split(':'); return `${shopStock.options.find(o => o.kind === kind && o.ref === id)?.name ?? id} ${kind}` })
  if (!lines.length && !missing.length) return null
  return (
    <div className="rounded-lg border border-border">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border">
        <span className="text-sm font-medium">From stock</span>
        {canWork && (taken || lines.length > 0) && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={async () => {
            setBusy(true)
            const res = taken ? await returnStock(order.id) : await takeStock(order.id)
            setBusy(false)
            if (!res.ok) onError(taken ? 'Could not put it back' : 'Could not take it', res.error)
            else onPatch({ stock_taken_at: taken ? null : new Date().toISOString() })
          }}>{taken ? 'Put back in stock' : 'Take from stock'}</Button>
        )}
      </div>
      <div className="divide-y divide-border/60">
        {lines.map(({ item, qty }) => (
          <div key={item.id} className="flex justify-between gap-3 px-3 py-1.5 text-sm">
            <span>{item.name}</span>
            <span className="tabular-nums whitespace-nowrap">{n2(qty)} {item.unit}
              {!taken && <span className={item.counted_at && item.on_hand < qty ? 'text-red-400' : 'text-muted-foreground'}> · {item.counted_at ? `have ${n2(item.on_hand)}` : 'not counted'}</span>}
            </span>
          </div>
        ))}
      </div>
      <p className="px-3 py-2 text-[11px] text-muted-foreground">
        {taken ? 'Taken out of stock for this order.' : 'Taken out by itself when the order is marked Shipped, if you do not do it before.'}
        {missing.length > 0 && ` No stock item yet for: ${missing.join(', ')}. Add it on the Stock page.`}
      </p>
    </div>
  )
}
