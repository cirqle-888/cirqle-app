'use client'

import { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowLeft, ExternalLink, Loader2, Plus, Save, UserPlus } from 'lucide-react'
import Header from '@/components/layout/header'
import type { Brand } from '@/lib/brands/brands'
import { createBrand, updateBrand, setServiceBrand, setDepartmentBrand, setBrandMembers, setUpInHouseClient, type BrandInput } from '../actions'
import { BrandMark } from '../brand-ui'
import Select from '@/components/ui/select'

interface ServiceRow { id: string; name: string; category: string | null; category_id?: string | null; brand_id: string | null }
interface DepartmentRow { id: string; name: string; brand_id: string | null }
interface InHouseRow { id: string; name: string; code: string | null; own_brand_id: string }

const field = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/30'
const labelCls = 'block text-[11px] font-medium text-muted-foreground mb-1'

const toInput = (b?: Brand): BrandInput => ({
  name: b?.name ?? '',
  tagline: b?.tagline ?? '',
  color: b?.color ?? '#7c3aed',
  logoUrl: b?.logo_url ?? '',
  whatsappNumber: b?.whatsapp_number ?? '',
  website: b?.website ?? '',
  isActive: b?.is_active ?? true,
  showOnInvoices: b?.show_on_invoices ?? false,
  displayOrder: b?.display_order ?? 0,
  taskLabel: b?.task_label ?? '',
  // Not sent for a brand read before the short_code column existed.
  shortCode: b && b.short_code === undefined ? undefined : (b?.short_code ?? ''),
})

function BrandForm({ brand, onSaved }: { brand?: Brand; onSaved: () => void }) {
  const [v, setV] = useState<BrandInput>(() => toInput(brand))
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const set = (p: Partial<BrandInput>) => setV(prev => ({ ...prev, ...p }))

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setMsg(null)
    const res = brand ? await updateBrand(brand.id, v) : await createBrand(v)
    setBusy(false)
    if (!res.ok) { setMsg({ ok: false, text: res.error ?? 'Could not save.' }); return }
    setMsg({ ok: true, text: 'Saved' })
    if (!brand) setV(toInput())
    onSaved()
  }

  return (
    <form onSubmit={save} id={brand?.slug} className="rounded-xl border border-border bg-card p-4 space-y-3 scroll-mt-20">
      <div className="flex items-center gap-3">
        <BrandMark brand={{ name: v.name || '?', color: v.color ?? null, logo_url: v.logoUrl || null }} size={36} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold truncate">{brand ? brand.name : 'New brand'}</p>
          <p className="text-[11px] text-muted-foreground">
            {brand?.is_default ? 'Default brand — unbranded work, accounts and services count here' : brand ? `/${brand.slug}` : 'Add a Cirqle sub-brand'}
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-name`}>Name *</label>
          <input id={`${brand?.id ?? 'new'}-name`} value={v.name} onChange={e => set({ name: e.target.value })} className={field} required placeholder="e.g. Memoura" />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-tag`}>Tagline</label>
          <input id={`${brand?.id ?? 'new'}-tag`} value={v.tagline ?? ''} onChange={e => set({ tagline: e.target.value })} className={field} placeholder="What it sells, in a line" />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-wa`}>WhatsApp number</label>
          <input id={`${brand?.id ?? 'new'}-wa`} value={v.whatsappNumber ?? ''} onChange={e => set({ whatsappNumber: e.target.value })} className={field} placeholder="+91 …" inputMode="tel" />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-web`}>Website</label>
          <input id={`${brand?.id ?? 'new'}-web`} value={v.website ?? ''} onChange={e => set({ website: e.target.value })} className={field} placeholder="memoura.gifts" />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-noun`}>Its work is called</label>
          <input id={`${brand?.id ?? 'new'}-noun`} value={v.taskLabel ?? ''} onChange={e => set({ taskLabel: e.target.value })} className={field} placeholder="Task (e.g. Order for a shop)" />
        </div>
        {v.shortCode !== undefined && (
          <div>
            <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-code`}>Short code</label>
            <input id={`${brand?.id ?? 'new'}-code`} value={v.shortCode ?? ''} onChange={e => set({ shortCode: e.target.value.toUpperCase() })} className={field} placeholder="MEM" maxLength={6} />
          </div>
        )}
        <div>
          <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-logo`}>Logo URL</label>
          <input id={`${brand?.id ?? 'new'}-logo`} value={v.logoUrl ?? ''} onChange={e => set({ logoUrl: e.target.value })} className={field} placeholder="https://… (square PNG works best)" />
        </div>
        <div className="flex items-end gap-3">
          <div>
            <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-color`}>Colour</label>
            <input id={`${brand?.id ?? 'new'}-color`} type="color" value={v.color || '#7c3aed'} onChange={e => set({ color: e.target.value })}
              className="h-9 w-14 rounded border border-border bg-background p-0.5" />
          </div>
          <div className="flex-1">
            <label className={labelCls} htmlFor={`${brand?.id ?? 'new'}-order`}>Order</label>
            <input id={`${brand?.id ?? 'new'}-order`} type="number" value={v.displayOrder ?? 0} onChange={e => set({ displayOrder: Number(e.target.value) || 0 })} className={field} />
          </div>
        </div>
        <div className="flex flex-col justify-end gap-1.5 text-sm">
          {!brand?.is_default && (
            <>
              <label className="inline-flex items-center gap-2">
                <input type="checkbox" checked={!!v.isActive} onChange={e => set({ isActive: e.target.checked })} /> Active
              </label>
              <label className="inline-flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={!!v.showOnInvoices} onChange={e => set({ showOnInvoices: e.target.checked })} />
                <span>Show on invoices<span className="block text-[10px] text-muted-foreground">Its name, logo and WhatsApp print on invoices where every line is one of its services. Cirqle stays the seller (name, GST, bank).</span></span>
              </label>
            </>
          )}
        </div>
      </div>

      <div className="flex items-center justify-end gap-2">
        {msg && <span role={msg.ok ? 'status' : 'alert'} className={`text-xs ${msg.ok ? 'text-emerald-600' : 'text-red-500'}`}>{msg.text}</span>}
        <button type="submit" disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg gradient-bg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : brand ? <Save className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {brand ? 'Save' : 'Add brand'}
        </button>
      </div>
    </form>
  )
}

function TeamPicker({ brand, employees, members, onSaved }: {
  brand: Brand
  employees: { id: string; cqid: string | null }[]
  members: { employee_id: string; brand_id: string }[]
  onSaved: () => void
}) {
  const initial = useMemo(() => new Set(members.filter(m => m.brand_id === brand.id).map(m => m.employee_id)), [members, brand.id])
  const [picked, setPicked] = useState<Set<string>>(initial)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const dirty = picked.size !== initial.size || [...picked].some(id => !initial.has(id))

  async function save() {
    setBusy(true); setMsg(null)
    const res = await setBrandMembers(brand.id, [...picked])
    setBusy(false)
    if (!res.ok) { setMsg({ ok: false, text: res.error ?? 'Could not save.' }); return }
    setMsg({ ok: true, text: 'Saved' }); onSaved()
  }

  return (
    <div className="px-4 py-3 border-t border-border/60 space-y-2">
      <p className="text-xs font-semibold">{brand.name}</p>
      <div className="flex flex-wrap gap-1.5">
        {employees.map(e => {
          const on = picked.has(e.id)
          return (
            <button key={e.id} type="button" aria-pressed={on}
              onClick={() => setPicked(prev => { const n = new Set(prev); if (on) n.delete(e.id); else n.add(e.id); return n })}
              className={`rounded-full border px-2.5 py-1 text-xs tabular-nums ${on ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'}`}>
              {e.cqid ?? '—'}
            </button>
          )
        })}
      </div>
      <div className="flex items-center justify-end gap-2">
        {msg && <span role={msg.ok ? 'status' : 'alert'} className={`text-xs ${msg.ok ? 'text-emerald-600' : 'text-red-500'}`}>{msg.text}</span>}
        <button type="button" onClick={() => void save()} disabled={busy || !dirty}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1 text-xs font-medium hover:bg-secondary disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save team
        </button>
      </div>
    </div>
  )
}

/** One brand's in-house client: open it, or set it up. */
function InHouseClientRow({ brand, client, onSaved }: { brand: Brand; client?: InHouseRow; onSaved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function setUp() {
    setBusy(true); setErr(null)
    const res = await setUpInHouseClient(brand.id)
    setBusy(false)
    if (!res.ok) { setErr(res.error ?? 'Could not set it up.'); return }
    onSaved()
  }

  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-t border-border/60">
      <BrandMark brand={brand} size={20} />
      <p className="text-sm flex-1 min-w-0 truncate">{brand.name}</p>
      {client ? (
        <Link href={`/dashboard/clients/${client.id}`}
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
          {client.name}{client.code ? ` · ${client.code}` : ''} <ExternalLink className="h-3 w-3" />
        </Link>
      ) : (
        <button type="button" onClick={() => void setUp()} disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1 text-xs font-medium hover:bg-secondary disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />} Set up in-house client
        </button>
      )}
      {err && <p role="alert" className="basis-full text-xs text-red-500">{err}</p>}
    </div>
  )
}

export default function ManageBrandsClient({
  brands, services, migrated, departments = [], departmentsMigrated = false, employees = [], members = [], staffMigrated = false,
  inHouse = [], inHouseMigrated = false,
}: {
  brands: Brand[]
  services: ServiceRow[]
  migrated: boolean
  departments?: DepartmentRow[]
  departmentsMigrated?: boolean
  employees?: { id: string; cqid: string | null }[]
  members?: { employee_id: string; brand_id: string }[]
  staffMigrated?: boolean
  inHouse?: InHouseRow[]
  inHouseMigrated?: boolean
}) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const refresh = () => startTransition(() => router.refresh())
  const [savingSvc, setSavingSvc] = useState<string | null>(null)
  const [svcError, setSvcError] = useState<string | null>(null)
  const [q, setQ] = useState('')

  const def = brands.find(b => b.is_default) ?? brands[0]
  const byCategory = useMemo(() => {
    const groups = new Map<string, ServiceRow[]>()
    for (const s of services) {
      if (q && !`${s.name} ${s.category ?? ''}`.toLowerCase().includes(q.toLowerCase())) continue
      const k = s.category ?? 'Uncategorised'
      groups.set(k, [...(groups.get(k) ?? []), s])
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [services, q])

  // A service's brand is its department's unless it has its own override.
  const deptBrand = (categoryId: string | null | undefined) =>
    departments.find(d => d.id === categoryId)?.brand_id ?? def?.id ?? ''

  async function moveService(s: ServiceRow, brandId: string) {
    setSavingSvc(s.id); setSvcError(null)
    // Back to its department's brand = no override.
    const res = await setServiceBrand(s.id, brandId === deptBrand(s.category_id) ? null : brandId)
    setSavingSvc(null)
    if (!res.ok) setSvcError(res.error ?? 'Could not save.')
    else refresh()
  }

  const [savingDept, setSavingDept] = useState<string | null>(null)
  async function moveDepartment(id: string, brandId: string) {
    setSavingDept(id); setSvcError(null)
    const res = await setDepartmentBrand(id, brandId && brandId !== def?.id ? brandId : null)
    setSavingDept(null)
    if (!res.ok) setSvcError(res.error ?? 'Could not save.')
    else refresh()
  }

  return (
    <>
      <Header title="Manage brands" subtitle="Cirqle's own brands — name, look, contact, and the services each one sells" />
      <div className="p-4 md:p-6 space-y-5 max-w-4xl">
        <Link href="/dashboard/cirqle-accounts" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Cirqle Brands
        </Link>

        {!migrated ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
            Brands are not set up in the database yet. Apply migration <code>20261122100000_brands</code>.
          </div>
        ) : (
          <>
            <section className="space-y-3" aria-label="Brands">
              {brands.map(b => <BrandForm key={b.id} brand={b} onSaved={refresh} />)}
              <BrandForm onSaved={refresh} />
            </section>

            {departmentsMigrated && (
              <section className="rounded-xl border border-border bg-card overflow-hidden" aria-labelledby="dept-heading">
                <div className="px-4 py-3 border-b border-border/60 space-y-1">
                  <h2 id="dept-heading" className="text-sm font-semibold">Departments of each brand</h2>
                  <p className="text-[11px] text-muted-foreground">
                    A brand owns departments, like a department owns services. Its services, clients and the people assigned to
                    those departments all follow. New departments are added under Settings → Departments.
                  </p>
                </div>
                {departments.map(d => (
                  <div key={d.id} className="flex items-center gap-3 px-4 py-2 border-t border-border/60 first:border-t-0">
                    <p className="text-sm flex-1 min-w-0 truncate">{d.name}</p>
                    <Select
                      value={d.brand_id ?? def?.id ?? ''}
                      onChange={e => void moveDepartment(d.id, e.target.value)}
                      disabled={savingDept === d.id}
                      aria-label={`Brand of the ${d.name} department`}
                      className="rounded-lg border border-border bg-background px-2 py-1 text-xs disabled:opacity-50"
                    >
                      {brands.filter(b => b.is_active || b.id === d.brand_id).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </Select>
                    {savingDept === d.id && <Loader2 className="h-3 w-3 animate-spin" />}
                  </div>
                ))}
              </section>
            )}

            {inHouseMigrated && (
              <section className="rounded-xl border border-border bg-card overflow-hidden" aria-labelledby="inhouse-heading">
                <div className="px-4 py-3 space-y-1">
                  <h2 id="inhouse-heading" className="text-sm font-semibold">In-house clients</h2>
                  <p className="text-[11px] text-muted-foreground">
                    A client that stands for the brand itself, so it can have a Client Card, social plans, requests and chats.
                    Its work is saved as the brand&rsquo;s internal work: never invoiced, and not counted as a client.
                  </p>
                </div>
                {brands.filter(b => b.is_active || inHouse.some(c => c.own_brand_id === b.id)).map(b => (
                  <InHouseClientRow key={b.id} brand={b} client={inHouse.find(c => c.own_brand_id === b.id)} onSaved={refresh} />
                ))}
              </section>
            )}

            {staffMigrated && employees.length > 0 && (
              <section className="rounded-xl border border-border bg-card overflow-hidden" aria-labelledby="team-heading">
                <div className="px-4 py-3 space-y-1">
                  <h2 id="team-heading" className="text-sm font-semibold">People on each brand</h2>
                  <p className="text-[11px] text-muted-foreground">
                    Someone on a brand counts as being in every one of its departments. With &ldquo;Restrict to assigned
                    services&rdquo; on their role, they then see only that brand&rsquo;s clients, services and work.
                  </p>
                </div>
                {brands.filter(b => b.is_active).map(b => (
                  <TeamPicker key={b.id} brand={b} employees={employees} members={members} onSaved={refresh} />
                ))}
              </section>
            )}

            <section className="rounded-xl border border-border bg-card overflow-hidden" aria-labelledby="svc-heading">
              <div className="px-4 py-3 border-b border-border/60 space-y-2">
                <h2 id="svc-heading" className="text-sm font-semibold">Which brand sells each service</h2>
                <p className="text-[11px] text-muted-foreground">
                  A service follows its department&rsquo;s brand; change one here only for an exception. Client work on a service counts as that brand&rsquo;s revenue.
                </p>
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="Filter services…" className={field} aria-label="Filter services" />
                {svcError && <p role="alert" className="text-xs text-red-500">{svcError}</p>}
              </div>
              {byCategory.map(([cat, rows]) => (
                <div key={cat}>
                  <p className="px-4 py-1.5 bg-secondary/40 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{cat}</p>
                  {rows.map(s => (
                    <div key={s.id} className="flex items-center gap-3 px-4 py-2 border-t border-border/60">
                      <p className="text-sm flex-1 min-w-0 truncate">{s.name}</p>
                      <Select
                        value={s.brand_id ?? deptBrand(s.category_id)}
                        onChange={e => void moveService(s, e.target.value)}
                        disabled={savingSvc === s.id}
                        aria-label={`Brand that sells ${s.name}`}
                        className="rounded-lg border border-border bg-background px-2 py-1 text-xs disabled:opacity-50"
                      >
                        {brands.filter(b => b.is_active || b.id === s.brand_id).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </Select>
                      {savingSvc === s.id && <Loader2 className="h-3 w-3 animate-spin" />}
                    </div>
                  ))}
                </div>
              ))}
            </section>
          </>
        )}
      </div>
    </>
  )
}
