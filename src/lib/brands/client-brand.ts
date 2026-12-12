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

export async function loadClientBrandIndex(admin: SupabaseClient): Promise<{ brands: Brand[]; clientBrand: Record<string, string> }> {
  const graph = await loadBrandGraph(admin)
  if (graph.brands.length < 2) return { brands: graph.brands, clientBrand: {} }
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
  return { brands: graph.brands, clientBrand }
}
