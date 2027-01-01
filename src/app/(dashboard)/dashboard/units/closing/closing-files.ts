/**
 * The Closing Report as a file to send: a PDF for the partners to read and
 * sign, and an Excel workbook. Made in the browser from what is on the page,
 * so a file always says what the page says. Loaded only when one is asked for.
 */

import type { jsPDF } from 'jspdf'
import { closingBasis, exactRupees, openPoints, type ClosingReport, type ClosingUnit } from '@/lib/units/closing'
import { rupees } from '@/lib/units/report'
import { fileSlug, INK, newSheet, PAGE, RED, saveWorkbook, SOFT, tone, WIDTH, type Row, type WorkbookSheet } from '../_files'

/** `unit` null = everyone, across all departments and brands. */
export interface ClosingFileInput { report: ClosingReport; unit: ClosingUnit | null; periodLabel: string; readAtLabel: string }

const rs = (v: number) => exactRupees(v, 'Rs ', '-')
const whole = (v: number) => rupees(v, 'Rs ', '-')
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const total = <T,>(list: readonly T[], f: (x: T) => number) => Math.round(list.reduce((t, x) => t + f(x), 0) * 100) / 100
const invoicesOf = (names: string[]) => (names.length ? `In full: ${names.join(', ')}` : '')
/** "-" for nothing: a row of "Rs 0" hides the amounts that matter. */
const some = (v: number) => (v === 0 ? '-' : rs(v))
const worth = (t: ClosingUnit['tasks'][number]) => (t.valueInr == null ? 'In invoice' : rs(t.valueInr))

export const closingFileName = ({ unit, periodLabel }: ClosingFileInput, ext: string): string =>
  `closing-report-${fileSlug(unit?.name ?? 'everyone')}-${fileSlug(periodLabel)}.${ext}`

export async function drawClosingPdf(input: ClosingFileInput): Promise<jsPDF> {
  const { report, unit, periodLabel, readAtLabel } = input
  const s = await newSheet()
  s.text('Closing Report', PAGE.x, s.y, { size: 18, bold: true }); s.y += 7
  s.text(`${unit?.name ?? 'Everyone'}  |  ${periodLabel}`, PAGE.x, s.y, { size: 11, color: SOFT })
  s.text(`Updated ${readAtLabel}`, PAGE.x + WIDTH, s.y, { size: 8.5, color: SOFT, right: true }); s.y += 6

  if (!unit) {
    const list = report.everyone
    s.boxes([['Pay for work', whole(total(list, p => p.payInr)), INK], ["Partners' profit", whole(total(list, p => p.profitInr)), INK], ['Total', whole(total(list, p => p.totalInr)), INK]])
    s.table([{ head: 'Person', w: 34 }, { head: 'Department / brand', w: 54 }, { head: 'Pay for work', w: 30, right: true }, { head: 'Share of profit', w: 30, right: true }, { head: 'Total', w: 30, right: true }],
      list.flatMap(p => [
        { cells: [{ text: p.cqid, bold: true }, { text: '' }, { text: some(p.payInr), bold: true }, { text: some(p.profitInr), bold: true }, { text: rs(p.totalInr), bold: true }] },
        ...(p.parts.length > 1 ? p.parts.map(x => ({ cells: [{ text: '' }, { text: x.unit, color: SOFT }, { text: some(x.payInr), color: SOFT }, { text: some(x.profitInr), color: SOFT }, { text: '' }] })) : []),
      ]))
    for (const u of report.units) for (const o of openPoints(u)) s.para(`${u.name}: ${o}`, 8.5, SOFT)
    s.footer()
    return s.doc
  }

  const open = openPoints(unit)
  if (open.length) {
    s.y += 2
    s.text('Draft, not final yet', PAGE.x, s.y, { size: 10, bold: true, color: RED }); s.y += 5
    for (const o of open) s.para(o, 9)
    s.y += 2
  }
  s.boxes([['Income from work done', whole(unit.incomeInr), INK], ["Expenses, with everyone's pay", whole(unit.expenseInr), INK], [unit.profitInr < 0 ? 'Loss to share' : 'Profit to share', whole(unit.profitInr), tone(unit.profitInr)]])

  s.heading('What each person receives')
  s.table([{ head: 'Person', w: 42 }, { head: 'Pay for work', w: 34, right: true }, { head: 'Profit share', w: 28, right: true }, { head: 'Share of profit', w: 36, right: true }, { head: 'Total', w: 38, right: true }], [
    ...unit.people.map(p => ({ cells: [{ text: p.cqid, bold: true }, { text: rs(p.payInr) }, { text: p.sharePct == null ? '-' : `${p.sharePct}%` }, { text: p.sharePct == null ? '-' : rs(p.profitInr) }, { text: rs(p.totalInr), bold: true }] })),
    { total: true, cells: [{ text: 'Total' }, { text: rs(total(unit.people, p => p.payInr)) }, { text: '' }, { text: rs(total(unit.people, p => p.profitInr)) }, { text: rs(total(unit.people, p => p.totalInr)) }] },
  ])

  s.heading('Income')
  s.table([{ head: 'Client', w: 62 }, { head: 'Tasks', w: 18, right: true }, { head: '   Invoice', w: 60 }, { head: 'Amount', w: 38, right: true }], [
    ...unit.income.map(i => ({ cells: [{ text: i.label }, { text: i.tasks ? String(i.tasks) : '' }, { text: `   ${invoicesOf(i.invoices)}`, color: SOFT }, { text: rs(i.amountInr) }] })),
    { total: true, cells: [{ text: 'Total' }, { text: '' }, { text: '' }, { text: rs(unit.incomeInr) }] },
  ])

  s.heading('Expenses')
  s.table([{ head: 'Person', w: 24 }, { head: 'For', w: 54 }, { head: 'How', w: 66 }, { head: 'Amount', w: 34, right: true }], [
    ...unit.expenses.map(e => ({ cells: [{ text: e.cqid ?? 'Shared' }, { text: e.label }, { text: e.detail, color: SOFT }, { text: rs(e.amountInr) }] })),
    { total: true, cells: [{ text: 'Total' }, { text: '' }, { text: '' }, { text: rs(unit.expenseInr) }] },
  ])

  s.heading('How it was calculated')
  for (const b of closingBasis(unit)) { s.para(b, 9); s.y += 1.2 }

  const partners = unit.people.filter(p => p.sharePct != null)
  if (partners.length > 1) {
    s.heading('Confirmed by', 14 + partners.length * 12)
    for (const p of partners) {
      s.y += 6
      s.text(p.cqid, PAGE.x, s.y, { size: 9.5, bold: true })
      s.text('Signature', PAGE.x + 40, s.y, { size: 8, color: SOFT }); s.text('Date', PAGE.x + 130, s.y, { size: 8, color: SOFT })
      s.y += 2; s.rule(s.y); s.y += 3
    }
  }

  if (unit.tasks.length) {
    s.heading('Work done')
    const clients = [...new Set(unit.tasks.map(t => t.client))]
    s.table([{ head: 'Date', w: 16 }, { head: 'Task', w: 15 }, { head: 'Work', w: 68 }, { head: 'Done by', w: 54 }, { head: 'Price', w: 25, right: true }],
      clients.flatMap(c => [
        { group: true, cells: [{ text: c }] },
        ...unit.tasks.filter(t => t.client === c).map(t => ({ cells: [
          { text: dayLabel(t.date) }, { text: t.number == null ? '' : `#${t.number}`, color: SOFT }, { text: t.title },
          t.missing ? { text: 'Not entered', color: RED } : { text: t.who.join(', ') }, { text: worth(t) },
        ] })),
      ]))
  }
  s.footer()
  return s.doc
}

export async function saveClosingPdf(input: ClosingFileInput): Promise<void> {
  (await drawClosingPdf(input)).save(closingFileName(input, 'pdf'))
}

export function closingSheets({ report, unit, periodLabel, readAtLabel }: ClosingFileInput): WorkbookSheet[] {
  const top = (name: string): Row[] => [['Closing Report'], [name], [`Month: ${periodLabel}`], [`Updated: ${readAtLabel}`], []]
  if (!unit) {
    return [{
      name: 'Everyone', widths: [14, 28, 18, 20, 16],
      rows: [...top('Everyone, all departments and brands'), ['Person', 'Department / brand', 'Pay for work (INR)', 'Share of profit (INR)', 'Total (INR)'],
        ...report.everyone.flatMap((p): Row[] => p.parts.map(x => [p.cqid, x.unit, x.payInr, x.profitInr, Math.round((x.payInr + x.profitInr) * 100) / 100])),
        ['Total', null, total(report.everyone, p => p.payInr), total(report.everyone, p => p.profitInr), total(report.everyone, p => p.totalInr)]],
    }]
  }
  const open = openPoints(unit)
  return [
    {
      name: 'Settlement', widths: [26, 20, 18, 22, 16],
      rows: [...top(unit.name), ...(open.length ? [['Draft, not final yet'], ...open.map((o): Row => [o]), []] : []),
        ['Income (INR)', unit.incomeInr], ['Expenses (INR)', unit.expenseInr], ['Profit to share (INR)', unit.profitInr], [],
        ['Person', 'Pay for work (INR)', 'Profit share (%)', 'Share of profit (INR)', 'Total (INR)'],
        ...unit.people.map((p): Row => [p.cqid, p.payInr, p.sharePct, p.sharePct == null ? null : p.profitInr, p.totalInr]), [],
        ...closingBasis(unit).map((b): Row => [b])],
    },
    { name: 'Income', widths: [32, 10, 34, 16], rows: [['Client', 'Tasks', 'Invoice counted in full', 'Amount (INR)'], ...unit.income.map((i): Row => [i.label, i.tasks || null, i.invoices.join(', '), i.amountInr])] },
    { name: 'Expenses', widths: [12, 34, 46, 16], rows: [['Person', 'For', 'How', 'Amount (INR)'], ...unit.expenses.map((e): Row => [e.cqid ?? 'Shared', e.label, e.detail, e.amountInr])] },
    { name: 'Tasks', widths: [12, 9, 52, 30, 26, 14, 18], rows: [['Date', 'Task', 'Work', 'Client', 'Done by', 'Price (INR)', 'Priced in invoice'],
      ...unit.tasks.map((t): Row => [t.date, t.number, t.title, t.client, t.missing ? 'Not entered' : t.who.join(', '), t.valueInr, t.invoice])] },
  ]
}

export const saveClosingExcel = (input: ClosingFileInput): Promise<void> => saveWorkbook(closingSheets(input), closingFileName(input, 'xlsx'))
