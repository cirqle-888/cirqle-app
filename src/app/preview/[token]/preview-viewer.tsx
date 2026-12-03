'use client'

/**
 * What the client sees: their design, live, in a frame they can click
 * through, two buttons, and a way to leave comments on it.
 *
 * Written for someone who has never used Cirqle and may be on a phone: no
 * jargon, no navigation. On a computer the top bar holds a device switcher
 * (Desktop fills the window; Tablet and Mobile draw a centred device). On a
 * real phone or tablet the frame and the switcher are gone, the design fills
 * the screen, and the actions sit in a bar at the bottom (the CSS for that
 * switch is in page.tsx).
 *
 * The design is one <iframe> for the whole life of the page: changing device
 * resizes it and never reloads it, so the client keeps their place. It is
 * sandboxed here and again by the headers of the files it loads.
 *
 * COMMENTS AND THE FRAME. To comment, the client taps a spot on the design.
 * The frame is a different origin, so this component cannot see a tap or draw
 * on the design; a small script inside each page of the design does both
 * (lib/design-previews/frame-script.ts) and the two talk with postMessage.
 * The design itself is untrusted and can post messages of the same shape, so:
 *   · only messages from this frame's own window are read, and each one is
 *     parsed by parseFrameMessage, which yields numbers and a place or nothing;
 *   · a tap is only taken while the client is placing a comment, so a design
 *     cannot open the comment box by itself;
 *   · what the client types stays here. The frame is told where the pins go
 *     and their numbers, never a name or a word of a comment.
 * A design whose pages cannot answer (no script ran) still takes comments
 * about the design as a whole.
 */
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import {
  Check, CheckCircle2, Loader2, Maximize2, MessageCircle, MessageSquare, Monitor, MousePointerClick, RotateCw, Smartphone, Tablet, X,
} from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import {
  NAME_MAX, NOTE_MAX, NOTE_MIN, PREVIEW_DEVICES, SITE_SANDBOX, siteBase, siteEntry, type PreviewDecision, type PreviewDevice,
} from '@/lib/design-previews/rules'
import { VIEWER_MARK, framePin, parseFrameMessage, type FramePin, type PublicComment } from '@/lib/design-previews/comments'
import { submitPreviewFeedback, type RecordedDecision } from './actions'
import PreviewComments, { type Draft } from './preview-comments'

interface Props {
  token: string
  title: string
  clientName: string
  /** The company has a logo set (Settings); without one the name is written out. */
  hasLogo: boolean
  defaultDevice: PreviewDevice
  version: number
  /** The latest decision already recorded for this version, if any. */
  decided: RecordedDecision | null
  /** The comments already on this version, oldest first. */
  comments: PublicComment[]
  /** False until comments are set up (migration 032): the viewer then offers none. */
  commentsOn: boolean
}

/** The layout page.tsx switches to on a phone or tablet. Asked when something is tapped, never while drawing. */
const isCompact = () => {
  try { return window.matchMedia('(max-width:1023px),(hover:none) and (pointer:coarse)').matches } catch { return false }
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')

const DEVICES: Record<PreviewDevice, { label: string; hint: string; Icon: typeof Monitor }> = {
  desktop: { label: 'Desktop', hint: 'Desktop: fills the window', Icon: Monitor },
  tablet: { label: 'Tablet', hint: 'Tablet: 820 px wide', Icon: Tablet },
  mobile: { label: 'Mobile', hint: 'Mobile: 390 px wide', Icon: Smartphone },
}

/** Remembered on this device only, so a second decision does not ask for the name again. */
const NAME_KEY = 'cirqle:preview:name'
const savedName = () => { try { return localStorage.getItem(NAME_KEY) ?? '' } catch { return '' } }

const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

export default function PreviewViewer({ token, title, clientName, hasLogo, defaultDevice, version, decided, comments: initialComments, commentsOn }: Props) {
  const [device, setDevice] = useState<PreviewDevice>(defaultDevice)
  const [loaded, setLoaded] = useState(false)
  const [logoOk, setLogoOk] = useState(true)
  const [last, setLast] = useState<RecordedDecision | null>(decided)
  const [asking, setAsking] = useState<PreviewDecision | null>(null)
  const src = siteEntry(token)

  // ── Comments ───────────────────────────────────────────────────────────────
  const frame = useRef<HTMLIFrameElement>(null)
  const [comments, setComments] = useState<PublicComment[]>(initialComments)
  const [panel, setPanel] = useState(false)
  /** The client is choosing a spot on the design. */
  const [placing, setPlacing] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [active, setActive] = useState<number | null>(null)
  /** The page of the design that last said it was ready. `tick` moves on every load, the same page included. */
  const [shown, setShown] = useState<{ page: string; tick: number } | null>(null)
  const placingRef = useRef(false)
  const pendingShow = useRef<number | null>(null)
  useEffect(() => { placingRef.current = placing }, [placing])

  /** Say something to the design's own script. Its origin is opaque, so no origin can be named; nothing private is ever sent. */
  const tell = useCallback((message: { type: 'hello' } | { type: 'show'; n: number } | { type: 'state'; mode: boolean; pins: FramePin[] }) => {
    try { frame.current?.contentWindow?.postMessage({ cirqle: VIEWER_MARK, ...message }, '*') } catch { /* the frame is between pages */ }
  }, [])

  useEffect(() => {
    if (!commentsOn) return
    const onMessage = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return
      const message = parseFrameMessage(event.data)
      if (!message) return
      if (message.type === 'ready') {
        setShown(prev => ({ page: message.page, tick: (prev?.tick ?? 0) + 1 }))
      } else if (message.type === 'place') {
        // Only while a spot is being chosen: a design cannot open the comment box on its own.
        if (!placingRef.current) return
        placingRef.current = false
        setPlacing(false)
        setDraft({ pin: message.pin })
        setPanel(true)
      } else if (message.type === 'open') {
        setActive(message.n)
        setPanel(true)
      } else if (message.type === 'cancel') {
        setPlacing(false)
      }
    }
    window.addEventListener('message', onMessage)
    // The design may have finished loading before this was listening.
    tell({ type: 'hello' })
    return () => window.removeEventListener('message', onMessage)
  }, [commentsOn, tell])

  // Keep the design's pins in step with what is on this page.
  useEffect(() => {
    if (!commentsOn || !shown) return
    const pins: FramePin[] = comments.filter(c => c.pin && c.pin.page === shown.page).map(c => framePin(c.n, c.pin!, c.done ? 'done' : 'open'))
    if (draft?.pin && draft.pin.page === shown.page) pins.push(framePin(0, draft.pin, 'draft'))
    tell({ type: 'state', mode: placing, pins })
    if (pendingShow.current !== null) {
      const n = pendingShow.current
      pendingShow.current = null
      // After the page has had a moment to lay itself out.
      const timer = setTimeout(() => tell({ type: 'show', n }), 400)
      return () => clearTimeout(timer)
    }
  }, [commentsOn, shown, comments, draft, placing, tell])

  useEffect(() => {
    if (!placing && !draft) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (placing) setPlacing(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [placing, draft])

  const startComment = () => {
    setActive(null)
    if (!shown) {
      // The design cannot place pins: the comment is about the design as a whole.
      setDraft({ pin: null })
      setPanel(true)
      return
    }
    setDraft(null)
    setPlacing(true)
    // On a phone the sheet would cover the design that is about to be tapped.
    if (isCompact()) setPanel(false)
  }
  const wholeDesign = () => { setPlacing(false); setDraft({ pin: null }); setPanel(true) }
  const added = (comment: PublicComment) => {
    setComments(prev => [...prev.filter(c => c.n !== comment.n), comment].sort((a, b) => a.n - b.n))
    setDraft(null)
    setActive(comment.n)
  }
  const showComment = (comment: PublicComment) => {
    setActive(comment.n)
    if (!comment.pin || !shown) return
    if (isCompact()) setPanel(false)
    if (comment.pin.page === shown.page) { tell({ type: 'show', n: comment.n }); return }
    // The pin is on another page of the design: go there, then point at it.
    pendingShow.current = comment.n
    if (frame.current) frame.current.src = `${siteBase(token)}${encodePath(comment.pin.page)}`
  }
  const openCount = comments.filter(c => !c.done).length

  const approve = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 font-semibold text-white hover:bg-emerald-400 transition-colors'
  const change = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 font-medium text-white/90 hover:bg-white/10 transition-colors'

  return (
    <div className="h-dvh flex flex-col bg-[#0b0f1a] text-white">
      <header className="shrink-0 flex items-center gap-3 h-14 px-3 sm:px-4 bg-[#0f1422] border-b border-white/10">
        {hasLogo && logoOk
          // eslint-disable-next-line @next/next/no-img-element -- the company logo, from the app's own public /api/logo; next/image would need its host configured for one small mark
          ? <img src="/api/logo" alt="Cirqle" className="h-6 w-auto max-w-[96px] object-contain shrink-0"
              onError={() => setLogoOk(false)}
              // An image that failed before this component was listening never reports it.
              ref={el => { if (el && el.complete && el.naturalWidth === 0) setLogoOk(false) }} />
          : <span className="text-sm font-bold tracking-tight shrink-0">Cirqle</span>}
        <div className="min-w-0 flex-1">
          <h1 className="text-sm font-semibold leading-tight truncate">{title}</h1>
          <p className="text-[11px] leading-tight text-white/55 truncate">
            {[clientName, `Version ${version}`].filter(Boolean).join(' · ')}
          </p>
        </div>

        <StatusChip last={last} />

        <div role="radiogroup" aria-label="Preview size" className="pv-wide flex items-center rounded-lg bg-white/5 p-0.5">
          {PREVIEW_DEVICES.map(key => {
            const { label, hint, Icon } = DEVICES[key]
            const on = device === key
            return (
              <button key={key} type="button" role="radio" aria-checked={on} aria-label={label} title={hint}
                onClick={() => setDevice(key)}
                className={`h-8 w-9 grid place-items-center rounded-md transition-colors ${on ? 'bg-white/15 text-white' : 'text-white/50 hover:text-white'}`}>
                <Icon className="w-4 h-4" />
              </button>
            )
          })}
        </div>

        <a href={src} target="_blank" rel="noopener noreferrer" title="Open full screen" aria-label="Open full screen"
          className="h-8 w-9 grid place-items-center rounded-md text-white/60 hover:text-white hover:bg-white/10 transition-colors shrink-0">
          <Maximize2 className="w-4 h-4" />
        </a>

        <div className="pv-wide flex items-center gap-2 shrink-0">
          {commentsOn && (
            <button type="button" onClick={() => setPanel(open => !open)} aria-expanded={panel}
              className={`${change} h-9 px-3 text-sm ${panel ? 'bg-white/10' : ''}`}>
              <MessageCircle className="w-4 h-4" /> Comments
              {comments.length > 0 && <CountBadge count={openCount || comments.length} done={openCount === 0} />}
            </button>
          )}
          <button type="button" onClick={() => setAsking('changes_requested')} className={`${change} h-9 px-3 text-sm`}>
            <MessageSquare className="w-4 h-4" /> Request changes
          </button>
          <button type="button" onClick={() => setAsking('approved')} className={`${approve} h-9 px-4 text-sm`}>
            <Check className="w-4 h-4" /> Approve
          </button>
        </div>
      </header>

      <div className="relative flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {/* A strip above the design, not over it: nothing of the design may be out of reach. */}
          {placing && (
            <div role="status" className="shrink-0 flex items-center justify-center gap-2 border-b border-indigo-300/30 bg-[#1b1f4b] px-3 py-1.5 text-sm">
              <MousePointerClick className="w-4 h-4 shrink-0 text-indigo-200" />
              <span className="min-w-0 truncate"><span className="pv-wide-inline">Click the part you want to comment on</span><span className="pv-compact-inline">Tap where to comment</span></span>
              <button type="button" onClick={wholeDesign} className="shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-xs font-medium hover:bg-white/20">Whole design</button>
              <button type="button" onClick={() => setPlacing(false)} aria-label="Cancel" className="shrink-0 rounded-full p-1.5 text-white/70 hover:bg-white/10 hover:text-white"><X className="w-4 h-4" /></button>
            </div>
          )}
        <main className="pv-stage relative flex-1 min-w-0 min-h-0 flex items-center justify-center overflow-auto" data-device={device}>
          <div className="pv-frame relative shrink-0" data-device={device}>
            <iframe
              ref={frame}
              title={title}
              src={src}
              sandbox={SITE_SANDBOX}
              referrerPolicy="no-referrer"
              onLoad={() => { setLoaded(true); if (commentsOn) tell({ type: 'hello' }) }}
              className="block w-full h-full border-0 bg-white"
            />
            {!loaded && (
              // Goes when the design has loaded. The animation clears it after a
              // few seconds in any case: a frame that finished loading before
              // this component started listening never reports it.
              <div className="absolute inset-0 grid place-items-center bg-[#0b0f1a] pointer-events-none [animation:pv-clear_0s_linear_6s_forwards]" aria-live="polite">
                <style>{'@keyframes pv-clear{to{opacity:0;visibility:hidden}}'}</style>
                <span className="flex items-center gap-2 text-sm text-white/60"><Loader2 className="w-4 h-4 animate-spin" /> Loading the design…</span>
              </div>
            )}
          </div>

        </main>
        </div>

        {commentsOn && panel && (
          <>
            <button type="button" className="pv-scrim" data-placing={placing} aria-label="Close comments" onClick={() => setPanel(false)} />
            <PreviewComments
              token={token} version={version} comments={comments} active={active} framePage={shown?.page ?? null}
              draft={draft} placing={placing}
              onClose={() => setPanel(false)} onStart={startComment} onCancelDraft={() => setDraft(null)}
              onAdded={added} onShow={showComment}
            />
          </>
        )}
      </div>

      <footer className="pv-compact shrink-0 items-center gap-2 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] bg-[#0f1422] border-t border-white/10">
        {commentsOn && (
          <button type="button" onClick={() => { setPlacing(false); setPanel(true) }} aria-label={`Comments (${comments.length})`}
            className={`${change} relative h-11 w-12 shrink-0`}>
            <MessageCircle className="w-5 h-5" />
            {comments.length > 0 && <span className="absolute -right-1 -top-1"><CountBadge count={openCount || comments.length} done={openCount === 0} /></span>}
          </button>
        )}
        <button type="button" onClick={() => setAsking('changes_requested')} className={`${change} flex-1 h-11 text-sm`}>
          <MessageSquare className="w-4 h-4" /> <span className="truncate">Request changes</span>
        </button>
        <button type="button" onClick={() => setAsking('approved')} className={`${approve} flex-1 h-11 text-sm`}>
          <Check className="w-4 h-4" /> Approve
        </button>
      </footer>

      {asking && (
        <DecisionDialog
          token={token} version={version} decision={asking}
          onClose={() => setAsking(null)}
          onRecorded={setLast}
        />
      )}
    </div>
  )
}

/** How many comments wait for an answer; green once every one is done. */
function CountBadge({ count, done }: { count: number; done: boolean }) {
  return (
    <span className={`grid h-5 min-w-5 place-items-center rounded-full px-1 text-[11px] font-bold ${done ? 'bg-emerald-500 text-[#022c1e]' : 'bg-amber-500 text-[#1f1300]'}`}>
      {count > 99 ? '99+' : count}
    </span>
  )
}

/** What has been decided about the version on screen. Client wording, not the app's status names. */
function StatusChip({ last }: { last: RecordedDecision | null }) {
  if (!last) {
    return (
      <span className="shrink-0 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 whitespace-nowrap">
        {/* The short form leaves the title its room on a phone. */}
        <span className="sm:hidden">To review</span><span className="hidden sm:inline">Awaiting your review</span>
      </span>
    )
  }
  const approved = last.decision === 'approved'
  return (
    <span title={`${last.name} · ${when(last.at)}`}
      className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${approved
        ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' : 'border-rose-400/40 bg-rose-500/15 text-rose-200'}`}>
      {approved ? 'Approved' : <><span className="sm:hidden">Changes</span><span className="hidden sm:inline">Changes requested</span></>}
    </span>
  )
}

function DecisionDialog({ token, version, decision, onClose, onRecorded }: {
  token: string
  version: number
  decision: PreviewDecision
  onClose: () => void
  onRecorded: (d: RecordedDecision) => void
}) {
  const approving = decision === 'approved'
  const [name, setName] = useState(savedName)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [done, setDone] = useState<RecordedDecision | null>(null)
  const [sending, startSending] = useTransition()

  const nameOk = name.trim().length >= 2
  const noteOk = approving || note.trim().length >= NOTE_MIN
  const field = 'w-full rounded-lg border border-white/15 bg-white/5 px-3 py-2.5 text-sm text-white placeholder:text-white/35 outline-none focus:border-white/40'

  const send = () => {
    if (!nameOk || !noteOk || sending) return
    setError(null)
    startSending(async () => {
      try {
        const res = await submitPreviewFeedback({ token, version, decision, name, note })
        if (!res.ok) { setError(res.error); setStale(!!res.stale); return }
        try { localStorage.setItem(NAME_KEY, res.data.name) } catch { /* optional */ }
        onRecorded(res.data)
        setDone(res.data)
      } catch {
        setError('That could not be sent. Check your connection and try again.')
      }
    })
  }

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-[#131a2b] text-white border border-white/10 shadow-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        {done ? (
          <div className="text-center py-2">
            <CheckCircle2 className={`w-10 h-10 mx-auto mb-3 ${done.decision === 'approved' ? 'text-emerald-400' : 'text-rose-300'}`} />
            <h2 className="text-base font-semibold">{done.decision === 'approved' ? 'Approved. Thank you!' : 'Sent. Thank you!'}</h2>
            <p className="mt-1.5 text-sm text-white/65">
              {done.decision === 'approved' ? 'Approval' : 'Change request'} for Version {done.version} recorded for {done.name}, {when(done.at)}.
            </p>
            {done.note && <p className="mt-3 rounded-lg bg-white/5 px-3 py-2 text-left text-sm text-white/80 whitespace-pre-wrap break-words">{done.note}</p>}
            <button type="button" onClick={onClose} className="mt-5 h-10 w-full rounded-lg bg-white/10 text-sm font-medium hover:bg-white/15">Done</button>
          </div>
        ) : (
          <form onSubmit={e => { e.preventDefault(); send() }}>
            <div className="flex items-start justify-between gap-3 mb-4">
              <h2 className="text-base font-semibold">{approving ? `Approve Version ${version}` : 'Request changes'}</h2>
              <button type="button" onClick={onClose} aria-label="Close" className="-m-1 p-1 rounded-md text-white/50 hover:text-white"><X className="w-4 h-4" /></button>
            </div>

            <label className="block text-xs text-white/60 mb-1.5" htmlFor="pv-name">Your name</label>
            <input id="pv-name" value={name} onChange={e => setName(e.target.value)} maxLength={NAME_MAX}
              autoComplete="name" placeholder="Name" className={field} />

            <label className="block text-xs text-white/60 mt-3.5 mb-1.5" htmlFor="pv-note">
              {approving ? 'Note (optional)' : 'What should change?'}
            </label>
            <textarea id="pv-note" value={note} onChange={e => setNote(e.target.value)} maxLength={NOTE_MAX}
              rows={approving ? 2 : 4} placeholder={approving ? 'Anything to add' : 'Say what to change, and where'}
              className={`${field} resize-none`} />

            {error && (
              <div role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">
                {error}
                {stale && (
                  <button type="button" onClick={() => location.reload()} className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-white/10 px-2.5 py-1.5 text-xs font-medium hover:bg-white/15">
                    <RotateCw className="w-3.5 h-3.5" /> Reload
                  </button>
                )}
              </div>
            )}

            <button type="submit" disabled={!nameOk || !noteOk || sending}
              className={`mt-4 h-11 w-full inline-flex items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${approving
                ? 'bg-emerald-500 text-white hover:bg-emerald-400' : 'bg-white text-[#0b0f1a] hover:bg-white/90'}`}>
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : approving ? <Check className="w-4 h-4" /> : <MessageSquare className="w-4 h-4" />}
              {approving ? 'Approve' : 'Send request'}
            </button>
          </form>
        )}
      </div>
    </ModalOverlay>
  )
}
