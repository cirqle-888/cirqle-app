import { describe, it, expect } from 'vitest'
import { dataUrlToBlob, fileNameFromDisposition, fileNameFromUrl, planForLink, safeFileName } from './native-files'
import { PAGE_H, chooseBreaks } from './native-print'

const ORIGIN = 'https://app.cirqle.work'
const plan = (href: string, o: Partial<{ download: boolean; newTab: boolean }> = {}) =>
  planForLink(href, { download: false, newTab: false, origin: ORIGIN, ...o })

describe('planForLink: which links the phone app hands over as files', () => {
  it('always takes blob: and data: links, which the WebView cannot open', () => {
    expect(plan('blob:https://app.cirqle.work/1b2c')).toEqual({ kind: 'blob', url: 'blob:https://app.cirqle.work/1b2c' })
    expect(plan('data:text/csv;charset=utf-8,a%2Cb')).toEqual({ kind: 'data', url: 'data:text/csv;charset=utf-8,a%2Cb' })
  })

  it('takes a web address only when it is marked as a download', () => {
    expect(plan('https://xyz.supabase.co/storage/v1/object/sign/a.pdf?token=t', { download: true }))
      .toEqual({ kind: 'fetch', url: 'https://xyz.supabase.co/storage/v1/object/sign/a.pdf?token=t', sameOrigin: false })
    expect(plan('/dashboard/invoices', { download: true })).toEqual({ kind: 'fetch', url: `${ORIGIN}/dashboard/invoices`, sameOrigin: true })
  })

  it('takes the site\'s own /api/ routes opened in a new tab: they answer with a file, not an app page', () => {
    expect(plan('/api/social/report?clientId=c1&days=30', { newTab: true }))
      .toEqual({ kind: 'fetch', url: `${ORIGIN}/api/social/report?clientId=c1&days=30`, sameOrigin: true })
  })

  it('leaves ordinary navigation alone', () => {
    expect(plan('/dashboard/clients/abc')).toBeNull()
    expect(plan('/dashboard/clients/abc', { newTab: true })).toBeNull()
    expect(plan('https://wa.me/919999999999?text=hi', { newTab: true })).toBeNull()
    expect(plan('https://example.com/api/x', { newTab: true })).toBeNull()
    expect(plan('mailto:a@b.co', { download: true })).toBeNull()
    expect(plan('tel:+911234', { download: true })).toBeNull()
    expect(plan('')).toBeNull()
  })
})

describe('safeFileName', () => {
  it('keeps a good name as it is', () => {
    expect(safeFileName('INV-0042.pdf', 'application/pdf')).toBe('INV-0042.pdf')
  })

  it('adds the extension the type calls for when the name has none', () => {
    expect(safeFileName('Statement Nov', 'application/pdf')).toBe('Statement Nov.pdf')
    expect(safeFileName('report', 'text/csv;charset=utf-8')).toBe('report.csv')
    expect(safeFileName('sheet', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('sheet.xlsx')
  })

  it('drops folders and characters a file system refuses', () => {
    expect(safeFileName('../../etc/passwd', 'text/plain')).toBe('passwd.txt')
    expect(safeFileName('a:b*c?"d".pdf', 'application/pdf')).toBe('a_b_c_d_.pdf')
  })

  it('never returns an empty name', () => {
    expect(safeFileName('', 'application/pdf')).toBe('download.pdf')
    expect(safeFileName(null, 'application/x-unknown')).toBe('download')
  })
})

describe('fileNameFromDisposition / fileNameFromUrl', () => {
  it('reads quoted, plain and RFC 5987 names', () => {
    expect(fileNameFromDisposition('attachment; filename="sea-star-social-report.html"')).toBe('sea-star-social-report.html')
    expect(fileNameFromDisposition('attachment; filename=report.csv')).toBe('report.csv')
    expect(fileNameFromDisposition("attachment; filename*=UTF-8''Statement%20Nov.pdf")).toBe('Statement Nov.pdf')
    expect(fileNameFromDisposition(null)).toBe('')
    expect(fileNameFromDisposition('inline')).toBe('')
  })

  it('takes the last path segment of a URL, decoded', () => {
    expect(fileNameFromUrl('https://x.supabase.co/storage/v1/object/sign/files/Brief%20v2.pdf?token=t')).toBe('Brief v2.pdf')
    expect(fileNameFromUrl('not a url')).toBe('')
  })
})

describe('dataUrlToBlob', () => {
  it('decodes base64 and plain data URLs with their type', async () => {
    const b64 = dataUrlToBlob('data:application/pdf;base64,JVBERi0=')!
    expect(b64.type).toBe('application/pdf')
    expect(await b64.text()).toBe('%PDF-')
    const plain = dataUrlToBlob('data:text/csv;charset=utf-8,a%2Cb%0A1%2C2')!
    expect(plain.type).toBe('text/csv;charset=utf-8')
    expect(await plain.text()).toBe('a,b\n1,2')
  })

  it('is null for anything else', () => {
    expect(dataUrlToBlob('https://app.cirqle.work/a.pdf')).toBeNull()
  })
})

describe('chooseBreaks: pages of a printed document', () => {
  it('is one page for a short document', () => {
    expect(chooseBreaks(800, [100, 400])).toEqual([[0, 800]])
  })

  it('ends a page at the last block boundary near its foot, so no row is cut', () => {
    const pages = chooseBreaks(2000, [300, 1000, 1100, 1500])
    expect(pages[0]).toEqual([0, 1100])
    expect(pages[1]).toEqual([1100, 2000])
  })

  it('cuts at the foot when no boundary is close enough', () => {
    expect(chooseBreaks(2500, [100])[0]).toEqual([0, PAGE_H])
  })

  it('starts a new page at a forced break', () => {
    expect(chooseBreaks(1500, [700], [600])).toEqual([[0, 600], [600, 1500]])
  })

  it('covers the whole document with no gaps or overlaps, however long', () => {
    const soft = Array.from({ length: 300 }, (_, i) => i * 37 + 20)
    const pages = chooseBreaks(11_000, soft)
    expect(pages[0][0]).toBe(0)
    expect(pages[pages.length - 1][1]).toBe(11_000)
    for (let i = 1; i < pages.length; i++) expect(pages[i][0]).toBe(pages[i - 1][1])
    for (const [a, b] of pages) { expect(b).toBeGreaterThan(a); expect(b - a).toBeLessThanOrEqual(PAGE_H) }
  })
})
