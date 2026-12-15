import { createAdminClient } from '@/lib/supabase/admin'
import { isHeld, isHoldRow, isReleaseRow } from '@/lib/payroll/holds'
import { pickAdjustmentTarget } from '@/lib/payroll/adjustment-target'
import { fetchAll, fetchAllIn } from '@/lib/supabase/server'
import { getQualityBand } from '@/lib/calculations/commission'
import { round2 } from '@/lib/calculations/currency'
import type { PayslipData, PayslipBand, PayslipTask, PayslipMonthEarning } from './types'
import { loadAwardsForPayslip } from '@/lib/ownership/engine'
import { getCompanySettings } from '@/lib/settings/company-settings'
import { loadDocumentLogo, DOCUMENT_LOGO_PATH } from '@/lib/branding/company-logo'

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December']
const MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

const BAND_LABELS: Record<string, string> = {
  '100':   'Perfect (100%)',
  '76-99': 'Excellent (76–99%)',
  '51-75': 'Good (51–75%)',
  '26-50': 'Fair (26–50%)',
  '0-25':  'Low (0–25%)',
}
const BAND_ORDER: PayslipBand['band'][] = ['100', '76-99', '51-75', '26-50', '0-25']

/**
 * The payslip logo as an absolute link on our own app. The stored `logo_url`
 * was used directly before; it pointed at a website build file that no longer
 * exists, so the preview and the email showed a broken image and the PDF fell
 * back to text. An email needs a full address, hence the app origin.
 */
function documentLogoUrl(): string {
  const origin = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.cirqle.work').trim().replace(/\/+$/, '')
  return origin + DOCUMENT_LOGO_PATH
}

// Used only for a field left empty in Settings → Company.
const COMPANY_DEFAULTS = {
  name:    'Cirqle Works',
  email:   'team@cirqle.work',
  website: 'www.cirqle.work',
  phone:   '+91 81295 34377',
}

/**
 * The company details printed on a payslip, from Settings → Company. The
 * footer used to show hard-coded values, so a changed phone number never
 * reached a payslip. A website is shown without "https://".
 */
export function companyFromSettings(settings: Record<string, string>) {
  const pick = (key: string, fallback: string) => (settings[key] ?? '').trim() || fallback
  return {
    name:    pick('company_name', COMPANY_DEFAULTS.name),
    email:   pick('company_email', COMPANY_DEFAULTS.email),
    website: pick('company_website', COMPANY_DEFAULTS.website).replace(/^https?:\/\//i, '').replace(/\/$/, ''),
    phone:   pick('company_phone', COMPANY_DEFAULTS.phone),
  }
}

function monthKey(y: number, m: number) { return `${y}-${String(m).padStart(2, '0')}` }

/**
 * Build a complete payslip dataset for one employee + month.
 *
 * Earnings are read from the SAME stored `contribution_scores.earnings_inr`
 * that payroll sums, and task-linked scores are bucketed by their task's month
 * (deleted tasks excluded) — exactly mirroring recalculatePayrollForMonth — so
 * the payslip's figures always agree with the Payroll page.
 */
export async function buildPayslipData(
  employeeId: string,
  month: number,
  year: number,
): Promise<{ ok: true; data: PayslipData } | { ok: false; error: string }> {
  const admin = createAdminClient()

  // ── Employee (+ designation name) ──────────────────────────────────────────
  const { data: emp, error: empErr } = await admin
    .from('employees')
    .select('id, cqid, name, email, role, performance_rating, salary_type, designation:designations(name)')
    .eq('id', employeeId)
    .single()
  if (empErr || !emp) return { ok: false, error: empErr?.message || 'Employee not found' }

  // ── Payroll record for the period ──────────────────────────────────────────
  const { data: pay } = await admin
    .from('payroll')
    .select('base_salary, commission_earned, bonus, adjustment_earned, ownership_earned, advances_deducted, other_deductions, net_salary, status, paid_date, payslip_number')
    .eq('employee_id', employeeId)
    .eq('month', month)
    .eq('year', year)
    .maybeSingle()

  // Which closed months the adjustments on this payslip came from. Settled
  // rows carry the paying period; unsettled ones are what a pending payslip
  // will pay. Best-effort: the line simply shows a total if this read fails.
  const adjustmentSources: { month: number; year: number; amountInr: number }[] = []
  try {
    // Unsettled rows belong only to the ONE pending payslip that carries them
    // (pickAdjustmentTarget) — not to a paid month or another pending one.
    const { data: slips } = await admin.from('payroll').select('month, year, status').eq('employee_id', employeeId)
    const target = pickAdjustmentTarget((slips ?? []) as { month: number; year: number; status: string }[])
    const carriesOpen = !!target && target.month === month && target.year === year
    const { data: adj } = await admin
      .from('payroll_adjustments')
      .select('source_month, source_year, amount_inr, settled_month, settled_year, settled_at, reason, breakdown')
      .eq('employee_id', employeeId)
    for (const a of (adj || []) as Record<string, unknown>[]) {
      // The halves of a hold are in the payslip's adjustment total but are not a
      // month being corrected, so they stay out of the "Adjustment (Oct 2026)" label.
      if (isHeld(a) || isHoldRow(a) || isReleaseRow(a)) continue
      const settled = a.settled_at != null
      const belongsHere = settled
        ? Number(a.settled_month) === month && Number(a.settled_year) === year
        : carriesOpen
      if (!belongsHere) continue
      adjustmentSources.push({
        month: Number(a.source_month),
        year: Number(a.source_year),
        amountInr: Number(a.amount_inr || 0),
      })
    }
  } catch { /* pre-migration — no adjustments to show */ }

  // Per-program ownership breakdown. Best-effort: the payslip falls back to a
  // single total if this read fails.
  const ownershipAwards = await loadAwardsForPayslip(admin, employeeId, month, year)
    .catch(() => [] as Awaited<ReturnType<typeof loadAwardsForPayslip>>)

  // ── 6-month window [start, end) ────────────────────────────────────────────
  // Months: (m-5) … m. Build the list first so empty months still show.
  const sixMonths: { month: number; year: number }[] = []
  for (let i = 5; i >= 0; i--) {
    const d = new Date(year, month - 1 - i, 1)
    sixMonths.push({ month: d.getMonth() + 1, year: d.getFullYear() })
  }
  const windowStartDate = new Date(year, month - 6, 1)
  const windowStart = `${windowStartDate.getFullYear()}-${String(windowStartDate.getMonth() + 1).padStart(2, '0')}-01`
  const windowEndDate = new Date(year, month, 1) // first day AFTER the target month
  const windowEnd = `${windowEndDate.getFullYear()}-${String(windowEndDate.getMonth() + 1).padStart(2, '0')}-01`

  // ── Non-deleted tasks in the window → id → {date,title,client,monthKey} ─────
  // Paged in a stable order: six months of company-wide tasks is well past
  // PostgREST's 1,000-row cap, and a task missing here drops its earnings
  // from the payslip. A failed read fails the payslip rather than printing a
  // short one.
  const { data: winTasks, error: winTasksErr } = await fetchAll(
    admin
      .from('tasks')
      .select('id, task_date, title, client:clients(name)')
      .gte('task_date', windowStart)
      .lt('task_date', windowEnd)
      .is('deleted_at', null)
      .order('id'),
  )
  if (winTasksErr) return { ok: false, error: winTasksErr.message || 'Could not read tasks for the payslip' }

  const taskInfo = new Map<string, { date: string; title: string; client: string; key: string }>()
  for (const t of (winTasks ?? []) as any[]) {
    const date = (t.task_date || '').slice(0, 10)
    taskInfo.set(t.id, {
      date,
      title: t.title || 'Untitled task',
      client: t.client?.name || '—',
      key: date.slice(0, 7), // YYYY-MM
    })
  }

  // ── Employee scores on those tasks (chunked + paged) ───────────────────────
  type ScoreRow = { task_id: string | null; score_percentage: number; earnings_inr: number; calculated_at: string }
  const { data: taskScoreRows, error: taskScoresErr } = await fetchAllIn(
    ids => admin
      .from('contribution_scores')
      .select('task_id, score_percentage, earnings_inr, calculated_at')
      .eq('employee_id', employeeId)
      .in('task_id', ids)
      .order('id'),
    Array.from(taskInfo.keys()),
  )
  if (taskScoresErr) return { ok: false, error: taskScoresErr.message || 'Could not read earnings for the payslip' }
  const taskScores = taskScoreRows as ScoreRow[]

  // ── Orphan scores (no task_id, earnings-only imports) by calculated_at ──────
  const { data: orphanData, error: orphanErr } = await admin
    .from('contribution_scores')
    .select('task_id, score_percentage, earnings_inr, calculated_at')
    .eq('employee_id', employeeId)
    .is('task_id', null)
    .gte('calculated_at', windowStart)
    .lt('calculated_at', windowEnd)
  if (orphanErr) return { ok: false, error: orphanErr.message || 'Could not read earnings for the payslip' }
  const orphanScores = (orphanData ?? []) as ScoreRow[]

  // ── Bucket earnings per month ──────────────────────────────────────────────
  const earnByMonth: Record<string, number> = {}
  const addEarn = (key: string, amt: number) => { earnByMonth[key] = (earnByMonth[key] || 0) + (amt || 0) }

  for (const s of taskScores) {
    const info = s.task_id ? taskInfo.get(s.task_id) : undefined
    if (!info) continue // task deleted or outside window
    addEarn(info.key, s.earnings_inr)
  }
  for (const s of orphanScores) {
    addEarn((s.calculated_at || '').slice(0, 7), s.earnings_inr)
  }

  // The trend shows what each month finally EARNED (the payslip's net) — not
  // just contribution earnings, which disagreed with the payslip (₹231
  // against ₹420) and gave away the split. A month without a payroll record
  // falls back to its contribution earnings. Whole rupees.
  // Each bar is what that month finally paid: the payslip's net. This month
  // is this payslip's own net, so the trend ends on the figure above it.
  type PayRow = { month: number; year: number; net_salary: number | null }
  const payByMonth = new Map<string, number>()
  try {
    const { data: payRows } = await admin.from('payroll')
      .select('month, year, net_salary')
      .eq('employee_id', employeeId)
      .in('year', [...new Set(sixMonths.map(x => x.year))])
    for (const r of (payRows ?? []) as PayRow[]) payByMonth.set(monthKey(r.year, r.month), Number(r.net_salary) || 0)
  } catch { /* fall back to contribution earnings for every month */ }
  if (pay) payByMonth.set(monthKey(year, month), Number(pay.net_salary) || 0)

  const sixMonthEarnings: PayslipMonthEarning[] = sixMonths.map(({ month: m, year: y }) => ({
    month: m,
    year: y,
    label: `${MONTHS_SHORT[m - 1]} ${y}`,
    shortLabel: MONTHS_SHORT[m - 1],
    earnings: Math.round(payByMonth.get(monthKey(y, m)) ?? earnByMonth[monthKey(y, m)] ?? 0),
  }))
  const sixMonthTotal = sixMonthEarnings.reduce((s, x) => s + x.earnings, 0)

  // ── This-month detail: tasks, ranges, attendance ───────────────────────────
  const thisKey = monthKey(year, month)
  const monthTasks: PayslipTask[] = []
  const workedDates = new Set<string>()
  const bandAgg: Record<string, { count: number; earnings: number }> = {}
  for (const b of BAND_ORDER) bandAgg[b] = { count: 0, earnings: 0 }

  for (const s of taskScores) {
    const info = s.task_id ? taskInfo.get(s.task_id) : undefined
    if (!info || info.key !== thisKey) continue
    monthTasks.push({
      date: info.date,
      title: info.title,
      client: info.client,
      scorePct: s.score_percentage || 0,
      earnings: Math.round((s.earnings_inr || 0) * 100) / 100,
    })
    workedDates.add(info.date)
    const band = getQualityBand(s.score_percentage || 0)
    bandAgg[band].count++
    bandAgg[band].earnings += s.earnings_inr || 0
  }
  // Orphan (no task) earnings still count toward this month's totals/ranges.
  for (const s of orphanScores) {
    if ((s.calculated_at || '').slice(0, 7) !== thisKey) continue
    const band = getQualityBand(s.score_percentage || 0)
    bandAgg[band].count++
    bandAgg[band].earnings += s.earnings_inr || 0
  }

  monthTasks.sort((a, b) => a.date.localeCompare(b.date))

  const contributionRanges: PayslipBand[] = BAND_ORDER
    .map(band => ({
      band,
      label: BAND_LABELS[band],
      count: bandAgg[band].count,
      earnings: round2(bandAgg[band].earnings),
    }))
    .filter(b => b.count > 0)

  const monthEarnings = Math.round(
    Object.values(bandAgg).reduce((s, b) => s + b.earnings, 0) * 100,
  ) / 100

  const data: PayslipData = {
    employee: {
      id: emp.id,
      cqid: emp.cqid,
      name: emp.name || emp.cqid,
      email: emp.email || '',
      designation: (emp as any).designation?.name || null,
      role: emp.role,
    },
    period: { month, year, monthName: MONTHS[month - 1], label: `${MONTHS[month - 1]} ${year}` },
    payslipNumber: pay?.payslip_number || null,
    generatedAt: new Date().toISOString(),
    salary: {
      salaryType:       emp.salary_type || 'pure_commission',
      baseSalary:       pay?.base_salary || 0,
      commission:       pay?.commission_earned || 0,
      bonus:            pay?.bonus || 0,
      adjustment:       (pay as { adjustment_earned?: number } | null)?.adjustment_earned || 0,
      adjustmentSources,
      ownership:        (pay as { ownership_earned?: number } | null)?.ownership_earned || 0,
      ownershipAwards,
      advancesDeducted: pay?.advances_deducted || 0,
      otherDeductions:  pay?.other_deductions || 0,
      netSalary:        pay?.net_salary || 0,
      status:           pay?.status || 'pending',
      paidDate:         pay?.paid_date || null,
    },
    performance: { rating: emp.performance_rating ?? 100 },
    attendance: {
      workedDays: workedDates.size,
      daysInMonth: new Date(year, month, 0).getDate(),
    },
    contributionRanges,
    monthTasks,
    sixMonthEarnings,
    totals: {
      monthEarnings,
      monthTaskCount: monthTasks.length,
      sixMonthTotal: Math.round(sixMonthTotal),
    },
    company: {
      ...companyFromSettings(await getCompanySettings()),
      // Only when a logo really loads: a dead link in Settings must give the
      // company name in text, not a broken image in the employee's inbox.
      logoUrl: (await loadDocumentLogo().catch(() => null)) ? documentLogoUrl() : null,
    },
  }

  return { ok: true, data }
}
