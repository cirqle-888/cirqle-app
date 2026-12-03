/**
 * Design previews — turning a PDF or a set of pictures into a booklet zip, in
 * the staff member's own browser. See booklet.ts for what a booklet is.
 *
 * Browser only: it draws on a canvas. The PDF reader is loaded when a PDF is
 * picked, not before, so the client page does not carry it.
 */
import JSZip from 'jszip'
import {
  BOOKLET_JPEG_QUALITY, BOOKLET_MAX_PAGES, bookletHtml, bookletPagePath, bookletPageSize, bookletSource, type BookletPage,
} from './booklet'
import { MAX_UNPACKED_BYTES, MAX_ZIP_BYTES, formatBytes } from './rules'

export type BookletResult = { ok: true; file: File; pages: number } | { ok: false; error: string }

const TOO_BIG = `The pages come to more than ${formatBytes(Math.min(MAX_ZIP_BYTES, MAX_UNPACKED_BYTES))}. Use fewer pages, or export the PDF at a smaller size.`

const jpegOf = (canvas: HTMLCanvasElement) => new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', BOOKLET_JPEG_QUALITY))

function canvasOf(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const ctx = canvas.getContext('2d')
  // JPEG has no transparency: what is see-through becomes paper.
  if (ctx) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height) }
  return { canvas, ctx }
}

type Drawn = { blob: Blob; page: BookletPage }

async function pdfPages(file: File, onStep: (text: string) => void): Promise<Drawn[] | string> {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  let doc
  try {
    doc = await task.promise
  } catch (cause) {
    return (cause as { name?: string })?.name === 'PasswordException'
      ? 'That PDF is locked with a password. Export it without one.'
      : 'That PDF could not be read. Export it again and retry.'
  }
  try {
    if (doc.numPages > BOOKLET_MAX_PAGES) return `That PDF has ${doc.numPages} pages. A booklet takes up to ${BOOKLET_MAX_PAGES}.`
    const out: Drawn[] = []
    for (let i = 1; i <= doc.numPages; i++) {
      onStep(`Preparing page ${i} of ${doc.numPages}…`)
      const page = await doc.getPage(i)
      const base = page.getViewport({ scale: 1 })
      // Drawn larger than it prints (a PDF point is 1/72 inch), then held to the page limit.
      const size = bookletPageSize(base.width * 3, base.height * 3)
      const viewport = page.getViewport({ scale: size.width / base.width })
      const { canvas, ctx } = canvasOf(size.width, size.height)
      if (!ctx) return 'This browser could not draw the pages.'
      await page.render({ canvas, canvasContext: ctx, viewport }).promise
      const blob = await jpegOf(canvas)
      page.cleanup()
      canvas.width = 0; canvas.height = 0
      if (!blob) return 'This browser could not draw the pages.'
      out.push({ blob, page: size })
    }
    return out
  } finally {
    void task.destroy()
  }
}

async function imagePages(files: File[], onStep: (text: string) => void): Promise<Drawn[] | string> {
  const out: Drawn[] = []
  for (let i = 0; i < files.length; i++) {
    onStep(`Preparing page ${i + 1} of ${files.length}…`)
    let bitmap: ImageBitmap
    try { bitmap = await createImageBitmap(files[i]) } catch { return `"${files[i].name}" could not be opened as a picture.` }
    const size = bookletPageSize(bitmap.width, bitmap.height)
    const { canvas, ctx } = canvasOf(size.width, size.height)
    if (!ctx) { bitmap.close(); return 'This browser could not draw the pages.' }
    ctx.drawImage(bitmap, 0, 0, size.width, size.height)
    bitmap.close()
    const blob = await jpegOf(canvas)
    canvas.width = 0; canvas.height = 0
    if (!blob) return 'This browser could not draw the pages.'
    out.push({ blob, page: size })
  }
  return out
}

/** One PDF, or pictures, made into a design zip whose pages turn. */
export async function buildBooklet(files: File[], title: string, onStep: (text: string) => void): Promise<BookletResult> {
  const source = bookletSource(files)
  if (source.kind === 'bad') return { ok: false, error: source.error }
  if (source.kind === 'zip') return { ok: false, error: 'That is already a design zip.' }
  try {
    const drawn = source.kind === 'pdf' ? await pdfPages(files[0], onStep) : await imagePages(source.order.map(i => files[i]), onStep)
    if (typeof drawn === 'string') return { ok: false, error: drawn }
    if (drawn.length === 0) return { ok: false, error: 'There are no pages in that file.' }
    const total = drawn.reduce((sum, d) => sum + d.blob.size, 0)
    if (total > Math.min(MAX_ZIP_BYTES, MAX_UNPACKED_BYTES) - 512 * 1024) return { ok: false, error: TOO_BIG }

    onStep('Packing the pages…')
    const zip = new JSZip()
    zip.file('index.html', bookletHtml({ title, pages: drawn.map(d => d.page) }))
    drawn.forEach((d, i) => zip.file(bookletPagePath(i), d.blob))
    // JPEGs do not shrink again: stored as they are.
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' })
    if (blob.size > MAX_ZIP_BYTES) return { ok: false, error: TOO_BIG }
    const stem = files[0].name.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '-').slice(0, 60) || 'booklet'
    return { ok: true, file: new File([blob], `${stem}-booklet.zip`, { type: 'application/zip' }), pages: drawn.length }
  } catch {
    return { ok: false, error: 'The pages could not be prepared. Try again, or try a smaller file.' }
  }
}
