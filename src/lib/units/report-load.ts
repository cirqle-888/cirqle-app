import 'server-only'

/** Read what the Profit & Loss report needs (lib/units/report) for some months. */

import type { SupabaseClient } from '@supabase/supabase-js'
import { monthStartISO } from '@/lib/utils/local-date'
import { loadAllocation } from './allocate-load'
import { buildUnitReport, clipRuns, type UnitReport } from './report'
import { monthRunsLabel, type MonthRun } from './strip-months'

export interface LoadedReport {
  /** "Dec 2026 – Jan 2027" */
  periodLabel: string
  /** When the figures were read (ISO instant). */
  readAt: string
  report: UnitReport
}

/** `runs` null = from the start of the report to this month. null back = nothing in the period. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadUnitReport(admin: SupabaseClient<any, any, any>, runs: MonthRun[] | null): Promise<LoadedReport | null> {
  const clipped = clipRuns(runs, monthStartISO(0).slice(0, 7))
  if (!clipped.length) return null
  const all = await Promise.all(clipped.map(r => loadAllocation(admin, r.from, { toMonth: r.to, ignoreStart: false })))
  return {
    periodLabel: monthRunsLabel(clipped),
    readAt: new Date().toISOString(),
    report: buildUnitReport(all.map(d => ({
      ledgers: d.shares.result.ledgers,
      general: d.shares.result.general,
      rows: d.rows,
      noUnitRevenueInr: d.shares.result.unassignedIncome.reduce((t, r) => t + r.collectedInr, 0),
    }))),
  }
}
