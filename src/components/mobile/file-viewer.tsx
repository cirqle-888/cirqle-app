'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, ExternalLink, FileText, Loader2, Share2, X } from 'lucide-react'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'
import { useBackClose } from '@/lib/mobile/back-stack'
import { extOf, fileKind, setFileViewer, type FileKind, type FileLink } from '@/lib/mobile/file-links'
import { isAndroid, isNative } from '@/lib/native'
import { deliverFile, openInBrowser } from '@/lib/native-files'
import { ZoomImage } from '@/components/ui/zoom-image'
import { PdfPages } from './pdf-pages'

/**
 * Files open here, inside the app.
 *
 * In the phone app a tap on an attachment used to hand the address to the
 * phone's browser: the app went to the background, the file opened in Chrome,
 * and getting back was up to the person. Now a picture, a video, a voice or
 * music file and a text file are shown on this screen; anything the app cannot
 * draw (a Word file, a zip) gets a card with one clear action that hands it to
 * the phone. A PDF on Android, whose WebView has no PDF reader, is drawn page
 * by page (pdf-pages); only if that fails does it get the card.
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
  /** The file's bytes when the viewer already has them (a PDF drawn here). */
  const held = useRef<Blob | null>(null)
  const [pdfFailed, setPdfFailed] = useState(false)
  const failPdf = useCallback(() => setPdfFailed(true), [])
  const holdBlob = useCallback((blob: Blob) => { held.current = blob }, [])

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
      let blob = held.current
      if (!blob) {
        const res = await fetch(file.url)
        if (!res.ok) throw new Error(String(res.status))
        blob = await res.blob()
      }
      if (!(await deliverFile(blob, file.name))) setNotice('Could not save the file. Try again.')
    } catch {
      setNotice('Could not read the file here. Use “Open in browser”.')
    } finally {
      setBusy(false)
    }
  }, [busy, native, file])

  // Android's WebView has no PDF reader; everywhere else a frame shows it.
  const pdfInFrame = kind === 'pdf' && !isAndroid() && !(typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent))
  const card = broken || kind === 'other' || (kind === 'pdf' && !pdfInFrame && pdfFailed)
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
              {broken || pdfFailed ? 'This file could not be shown here.' : `${label} · opens with an app on your phone`}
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
        ) : kind === 'pdf' && !pdfInFrame ? (
          <PdfPages url={file.url} onBlob={holdBlob} onFail={failPdf} />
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
