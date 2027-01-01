'use server'

/** The Profit & Loss report for another period. Admin only, read only. */

import { createAdminClient } from '@/lib/supabase/admin'
import { requireAdminRead } from '@/lib/permissions/check'
import { loadUnitReport, type LoadedReport } from '@/lib/units/report-load'
import { cleanMonthRuns } from '@/lib/units/strip-months'

type Result = { ok: true; data: LoadedReport } | { ok: false; error: string }

/** `runs` null = everything since the report began; otherwise runs of YYYY-MM months (checked here). */
export async function unitReportFor(runs: unknown): Promise<Result> {
  const g = await requireAdminRead()
  if (!g.ok) return { ok: false, error: g.error }
  let clean = null
  if (runs !== null) {
    clean = cleanMonthRuns(runs)
    if (!clean) return { ok: false, error: 'Pick a shorter period (up to five years).' }
  }
  try {
    const data = await loadUnitReport(createAdminClient(), clean)
    if (!data) return { ok: false, error: 'The report starts on 1 December 2026. Pick a later period.' }
    return { ok: true, data }
  } catch (e) {
    console.error('[units] report:', e instanceof Error ? e.message : e)
    return { ok: false, error: 'Could not load the report. Try again.' }
  }
}
