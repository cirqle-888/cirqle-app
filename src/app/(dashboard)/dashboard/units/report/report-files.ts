/**
 * The Profit & Loss report as a file to send: a PDF (A4, real text) and an
 * Excel workbook. Both are made in the browser from what is on the page, so a
 * file always says what the page says. Loaded only when one is asked for.
 */

import type { jsPDF } from 'jspdf'
import { rupees, summaryText, type ReportUnit, type UnitReport } from '@/lib/units/report'
import { fileSlug, GREEN, hex, INK, newSheet, PAGE, RED, saveWorkbook, SOFT, tone, WIDTH, type Col, type Row, type WorkbookSheet } from '../_files'

export interface ReportFileInput { report: UnitReport; periodLabel: string; readAtLabel: string }

/** The PDF's built-in fonts have no rupee sign and no long minus. */
const rs = (v: number) => rupees(v, 'Rs ', '-')

const titleOf = (r: UnitReport) => (r.units.length === 1 ? r.units[0].name : 'Departments and Brands')

export function reportFileName({ report, periodLabel }: ReportFileInput, ext: string): string {
  return `profit-and-loss-${fileSlug(titleOf(report))}-${fileSlug(periodLabel)}.${ext}`
}

const basis = (r: UnitReport) => [
  'Revenue is money received in the period. Work that is billed but not paid yet is not counted.',
  `Expenses come from the Cash Book. ${r.units.length === 1 ? 'Shared costs are its equal part of costs all departments and brands share.' : 'Costs that all departments and brands share are split equally.'}`,
  ...(r.autoPlacedInr > 0 ? [`${rupees(r.autoPlacedInr)} was placed automatically from the Cash Book and may change when it is confirmed.`] : []),
  ...(r.unplaced.count > 0 ? [`Not counted: ${r.unplaced.count} Cash Book ${r.unplaced.count === 1 ? 'entry' : 'entries'} (${rupees(r.unplaced.amountInr)}) not placed in any department or brand yet.`] : []),
  ...(r.noUnitRevenueInr > 0 ? [`Not counted: ${rupees(r.noUnitRevenueInr)} received on invoices in no department or brand.`] : []),
]

// ── PDF ──────────────────────────────────────────────────────────────────────

export async function drawReportPdf({ report, periodLabel, readAtLabel }: ReportFileInput): Promise<jsPDF> {
  const s = await newSheet()
  const { doc, text, fit, room, para, heading, table } = s

  // ── Top: what it is, the key numbers, and the report in words ──
  text('Profit & Loss Report', PAGE.x, s.y, { size: 18, bold: true }); s.y += 7
  text(`${titleOf(report)}  |  ${periodLabel}`, PAGE.x, s.y, { size: 11, color: SOFT })
  text(`Updated ${readAtLabel}`, PAGE.x + WIDTH, s.y, { size: 8.5, color: SOFT, right: true }); s.y += 6

  const t = report.total
  s.boxes([
    ['Revenue', rs(t.revenueInr), INK], ['Expenses', rs(t.expenseInr), INK],
    [t.resultInr < 0 ? 'Net loss' : 'Net profit', rs(t.resultInr), tone(t.resultInr)],
    ['Billed, not received', rs(t.waitingInr), SOFT],
  ])
  for (const line of summaryText(report, rs)) para(line)

  // ── One table for departments, one for brands ──
  const many = report.units.length > 1
  if (many) {
    const cols: Col[] = [{ head: 'Name', w: 58 }, { head: 'Revenue', w: 30, right: true }, { head: 'Expenses', w: 30, right: true }, { head: 'Net profit / loss', w: 34, right: true }, { head: 'Contribution', w: 26, right: true }]
    const unitTable = (title: string, units: ReportUnit[]) => {
      if (!units.length) return
      heading(title)
      const sum = (f: (u: ReportUnit) => number) => units.reduce((a, u) => a + f(u), 0)
      const result = sum(u => u.resultInr)
      const shared = units.every(u => u.revenueSharePct != null) && t.revenueInr > 0
      table(cols, [
        ...units.map(u => ({ cells: [
          { text: u.name, bold: true }, { text: rs(u.revenueInr) }, { text: rs(u.expenseInr) },
          { text: rs(u.resultInr), color: tone(u.resultInr), bold: true }, { text: u.revenueSharePct == null ? '-' : `${u.revenueSharePct}%` },
        ] })),
        ...(units.length > 1 ? [{ total: true, cells: [
          { text: 'Total' }, { text: rs(sum(u => u.revenueInr)) }, { text: rs(sum(u => u.expenseInr)) },
          { text: rs(result), color: tone(result) }, { text: shared ? `${Math.round((sum(u => u.revenueInr) / t.revenueInr) * 1000) / 10}%` : '-' },
        ] }] : []),
      ])
    }
    unitTable('Departments', report.units.filter(u => u.kind !== 'brand'))
    unitTable('Brands', report.units.filter(u => u.kind === 'brand'))
    text('Contribution is the share of all revenue.', PAGE.x, s.y, { size: 8, color: SOFT }); s.y += 3

    // ── The chart: profit to the right of the line, loss to the left ──
    heading('Result by department and brand', 12 + report.units.length * 8)
    const most = Math.max(1, ...report.units.map(u => Math.abs(u.resultInr)))
    const anyLoss = report.units.some(u => u.resultInr < 0), anyProfit = report.units.some(u => u.resultInr > 0)
    const both = anyLoss && anyProfit
    const x0 = PAGE.x + 44, w = WIDTH - 44 - 42
    const zero = both ? x0 + w / 2 : anyLoss ? x0 + w : x0
    const from = s.y - 2
    for (const u of report.units) {
      const len = (Math.abs(u.resultInr) / most) * (both ? w / 2 : w)
      text(fit(u.name, 42), PAGE.x, s.y + 2.6, { size: 9.5 })
      if (len > 0.05) { doc.setFillColor(...(u.resultInr < 0 ? RED : GREEN)); doc.rect(u.resultInr < 0 ? zero - len : zero, s.y - 1, len, 4.6, 'F') }
      text(`${rs(u.resultInr)}${u.profitSharePct != null ? ` (${u.profitSharePct}%)` : ''}`, PAGE.x + WIDTH, s.y + 2.6, { size: 9.5, bold: true, color: tone(u.resultInr), right: true })
      s.y += 8
    }
    doc.setDrawColor(...SOFT); doc.setLineWidth(0.3); doc.line(zero, from, zero, s.y - 3)
    text(report.units.some(u => u.profitSharePct != null) ? 'The percentage is the share of the total profit.' : 'Green is profit, red is loss. Shares of the total profit show once none is at a loss.', PAGE.x, s.y, { size: 8, color: SOFT })
    s.y += 3
  }

  // ── Ownership ──
  heading('Ownership')
  table([{ head: 'Department / brand', w: 58 }, { head: 'Partner', w: 56 }, { head: 'Ownership', w: 28, right: true }, { head: 'Share of result', w: 36, right: true }],
    report.units.flatMap(u => (u.partners.length ? u.partners : [null]).map((p, i) => {
      const v = p ? p.amountInr : u.resultInr
      return { cells: [{ text: i === 0 ? u.name : '', bold: true }, { text: p ? p.cqid : 'Cirqle (no agreement set)' }, { text: p ? `${p.sharePct}%` : '-' }, { text: rs(v), color: tone(v), bold: true }] }
    })))

  // ── Each one: where the money came from and went ──
  for (const u of report.units) {
    const rows = Math.max(u.clients.length, u.expenses.length, 1) + 1
    heading(many ? u.name : 'Details', Math.min(20 + rows * 5.2, 120))
    doc.setFillColor(...hex(u.color)); doc.rect(PAGE.x, s.y - 3, WIDTH, 0.8, 'F'); s.y += 2
    const half = (WIDTH - 8) / 2
    const sides = [
      { x: PAGE.x, head: 'Revenue from', list: u.clients, total: u.revenueInr, none: 'Nothing received' },
      { x: PAGE.x + half + 8, head: 'Expenses', list: u.expenses, total: u.expenseInr, none: 'No expenses' },
    ]
    for (const side of sides) text(side.head, side.x, s.y, { size: 8, color: SOFT })
    s.y += 5
    for (let i = 0; i < rows; i++) {
      room(6)
      for (const side of sides) {
        const l = side.list[i]
        if (l) { text(fit(l.label, half - 28), side.x, s.y, { size: 9.5 }); text(rs(l.amountInr), side.x + half, s.y, { size: 9.5, right: true }) }
        else if (i === 0 && !side.list.length) text(side.none, side.x, s.y, { size: 9.5, color: SOFT })
        else if (i === side.list.length && side.list.length) { text('Total', side.x, s.y, { size: 9.5, bold: true }); text(rs(side.total), side.x + half, s.y, { size: 9.5, bold: true, right: true }) }
      }
      s.y += 5.2
    }
  }

  s.y += 4
  for (const line of basis(report)) para(line, 8, SOFT)

  s.footer()
  return doc
}

export async function saveReportPdf(input: ReportFileInput): Promise<void> {
  const doc = await drawReportPdf(input)
  doc.save(reportFileName(input, 'pdf'))
}

// ── Excel ────────────────────────────────────────────────────────────────────

/** The sheets as plain rows (numbers stay numbers, so Excel can add them up). */
export function reportSheets({ report, periodLabel, readAtLabel }: ReportFileInput): WorkbookSheet[] {
  const many = report.units.length > 1
  const head = ['Name', 'Revenue (INR)', 'Expenses (INR)', 'Net profit / loss (INR)', 'Contribution (% of revenue)', 'Share of total profit (%)']
  const line = (u: ReportUnit): Row => [u.name, u.revenueInr, u.expenseInr, u.resultInr, u.revenueSharePct, u.profitSharePct]
  const group = (title: string, units: ReportUnit[]): Row[] => (units.length ? [[], [title], head, ...units.map(line)] : [])
  const t = report.total
  return [
    {
      name: 'Summary', widths: [32, 16, 16, 24, 26, 24],
      rows: [
        ['Profit & Loss Report'], [titleOf(report)], [`Period: ${periodLabel}`], [`Updated: ${readAtLabel}`], [],
        ['Revenue (INR)', t.revenueInr], ['Expenses (INR)', t.expenseInr], ['Net profit / loss (INR)', t.resultInr], ['Billed, not received (INR)', t.waitingInr], [],
        ...summaryText(report).map(s => [s]),
        ...(many
          ? [...group('Departments', report.units.filter(u => u.kind !== 'brand')), ...group('Brands', report.units.filter(u => u.kind === 'brand')), [], ['All', t.revenueInr, t.expenseInr, t.resultInr]]
          : []),
        [], ...basis(report).map(s => [s]),
      ],
    },
    {
      name: 'Ownership', widths: [28, 26, 16, 22],
      rows: [['Department / brand', 'Partner', 'Ownership (%)', 'Share of result (INR)'],
        ...report.units.flatMap((u): Row[] => (u.partners.length
          ? u.partners.map(p => [u.name, p.cqid, p.sharePct, p.amountInr])
          : [[u.name, 'Cirqle (no agreement set)', null, u.resultInr]]))],
    },
    {
      name: 'Details', widths: [28, 14, 40, 16],
      rows: [['Department / brand', 'Type', 'From / for', 'Amount (INR)'],
        ...report.units.flatMap((u): Row[] => [
          ...u.clients.map((l): Row => [u.name, 'Revenue', l.label, l.amountInr]),
          ...u.expenses.map((l): Row => [u.name, 'Expense', l.label, l.amountInr]),
        ])],
    },
  ]
}

export const saveReportExcel = (input: ReportFileInput): Promise<void> => saveWorkbook(reportSheets(input), reportFileName(input, 'xlsx'))
