'use server'

/**
 * Brand growth — server actions for the Growth page of a Cirqle brand.
 *
 * Planning posts and watching shops is social work, so it needs social.manage
 * (or settings.manage_company, which already manages brands). The writes
 * themselves live in @/lib/brands/growth-write, shared with the MCP tools.
 *
 * A `'use server'` module may only EXPORT async functions.
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireAnyPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import { loadBrands } from '@/lib/brands/load'
import { refreshBrandBenchmarks } from '@/lib/brands/growth-load'
import {
  addBenchmark, addPlanItems, archiveBenchmark, removePlanItem, setGrowthTarget, updatePlanItem,
  type PlanInput,
} from '@/lib/brands/growth-write'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }

const MANAGE = [PERMS.SOCIAL_MANAGE, PERMS.SETTINGS_MANAGE_COMPANY] as const

async function guardBrand(brandId: string) {
  const guard = await requireAnyPermission(MANAGE)
  if (!guard.ok) return { ok: false as const, error: guard.error }
  const admin = createAdminClient()
  const brand = (await loadBrands(admin)).find(b => b.id === brandId)
  if (!brand) return { ok: false as const, error: 'Brand not found.' }
  return { ok: true as const, admin, brand, employeeId: guard.employeeId }
}

function refresh(slug: string) {
  revalidatePath(`/dashboard/cirqle-accounts/${slug}/growth`)
  revalidatePath(`/dashboard/cirqle-accounts/${slug}`)
}

export async function addGrowthPlanItem(brandId: string, input: PlanInput): Promise<ActionResult> {
  const g = await guardBrand(brandId)
  if (!g.ok) return g
  const r = await addPlanItems(g.admin, brandId, [input], g.employeeId)
  if (!r.ok) return r
  if (!r.data.added) return { ok: false, error: 'That post is already planned for that day.' }
  refresh(g.brand.slug)
  return { ok: true }
}

export async function updateGrowthPlanItem(brandId: string, id: string, patch: Partial<PlanInput>): Promise<ActionResult> {
  const g = await guardBrand(brandId)
  if (!g.ok) return g
  const r = await updatePlanItem(g.admin, id, patch, brandId)
  if (!r.ok) return r
  refresh(g.brand.slug)
  return { ok: true }
}

export async function removeGrowthPlanItem(brandId: string, id: string): Promise<ActionResult> {
  const g = await guardBrand(brandId)
  if (!g.ok) return g
  const r = await removePlanItem(g.admin, id, brandId)
  if (!r.ok) return r
  refresh(g.brand.slug)
  return { ok: true }
}

export async function addGrowthBenchmark(brandId: string, username: string, base: string | null): Promise<ActionResult<{ username: string }>> {
  const g = await guardBrand(brandId)
  if (!g.ok) return g
  const r = await addBenchmark(g.admin, brandId, username, base, g.employeeId)
  if (!r.ok) return r
  void logActivity({ actorId: g.employeeId, entityType: 'setting', action: 'changed', detail: { label: `${g.brand.name} benchmark added`, username: r.data.username } })
  // Take its first reading straight away (it has none, so it is due), so the row is not empty.
  await refreshBrandBenchmarks(g.admin, brandId, { deadline: Date.now() + 20_000 }).catch(() => null)
  refresh(g.brand.slug)
  return { ok: true, data: { username: r.data.username } }
}

export async function removeGrowthBenchmark(brandId: string, id: string): Promise<ActionResult> {
  const g = await guardBrand(brandId)
  if (!g.ok) return g
  const r = await archiveBenchmark(g.admin, id, brandId)
  if (!r.ok) return r
  void logActivity({ actorId: g.employeeId, entityType: 'setting', action: 'changed', detail: { label: `${g.brand.name} benchmark removed` } })
  refresh(g.brand.slug)
  return { ok: true }
}

export async function refreshGrowthBenchmarks(brandId: string): Promise<ActionResult<{ read: number; failed: number; errors: string[] }>> {
  const g = await guardBrand(brandId)
  if (!g.ok) return g
  const r = await refreshBrandBenchmarks(g.admin, brandId, { force: true, deadline: Date.now() + 50_000 })
  refresh(g.brand.slug)
  if (!r.read && r.errors.length) return { ok: false, error: r.errors[0] }
  return { ok: true, data: { read: r.read, failed: r.failed, errors: r.errors } }
}

export async function saveGrowthTarget(brandId: string, metric: string, target: number, dueOn: string | null): Promise<ActionResult> {
  const g = await guardBrand(brandId)
  if (!g.ok) return g
  const r = await setGrowthTarget(g.admin, brandId, metric, target, dueOn)
  if (!r.ok) return r
  void logActivity({ actorId: g.employeeId, entityType: 'setting', action: 'changed', detail: { label: `${g.brand.name} growth target`, metric, target } })
  refresh(g.brand.slug)
  return { ok: true }
}
