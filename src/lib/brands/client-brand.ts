/**
 * Client id → the ONE brand its money counts under (server-only).
 *
 * Brand-wise money totals need every entry in exactly one brand, so the
 * brands add up to "All brands". A client in several brands is settled by
 * primaryClientBrand. Best-effort: {} when brands are not set up.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll } from '@/lib/supabase/server'
import { primaryClientBrand } from '@/lib/cashbook/bill'
import type { Brand } from './brands'
import { clientBrandMap, loadBrandGraph } from './scope'

export interface ClientBrandIndex {
  brands: Brand[]
  clientBrand: Record<string, string>
  /** Active departments (service categories), in display order. */
  departments: { id: string; name: string; brand_id: string | null }[]
  /** Client id → the department the client is tied to. */
  clientDept: Record<string, string>
}

export const EMPTY_BRAND_INDEX: ClientBrandIndex = { brands: [], clientBrand: {}, departments: [], clientDept: {} }

async function loadDepartments(admin: SupabaseClient): Promise<ClientBrandIndex['departments']> {
  try {
    const read = (cols: string) => admin.from('service_categories').select(cols).eq('is_active', true).order('display_order').order('name')
    let { data, error } = await read('id, name, brand_id')
    if (error) ({ data, error } = await read('id, name'))
    return error ? [] : ((data ?? []) as unknown as { id: string; name: string; brand_id?: string | null }[])
      .map(d => ({ id: d.id, name: d.name, brand_id: d.brand_id ?? null }))
  } catch { return [] }
}

export async function loadClientBrandIndex(admin: SupabaseClient): Promise<ClientBrandIndex> {
  const graph = await loadBrandGraph(admin)
  const departmentsP = loadDepartments(admin)
  if (graph.brands.length < 2) return { brands: graph.brands, clientBrand: {}, departments: await departmentsP, clientDept: {} }
  type Link = { id: string; department_id?: string | null; client_id: string | null; service_id: string | null }
  const safe = async (p: PromiseLike<{ data?: unknown; error?: unknown }>): Promise<Link[]> => {
    try { const r = await p; return r.error ? [] : ((r.data ?? []) as Link[]) } catch { return [] }
  }
  const [clients, pricing, tasks] = await Promise.all([
    safe(fetchAll(admin.from('clients').select('id, department_id').order('id'))),
    safe(fetchAll(admin.from('client_service_pricing').select('client_id, service_id').eq('is_active', true).order('client_id'))),
    safe(fetchAll(admin.from('tasks').select('client_id, service_id').is('deleted_at', null).not('client_id', 'is', null).order('id'))),
  ])
  const clientBrand: Record<string, string> = {}
  for (const [clientId, set] of clientBrandMap(graph, { clients, pricing, tasks })) {
    const b = primaryClientBrand(set, graph.brands)
    if (b) clientBrand[clientId] = b
  }
  const clientDept: Record<string, string> = {}
  for (const c of clients) if (c.department_id) clientDept[c.id] = c.department_id
  return { brands: graph.brands, clientBrand, departments: await departmentsP, clientDept }
}
