'use client'

import { useEffect, useRef, useState } from 'react'
import { Loader2, ZoomIn, ZoomOut } from 'lucide-react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'

/**
 * A PDF drawn inside the app, page by page.
 *
 * Android's WebView has no PDF reader, so a PDF used to get a card that sent
 * the person to Chrome — which sat on a blank grey page while a large file
 * came down. Here the file is fetched with its progress on screen and each
 * page is drawn as it scrolls into view.
 *
 * The worker file in /public/pdfjs is copied from the pdfjs-dist version
 * pinned in package.json (legacy build, for older WebViews). Change one, copy
 * the other: `cp node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs public/pdfjs/`.
 */
const WORKER_SRC = '/pdfjs/pdf.worker.min.mjs'
/** The most pixels one page's canvas may hold: past this a phone runs out of memory. */
const MAX_CANVAS_PIXELS = 8_000_000

export function PdfPages({ url, onBlob, onFail }: {
  url: string
  /** The bytes, once down: sharing then needs no second download. */
  onBlob?: (blob: Blob) => void
  /** The file could not be read or drawn: the caller shows its card instead. */
  onFail: () => void
}) {
  const [progress, setProgress] = useState<number | null>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [zoom, setZoom] = useState(1)
  // Latest callbacks without restarting the download when a parent re-renders.
  const onBlobRef = useRef(onBlob)
  const onFailRef = useRef(onFail)
  useEffect(() => { onBlobRef.current = onBlob; onFailRef.current = onFail })

  useEffect(() => {
    let gone = false
    let loaded: PDFDocumentProxy | null = null
    const stop = new AbortController()
    void (async () => {
      try {
        const res = await fetch(url, { signal: stop.signal })
        if (!res.ok) throw new Error(String(res.status))
        const total = Number(res.headers.get('content-length')) || 0
        const chunks: BlobPart[] = []
        const reader = res.body?.getReader()
        if (reader) {
          let got = 0
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            chunks.push(value)
            got += value.byteLength
            if (total && !gone) setProgress(Math.min(1, got / total))
          }
        } else {
          chunks.push(await res.arrayBuffer())
        }
        const blob = new Blob(chunks, { type: 'application/pdf' })
        if (gone) return
        onBlobRef.current?.(blob)
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
        pdfjs.GlobalWorkerOptions.workerSrc = WORKER_SRC
        loaded = await pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise
        if (gone) { void loaded.destroy(); return }
        setDoc(loaded)
      } catch {
        if (!gone) onFailRef.current()
      }
    })()
    return () => { gone = true; stop.abort(); void loaded?.destroy() }
  }, [url])

  if (!doc) {
    return (
      <div role="status" className="flex flex-col items-center gap-3 text-white/80">
        <Loader2 className="h-6 w-6 animate-spin" />
        <p className="text-xs">{progress === null ? 'Opening…' : progress < 1 ? `Downloading ${Math.round(progress * 100)}%` : 'Opening…'}</p>
        {progress !== null && (
          <div className="h-1 w-40 overflow-hidden rounded-full bg-white/15">
            <div className="h-full rounded-full bg-white" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
      </div>
    )
  }

  const zoomBtn = 'flex h-10 w-10 items-center justify-center rounded-full bg-black/70 text-white shadow disabled:opacity-40'
  return (
    <>
      <div className="h-full w-full overflow-auto bg-neutral-700" data-pdf-scroll>
        <div className="mx-auto flex flex-col gap-2 py-2" style={{ width: `${zoom * 100}%` }}>
          {Array.from({ length: doc.numPages }, (_, i) => (
            <PdfPage key={i} doc={doc} number={i + 1} zoom={zoom} onFail={i === 0 ? onFail : undefined} />
          ))}
        </div>
      </div>
      <div className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 flex items-center gap-2">
        {doc.numPages > 1 && <span className="rounded-full bg-black/70 px-2.5 py-1 text-xs text-white">{doc.numPages} pages</span>}
        <button type="button" className={zoomBtn} aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(z => Math.max(1, z - 1))}><ZoomOut className="h-4 w-4" /></button>
        <button type="button" className={zoomBtn} aria-label="Zoom in" disabled={zoom >= 4} onClick={() => setZoom(z => Math.min(4, z + 1))}><ZoomIn className="h-4 w-4" /></button>
      </div>
    </>
  )
}

/** One page: holds its place from the start, is drawn when near the screen, and lets go of its pixels when far. */
function PdfPage({ doc, number, zoom, onFail }: { doc: PDFDocumentProxy; number: number; zoom: number; onFail?: () => void }) {
  const holder = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(number === 1)
  const [ratio, setRatio] = useState(1.414)
  const [drawn, setDrawn] = useState(false)

  useEffect(() => {
    const el = holder.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: '800px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!near) return
    let gone = false
    let task: RenderTask | null = null
    const el = canvas.current
    void (async () => {
      try {
        const page = await doc.getPage(number)
        if (gone || !el || !holder.current) return
        const base = page.getViewport({ scale: 1 })
        setRatio(base.height / base.width)
        const cssWidth = holder.current.clientWidth || window.innerWidth
        let scale = (cssWidth * Math.min(window.devicePixelRatio || 1, 2)) / base.width
        const pixels = base.width * scale * base.height * scale
        if (pixels > MAX_CANVAS_PIXELS) scale *= Math.sqrt(MAX_CANVAS_PIXELS / pixels)
        const viewport = page.getViewport({ scale })
        el.width = Math.floor(viewport.width)
        el.height = Math.floor(viewport.height)
        const ctx = el.getContext('2d')
        if (!ctx) throw new Error('no canvas')
        task = page.render({ canvasContext: ctx, viewport })
        await task.promise
        if (!gone) setDrawn(true)
      } catch (e) {
        // Cancelled because the page scrolled away or the zoom changed: not a failure.
        if (!gone && (e as { name?: string })?.name !== 'RenderingCancelledException') onFail?.()
      }
    })()
    return () => {
      gone = true
      task?.cancel()
      // Give the pixels back; the box keeps the page's place.
      if (el) { el.width = 0; el.height = 0 }
      setDrawn(false)
    }
  }, [near, doc, number, zoom, onFail])

  return (
    <div ref={holder} className="relative w-full bg-white" style={{ aspectRatio: `1 / ${ratio}` }}>
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
      {!drawn && near && <Loader2 role="status" aria-label="Loading page" className="absolute left-1/2 top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 animate-spin text-black/40" />}
    </div>
  )
}
