'use server'

/**
 * Units → Visibility — server actions. Admin only: every action re-checks.
 *
 * Clients, partners and services: one cell = one row in visibility_rules
 * (Show / Hide / back to automatic), plus the per-place "only ticked" switch.
 * Employees: a tick is the person's existing assignment — the brand as a whole
 * (employee_brands) or one department (employee_service_categories) — the
 * same rows Settings and Brands → Manage already write, so access follows.
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { invalidateUserCache, requireAdmin } from '@/lib/permissions/check'
import { logScopeChanges, diffAssignments } from '@/lib/scope/audit'
import { VIS_ITEM_TYPES, type VisItemType, type VisMode, type VisPlaceType } from '@/lib/visibility/rules'

type Result = { ok: true } | { ok: false; error: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MIGRATION = 'supabase/migrations/20261225100000_visibility_rules.sql'

function fail(e: unknown): { ok: false; error: string } {
  const msg = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e)
  if (/visibility_(rules|place_settings).*(does not exist|schema cache)|PGRST205/i.test(msg)) {
    return { ok: false, error: `The Visibility page needs its database step first (${MIGRATION}).` }
  }
  return { ok: false, error: msg }
}

function done() {
  // Clients, Partners, Tasks and every brand-filtered list read these rules.
  revalidatePath('/dashboard', 'layout')
}

async function placeExists(admin: ReturnType<typeof createAdminClient>, type: VisPlaceType, id: string): Promise<boolean> {
  const table = type === 'brand' ? 'brands' : 'service_categories'
  const { data } = await admin.from(table).select('id').eq('id', id).maybeSingle()
  return !!data
}

function validPlace(type: string, id: string): type is VisPlaceType {
  return (type === 'brand' || type === 'department') && UUID.test(id)
}

/** One cell: show here, hide here, or back to automatic (null). */
export async function setVisibilityCell(
  itemType: VisItemType, itemId: string, placeType: VisPlaceType, placeId: string, mode: VisMode | null,
): Promise<Result> {
  const g = await requireAdmin()
  if (!g.ok) return g
  if (!VIS_ITEM_TYPES.includes(itemType) || !UUID.test(itemId) || !validPlace(placeType, placeId)) return { ok: false, error: 'Unknown row or column.' }
  if (mode !== null && mode !== 'show' && mode !== 'hide') return { ok: false, error: 'Unknown choice.' }
  try {
    const admin = createAdminClient()
    if (!(await placeExists(admin, placeType, placeId))) return { ok: false, error: 'That brand or department no longer exists.' }
    const key = { item_type: itemType, item_id: itemId, place_type: placeType, place_id: placeId }
    if (mode === null) {
      const { error } = await admin.from('visibility_rules').delete().match(key)
      if (error) return fail(error)
    } else {
      const { error } = await admin.from('visibility_rules').upsert(
        { ...key, mode, updated_by: g.employeeId, updated_at: new Date().toISOString() },
        { onConflict: 'item_type,item_id,place_type,place_id' },
      )
      if (error) return fail(error)
    }
    done()
    return { ok: true }
  } catch (e) { return fail(e) }
}

/** Many cells at once (a whole column or row): same choice for each. */
export async function setVisibilityCells(
  cells: { itemType: VisItemType; itemId: string; placeType: VisPlaceType; placeId: string }[], mode: VisMode | null,
): Promise<Result> {
  const g = await requireAdmin()
  if (!g.ok) return g
  if (cells.length > 2000) return { ok: false, error: 'Too many at once.' }
  if (cells.some(c => !VIS_ITEM_TYPES.includes(c.itemType) || !UUID.test(c.itemId) || !validPlace(c.placeType, c.placeId))) {
    return { ok: false, error: 'Unknown row or column.' }
  }
  if (mode !== null && mode !== 'show' && mode !== 'hide') return { ok: false, error: 'Unknown choice.' }
  try {
    const admin = createAdminClient()
    for (const p of new Set(cells.map(c => `${c.placeType}:${c.placeId}`))) {
      const [t, id] = p.split(':') as [VisPlaceType, string]
      if (!(await placeExists(admin, t, id))) return { ok: false, error: 'That brand or department no longer exists.' }
    }
    if (mode === null) {
      for (const c of cells) {
        const { error } = await admin.from('visibility_rules').delete()
          .match({ item_type: c.itemType, item_id: c.itemId, place_type: c.placeType, place_id: c.placeId })
        if (error) return fail(error)
      }
    } else if (cells.length) {
      const now = new Date().toISOString()
      const { error } = await admin.from('visibility_rules').upsert(
        cells.map(c => ({ item_type: c.itemType, item_id: c.itemId, place_type: c.placeType, place_id: c.placeId, mode, updated_by: g.employeeId, updated_at: now })),
        { onConflict: 'item_type,item_id,place_type,place_id' },
      )
      if (error) return fail(error)
    }
    done()
    return { ok: true }
  } catch (e) { return fail(e) }
}

/** "Only ticked" for one place and kind of item. */
export async function setPlaceOnlyTicked(
  placeType: VisPlaceType, placeId: string, itemType: VisItemType, onlyTicked: boolean,
): Promise<Result> {
  const g = await requireAdmin()
  if (!g.ok) return g
  if (!VIS_ITEM_TYPES.includes(itemType) || !validPlace(placeType, placeId)) return { ok: false, error: 'Unknown column.' }
  try {
    const admin = createAdminClient()
    if (!(await placeExists(admin, placeType, placeId))) return { ok: false, error: 'That brand or department no longer exists.' }
    const { error } = await admin.from('visibility_place_settings').upsert(
      { place_type: placeType, place_id: placeId, item_type: itemType, only_ticked: !!onlyTicked, updated_by: g.employeeId, updated_at: new Date().toISOString() },
      { onConflict: 'place_type,place_id,item_type' },
    )
    if (error) return fail(error)
    done()
    return { ok: true }
  } catch (e) { return fail(e) }
}

/** Put a person on (or take them off) a brand or one department. */
export async function setEmployeePlace(employeeId: string, placeType: VisPlaceType, placeId: string, on: boolean): Promise<Result> {
  const g = await requireAdmin()
  if (!g.ok) return g
  if (!UUID.test(employeeId) || !validPlace(placeType, placeId)) return { ok: false, error: 'Unknown person or column.' }
  try {
    const admin = createAdminClient()
    if (!(await placeExists(admin, placeType, placeId))) return { ok: false, error: 'That brand or department no longer exists.' }
    const { data: emp } = await admin.from('employees').select('id, auth_id').eq('id', employeeId).maybeSingle()
    if (!emp) return { ok: false, error: 'Person not found.' }
    const table = placeType === 'brand' ? 'employee_brands' : 'employee_service_categories'
    const col = placeType === 'brand' ? 'brand_id' : 'category_id'
    if (on) {
      const { error } = await admin.from(table).upsert({ employee_id: employeeId, [col]: placeId }, { onConflict: `employee_id,${col}`, ignoreDuplicates: true })
      if (error) return { ok: false, error: error.message }
    } else {
      const { error } = await admin.from(table).delete().eq('employee_id', employeeId).eq(col, placeId)
      if (error) return { ok: false, error: error.message }
    }
    // Same audit trail as Settings → Employees for a department change.
    if (placeType === 'department') {
      await logScopeChanges(admin, diffAssignments({
        scopeKind: 'employee_service_category',
        before: new Set(on ? [] : [placeId]), after: new Set(on ? [placeId] : []), varying: 'category',
        anchor: { employeeId }, actorId: g.employeeId, source: 'ui',
      })).catch(() => {})
    }
    invalidateUserCache((emp as { auth_id?: string | null }).auth_id ?? null)
    done()
    return { ok: true }
  } catch (e) { return fail(e) }
}
