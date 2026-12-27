/**
 * REGRESSION GUARD for things on the Invoices screen that only a browser shows.
 *
 * Each of these was found by driving the screen signed in, with made-up
 * clients, and fixed in the same change (docs/AUDIT-2026-12-25.md, round
 * seven). None of them is a type error and none fails a unit test, so the next
 * edit could bring any of them back unnoticed. These tests read the source,
 * which is blunt, and is what there is without a browser in the test run.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const SCREEN = 'src/app/(dashboard)/dashboard/invoices/invoices-client.tsx'
const source = readFileSync(join(process.cwd(), SCREEN), 'utf8')
/** The source without its comments: a comment may quote the old wording. */
const code = source
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')

/**
 * One function of the screen, from its declaration to the next thing declared
 * at the component's own indent. Empty when the function is not there, so a
 * renamed function fails its test instead of passing it.
 */
function fn(name: string): string {
  const at = code.search(new RegExp(`\\n  (?:const \\w+ = useCallback\\()?(?:async )?function ${name}\\(`))
  if (at < 0) return ''
  const rest = code.slice(at + 1)
  const next = rest.slice(1).search(/\n  (?:async function|function|const|let|useEffect|useBackClose|return)\b/)
  return next < 0 ? rest : rest.slice(0, next + 1)
}

/** Every opening tag of the given elements, however many lines it spans. */
function tags(names: string[]): string[] {
  const out: string[] = []
  const open = new RegExp(`<(?:${names.join('|')})\\b`, 'g')
  for (let m = open.exec(code); m; m = open.exec(code)) {
    let i = m.index + m[0].length
    let depth = 0
    let quote = ''
    for (; i < code.length; i++) {
      const c = code[i]
      if (quote) { if (c === quote) quote = ''; continue }
      if (depth === 0 && (c === '"' || c === "'" || c === '`')) { quote = c; continue }
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0) break
    }
    out.push(code.slice(m.index, i + 1).replace(/\s+/g, ' '))
  }
  return out
}

describe('saying what happened', () => {
  it('a result is said with the app\'s own message, not a browser alert box', () => {
    // The bulk reminder said "Follow-up logged for N invoices" in an alert
    // while every one of its saves had been refused.
    expect(code).not.toMatch(/\balert\(/)
  })

  it('the bulk reminder saves an outcome the database accepts, only for invoices that are owed', () => {
    const body = fn('handleBulkLogFollowup')
    expect(body).toContain("outcome: 'sent'")
    expect(body).not.toContain('Awaiting response')
    expect(body).toContain('outstandingAmount(')
  })

  it('a read that fails is not shown as an empty list', () => {
    expect(fn('loadChangeLogs')).toContain('setChangeLogsFailed(')
    expect(fn('fetchGenTasks')).toContain('setGenNote(')
    expect(fn('autoLoadPrevBalance')).toContain('readFailure(')
    expect(fn('refreshInvoice')).toMatch(/toastError\(/)
  })
})

describe('saves made from the browser', () => {
  it('none is sent without looking at the answer', () => {
    // A refused update comes back with no error and no row. Thirteen saves
    // on this screen never looked. Two are left, in "Generate in bulk", which
    // this round did not drive (listed as a lead in the audit document).
    const known = [
      "await supabase.from('invoices').delete().eq('id', invId)",
      "await supabase.from('invoice_expense_items').insert(expRows)",
    ]
    const unlooked = code.split('\n').map(l => l.trim())
      .filter(l => /^await supabase\s*\.from\(/.test(l) || /^supabase\s*\.from\(.*\)\s*;?$/.test(l) && /\.(insert|update|delete|upsert)\(/.test(l))
    expect(unlooked.filter(l => !known.includes(l))).toEqual([])
  })

  it('a change to the invoice row goes through the one checked save', () => {
    const save = fn('saveInvoiceRow')
    expect(save).toContain(".select('id')")
    expect(save).toContain('writeFailure(')
    for (const name of ['updateDueDate', 'updateExchangeRate', 'updateInvoiceCurrency', 'updateExpensesMode']) {
      expect(fn(name), name).toContain('saveInvoiceRow(')
    }
  })

  it('a currency change that reaches the invoice and not its lines is said', () => {
    const body = fn('updateInvoiceCurrency')
    expect(body).toMatch(/linesRes\.error/)
    expect(body).toContain('lines still carry')
  })

  it('line, expense and history saves are checked', () => {
    for (const name of ['updateItemDescription', 'saveExpenseMarkup', 'removeExpenseItem', 'logChange']) {
      expect(fn(name), name).toMatch(/writeFailure\(|\.error\b|error\)/)
    }
  })

  it('a change to tax, discount or previous balance says whether Force edit is on', () => {
    // The server refuses these on a sent invoice unless it is unlocked.
    const withPatch = code.match(/saveInvoiceTotals\([^()]*\{[^()]*\}[^()]*\)/g) ?? []
    expect(withPatch.length).toBeGreaterThanOrEqual(4)
    expect(withPatch.filter(call => !/forceEditId === /.test(call))).toEqual([])
  })
})

describe('the discount list in Financial analytics', () => {
  it('asks before removing an entry, and leaves the removal to the server', () => {
    // One click took ₹1,000 off a paid invoice: no question, no history line.
    expect(fn('requestRemoveDiscountLog')).toContain('setConfirmModal(')
    const remove = fn('removeDiscountLog')
    expect(remove).toContain('removeInvoiceDiscountLog(')
    expect(remove).not.toContain('supabase.from(')
  })

  it('offers the remove button only to someone who may edit invoices', () => {
    // The server asks for billing.edit; a button the server will refuse is not offered.
    expect(code).toMatch(/can\('billing\.edit'\) && !permUser\.isViewAs && \(\s*<button\s+onClick=\{\(\) => requestRemoveDiscountLog\(d\)\}/)
  })

  it('does not add rupees and dollars into one total', () => {
    expect(code).toContain('totalsByCurrency(')
    expect(code).toContain('discountEntryCurrency(')
  })
})

describe('questions and dialogs', () => {
  it('no question is a bare full-screen div', () => {
    // Not announced, no Escape, and Tab walked the page behind it.
    expect(code).not.toMatch(/className="fixed inset-0/)
  })

  it('the unsaved New invoice form watches link clicks and leaves the History API alone', () => {
    // Replacing pushState/replaceState asked "Leave?" on every list filter
    // and after every save, did not ask when a sidebar link really left the
    // form, and kept the old address in the bar.
    expect(code).not.toMatch(/history\.(pushState|replaceState)\s*=/)
    expect(code).toContain('leavingHref(')
  })
})

describe('the next step button', () => {
  it('offers only a step the invoice can take', () => {
    // "Mark Partial" with nothing paid and "Mark Paid" with a balance left
    // could only fail.
    expect(code).toContain('nextActionFor(')
    expect(code).not.toContain('getNextAction(')
  })
})

describe('exports', () => {
  it('both go through the shared CSV writer', () => {
    // A client name starting with "=" was written as a formula.
    expect(fn('exportInvoicesCSV')).toContain('allInvoicesCsv(')
    expect(fn('exportSelectedCSV')).toContain('selectedInvoicesCsv(')
    expect(code).not.toMatch(/lines\.join\(/)
  })
})

describe('amounts in the invoice\'s own currency', () => {
  it('the WhatsApp text is told the currency', () => {
    // A $500 invoice was shared as "₹500".
    expect(fn('shareOnWhatsApp')).toMatch(/currency:\s+inv\.currency/)
  })

  it('Generate refuses tasks in two currencies instead of adding them up', () => {
    expect(code).toContain('selectionTotal(')
    expect(fn('createFromGenTasks')).toContain('generateSelectionRefusal(')
  })

  it('"owed" on the list is the open balance, not the invoice total', () => {
    // Drafts and cancelled invoices were counted as due.
    expect(code.match(/outstandingAmount\(/g)?.length ?? 0).toBeGreaterThanOrEqual(4)
  })
})

describe('creating an invoice', () => {
  it('a New invoice that cannot save its lines is taken back, not left empty', () => {
    const body = fn('createManualInvoiceImpl')
    expect(body).toContain('manualInvoiceRefusal(')
    expect(body).toContain('deleteInvoiceAction(')
  })

  it('so is one made from tasks', () => {
    expect(fn('createFromGenTasks')).toContain('deleteInvoiceAction(')
  })
})

describe('the pay panel', () => {
  it('says when the amount is more than the balance', () => {
    expect(code).toContain('paymentExcess(')
  })

  it('has no bin on a payment row that can only refuse', () => {
    expect(code).not.toContain('deletePayment')
  })
})

describe('controls that used to show on hover only', () => {
  it('also show to the keyboard and on a touch screen', () => {
    const hoverOnly = code.split('\n').filter(l => /opacity-0/.test(l) && /group-hover:opacity-/.test(l))
    expect(hoverOnly.length).toBeGreaterThan(0)
    const hidden = hoverOnly.filter(l => !/focus-visible:opacity-/.test(l) || !/\[@media\(hover:none\)\]:opacity-/.test(l))
    expect(hidden.map(l => l.trim().slice(0, 120))).toEqual([])
  })
})

describe('fields', () => {
  it('every box and picker has a name', () => {
    // 34 of 47 had none: a screen reader said "edit text" for a price.
    const unnamed = tags(['input', 'textarea', 'select', 'Select', 'AppSelect']).filter(tag => {
      if (/type="(checkbox|hidden|file|radio)"/.test(tag)) return false
      if (/aria-label(ledby)?=/.test(tag)) return false
      const id = tag.match(/\bid="([^"]+)"/)?.[1]
      if (id && code.includes(`htmlFor="${id}"`)) return false
      if (/\bid=\{/.test(tag)) return false
      return true
    })
    expect(unnamed.map(tag => tag.slice(0, 120))).toEqual([])
  })
})
