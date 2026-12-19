'use server'

/**
 * Quick-create + title-suggestion actions used by the Add Task modal.
 *
 * `clients.create` / `services.create` gate inline creation (admins always pass).
 * When the creator lacks `tasks.view_pricing`, the new record is flagged
 * `pricing_pending = true` so an admin / pricing person fills in the commercials.
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient, createQuietAdminClient } from '@/lib/supabase/admin'
import { requireAnyPermission, requireAnyReadPermission, requirePermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { fetchAll } from '@/lib/supabase/server'
import { nextNumericClientCode } from '@/lib/brands/in-house'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }

// ─── Quick-create client ────────────────────────────────────────────────────────

export interface QuickClientInput {
  name: string
  phone?: string
  email?: string
  contact_name?: string
  default_currency?: string
  country?: string
  address?: string
  gstin?: string
  /**
   * Save as a draft (trial) client. Forced on for anyone who holds only
   * clients.create_draft; optional for those who can add real clients.
   */
  as_draft?: boolean
  /** What the trial is for — shown to whoever approves the draft. */
  draft_note?: string
}

export async function quickCreateClient(
  input: QuickClientInput,
): Promise<ActionResult<{ client: any; pricingPending: boolean }>> {
  // Real clients: the dedicated create perm OR full settings access.
  // Draft (trial) clients: clients.create_draft is enough on its own.
  const guard = await requireAnyPermission([PERMS.CLIENTS_CREATE, PERMS.SETTINGS_ACCESS, PERMS.CLIENTS_CREATE_DRAFT])
  if (!guard.ok) return { ok: false, error: guard.error }
  const canAddReal = guard.isAdmin
    || (await requireAnyPermission([PERMS.CLIENTS_CREATE, PERMS.SETTINGS_ACCESS])).ok
  const isDraft = !!input.as_draft || !canAddReal

  const name = (input.name || '').trim()
  if (!name) return { ok: false, error: 'Client name is required.' }

  const admin = createAdminClient()

  // A trial prospect is often re-added by a second person who didn't see the
  // first draft. Same name (case-insensitive) → reuse rather than duplicate.
  if (isDraft) {
    const { data: same } = await admin.from('clients')
      .select('id, name, code, is_draft').ilike('name', name).limit(1)
    if (same?.[0]) {
      return { ok: false, error: same[0].is_draft
        ? `"${same[0].name}" is already a draft client — pick it from the list.`
        : `"${same[0].name}" is already a client — pick it from the list.` }
    }
  }

  // Auto-generate the next 3-digit code (matches the Settings convention).
  // Plain-number codes only: an in-house brand client's code ("MEM") sorts
  // above "073" as text and used to restart numbering at 001.
  const { data: codes } = await fetchAll(admin.from('clients').select('code').order('id'))
  const code = nextNumericClientCode((codes ?? []).map((c: { code: string | null }) => c.code))

  // Creator without pricing access → leave it flagged for an admin to price.
  const pricing = await requirePermission(PERMS.TASKS_VIEW_PRICING)
  const pricingPending = !pricing.ok

  const { data, error } = await admin
    .from('clients')
    .insert({
      name,
      code,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      contact_name: input.contact_name?.trim() || null,
      default_currency: input.default_currency || 'INR',
      country: input.country || 'India',
      address: input.address?.trim() || null,
      gstin: input.gstin?.trim() || null,
      is_active: true,
      pricing_pending: pricingPending,
      ...(isDraft ? {
        is_draft: true,
        draft_note: input.draft_note?.trim() || null,
        draft_created_by: guard.employeeId || null,
        draft_created_at: new Date().toISOString(),
      } : {}),
    })
    .select()
    .single()
  if (error) {
    if (/is_draft|draft_/i.test(error.message || '')) {
      return { ok: false, error: 'Draft clients aren’t set up yet — run the 20261003100000_draft_clients migration.' }
    }
    return { ok: false, error: error.message }
  }

  // No revalidatePath here: in a Server Action it re-renders the whole page
  // the person is on (on Tasks: every task) before the modal can close. Every
  // caller adds the returned client to its own list, and these pages are
  // dynamic, so the next visit reads it anyway.
  return { ok: true, data: { client: data, pricingPending } }
}

// ─── Approve a draft (trial) client ─────────────────────────────────────────────

/**
 * Turn a draft client into a real one. From here it is invoiced like any
 * other client — its done trial tasks become billable in the generators
 * (unless they were waived on the task). Archiving a draft is the existing
 * Archive action on the Clients page.
 */
export async function approveDraftClient(id: string): Promise<ActionResult> {
  const guard = await requireAnyPermission([PERMS.CLIENTS_CREATE, PERMS.SETTINGS_ACCESS])
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { error } = await admin.from('clients').update({
    is_draft: false,
    draft_approved_by: guard.employeeId || null,
    draft_approved_at: new Date().toISOString(),
  }).eq('id', id).eq('is_draft', true)
  if (error) return { ok: false, error: error.message }
  revalidatePath('/dashboard/clients')
  revalidatePath('/dashboard/invoices')
  revalidatePath('/dashboard/tasks')
  return { ok: true }
}

// ─── Quick-create service ───────────────────────────────────────────────────────

export interface QuickServiceInput {
  name: string
  pricing_type?: string
  default_price?: number | null
  default_currency?: string
  description?: string
}

export async function quickCreateService(
  input: QuickServiceInput,
): Promise<ActionResult<{ service: any; pricingPending: boolean }>> {
  const guard = await requireAnyPermission([PERMS.SERVICES_CREATE, PERMS.SETTINGS_ACCESS])
  if (!guard.ok) return { ok: false, error: guard.error }

  const name = (input.name || '').trim()
  if (!name) return { ok: false, error: 'Service name is required.' }

  // Quiet: writing `services` must not make Next re-render the whole page
  // into this action's answer (see createQuietAdminClient). The modal's caller
  // adds the returned service to its own list.
  const admin = createQuietAdminClient()

  // Both reads at once; the new service goes at the end of the display order.
  const [pricing, { data: lastOrder }] = await Promise.all([
    requirePermission(PERMS.TASKS_VIEW_PRICING),
    admin.from('services').select('display_order').order('display_order', { ascending: false }).limit(1),
  ])
  const hasPricing = pricing.ok
  // Pending if the creator can't price, OR (even if they can) no price was set.
  const pricingPending = !hasPricing || input.default_price == null

  const display_order = ((lastOrder?.[0]?.display_order as number) || 0) + 1

  const { data, error } = await admin
    .from('services')
    .insert({
      name,
      pricing_type: input.pricing_type || 'fixed_per_creative',
      description: input.description?.trim() || null,
      default_price: hasPricing ? (input.default_price ?? null) : null,
      default_currency: input.default_currency || 'INR',
      display_order,
      is_active: true,
      pricing_pending: pricingPending,
    })
    .select()
    .single()
  if (error) return { ok: false, error: error.message }

  // No revalidatePath: it would re-render the page too (see quickCreateClient).
  return { ok: true, data: { service: data, pricingPending } }
}

// ─── Mark priced (clears the pending flag) ──────────────────────────────────────

export async function markClientPriced(id: string): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_VIEW_PRICING)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { error } = await admin.from('clients').update({ pricing_pending: false }).eq('id', id)
  if (error) return { ok: false, error: error.message }
  revalidatePath('/dashboard/tasks'); revalidatePath('/dashboard')
  return { ok: true }
}

export async function markServicePriced(id: string): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_VIEW_PRICING)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { error } = await admin.from('services').update({ pricing_pending: false }).eq('id', id)
  if (error) return { ok: false, error: error.message }
  revalidatePath('/dashboard/tasks'); revalidatePath('/dashboard')
  return { ok: true }
}

// ─── Title suggestions (autocomplete from past task titles) ──────────────────────

export async function getTitleSuggestions(
  query: string,
): Promise<ActionResult<{ suggestions: { title: string; count: number }[] }>> {
  // Any task creator can use suggestions.
  const guard = await requireAnyReadPermission([PERMS.TASKS_CREATE, PERMS.TASKS_EDIT, PERMS.TASKS_VIEW_ALL])
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  let q = admin
    .from('tasks')
    .select('title')
    .not('title', 'is', null)
    .is('deleted_at', null)
    .order('id', { ascending: false })
    .limit(400)
  const term = (query || '').trim()
  if (term) q = q.ilike('title', `%${term}%`)

  const { data, error } = await q
  if (error) return { ok: false, error: error.message }

  // Dedupe (case-insensitive) keeping the most-common spelling, rank by frequency.
  const freq = new Map<string, { title: string; count: number }>()
  for (const r of (data ?? []) as { title: string }[]) {
    const t = (r.title || '').trim()
    if (!t) continue
    const key = t.toLowerCase()
    const e = freq.get(key)
    if (e) e.count++
    else freq.set(key, { title: t, count: 1 })
  }
  const suggestions = Array.from(freq.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)

  return { ok: true, data: { suggestions } }
}

/**
 * Broad pool of recent distinct task titles — NOT filtered by the query — so the
 * client can fuzzy-match typos against real history ("weec end sle" → "Weekend
 * Sale"). Fetched once when the title field is first focused.
 */
export async function getRecentTitlePool(): Promise<ActionResult<{ titles: string[] }>> {
  const guard = await requireAnyReadPermission([PERMS.TASKS_CREATE, PERMS.TASKS_EDIT, PERMS.TASKS_VIEW_ALL])
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('tasks')
    .select('title')
    .not('title', 'is', null)
    .is('deleted_at', null)
    .order('id', { ascending: false })
    .limit(800)
  if (error) return { ok: false, error: error.message }

  const seen = new Set<string>()
  const titles: string[] = []
  for (const r of (data ?? []) as { title: string }[]) {
    const t = (r.title || '').trim()
    if (!t) continue
    const k = t.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    titles.push(t)
  }
  return { ok: true, data: { titles } }
}
