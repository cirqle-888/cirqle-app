'use client'

/**
 * Brand-wise cash book: pick All brands or one brand and a date range, see
 * the split by brand, category and month, and export what is on screen.
 *
 * The rows it is given are already filtered (brand, dates and every other
 * Cash Book filter), so the figures here always match the list below.
 */

import { useMemo, useState } from 'react'
import { ChevronDown, Download, Printer } from 'lucide-react'
import Select from '@/components/ui/select'
import { entryBrandId, entryDepartmentId, summarize, toCsv, type BookCtx, type SummaryRow } from '@/lib/cashbook/bill'
import { cashFlowContribution } from '@/lib/finance/cash-flow'

type Row = SummaryRow & { description?: string | null; vendor?: string | null; reference?: string | null }

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const monthLabel = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return y && mo ? new Date(y, mo - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : m
}

export function BrandBook({
  book, rows, brandId, onBrandChange, departmentId, onDepartmentChange, from, to, onRangeChange, lockedBrand = false, lockedTeam = false, showAmounts,
}: {
  /** A team is already chosen in the sidebar: no department picker here. */
  lockedTeam?: boolean
  /** Brands, departments and the date the books split. */
  book: BookCtx
  departmentId: string
  onDepartmentChange: (id: string) => void
  /** The filtered entries shown in the list. */
  rows: Row[]
  brandId: string
  onBrandChange: (id: string) => void
  from: string
  to: string
  onRangeChange: (from: string, to: string) => void
  /** A brand is already chosen in the sidebar: no switcher here. */
  lockedBrand?: boolean
  showAmounts: boolean
}) {
  const [open, setOpen] = useState(false)
  const { brands } = book
  const departments = book.departments ?? []
  const defaultBrandId = brands.find(b => b.is_default)?.id ?? brands[0]?.id ?? ''
  // Departments of the chosen brand (a department with no brand is the default brand's).
  const shownDepartments = brandId ? departments.filter(d => (d.brand_id || defaultBrandId) === brandId) : departments
  const summary = useMemo(() => summarize(rows, book), [rows, book])
  const splitLabel = book.splitFrom
    ? new Date(`${book.splitFrom}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
  const brandName = [brands.find(b => b.id === brandId)?.name ?? 'Cirqle (all brands)', departments.find(d => d.id === departmentId)?.name].filter(Boolean).join(' — ')
  const rangeLabel = from || to ? `${from || 'start'} to ${to || 'today'}` : 'All dates'
  const codeOf = (r: Row) => {
    const b = brands.find(x => x.id === entryBrandId(r, book))
    return b?.short_code || b?.name || 'Cirqle'
  }

  const deptOf = (r: Row) => departments.find(d => d.id === entryDepartmentId(r, book))?.name ?? ''

  function exportCsv() {
    const csv = toCsv(
      // "Counts as" is what the row adds to the summary (in − out): 0 for a
      // transfer, negative on the original's side for a reversal — so the
      // column adds up to the Net line.
      ['Date', 'Type', 'Kind', 'Brand', 'Department', 'Category', 'Description', 'Shop', 'Reference', 'Amount (INR)', 'Counts as (INR)'],
      rows.map(r => {
        const c = cashFlowContribution(r)
        const kind = r.transfer_ref ? 'Transfer' : r.reversal_of ? 'Reversal' : 'Normal'
        return [r.entry_date ?? '', r.type === 'inflow' ? 'Income' : 'Expense', kind, codeOf(r), deptOf(r), r.category?.name ?? '',
          r.description ?? '', r.vendor ?? '', r.reference ?? '', Number(r.amount_inr) || 0, Math.round((c.inflow - c.outflow) * 100) / 100]
      }),
    )
    const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `cash-book-${brandName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${from || 'all'}${to ? `-to-${to}` : ''}.csv`
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  /** Print the summary and the entries; "Save as PDF" in the print dialog. */
  function exportPdf() {
    const table = (head: string[], body: (string | number)[][]) =>
      `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
        body.map(r => `<tr>${r.map(c => `<td${typeof c === 'number' ? ' class="n"' : ''}>${typeof c === 'number' ? esc(inr(c)) : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Cash book — ${esc(brandName)}</title><style>
      body{font:12px system-ui,sans-serif;color:#111;margin:24px}h1{font-size:18px;margin:0}h2{font-size:13px;margin:18px 0 6px}
      p{margin:2px 0;color:#555}table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #ddd;padding:4px 6px;text-align:left;vertical-align:top}
      th{font-size:10px;text-transform:uppercase;color:#555}.n{text-align:right;white-space:nowrap}
      .k{display:flex;gap:24px;margin-top:10px}.k div{font-size:15px;font-weight:600}.k span{display:block;font-size:10px;font-weight:400;color:#555}
    </style></head><body>
      <h1>Cash book — ${esc(brandName)}</h1><p>${esc(rangeLabel)} · ${rows.length} entries</p>
      <div class="k"><div><span>Money in</span>${esc(inr(summary.income))}</div><div><span>Money out</span>${esc(inr(summary.expense))}</div><div><span>Net</span>${esc(inr(summary.net))}</div></div>
      ${summary.byBrand.length > 1 ? `<h2>By brand</h2>${table(['Brand', 'Money in', 'Money out', 'Net'], summary.byBrand.map(b => [b.name, b.income, b.expense, b.net]))}` : ''}
      ${summary.byDepartment.length > 1 ? `<h2>By department${splitLabel ? ` (from ${esc(splitLabel)})` : ''}</h2>${table(['Department', 'Money in', 'Money out', 'Net'], summary.byDepartment.map(d => [d.name, d.income, d.expense, d.net]))}` : ''}
      ${summary.byCategory.length ? `<h2>Money out by category</h2>${table(['Category', 'Entries', 'Total'], summary.byCategory.map(c => [c.category, String(c.count), c.total]))}` : ''}
      ${summary.byMonth.length ? `<h2>Monthly totals</h2>${table(['Month', 'Money in', 'Money out', 'Net'], summary.byMonth.map(m => [monthLabel(m.month), m.income, m.expense, m.net]))}` : ''}
      <h2>Entries</h2>${table(['Date', 'Type', 'Brand', 'Category', 'Description', 'Amount'],
        rows.map(r => [r.entry_date ?? '', r.type === 'inflow' ? 'Income' : 'Expense', codeOf(r), r.category?.name ?? '',
          [r.vendor, r.description].filter(Boolean).join(' — '), Number(r.amount_inr) || 0]))}
    </body></html>`
    const frame = document.createElement('iframe')
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
    frame.srcdoc = html
    frame.onload = () => {
      frame.contentWindow?.focus()
      frame.contentWindow?.print()
      setTimeout(() => frame.remove(), 60_000)
    }
    document.body.appendChild(frame)
  }

  const chip = (active: boolean) => `px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${active
    ? 'gradient-bg text-white' : 'bg-background text-muted-foreground border border-border hover:text-foreground'}`
  const dateBox = 'flex items-center gap-1.5 bg-background border border-border rounded-lg pl-3 pr-1 text-xs text-muted-foreground'
  const th = 'px-2 py-1.5 text-left text-[10px] font-medium uppercase text-muted-foreground'
  const td = 'px-2 py-1.5 text-xs'
  const num = `${td} text-right tabular-nums whitespace-nowrap`

  return (
    <div className="rounded-xl border border-border bg-card p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {!lockedBrand && brands.length > 1 && (
          <div className="flex gap-1.5 overflow-x-auto hide-scrollbar" role="group" aria-label="Brand">
            <button type="button" className={chip(!brandId)} onClick={() => onBrandChange('')}>All brands</button>
            {brands.map(b => (
              <button key={b.id} type="button" className={chip(brandId === b.id)} onClick={() => onBrandChange(b.id)}>
                {b.color && <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: b.color }} />}
                {b.name}
              </button>
            ))}
          </div>
        )}
        {!lockedTeam && shownDepartments.length > 0 && (
          <Select value={departmentId} onChange={e => onDepartmentChange(e.target.value)} aria-label="Department"
            className="bg-background border border-border rounded-lg px-2.5 py-1.5 text-xs text-foreground focus:outline-none">
            <option value="">All departments</option>
            {shownDepartments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        )}
        <label className={dateBox}>From
          <input type="date" value={from} max={to || undefined} onChange={e => onRangeChange(e.target.value, to)} className="bg-transparent py-1.5 pr-1 text-xs text-foreground focus:outline-none" />
        </label>
        <label className={dateBox}>To
          <input type="date" value={to} min={from || undefined} onChange={e => onRangeChange(from, e.target.value)} className="bg-transparent py-1.5 pr-1 text-xs text-foreground focus:outline-none" />
        </label>
        {(from || to) && <button type="button" onClick={() => onRangeChange('', '')} className="text-xs text-muted-foreground hover:text-foreground">Clear dates</button>}
        {showAmounts && (
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
              className="flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-secondary">
              Breakdown <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
            <button type="button" onClick={exportCsv} className="flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-secondary">
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
            <button type="button" onClick={exportPdf} className="flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-secondary">
              <Printer className="w-3.5 h-3.5" /> PDF
            </button>
          </div>
        )}
      </div>

      {splitLabel && (brandId || departmentId) && (
        <p className="text-[11px] text-muted-foreground">
          Brand and department books start on {splitLabel}. Earlier entries belong to Cirqle as a whole — see them under All brands.
        </p>
      )}

      {showAmounts && open && (
        <div className="grid gap-4 lg:grid-cols-3">
          {summary.byBrand.length > 1 && (
            <div className="lg:col-span-3 overflow-x-auto">
              <p className="mb-1 text-xs font-medium">By brand</p>
              <table className="w-full">
                <thead><tr><th className={th}>Brand</th><th className={`${th} text-right`}>Money in</th><th className={`${th} text-right`}>Money out</th><th className={`${th} text-right`}>Net</th></tr></thead>
                <tbody>
                  {summary.byBrand.map(b => (
                    <tr key={b.brandId ?? 'none'} className="border-t border-border">
                      <td className={td}>{b.name}</td><td className={num}>{inr(b.income)}</td><td className={num}>{inr(b.expense)}</td>
                      <td className={`${num} font-medium ${b.net < 0 ? 'text-red-400' : ''}`}>{inr(b.net)}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-border font-semibold">
                    <td className={td}>Cirqle (all)</td><td className={num}>{inr(summary.income)}</td><td className={num}>{inr(summary.expense)}</td><td className={num}>{inr(summary.net)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          {summary.byDepartment.length > 1 && (
            <div className="lg:col-span-3 overflow-x-auto">
              <p className="mb-1 text-xs font-medium">By department{splitLabel ? ` (from ${splitLabel})` : ''}</p>
              <table className="w-full">
                <thead><tr><th className={th}>Department</th><th className={`${th} text-right`}>Money in</th><th className={`${th} text-right`}>Money out</th><th className={`${th} text-right`}>Net</th></tr></thead>
                <tbody>
                  {summary.byDepartment.map(d => (
                    <tr key={d.departmentId ?? 'none'} className="border-t border-border">
                      <td className={td}>{d.name}</td><td className={num}>{inr(d.income)}</td><td className={num}>{inr(d.expense)}</td>
                      <td className={`${num} font-medium ${d.net < 0 ? 'text-red-400' : ''}`}>{inr(d.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="overflow-x-auto">
            <p className="mb-1 text-xs font-medium">Money out by category</p>
            {summary.byCategory.length === 0 ? <p className="text-xs text-muted-foreground">No expenses.</p> : (
              <table className="w-full"><tbody>
                {summary.byCategory.map(c => (
                  <tr key={c.category} className="border-t border-border"><td className={td}>{c.category}</td><td className={num}>{inr(c.total)}</td></tr>
                ))}
              </tbody></table>
            )}
          </div>
          <div className="lg:col-span-2 overflow-x-auto">
            <p className="mb-1 text-xs font-medium">Monthly totals</p>
            {summary.byMonth.length === 0 ? <p className="text-xs text-muted-foreground">No entries.</p> : (
              <table className="w-full">
                <thead><tr><th className={th}>Month</th><th className={`${th} text-right`}>Money in</th><th className={`${th} text-right`}>Money out</th><th className={`${th} text-right`}>Net</th></tr></thead>
                <tbody>
                  {summary.byMonth.map(m => (
                    <tr key={m.month} className="border-t border-border">
                      <td className={td}>{monthLabel(m.month)}</td><td className={num}>{inr(m.income)}</td><td className={num}>{inr(m.expense)}</td>
                      <td className={`${num} font-medium ${m.net < 0 ? 'text-red-400' : ''}`}>{inr(m.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
