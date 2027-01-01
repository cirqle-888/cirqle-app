'use server'

/** The Closing Report for another month. Admin only, read only. */

import { createAdminClient } from '@/lib/supabase/admin'
import { requireAdminRead } from '@/lib/permissions/check'
import { closingMonths, loadClosing, type LoadedClosing } from '@/lib/units/closing-load'

type Result = { ok: true; data: LoadedClosing } | { ok: false; error: string }

export async function closingFor(month: unknown): Promise<Result> {
  const g = await requireAdminRead()
  if (!g.ok) return { ok: false, error: g.error }
  if (typeof month !== 'string' || !closingMonths().includes(month)) return { ok: false, error: 'Pick a month from December 2026 to this month.' }
  try {
    return { ok: true, data: await loadClosing(createAdminClient(), month) }
  } catch (e) {
    console.error('[units] closing:', e instanceof Error ? e.message : e)
    return { ok: false, error: 'Could not load the report. Try again.' }
  }
}
