'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, ExternalLink, FileText, Loader2, Share2, X } from 'lucide-react'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'
import { useBackClose } from '@/lib/mobile/back-stack'
import { extOf, fileKind, setFileViewer, type FileKind, type FileLink } from '@/lib/mobile/file-links'
import { isAndroid, isNative } from '@/lib/native'
import { deliverFile, openInBrowser } from '@/lib/native-files'

/**
 * Files open here, inside the app.
 *
 * In the phone app a tap on an attachment used to hand the address to the
 * phone's browser: the app went to the background, the file opened in Chrome,
 * and getting back was up to the person. Now a picture, a video, a voice or
 * music file and a text file are shown on this screen; anything the app cannot
 * draw (a Word file, a zip, and a PDF on Android, whose WebView has no PDF
 * reader) gets a card with one clear action that hands it to the phone.
 *
 * One host is mounted by the app shell. Links reach it through
 * viewFile() in lib/mobile/file-links (see native-files for which links).
 */
export function FileViewerHost() {
  const [file, setFile] = useState<FileLink | null>(null)
  useEffect(() => setFileViewer(setFile), [])
  if (!file) return null
  return <FileViewer key={file.url} file={file} onClose={() => setFile(null)} />
}

const TYPE_LABEL: Record<string, string> = {
  pdf: 'PDF document', doc: 'Word document', docx: 'Word document', xls: 'Excel sheet', xlsx: 'Excel sheet',
  ppt: 'Presentation', pptx: 'Presentation', zip: 'Zip archive', rar: 'Archive', '7z': 'Archive',
  psd: 'Photoshop file', ai: 'Illustrator file', eps: 'Vector file', csv: 'CSV file', txt: 'Text file',
}

/** The most text shown on screen; a longer file says so and offers the whole thing. */
const TEXT_LIMIT = 200_000

function FileViewer({ file, onClose }: { file: FileLink; onClose: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null)
  useScrollGuard(rootRef)
  useBackClose(true, onClose)
  const native = isNative()
  const [kind, setKind] = useState<FileKind>(file.kind)
  const [broken, setBroken] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // A stored file with no extension and no declared type: ask what it is.
  useEffect(() => {
    if (file.kind !== 'other' || file.mime || extOf(file.name)) return
    let gone = false
    fetch(file.url, { method: 'HEAD' })
      .then(res => { if (!gone && res.ok) setKind(fileKind(file.name, res.headers.get('content-type'))) })
      .catch(() => {})
    return () => { gone = true }
  }, [file])

  useEffect(() => {
    if (kind !== 'text') return
    let gone = false
    fetch(file.url)
      .then(res => { if (!res.ok) throw new Error(String(res.status)); return res.text() })
      .then(body => { if (!gone) setText(body) })
      .catch(() => { if (!gone) setBroken(true) })
    return () => { gone = true }
  }, [kind, file.url])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 3500)
    return () => clearTimeout(t)
  }, [notice])

  /** Hand the file to the phone (share sheet), or save it in a browser. */
  const save = useCallback(async () => {
    if (busy) return
    if (!native) {
      const a = document.createElement('a')
      a.href = file.url
      a.download = file.name
      a.rel = 'noopener'
      a.target = '_blank'
      document.body.appendChild(a)
      a.click()
      a.remove()
      return
    }
    setBusy(true)
    try {
      const res = await fetch(file.url)
      if (!res.ok) throw new Error(String(res.status))
      const blob = await res.blob()
      if (!(await deliverFile(blob, file.name))) setNotice('Could not save the file. Try again.')
    } catch {
      setNotice('Could not read the file here. Use “Open in browser”.')
    } finally {
      setBusy(false)
    }
  }, [busy, native, file])

  // Android's WebView has no PDF reader; everywhere else a frame shows it.
  const pdfInFrame = kind === 'pdf' && !isAndroid() && !(typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent))
  const card = broken || kind === 'other' || (kind === 'pdf' && !pdfInFrame)
  const btn = 'inline-flex items-center gap-1.5 rounded-full bg-white/10 p-2 text-white hover:bg-white/20 disabled:opacity-40'
  const label = TYPE_LABEL[extOf(file.name)] ?? (kind === 'pdf' ? 'PDF document' : 'File')

  return createPortal(
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label={file.name} data-file-viewer
      className="fixed inset-0 z-[230] flex flex-col bg-black/95 animate-in fade-in duration-150">
      <div className="flex items-center gap-1.5 px-3 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))] text-white">
        <button type="button" onClick={onClose} className={btn} aria-label="Close"><X className="h-4 w-4" /></button>
        <p className="min-w-0 flex-1 truncate px-1 text-sm">{file.name}</p>
        {!card && (
          <button type="button" onClick={() => void save()} disabled={busy} className={`${btn} pr-3`} aria-label={native ? 'Save or share' : 'Download'}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : native ? <Share2 className="h-4 w-4" /> : <Download className="h-4 w-4" />}
            <span className="text-xs font-medium">{native ? 'Share' : 'Save'}</span>
          </button>
        )}
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden pb-[env(safe-area-inset-bottom)]"
        onClick={e => { if (e.target === e.currentTarget) onClose() }}>
        {card ? (
          <div className="mx-6 w-full max-w-sm rounded-2xl bg-white/10 p-6 text-center text-white">
            <FileText className="mx-auto h-10 w-10 text-white/70" />
            <p className="mt-3 break-words text-sm font-medium">{file.name}</p>
            <p className="mt-1 text-xs text-white/60">
              {broken ? 'This file could not be shown here.' : `${label} · opens with an app on your phone`}
            </p>
            <button type="button" onClick={() => void save()} disabled={busy}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-black disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : native ? <Share2 className="h-4 w-4" /> : <Download className="h-4 w-4" />}
              {native ? 'Open or save' : 'Download'}
            </button>
            <button type="button" onClick={() => openInBrowser(file.url)}
              className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs text-white/70 hover:text-white">
              <ExternalLink className="h-3.5 w-3.5" /> Open in browser
            </button>
          </div>
        ) : kind === 'image' ? (
          <ZoomImage src={file.url} alt={file.name} onError={() => setBroken(true)} />
        ) : kind === 'video' ? (
          <video src={file.url} controls autoPlay playsInline onError={() => setBroken(true)} className="max-h-full max-w-full bg-black" />
        ) : kind === 'audio' ? (
          <audio src={file.url} controls autoPlay onError={() => setBroken(true)} className="w-[min(28rem,calc(100vw-2rem))]" />
        ) : kind === 'pdf' ? (
          <iframe src={file.url} title={file.name} className="h-full w-full border-0 bg-white" />
        ) : text === null ? (
          <Loader2 role="status" aria-label="Loading" className="h-6 w-6 animate-spin text-white/70" />
        ) : (
          <div className="h-full w-full overflow-auto bg-white px-4 py-3 text-black [color-scheme:light]">
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5">{text.slice(0, TEXT_LIMIT)}</pre>
            {text.length > TEXT_LIMIT && <p className="mt-3 text-xs text-black/60">The rest of this file is not shown. Save it to read all of it.</p>}
          </div>
        )}
        {notice && (
          <p role="status" className="absolute bottom-6 left-1/2 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-full bg-white/15 px-3 py-1.5 text-center text-xs text-white backdrop-blur">{notice}</p>
        )}
      </div>
    </div>,
    document.body,
  )
}

const MAX_ZOOM = 5
const DOUBLE_TAP_ZOOM = 2.5
const DOUBLE_TAP_MS = 280

/**
 * A picture you can pinch, double-tap and drag, the way a phone's own gallery
 * works. The transform is written straight to the element while fingers are
 * down (no render per move); it follows the fingers 1:1 and only the settle
 * after letting go is animated.
 */
function ZoomImage({ src, alt, onError }: { src: string; alt: string; onError: () => void }) {
  const ref = useRef<HTMLImageElement>(null)
  const at = useRef({ s: 1, x: 0, y: 0 })
  const g = useRef({ dist: 0, s: 1, x: 0, y: 0, px: 0, py: 0, moved: false, lastTap: 0 })

  const apply = (animate: boolean) => {
    const el = ref.current
    if (!el) return
    const { s, x, y } = at.current
    el.style.transition = animate ? 'transform 220ms cubic-bezier(0.32, 0.72, 0, 1)' : 'none'
    el.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${s})`
  }
  /** Keep the picture from being dragged off the screen. */
  const clamp = () => {
    const el = ref.current
    if (!el) return
    const t = at.current
    t.s = Math.min(MAX_ZOOM, Math.max(1, t.s))
    const maxX = (el.offsetWidth * (t.s - 1)) / 2, maxY = (el.offsetHeight * (t.s - 1)) / 2
    t.x = Math.min(maxX, Math.max(-maxX, t.x))
    t.y = Math.min(maxY, Math.max(-maxY, t.y))
  }
  const span = (e: React.TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY)

  return (
    // Signed short-lived URL — next/image cannot optimize these.
    // eslint-disable-next-line @next/next/no-img-element
    <img ref={ref} src={src} alt={alt} draggable={false} onError={onError}
      className="max-h-full max-w-full touch-none select-none object-contain will-change-transform"
      onTouchStart={e => {
        const t = at.current
        if (e.touches.length === 2) {
          g.current = { ...g.current, dist: span(e), s: t.s, moved: true }
        } else if (e.touches.length === 1) {
          g.current = { ...g.current, px: e.touches[0].clientX, py: e.touches[0].clientY, x: t.x, y: t.y, moved: false }
        }
      }}
      onTouchMove={e => {
        const t = at.current, start = g.current
        if (e.touches.length === 2 && start.dist > 0) {
          t.s = Math.min(MAX_ZOOM, Math.max(0.8, start.s * (span(e) / start.dist)))
          apply(false)
        } else if (e.touches.length === 1 && t.s > 1) {
          const dx = e.touches[0].clientX - start.px, dy = e.touches[0].clientY - start.py
          if (Math.abs(dx) + Math.abs(dy) > 6) start.moved = true
          t.x = start.x + dx
          t.y = start.y + dy
          apply(false)
        }
      }}
      onTouchEnd={e => {
        const t = at.current, start = g.current
        if (e.touches.length === 1) {
          // One finger of a pinch lifted: carry on as a drag from here.
          g.current = { ...start, dist: 0, px: e.touches[0].clientX, py: e.touches[0].clientY, x: t.x, y: t.y }
          return
        }
        if (e.touches.length > 0) return
        start.dist = 0
        const now = Date.now()
        if (!start.moved && now - start.lastTap < DOUBLE_TAP_MS) {
          at.current = t.s > 1 ? { s: 1, x: 0, y: 0 } : { s: DOUBLE_TAP_ZOOM, x: 0, y: 0 }
          start.lastTap = 0
        } else if (!start.moved) {
          start.lastTap = now
        }
        if (at.current.s <= 1.02) at.current = { s: 1, x: 0, y: 0 }
        clamp()
        apply(true)
      }}
      onDoubleClick={() => {
        at.current = at.current.s > 1 ? { s: 1, x: 0, y: 0 } : { s: DOUBLE_TAP_ZOOM, x: 0, y: 0 }
        apply(true)
      }}
    />
  )
}
