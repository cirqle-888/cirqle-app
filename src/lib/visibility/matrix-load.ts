import 'server-only'

/**
 * Everything the Visibility page (Units → Visibility) needs, in one read
 * (server-only, Admin pages only).
 *
 * Columns are places: each active brand, and each active department under its
 * brand. Rows are clients, business partners, services and employees. For
 * every row we send where the AUTOMATIC rule already puts it, so the table can
 * show the real result of each cell, not just the ticks.
 *
 * People are sent by CQID only.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll } from '@/lib/supabase/server'
import { loadBrands } from '@/lib/brands/load'
import { buildBrandGraph, clientBrandMap, narrowToDepartment, type GraphCategory, type GraphService } from '@/lib/brands/scope'
import { loadInHouseIndex } from '@/lib/brands/in-house-load'
import { EMPTY_IN_HOUSE, withoutInHouse } from '@/lib/brands/in-house'
import { placeKey, partnersOfClients, type VisRuleRow, type VisSettingRow } from './rules'

export interface MatrixPlace {
  key: string
  type: 'brand' | 'department'
  id: string
  name: string
  color: string | null
  /** The brand a department sits in (its own id for a brand). */
  brandId: string
}

export interface MatrixRow {
  id: string
  label: string
  sub: string | null
  /** Place keys where the automatic rule shows this row (employees: where they are assigned). */
  auto: string[]
}

export interface VisibilityMatrix {
  installed: boolean
  places: MatrixPlace[]
  clients: MatrixRow[]
  partners: MatrixRow[]
  services: MatrixRow[]
  employees: MatrixRow[]
  rules: VisRuleRow[]
  settings: VisSettingRow[]
}

type Rows = { data?: unknown; error?: unknown }

async function safe<T>(p: PromiseLike<Rows>): Promise<T[]> {
  try { const r = await p; return r.error ? [] : ((r.data ?? []) as T[]) } catch { return [] }
}

export async function loadVisibilityMatrix(admin: SupabaseClient): Promise<VisibilityMatrix> {
  const brands = (await loadBrands(admin)).filter(b => b.is_active)
  const [categories, services, clients, pricing, tasks, partners, employees, empBrands, empCats, rulesRes, settingsRes, inHouse] = await Promise.all([
    safe<{ id: string; name: string; color: string | null; brand_id?: string | null; display_order: number | null }>(
      admin.from('service_categories').select('id, name, color, brand_id, display_order').eq('is_active', true).order('display_order')),
    safe<{ id: string; name: string; category_id: string | null; brand_id?: string | null }>(
      admin.from('services').select('id, name, category_id, brand_id').eq('is_active', true).order('name')),
    safe<{ id: string; name: string; code: string | null; department_id?: string | null; business_partner_id: string | null }>(
      fetchAll(admin.from('clients').select('id, name, code, department_id, business_partner_id').eq('is_active', true).order('name'))),
    safe<{ client_id: string | null; service_id: string | null }>(
      fetchAll(admin.from('client_service_pricing').select('client_id, service_id').eq('is_active', true).order('client_id'))),
    safe<{ client_id: string | null; service_id: string | null }>(
      fetchAll(admin.from('tasks').select('client_id, service_id').is('deleted_at', null).not('client_id', 'is', null).order('id'))),
    safe<{ id: string; name: string; partner_code: string | null; company: string | null; status: string | null }>(
      admin.from('business_partners').select('id, name, partner_code, company, status').order('name')),
    safe<{ id: string; cqid: string | null; designation: { name: string | null } | { name: string | null }[] | null }>(
      admin.from('employees').select('id, cqid, designation:designations(name)').eq('is_active', true).order('cqid')),
    safe<{ employee_id: string; brand_id: string }>(admin.from('employee_brands').select('employee_id, brand_id')),
    safe<{ employee_id: string; category_id: string }>(admin.from('employee_service_categories').select('employee_id, category_id')),
    admin.from('visibility_rules').select('item_type, item_id, place_type, place_id, mode').limit(20000),
    admin.from('visibility_place_settings').select('place_type, place_id, item_type, only_ticked'),
    loadInHouseIndex(admin).catch(() => EMPTY_IN_HOUSE),
  ])

  const graph = buildBrandGraph(brands, categories as GraphCategory[], services as GraphService[])

  // ── Columns: brand, then its departments ──────────────────────────────────
  const places: MatrixPlace[] = []
  for (const b of brands) {
    places.push({ key: placeKey('brand', b.id), type: 'brand', id: b.id, name: b.name, color: b.color ?? null, brandId: b.id })
    for (const c of categories) {
      if (graph.categoryBrand.get(c.id) !== b.id) continue
      places.push({ key: placeKey('department', c.id), type: 'department', id: c.id, name: c.name, color: c.color ?? b.color ?? null, brandId: b.id })
    }
  }

  // ── Automatic membership per place ────────────────────────────────────────
  const customerRows = withoutInHouse(clients, inHouse)
  const input = { clients: customerRows, pricing, tasks }
  const autoClients = new Map<string, Set<string>>()   // place key → client ids
  const autoServices = new Map<string, Set<string>>()
  const brandMap = clientBrandMap(graph, input)
  for (const p of places) {
    if (p.type === 'brand') {
      autoClients.set(p.key, new Set([...brandMap].filter(([, s]) => s.has(p.id)).map(([c]) => c)))
      autoServices.set(p.key, new Set([...graph.serviceBrand].filter(([, b]) => b === p.id).map(([s]) => s)))
    } else {
      const narrow = narrowToDepartment(graph, p.brandId, p.id)
      const m = clientBrandMap(narrow, input)
      autoClients.set(p.key, new Set([...m].filter(([, s]) => s.has(p.brandId)).map(([c]) => c)))
      autoServices.set(p.key, new Set([...graph.serviceCategory].filter(([, c]) => c === p.id).map(([s]) => s)))
    }
  }
  const autoPartners = new Map<string, Set<string>>()
  for (const p of places) autoPartners.set(p.key, partnersOfClients(customerRows, autoClients.get(p.key)!))

  const where = (auto: Map<string, Set<string>>, id: string) => places.filter(p => auto.get(p.key)!.has(id)).map(p => p.key)

  const catName = new Map(categories.map(c => [c.id, c.name]))
  const partnerName = new Map(partners.map(p => [p.id, p.name]))

  // Employees: where they are assigned (brand as a whole, or a department).
  const empAt = new Map<string, string[]>()
  const push = (e: string, k: string) => { const l = empAt.get(e) ?? []; l.push(k); empAt.set(e, l) }
  for (const r of empBrands) push(r.employee_id, placeKey('brand', r.brand_id))
  for (const r of empCats) push(r.employee_id, placeKey('department', r.category_id))

  const installed = !rulesRes.error && !settingsRes.error
  return {
    installed,
    places,
    clients: customerRows.map(c => ({
      id: c.id,
      label: c.name,
      sub: [c.code, c.business_partner_id ? `via ${partnerName.get(c.business_partner_id) ?? 'partner'}` : null].filter(Boolean).join(' · ') || null,
      auto: where(autoClients, c.id),
    })),
    partners: partners.map(p => ({
      id: p.id,
      label: p.name,
      sub: [p.partner_code, p.company, p.status === 'inactive' ? 'inactive' : null].filter(Boolean).join(' · ') || null,
      auto: where(autoPartners, p.id),
    })),
    services: services.map(s => ({
      id: s.id,
      label: s.name,
      sub: s.category_id ? catName.get(s.category_id) ?? null : null,
      auto: where(autoServices, s.id),
    })),
    employees: employees.filter(e => e.cqid).map(e => ({
      id: e.id,
      label: e.cqid!,
      sub: (Array.isArray(e.designation) ? e.designation[0]?.name : e.designation?.name) ?? null,
      auto: empAt.get(e.id) ?? [],
    })),
    rules: installed ? ((rulesRes.data ?? []) as VisRuleRow[]) : [],
    settings: installed ? ((settingsRes.data ?? []) as VisSettingRow[]) : [],
  }
}
