'use client'

/**
 * Customers tab of Orders: one row per buyer, worked out from their orders by
 * phone number, with what they have spent and their next occasion (a saved
 * birthday or anniversary, else the date they gifted for last year).
 *
 * Plain props in, writes through actions.ts. Buyers' details are personal
 * data, read on the server only.
 */

import { useMemo, useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { Users, Search, X, Phone, MessageCircle, Cake, Loader2 } from 'lucide-react'
import { ORDER_STATUS_LABEL, itemsSummary, rupees, whatsappLink, type ShopOrder } from '@/lib/orders/orders'
import {
  OCCASION_LABEL, comingUp, groupCustomers, reminderMessage,
  type Occasion, type SavedCustomer, type ShopCustomer,
} from '@/lib/orders/customers'
import { saveCustomer } from './actions'

const INPUT = 'w-full h-9 px-3 rounded-lg bg-secondary text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary'

const shortDate = (iso: string) =>
  new Date(iso.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

function whenText(n: Occasion): string {
  const day = new Date(n.on + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  if (n.inDays === 0) return `${OCCASION_LABEL[n.kind]} today`
  if (n.inDays === 1) return `${OCCASION_LABEL[n.kind]} tomorrow`
  return `${OCCASION_LABEL[n.kind]}, ${day} (in ${n.inDays} days)`
}

export default function CustomersView({
  orders, saved, setSaved, customersSetUp, canManage, brand, today, onOpenOrder, onSaved, onError,
}: {
  orders: ShopOrder[]
  saved: SavedCustomer[]
  setSaved: (fn: (prev: SavedCustomer[]) => SavedCustomer[]) => void
  customersSetUp: boolean
  canManage: boolean
  brand: { id: string; name: string } | null
  today: string
  onOpenOrder: (id: string) => void
  onSaved: () => void
  onError: (msg: string) => void
}) {
  const [q, setQ] = useState('')
  const [openKey, setOpenKey] = useState<string | null>(null)
  const customers = useMemo(() => groupCustomers(orders, saved, today), [orders, saved, today])
  const soon = useMemo(() => comingUp(customers, 30), [customers])
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return customers
    return customers.filter(c => `${c.name} ${c.phone ?? ''} ${c.city ?? ''}`.toLowerCase().includes(needle))
  }, [customers, q])
  const open = customers.find(c => c.key === openKey) ?? null
  const kpi = {
    count: customers.length,
    repeat: customers.filter(c => c.orders > 1).length,
    soon: soon.length,
    paid: customers.reduce((t, c) => t + c.paid, 0),
  }
  const brandName = brand?.name ?? 'Memoura'

  if (!customers.length) {
    return (
      <Card><CardContent className="p-0">
        <EmptyState icon={Users} title="No customers yet" body="Every buyer shows up here by themselves once their first order is added. Orders with the same phone number are put together as one customer." />
      </CardContent></Card>
    )
  }

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 mb-4">
        <Kpi label="Customers" value={kpi.count} />
        <Kpi label="Bought more than once" value={kpi.repeat} />
        <Kpi label="Occasion in the next 30 days" value={kpi.soon} warn={kpi.soon > 0} />
        <Kpi label="Received from customers" value={rupees(kpi.paid)} />
      </div>

      {soon.length > 0 && (
        <Card className="mb-4"><CardContent className="p-3">
          <div className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1.5"><Cake className="w-3.5 h-3.5" /> Coming up: send a reminder on WhatsApp</div>
          <div className="space-y-1.5">
            {soon.map(c => {
              const link = whatsappLink(c.phone, reminderMessage(c, brandName))
              return (
                <div key={c.key} className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
                  <button className="text-left min-w-0" onClick={() => setOpenKey(c.key)}>
                    <div className="text-sm font-medium truncate">{c.name}</div>
                    <div className={`text-xs ${c.next!.inDays <= 3 ? 'text-orange-400' : 'text-muted-foreground'}`}>{whenText(c.next!)}</div>
                  </button>
                  {link && <a href={link} target="_blank" rel="noopener noreferrer" className="shrink-0 inline-flex items-center h-8 px-3 rounded-md text-sm font-medium bg-green-600 text-white hover:bg-green-500"><MessageCircle className="w-4 h-4 mr-1" /> Remind</a>}
                </div>
              )
            })}
          </div>
        </CardContent></Card>
      )}

      <div className="relative mb-3">
        <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, phone, town…" className={`${INPUT} pl-8`} />
      </div>

      <Card><CardContent className="p-0 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground border-b border-border">
              <th className="font-medium px-3 py-2.5">Customer</th>
              <th className="font-medium px-3 py-2.5 text-right">Orders</th>
              <th className="font-medium px-3 py-2.5 text-right">Received</th>
              <th className="font-medium px-3 py-2.5 text-right hidden sm:table-cell">Balance</th>
              <th className="font-medium px-3 py-2.5 hidden md:table-cell">Last order</th>
              <th className="font-medium px-3 py-2.5 hidden md:table-cell">Next occasion</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(c => (
              <tr key={c.key} onClick={() => setOpenKey(c.key)} className="border-b border-border/60 last:border-0 hover:bg-secondary/50 cursor-pointer">
                <td className="px-3 py-2.5">
                  <div className="font-medium text-foreground">{c.name}</div>
                  <div className="text-xs text-muted-foreground mt-0.5 tabular-nums">{[c.phone, c.city].filter(Boolean).join('  ') || 'No phone'}</div>
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{c.orders}{c.openOrders ? <span className="text-xs text-muted-foreground"> ({c.openOrders} open)</span> : null}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{rupees(c.paid)}</td>
                <td className={`px-3 py-2.5 text-right tabular-nums hidden sm:table-cell ${c.balance ? 'text-orange-400' : 'text-muted-foreground'}`}>{c.balance ? rupees(c.balance) : '—'}</td>
                <td className="px-3 py-2.5 hidden md:table-cell text-muted-foreground">{shortDate(c.lastOrderAt)}</td>
                <td className="px-3 py-2.5 hidden md:table-cell text-xs text-muted-foreground">{c.next ? whenText(c.next) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent></Card>

      {open && (
        <CustomerModal
          customer={open}
          orders={orders.filter(o => open.orderIds.includes(o.id))}
          canManage={canManage}
          customersSetUp={customersSetUp}
          brandName={brandName}
          onClose={() => setOpenKey(null)}
          onOpenOrder={id => { setOpenKey(null); onOpenOrder(id) }}
          onSave={async d => {
            const res = await saveCustomer({ brandId: brand?.id ?? null, phone: open.phone ?? '', ...d })
            if (!res.ok || !res.data) { onError(res.error || 'Could not save.'); return false }
            const row: SavedCustomer = {
              id: res.data.id, phone_key: open.phoneKey!, name: d.name.trim() || null,
              birthday: d.birthday || null, anniversary: d.anniversary || null, notes: d.notes.trim() || null,
            }
            setSaved(prev => [...prev.filter(s => s.phone_key !== row.phone_key), row])
            onSaved()
            return true
          }}
        />
      )}
    </>
  )
}

function Kpi({ label, value, warn }: { label: string; value: number | string; warn?: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-card px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-xl font-semibold mt-0.5 tabular-nums ${warn ? 'text-orange-400' : 'text-foreground'}`}>{value}</div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="text-xs text-muted-foreground">{label}</span><div className="mt-1">{children}</div></label>
}

function CustomerModal({
  customer, orders, canManage, customersSetUp, brandName, onClose, onOpenOrder, onSave,
}: {
  customer: ShopCustomer
  orders: ShopOrder[]
  canManage: boolean
  customersSetUp: boolean
  brandName: string
  onClose: () => void
  onOpenOrder: (id: string) => void
  onSave: (d: { name: string; birthday: string; anniversary: string; notes: string }) => Promise<boolean>
}) {
  const s = customer.saved
  const [name, setName] = useState(s?.name ?? '')
  const [birthday, setBirthday] = useState(s?.birthday ?? '')
  const [anniversary, setAnniversary] = useState(s?.anniversary ?? '')
  const [notes, setNotes] = useState(s?.notes ?? '')
  const [saving, setSaving] = useState(false)
  const dirty = name !== (s?.name ?? '') || birthday !== (s?.birthday ?? '') || anniversary !== (s?.anniversary ?? '') || notes !== (s?.notes ?? '')
  const canEdit = canManage && customersSetUp && !!customer.phoneKey
  const sorted = [...orders].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const link = customer.next ? whatsappLink(customer.phone, reminderMessage(customer, brandName)) : null

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="bg-card w-full sm:max-w-lg sm:rounded-2xl rounded-t-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between p-4 border-b border-border sticky top-0 bg-card z-10">
          <div>
            <h2 className="text-base font-semibold">{customer.name}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">Customer since {shortDate(customer.firstOrderAt)}{customer.city ? `  ${customer.city}` : ''}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-4 space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {customer.phone && <a href={`tel:${customer.phone}`} className="inline-flex items-center gap-1.5 text-primary"><Phone className="w-4 h-4" />{customer.phone}</a>}
            {link && <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center h-8 px-3 rounded-md text-sm font-medium bg-green-600 text-white hover:bg-green-500"><MessageCircle className="w-4 h-4 mr-1" /> Send reminder</a>}
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <Stat label="Orders" value={String(customer.orders)} />
            <Stat label="Received" value={rupees(customer.paid)} />
            <Stat label="Balance" value={customer.balance ? rupees(customer.balance) : '—'} warn={customer.balance > 0} />
          </div>
          {customer.next && <p className="text-sm rounded-lg bg-secondary/50 p-3 flex items-center gap-2"><Cake className="w-4 h-4 text-muted-foreground" />{whenText(customer.next)}</p>}

          <div>
            <div className="text-xs font-medium text-muted-foreground mb-1.5">Orders</div>
            <div className="rounded-lg border border-border divide-y divide-border">
              {sorted.map(o => (
                <button key={o.id} onClick={() => onOpenOrder(o.id)} className="w-full text-left flex items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-secondary/50">
                  <span className="min-w-0">
                    <span className="block truncate">{itemsSummary(o.items)}</span>
                    <span className="block text-xs text-muted-foreground tabular-nums">{o.order_no}  {shortDate(o.created_at)}  {ORDER_STATUS_LABEL[o.status]}</span>
                  </span>
                  <span className="tabular-nums shrink-0">{rupees(o.total)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-xs font-medium text-muted-foreground">Details to remember</div>
            {!customer.phoneKey && <p className="text-xs text-muted-foreground">This customer has no phone number on their orders, so these cannot be saved. Add a phone on their order first.</p>}
            {customer.phoneKey && !customersSetUp && <p className="text-xs text-muted-foreground">Saving birthdays and notes is switched on once the admin runs the shop customers migration.</p>}
            <Field label="Name to use"><input value={name} onChange={e => setName(e.target.value)} disabled={!canEdit} placeholder={customer.name} className={INPUT} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Birthday"><input type="date" value={birthday} onChange={e => setBirthday(e.target.value)} disabled={!canEdit} className={INPUT} /></Field>
              <Field label="Anniversary"><input type="date" value={anniversary} onChange={e => setAnniversary(e.target.value)} disabled={!canEdit} className={INPUT} /></Field>
            </div>
            <Field label="Note (only the team sees this)">
              <textarea value={notes} onChange={e => setNotes(e.target.value)} disabled={!canEdit} rows={2} placeholder="Likes pastel colours, gifts for wife every year…" className="w-full rounded-lg bg-secondary text-sm border border-border p-2.5 focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60" />
            </Field>
            {canEdit && dirty && (
              <Button size="sm" disabled={saving} onClick={async () => { setSaving(true); await onSave({ name, birthday, anniversary, notes }); setSaving(false) }}>
                {saving && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />} Save details
              </Button>
            )}
          </div>
        </div>
      </div>
    </ModalOverlay>
  )
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-lg border border-border px-2 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-sm font-semibold tabular-nums mt-0.5 ${warn ? 'text-orange-400' : ''}`}>{value}</div>
    </div>
  )
}
