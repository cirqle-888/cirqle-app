import { describe, expect, it } from 'vitest'
import { exportCoverageNote, INVOICE_LIST_LIMIT } from './list-limit'

describe('what "Export all invoices" covers', () => {
  it('says nothing while every invoice is loaded', () => {
    expect(exportCoverageNote(0)).toBeNull()
    expect(exportCoverageNote(INVOICE_LIST_LIMIT - 1)).toBeNull()
  })

  it('says the file is the newest ones when the page is at its limit', () => {
    const note = exportCoverageNote(INVOICE_LIST_LIMIT)
    expect(note).toContain(`newest ${INVOICE_LIST_LIMIT}`)
    expect(note).toContain('Older invoices are not in it')
  })
})
