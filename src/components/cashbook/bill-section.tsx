'use client'

/**
 * The bill on an expense: shop, line items, discount, how it was paid, the
 * order it was for and photos of the bill. One entry holds the whole bill.
 *
 *   bill total = sum of items      paid = bill total − discount
 *
 * The paid total is handed back so the form's amount always matches the items.
 */

import { useEffect, useRef } from 'react'
import Select from '@/components/ui/select'
import { Paperclip, Plus, Trash2, X } from 'lucide-react'
import { billTotals, ITEM_CATEGORIES, lineAmount, normalizeItems, PAID_VIA } from '@/lib/cashbook/bill'
import type { BillPhoto } from '@/app/(dashboard)/dashboard/cashbook/bill-actions'

export interface BillRow { name: string; qty: string; rate: string; amount: string; category: string; is_reusable: boolean }

export interface BillDraft {
  vendor: string
  discount: string
  paidVia: string
  notes: string
  taskNumber: string
  rows: BillRow[]
  /** Photos already saved on the entry. */
  photos: BillPhoto[]
  /** Photos picked but not uploaded yet — sent when the entry is saved. */
  files: File[]
  /** Saved photos to remove on save. */
  removedPhotoIds: string[]
}

export const emptyBill = (): BillDraft => ({
  vendor: '', discount: '', paidVia: '', notes: '', taskNumber: '', rows: [], photos: [], files: [], removedPhotoIds: [],
})

export const blankRow = (): BillRow => ({ name: '', qty: '1', rate: '', amount: '', category: '', is_reusable: false })

/** Anything typed at all? An untouched bill is never written. */
export function billHasContent(b: BillDraft): boolean {
  return !!(b.vendor.trim() || b.notes.trim() || b.paidVia || b.taskNumber.trim() || b.files.length
    || b.rows.some(r => r.name.trim()))
}

export function draftItems(b: BillDraft) {
  return normalizeItems(b.rows.map(r => ({ ...r, qty: parseFloat(r.qty), rate: parseFloat(r.rate), amount: parseFloat(r.amount) })))
}

export function draftTotals(b: BillDraft) {
  return billTotals(draftItems(b), parseFloat(b.discount) || 0)
}

const input = 'w-full bg-secondary border border-border rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30'
const label = 'block text-xs font-medium text-muted-foreground mb-1.5'
const PAID_LABEL: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', bank: 'Bank transfer', other: 'Other' }

export function BillSection({
  value, onChange, onPaidChange, symbol, orderNoun = 'Task',
}: {
  value: BillDraft
  onChange: (next: BillDraft) => void
  /** Called with the paid total whenever the items or discount change it. */
  onPaidChange: (paid: number) => void
  symbol: string
  orderNoun?: string
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const totals = draftTotals(value)
  const hasItems = draftItems(value).length > 0
  const set = (patch: Partial<BillDraft>) => onChange({ ...value, ...patch })

  // Keep the entry amount equal to the paid total while there are items.
  const lastPaid = useRef<number | null>(null)
  useEffect(() => {
    if (!hasItems) { lastPaid.current = null; return }
    if (lastPaid.current === totals.paid) return
    lastPaid.current = totals.paid
    onPaidChange(totals.paid)
  }, [hasItems, totals.paid, onPaidChange])

  const setRow = (i: number, patch: Partial<BillRow>) => {
    const rows = value.rows.map((r, j) => {
      if (j !== i) return r
      const next = { ...r, ...patch }
      // Typing qty or rate works out the amount; the amount can still be typed.
      if (('qty' in patch || 'rate' in patch) && next.rate !== '') next.amount = String(lineAmount(next.qty || 1, next.rate))
      return next
    })
    set({ rows })
  }
  const money = (n: number) => `${symbol}${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const shownPhotos = value.photos.filter(p => !value.removedPhotoIds.includes(p.id))

  return (
    <details className="rounded-lg border border-border" open={hasItems || shownPhotos.length > 0 || undefined}>
      <summary className="cursor-pointer select-none px-3 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground">
        Bill details — items, shop, photos
        {hasItems && <span className="ml-2 text-foreground">{draftItems(value).length} item{draftItems(value).length === 1 ? '' : 's'}</span>}
      </summary>
      <div className="space-y-3 border-t border-border px-3 py-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={label}>Shop / vendor</label>
            <input value={value.vendor} onChange={e => set({ vendor: e.target.value })} className={input} placeholder="Where it was bought" maxLength={160} />
          </div>
          <div>
            <label className={label}>Paid by</label>
            <Select value={value.paidVia} onChange={e => set({ paidVia: e.target.value })} className={input} aria-label="Paid by">
              <option value="">—</option>
              {PAID_VIA.map(p => <option key={p} value={p}>{PAID_LABEL[p]}</option>)}
            </Select>
          </div>
        </div>

        <div>
          <label className={label}>Items</label>
          <div className="space-y-2">
            {value.rows.map((r, i) => (
              <div key={i} className="rounded-lg bg-foreground/[0.03] p-2 space-y-2">
                <div className="flex gap-2">
                  <input value={r.name} onChange={e => setRow(i, { name: e.target.value })} className={input} placeholder="Item name" aria-label="Item name" maxLength={200} />
                  <button type="button" onClick={() => set({ rows: value.rows.filter((_, j) => j !== i) })}
                    className="shrink-0 px-2 text-muted-foreground hover:text-red-400" aria-label="Remove item"><Trash2 className="w-4 h-4" /></button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input value={r.qty} onChange={e => setRow(i, { qty: e.target.value })} className={input} inputMode="decimal" placeholder="Qty" aria-label="Quantity" />
                  <input value={r.rate} onChange={e => setRow(i, { rate: e.target.value })} className={input} inputMode="decimal" placeholder="Rate" aria-label="Rate" />
                  <input value={r.amount} onChange={e => setRow(i, { amount: e.target.value })} className={input} inputMode="decimal" placeholder="Amount" aria-label="Amount" />
                </div>
                <div className="flex items-center gap-3">
                  <Select value={r.category} onChange={e => setRow(i, { category: e.target.value })} className={`${input} flex-1`} aria-label="Item category">
                    <option value="">Category</option>
                    {ITEM_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </Select>
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground whitespace-nowrap">
                    <input type="checkbox" checked={r.is_reusable} onChange={e => setRow(i, { is_reusable: e.target.checked })} />
                    Reusable equipment
                  </label>
                </div>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => set({ rows: [...value.rows, blankRow()] })}
            className="mt-2 flex items-center gap-1.5 text-xs font-medium text-primary hover:opacity-80">
            <Plus className="w-3.5 h-3.5" /> Add item
          </button>
        </div>

        {hasItems && (
          <div className="rounded-lg bg-foreground/[0.03] px-3 py-2 text-xs space-y-1.5">
            <div className="flex justify-between"><span className="text-muted-foreground">Bill total</span><span className="tabular-nums">{money(totals.billTotal)}</span></div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">Discount</span>
              <input value={value.discount} onChange={e => set({ discount: e.target.value })} inputMode="decimal" placeholder="0"
                aria-label="Discount" className="w-28 bg-secondary border border-border rounded-lg px-2 py-1 text-right text-xs focus:outline-none" />
            </div>
            <div className="flex justify-between font-semibold"><span>Paid</span><span className="tabular-nums">{money(totals.paid)}</span></div>
            {totals.reusable > 0 && (
              <div className="flex justify-between text-muted-foreground">
                <span>{orderNoun} cost (without reusable equipment)</span><span className="tabular-nums">{money(totals.orderCost)}</span>
              </div>
            )}
            <p className="text-[10px] text-muted-foreground">The entry amount follows the paid total.</p>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={label}>{orderNoun} number (optional)</label>
            <input value={value.taskNumber} onChange={e => set({ taskNumber: e.target.value.replace(/[^\d]/g, '') })} className={input} inputMode="numeric" placeholder="e.g. 1042" />
          </div>
          <div>
            <label className={label}>Notes</label>
            <input value={value.notes} onChange={e => set({ notes: e.target.value })} className={input} maxLength={2000} />
          </div>
        </div>

        <div>
          <label className={label}>Bill photos</label>
          <div className="flex flex-wrap gap-2">
            {shownPhotos.map(p => (
              <span key={p.id} className="flex items-center gap-1 rounded-lg border border-border bg-secondary pl-2 pr-1 py-1 text-[11px]">
                {p.url
                  ? <a href={p.url} target="_blank" rel="noreferrer" className="max-w-[140px] truncate underline">{p.fileName}</a>
                  : <span className="max-w-[140px] truncate">{p.fileName}</span>}
                <button type="button" aria-label={`Remove ${p.fileName}`} className="text-muted-foreground hover:text-red-400"
                  onClick={() => set({ removedPhotoIds: [...value.removedPhotoIds, p.id] })}><X className="w-3.5 h-3.5" /></button>
              </span>
            ))}
            {value.files.map((f, i) => (
              <span key={`${f.name}-${i}`} className="flex items-center gap-1 rounded-lg border border-dashed border-border pl-2 pr-1 py-1 text-[11px] text-muted-foreground">
                <span className="max-w-[140px] truncate">{f.name}</span>
                <button type="button" aria-label={`Remove ${f.name}`} className="hover:text-red-400"
                  onClick={() => set({ files: value.files.filter((_, j) => j !== i) })}><X className="w-3.5 h-3.5" /></button>
              </span>
            ))}
            <button type="button" onClick={() => fileRef.current?.click()}
              className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-[11px] font-medium hover:bg-secondary">
              <Paperclip className="w-3.5 h-3.5" /> Add photos
            </button>
            <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf" className="hidden"
              onChange={e => { set({ files: [...value.files, ...Array.from(e.target.files ?? [])] }); e.target.value = '' }} />
          </div>
          {value.files.length > 0 && <p className="mt-1 text-[10px] text-muted-foreground">Uploaded when you save the entry.</p>}
        </div>
      </div>
    </details>
  )
}
