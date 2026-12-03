'use client'

/**
 * The comments on a design, beside it on a computer and as a sheet from the
 * bottom on a phone (the CSS for that switch is in page.tsx).
 *
 * Two things live here: the list, and the box a new comment is written in.
 * Where a comment goes is chosen on the design itself (preview-viewer.tsx
 * hears the tap from the frame); this panel only shows what was chosen and
 * takes the words. Everything is drawn as plain text.
 */
import { useEffect, useRef, useState, useTransition } from 'react'
import { Check, Loader2, MapPin, MessageSquarePlus, RotateCw, X } from 'lucide-react'
import { NAME_MAX } from '@/lib/design-previews/rules'
import { COMMENT_MAX, viewLabel, type PinInput, type PublicComment } from '@/lib/design-previews/comments'
import { addPreviewComment } from './actions'

/** Remembered on this device only. The same key the decision dialog uses. */
const NAME_KEY = 'cirqle:preview:name'
const savedName = () => { try { return localStorage.getItem(NAME_KEY) ?? '' } catch { return '' } }

const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

/** "about/index.html" → "about". The file name means nothing to a client. */
const pageLabel = (page: string) => {
  const trimmed = page.replace(/(^|\/)index\.html$/, '').replace(/\.html$/, '')
  return trimmed || 'Home page'
}

export interface Draft {
  /** The spot that was tapped, or null for a comment about the whole design. */
  pin: PinInput | null
}

interface Props {
  token: string
  version: number
  comments: PublicComment[]
  /** The comment last opened, from the list or from its pin. */
  active: number | null
  /** The page of the design now on screen, or null when the design cannot place pins. */
  framePage: string | null
  draft: Draft | null
  /** The client is choosing a spot on the design. */
  placing: boolean
  onClose: () => void
  onStart: () => void
  onCancelDraft: () => void
  onAdded: (comment: PublicComment) => void
  onShow: (comment: PublicComment) => void
}

export default function PreviewComments({
  token, version, comments, active, framePage, draft, placing, onClose, onStart, onCancelDraft, onAdded, onShow,
}: Props) {
  const open = comments.filter(c => !c.done).length
  const activeRef = useRef<HTMLLIElement>(null)
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [active])

  return (
    <aside className="pv-side" data-placing={placing} aria-label="Comments">
      <div className="shrink-0 flex items-center gap-2 h-12 px-4 border-b border-white/10">
        <h2 className="text-sm font-semibold">Comments</h2>
        {comments.length > 0 && (
          <span className="text-[11px] text-white/50">{open === comments.length ? `${open}` : `${open} open · ${comments.length - open} done`}</span>
        )}
        <button type="button" onClick={onClose} aria-label="Close comments" className="ml-auto -mr-1 p-1.5 rounded-md text-white/50 hover:text-white hover:bg-white/10">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        {draft
          ? <Composer key={draft.pin ? `${draft.pin.page}:${draft.pin.x}:${draft.pin.y}` : 'whole'}
              token={token} version={version} draft={draft} onCancel={onCancelDraft} onAdded={onAdded} />
          : (
            <div className="p-3">
              <button type="button" onClick={onStart}
                className="w-full h-10 inline-flex items-center justify-center gap-2 rounded-lg bg-white text-[#0b0f1a] text-sm font-semibold hover:bg-white/90 transition-colors">
                <MessageSquarePlus className="w-4 h-4" /> Add a comment
              </button>
            </div>
          )}

        {comments.length === 0 && !draft && (
          <p className="px-5 pb-6 pt-1 text-center text-sm leading-relaxed text-white/55">
            No comments yet. Choose “Add a comment”, then {framePage ? 'tap the part of the design you would like changed.' : 'write what you would like changed.'}
          </p>
        )}

        {comments.length > 0 && (
          <ol className="px-3 pb-4 space-y-2">
            {comments.map(c => {
              const on = active === c.n
              const elsewhere = !!c.pin && !!framePage && c.pin.page !== framePage
              return (
                <li key={c.n} ref={on ? activeRef : undefined}>
                  <button type="button" onClick={() => onShow(c)} aria-current={on ? 'true' : undefined}
                    className={`w-full text-left rounded-xl border px-3 py-2.5 transition-colors ${on ? 'border-white/35 bg-white/10' : 'border-white/10 bg-white/[0.04] hover:bg-white/[0.08]'}`}>
                    <span className="flex items-center gap-2">
                      <span className={`grid h-5 min-w-5 place-items-center rounded-full px-1 text-[11px] font-bold ${c.done ? 'bg-emerald-500 text-[#022c1e]' : 'bg-amber-500 text-[#1f1300]'}`}>
                        {c.done ? <Check className="w-3 h-3" strokeWidth={3} /> : c.n}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs font-semibold">{c.name}</span>
                      <span className="shrink-0 text-[11px] text-white/45">{when(c.at)}</span>
                    </span>
                    <span className={`mt-1.5 block whitespace-pre-wrap break-words text-sm leading-snug ${c.done ? 'text-white/55' : 'text-white/90'}`}>{c.body}</span>
                    <span className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-white/50">
                      {c.pin
                        ? <span className="inline-flex items-center gap-1"><MapPin className="w-3 h-3" />{elsewhere ? `On “${pageLabel(c.pin.page)}” · tap to open` : `${viewLabel(c.pin.width)} view`}</span>
                        : <span>About the whole design</span>}
                      {c.done && <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 font-medium text-emerald-300">Done</span>}
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </aside>
  )
}

function Composer({ token, version, draft, onCancel, onAdded }: {
  token: string
  version: number
  draft: Draft
  onCancel: () => void
  onAdded: (comment: PublicComment) => void
}) {
  const [name, setName] = useState(savedName)
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [sending, startSending] = useTransition()
  const nameRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)

  // Straight to the words when the name is already known.
  useEffect(() => { (savedName().trim().length >= 2 ? bodyRef.current : nameRef.current)?.focus({ preventScroll: true }) }, [])

  const ready = name.trim().length >= 2 && body.trim().length >= 1
  const field = 'w-full rounded-lg border border-white/15 bg-white/5 px-3 py-2.5 text-sm text-white placeholder:text-white/35 outline-none focus:border-white/40'

  const send = () => {
    if (!ready || sending) return
    setError(null)
    startSending(async () => {
      try {
        const res = await addPreviewComment({ token, version, name, body, pin: draft.pin })
        if (!res.ok) { setError(res.error); setStale(!!res.stale); return }
        try { localStorage.setItem(NAME_KEY, res.data.name) } catch { /* optional */ }
        onAdded(res.data)
      } catch {
        setError('That could not be sent. Check your connection and try again.')
      }
    })
  }

  return (
    <form className="m-3 rounded-xl border border-indigo-400/40 bg-indigo-500/10 p-3" onSubmit={e => { e.preventDefault(); send() }}>
      <p className="mb-2.5 flex items-center gap-1.5 text-xs font-medium text-indigo-100">
        {draft.pin
          ? <><span className="grid h-5 w-5 place-items-center rounded-full bg-indigo-500 text-[11px] font-bold text-white">+</span> Comment on the spot you tapped</>
          : 'Comment on the whole design'}
      </p>

      <label className="sr-only" htmlFor="pv-c-name">Your name</label>
      <input id="pv-c-name" ref={nameRef} value={name} onChange={e => setName(e.target.value)} maxLength={NAME_MAX}
        autoComplete="name" placeholder="Your name" className={field} />

      <label className="sr-only" htmlFor="pv-c-body">Your comment</label>
      <textarea id="pv-c-body" ref={bodyRef} value={body} onChange={e => setBody(e.target.value)} maxLength={COMMENT_MAX} rows={3}
        placeholder={draft.pin ? 'What would you like changed here?' : 'What would you like changed?'}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send() } }}
        className={`${field} mt-2 resize-none`} />

      {error && (
        <div role="alert" className="mt-2 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">
          {error}
          {stale && (
            <button type="button" onClick={() => location.reload()} className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-white/10 px-2.5 py-1.5 text-xs font-medium hover:bg-white/15">
              <RotateCw className="w-3.5 h-3.5" /> Reload
            </button>
          )}
        </div>
      )}

      <div className="mt-2.5 flex gap-2">
        <button type="button" onClick={onCancel} disabled={sending}
          className="h-10 flex-1 rounded-lg border border-white/15 text-sm font-medium text-white/85 hover:bg-white/10 disabled:opacity-50">Cancel</button>
        <button type="submit" disabled={!ready || sending}
          className="h-10 flex-[1.4] inline-flex items-center justify-center gap-2 rounded-lg bg-white text-sm font-semibold text-[#0b0f1a] hover:bg-white/90 disabled:opacity-40 disabled:cursor-not-allowed">
          {sending && <Loader2 className="w-4 h-4 animate-spin" />} Add comment
        </button>
      </div>
    </form>
  )
}
