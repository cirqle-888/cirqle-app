'use client'

/**
 * "Design previews" on a client's page: the designs shown to this client,
 * where each one stands, and what the client said.
 *
 * What is done most sits on the row: copy the link, upload a new version.
 * The rest (expiry, revoke) is behind the "…". A row opens to its history:
 * every version, the decision given on each, and the comments the client
 * left on the design, which staff tick off as they are dealt with.
 *
 * The link is shown ONCE, when a preview is made or its link replaced: the
 * database keeps only a hash of it. While this page stays open the panel
 * remembers it, so "Copy link" keeps working; after a reload the row offers
 * "New link" instead, which replaces the old one.
 */
import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  AppWindow, CalendarClock, Check, ChevronDown, Copy, ExternalLink, Globe, History, Link2, Link2Off, Loader2, MapPin, MessageCircle,
  MonitorSmartphone, Plus, RotateCcw, Trash2, Upload, X,
} from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import InfoTip from '@/components/ui/info-tip'
import { OverflowMenu } from '@/components/ui/overflow-menu'
import { ToastContainer, useToast } from '@/components/ui/toast'
import { copyToClipboard } from '@/lib/clipboard'
import { createClient } from '@/lib/supabase/client'
import { formatDate, formatDateTime } from '@/lib/utils/format-date'
import { todayISO } from '@/lib/utils/local-date'
import {
  DECISION_LABEL, MAX_FILES, MAX_UNPACKED_BYTES, MAX_ZIP_BYTES, PREVIEW_BUCKET, PREVIEW_KINDS, STATUS_LABEL, TITLE_MAX, formatBytes, viewerPath,
  type PreviewKind, type PreviewStatus,
} from '@/lib/design-previews/rules'
import { BOOKLET_MAX_PAGES, bookletSource } from '@/lib/design-previews/booklet'
import { viewLabel } from '@/lib/design-previews/comments'
import type { PreviewComment, PreviewFeedback, StaffPreview } from '@/lib/design-previews/load'
import { openZip, planSite } from '@/lib/design-previews/zip'
import {
  createDesignPreview, deleteDesignComment, discardEmptyPreview, finishDesignUpload, prepareDesignUpload, regenerateDesignLink,
  revokeDesignLink, setDesignCommentDone, setDesignPreviewExpiry,
} from '@/app/(dashboard)/dashboard/clients/[id]/design-previews/actions'

const STATUS_STYLE: Record<PreviewStatus, string> = {
  draft: 'bg-secondary text-muted-foreground border-border',
  shared: 'bg-blue-500/10 text-blue-400 border-blue-500/25',
  approved: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/25',
  changes_requested: 'bg-amber-500/10 text-amber-400 border-amber-500/25',
}
const KIND: Record<PreviewKind, { label: string; Icon: typeof Globe }> = {
  website: { label: 'Website', Icon: Globe },
  app: { label: 'App', Icon: AppWindow },
}
const ZIP_HELP = `A PDF or pictures (a menu, a brochure, an A4 document) open as a booklet whose pages turn, up to ${BOOKLET_MAX_PAGES} pages. Or a .zip of the finished static files, with index.html at the top or inside one folder. Up to ${formatBytes(MAX_ZIP_BYTES)} zipped, ${formatBytes(MAX_UNPACKED_BYTES)} unpacked, ${MAX_FILES} files: html, css, js, images, fonts, mp4/webm.`

const linkFor = (token: string) => `${window.location.origin}${viewerPath(token)}`
/** A message to paste into WhatsApp or an email: says what the link is before the client has to decide whether to open it. */
const messageFor = (title: string, url: string) =>
  `Hi, the design preview for "${title}" is ready.\n\n${url}\n\nOpen it on your phone or computer to look through the design. `
  + 'You can tap any part of it to leave a comment, then choose Approve or Request changes.\n\nTeam Cirqle'
const btn = 'inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors disabled:opacity-50'

// ── Picking and checking a zip ───────────────────────────────────────────────

type ZipCheck = { state: 'none' } | { state: 'checking' } | { state: 'building'; step: string } | { state: 'ok'; files: number; bytes: number } | { state: 'bad'; error: string }

/** The file field. The zip is checked in the browser as soon as it is picked, by the same rules the server applies. */
function ZipField({ file, check, onPick, disabled }: {
  file: File | null; check: ZipCheck; onPick: (files: File[]) => void; disabled?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <div>
      <button type="button" disabled={disabled} onClick={() => input.current?.click()}
        onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); onPick([...(e.dataTransfer.files ?? [])]) }}
        className={`w-full rounded-xl border border-dashed px-4 py-5 text-center transition-colors disabled:opacity-60 ${over ? 'border-primary bg-primary/5' : 'border-border hover:bg-secondary/50'}`}>
        <Upload className="mx-auto mb-1.5 h-5 w-5 text-muted-foreground" />
        <p className="text-sm font-medium truncate">{file ? file.name : 'Choose a design zip, a PDF, or pictures'}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{file ? formatBytes(file.size) : 'or drop it here'}</p>
      </button>
      <input ref={input} type="file" multiple accept=".zip,application/zip,application/x-zip-compressed,.pdf,application/pdf,image/jpeg,image/png,image/webp" className="hidden"
        onChange={e => { onPick([...(e.target.files ?? [])]); e.target.value = '' }} />
      {check.state === 'building' && <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {check.step}</p>}
      {check.state === 'checking' && <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking the zip…</p>}
      {check.state === 'ok' && <p className="mt-2 flex items-center gap-1.5 text-xs text-emerald-500"><Check className="h-3.5 w-3.5" /> {check.files} files · {formatBytes(check.bytes)} unpacked</p>}
      {check.state === 'bad' && <p role="alert" className="mt-2 text-xs text-red-400 leading-relaxed">{check.error}</p>}
    </div>
  )
}

function useZip() {
  const [file, setFile] = useState<File | null>(null)
  const [check, setCheck] = useState<ZipCheck>({ state: 'none' })
  const pick = async (picked: File[]) => {
    if (picked.length === 0) { setFile(null); setCheck({ state: 'none' }); return }
    const source = bookletSource(picked)
    if (source.kind === 'bad') { setFile(null); setCheck({ state: 'bad', error: source.error }); return }
    let next = picked[0]
    if (source.kind !== 'zip') {
      // A PDF or pictures: made into a design whose pages turn, here in the browser.
      setFile(null); setCheck({ state: 'building', step: 'Preparing the pages…' })
      const { buildBooklet } = await import('@/lib/design-previews/booklet-build')
      const built = await buildBooklet(picked, picked[0].name.replace(/\.[^.]+$/, ''), step => setCheck({ state: 'building', step }))
      if (!built.ok) { setCheck({ state: 'bad', error: built.error }); return }
      next = built.file
    }
    setFile(next)
    setCheck({ state: 'checking' })
    const opened = await openZip(next)
    if (!opened.ok) { setCheck({ state: 'bad', error: opened.error }); return }
    const plan = planSite(opened.entries)
    setCheck(plan.ok ? { state: 'ok', files: plan.files.length, bytes: plan.totalBytes } : { state: 'bad', error: plan.error })
  }
  return { file, check, pick }
}

/** Browser → storage → server: the three steps of an upload. Returns the new version, or what went wrong. */
async function uploadZip(clientId: string, previewId: string, file: File, onStep: (step: string) => void) {
  onStep('Uploading…')
  const prep = await prepareDesignUpload(clientId, previewId, { name: file.name, size: file.size })
  if (!prep.ok) return prep
  const { error } = await createClient().storage.from(PREVIEW_BUCKET).uploadToSignedUrl(prep.data.path, prep.data.token, file)
  if (error) return { ok: false as const, error: `The upload did not finish (${error.message}). Try again.` }
  onStep('Unpacking…')
  return finishDesignUpload(clientId, previewId, prep.data.path)
}

// ── Dialogs ──────────────────────────────────────────────────────────────────

const field = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary'
const sheet = 'w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-card border border-border shadow-2xl p-5'

function DialogTitle({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3">
      <h3 className="text-sm font-semibold">{children}</h3>
      <button type="button" onClick={onClose} aria-label="Close" className="-m-1 p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
    </div>
  )
}

function NewPreviewDialog({ clientId, onClose, onCreated }: {
  clientId: string; onClose: () => void; onCreated: (previewId: string, token: string, title: string) => void
}) {
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<PreviewKind>('website')
  const [expiresOn, setExpiresOn] = useState('')
  const zip = useZip()
  const [step, setStep] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ready = title.trim().length > 0 && zip.file && zip.check.state === 'ok' && !step

  const submit = async () => {
    if (!ready || !zip.file) return
    setError(null); setStep('Creating…')
    try {
      const created = await createDesignPreview(clientId, { title, kind, expiresOn: expiresOn || null })
      if (!created.ok) { setError(created.error); return }
      const up = await uploadZip(clientId, created.data.previewId, zip.file, setStep)
      if (!up.ok) {
        // Nothing was shown to anyone: take the empty preview away again rather than leave a row with no design.
        await discardEmptyPreview(clientId, created.data.previewId).catch(() => undefined)
        setError(up.error)
        return
      }
      onCreated(created.data.previewId, created.data.token, title.trim())
    } catch {
      setError('Something went wrong. Check your connection and try again.')
    } finally {
      setStep(null)
    }
  }

  return (
    <ModalOverlay onClose={() => { if (!step) onClose() }} sheetOnMobile>
      <form className={sheet} onSubmit={e => { e.preventDefault(); void submit() }}>
        <DialogTitle onClose={onClose}>New design preview</DialogTitle>
        <label className="mb-1.5 block text-xs text-muted-foreground" htmlFor="dp-title">Title</label>
        <input id="dp-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={TITLE_MAX} placeholder="Website homepage" className={field} />

        <div className="mt-3.5 flex items-center gap-2">
          <div role="radiogroup" aria-label="Kind" className="flex rounded-lg bg-secondary p-0.5">
            {PREVIEW_KINDS.map(k => {
              const { label, Icon } = KIND[k]
              return (
                <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${kind === k ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              )
            })}
          </div>
          <InfoTip text="A website opens on the desktop size first, an app on the phone size. The client can switch either way." />
        </div>

        <div className="mt-3.5 mb-1.5 flex items-center text-xs text-muted-foreground">Design files <InfoTip text={ZIP_HELP} /></div>
        <ZipField file={zip.file} check={zip.check} onPick={f => void zip.pick(f)} disabled={!!step} />

        <div className="mt-3.5 mb-1.5 flex items-center text-xs text-muted-foreground">
          <label htmlFor="dp-expiry">Link expires (optional)</label>
          <InfoTip text="The link stops working at the end of this day. Leave empty for a link that does not expire. You can change it later." />
        </div>
        <input id="dp-expiry" type="date" value={expiresOn} min={todayISO()} onChange={e => setExpiresOn(e.target.value)} className={field} />

        {error && <p role="alert" className="mt-3 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-400 leading-relaxed">{error}</p>}
        <button type="submit" disabled={!ready}
          className="mt-4 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed">
          {step ? <><Loader2 className="h-4 w-4 animate-spin" /> {step}</> : 'Create preview'}
        </button>
      </form>
    </ModalOverlay>
  )
}

function NewVersionDialog({ clientId, preview, onClose, onUploaded }: {
  clientId: string; preview: StaffPreview; onClose: () => void; onUploaded: (version: number) => void
}) {
  const zip = useZip()
  const [step, setStep] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ready = zip.file && zip.check.state === 'ok' && !step

  const submit = async () => {
    if (!ready || !zip.file) return
    setError(null)
    try {
      const up = await uploadZip(clientId, preview.id, zip.file, setStep)
      if (!up.ok) { setError(up.error); return }
      onUploaded(up.data.version)
    } catch {
      setError('Something went wrong. Check your connection and try again.')
    } finally {
      setStep(null)
    }
  }

  return (
    <ModalOverlay onClose={() => { if (!step) onClose() }} sheetOnMobile>
      <form className={sheet} onSubmit={e => { e.preventDefault(); void submit() }}>
        <DialogTitle onClose={onClose}>{preview.currentVersion > 0 ? `New version of “${preview.title}”` : `Upload “${preview.title}”`}</DialogTitle>
        <div className="mb-1.5 flex items-center text-xs text-muted-foreground">
          Design files <InfoTip text={`${ZIP_HELP} The same link then shows the new version, and the client is asked to review it again.`} />
        </div>
        <ZipField file={zip.file} check={zip.check} onPick={f => void zip.pick(f)} disabled={!!step} />
        {error && <p role="alert" className="mt-3 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-400 leading-relaxed">{error}</p>}
        <button type="submit" disabled={!ready}
          className="mt-4 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed">
          {step ? <><Loader2 className="h-4 w-4 animate-spin" /> {step}</> : `Upload version ${preview.currentVersion + 1}`}
        </button>
      </form>
    </ModalOverlay>
  )
}

/** Shown once, right after a link is made: the only moment the app can show it. */
function LinkDialog({ title, token, onClose, onCopied }: { title: string; token: string; onClose: () => void; onCopied: (what: string) => void }) {
  const url = linkFor(token)
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={sheet}>
        <DialogTitle onClose={onClose}>Link for “{title}”</DialogTitle>
        <div className="flex items-center gap-2">
          <input readOnly value={url} onFocus={e => e.target.select()} className={`${field} font-mono text-xs`} aria-label="Preview link" />
          <button type="button" onClick={async () => { if (await copyToClipboard(url)) onCopied('Link copied') }}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg gradient-bg px-3 text-xs font-medium text-white hover:opacity-90">
            <Copy className="h-3.5 w-3.5" /> Copy
          </button>
        </div>
        <p className="mt-2.5 text-xs text-muted-foreground leading-relaxed">
          Copy it now. For safety the app keeps no copy of the link, so it cannot be shown again after you leave this page.
        </p>
        <button type="button" onClick={async () => { if (await copyToClipboard(messageFor(title, url))) onCopied('Message copied') }}
          title="The link with a short note that says what it is, ready to paste into WhatsApp or an email."
          className={`${btn} mt-3 h-9 w-full justify-center`}>
          <MessageCircle className="h-3.5 w-3.5" /> Copy with a message for the client
        </button>
        <div className="mt-2 flex gap-2">
          <a href={url} target="_blank" rel="noopener noreferrer" className={`${btn} h-9 flex-1 justify-center`}><ExternalLink className="h-3.5 w-3.5" /> Open</a>
          <button type="button" onClick={onClose} className={`${btn} h-9 flex-1 justify-center`}>Done</button>
        </div>
      </div>
    </ModalOverlay>
  )
}

function ExpiryDialog({ preview, onClose, onSave }: { preview: StaffPreview; onClose: () => void; onSave: (day: string | null) => Promise<void> }) {
  // The stored instant is the end of a day in India; show that day.
  const current = preview.expiresAt ? new Date(Date.parse(preview.expiresAt) + 5.5 * 3600_000).toISOString().slice(0, 10) : ''
  const [day, setDay] = useState(current)
  const [busy, setBusy] = useState(false)
  const save = async (value: string | null) => { setBusy(true); await onSave(value); setBusy(false) }
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <form className={sheet} onSubmit={e => { e.preventDefault(); void save(day || null) }}>
        <DialogTitle onClose={onClose}>Link expiry</DialogTitle>
        <label className="mb-1.5 block text-xs text-muted-foreground" htmlFor="dp-expiry-edit">The link stops working at the end of</label>
        <input id="dp-expiry-edit" type="date" value={day} min={todayISO()} onChange={e => setDay(e.target.value)} className={field} />
        <div className="mt-4 flex gap-2">
          {preview.expiresAt && <button type="button" disabled={busy} onClick={() => void save(null)} className={`${btn} h-9 flex-1 justify-center`}>No expiry</button>}
          <button type="submit" disabled={busy || !day}
            className="inline-flex h-9 flex-1 items-center justify-center gap-2 rounded-lg gradient-bg text-xs font-medium text-white hover:opacity-90 disabled:opacity-50">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
          </button>
        </div>
      </form>
    </ModalOverlay>
  )
}

// ── The panel ────────────────────────────────────────────────────────────────

function FeedbackLine({ f }: { f: PreviewFeedback }) {
  const approved = f.decision === 'approved'
  return (
    <div className="flex items-start gap-2 text-xs">
      <span className={`mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${approved ? 'bg-emerald-500' : 'bg-amber-400'}`} />
      <div className="min-w-0">
        <p><span className="font-medium text-foreground">{DECISION_LABEL[f.decision]}</span> <span className="text-muted-foreground">· {f.clientName} · {formatDateTime(f.createdAt)}</span></p>
        {f.note && <p className="mt-0.5 whitespace-pre-wrap break-words text-muted-foreground">{f.note}</p>}
      </div>
    </div>
  )
}

/** "about/index.html" → "about"; the entry page → "Home page". */
const pageLabel = (page: string) => page.replace(/(^|\/)index\.html$/, '').replace(/\.html$/, '') || 'Home page'

/** One comment from the client: its pin's number, the words, where on the design it is, and whether it has been dealt with. */
function CommentLine({ c, canEdit, busy, onDone, onDelete }: {
  c: PreviewComment; canEdit: boolean; busy: boolean; onDone: (done: boolean) => void; onDelete: () => void
}) {
  const done = !!c.resolvedAt
  return (
    <div className="flex items-start gap-2.5 text-xs">
      <span title={done ? 'Done' : `Pin ${c.number} on the design`}
        className={`mt-0.5 grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1 text-[10px] font-bold ${done ? 'bg-emerald-500/15 text-emerald-500' : 'bg-amber-500/15 text-amber-500'}`}>
        {done ? <Check className="h-3 w-3" strokeWidth={3} /> : c.number}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground"><span className="font-medium text-foreground">{c.clientName}</span> · {formatDateTime(c.createdAt)}</p>
        <p className={`mt-0.5 whitespace-pre-wrap break-words ${done ? 'text-muted-foreground line-through decoration-muted-foreground/40' : 'text-foreground'}`}>{c.body}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
          {c.pin
            ? <><MapPin className="h-3 w-3 shrink-0" /><span>{pageLabel(c.pin.page)} · {viewLabel(c.pin.width)} view</span>{c.near && <span className="min-w-0 truncate">· near “{c.near}”</span>}</>
            : <span>About the whole design</span>}
          {done && <span>· done{c.resolvedBy ? ` by ${c.resolvedBy}` : ''}, {formatDate(c.resolvedAt!)}</span>}
        </p>
      </div>
      {canEdit && (
        <div className="flex shrink-0 items-center gap-1">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          <button type="button" disabled={busy} onClick={() => onDone(!done)} className={`${btn} px-2 py-1`}
            title={done ? 'Open this comment again' : 'Mark as done. The client sees it ticked on their preview.'}>
            {done ? <><RotateCcw className="h-3 w-3" /> Reopen</> : <><Check className="h-3 w-3" /> Done</>}
          </button>
          <button type="button" disabled={busy} onClick={onDelete} aria-label={`Delete comment ${c.number}`} title="Delete this comment"
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-red-500/10 hover:text-red-400 disabled:opacity-50">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}

type Dialog =
  | { kind: 'new' }
  | { kind: 'delete-comment'; previewId: string; comment: PreviewComment }
  | { kind: 'version'; preview: StaffPreview }
  | { kind: 'link'; preview: { id: string; title: string }; token: string }
  | { kind: 'replace'; preview: StaffPreview }
  | { kind: 'revoke'; preview: StaffPreview }
  | { kind: 'expiry'; preview: StaffPreview }

export function DesignPreviewsPanel({ clientId, previews, installed, commentsInstalled = true, canEdit }: {
  clientId: string
  previews: StaffPreview[]
  /** False until migration 031 has been run. */
  installed: boolean
  /** False until migration 032 has been run: previews work, comments are not offered to the client yet. */
  commentsInstalled?: boolean
  canEdit: boolean
}) {
  const router = useRouter()
  const { toasts, dismiss, success, toastError } = useToast()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  /** Links made while this page has been open. Never stored anywhere else. */
  const [tokens, setTokens] = useState<Record<string, string>>({})

  const remember = (previewId: string, token: string) => setTokens(prev => ({ ...prev, [previewId]: token }))
  const copy = async (previewId: string) => {
    if (await copyToClipboard(linkFor(tokens[previewId]))) success('Link copied')
    else toastError('Could not copy', 'Copy it from the link box instead.')
  }

  const replaceLink = async (p: StaffPreview) => {
    setDialog(null); setBusy(p.id)
    const res = await regenerateDesignLink(clientId, p.id).catch(() => ({ ok: false as const, error: 'Check your connection and try again.' }))
    setBusy(null)
    if (!res.ok) { toastError('Could not make a link', res.error); return }
    remember(p.id, res.data.token)
    setDialog({ kind: 'link', preview: p, token: res.data.token })
    router.refresh()
  }
  const revoke = async (p: StaffPreview) => {
    setDialog(null); setBusy(p.id)
    const res = await revokeDesignLink(clientId, p.id).catch(() => ({ ok: false as const, error: 'Check your connection and try again.' }))
    setBusy(null)
    if (!res.ok) { toastError('Could not revoke the link', res.error); return }
    setTokens(prev => { const next = { ...prev }; delete next[p.id]; return next })
    success('Link revoked', 'The client can no longer open this preview.')
    router.refresh()
  }
  const markComment = async (previewId: string, c: PreviewComment, done: boolean) => {
    setBusy(c.id)
    const res = await setDesignCommentDone(clientId, previewId, c.id, done).catch(() => ({ ok: false as const, error: 'Check your connection and try again.' }))
    setBusy(null)
    if (!res.ok) { toastError('Could not update the comment', res.error); return }
    router.refresh()
  }
  const removeComment = async (previewId: string, c: PreviewComment) => {
    setDialog(null); setBusy(c.id)
    const res = await deleteDesignComment(clientId, previewId, c.id).catch(() => ({ ok: false as const, error: 'Check your connection and try again.' }))
    setBusy(null)
    if (!res.ok) { toastError('Could not delete the comment', res.error); return }
    success('Comment deleted')
    router.refresh()
  }
  const saveExpiry = async (p: StaffPreview, day: string | null) => {
    const res = await setDesignPreviewExpiry(clientId, p.id, day).catch(() => ({ ok: false as const, error: 'Check your connection and try again.' }))
    if (!res.ok) { toastError('Could not save the expiry', res.error); return }
    setDialog(null)
    success(day ? `Link expires ${formatDate(day)}` : 'Link no longer expires')
    router.refresh()
  }

  return (
    <div id="design-previews" className="scroll-mt-24 overflow-hidden rounded-2xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
        <h2 className="flex items-center text-sm font-semibold">
          Design previews
          <InfoTip direction="down" text="Upload a finished website or app design as a zip. The client opens one link, clicks through the real design on desktop, tablet and phone sizes, and approves it or asks for changes." />
        </h2>
        {canEdit && installed && (
          <button type="button" onClick={() => setDialog({ kind: 'new' })} className="flex items-center gap-1 text-xs font-medium text-primary hover:opacity-80">
            <Plus className="h-3.5 w-3.5" /> New preview
          </button>
        )}
      </div>

      {!installed ? (
        <p className="px-5 py-6 text-center text-sm text-muted-foreground">Design previews need a database step that has not been run yet (migration 031).</p>
      ) : previews.length === 0 ? (
        <EmptyState compact icon={MonitorSmartphone} title="No design previews yet"
          body="Upload a finished website or app design to send this client a link they can click through and approve."
          action={canEdit ? { label: 'New preview', onClick: () => setDialog({ kind: 'new' }) } : undefined} />
      ) : (
        <div className="divide-y divide-border/40">
          {previews.map(p => {
            const { Icon, label } = KIND[p.kind]
            const known = !!tokens[p.id]
            const expanded = open === p.id
            const off = p.link !== 'live'
            return (
              <div key={p.id}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
                  <button type="button" onClick={() => setOpen(expanded ? null : p.id)} aria-expanded={expanded}
                    className="flex min-w-0 flex-1 basis-56 items-center gap-3 text-left">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary" title={label}><Icon className="h-4 w-4 text-muted-foreground" /></span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{p.title}</span>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${STATUS_STYLE[p.status]}`}>{STATUS_LABEL[p.status]}</span>
                        {off && p.currentVersion > 0 && (
                          <span className="shrink-0 rounded-full border border-red-500/25 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold text-red-400">
                            {p.link === 'expired' ? 'Link expired' : 'Link off'}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {p.currentVersion > 0 ? `Version ${p.currentVersion}` : 'No version yet'}
                        {p.lastFeedback && ` · ${DECISION_LABEL[p.lastFeedback.decision]} by ${p.lastFeedback.clientName}, ${formatDate(p.lastFeedback.createdAt)}`}
                        {p.openComments > 0 && ` · ${p.openComments} open comment${p.openComments === 1 ? '' : 's'}`}
                        {!off && p.expiresAt && ` · link expires ${formatDate(p.expiresAt)}`}
                      </span>
                    </span>
                    <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-180' : ''}`} />
                  </button>

                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {busy === p.id && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                      {known
                        ? <button type="button" className={btn} onClick={() => void copy(p.id)}><Copy className="h-3.5 w-3.5" /> Copy link</button>
                        : <button type="button" className={btn} disabled={busy === p.id} onClick={() => setDialog({ kind: 'replace', preview: p })}
                            title="The link is shown only once, when it is made. This makes a new one and switches the old one off.">
                            <Link2 className="h-3.5 w-3.5" /> New link
                          </button>}
                      <button type="button" className={btn} onClick={() => setDialog({ kind: 'version', preview: p })} title="Upload a new version. The same link shows it.">
                        <Upload className="h-3.5 w-3.5" /> {p.currentVersion > 0 ? 'New version' : 'Upload'}
                      </button>
                      <OverflowMenu label={`More for ${p.title}`} items={[
                        ...(known ? [{ label: 'Open preview', icon: ExternalLink, onClick: () => { window.open(linkFor(tokens[p.id]), '_blank', 'noopener') } }] : []),
                        { label: expanded ? 'Hide history' : 'History', icon: History, onClick: () => setOpen(expanded ? null : p.id) },
                        { label: p.expiresAt ? 'Change expiry' : 'Set expiry', icon: CalendarClock, onClick: () => setDialog({ kind: 'expiry', preview: p }) },
                        ...(p.link === 'revoked' ? [] : [{ label: 'Revoke link', icon: Link2Off, danger: true, separatorBefore: true, onClick: () => setDialog({ kind: 'revoke', preview: p }) }]),
                      ]} />
                    </div>
                  )}
                </div>

                {expanded && (
                  <div className="space-y-3 border-t border-border/40 bg-secondary/20 px-5 py-3.5">
                    {p.versions.length === 0 && <p className="text-xs text-muted-foreground">Nothing uploaded yet.</p>}
                    {p.versions.map(v => (
                      <div key={v.version}>
                        <p className="text-xs">
                          <span className="font-semibold">Version {v.version}</span>
                          <span className="text-muted-foreground"> · {formatDate(v.createdAt)} · {v.fileCount} files · {formatBytes(v.totalBytes)}{v.uploadedBy ? ` · ${v.uploadedBy}` : ''}</span>
                        </p>
                        <div className="mt-1.5 space-y-1.5 pl-1">
                          {v.feedback.length === 0 && v.comments.length === 0
                            ? <p className="text-xs text-muted-foreground">No feedback on this version.</p>
                            : v.feedback.map(f => <FeedbackLine key={f.id} f={f} />)}
                        </div>
                        {v.comments.length > 0 && (
                          <div className="mt-2.5 pl-1">
                            <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                              <MessageCircle className="h-3 w-3" /> Comments · {v.comments.filter(c => !c.resolvedAt).length} open of {v.comments.length}
                            </p>
                            <div className="space-y-2.5">
                              {v.comments.map(c => (
                                <CommentLine key={c.id} c={c} canEdit={canEdit} busy={busy === c.id}
                                  onDone={done => void markComment(p.id, c, done)}
                                  onDelete={() => setDialog({ kind: 'delete-comment', previewId: p.id, comment: c })} />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                    {!commentsInstalled && p.versions.length > 0 && (
                      <p className="text-xs text-muted-foreground">Clients cannot leave comments on the design yet: that needs a database step that has not been run (migration 032).</p>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {dialog?.kind === 'new' && (
        <NewPreviewDialog clientId={clientId} onClose={() => setDialog(null)}
          onCreated={(previewId, token, title) => {
            remember(previewId, token)
            setDialog({ kind: 'link', preview: { id: previewId, title }, token })
            router.refresh()
          }} />
      )}
      {dialog?.kind === 'version' && (
        <NewVersionDialog clientId={clientId} preview={dialog.preview} onClose={() => setDialog(null)}
          onUploaded={version => {
            setDialog(null)
            success(`Version ${version} is live`, dialog.preview.link === 'live' ? 'The same link now shows it.' : 'Make a new link to share it.')
            router.refresh()
          }} />
      )}
      {dialog?.kind === 'link' && (
        <LinkDialog title={dialog.preview.title} token={dialog.token} onClose={() => setDialog(null)} onCopied={what => success(what)} />
      )}
      {dialog?.kind === 'expiry' && (
        <ExpiryDialog preview={dialog.preview} onClose={() => setDialog(null)} onSave={day => saveExpiry(dialog.preview, day)} />
      )}
      {dialog?.kind === 'replace' && (
        <ConfirmDialog
          title="Make a new link?"
          body={dialog.preview.link === 'live'
            ? 'The app keeps no copy of a link, so the current one cannot be shown again. A new link replaces it: the old link stops working, and the client needs the new one.'
            : 'This switches the preview back on with a new link to send to the client.'}
          confirmLabel="Make new link"
          onConfirm={() => void replaceLink(dialog.preview)} onCancel={() => setDialog(null)} />
      )}
      {dialog?.kind === 'delete-comment' && (
        <ConfirmDialog danger
          title={`Delete comment ${dialog.comment.number}?`}
          body={`“${dialog.comment.body.length > 140 ? `${dialog.comment.body.slice(0, 139)}…` : dialog.comment.body}” from ${dialog.comment.clientName} will be removed for good, here and on the client's preview. To keep it and show it is dealt with, mark it done instead.`}
          confirmLabel="Delete comment"
          onConfirm={() => void removeComment(dialog.previewId, dialog.comment)} onCancel={() => setDialog(null)} />
      )}
      {dialog?.kind === 'revoke' && (
        <ConfirmDialog danger
          title="Revoke the link?"
          body="The client will no longer be able to open this preview. The design and its feedback are kept, and a new link switches it back on."
          confirmLabel="Revoke link"
          onConfirm={() => void revoke(dialog.preview)} onCancel={() => setDialog(null)} />
      )}
      <ToastContainer toasts={toasts} onDismiss={dismiss} />
    </div>
  )
}
