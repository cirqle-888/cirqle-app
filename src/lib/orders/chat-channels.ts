import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import { SHOP_KEY } from '@/lib/shop/catalogue'
import { SHOP_CHANNELS, type ShopChannelKind } from './chat'

type Admin = ReturnType<typeof createAdminClient>

/**
 * The Memoura chat channels, made the first time they are needed.
 *
 * They are department channels of the Memoura unit's own department, so the
 * chat's own rules decide who sees them. Members: the unit's team, the office
 * team and admins (not unit staff: like the shop pages, orders name buyers), brought up to date each time an order opens its thread.
 */
export async function ensureShopChannel(admin: Admin, kind: ShopChannelKind, meId: string | null): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const [unit, saved] = await Promise.all([
    admin.from('business_units').select('id, category_ids').eq('slug', SHOP_KEY).eq('is_active', true).maybeSingle(),
    admin.from('shop_chat_channels').select('kind, conversation:conversations(id, archived_at, deleted_at)').eq('shop', SHOP_KEY),
  ])
  if (unit.error || saved.error) return { ok: false, error: (unit.error ?? saved.error)!.message }
  const departmentId = (unit.data?.category_ids as string[] | null)?.[0]
  // Without its department the channel would be open to the whole company.
  if (!unit.data || !departmentId) return { ok: false, error: 'Memoura has no department in Departments & Brands yet, so its chat cannot be made.' }

  const live = new Map<string, string>()
  for (const r of (saved.data ?? []) as unknown as { kind: string; conversation: { id: string; archived_at: string | null; deleted_at: string | null } | null }[]) {
    if (r.conversation && !r.conversation.archived_at && !r.conversation.deleted_at) live.set(r.kind, r.conversation.id)
  }
  // All four at once the first time, so the list is complete from the start.
  // Later only the one asked for: a channel someone archived stays archived until an order needs it.
  const wanted = saved.data?.length ? SHOP_CHANNELS.filter(c => c.kind === kind) : SHOP_CHANNELS
  for (const c of wanted) {
    if (live.has(c.kind)) continue
    const made = await admin.from('conversations').insert({
      type: 'channel', name: c.name, topic: c.topic, category: 'department', is_private: false, department_id: departmentId, created_by: meId,
    }).select('id').single()
    if (made.error || !made.data) return { ok: false, error: made.error?.message ?? 'Could not make the channel.' }
    const { error } = await admin.from('shop_chat_channels').upsert({ shop: SHOP_KEY, kind: c.kind, conversation_id: made.data.id }, { onConflict: 'shop,kind' })
    if (error) return { ok: false, error: error.message }
    live.set(c.kind, made.data.id as string)
  }

  const [team, office, admins] = await Promise.all([
    admin.from('business_unit_members').select('employee_id').eq('unit_id', unit.data.id).neq('role', 'staff'),
    admin.from('business_unit_office_staff').select('employee_id'),
    admin.from('employees').select('id, designation:designation_id!inner(is_admin)').eq('designation.is_admin', true),
  ])
  if (team.error || office.error || admins.error) return { ok: false, error: (team.error ?? office.error ?? admins.error)!.message }
  const ids = [...new Set([...(meId ? [meId] : []), ...[...(team.data ?? []), ...(office.data ?? [])].map(r => r.employee_id as string), ...(admins.data ?? []).map(r => r.id as string)])]
  const { data: current, error: readErr } = await admin.from('employees').select('id').in('id', ids).not('is_archived', 'is', true)
  if (readErr) return { ok: false, error: readErr.message }
  const rows = [...live.values()].flatMap(id => (current ?? []).map(e => ({ conversation_id: id, employee_id: e.id as string, role: 'member' })))
  const { error } = await admin.from('conversation_members').upsert(rows, { onConflict: 'conversation_id,employee_id', ignoreDuplicates: true })
  if (error) return { ok: false, error: error.message }
  return { ok: true, id: live.get(kind)! }
}
