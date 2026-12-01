/**
 * Print in the phone app: the page or document becomes a PDF.
 *
 * The app's WebView has no print dialog. window.print() does nothing there,
 * and the "Print" buttons that write a document into a new tab (statements,
 * payslips, reports) left nothing behind. On native, native-files.ts sends
 * both here instead. The document is laid out at A4 width in an off-screen
 * frame with its print styles applied, drawn page by page, saved as a PDF and
 * handed to the share sheet. There the person can print it (Android's print
 * service), save it or send it.
 *
 * Invoices and quotations do not come here: their Print button on the phone
 * uses the dedicated invoice PDF (lib/invoices/download-pdf.ts), which never
 * splits a row across pages.
 *
 * chooseBreaks is pure and tested; the rest needs a browser.
 */

import { todayISO } from '@/lib/utils/local-date'

/** A4 at 96 CSS px per inch. */
export const PAGE_W = 794
export const PAGE_H = 1123
/** A page break may move up this far from the page's foot to land between blocks. */
const MAX_PULL_UP = Math.round(PAGE_H * 0.35)
const SCALE = 2

/**
 * Where each page starts and ends, in CSS px from the top of the document.
 * A page ends at the lowest block boundary (`soft`) that is not more than
 * MAX_PULL_UP above its foot, so a table row or a paragraph is not cut in
 * half. Otherwise it is cut at the foot. A `forced` break (CSS break-before:
 * page) always starts a new page.
 */
export function chooseBreaks(total: number, soft: readonly number[], forced: readonly number[] = []): [number, number][] {
  const height = Math.max(0, Math.ceil(total))
  if (height === 0) return [[0, PAGE_H]]
  const softs = [...new Set(soft.map(Math.round))].filter(y => y > 0 && y < height).sort((a, b) => a - b)
  const hard = [...new Set(forced.map(Math.round))].filter(y => y > 0 && y < height).sort((a, b) => a - b)
  const pages: [number, number][] = []
  let start = 0
  while (start < height) {
    const foot = start + PAGE_H
    const nextForced = hard.find(y => y > start && y <= foot)
    let end: number
    if (nextForced !== undefined) end = nextForced
    else if (foot >= height) end = height
    else {
      const fit = softs.filter(y => y > start && y <= foot && y >= foot - MAX_PULL_UP)
      end = fit.length ? fit[fit.length - 1] : foot
    }
    pages.push([start, end])
    start = end
  }
  return pages
}

// ── Browser-only below ───────────────────────────────────────────────────────

/** Elements that are best kept whole: their bottoms are where a page may end. */
const BLOCKS = 'tr, li, p, h1, h2, h3, h4, h5, h6, img, figure, pre, blockquote, dl, table, section, article, header, footer, hr, [class*="card"], [class*="row"]'

/** Apply the document's print styles and drop its screen-only ones, as the print dialog would. */
export function emulatePrintMedia(doc: Document): void {
  const printCss: string[] = []
  type Group = { cssRules: CSSRuleList; deleteRule: (i: number) => void; selectorText?: string }
  // `inside` is the selector of a style rule the block is nested in (CSS nesting), if any.
  const walk = (group: Group, inside = '') => {
    for (let i = group.cssRules.length - 1; i >= 0; i--) {
      const rule = group.cssRules[i] as CSSRule & { media?: MediaList; cssRules?: CSSRuleList }
      if (rule.media && rule.cssRules) {
        const media = rule.media.mediaText.toLowerCase()
        const print = /\bprint\b/.test(media)
        const screen = /\bscreen\b/.test(media)
        if (print && !screen) {
          // Unwrap: the body of a print-only block now applies.
          const body = Array.from(rule.cssRules).map(r => r.cssText).join('\n')
          printCss.push(inside ? `${inside}{${body}}` : body)
          group.deleteRule(i)
        } else if (screen && !print && !/\bnot\b/.test(media)) {
          group.deleteRule(i)
        } else walk(rule as unknown as Group, inside)
      } else if (rule.cssRules) {
        const sel = (rule as CSSRule & { selectorText?: string }).selectorText
        walk(rule as unknown as Group, sel ?? inside)
      }
    }
  }
  for (const sheet of Array.from(doc.styleSheets)) {
    try { walk(sheet as unknown as Group) } catch { /* a cross-site sheet cannot be read */ }
  }
  const style = doc.createElement('style')
  style.textContent = printCss.join('\n')
  doc.head.appendChild(style)
}

async function loadFrame(html: string): Promise<{ frame: HTMLIFrameElement; doc: Document }> {
  const frame = document.createElement('iframe')
  // Scripts stay off: print documents carry an "autoprint" script, and an app
  // page snapshot carries the whole app.
  frame.setAttribute('sandbox', 'allow-same-origin')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = `position:fixed;top:0;left:-100000px;width:${PAGE_W}px;height:${PAGE_H}px;border:0;`
  document.body.appendChild(frame)
  const doc = frame.contentDocument
  if (!doc) { frame.remove(); throw new Error('Could not create the print frame') }
  doc.open()
  doc.write(html.replace(/<script\b[\s\S]*?<\/script>/gi, ''))
  doc.close()
  await new Promise<void>(resolve => {
    if (doc.readyState === 'complete') { resolve(); return }
    frame.addEventListener('load', () => resolve(), { once: true })
    setTimeout(resolve, 4000)
  })
  await Promise.race([
    Promise.all([
      (doc as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready ?? Promise.resolve(),
      ...Array.from(doc.images).map(img => (img.complete ? Promise.resolve() : new Promise<void>(r => { img.onload = () => r(); img.onerror = () => r() }))),
    ]),
    new Promise<void>(r => setTimeout(r, 4000)),
  ])
  emulatePrintMedia(doc)
  doc.documentElement.style.background = '#ffffff'
  frame.style.height = `${Math.max(PAGE_H, doc.documentElement.scrollHeight)}px`
  return { frame, doc }
}

function breakPoints(doc: Document): { soft: number[]; forced: number[] } {
  const soft: number[] = []
  const forced: number[] = []
  const view = doc.defaultView
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>(BLOCKS))) {
    const r = el.getBoundingClientRect()
    if (r.height > 0 && r.height < PAGE_H) soft.push(r.bottom)
  }
  for (const el of Array.from(doc.body.querySelectorAll<HTMLElement>('*'))) {
    const cs = view?.getComputedStyle(el)
    if (!cs) continue
    if (cs.breakBefore === 'page' || cs.pageBreakBefore === 'always') forced.push(el.getBoundingClientRect().top)
    if (cs.breakAfter === 'page' || cs.pageBreakAfter === 'always') forced.push(el.getBoundingClientRect().bottom)
  }
  return { soft, forced }
}

/** Lay out an HTML document at A4 width and return it as a paged PDF. */
export async function htmlToPdfBlob(html: string): Promise<Blob> {
  const { frame, doc } = await loadFrame(html)
  try {
    const [{ default: html2canvas }, { default: JsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')])
    const total = doc.documentElement.scrollHeight
    const { soft, forced } = breakPoints(doc)
    const pdf = new JsPDF({ orientation: 'portrait', unit: 'px', format: 'a4', compress: true })
    const pdfW = pdf.internal.pageSize.getWidth()
    const pdfH = pdf.internal.pageSize.getHeight()
    const pages = chooseBreaks(total, soft, forced)
    for (let i = 0; i < pages.length; i++) {
      const [top, bottom] = pages[i]
      // One page at a time: a whole long document in one canvas is past what a phone will draw.
      const canvas = await html2canvas(doc.body, {
        x: 0, y: top, width: PAGE_W, height: bottom - top,
        windowWidth: PAGE_W, windowHeight: total, scrollX: 0, scrollY: 0,
        scale: SCALE, useCORS: true, backgroundColor: '#ffffff', logging: false,
      })
      if (i > 0) pdf.addPage()
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.88), 'JPEG', 0, 0, pdfW, Math.min(pdfH, pdfW * ((bottom - top) / PAGE_W)), undefined, 'FAST')
    }
    return pdf.output('blob') as Blob
  } finally {
    frame.remove()
  }
}

const titleOf = (html: string, fallback: string) =>
  (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim() || fallback

let busy = false

async function toPdfAndShare(html: string, name: string): Promise<void> {
  if (busy) return
  busy = true
  const { deliverFile, nativeNotice } = await import('./native-files')
  try {
    nativeNotice('Preparing PDF…', 2500)
    const blob = await htmlToPdfBlob(html)
    await deliverFile(blob, `${name}.pdf`)
  } catch (e) {
    console.error('Could not make the PDF', e)
    nativeNotice('Could not make the PDF. Please try again.', 5000)
  } finally {
    busy = false
  }
}

/** A print document (what the site would write into a print tab), as a PDF in the share sheet. */
export function printHtml(html: string): Promise<void> {
  return toPdfAndShare(html, titleOf(html, 'Document'))
}

/** The page on screen, printed: a PDF of it, laid out at A4 with its print styles, in the share sheet. */
export function printCurrentPage(): Promise<void> {
  const html = `<!doctype html>${document.documentElement.outerHTML}`
  // Every page shares one <title>; the page's own heading names the file ("Ad Funds 2026-12-01").
  const heading = document.querySelector('main h1, h1')?.textContent?.replace(/\s+/g, ' ').trim()
  return toPdfAndShare(html, `${heading || 'Cirqle'} ${todayISO()}`)
}
