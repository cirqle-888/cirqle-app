/**
 * The brand filter every list page applies (server-only).
 *
 * Resolved once per request (React `cache`): the active brand lens — from a
 * brand workspace, a confinement, or the sidebar switcher — plus the set of
 * clients in that brand. Pages keep a row when:
 *
 *   · it belongs to a client in the brand, or
 *   · it is Cirqle's own and carries that brand (or a service of it).
 *
 * null = "All brands": pages show everything, exactly as before.
 */

import { cache } from 'react'
import { createAdminClient, fetchAll } from '@/lib/supabase/server'
import type { Brand } from './brands'
import { resolveBrandLens } from './lens'
import { brandOfService, clientBrandMap, type BrandGraph } from './scope'
import { getVisibilityRules } from '@/lib/visibility/load'
import { applyVisibility } from '@/lib/visibility/rules'

export interface BrandFilter {
  brand: Brand
  graph: BrandGraph
  /** Clients that belong to the brand (by department, purchases or work). */
  clientIds: Set<string>
  /** The team (department) picked inside the brand, if any. */
  departmentId: string | null
  /** "Cirqle Works" or "Cirqle Works · Video". */
  label: string
}

export const getBrandFilter = cache(async (): Promise<BrandFilter | null> => {
  const admin = createAdminClient()
  const lens = await resolveBrandLens(admin)
  if (!lens) return null
  const safe = async <T,>(p: PromiseLike<{ data?: unknown; error?: unknown }>): Promise<T[]> => {
    try { const r = await p; return r.error ? [] : ((r.data ?? []) as T[]) } catch { return [] }
  }
  type Link = { client_id: string | null; service_id: string | null }
  const [clients, pricing, tasks] = await Promise.all([
    safe<{ id: string; department_id?: string | null }>(fetchAll(admin.from('clients').select('id, department_id').order('id'))),
    safe<Link>(fetchAll(admin.from('client_service_pricing').select('client_id, service_id').eq('is_active', true).order('client_id'))),
    safe<Link>(fetchAll(admin.from('tasks').select('client_id, service_id').is('deleted_at', null).not('client_id', 'is', null).order('id'))),
  ])
  const map = clientBrandMap(lens.graph, { clients, pricing, tasks })
  const auto = new Set([...map].filter(([, b]) => b.has(lens.brand.id)).map(([c]) => c))
  // Units → Visibility: a client ticked Show here joins, one ticked Hide (or
  // not ticked, where the place shows only ticked clients) leaves.
  const rules = await getVisibilityRules()
  const clientIds = rules.empty ? auto : applyVisibility(
    rules, 'client', { brandId: lens.brand.id, departmentId: lens.departmentId },
    auto, clients.map(c => c.id),
  )
  return { brand: lens.brand, graph: lens.graph, clientIds, departmentId: lens.departmentId, label: lens.label }
})

/** Is a row in the brand? Client rows by client; own rows by brand or service. */
export function inBrand(
  f: BrandFilter,
  row: { clientId?: string | null; brandId?: string | null; serviceId?: string | null; departmentId?: string | null },
): boolean {
  if (row.clientId) return f.clientIds.has(row.clientId)
  // A team's view: its own rows only — by department, or by a service of it.
  // A row tagged with the brand as a whole, or with nothing, is not a team's.
  if (f.departmentId) {
    if (row.departmentId) return row.departmentId === f.departmentId
    return !!row.serviceId && brandOfService(f.graph, row.serviceId) === f.brand.id
  }
  if (row.brandId) return row.brandId === f.brand.id
  if (row.serviceId) return brandOfService(f.graph, row.serviceId) === f.brand.id
  // Cirqle's own with nothing to say which brand: the default brand's.
  return f.brand.is_default
}
