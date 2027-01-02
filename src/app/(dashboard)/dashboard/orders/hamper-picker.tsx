'use client'

/** Hampers in the Add order form: start from a ready one, change what is inside, pick the colours. */

import { Minus, Plus, X } from 'lucide-react'
import AppSelect from '@/components/ui/app-select'
import { KITS, KIT_ITEMS, kitMax, kitOf, type Colour, type OrderKit } from '@/lib/orders/kits'
import type { OrderItem } from '@/lib/orders/orders'

const INPUT = 'w-full h-9 px-3 rounded-lg bg-secondary text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary'

function line(kit: OrderKit, price: number, boxes: readonly Colour[], ribbons: readonly Colour[]): OrderItem {
  const k = kitOf(kit.kit)!, plan = k.plans.find(p => p.id === kit.plan)!
  const nameOf = (list: readonly Colour[], id: string) => list.find(c => c.id === id)?.name ?? id
  return {
    id: `kit-${kit.kit}-${kit.plan}`, name: `${k.name}, ${plan.name}`, qty: 1, price, kit,
    meta: `${nameOf(boxes, kit.box)} box, ${nameOf(ribbons, kit.ribbon).toLowerCase()} ribbon`,
  }
}

export default function HamperPicker({ hampers, onChange, boxes, ribbons }: {
  hampers: OrderItem[]
  onChange: (h: OrderItem[]) => void
  boxes: readonly Colour[]
  ribbons: readonly Colour[]
}) {
  const set = (i: number, kit: OrderKit, price: number) => onChange(hampers.map((h, k) => (k === i ? line(kit, price, boxes, ribbons) : h)))

  return (
    <div>
      <div className="text-xs text-muted-foreground mb-1.5">Hampers</div>
      <div className="space-y-2">
        {hampers.map((h, i) => {
          const kit = h.kit!, def = kitOf(kit.kit)!
          return (
            <div key={i} className="rounded-lg border border-border p-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{h.name}</span>
                <button type="button" aria-label={`Remove ${h.name}`} onClick={() => onChange(hampers.filter((_, k) => k !== i))} className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
              </div>
              <div className="divide-y divide-border/60">
                {def.items.map(key => {
                  const it = KIT_ITEMS[key], n = kit.has[key] ?? 0, max = kitMax(key)
                  const put = (v: number) => { const has = { ...kit.has }; if (v > 0) has[key] = v; else delete has[key]; set(i, { ...kit, has }, h.price) }
                  return max === 1 ? (
                    <label key={key} className="flex items-center gap-2 py-1.5 text-sm cursor-pointer">
                      <input type="checkbox" checked={n > 0} onChange={e => put(e.target.checked ? 1 : 0)} /> {it.name}
                    </label>
                  ) : (
                    <div key={key} className="flex items-center justify-between gap-2 py-1 text-sm">
                      <span>{it.name}{it.sizes && n > 0 ? <span className="text-muted-foreground"> ({it.sizes[n - 1]})</span> : null}</span>
                      <span className="flex items-center gap-2">
                        <button type="button" aria-label={`Less ${it.name}`} disabled={!n} onClick={() => put(n - 1)} className="w-7 h-7 grid place-items-center rounded-full bg-secondary disabled:opacity-40"><Minus className="w-3.5 h-3.5" /></button>
                        <span className="w-5 text-center tabular-nums">{it.sizes ? (n ? n : '–') : n}</span>
                        <button type="button" aria-label={`More ${it.name}`} disabled={n >= max} onClick={() => put(n + 1)} className="w-7 h-7 grid place-items-center rounded-full bg-secondary disabled:opacity-40"><Plus className="w-3.5 h-3.5" /></button>
                      </span>
                    </div>
                  )
                })}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <label className="block"><span className="text-xs text-muted-foreground">Box</span>
                  <AppSelect value={kit.box} onChange={e => set(i, { ...kit, box: e.target.value }, h.price)}>{boxes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</AppSelect></label>
                <label className="block"><span className="text-xs text-muted-foreground">Ribbon</span>
                  <AppSelect value={kit.ribbon} onChange={e => set(i, { ...kit, ribbon: e.target.value }, h.price)}>{ribbons.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</AppSelect></label>
                <label className="block"><span className="text-xs text-muted-foreground">Price (₹)</span>
                  <input defaultValue={h.price || ''} inputMode="decimal" onChange={e => set(i, kit, Number(e.target.value) || 0)} className={INPUT} /></label>
              </div>
              <p className="text-[11px] text-muted-foreground">Starts at the ready hamper’s price. If you add or remove something, type the price you agreed.</p>
            </div>
          )
        })}
        <AppSelect value="" aria-label="Add a hamper" onChange={e => {
          const [kid, pid] = e.target.value.split('/')
          const plan = kitOf(kid)?.plans.find(p => p.id === pid)
          if (plan) onChange([...hampers, line({ kit: kid, plan: pid, has: { ...plan.has }, box: 'lilac', ribbon: 'white', boxes: plan.boxes }, plan.price, boxes, ribbons)])
        }}>
          <option value="">Add a hamper…</option>
          {KITS.flatMap(k => k.plans.map(p => <option key={`${k.id}/${p.id}`} value={`${k.id}/${p.id}`}>{k.name}, {p.name}</option>))}
        </AppSelect>
      </div>
    </div>
  )
}
