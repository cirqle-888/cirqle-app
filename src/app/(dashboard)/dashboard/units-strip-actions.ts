'use server'

/**
 * The dashboard's Units box for another period. Admin only, read only: the
 * same figures the dashboard streams for this month, for the months the date
 * filter picked. Nothing is written and nothing is logged.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { requireAdminRead } from '@/lib/permissions/check'
import { loadUnitsStrip, type UnitsStrip } from '@/lib/units/dashboard-strip'
import { cleanMonthRuns } from '@/lib/units/strip-months'

type Result = { ok: true; data: UnitsStrip | null } | { ok: false; error: string }

/** `runs` null = all time; otherwise runs of YYYY-MM months (checked here). */
export async function unitsStripFor(runs: unknown): Promise<Result> {
  const g = await requireAdminRead()
  if (!g.ok) return { ok: false, error: g.error }
  let clean = null
  if (runs !== null) {
    clean = cleanMonthRuns(runs)
    if (!clean) return { ok: false, error: 'Pick a shorter period (up to five years).' }
  }
  try {
    return { ok: true, data: await loadUnitsStrip(createAdminClient(), clean) }
  } catch (e) {
    console.error('[dashboard] units strip:', e instanceof Error ? e.message : e)
    return { ok: false, error: 'Could not load the units for this period. Try again.' }
  }
}
