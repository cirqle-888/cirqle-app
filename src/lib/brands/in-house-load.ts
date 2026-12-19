/**
 * In-house brand clients — server reads. Best-effort: before migration
 * 20261217100000_in_house_brand_clients the column does not exist, and every
 * answer is "no in-house clients", which is exactly how the app behaved then.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { EMPTY_IN_HOUSE, inHouseIndex, taskOwnerFor, type InHouseIndex, type TaskOwner } from './in-house'

/** Every in-house client (client id → brand id). Empty when unreadable. */
export async function loadInHouseIndex(admin: SupabaseClient): Promise<InHouseIndex> {
  try {
    const { data, error } = await admin.from('clients').select('id, own_brand_id').not('own_brand_id', 'is', null)
    if (error) return EMPTY_IN_HOUSE
    return inHouseIndex((data ?? []) as { id: string; own_brand_id: string | null }[])
  } catch { return EMPTY_IN_HOUSE }
}

/**
 * Who a new task for this client belongs to (see taskOwnerFor). One small
 * read, and only when there is a client at all.
 */
export async function taskOwnerForClient(admin: SupabaseClient, clientId: string | null | undefined): Promise<TaskOwner> {
  if (!clientId) return { client_id: null }
  try {
    const { data, error } = await admin.from('clients').select('id, own_brand_id').eq('id', clientId).maybeSingle()
    if (error || !data) return { client_id: clientId }
    return taskOwnerFor(clientId, inHouseIndex([data as { id: string; own_brand_id: string | null }]))
  } catch { return { client_id: clientId } }
}
