/**
 * Ownership engine — the IO shell around the pure core.
 *
 * Loads programs, rules and the money for a period; delegates every decision
 * to compute.ts; writes immutable award snapshots; totals them into payroll.
 *
 * THE CONTRIBUTION ENGINE IS UNTOUCHED. This reads task billing and the
 * profit engine's output; it never reads, writes or reweights
 * contribution_scores. Ownership is a second, independent earning stream.
 *
 * HISTORICAL PROTECTION: awards are never recomputed into a closed month.
 * Once a payroll is paid or a period is locked, `isMonthFinalized` blocks the
 * write and the stored snapshot stands — the same guard every other money
 * writer in the app funnels through.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { isMonthFinalized } from '@/lib/payroll/compute'
import { fetchAll } from '@/lib/supabase/server'
import { getPeriodProfit, monthBounds } from '@/lib/finance/profit'
import { fetchJournalLines } from '@/lib/finance/journal'
import { loadOrgGraph, resolveScope, matchesScope } from '@/lib/org/units'
import { computeAwards, resolveParticipants } from './compute'
import { loadEntryCounts } from './entry-count'
import { loadClientHandling, loadPlanned, loadActivities, loadReferrals, type PersonMeasure } from './work-measures'
import { monthsInPeriod, periodForBookingMonth, activeForPeriod } from './periods'
import type {
  BasisLine, OwnershipAward, OwnershipPeriod, OwnershipProgram, OwnershipRule, PeriodAggregates,
} from './types'

// Canonical money rounding — a local Math.round(n * 100) / 100 disagrees at
// the .xx5 midpoints (1.005 -> 1.00 instead of 1.01) and would drift from
// the finance engines. See currency.ts round2.
import { round2 as r2 } from '@/lib/calculations/currency'

// ── Loading ──────────────────────────────────────────────────────────────────

/** Pre-migration environments return empty lists, so every caller no-ops. */
export async function loadPrograms(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
): Promise<{ programs: OwnershipProgram[]; rules: OwnershipRule[] }> {
  try {
    const [p, r] = await Promise.all([
      admin.from('ownership_programs').select('*').order('created_at'),
      admin.from('ownership_rules').select('*').order('created_at'),
    ])
    if (p.error || r.error) return { programs: [], rules: [] }
    return {
      programs: (p.data || []).map(mapProgram),
      rules: (r.data || []).map(mapRule),
    }
  } catch {
    return { programs: [], rules: [] }
  }
}

function mapProgram(r: Record<string, unknown>): OwnershipProgram {
  return {
    id: r.id as string,
    name: r.name as string,
    programType: (r.program_type as string) ?? 'revenue_share',
    basis: r.basis as OwnershipProgram['basis'],
    periodType: (r.period_type as OwnershipProgram['periodType']) ?? 'monthly',
    scopeKind: (r.scope_kind as OwnershipProgram['scopeKind']) ?? 'company',
    scopeId: (r.scope_id as string) ?? null,
    // Absent before 20261110110000 — reads as "the whole client", as before.
    scopeServiceId: (r.scope_service_id as string) ?? null,
    periodStart: (r.period_start as string) ?? null,
    periodEnd: (r.period_end as string) ?? null,
    effectiveFrom: r.effective_from as string,
    effectiveTo: (r.effective_to as string) ?? null,
    isActive: r.is_active !== false,
    activityKinds: Array.isArray(r.activity_kinds) ? (r.activity_kinds as string[]) : [],
  }
}

function mapRule(r: Record<string, unknown>): OwnershipRule {
  return {
    id: r.id as string,
    programId: r.program_id as string,
    employeeId: (r.employee_id as string) ?? null,
    designationId: (r.designation_id as string) ?? null,
    employeeIds: Array.isArray(r.employee_ids) ? (r.employee_ids as string[]) : [],
    percent: r.percent == null ? null : Number(r.percent),
    fixedAmountInr: r.fixed_amount_inr == null ? null : Number(r.fixed_amount_inr),
    label: (r.label as string) ?? null,
    clientIds: Array.isArray(r.client_ids) ? (r.client_ids as string[]) : [],
    effectiveFrom: r.effective_from as string,
    effectiveTo: (r.effective_to as string) ?? null,
    isActive: r.is_active !== false,
  }
}

/** designationId → active employee ids. Powers designation-wide rules. */
export async function loadMembersByDesignation(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  try {
    const { data } = await admin
      .from('employees').select('id, designation_id')
      .eq('is_active', true).or('is_archived.is.null,is_archived.eq.false')
    for (const e of (data || []) as { id: string; designation_id: string | null }[]) {
      if (!e.designation_id) continue
      const list = out.get(e.designation_id) ?? []
      list.push(e.id)
      out.set(e.designation_id, list)
    }
  } catch { /* pre-migration or read failure — no designation rules fire */ }
  return out
}

// ── Money for a period, per program scope ────────────────────────────────────

/**
 * Scoped billing + collections + profit for one program's period.
 *
 * Billing uses the same task-window predicate as computeMonthlyCommissions, so
 * ownership and payroll always agree on which tasks belong to a period.
 * Profit comes from the ONE profit engine (frozen for locked months), which is
 * what keeps every consumer's profit figure identical by construction.
 */
export async function loadPeriodAggregates(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  program: OwnershipProgram,
  period: OwnershipPeriod,
  /** Participants, for a basis measured per person rather than program-wide. */
  employeeIds: string[] = [],
  /** clients_handled: each participant's chosen clients (from their rule). */
  clientsByEmployee: Record<string, string[]> = {},
): Promise<PeriodAggregates> {
  let billingInr = 0
  let collectedInr = 0
  let profitInr = 0
  let unitsByEmployee: Record<string, number> | undefined
  let amountByEmployee: Record<string, number> | undefined
  let itemsByEmployee: PeriodAggregates['itemsByEmployee']

  // Profit is company-wide by definition (enforced by a CHECK on the table).
  if (program.basis === 'profit') {
    const p = await getPeriodProfit(admin, monthsInPeriod(period))
    // A term the profit engine could not read is 0 there, which would pay a
    // share of a profit that is not the real one. Thrown, so the caller keeps
    // the stored awards (computeMonthlyOwnership returns null).
    if (p.incomplete?.length) {
      throw new Error(`[ownership] profit for the period could not be read in full (${p.incomplete.join(', ')})`)
    }
    profitInr = p.profitInr
  }

  // The measured amount is the SUM OF THE SAME LINES the composition view
  // shows. Deriving both from one loader is what stops a breakdown that
  // doesn't add up to the award it explains.
  if (program.basis === 'billing') {
    billingInr = sumLines(await loadBillingLines(admin, program, period, false))
  }
  if (program.basis === 'collected') {
    collectedInr = sumLines(await loadCollectedLines(admin, program, period))
  }

  // A count, not money — and measured per participant, so unlike every basis
  // above it needs to know who is taking part.
  if (program.basis === 'entries') {
    unitsByEmployee = (await loadEntryCounts(admin, period, employeeIds)).unitsByEmployee
    // The same rows, itemised, so a preview can show WHICH entries were counted.
    itemsByEmployee = itemsOf(await loadActivities(admin, period, employeeIds, ['cashbook_entry']))
  }

  // The other per-person bases: each person's count, money and items.
  const perPerson: Record<string, PersonMeasure> | null =
    program.basis === 'clients_handled' ? await loadClientHandling(admin, period, employeeIds, clientsByEmployee)
    : program.basis === 'planned' ? await loadPlanned(admin, period, employeeIds)
    : program.basis === 'activities' ? await loadActivities(admin, period, employeeIds, program.activityKinds ?? [])
    : program.basis === 'referrals' ? await loadReferrals(admin, period)
    : null
  if (perPerson) {
    unitsByEmployee = Object.fromEntries(Object.entries(perPerson).map(([k, v]) => [k, v.units]))
    amountByEmployee = Object.fromEntries(Object.entries(perPerson).map(([k, v]) => [k, v.amountInr]))
    itemsByEmployee = itemsOf(perPerson)
  }

  return {
    billingInr: r2(billingInr),
    collectedInr: r2(collectedInr),
    profitInr: r2(profitInr),
    unitsByEmployee,
    amountByEmployee,
    itemsByEmployee,
  }
}

/** Each participant's rule-chosen clients, for a clients_handled program. */
export const clientsOf = (participants: { employeeId: string; rule: OwnershipRule }[]) =>
  Object.fromEntries(participants.map(p => [p.employeeId, p.rule.clientIds ?? []]))

const itemsOf = (m: Record<string, PersonMeasure>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.items]))

const sumLines = (lines: BasisLine[]) => lines.reduce((s, l) => s + l.amountInr, 0)

/**
 * The lines a basis amount is made of, for showing WHERE an award came from.
 *
 * Returns the same rows `loadPeriodAggregates` sums, so a breakdown always
 * reconciles to the award. Empty for `profit` and `fixed`: profit is a
 * company-wide residual (billing − earnings − salaries − expenses) and a fixed
 * award measures nothing, so neither decomposes into a list of things.
 */
export async function loadPeriodComposition(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  program: OwnershipProgram,
  period: OwnershipPeriod,
): Promise<BasisLine[]> {
  // A breakdown on a report page: an unreadable period shows no lines rather
  // than failing the page. (The award path lets the same failure throw.)
  try {
    if (program.basis === 'billing') return await loadBillingLines(admin, program, period, true)
    if (program.basis === 'collected') return await loadCollectedLines(admin, program, period)
  } catch (e) {
    console.error('[ownership] composition read failed:', e)
  }
  return []
}

/**
 * Tasks inside a billing program's scope for the period.
 *
 * `detail` controls only the SELECT: the hot path (every award, every month)
 * asks for the three columns it needs to sum, while the composition view asks
 * for the identifying columns too. The scope predicate below is shared, so the
 * two can never disagree about which tasks belong to the program.
 */
async function loadBillingLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  program: OwnershipProgram,
  period: OwnershipPeriod,
  detail: boolean,
): Promise<BasisLine[]> {
  // service_id → category, so a category- or unit-scoped program can filter
  // on the discipline a task belongs to.
  const svcCat = new Map<string, string | null>()
  try {
    const { data } = await admin.from('services').select('id, category_id')
    for (const s of (data || []) as { id: string; category_id: string | null }[]) {
      svcCat.set(s.id, s.category_id)
    }
  } catch { /* leave unmapped — category scoping then matches nothing */ }

  let unitScope: ReturnType<typeof resolveScope> | null = null
  if (program.scopeKind === 'org_unit' && program.scopeId) {
    const { units, scopes } = await loadOrgGraph(admin)
    unitScope = resolveScope(units, scopes, program.scopeId)
  }

  // Typed as `string` rather than a literal so the client's select parser
  // treats the two shapes as one dynamic query instead of failing to reconcile
  // the ternary's branches.
  const select: string = detail
    ? 'id, task_number, title, task_date, billing_amount_inr, client_id, service_id'
    : 'billing_amount_inr, client_id, service_id'

  // Paged, in a stable order: a period can hold more than PostgREST's
  // 1,000-row cap (a quarter or a year easily does), and a capped read would
  // under-measure the billing an award is a percentage of.
  //
  // A failed read THROWS. It used to leave the list empty, which measured the
  // period as zero billing — and persistAwardsForMonth would then replace real
  // awards with zero ones. Thrown, the stored awards stand.
  const { data, error } = await fetchAll(
    admin
      .from('tasks')
      .select(select)
      .gte('task_date', period.start)
      .lte('task_date', period.end)
      .is('deleted_at', null)
      .order('id'),
  )
  if (error) throw new Error(`[ownership] could not read the period's tasks: ${error.message ?? 'unknown error'}`)

  const out: BasisLine[] = []
  for (const t of (data || []) as unknown as Record<string, unknown>[]) {
    const clientId = (t.client_id as string) ?? null
    const serviceId = (t.service_id as string) ?? null
    const categoryId = serviceId ? svcCat.get(serviceId) ?? null : null
    let include = false
    switch (program.scopeKind) {
      case 'company':          include = true; break
      case 'client':           include = inClientScope(program, clientId, serviceId); break
      case 'service':          include = serviceId === program.scopeId; break
      case 'service_category': include = categoryId === program.scopeId; break
      case 'org_unit':
        include = unitScope
          ? matchesScope(unitScope, { clientId, serviceId, serviceCategoryId: categoryId })
          : false     // unresolvable unit owns nothing — never everything
        break
    }
    if (!include) continue
    out.push({
      clientId,
      taskId: (t.id as string) ?? null,
      taskNumber: t.task_number == null ? null : Number(t.task_number),
      title: (t.title as string) ?? null,
      serviceId,
      date: (t.task_date as string) ?? period.start,
      amountInr: Number(t.billing_amount_inr || 0),
    })
  }
  return out
}

/**
 * Does a task belong to a client-scoped program?
 *
 * The client must match; and when the program is narrowed to one service of
 * that client, the task's service must match too. A task with no service never
 * matches a narrowed program — it cannot be "that service".
 */
export function inClientScope(
  program: Pick<OwnershipProgram, 'scopeId' | 'scopeServiceId'>,
  clientId: string | null,
  serviceId: string | null,
): boolean {
  if (clientId !== program.scopeId) return false
  return !program.scopeServiceId || serviceId === program.scopeServiceId
}

/** Revenue actually received inside a collected program's scope. */
async function loadCollectedLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  program: OwnershipProgram,
  period: OwnershipPeriod,
): Promise<BasisLine[]> {
  const out: BasisLine[] = []
  // Cash actually received. Entries carry a client but no service dimension,
  // which is why the table CHECK forbids service scopes on this basis.
  //
  // fetchJournalLines throws on a failed read, and that is left to propagate
  // for the same reason as loadBillingLines: an unreadable period is not a
  // period that collected nothing.
  const lines = await fetchJournalLines(admin, { from: period.start, to: period.end })
  let clientFilter: Set<string> | null = null
  if (program.scopeKind === 'client' && program.scopeId) clientFilter = new Set([program.scopeId])
  if (program.scopeKind === 'org_unit' && program.scopeId) {
    const { units, scopes } = await loadOrgGraph(admin)
    clientFilter = resolveScope(units, scopes, program.scopeId).clientIds
  }
  for (const l of lines) {
    if (l.section !== 'revenue' || l.amountInr <= 0) continue
    if (clientFilter && (!l.clientId || !clientFilter.has(l.clientId))) continue
    out.push({
      clientId: l.clientId ?? null,
      taskId: null, taskNumber: null, title: l.description ?? null, serviceId: null,
      date: l.date,
      amountInr: l.amountInr,
    })
  }
  return out
}

// ── Computing + persisting ───────────────────────────────────────────────────

/** Every award that should exist for a payroll month, across all programs. */
export async function computeAwardsForMonth(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  month: number,
  year: number,
): Promise<OwnershipAward[]> {
  const { programs, rules } = await loadPrograms(admin)
  if (programs.length === 0) return []
  const membersByDesignation = await loadMembersByDesignation(admin)

  // Exactly one program pays referrals: the oldest active one. A second would
  // pay every referred job twice, and nothing in the form stops a copy being
  // made — so the engine refuses to rather than trusting it never happens.
  const referralProgramId = programs.find(p => p.isActive && p.basis === 'referrals')?.id ?? null

  const out: OwnershipAward[] = []
  for (const program of programs) {
    if (!program.isActive) continue
    if (program.basis === 'referrals' && program.id !== referralProgramId) continue
    const period = periodForBookingMonth(
      program.periodType, month, year,
      { start: program.periodStart, end: program.periodEnd },
    )
    if (!period) continue                                        // does not pay this month
    if (!activeForPeriod(program.effectiveFrom, program.effectiveTo, period)) continue

    const live = rules.filter(r =>
      r.programId === program.id && activeForPeriod(r.effectiveFrom, r.effectiveTo, period))

    // Referrals: the JOBS say who is paid. Everyone named on a job dated in
    // the period takes part, each under the program's rule — which exists
    // only because an award row must reference one (see the migration).
    if (program.basis === 'referrals') {
      const rule = live.find(r => r.isActive)
      if (!rule) continue
      const agg = await loadPeriodAggregates(admin, program, period)
      const referrers = Object.keys(agg.amountByEmployee ?? {})
      if (referrers.length === 0) continue
      out.push(...computeAwards(program, referrers.map(employeeId => ({ employeeId, rule })), agg, period))
      continue
    }

    const participants = resolveParticipants(live, membersByDesignation)
    if (participants.length === 0) continue

    const agg = await loadPeriodAggregates(
      admin, program, period, participants.map(p => p.employeeId), clientsOf(participants))
    out.push(...computeAwards(program, participants, agg, period))
  }
  return out
}

/**
 * Persist a month's awards.
 *
 * HISTORICAL EARNINGS PROTECTION: a finalized month keeps the awards it was
 * paid with. Recomputing into closed books would rewrite issued payslips —
 * the same rule every money writer here obeys, checked before any write.
 */
export async function persistAwardsForMonth(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  month: number,
  year: number,
): Promise<{ persisted: number; skipped?: 'finalized' }> {
  if (await isMonthFinalized(admin, month, year)) {
    return { persisted: 0, skipped: 'finalized' }
  }

  const awards = await computeAwardsForMonth(admin, month, year)

  // Programs/rules can be deleted or deactivated between runs; clearing this
  // month's rows first means a removed rule stops paying instead of lingering.
  await admin.from('ownership_awards')
    .delete().eq('booked_month', month).eq('booked_year', year)
  if (awards.length === 0) return { persisted: 0 }

  const rows = awards.map(a => ({
    program_id: a.programId,
    rule_id: a.ruleId,
    employee_id: a.employeeId,
    period_start: a.period.start,
    period_end: a.period.end,
    basis: a.basis,
    basis_amount_inr: a.basisAmountInr,
    percent: a.percent,
    fixed_amount_inr: a.fixedAmountInr,
    earned_inr: a.earnedInr,
    booked_month: a.period.bookedMonth,
    booked_year: a.period.bookedYear,
    breakdown: a.breakdown,
  }))
  const { error } = await admin.from('ownership_awards')
    .upsert(rows, { onConflict: 'program_id,rule_id,employee_id,period_start' })
  return { persisted: error ? 0 : rows.length }
}

/**
 * Ownership total per employee for a payroll month.
 *
 * Recomputes and stores first (a no-op on a closed month), then reads the
 * snapshots back — so a finalized month returns exactly the frozen figures its
 * payslips were issued with.
 *
 * Returns null on failure so callers can tell "computed as zero" from "could
 * not compute" and leave stored values alone rather than zeroing real pay.
 */
export async function computeMonthlyOwnership(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  month: number,
  year: number,
): Promise<Record<string, number> | null> {
  try {
    await persistAwardsForMonth(admin, month, year)
    const { data, error } = await admin
      .from('ownership_awards')
      .select('employee_id, earned_inr')
      .eq('booked_month', month).eq('booked_year', year)
    if (error) {
      // A missing table is "feature not installed", not a failure.
      return /does not exist|PGRST205/i.test(error.message || '') ? {} : null
    }
    const out: Record<string, number> = {}
    for (const a of (data || []) as { employee_id: string; earned_inr: number | null }[]) {
      out[a.employee_id] = r2((out[a.employee_id] || 0) + Number(a.earned_inr || 0))
    }
    return out
  } catch {
    return null
  }
}

/** Awards behind a payslip, for the itemised breakdown. */
export async function loadAwardsForPayslip(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  employeeId: string,
  month: number,
  year: number,
): Promise<{ programName: string; label: string | null; basis: string; basisAmountInr: number; percent: number | null; fixedAmountInr: number | null; earnedInr: number }[]> {
  try {
    const { data, error } = await admin
      .from('ownership_awards')
      .select('basis, basis_amount_inr, percent, fixed_amount_inr, earned_inr, breakdown, program:ownership_programs(name)')
      .eq('employee_id', employeeId).eq('booked_month', month).eq('booked_year', year)
    if (error) return []
    return (data || []).map((r: Record<string, unknown>) => ({
      programName: (r.program as { name?: string } | null)?.name
        ?? String((r.breakdown as Record<string, unknown>)?.programName ?? 'Ownership reward'),
      label: ((r.breakdown as Record<string, unknown>)?.ruleLabel as string) ?? null,
      basis: r.basis as string,
      basisAmountInr: Number(r.basis_amount_inr || 0),
      percent: r.percent == null ? null : Number(r.percent),
      // The RATE. On a per-unit basis this is ₹ per unit, and without it the
      // payslip can only show a count with no price beside it.
      fixedAmountInr: r.fixed_amount_inr == null ? null : Number(r.fixed_amount_inr),
      earnedInr: Number(r.earned_inr || 0),
    }))
  } catch {
    return []
  }
}

export { monthBounds }

/**
 * After the month's awards are recomputed, bring that month's PENDING
 * payslips in line: ownership = the awards, net recomputed. Paid payslips are
 * never touched. Without this, "Run now" left a pending payslip holding the
 * old figure and Mark Paid paid it (Aug 2026: ₹2,085 against a ₹1,406 award).
 */
export async function syncPendingPayrollOwnership(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  month: number,
  year: number,
): Promise<{ updated: number }> {
  const byEmployee = await computeMonthlyOwnership(admin, month, year)
  if (!byEmployee) return { updated: 0 }               // could not compute — leave payslips alone
  const { data } = await admin.from('payroll')
    .select('id, employee_id, base_salary, commission_earned, bonus, adjustment_earned, ownership_earned, advances_deducted, other_deductions')
    .eq('month', month).eq('year', year).eq('status', 'pending')
  let updated = 0
  for (const r of (data || []) as Record<string, number | string | null>[]) {
    const ownership = Math.round(byEmployee[r.employee_id as string] || 0)
    if (Math.round(Number(r.ownership_earned) || 0) === ownership) continue
    const n = (k: string) => Number(r[k]) || 0
    const net = Math.max(0, n('base_salary') + n('commission_earned') + n('bonus') + n('adjustment_earned') + ownership
      - n('advances_deducted') - n('other_deductions'))
    const { error } = await admin.from('payroll').update({ ownership_earned: ownership, net_salary: net }).eq('id', r.id as string)
    if (!error) updated++
  }
  return { updated }
}
