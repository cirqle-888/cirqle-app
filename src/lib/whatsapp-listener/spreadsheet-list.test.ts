import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { asListMessage, isSpreadsheet, sheetRowsAsText, spreadsheetText } from './spreadsheet-list'
import { priceListSize } from './offer-plan'
import type { ListenerMessage } from './rules'

const msg = (over: Partial<ListenerMessage>): ListenerMessage => ({
  event: 'message.received', sessionId: 's', id: 'm1', chatId: 'g@g.us', isGroup: true, fromMe: false,
  type: 'text', body: '', senderId: 'p', senderPhone: '', senderName: 'Shifu', media: null, sentAtMs: null, ...over,
})

function xlsxBase64(rows: unknown[][]): string {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Offer')
  return Buffer.from(XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer).toString('base64')
}

describe('spreadsheet price lists', () => {
  it('knows a spreadsheet by type or name', () => {
    expect(isSpreadsheet('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'x')).toBe(true)
    expect(isSpreadsheet('application/octet-stream', 'ABRAJ NEW OFFER DEC.xlsx')).toBe(true)
    expect(isSpreadsheet('text/csv', '')).toBe(true)
    expect(isSpreadsheet('application/pdf', 'flyer.pdf')).toBe(false)
  })

  it('puts the price at the end and skips serial numbers and empty rows', () => {
    const text = sheetRowsAsText([
      ['SL', 'ITEM', 'PRICE'],
      [1, 'SIF DETERGENT POWDER 2.5KG', 4.99],
      [2, 'KLEENEX FACIAL TISSUES', '7.99'],
      [],
      [3, 'Tomato kg', 2, 3.9],
      [null, 12, 45],
      ['Example: Sif Detergent Powder 2.5kg', 5.99, 4.99],
      ['1. One product per row'],
    ])
    expect(text.split('\n')).toEqual([
      'SL ITEM PRICE',
      'SIF DETERGENT POWDER 2.5KG 4.99',
      'KLEENEX FACIAL TISSUES 7.99',
      'Tomato kg 3.90',
    ])
  })

  it('reads a real xlsx file into a list the offer planner accepts', () => {
    const rows = [['ITEM', 'PRICE'], ...Array.from({ length: 6 }, (_, i) => [`Product ${i + 1}`, 1.99 + i])]
    const text = spreadsheetText(Buffer.from(xlsxBase64(rows), 'base64'))
    expect(text.split('\n')).toHaveLength(7)
    expect(priceListSize(text)).toBe(6)
  })

  it('turns a spreadsheet message into a text list and leaves others alone', () => {
    const data = xlsxBase64([['Sugar 1kg', 2.99], ['Rice 5kg', 19.99]])
    const m = msg({ type: 'document', body: 'Date 17 to 20', media: { mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: 'offer.xlsx', dataBase64: data, omitted: false } })
    const out = asListMessage(m)
    expect(out.type).toBe('text')
    expect(out.body).toBe('Date 17 to 20\nSugar 1kg 2.99\nRice 5kg 19.99')
    expect(out.media).toBeNull()
    const pdf = msg({ type: 'document', media: { mimetype: 'application/pdf', filename: 'a.pdf', dataBase64: 'AAAA', omitted: false } })
    expect(asListMessage(pdf)).toBe(pdf)
    expect(asListMessage(msg({ body: 'hi' })).body).toBe('hi')
  })
})
