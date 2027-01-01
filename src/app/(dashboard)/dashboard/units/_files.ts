/**
 * Drawing a report as a PDF: A4, real text, one column of headings, tables and
 * notes that runs on to new pages by itself. Shared by the Profit & Loss and
 * Closing reports. Loaded only when a file is asked for.
 */

import type { jsPDF } from 'jspdf'

export const PAGE = { w: 210, h: 297, x: 16, top: 18, bottom: 280 }
export const WIDTH = PAGE.w - PAGE.x * 2
export type Rgb = [number, number, number]
export const INK: Rgb = [24, 24, 27], SOFT: Rgb = [113, 113, 122], LINE: Rgb = [228, 228, 231], RED: Rgb = [200, 30, 30], GREEN: Rgb = [4, 120, 87]
export const tone = (v: number): Rgb => (v < 0 ? RED : v > 0 ? GREEN : INK)
export const hex = (c: string | null): Rgb => {
  const m = /^#([0-9a-f]{6})$/i.exec(c ?? '')
  const n = parseInt(m ? m[1] : '7c3aed', 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** The PDF's built-in fonts have no rupee sign, long minus, curly quotes or ×. */
export const latin = (s: string) => s.replace(/[–—−]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/×/g, 'x').replace(/₹\s?/g, 'Rs ')

export const fileSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

export interface Col { head: string; w: number; right?: boolean }
export interface Cell { text: string; color?: Rgb; bold?: boolean }
/** `group`: the first cell runs across the whole row, as a small heading. */
export interface TableRow { cells: Cell[]; total?: boolean; group?: boolean }

export interface Sheet {
  doc: jsPDF
  /** Where the next thing is drawn, in mm from the top of the page. */
  y: number
  text: (s: string, x: number, at: number, o?: { size?: number; bold?: boolean; color?: Rgb; right?: boolean }) => void
  /** Cut to one line that fits. */
  fit: (s: string, w: number, size?: number, bold?: boolean) => string
  /** A new page, unless this much still fits. */
  room: (need: number) => void
  para: (s: string, size?: number, color?: Rgb) => void
  heading: (s: string, need?: number) => void
  rule: (at: number, c?: Rgb, w?: number) => void
  table: (cols: Col[], rows: TableRow[]) => void
  /** The key numbers, in one row of boxes. */
  boxes: (list: [label: string, value: string, color: Rgb][]) => void
  /** "Cirqle Works … Page 1 of 3" on every page. Call last. */
  footer: () => void
}

export async function newSheet(): Promise<Sheet> {
  const { jsPDF: Pdf } = await import('jspdf')
  const doc = new Pdf({ unit: 'mm', format: 'a4' })
  const s: Sheet = {
    doc, y: PAGE.top,
    text: (t, x, at, o = {}) => {
      doc.setFont('helvetica', o.bold ? 'bold' : 'normal')
      doc.setFontSize(o.size ?? 10)
      doc.setTextColor(...(o.color ?? INK))
      doc.text(latin(t), x, at, o.right ? { align: 'right' } : undefined)
    },
    fit: (str, w, size = 9.5, bold = false) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size)
      let t = latin(str)
      if (doc.getTextWidth(t) <= w) return t
      while (t.length > 1 && doc.getTextWidth(`${t}...`) > w) t = t.slice(0, -1)
      return `${t.trimEnd()}...`
    },
    room: need => { if (s.y + need > PAGE.bottom) { doc.addPage(); s.y = PAGE.top } },
    para: (str, size = 10, color = INK) => {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(size)
      for (const l of doc.splitTextToSize(latin(str), WIDTH) as string[]) { s.room(6); s.text(l, PAGE.x, s.y, { size, color }); s.y += size * 0.48 }
    },
    heading: (str, need = 24) => { s.y += 5; s.room(need); s.text(str, PAGE.x, s.y, { size: 12, bold: true }); s.y += 5 },
    rule: (at, c = LINE, w = 0.2) => { doc.setDrawColor(...c); doc.setLineWidth(w); doc.line(PAGE.x, at, PAGE.x + WIDTH, at) },
    table: (cols, rows) => {
      const head = () => {
        let x = PAGE.x
        for (const c of cols) { s.text(c.head, c.right ? x + c.w : x, s.y, { size: 8, color: SOFT, right: c.right }); x += c.w }
        s.y += 2; s.rule(s.y); s.y += 4.8
      }
      head()
      for (const r of rows) {
        // A group's heading is never left alone at the foot of a page.
        if (s.y + (r.group ? 12 : 4) > PAGE.bottom) { doc.addPage(); s.y = PAGE.top; head() }
        if (r.group) {
          s.text(s.fit(r.cells[0].text, WIDTH, 9.5, true), PAGE.x, s.y, { size: 9.5, bold: true })
          s.y += 2; s.rule(s.y); s.y += 4.6
          continue
        }
        if (r.total) s.rule(s.y - 4.2, INK, 0.3)
        let x = PAGE.x
        r.cells.forEach((cell, i) => {
          const c = cols[i], bold = cell.bold || r.total
          s.text(s.fit(cell.text, c.w - 2, 9.5, bold), c.right ? x + c.w : x, s.y, { size: 9.5, bold, color: cell.color, right: c.right })
          x += c.w
        })
        s.y += 2
        if (!r.total) s.rule(s.y)
        s.y += 4.6
      }
    },
    boxes: list => {
      const bw = (WIDTH - 3 * (list.length - 1)) / list.length
      list.forEach(([label, value, c], i) => {
        const x = PAGE.x + i * (bw + 3)
        doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.roundedRect(x, s.y, bw, 17, 2, 2)
        s.text(label, x + 3, s.y + 5.5, { size: 8, color: SOFT })
        s.text(value, x + 3, s.y + 12.5, { size: 13, bold: true, color: c })
      })
      s.y += 24
    },
    footer: () => {
      const pages = doc.getNumberOfPages()
      for (let i = 1; i <= pages; i++) {
        doc.setPage(i)
        s.text('Cirqle Works', PAGE.x, 289, { size: 8, color: SOFT })
        s.text(`Page ${i} of ${pages}`, PAGE.x + WIDTH, 289, { size: 8, color: SOFT, right: true })
      }
    },
  }
  return s
}

export type Row = (string | number | null)[]
export interface WorkbookSheet { name: string; widths: number[]; rows: Row[] }

/** Plain rows → an Excel file (numbers stay numbers, so Excel can add them up). */
export async function saveWorkbook(sheets: WorkbookSheet[], fileName: string): Promise<void> {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.rows)
    ws['!cols'] = s.widths.map(wch => ({ wch }))
    XLSX.utils.book_append_sheet(wb, ws, s.name)
  }
  XLSX.writeFile(wb, fileName)
}
