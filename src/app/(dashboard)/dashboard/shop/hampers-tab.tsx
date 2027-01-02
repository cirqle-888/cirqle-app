'use client'

/** Shop Settings → Hampers: which colours, themes and items the website's hamper page offers. */

import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import AppSelect from '@/components/ui/app-select'
import { KITS } from '@/lib/orders/kits'
import { coloursOf, type HamperOption, type OptionMode } from '@/lib/shop/hamper-options'
import { saveHamperOption, type HamperOptionInput } from './hamper-actions'

const INPUT = 'h-9 px-3 rounded-lg bg-secondary text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary'
const MODES: { key: OptionMode; label: string }[] = [{ key: 'auto', label: 'Auto' }, { key: 'on', label: 'On' }, { key: 'off', label: 'Off' }]

function why(o: HamperOption): string {
  if (o.kind === 'theme' && o.mode !== 'off' && !o.on) return 'Hidden: its box or ribbon is off'
  if (o.mode === 'off') return 'Hidden by you'
  if (o.mode === 'on') return o.stock === false ? 'Shown by you, but out of stock' : 'Shown by you'
  if (o.stock === false) return 'Hidden: out of stock'
  return o.stock && o.kind !== 'theme' ? 'Shown: in stock' : 'Shown'
}

export default function HampersTab({ options: initial, canManage, onError, onSaved }: {
  options: HamperOption[]; canManage: boolean; onError: (title: string, detail?: string) => void; onSaved: (msg: string) => void
}) {
  const [options, setOptions] = useState(initial)
  const [busy, setBusy] = useState(false)
  async function save(input: HamperOptionInput, msg: string): Promise<boolean> {
    setBusy(true)
    const res = await saveHamperOption(input)
    setBusy(false)
    if (!res.ok || !res.data) { onError('Could not save', res.error); return false }
    setOptions(res.data); onSaved(msg)
    return true
  }
  const list = (kind: HamperOption['kind'], kit = '') => options.filter(o => o.kind === kind && o.kit === kit)
  const row = (o: HamperOption) => <Row key={`${o.kind}/${o.kit}/${o.ref}/${o.prices?.join()}`} o={o} options={options} disabled={!canManage || busy} save={save} />
  const boxes = coloursOf(options, 'box'), ribbons = coloursOf(options, 'ribbon')

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">Auto follows the Stock page: what has run out is hidden on the website, and comes back when you add stock. On and Off are your own choice and win over stock.</p>
      <Block title="Box colours">{list('box').map(row)}{canManage && <AddColour label="box" disabled={busy} onAdd={(name, hex) => save({ kind: 'box', ref: '', mode: 'auto', name, hex }, `${name} box added`)} />}</Block>
      <Block title="Ribbon colours">{list('ribbon').map(row)}{canManage && <AddColour label="ribbon" disabled={busy} onAdd={(name, hex) => save({ kind: 'ribbon', ref: '', mode: 'auto', name, hex }, `${name} ribbon added`)} />}</Block>
      <Block title="Ready themes">{list('theme').map(row)}{canManage && <AddTheme boxes={boxes} ribbons={ribbons} disabled={busy} onAdd={(name, box, ribbon) => save({ kind: 'theme', ref: '', mode: 'auto', name, box, ribbon }, `${name} added`)} />}</Block>
      <Block title="Picture themes">{list('theme', 'scene').map(row)}</Block>
      <Block title="Occasions">{list('occasion').map(row)}</Block>
      {KITS.map(k => <Block key={k.id} title={k.name}>{list('plan', k.id).map(row)}{list('item', k.id).map(row)}</Block>)}
      <p className="text-xs text-muted-foreground">An empty price means the website’s own price is used. Polaroids, frames, magazine, lamp, Mini surprise and Grand memory box follow the Gifts tab.</p>
    </div>
  )
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return <section><h2 className="text-xs font-semibold text-muted-foreground mb-1.5">{title}</h2><Card><CardContent className="p-0 divide-y divide-border/60">{children}</CardContent></Card></section>
}

function Dot({ hex }: { hex?: string }) {
  return <span className="w-5 h-5 rounded-full border border-border shrink-0" style={{ background: hex ?? 'transparent' }} />
}

function Row({ o, options, disabled, save }: { o: HamperOption; options: HamperOption[]; disabled: boolean; save: (i: HamperOptionInput, msg: string) => Promise<boolean> }) {
  const [prices, setPrices] = useState<string[]>(Array.from({ length: o.priceSlots }, (_, i) => (o.prices ? String(o.prices[i]) : '')))
  const base = { kind: o.kind, kit: o.kit, ref: o.ref }
  const typed = prices.map(Number)
  const empty = prices.every(p => p.trim() === '')
  const changed = prices.join('|') !== Array.from({ length: o.priceSlots }, (_, i) => (o.prices ? String(o.prices[i]) : '')).join('|')
  const hexOf = (kind: 'box' | 'ribbon', ref?: string) => options.find(x => x.kind === kind && x.ref === ref)?.hex
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 ${o.on ? '' : 'bg-secondary/30'}`}>
      {(o.kind === 'box' || o.kind === 'ribbon') && <Dot hex={o.hex} />}
      {o.kind === 'theme' && o.box && <span className="flex -space-x-1.5"><Dot hex={hexOf('box', o.box)} /><Dot hex={hexOf('ribbon', o.ribbon)} /></span>}
      <div className="flex-1 min-w-[130px]">
        <div className="text-sm font-medium">{o.name}</div>
        <div className={`text-xs ${o.on ? 'text-muted-foreground' : 'text-orange-400'}`}>{why(o)}</div>
      </div>
      {prices.map((p, i) => (
        <input key={i} value={p} disabled={disabled} inputMode="decimal" aria-label={`Price of ${o.name}${o.sizes ? `, ${o.sizes[i]}` : ''}`} placeholder={o.sizes ? `₹ ${o.sizes[i]}` : '₹'} onChange={e => setPrices(prices.map((x, k) => (k === i ? e.target.value : x)))} className={`${INPUT} ${o.sizes ? 'w-28' : 'w-20'}`} />
      ))}
      {changed && <Button size="sm" disabled={disabled || (!empty && !typed.every(n => n > 0))} onClick={() => save({ ...base, mode: o.mode, prices: empty ? null : typed }, `${o.name} price saved`)}>Save</Button>}
      <div role="group" aria-label={`${o.name} on the website`} className="inline-flex rounded-lg bg-secondary p-0.5">
        {MODES.map(m => (
          <button key={m.key} type="button" aria-pressed={o.mode === m.key} disabled={disabled} onClick={() => o.mode !== m.key && save({ ...base, mode: m.key, prices: o.prices }, `${o.name}: ${m.label}`)}
            className={`px-2.5 h-7 rounded-md text-xs font-medium ${o.mode === m.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>{m.label}</button>
        ))}
      </div>
    </div>
  )
}

function AddColour({ label, disabled, onAdd }: { label: string; disabled: boolean; onAdd: (name: string, hex: string) => Promise<boolean> }) {
  const [name, setName] = useState('')
  const [hex, setHex] = useState('#D8B4A0')
  return (
    <form className="flex items-center gap-2 px-3 py-2" onSubmit={async e => { e.preventDefault(); if (name.trim() && await onAdd(name, hex)) setName('') }}>
      <input type="color" value={hex} onChange={e => setHex(e.target.value)} aria-label={`New ${label} colour`} className="w-9 h-9 rounded-lg bg-secondary border border-border p-1" />
      <input value={name} onChange={e => setName(e.target.value)} maxLength={40} placeholder={`New ${label} colour name`} aria-label={`New ${label} colour name`} className={`${INPUT} flex-1 min-w-0`} />
      <Button size="sm" type="submit" variant="secondary" disabled={disabled || !name.trim()}><Plus className="w-4 h-4 mr-1" /> Add</Button>
    </form>
  )
}

function AddTheme({ boxes, ribbons, disabled, onAdd }: { boxes: { id: string; name: string }[]; ribbons: { id: string; name: string }[]; disabled: boolean; onAdd: (name: string, box: string, ribbon: string) => Promise<boolean> }) {
  const [name, setName] = useState('')
  const [box, setBox] = useState('')
  const [ribbon, setRibbon] = useState('')
  return (
    <form className="flex flex-wrap items-center gap-2 px-3 py-2" onSubmit={async e => { e.preventDefault(); if (name.trim() && box && ribbon && await onAdd(name, box, ribbon)) { setName(''); setBox(''); setRibbon('') } }}>
      <input value={name} onChange={e => setName(e.target.value)} maxLength={40} placeholder="New theme name" aria-label="New theme name" className={`${INPUT} flex-1 min-w-[140px]`} />
      <AppSelect wrapperClassName="w-32" value={box} aria-label="Theme box" onChange={e => setBox(e.target.value)}><option value="">Box</option>{boxes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</AppSelect>
      <AppSelect wrapperClassName="w-32" value={ribbon} aria-label="Theme ribbon" onChange={e => setRibbon(e.target.value)}><option value="">Ribbon</option>{ribbons.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</AppSelect>
      <Button size="sm" type="submit" variant="secondary" disabled={disabled || !name.trim() || !box || !ribbon}><Plus className="w-4 h-4 mr-1" /> Add</Button>
    </form>
  )
}
