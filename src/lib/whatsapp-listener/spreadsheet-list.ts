/**
 * WhatsApp listener — a client's price list sent as an Excel or CSV file.
 *
 * Clients such as Al Nahda send their offer lists as .xlsx files, which the
 * listener used to skip ("documents are not read"). This turns the file into
 * the same "name price" lines a typed list has, so the offer-plan and request
 * flows treat it exactly like a pasted list. Nothing here stores or sends
 * anything.
 */
import * as XLSX from 'xlsx'
import type { ListenerMessage } from './rules'

const SHEET_MIME = /(spreadsheet|ms-excel|csv|officedocument\.spreadsheetml)/i
const SHEET_EXT = /\.(xlsx|xlsm|xls|csv)$/i
/** More lines than any flyer needs: a runaway sheet must not flood the notes. */
export const MAX_SHEET_LINES = 400

export function isSpreadsheet(mime: string | null | undefined, filename: string | null | undefined): boolean {
  return SHEET_MIME.test(mime || '') || SHEET_EXT.test(filename || '')
}

const isNumberCell = (v: unknown): boolean =>
  typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && /^\s*(?:rs\.?|aed|₹)?\s*\d{1,6}(?:\.\d{1,3})?\s*$/i.test(v)

const num = (v: unknown): number => Number(String(v).replace(/[^\d.]/g, ''))

/** 4.99 stays 4.99, 5 stays 5, 4.9 becomes 4.90 (how prices are written on flyers). */
function priceText(n: number): string {
  if (Number.isInteger(n)) return String(n)
  return n.toFixed(2)
}

/**
 * One line per row: the row's words, then its price at the end.
 * The price is the last number with decimals in the row (a serial number or a
 * quantity column is ignored), or the last number when none has decimals.
 * Rows with no words (totals, blank lines) are left out.
 */
export function sheetRowsAsText(rows: unknown[][]): string {
  const out: string[] = []
  for (const row of rows) {
    const cells = (row || []).filter(c => c !== null && c !== undefined && String(c).trim() !== '')
    const words = cells.filter(c => !isNumberCell(c)).map(c => String(c).replace(/\s+/g, ' ').trim()).filter(Boolean)
    // The template's grey example row, and its "How to fill" notes, are not products.
    if (!words.length || /^(example\b|how to fill|\d+\.\s)/i.test(words[0])) continue
    const nums = cells.filter(isNumberCell).map(num).filter(n => Number.isFinite(n) && n > 0)
    const decimal = nums.filter(n => !Number.isInteger(n))
    const price = decimal.length ? decimal[decimal.length - 1] : nums.length > 1 ? nums[nums.length - 1] : nums[0]
    out.push(price !== undefined ? `${words.join(' ')} ${priceText(price)}` : words.join(' '))
    if (out.length >= MAX_SHEET_LINES) break
  }
  return out.join('\n')
}

/** Every sheet of the workbook as list lines, sheets one after another. '' when it cannot be read. */
export function spreadsheetText(bytes: ArrayBuffer | Uint8Array): string {
  try {
    const book = XLSX.read(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { type: 'array' })
    const parts = book.SheetNames.map(name => {
      const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, raw: true, blankrows: false })
      return sheetRowsAsText(rows as unknown[][])
    }).filter(Boolean)
    return parts.join('\n').split('\n').slice(0, MAX_SHEET_LINES).join('\n')
  } catch {
    return ''
  }
}

/**
 * The message as a typed list when it is a spreadsheet the gateway passed on,
 * otherwise the message unchanged. The caption (often the offer date) comes first.
 */
export function asListMessage(m: ListenerMessage): ListenerMessage {
  if (m.type !== 'document' || !m.media?.dataBase64 || !isSpreadsheet(m.media.mimetype, m.media.filename)) return m
  const text = spreadsheetText(Buffer.from(m.media.dataBase64, 'base64'))
  if (!text) return m
  return { ...m, type: 'text', body: [m.body.trim(), text].filter(Boolean).join('\n'), media: null }
}
