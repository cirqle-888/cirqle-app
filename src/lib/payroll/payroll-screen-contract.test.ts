/**
 * REGRESSION GUARD for things on the Payroll screen that only a browser shows.
 *
 * Each of these was found by driving the screen signed in, with made-up
 * people, and fixed in the same change (docs/AUDIT-2026-12-25.md, round six).
 * None of them is a type error and none fails a unit test, so the next edit
 * could bring any of them back unnoticed. These tests read the source, which
 * is blunt, and is what there is without a browser in the test run.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const SCREEN = 'src/app/(dashboard)/dashboard/payroll/payroll-client.tsx'
const source = readFileSync(join(process.cwd(), SCREEN), 'utf8')
/** The source without its comments: a comment may quote the old wording. */
const code = source
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')

describe('Records → Export CSV', () => {
  it('writes the rows the tab is showing, not the Overview month', () => {
    const fn = code.slice(code.indexOf('function exportPayrollCSV()'), code.indexOf('function exportAdvancesCSV()'))
    expect(fn).toContain('payrollCsv(filteredRecords')
    expect(fn).not.toContain('monthPayroll')
    expect(fn).not.toContain('monthKey')
  })

  it('no export builds its own CSV by hand (a quote in a note broke the row)', () => {
    expect(code).not.toMatch(/\.map\(v => `"\$\{v\}"`\)/)
  })
})

describe('dialogs', () => {
  it('every dialog on the screen is the shared ModalOverlay, never a bare full-screen div', () => {
    // A bare div is not announced, does not close on Escape, and leaves the
    // keyboard on the page behind it. The confirm question and the employee
    // profile were both built that way.
    expect(code).not.toMatch(/className="fixed inset-0/)
  })

  it('every close button that is only a cross has a name', () => {
    // The cross and the two lines above it: the button's opening tag, however it is wrapped.
    const lines = code.split('\n')
    const unnamed = lines
      .map((l, i) => ({ l, tag: lines.slice(Math.max(0, i - 2), i + 1).join('\n') }))
      .filter(({ l }) => /<X className=/.test(l))
      .filter(({ tag }) => !/aria-label=/.test(tag))
    expect(unnamed.map(u => u.l.trim())).toEqual([])
  })

  it('a failure is said with the app\'s own message, not a browser alert box', () => {
    expect(code).not.toMatch(/\balert\(/)
  })
})

describe('controls that used to show on hover only', () => {
  it('also show to the keyboard and on a touch screen', () => {
    const hoverOnly = code.split('\n').filter(l => /opacity-0/.test(l) && /group-hover:opacity-100/.test(l))
    expect(hoverOnly.length).toBeGreaterThan(0)
    for (const l of hoverOnly) {
      expect(l).toContain('focus-visible:opacity-100')
      expect(l).toContain('[@media(hover:none)]:opacity-100')
    }
  })

  it('the employee profile can be opened by a real button on both cards', () => {
    // The cards open it on a click, and a card is not something a keyboard can press.
    expect(code.match(/aria-haspopup="dialog"/g) ?? []).toHaveLength(2)
  })
})

describe('net pay before a payslip exists', () => {
  it('Generate, the Overview card and the profile all take it from draftPayslip', () => {
    expect(code.match(/draftPayslip\(/g) ?? []).toHaveLength(3)
    expect(code).toContain('record?.net_salary ?? draft.net')
    // The card's old estimate left the pending advance out.
    expect(code).not.toMatch(/netEst/)
  })
})

describe('Credits tab', () => {
  it('lists the over-returned beside the people who owe, under the one total', () => {
    expect(code).toContain('overSettled(creditLedger)')
    expect(code).toContain('owing.length > 0 || overReturned.length > 0')
  })

  it('tells nobody to record the same return in the Cash Book as well', () => {
    // A Credit Returned entry in the Cash Book writes its own ledger line
    // (plannedCreditRows), so doing both counted the return twice.
    expect(code).not.toContain('Record the deposit in the cashbook too')
    expect(code).not.toContain('also needs its own Credit Returned entry')
    expect(code).toContain('Record a return in one place only.')
  })

  it('no amount field accepts zero', () => {
    const forms = code.slice(code.indexOf('{showAdvanceForm && ('), code.indexOf('{confirmModal && ('))
    const amountInputs = forms.split('\n').filter(l => /type="number"/.test(l) && /(advForm|creditForm)\.amount/.test(l))
    expect(amountInputs).toHaveLength(2)
    for (const l of amountInputs) expect(l).toContain('min="0.01"')
    expect(forms).toMatch(/type="number" min="0\.01" step="0\.01" max=\{settleFor\.outstanding\}/)
  })
})
