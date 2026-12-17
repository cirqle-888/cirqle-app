'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import {
  X, Search, Check, CheckCheck, Hash, Lock, Star, Pin, Bell, BellOff, AtSign, FileText, Link2,
  Download, Clock, Trash2, Plus, Loader2, BarChart3, Pencil, Archive, Image as ImageIcon,
  Shapes,
} from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import {
  forwardMessages, listSharedContent, listPinnedMessages, listStarred, listScheduled, cancelScheduled,
  scheduleMessage, createPoll, setConversationNotify, setConversationPinned, listMoveTargets, moveMessageToWork,
  type SavedMessage, type SharedFile, type SharedLink, type ScheduledMessage, type NotifyLevel, type MoveTarget,
} from '@/app/(dashboard)/dashboard/chat/actions-plus'
import { getReadReceipts, getAttachmentUrl, listClientsForChat, listServicesForChat, usualServiceForClient, setConversationKeepOriginals, setRoomPicture, type ChatConversation, type ChatMessage, type ReadReceiptDetail } from '@/app/(dashboard)/dashboard/chat/actions'
import { createManualRequest } from '@/app/(dashboard)/dashboard/requests/actions'
import { POLL_MAX_OPTIONS } from '@/lib/chat/polls'
import { parseQuickTasks, QUICK_TASKS_MAX } from '@/lib/chat/quick-tasks'
import Select from '@/components/ui/select'
import { uploadRoomPicture } from '@/lib/avatars/upload'
import { isAppleMobileWeb } from '@/lib/open-window'
import { KindTile } from './kind-tile'
import { chatKind } from '@/lib/chat/kinds'

type Mask = (name?: string | null, cqid?: string | null) => string

const shell = 'bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full shadow-2xl overflow-hidden flex flex-col min-h-0 max-h-[88dvh]'
/** Today as YYYY-MM-DD in this device's time zone (toISOString would give UTC's date). */
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const stamp = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

function Head({ title, sub, onClose }: { title: string; sub?: string; onClose: () => void }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-4">
      <div className="min-w-0">
        <h2 className="truncate font-semibold">{title}</h2>
        {sub && <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>}
      </div>
      <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-4 w-4" /></button>
    </div>
  )
}

// ── Forward ───────────────────────────────────────────────────────────────────

export function ForwardDialog({ messageIds, conversations, nameOf, onClose, onDone }: {
  messageIds: string[]
  conversations: ChatConversation[]
  nameOf: (c: ChatConversation) => string
  onClose: () => void
  onDone: (sent: number, targets: string[]) => void
}) {
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  const options = useMemo(() => conversations
    .filter(c => c.isMember && !c.blocked)
    .filter(c => !q.trim() || nameOf(c).toLowerCase().includes(q.trim().toLowerCase())), [conversations, q, nameOf])
  const toggle = (id: string) => setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : p.length >= 10 ? p : [...p, id]))
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md`}>
        <Head title="Forward to…" sub={`${messageIds.length} message${messageIds.length === 1 ? '' : 's'} · up to 10 chats`} onClose={onClose} />
        <div className="shrink-0 px-5 pt-3">
          <div className="flex items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search chats" className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {options.map(c => (
            <label key={c.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-secondary/60">
              <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} className="h-4 w-4 accent-violet-500" />
              {c.type === 'dm' ? <span className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-[10px] font-medium">{nameOf(c).slice(0, 2).toUpperCase()}</span>
                : c.isPrivate ? <Lock className="h-4 w-4 text-muted-foreground" /> : <Hash className="h-4 w-4 text-muted-foreground" />}
              <span className="min-w-0 flex-1 truncate text-sm">{nameOf(c)}</span>
            </label>
          ))}
          {!options.length && <p className="px-2 py-6 text-center text-sm text-muted-foreground">No chat matches.</p>}
        </div>
        <div className="shrink-0 border-t border-border px-5 py-4">
          {error && <p className="mb-2 text-xs text-red-500">{error}</p>}
          <button disabled={!picked.length || pending}
            onClick={() => start(async () => {
              const res = await forwardMessages(messageIds, picked)
              if (res.ok) onDone(res.data.sent, picked); else setError(res.error)
            })}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white disabled:opacity-50">
            {pending && <Loader2 className="h-4 w-4 animate-spin" />} Forward{picked.length ? ` to ${picked.length}` : ''}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}

// ── Move a message into a request or task chat ───────────────────────────────

const KIND_LABEL: Record<string, string> = { request: 'Request', task: 'Task', plan: 'Plan', plan_item: 'Post', project: 'Campaign' }

/**
 * Posted in the client's room by mistake: pick the request or task chat it
 * belongs in. Open work first; finished work below, marked Closed.
 */
export function MoveToWorkDialog({ message, onClose, onMoved }: {
  message: ChatMessage
  onClose: () => void
  onMoved: (targetId: string, name: string) => void
}) {
  const [targets, setTargets] = useState<MoveTarget[] | null>(null)
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState('')
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  useEffect(() => {
    let alive = true
    listMoveTargets(message.id).then(res => { if (!alive) return; if (res.ok) setTargets(res.data); else { setTargets([]); setError(res.error) } })
    return () => { alive = false }
  }, [message.id])
  const shown = (targets ?? []).filter(t => !q.trim() || t.name.toLowerCase().includes(q.trim().toLowerCase()))
  const target = targets?.find(t => t.id === picked)
  const replies = message.replyCount > 0 ? ` and its ${message.replyCount} repl${message.replyCount === 1 ? 'y' : 'ies'}` : ''
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md`}>
        <Head title="Move to request / task" sub={`The message${replies} moves there, with its files and reactions`} onClose={onClose} />
        <div className="shrink-0 px-5 pt-3">
          <div className="flex items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search this client's work" className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {!targets && <p className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
          {shown.map(t => (
            <label key={t.id} className={`flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-secondary/60 ${t.closed ? 'opacity-70' : ''}`}>
              <input type="radio" name="move-target" checked={picked === t.id} onChange={() => setPicked(t.id)} className="h-4 w-4 accent-violet-500" />
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{KIND_LABEL[t.type] ?? t.type}</span>
              <span className="min-w-0 flex-1 truncate text-sm">{t.name}</span>
              {t.closed && <span className="shrink-0 text-[11px] text-muted-foreground">Closed</span>}
            </label>
          ))}
          {targets && !shown.length && (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">
              {targets.length ? 'Nothing matches.' : 'No request or task chat of this client that you are in.'}
            </p>
          )}
        </div>
        <div className="shrink-0 border-t border-border px-5 py-4">
          {error && <p className="mb-2 text-xs text-red-500">{error}</p>}
          <button disabled={!target || pending}
            onClick={() => target && start(async () => {
              const res = await moveMessageToWork(message.id, target.id)
              if (res.ok) onMoved(res.data.targetId, target.name); else setError(res.error)
            })}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white disabled:opacity-50">
            {pending && <Loader2 className="h-4 w-4 animate-spin" />} Move{target ? ` to ${target.name}` : ''}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}

// ── Message info: who has seen it ─────────────────────────────────────────────

export function MessageInfoDialog({ message, mask, onClose }: { message: ChatMessage; mask: Mask; onClose: () => void }) {
  const [detail, setDetail] = useState<ReadReceiptDetail | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    getReadReceipts(message.id).then(res => { if (!alive) return; if (res.ok) setDetail(res.data); else setError(res.error) })
    return () => { alive = false }
  }, [message.id])
  const person = (p: { employeeId: string; name: string; cqid: string; designation: string | null }, right?: string) => (
    <div key={p.employeeId} className="flex items-center gap-3 py-2">
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-muted text-[11px] font-medium">{mask(p.name, p.cqid).slice(0, 2).toUpperCase()}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{mask(p.name, p.cqid)}</span>
        {p.designation && <span className="block truncate text-xs text-muted-foreground">{p.designation}</span>}
      </span>
      {right && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{right}</span>}
    </div>
  )
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-sm`}>
        <Head title="Message info" sub={`Sent ${stamp(message.createdAt)}`} onClose={onClose} />
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          <p className="mb-3 line-clamp-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">{message.kind === 'voice' ? 'Voice message' : message.body || 'File'}</p>
          {error && <p className="text-sm text-red-500">{error}</p>}
          {!detail && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
          {detail && (
            <>
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-sky-500"><CheckCheck className="h-3.5 w-3.5" /> Seen by {detail.readers.length}</p>
              {detail.readers.length ? detail.readers.map(r => person(r, stamp(r.readAt))) : <p className="py-2 text-sm text-muted-foreground">Nobody yet.</p>}
              {detail.delivered.length > 0 && (
                <>
                  <p className="mt-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><CheckCheck className="h-3.5 w-3.5" /> Delivered to {detail.delivered.length}</p>
                  {detail.delivered.map(d => person(d, stamp(d.deliveredAt)))}
                </>
              )}
              {detail.unread.length > 0 && (
                <>
                  <p className="mt-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Check className="h-3.5 w-3.5" /> Not delivered yet · {detail.unread.length}</p>
                  <div className="opacity-75">{detail.unread.map(u => person(u))}</div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </ModalOverlay>
  )
}

// ── Chat details: notifications, pinned, media, files, links, scheduled ──────

type Tab = 'about' | 'pinned' | 'media' | 'files' | 'links' | 'scheduled'

export function ChatDetailsDialog({ conversation, title, initialTab = 'about', onClose, onChanged, onJump, onOpenImage, onRename, onChangeType, onArchive, onDelete }: {
  conversation: ChatConversation
  title: string
  initialTab?: Tab
  onRename?: () => void
  /** Owner, moderator or admin: make this a client, department, internal or plain channel. */
  onChangeType?: () => void
  onArchive?: () => void
  onDelete?: () => void
  onClose: () => void
  /** Pin / notification / full-quality setting changed — refresh the list. */
  onChanged: (patch: Partial<Pick<ChatConversation, 'pinned' | 'notifyLevel' | 'keepOriginals' | 'clientLogoUrl' | 'pictureUrl'>>) => void
  onJump: (messageId: string) => void
  onOpenImage: (images: { id: string; url: string; name: string; mimeType?: string | null; originalUrl?: string | null; originalSizeBytes?: number | null }[], startId: string) => void
}) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [shared, setShared] = useState<{ media: SharedFile[]; files: SharedFile[]; links: SharedLink[] } | null>(null)
  const [pinned, setPinned] = useState<SavedMessage[] | null>(null)
  const [scheduled, setScheduled] = useState<ScheduledMessage[] | null>(null)
  const [level, setLevel] = useState<NotifyLevel>(conversation.notifyLevel)
  const [isPinned, setIsPinned] = useState(conversation.pinned)
  const [keepOriginals, setKeepOriginals] = useState(!!conversation.keepOriginals)
  const [error, setError] = useState('')

  const [loadError, setLoadError] = useState('')
  const [revision, setRevision] = useState(0)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    setLoadError('')
    const failed = (message: string) => { if (alive) setLoadError(message) }
    if ((tab === 'media' || tab === 'files' || tab === 'links') && !shared) {
      listSharedContent(conversation.id).then(r => { if (alive) { if (r.ok) setShared(r.data); else failed(r.error) } }).catch(() => failed('Could not load shared content.'))
    }
    if (tab === 'pinned' && !pinned) listPinnedMessages(conversation.id).then(r => { if (alive) { if (r.ok) setPinned(r.data); else failed(r.error) } }).catch(() => failed('Could not load pinned messages.'))
    if (tab === 'scheduled' && !scheduled) listScheduled(conversation.id).then(r => { if (alive) { if (r.ok) setScheduled(r.data); else failed(r.error) } }).catch(() => failed('Could not load scheduled messages.'))
    return () => { alive = false }
  }, [tab, conversation.id, shared, pinned, scheduled, revision])

  const setNotify = async (next: NotifyLevel) => {
    if (saving) return
    setSaving(true); setError('')
    try {
      const res = await setConversationNotify(conversation.id, next)
      if (res.ok) { setLevel(next); onChanged({ notifyLevel: next }) } else setError(res.error)
    } catch { setError('Could not update notifications. Please try again.') }
    finally { setSaving(false) }
  }
  const togglePinned = async () => {
    if (saving) return
    const next = !isPinned
    setSaving(true); setError('')
    try {
      const res = await setConversationPinned(conversation.id, next)
      if (res.ok) { setIsPinned(next); onChanged({ pinned: next }) } else setError(res.error)
    } catch { setError('Could not update this preference. Please try again.') }
    finally { setSaving(false) }
  }
  const toggleKeepOriginals = async () => {
    if (saving) return
    const next = !keepOriginals
    setSaving(true); setError('')
    try {
      const res = await setConversationKeepOriginals(conversation.id, next)
      if (res.ok) { setKeepOriginals(next); onChanged({ keepOriginals: next }) } else setError(res.error)
    } catch { setError('Could not update this setting. Please try again.') }
    finally { setSaving(false) }
  }
  const [picture, setPicture] = useState<string | null>(conversation.clientLogoUrl)
  const [uploaded, setUploaded] = useState<string | null>(conversation.pictureUrl ?? null)
  const pictureInput = useRef<HTMLInputElement>(null)
  const changePicture = async (file: File | undefined) => {
    if (!file || saving) return
    if (!file.type.startsWith('image/')) { setError('Choose a picture (PNG, JPG or WebP).'); return }
    setSaving(true); setError('')
    try {
      const url = await uploadRoomPicture(conversation.id, file)
      const res = await setRoomPicture(conversation.id, url)
      if (!res.ok) { setError(res.error); return }
      setPicture(url); setUploaded(url)
      onChanged({ clientLogoUrl: url, pictureUrl: url })
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change the picture. Try again.') }
    finally { setSaving(false); if (pictureInput.current) pictureInput.current.value = '' }
  }
  const removePicture = async () => {
    if (saving) return
    setSaving(true); setError('')
    try {
      const res = await setRoomPicture(conversation.id, null)
      if (!res.ok) { setError(res.error); return }
      // The made picture or the client's logo shows again after the next refresh.
      setPicture(null); setUploaded(null)
      onChanged({ clientLogoUrl: null, pictureUrl: null })
    } catch { setError('Could not remove the picture. Try again.') }
    finally { setSaving(false) }
  }
  const openFile = async (f: SharedFile) => {
    // Open synchronously so the browser does not block the download tab after
    // the signed-URL request resolves. Close it if that request fails.
    // iPhone / iPad: open the file by its own address, so Back in that window has no blank page to land on.
    if (isAppleMobileWeb()) { window.open(`/api/chat/attachments/${encodeURIComponent(f.attachmentId)}`, '_blank'); return }
    const target = window.open('about:blank', '_blank')
    if (target) target.opener = null
    try {
      const res = await getAttachmentUrl(f.attachmentId)
      if (!res.ok) { target?.close(); setError(res.error); return }
      if (target) target.location.href = res.data.url
      else setError('Allow popups for this site to open the file.')
    } catch { target?.close(); setError('Could not open this file. Please try again.') }
  }

  const tabs: [Tab, string][] = [['about', 'About'], ['pinned', 'Pinned'], ['media', 'Media'], ['files', 'Files'], ['links', 'Links'], ['scheduled', 'Scheduled']]
  const empty = (text: string) => <p className="py-10 text-center text-sm text-muted-foreground">{text}</p>
  const loading = loadError ? <div role="alert" className="py-8 text-center text-sm text-destructive">{loadError}<button onClick={() => setRevision(value => value + 1)} className="ml-2 rounded-lg border border-border px-3 py-2 text-foreground">Retry</button></div> : <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
  const saved = (m: SavedMessage) => (
    <button key={m.id} onClick={() => { onClose(); onJump(m.id) }} className="block w-full rounded-lg px-2 py-2 text-left hover:bg-secondary/60">
      <span className="flex items-center gap-2 text-xs text-muted-foreground"><span className="font-medium text-foreground">{m.senderCqid ?? 'Someone'}</span>{stamp(m.createdAt)}</span>
      <span className="line-clamp-2 text-sm">{m.body}</span>
    </button>
  )
  const notifyOptions: { key: NotifyLevel; label: string; sub: string; Icon: typeof Bell }[] = [
    { key: 'all', label: 'All messages', sub: 'Every new message alerts you', Icon: Bell },
    { key: 'mentions', label: 'Mentions only', sub: 'Only when someone @mentions you', Icon: AtSign },
    { key: 'none', label: 'Muted', sub: 'No alerts — unread counts still show', Icon: BellOff },
  ]

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-lg sm:h-[34rem]`}>
        <Head title={title} sub={`${conversation.type === 'dm' ? 'Direct message' : conversation.category === 'client' ? 'Client conversation' : 'Conversation'} · ${conversation.members.length} member${conversation.members.length === 1 ? '' : 's'}`} onClose={onClose} />
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-3 py-2">
          {tabs.map(([k, label]) => (
            <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}
              className={`min-h-10 shrink-0 rounded-lg px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${tab === k ? 'bg-muted font-medium' : 'text-muted-foreground hover:text-foreground'}`}>{label}</button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
          {tab === 'about' && (
            <div className="space-y-4">
              {/* The room's picture: those who can rename the room can change it. */}
              {onRename && conversation.type !== 'dm' && (
                <div className="flex items-center gap-3 rounded-xl border border-border px-3 py-3">
                  <KindTile kind={chatKind(conversation)} name={title} isPrivate={conversation.isPrivate} size="lg" imageUrl={picture} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">Chat picture</p>
                    <p className="text-xs text-muted-foreground">Square picture, shown to everyone in the list.</p>
                  </div>
                  <input ref={pictureInput} type="file" accept="image/*" className="hidden" onChange={e => changePicture(e.target.files?.[0])} />
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <button type="button" disabled={saving} onClick={() => pictureInput.current?.click()} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
                      {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageIcon className="h-3.5 w-3.5" />} Change
                    </button>
                    {uploaded && <button type="button" disabled={saving} onClick={removePicture} className="text-xs text-muted-foreground hover:text-destructive">Remove</button>}
                  </div>
                </div>
              )}
              {conversation.topic && <p className="text-sm text-muted-foreground">{conversation.topic}</p>}
              {(onRename || onArchive || onDelete) && <section aria-label="Manage conversation" className="overflow-hidden rounded-xl border border-border">
                <p className="border-b border-border bg-muted/40 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Manage conversation</p>
                {onRename && <button onClick={onRename} className="flex min-h-12 w-full items-center gap-3 px-3 py-3 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"><Pencil className="h-4 w-4 text-muted-foreground" /><span><span className="block text-sm font-medium">Rename {conversation.type === 'dm' ? 'chat for you' : 'conversation'}</span><span className="block text-xs text-muted-foreground">{conversation.type === 'dm' ? 'Set a personal chat nickname' : 'Update the name everyone sees in chat'}</span></span></button>}
                {onChangeType && <button onClick={onChangeType} className="flex min-h-12 w-full items-center gap-3 border-t border-border px-3 py-3 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"><Shapes className="h-4 w-4 text-muted-foreground" /><span><span className="block text-sm font-medium">Change type</span><span className="block text-xs text-muted-foreground">Make this a client, department, internal or team channel</span></span></button>}
                {onArchive && <button onClick={onArchive} className="flex min-h-12 w-full items-center gap-3 border-t border-border px-3 py-3 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"><Archive className="h-4 w-4 text-muted-foreground" /><span><span className="block text-sm font-medium">Archive {conversation.type === 'dm' ? 'for me' : 'conversation'}</span><span className="block text-xs text-muted-foreground">Keep history and restore from Archived chats</span></span></button>}
                {onDelete && <button onClick={onDelete} className="flex min-h-12 w-full items-center gap-3 border-t border-border px-3 py-3 text-left hover:bg-destructive/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-destructive"><Trash2 className="h-4 w-4 text-destructive" /><span><span className="block text-sm font-medium text-destructive">Delete {conversation.type === 'dm' ? 'for me' : 'conversation'}</span><span className="block text-xs text-muted-foreground">Move to Recently deleted; history is retained</span></span></button>}
              </section>}
              <button disabled={saving} onClick={togglePinned} className="flex w-full items-center gap-3 rounded-xl border border-border px-3 py-3 text-left hover:bg-secondary/50">
                <Pin className={`h-4 w-4 ${isPinned ? 'fill-current text-violet-500' : 'text-muted-foreground'}`} />
                <span className="flex-1 text-sm">{isPinned ? 'Pinned to the top of your list' : 'Pin to the top of your list'}</span>
                <span className="text-xs text-muted-foreground">{isPinned ? 'Unpin' : 'Pin'}</span>
              </button>
              {/* Pictures are sent small for speed; a client or print room keeps every original too (Save HD). Those who can rename the room set it. */}
              {onRename && conversation.type !== 'dm' && (
                <button disabled={saving} role="switch" aria-checked={keepOriginals} onClick={toggleKeepOriginals} className="flex w-full items-center gap-3 rounded-xl border border-border px-3 py-3 text-left hover:bg-secondary/50">
                  <ImageIcon className={`h-4 w-4 ${keepOriginals ? 'text-violet-500' : 'text-muted-foreground'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm">Keep pictures in full quality</span>
                    <span className="block text-xs text-muted-foreground">{keepOriginals ? 'Every picture sent here is kept in full quality: Save HD on all of them.' : 'Pictures are sent small for speed. Turn on for client work and printing.'}</span>
                  </span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${keepOriginals ? 'bg-violet-500 text-white' : 'bg-muted text-muted-foreground'}`}>{keepOriginals ? 'On' : 'Off'}</span>
                </button>
              )}
              <div>
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Notifications</p>
                <div className="overflow-hidden rounded-xl border border-border">
                  {notifyOptions.map(o => (
                    <button key={o.key} disabled={saving} aria-pressed={level === o.key} onClick={() => setNotify(o.key)} className="flex w-full items-center gap-3 border-b border-border px-3 py-2.5 text-left last:border-b-0 hover:bg-secondary/50">
                      <o.Icon className="h-4 w-4 text-muted-foreground" />
                      <span className="flex-1"><span className="block text-sm">{o.label}</span><span className="block text-xs text-muted-foreground">{o.sub}</span></span>
                      {level === o.key && <Check className="h-4 w-4 text-violet-500" />}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          {tab === 'pinned' && (!pinned ? loading : pinned.length ? pinned.map(saved) : empty('No pinned messages. Press and hold a message to pin it.'))}
          {tab === 'media' && (!shared ? loading : shared.media.length ? (
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
              {shared.media.filter(m => m.url).map(m => (
                <button key={m.attachmentId} className="aspect-square overflow-hidden rounded-lg bg-muted"
                  onClick={() => onOpenImage(shared.media.filter(x => x.url).map(x => ({ id: x.attachmentId, url: x.url!, name: x.fileName, mimeType: x.mimeType, originalUrl: x.originalUrl ?? null, originalSizeBytes: x.originalSizeBytes ?? null })), m.attachmentId)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={m.url!} alt={m.fileName} loading="lazy" className="h-full w-full object-cover" />
                </button>
              ))}
            </div>
          ) : empty('No pictures shared here yet.'))}
          {tab === 'files' && (!shared ? loading : shared.files.length ? shared.files.map(f => (
            <button key={f.attachmentId} onClick={() => openFile(f)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-secondary/60">
              <FileText className="h-5 w-5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm">{f.fileName}</span><span className="block text-xs text-muted-foreground">{f.senderCqid ?? ''} · {stamp(f.createdAt)}</span></span>
              <Download className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
          )) : empty('No files shared here yet.'))}
          {tab === 'links' && (!shared ? loading : shared.links.length ? shared.links.map((l, i) => (
            <a key={`${l.messageId}-${i}`} href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-secondary/60">
              <Link2 className="h-5 w-5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm">{l.title ?? l.url}</span><span className="block truncate text-xs text-muted-foreground">{l.title ? l.url : `${l.senderCqid ?? ''} · ${stamp(l.createdAt)}`}</span></span>
            </a>
          )) : empty('No links shared here yet.'))}
          {tab === 'scheduled' && (!scheduled ? loading : scheduled.length ? scheduled.map(s => (
            <div key={s.id} className="flex items-start gap-3 rounded-lg px-2 py-2">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1"><span className="block text-xs text-muted-foreground">{stamp(s.sendAt)}</span><span className="line-clamp-3 text-sm">{s.body}</span></span>
              <button aria-label="Cancel this scheduled message" className="rounded p-1.5 text-muted-foreground hover:text-red-500"
                onClick={async () => { try { const r = await cancelScheduled(s.id); if (r.ok) setScheduled(list => (list ?? []).filter(x => x.id !== s.id)); else setError(r.error) } catch { setError('Could not cancel this message. Please try again.') } }}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )) : empty('Nothing scheduled. Write a message and tap the clock to send it later.'))}
        </div>
      </div>
    </ModalOverlay>
  )
}

// ── Starred, across all my chats ──────────────────────────────────────────────

export function StarredDialog({ convName, onClose, onOpen }: {
  convName: (conversationId: string, fallback: string | null) => string
  onClose: () => void
  onOpen: (conversationId: string, messageId: string) => void
}) {
  const [items, setItems] = useState<SavedMessage[] | null>(null)
  useEffect(() => { let alive = true; listStarred().then(r => { if (alive) setItems(r.ok ? r.data : []) }); return () => { alive = false } }, [])
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md sm:h-[30rem]`}>
        <Head title="Starred messages" sub="Only you can see these" onClose={onClose} />
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {!items ? <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
            : !items.length ? <p className="py-10 text-center text-sm text-muted-foreground">Nothing starred yet. Press and hold a message, then Star.</p>
            : items.map(m => (
              <button key={m.id} onClick={() => { onClose(); onOpen(m.conversationId, m.id) }} className="block w-full rounded-lg px-2 py-2 text-left hover:bg-secondary/60">
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                  <span className="font-medium text-foreground">{m.senderCqid ?? 'Someone'}</span>
                  <span className="truncate">{convName(m.conversationId, m.conversationName)}</span>
                  <span className="ml-auto shrink-0">{stamp(m.createdAt)}</span>
                </span>
                <span className="line-clamp-2 text-sm">{m.body}</span>
              </button>
            ))}
        </div>
      </div>
    </ModalOverlay>
  )
}

// ── Send later ────────────────────────────────────────────────────────────────

function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function ScheduleDialog({ conversationId, initialText, onClose, onScheduled }: {
  conversationId: string
  initialText: string
  onClose: () => void
  onScheduled: (s: ScheduledMessage) => void
}) {
  const [text, setText] = useState(initialText)
  const [now] = useState(() => new Date())
  const presets = useMemo(() => {
    const inAnHour = new Date(now.getTime() + 3_600_000)
    const tomorrow9 = new Date(now); tomorrow9.setDate(now.getDate() + 1); tomorrow9.setHours(9, 0, 0, 0)
    const monday9 = new Date(now); monday9.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7)); monday9.setHours(9, 0, 0, 0)
    return [['In 1 hour', inAnHour], ['Tomorrow 9:00', tomorrow9], ['Monday 9:00', monday9]] as [string, Date][]
  }, [now])
  const [when, setWhen] = useState(() => localInput(presets[1][1]))
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md`}>
        <Head title="Send later" sub="It goes out at the time you pick" onClose={onClose} />
        <div className="space-y-3 px-5 py-4">
          <textarea value={text} onChange={e => setText(e.target.value)} rows={3} placeholder="Message"
            className="w-full resize-none rounded-lg border border-border bg-transparent px-3 py-2 text-sm outline-none focus:border-foreground/40" />
          <div className="flex flex-wrap gap-2">
            {presets.map(([label, d]) => (
              <button key={label} type="button" onClick={() => setWhen(localInput(d))}
                className={`rounded-full border px-3 py-1 text-xs ${when === localInput(d) ? 'border-violet-500/60 bg-violet-500/15' : 'border-border text-muted-foreground hover:text-foreground'}`}>{label}</button>
            ))}
          </div>
          <input type="datetime-local" value={when} min={localInput(now)} onChange={e => setWhen(e.target.value)}
            className="w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm outline-none focus:border-foreground/40" />
          <p className="text-[11px] text-muted-foreground">It is sent at that time while anyone on the team has the app open; otherwise as soon as the next person opens it.</p>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <button disabled={!text.trim() || !when || pending}
            onClick={() => start(async () => {
              const res = await scheduleMessage(conversationId, text, new Date(when).toISOString())
              if (res.ok) onScheduled(res.data); else setError(res.error)
            })}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white disabled:opacity-50">
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clock className="h-4 w-4" />} Schedule
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}

// ── New poll ──────────────────────────────────────────────────────────────────

export function PollDialog({ conversationId, onClose, onCreated }: { conversationId: string; onClose: () => void; onCreated: () => void }) {
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState(['', ''])
  const [multi, setMulti] = useState(false)
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  const field = 'w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm outline-none focus:border-foreground/40'
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md`}>
        <Head title="New poll" onClose={onClose} />
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <input value={question} onChange={e => setQuestion(e.target.value)} placeholder="Ask a question" className={field} autoFocus />
          <div className="space-y-2">
            {options.map((o, i) => (
              <div key={i} className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 shrink-0 text-muted-foreground" />
                <input value={o} onChange={e => setOptions(list => list.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`Option ${i + 1}`} className={field} />
                {options.length > 2 && (
                  <button aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(list => list.filter((_, j) => j !== i))} className="rounded p-1.5 text-muted-foreground hover:text-red-500"><X className="h-4 w-4" /></button>
                )}
              </div>
            ))}
            {options.length < POLL_MAX_OPTIONS && (
              <button onClick={() => setOptions(list => [...list, ''])} className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><Plus className="h-4 w-4" /> Add option</button>
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input type="checkbox" checked={multi} onChange={e => setMulti(e.target.checked)} className="accent-violet-500" /> Allow more than one answer
          </label>
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
        <div className="shrink-0 border-t border-border px-5 py-4">
          <button disabled={pending}
            onClick={() => start(async () => {
              const res = await createPoll(conversationId, question, options, multi)
              if (res.ok) onCreated(); else setError(res.error)
            })}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white disabled:opacity-50">
            {pending && <Loader2 className="h-4 w-4 animate-spin" />} Send poll
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}


// ── Quick tasks: a list, one task per line ────────────────────────────────────

/**
 * Quick tasks: type or paste a list, one per line, and each line becomes its
 * own request for this client in one go — each with its own discussion, opened
 * from the Work panel. One service and one due date cover the whole list.
 */
export function QuickTasksDialog({ defaultClientId, clientName, initialText = '', onClose, onCreated }: {
  defaultClientId: string | null
  clientName?: string | null
  initialText?: string
  onClose: () => void
  onCreated: (ids: string[], titles: string[]) => void
}) {
  const fixedClient = !!defaultClientId && !!clientName
  const [clients, setClients] = useState<{ id: string; name: string }[]>([])
  const [services, setServices] = useState<{ id: string; name: string }[]>([])
  const [clientId, setClientId] = useState(defaultClientId ?? '')
  const [serviceId, setServiceId] = useState('')
  const [dueDate, setDueDate] = useState(() => localToday())
  const [list, setList] = useState(() => parseQuickTasks(initialText).join('\n'))
  const [error, setError] = useState('')
  const [done, setDone] = useState(0)
  const [pending, start] = useTransition()
  useEffect(() => {
    let alive = true
    if (!fixedClient) listClientsForChat().then(r => { if (alive && r.ok) setClients(r.data) })
    listServicesForChat().then(r => { if (alive && r.ok) setServices(r.data) })
    return () => { alive = false }
  }, [fixedClient])
  const serviceTouched = useRef(false)
  useEffect(() => {
    if (!clientId) return
    let alive = true
    usualServiceForClient(clientId).then(r => {
      if (alive && r.ok && r.data && !serviceTouched.current) setServiceId(r.data)
    })
    return () => { alive = false }
  }, [clientId])
  const tasks = parseQuickTasks(list)
  const missing = !clientId ? 'client' : !tasks.length ? 'a task' : !serviceId ? 'service' : !dueDate ? 'due date' : ''
  const field = 'w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm outline-none focus:border-foreground/40'
  const label = 'mb-1 block text-xs font-medium text-muted-foreground'
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md`}>
        <Head title="Quick tasks" sub={fixedClient ? `For ${clientName} · one task per line` : 'One task per line'} onClose={onClose} />
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {!fixedClient && (
            <div>
              <label className={label}>Client *</label>
              <Select value={clientId} onChange={e => setClientId(e.target.value)} aria-label="Client" className={field}>
                <option value="">Choose client…</option>
                {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          )}
          <div>
            <label className={label}>Tasks * <span className="font-normal">({tasks.length}{tasks.length === QUICK_TASKS_MAX ? ', the most at once' : ''})</span></label>
            <textarea value={list} onChange={e => setList(e.target.value)} rows={6} autoFocus
              placeholder={'Offer poster\n3 Instagram stories\nReel cover'} className={`${field} resize-none`} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={label}>Service *</label>
              <Select value={serviceId} onChange={e => { serviceTouched.current = true; setServiceId(e.target.value) }} aria-label="Service" className={field}>
                <option value="">Choose…</option>
                {services.map(sv => <option key={sv.id} value={sv.id}>{sv.name}</option>)}
              </Select>
            </div>
            <div>
              <label className={label}>Due date *</label>
              <input type="date" min={localToday()} value={dueDate} onChange={e => setDueDate(e.target.value)} aria-label="Due date" className={field} />
            </div>
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
        <div className="shrink-0 border-t border-border px-5 py-4">
          <button disabled={pending || !!missing}
            onClick={() => start(async () => {
              setError('')
              const ids: string[] = []
              const titles: string[] = []
              const failed: string[] = []
              for (const title of tasks) {
                const res = await createManualRequest({ clientId, title, serviceId, dueDate, description: '— Quick task from chat' })
                if (res.ok) { titles.push(title); if (typeof res.data?.id === 'string') ids.push(res.data.id) } else failed.push(title)
                setDone(n => n + 1)
              }
              setDone(0)
              if (failed.length) {
                // Keep only what did not go through, so pressing again does not make doubles.
                setList(failed.join('\n'))
                setError(`${failed.length} could not be added. ${titles.length ? `${titles.length} were added. ` : ''}Try again.`)
                return
              }
              onCreated(ids, titles)
            })}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white disabled:opacity-50">
            {pending && <Loader2 className="h-4 w-4 animate-spin" />}
            {pending ? `Adding ${done + 1} of ${tasks.length}…` : missing ? `Add ${missing}` : `Add ${tasks.length} task${tasks.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}


// ── Turn a message into a request ─────────────────────────────────────────────

/**
 * "Make this a request": what was said in chat becomes tracked work in
 * Requests, for a client, without retyping it. Shown only to people who can
 * manage requests.
 */
export function RequestFromMessageDialog({ message, senderLabel, defaultClientId, clientName, onClose, onCreated }: {
  message: ChatMessage | null
  senderLabel: string
  defaultClientId: string | null
  /** In a client's own chat: the client is fixed, shown by name, not asked. */
  clientName?: string | null
  onClose: () => void
  onCreated: (id?: string) => void
}) {
  const text = !message ? '' : message.kind === 'voice' ? (typeof message.metadata.transcript === 'string' ? message.metadata.transcript : '') : message.body
  const fixedClient = !!defaultClientId && !!clientName
  const [clients, setClients] = useState<{ id: string; name: string }[]>([])
  const [services, setServices] = useState<{ id: string; name: string }[]>([])
  const [clientId, setClientId] = useState(defaultClientId ?? '')
  const [serviceId, setServiceId] = useState('')
  // Today unless changed: most requests from chat are for now.
  const [dueDate, setDueDate] = useState(() => localToday())
  const [title, setTitle] = useState(() => (text.split('\n')[0] ?? '').replace(/\s+/g, ' ').trim().slice(0, 80))
  const [details, setDetails] = useState(text)
  const [refs, setRefs] = useState('')
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  useEffect(() => {
    let alive = true
    if (!fixedClient) listClientsForChat().then(r => { if (alive && r.ok) setClients(r.data) })
    listServicesForChat().then(r => { if (alive && r.ok) setServices(r.data) })
    return () => { alive = false }
  }, [fixedClient])
  // Start on the service most of this client's work has been; a choice made by hand stays.
  const serviceTouched = useRef(false)
  useEffect(() => {
    if (!clientId) return
    let alive = true
    usualServiceForClient(clientId).then(r => {
      if (alive && r.ok && r.data && !serviceTouched.current) setServiceId(r.data)
    })
    return () => { alive = false }
  }, [clientId])
  const links = refs.split(/\s+/).map(l => l.trim()).filter(l => /^https?:\/\/\S+$/i.test(l)).slice(0, 10)
  const badLink = refs.trim() !== '' && links.length === 0
  const missing = !clientId ? 'client' : !title.trim() ? 'title' : !serviceId ? 'service' : !dueDate ? 'due date' : ''
  const field = 'w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm outline-none focus:border-foreground/40'
  const label = 'mb-1 block text-xs font-medium text-muted-foreground'
  const today = localToday()
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md`}>
        <Head title={message ? 'Make this a request' : 'New request'} sub={fixedClient ? `For ${clientName}` : 'It lands in Requests, ready to assign'} onClose={onClose} />
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {!fixedClient && (
            <div>
              <label className={label}>Client *</label>
              <Select value={clientId} onChange={e => setClientId(e.target.value)} aria-label="Client" className={field}>
                <option value="">Choose client…</option>
                {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          )}
          <div>
            <label className={label}>What is needed *</label>
            <input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. 3 Instagram stories for the offer" className={field} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={label}>Service *</label>
              <Select value={serviceId} onChange={e => { serviceTouched.current = true; setServiceId(e.target.value) }} aria-label="Service" className={field}>
                <option value="">Choose…</option>
                {services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </div>
            <div>
              <label className={label}>Due date *</label>
              <input type="date" min={today} value={dueDate} onChange={e => setDueDate(e.target.value)} aria-label="Due date" className={field} />
            </div>
          </div>
          <div>
            <label className={label}>Brief</label>
            <textarea value={details} onChange={e => setDetails(e.target.value)} rows={4} placeholder="Text, sizes, colours, what to avoid…" className={`${field} resize-none`} />
          </div>
          <div>
            <label className={label}>References</label>
            <textarea value={refs} onChange={e => setRefs(e.target.value)} rows={2} placeholder="Paste links (Drive, Pinterest, Canva…), one per line" className={`${field} resize-none`} />
            {badLink && <p className="mt-1 text-[11px] text-amber-600">Only links starting with https:// are kept.</p>}
          </div>
          {message && <p className="text-[11px] text-muted-foreground">From chat · {senderLabel} · {stamp(message.createdAt)}</p>}
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
        <div className="shrink-0 border-t border-border px-5 py-4">
          <button disabled={pending || !!missing}
            onClick={() => start(async () => {
              const res = await createManualRequest({
                clientId, title, serviceId, dueDate,
                description: message ? `${details.trim()}\n\n— From chat, ${senderLabel}, ${stamp(message.createdAt)}`.trim() : details.trim(),
                referenceLink: links[0],
                extraLinks: links.slice(1).map(url => ({ label: 'Reference', url })),
              })
              if (res.ok) onCreated(typeof res.data?.id === 'string' ? res.data.id : undefined); else setError(res.error ?? 'Could not create the request.')
            })}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white disabled:opacity-50">
            {pending && <Loader2 className="h-4 w-4 animate-spin" />} {missing ? `Add ${missing}` : 'Create request'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}
