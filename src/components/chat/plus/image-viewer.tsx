'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Download, Loader2, Share2, X } from 'lucide-react'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'
import { useBackClose } from '@/lib/mobile/back-stack'
import { useSwipeDismiss } from '@/lib/ui/use-swipe-dismiss'
import { ZoomImage } from '@/components/ui/zoom-image'
import { prepareAttachment, saveAttachment, shareAttachment } from '@/lib/chat/attachment-media'
import { getAttachmentUrl } from '@/app/(dashboard)/dashboard/chat/actions'

export interface ViewerImage {
  id: string
  url: string
  name: string
  caption?: string
  mimeType?: string | null
  /** A link that saves the kept original, when the sender sent full quality. */
  originalUrl?: string | null
  originalSizeBytes?: number | null
}

function formatMb(bytes: number | null | undefined): string | null {
  if (!bytes) return null
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

/**
 * Full-screen picture viewer: arrows / swipe sideways between the chat's
 * pictures; Esc, Back, a tap outside or a pull down closes it. A double tap
 * (or double click) zooms in on that spot and back out; a pinch zooms too.
 * While a picture is zoomed, a drag moves it instead of changing picture or
 * closing. Save keeps the best quality there is (the kept
 * original when the sender sent one — "HD"); Share opens the phone's share
 * sheet, so a poster goes to Instagram, WhatsApp or a client in one step.
 */
export function ImageViewer({ images, startId, onClose }: { images: ViewerImage[]; startId: string; onClose: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const captionRef = useRef<HTMLParagraphElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  useScrollGuard(rootRef)
  useBackClose(true, onClose)
  const [index, setIndex] = useState(() => Math.max(0, images.findIndex(i => i.id === startId)))
  const [zoomed, setZoomed] = useState(false)
  /** Read by the touch handlers in the same touch that changed it. */
  const zoomedRef = useRef(false)
  const pinched = useRef(false)
  const onZoomChange = useCallback((z: boolean) => { zoomedRef.current = z; setZoomed(z) }, [])
  const go = useCallback((d: number) => {
    // The next picture starts unzoomed.
    onZoomChange(false)
    setIndex(i => Math.max(0, Math.min(images.length - 1, i + d)))
  }, [images.length, onZoomChange])
  // Pull the picture down to close it, as in the phone's own gallery: it
  // follows the finger while the dark backdrop and the bars fade away.
  // (Not while zoomed: then a drag moves the picture.)
  const slideAway = useSwipeDismiss(stageRef, onClose, { enabled: !zoomed, fade: [backdropRef, barRef, captionRef] })
  const img = images[index]
  const [touch, setTouch] = useState<{ x: number; y: number } | null>(null)
  const [busy, setBusy] = useState<'save' | 'share' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** A link that expired while the chat was open is fetched again, once. */
  const [fresh, setFresh] = useState<Record<string, string>>({})
  const retried = useRef(new Set<string>())

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft') go(-1)
      if (e.key === 'ArrowRight') go(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, go])

  // Get the picture ready to save or share while it is being looked at, so
  // the buttons answer at once (a picture skipped past quickly is not fetched).
  const imgRef = useRef(img)
  useEffect(() => { imgRef.current = img })
  const imgKey = img ? `${img.id}:${img.originalUrl ? 'hd' : ''}` : ''
  useEffect(() => {
    if (!imgKey) return
    const t = setTimeout(() => {
      const cur = imgRef.current
      if (cur) void prepareAttachment(cur).catch(() => { /* Save tries again */ })
    }, 500)
    return () => clearTimeout(t)
  }, [imgKey])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 3500)
    return () => clearTimeout(t)
  }, [notice])

  const refresh = (id: string) => {
    if (retried.current.has(id)) return
    retried.current.add(id)
    void getAttachmentUrl(id).then(res => { if (res.ok) setFresh(f => ({ ...f, [id]: res.data.url })) })
  }

  const run = async (what: 'save' | 'share') => {
    if (!img || busy) return
    setBusy(what)
    try {
      const outcome = what === 'save' ? await saveAttachment(img) : await shareAttachment(img)
      if (outcome === 'gallery') setNotice('Saved to your gallery.')
      else if (outcome === 'denied') setNotice('Allow Cirqle to save photos in the phone\'s settings, then try again.')
      else if (outcome === 'failed') setNotice('Could not save the picture. Try again.')
      else if (outcome === 'retry') setNotice(`Ready — tap ${what === 'save' ? 'Save' : 'Share'} again.`)
      else if (outcome === 'saved' && what === 'share') setNotice('Saved — share it from the file.')
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not save the picture. Try again.')
    } finally {
      setBusy(null)
    }
  }

  if (!img) return null
  const hd = !!img.originalUrl
  const size = formatMb(img.originalSizeBytes)
  const btn = 'inline-flex items-center gap-1.5 rounded-full bg-white/10 p-2 text-white hover:bg-white/20 disabled:opacity-40'
  return createPortal(
    <div ref={rootRef} className="fixed inset-0 z-[220] flex flex-col" role="dialog" aria-label="Picture"
      onTouchStart={e => {
        if (e.touches.length > 1) { pinched.current = true; return }
        pinched.current = false
        setTouch({ x: e.touches[0].clientX, y: e.touches[0].clientY })
      }}
      onTouchEnd={e => {
        if (!touch || e.touches.length > 0) return
        // A pinch, or a drag across a zoomed picture, is not a swipe to the next one.
        if (pinched.current || zoomedRef.current) { setTouch(null); return }
        const dx = e.changedTouches[0].clientX - touch.x
        const dy = e.changedTouches[0].clientY - touch.y
        // Sideways moves to the next picture; a pull down is the close, not this.
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1)
        setTouch(null)
      }}>
      <div ref={backdropRef} aria-hidden className="absolute inset-0 bg-black/95" />
      <div ref={barRef} className="relative flex items-center gap-1.5 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 text-white">
        <p className="min-w-0 flex-1 truncate text-sm">
          {img.name}
          {images.length > 1 && <span className="ml-2 text-white/60">{index + 1} / {images.length}</span>}
          {hd && <span className="ml-2 rounded bg-white/15 px-1 text-[10px] font-semibold align-middle">HD{size ? ` · ${size}` : ''}</span>}
        </p>
        <button type="button" onClick={() => void run('share')} disabled={!!busy} className={btn} aria-label="Share" title="Share">
          {busy === 'share' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
        </button>
        <button type="button" onClick={() => void run('save')} disabled={!!busy} className={`${btn} pr-3`} aria-label={hd ? 'Save in full quality' : 'Save'} title={hd ? 'Save the original, full quality' : 'Save'}>
          {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          <span className="text-xs font-medium">{hd ? 'Save HD' : 'Save'}</span>
        </button>
        <button onClick={onClose} className={btn} aria-label="Close"><X className="h-4 w-4" /></button>
      </div>
      <div ref={stageRef} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-2" onClick={e => { if (e.target === e.currentTarget) slideAway() }}>
        {/* Signed short-lived URL — next/image cannot optimize these. */}
        <ZoomImage key={img.id} src={fresh[img.id] ?? img.url} alt={img.name} onError={() => refresh(img.id)} onZoomChange={onZoomChange} />
        {images.length > 1 && (
          <>
            <button onClick={() => go(-1)} disabled={index === 0} className={`${btn} absolute left-3 hidden md:block`} aria-label="Previous"><ChevronLeft className="h-5 w-5" /></button>
            <button onClick={() => go(1)} disabled={index === images.length - 1} className={`${btn} absolute right-3 hidden md:block`} aria-label="Next"><ChevronRight className="h-5 w-5" /></button>
          </>
        )}
        {notice && (
          <p role="status" className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-white/15 px-3 py-1.5 text-xs text-white backdrop-blur">{notice}</p>
        )}
      </div>
      {img.caption && <p ref={captionRef} className="relative px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 text-center text-sm text-white/90">{img.caption}</p>}
    </div>,
    document.body,
  )
}
