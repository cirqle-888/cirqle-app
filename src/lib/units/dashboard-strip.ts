import 'server-only'

/**
 * "Units" — the Admin dashboard's line of Cirqle's units: each unit's income
 * and result in the months picked (this month to begin with), and income that
 * landed in no unit.
 * Units that start later show their figures as a preview (as Cirqle HQ does).
 * Small and serialisable: it is streamed to the dashboard.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { round2 } from '@/lib/calculations/currency'
import { UNIT_KIND_LABEL } from './engine'
import { isInstalled, loadShares } from './load'
import { monthRunsLabel, type MonthRun } from './strip-months'

export interface UnitStripItem {
  slug: string
  name: string
  color: string | null
  kind: string
  incomeInr: number
  resultInr: number
  /** "December 2026" when the unit has not started yet — figures are a preview. */
  startsLabel: string | null
}

export interface UnitsStrip {
  /** The months shown, in words: "January 2027", "Oct – Dec 2026", "All time". */
  monthLabel: string
  units: UnitStripItem[]
  /** Collected in those months on invoices that belong to no unit. */
  noUnitIncomeInr: number
}

const label = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/**
 * `runs` = the months to add up (see strip-months): one run for a month or a
 * stretch of months, several when months in between are left out. null = all
 * time, from the earliest unit start to this month.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadUnitsStrip(admin: SupabaseClient<any, any, any>, runs: MonthRun[] | null): Promise<UnitsStrip | null> {
  // Asked for beside the "is it installed" probe rather than after it. On a
  // database without the units tables the read fails and is never looked at.
  const ranges: ({ fromMonth: string; toMonth: string } | Record<string, never>)[] =
    runs && runs.length ? runs.map(r => ({ fromMonth: r.from, toMonth: r.to })) : [{}]
  const sharesReady = Promise.all(ranges.map(r => loadShares(admin, { ...r, ignoreStart: true })))
  sharesReady.catch(() => undefined)
  if (!(await isInstalled(admin))) return null
  const all = await sharesReady
  const lastMonth = runs && runs.length ? runs[runs.length - 1].to : null

  // ignoreStart moves each ledger's start to the first month read; the real
  // start is on the unit as loaded.
  const byId = new Map<string, UnitStripItem & { order: number }>()
  let noUnit = 0
  for (const shares of all) {
    const startOf = new Map(shares.departments.map(d => [d.id, d.startsOn.slice(0, 7)]))
    const until = lastMonth ?? shares.result.general[shares.result.general.length - 1]?.month ?? ''
    shares.result.ledgers.forEach((l, i) => {
      const d = l.department
      if (!d.isActive) return
      const start = startOf.get(d.id) ?? d.startsOn.slice(0, 7)
      const income = l.months.reduce((t, m) => t + m.incomeInr + m.otherIncomeInr, 0)
      const result = l.months.reduce((t, m) => t + m.resultInr, 0)
      const cur = byId.get(d.id)
      if (cur) { cur.incomeInr += income; cur.resultInr += result; return }
      byId.set(d.id, {
        slug: d.slug, name: d.name, color: d.color, kind: UNIT_KIND_LABEL[d.kind].one,
        incomeInr: income, resultInr: result,
        startsLabel: until && start > until ? label(start) : null,
        order: i,
      })
    })
    noUnit += shares.result.unassignedIncome.reduce((t, r) => t + r.collectedInr, 0)
  }
  const units = [...byId.values()].sort((a, b) => a.order - b.order)
    .map((u): UnitStripItem => ({
      slug: u.slug, name: u.name, color: u.color, kind: u.kind, startsLabel: u.startsLabel,
      incomeInr: round2(u.incomeInr), resultInr: round2(u.resultInr),
    }))
  if (!units.length) return null
  return { monthLabel: monthRunsLabel(runs), units, noUnitIncomeInr: round2(noUnit) }
}
