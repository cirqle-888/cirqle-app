'use server'

/**
 * Brands — the one write path for Cirqle's own brands and what belongs to them.
 *
 * Managing brands and which services they sell changes how money is reported,
 * so it needs settings.manage_company. Linking an account to a brand is an
 * ownership-adjacent decision, so it needs assets.assign — and only ever
 * touches accounts already marked as Cirqle's own (Asset Assignment decides
 * THAT; this only decides which brand).
 *
 * A `'use server'` module may only EXPORT async functions.
 */

import { revalidatePath, revalidateTag } from 'next/cache'
import { cookies } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchAll } from '@/lib/supabase/server'
import { loadCurrentUser, requirePermission, requireAnyPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import { COMPANY_SETTINGS_TAG } from '@/lib/settings/company-settings'
import { BRAND_INVOICE_KEY, normalizeHex, slugify, type BrandInvoiceIdentity } from '@/lib/brands/brands'
import { loadBrands } from '@/lib/brands/load'
import { findAdoptableClient, inHouseClientCode } from '@/lib/brands/in-house'
import { BRAND_LENS_COOKIE, TEAM_LENS_COOKIE } from '@/lib/brands/lens'
import { loadBrandGraph } from '@/lib/brands/scope'
import { visibleDepartmentIds } from '@/lib/scope/department-clients'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }

const PATHS = ['/dashboard/cirqle-accounts', '/dashboard/advertising', '/dashboard/tasks', '/dashboard/cashbook', '/dashboard/social']
const revalidateAll = () => { for (const p of PATHS) revalidatePath(p, 'layout') }

export interface BrandInput {
  name: string
  tagline?: string | null
  color?: string | null
  logoUrl?: string | null
  whatsappNumber?: string | null
  website?: string | null
  isActive?: boolean
  showOnInvoices?: boolean
  displayOrder?: number
  /** What the brand calls a task ("Order"). Empty = "Task". */
  taskLabel?: string | null
  /** Short label for reports and exports ("MEM"). Needs migration 20261211120000. */
  shortCode?: string | null
}

const clean = (v: string | null | undefined) => {
  const s = (v ?? '').trim()
  return s ? s : null
}

const shortCode = (v: string | null | undefined) =>
  (v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || null

function rowFrom(input: BrandInput, isNew = false) {
  return {
    name: input.name.trim(),
    tagline: clean(input.tagline),
    color: normalizeHex(input.color),
    logo_url: clean(input.logoUrl),
    whatsapp_number: clean(input.whatsappNumber),
    website: clean(input.website),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.showOnInvoices !== undefined ? { show_on_invoices: input.showOnInvoices } : {}),
    ...(input.displayOrder !== undefined ? { display_order: Math.trunc(input.displayOrder) } : {}),
    ...(input.taskLabel !== undefined ? { task_label: clean(input.taskLabel) } : {}),
    // Left out of an insert when empty, so a new brand still saves before the
    // short_code column exists.
    ...(input.shortCode !== undefined && (!isNew || shortCode(input.shortCode))
      ? { short_code: shortCode(input.shortCode) } : {}),
  }
}

/** Brands for pickers (tasks, cash book, campaigns). Any signed-in user. */
export async function listBrandOptions(): Promise<ActionResult<{ id: string; name: string; color: string | null; isDefault: boolean; taskLabel: string | null }[]>> {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  const brands = await loadBrands(createAdminClient(), { activeOnly: true })
  return { ok: true, data: brands.map(b => ({ id: b.id, name: b.name, color: b.color, isDefault: b.is_default, taskLabel: b.task_label ?? null })) }
}

/**
 * Look at one brand ("Memoura only") or all of them (null). Only ever narrows
 * what pages show — it is a view, not a permission — so any signed-in user may
 * set it. Remembered per browser for a year.
 */
/** Teams (departments) for the brand switcher: each with the brand it sits under. Any signed-in user. */
export async function listTeamOptions(): Promise<ActionResult<{ id: string; name: string; brandId: string }[]>> {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  const admin = createAdminClient()
  const [graph, mine] = await Promise.all([loadBrandGraph(admin), visibleDepartmentIds(admin, me)])
  try {
    const { data, error } = await admin.from('service_categories').select('id, name').eq('is_active', true).order('display_order').order('name')
    if (error) return { ok: true, data: [] }
    return {
      ok: true,
      data: ((data ?? []) as { id: string; name: string }[])
        // Only the teams this person belongs to, unless they may see every one.
        .filter(d => !mine || mine.has(d.id))
        .map(d => ({ id: d.id, name: d.name, brandId: graph.categoryBrand.get(d.id) ?? '' }))
        .filter(d => d.brandId),
    }
  } catch { return { ok: true, data: [] } }
}

/**
 * The brands the sidebar switcher may offer this person: null = all of them
 * (admins and scope.view_all); otherwise only the brands of their own
 * departments, so no one sees another team's brand or departments named.
 */
export async function listLensBrandIds(): Promise<ActionResult<string[] | null>> {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  const admin = createAdminClient()
  const mine = await visibleDepartmentIds(admin, me)
  if (!mine) return { ok: true, data: null }
  const graph = await loadBrandGraph(admin)
  const ids = new Set<string>()
  for (const id of mine) { const b = graph.categoryBrand.get(id); if (b) ids.add(b) }
  return { ok: true, data: [...ids] }
}

export async function setBrandLens(brandId: string | null, teamId: string | null = null): Promise<ActionResult> {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  const jar = await cookies()
  if (!brandId) {
    jar.delete(BRAND_LENS_COOKIE)
    jar.delete(TEAM_LENS_COOKIE)
  } else {
    const admin = createAdminClient()
    const brands = await loadBrands(admin, { activeOnly: true })
    if (!brands.some(b => b.id === brandId)) return { ok: false, error: 'Brand not found.' }
    const mine = await visibleDepartmentIds(admin, me)
    const graph = await loadBrandGraph(admin, brands)
    if (mine && ![...mine].some(id => graph.categoryBrand.get(id) === brandId)) return { ok: false, error: 'Brand not found.' }
    if (mine && teamId && !mine.has(teamId)) teamId = null
    jar.set(BRAND_LENS_COOKIE, brandId, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' })
    // A team is a department of that brand; anything else clears it.
    if (teamId && graph.categoryBrand.get(teamId) === brandId) {
      jar.set(TEAM_LENS_COOKIE, teamId, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' })
    } else {
      jar.delete(TEAM_LENS_COOKIE)
    }
  }
  revalidatePath('/dashboard', 'layout')
  return { ok: true }
}

/** Assign staff to a brand as a whole (every department of it). Replaces the set. */
export async function setBrandMembers(brandId: string, employeeIds: string[]): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.SETTINGS_MANAGE_COMPANY)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  if (!(await loadBrands(admin)).some(b => b.id === brandId)) return { ok: false, error: 'Brand not found.' }
  const wanted = [...new Set(employeeIds.filter(Boolean))]

  const { data: current, error: readErr } = await admin.from('employee_brands').select('employee_id').eq('brand_id', brandId)
  if (readErr) return { ok: false, error: /employee_brands/.test(readErr.message) ? 'Brand staff are not set up in the database yet (migration 20261122120000).' : readErr.message }
  const have = new Set((current ?? []).map((r: { employee_id: string }) => r.employee_id))
  const add = wanted.filter(id => !have.has(id))
  const remove = [...have].filter(id => !wanted.includes(id))
  if (add.length) {
    const { error } = await admin.from('employee_brands').insert(add.map(employee_id => ({ employee_id, brand_id: brandId })))
    if (error) return { ok: false, error: error.message }
  }
  if (remove.length) {
    const { error } = await admin.from('employee_brands').delete().eq('brand_id', brandId).in('employee_id', remove)
    if (error) return { ok: false, error: error.message }
  }
  void logActivity({ actorId: guard.employeeId, entityType: 'setting', action: 'changed', detail: { label: 'Brand staff', added: add.length, removed: remove.length } })
  revalidateAll()
  return { ok: true }
}

/** Which brand a department belongs to (null = default). Moves its services and clients with it. */
export async function setDepartmentBrand(categoryId: string, brandId: string | null): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.SETTINGS_MANAGE_COMPANY)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  if (brandId && !(await loadBrands(admin)).some(b => b.id === brandId)) return { ok: false, error: 'Brand not found.' }
  const { data: cat } = await admin.from('service_categories').select('name').eq('id', categoryId).maybeSingle()
  if (!cat) return { ok: false, error: 'Department not found.' }
  const { error } = await admin.from('service_categories').update({ brand_id: brandId }).eq('id', categoryId)
  if (error) return { ok: false, error: /brand_id/.test(error.message) ? 'Brand departments are not set up in the database yet (migration 20261122120000).' : error.message }
  void logActivity({ actorId: guard.employeeId, entityType: 'setting', action: 'changed', detail: { label: `Brand of department ${cat.name}` } })
  await syncInvoiceIdentity(admin)
  revalidateAll()
  return { ok: true }
}

export async function createBrand(input: BrandInput): Promise<ActionResult<{ id: string; slug: string }>> {
  const guard = await requirePermission(PERMS.SETTINGS_MANAGE_COMPANY)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!input.name?.trim()) return { ok: false, error: 'Give the brand a name.' }

  const admin = createAdminClient()
  const existing = await loadBrands(admin)
  if (existing.some(b => b.name.toLowerCase() === input.name.trim().toLowerCase())) {
    return { ok: false, error: 'A brand with that name already exists.' }
  }
  let slug = slugify(input.name)
  for (let i = 2; existing.some(b => b.slug === slug); i++) slug = `${slugify(input.name)}-${i}`

  const { data, error } = await admin.from('brands')
    .insert({ ...rowFrom(input, true), slug, is_default: existing.length === 0,
              display_order: input.displayOrder ?? existing.length })
    .select('id, slug').single()
  if (error) {
    if (/relation .*brands/.test(error.message)) return { ok: false, error: 'Brands are not set up in the database yet (migration 20261122100000).' }
    return { ok: false, error: error.message }
  }
  void logActivity({ actorId: guard.employeeId, entityType: 'setting', action: 'created', detail: { label: `Brand: ${input.name.trim()}` } })
  await syncInvoiceIdentity(admin)
  revalidateAll()
  return { ok: true, data: { id: data.id, slug: data.slug } }
}

export async function updateBrand(id: string, input: BrandInput): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.SETTINGS_MANAGE_COMPANY)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!input.name?.trim()) return { ok: false, error: 'Give the brand a name.' }

  const admin = createAdminClient()
  const existing = await loadBrands(admin)
  const me = existing.find(b => b.id === id)
  if (!me) return { ok: false, error: 'Brand not found.' }
  if (existing.some(b => b.id !== id && b.name.toLowerCase() === input.name.trim().toLowerCase())) {
    return { ok: false, error: 'Another brand already has that name.' }
  }
  // The default brand is Cirqle itself: it can't be switched off.
  if (me.is_default && input.isActive === false) return { ok: false, error: 'The default brand cannot be deactivated.' }

  const { error } = await admin.from('brands').update(rowFrom(input)).eq('id', id)
  if (error) return { ok: false, error: error.message }
  void logActivity({ actorId: guard.employeeId, entityType: 'setting', action: 'changed', detail: { label: `Brand: ${input.name.trim()}` } })
  await syncInvoiceIdentity(admin)
  revalidateAll()
  return { ok: true }
}

/** Point one of Cirqle's own Pages / Instagram accounts at a brand (null = default). */
export async function setAccountBrand(accountId: string, brandId: string | null): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.ASSETS_ASSIGN)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()

  const { data: acc } = await admin.from('social_accounts').select('id, name, owner_type').eq('id', accountId).maybeSingle()
  if (!acc) return { ok: false, error: 'Account not found.' }
  if (acc.owner_type !== 'cirqle') return { ok: false, error: "Only Cirqle's own accounts belong to a brand. Mark it as Cirqle's in Asset Assignment first." }
  if (brandId && !(await loadBrands(admin)).some(b => b.id === brandId)) return { ok: false, error: 'Brand not found.' }

  const { error } = await admin.from('social_accounts').update({ brand_id: brandId }).eq('id', accountId)
  if (error) return { ok: false, error: error.message }

  // Company campaigns that advertise this page follow it to the new brand.
  await admin.from('ad_projects').update({ brand_id: brandId })
    .eq('page_account_id', accountId).is('client_id', null)
    .then(null, () => { /* best-effort */ })

  void logActivity({ actorId: guard.employeeId, entityType: 'setting', action: 'changed', detail: { label: `Brand of ${acc.name}` } })
  revalidateAll()
  return { ok: true }
}

/** Which brand sells a service (null = default). Moves that service's revenue. */
export async function setServiceBrand(serviceId: string, brandId: string | null): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.SETTINGS_MANAGE_COMPANY)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  if (brandId && !(await loadBrands(admin)).some(b => b.id === brandId)) return { ok: false, error: 'Brand not found.' }

  const { data: svc } = await admin.from('services').select('name').eq('id', serviceId).maybeSingle()
  if (!svc) return { ok: false, error: 'Service not found.' }
  const { error } = await admin.from('services').update({ brand_id: brandId }).eq('id', serviceId)
  if (error) return { ok: false, error: error.message }

  void logActivity({ actorId: guard.employeeId, entityType: 'setting', action: 'changed', detail: { label: `Brand of service ${svc.name}` } })
  await syncInvoiceIdentity(admin)
  revalidateAll()
  return { ok: true }
}

/**
 * Brand of an internal task. Only internal work (no client) carries one —
 * client work takes its brand from the service, so a client task is cleared.
 */
export async function setTaskBrand(taskId: string, brandId: string | null): Promise<ActionResult> {
  const guard = await requireAnyPermission([PERMS.TASKS_CREATE, PERMS.TASKS_EDIT])
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()

  const { data: task } = await admin.from('tasks').select('id, client_id').eq('id', taskId).maybeSingle()
  if (!task) return { ok: false, error: 'Task not found.' }
  if (brandId && !(await loadBrands(admin)).some(b => b.id === brandId)) return { ok: false, error: 'Brand not found.' }

  const { error } = await admin.from('tasks').update({ brand_id: task.client_id ? null : brandId }).eq('id', taskId)
  if (error) {
    if (/brand_id/.test(error.message)) return { ok: false, error: 'Brands are not set up in the database yet.' }
    return { ok: false, error: error.message }
  }
  revalidatePath('/dashboard/cirqle-accounts', 'layout')
  return { ok: true }
}

/**
 * Give a brand its in-house client (clients.own_brand_id), so the brand can
 * use Client Card, social plans, requests and chats like a customer — while
 * its work stays internal and is never invoiced (lib/brands/in-house).
 *
 * Idempotent: a brand that already has one gets it back. A client that
 * already stands for the brand (same code or name, not linked to any brand)
 * is adopted rather than duplicated.
 */
export async function setUpInHouseClient(brandId: string): Promise<ActionResult<{ clientId: string; created: boolean }>> {
  const guard = await requirePermission(PERMS.SETTINGS_MANAGE_COMPANY)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const brand = (await loadBrands(admin)).find(b => b.id === brandId)
  if (!brand) return { ok: false, error: 'Brand not found.' }

  const linked = await admin.from('clients').select('id').eq('own_brand_id', brandId).maybeSingle()
  if (linked.error) {
    if (/own_brand_id/.test(linked.error.message)) return { ok: false, error: 'In-house clients are not set up in the database yet (migration 20261217100000).' }
    return { ok: false, error: linked.error.message }
  }
  if (linked.data) return { ok: true, data: { clientId: (linked.data as { id: string }).id, created: false } }

  const code = inHouseClientCode(brand)
  // Matched in code, not in the query: a brand name may hold characters a
  // PostgREST filter would read as syntax.
  const { data: candidates } = await fetchAll(admin.from('clients').select('id, code, name, own_brand_id').order('id'))
  const adopt = findAdoptableClient((candidates ?? []) as { id: string; code: string | null; name: string | null; own_brand_id: string | null }[], brand)

  let clientId: string
  let created = false
  if (adopt) {
    const { error } = await admin.from('clients').update({ own_brand_id: brandId, is_active: true }).eq('id', adopt.id)
    if (error) return { ok: false, error: error.message }
    clientId = adopt.id
  } else {
    const { data, error } = await admin.from('clients').insert({
      name: brand.name,
      code,
      own_brand_id: brandId,
      is_active: true,
      default_currency: 'INR',
      country: 'India',
      phone: brand.whatsapp_number,
    }).select('id').single()
    if (error) {
      if ((error as { code?: string }).code === '23505') return { ok: false, error: `Client code ${code} is already used by another client. Change the brand's short code and try again.` }
      return { ok: false, error: error.message }
    }
    clientId = (data as { id: string }).id
    created = true
  }

  void logActivity({
    actorId: guard.employeeId, entityType: 'client', entityId: clientId, clientId,
    action: created ? 'created' : 'changed', detail: { label: `In-house client for ${brand.name}` },
  })
  revalidateAll()
  revalidatePath('/dashboard/clients', 'layout')
  revalidatePath('/dashboard/invoices', 'layout')
  return { ok: true, data: { clientId, created } }
}

/**
 * Cache what invoices print per brand in company_settings, so every invoice
 * renderer (which already receives company settings) applies it with no new
 * query. Called after any change to brands or their services.
 */
async function syncInvoiceIdentity(admin: ReturnType<typeof createAdminClient>): Promise<void> {
  try {
    const all = await loadBrands(admin)
    const brands = all.filter(b => b.is_active && b.show_on_invoices && !b.is_default)
    // A service's brand: its own override, else its department's (lib/brands/scope).
    const graph = await loadBrandGraph(admin, all)
    const { data: services } = await admin.from('services').select('id, name')
    const identities: BrandInvoiceIdentity[] = brands.map(b => {
      const mine = ((services ?? []) as { id: string; name: string }[]).filter(s => graph.serviceBrand.get(s.id) === b.id)
      return {
        name: b.name, tagline: b.tagline, logoUrl: b.logo_url, whatsapp: b.whatsapp_number,
        serviceIds: mine.map(s => s.id),
        serviceNames: mine.map(s => s.name.trim().toLowerCase()),
      }
    }).filter(i => i.serviceIds.length > 0)
    await admin.from('company_settings')
      .upsert({ key: BRAND_INVOICE_KEY, value: JSON.stringify(identities) }, { onConflict: 'key' })
    revalidateTag(COMPANY_SETTINGS_TAG, { expire: 0 })
  } catch { /* the invoice simply stays plain Cirqle */ }
}
