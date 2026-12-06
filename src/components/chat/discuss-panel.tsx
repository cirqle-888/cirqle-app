'use client'

/**
 * <DiscussPanel> — an Odoo-chatter-style slide-over for an entity's discussion
 * room. Opens in place on the page the entity lives on (task modal, request
 * detail, social-calendar plan) so a quick note never costs a navigation.
 *
 * The same room as in Chat, kept small: @mentions (with the list of people,
 * the work's assignee included), mention chips and links, pictures that open
 * in the chat's picture viewer, voice notes that play here, files that open.
 * Threads, reactions and receipts stay on the full chat page ("Open in Chat").
 */

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import { X, ExternalLink, Loader2, MessageSquare, Mic, Paperclip, ClipboardCheck } from 'lucide-react'
import { SendIcon } from './send-icon'
import { createClient } from '@/lib/supabase/client'
import { useSidePanelRoom } from '@/components/ui/side-panel-room'
import { usePermissions } from '@/contexts/permission-context'
import { displayEmployee } from '@/lib/utils/employee-display'
import {
  getOrCreateEntityConversation, getMessages, getMessage, sendMessage, markRead, listMentionPeople,
  type ChatMessage, type DiscussEntityType,
} from '@/app/(dashboard)/dashboard/chat/actions'
import { listMentionGroups } from '@/app/(dashboard)/dashboard/chat/actions-plus'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'
import { RichText, type MentionResolver } from './plus/message-extras'
import { keepFocus, useMentionPicker, type PickGroup, type PickPerson } from './plus/mention-picker'
import { ImageViewer, type ViewerImage } from './plus/image-viewer'
import { VoiceBubble } from './voice'

const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
const isPicture = (mime: string | null | undefined) => !!mime?.startsWith('image/')

function dayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const that = new Date(d); that.setHours(0, 0, 0, 0)
  const diff = Math.round((today.getTime() - that.getTime()) / 86400000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: that.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
}

/** Panel width. Published as --side-panel-w so host modals make room — see
 *  useSidePanelRoom below and the rule in globals.css. */
const PANEL_W = 400

const KIND_CHIP: Record<string, { icon: typeof Mic; label: string }> = {
  voice:    { icon: Mic,            label: 'Voice note' },
  approval: { icon: ClipboardCheck, label: 'Approval request' },
}

export function DiscussPanel({ entityType, entityId, title, onClose }: {
  entityType: DiscussEntityType
  entityId: string
  /** Header label — e.g. the task title or "Elara Luxe Perfume — Aug 2026". */
  title?: string
  onClose: () => void
}) {
  const router = useRouter()
  const { revealNames } = usePermissions()
  const showName = useCallback(
    (name?: string | null, cqid?: string | null) =>
      displayEmployee({ name: name ?? '', cqid: cqid ?? '' }, { revealNames, canReveal: true }),
    [revealNames],
  )

  const [convId, setConvId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, startSend] = useTransition()
  const [mounted, setMounted] = useState(false)
  const feedRef = useRef<HTMLDivElement | null>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  /** Who can be @mentioned here (CQIDs), and the departments. */
  const [people, setPeople] = useState<PickPerson[]>([])
  const [groups, setGroups] = useState<PickGroup[]>([])
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; startId: string } | null>(null)
  const mask = useCallback((_n?: string | null, cqid?: string | null) => cqid || '—', [])
  const picker = useMentionPicker({ value: draft, setValue: setDraft, taRef, people, groups, mask })
  const pickerOpen = useRef(false)
  useEffect(() => { pickerOpen.current = picker.open })
  const backdropRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  useScrollGuard(backdropRef)
  useScrollGuard(panelRef)

  // createPortal needs a real document — defer past SSR/hydration.
  useEffect(() => { setMounted(true) }, [])

  // Don't cover the dialog this panel was opened from: reserve the panel's
  // width so any <ModalOverlay> re-centres into the space that's left, and
  // give it back on close. Shared with every other slide-over — see
  // side-panel-room.ts for why this is a CSS variable rather than inline
  // styles (modals opened *after* the panel must shift too).
  useSidePanelRoom(PANEL_W)

  const scrollToBottom = useCallback(() => {
    // Defer so the new row has painted before we measure.
    setTimeout(() => { feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight }) }, 0)
  }, [])

  /** Insert keeping createdAt order — realtime rows resolve through an async
   *  round-trip, so they can arrive out of order and would otherwise render
   *  under the wrong day divider. */
  const mergeMessage = useCallback((m: ChatMessage) => {
    setMessages(prev => {
      if (prev.some(x => x.id === m.id)) return prev
      const next = [...prev, m]
      next.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      return next
    })
  }, [])

  // Open (or create) the room, load the tail of the feed, mark it read.
  useEffect(() => {
    let cancelled = false
    // Reset first: the panel stays mounted while the host page can swap the
    // entity under it (Back/Forward between plans). Without this the feed and
    // convId stay on the OLD room while the header shows the new one — the
    // composer would post into the wrong discussion.
    setConvId(null)
    setMessages([])
    setLoadError(null)
    ;(async () => {
      const res = await getOrCreateEntityConversation(entityType, entityId)
      if (cancelled) return
      if (!res.ok) { setLoadError(res.error); return }
      // Opening also marks the room read, in the same request.
      const msgs = await getMessages(res.data.id, null, { opening: true })
      if (cancelled) return
      if (!msgs.ok) { setLoadError(msgs.error); return }
      // convId is set only once the history is in hand, so the composer can
      // never send into a room whose messages failed to load.
      setMessages(msgs.data.messages)
      setConvId(res.data.id)
      setLoadError(null)
      scrollToBottom()
    })()
    return () => { cancelled = true }
  }, [entityType, entityId, scrollToBottom])

  // The @ list: the room's people (and the work's assignee not in it yet), and departments.
  useEffect(() => {
    if (!convId) return
    let alive = true
    void listMentionPeople(convId).then(r => { if (alive && r.ok) setPeople(r.data.map(p => ({ ...p, name: '' }))) }).catch(() => {})
    void listMentionGroups().then(r => { if (alive && r.ok) setGroups(r.data) }).catch(() => {})
    return () => { alive = false }
  }, [convId])

  /** @CQID and @department in a message drawn as chips. */
  const mention = useMemo<MentionResolver>(() => {
    const known = new Set(people.map(p => p.cqid.toLowerCase()))
    const groupSet = new Set(['everyone', 'channel', ...groups.map(g => g.slug.toLowerCase())])
    return (handle, sigil) => {
      if (sigil !== '@') return null
      const key = handle.toLowerCase()
      if (known.has(key) || /^cqid\d+$/i.test(handle)) return { label: handle.toUpperCase() }
      if (groupSet.has(key)) return { label: key, me: true }
      return null
    }
  }, [people, groups])

  /** Every picture in the room, oldest first: the viewer steps through them. */
  const pictures = useMemo<ViewerImage[]>(() => messages.flatMap(m => m.deletedAt ? [] : m.attachments
    .filter(a => isPicture(a.mimeType) && a.url)
    .map(a => ({ id: a.id, url: a.url!, name: a.fileName, mimeType: a.mimeType, originalUrl: a.originalUrl ?? null, originalSizeBytes: a.originalSizeBytes ?? null }))), [messages])

  // Live inserts for this one conversation. RLS authorizes the stream.
  useEffect(() => {
    if (!convId) return
    const supabase = createClient()
    const channel = supabase
      .channel(`discuss-panel-${crypto.randomUUID()}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `conversation_id=eq.${convId}` },
        (payload) => {
          const row = payload.new as Record<string, unknown>
          if (row.parent_id) return // thread replies live in the full chat page
          // The realtime row carries no sender join — fetch the mapped message
          // (CQID, kind, metadata) through the same read path the feed uses.
          void getMessage(String(row.id)).then(res => {
            if (!res.ok) return
            mergeMessage(res.data)
            scrollToBottom()
            void markRead(convId)
          })
        })
      .subscribe()
    return () => { void supabase.removeChannel(channel) }
  }, [convId, scrollToBottom, mergeMessage])

  // Escape closes the panel — and stops there. Without this the event reaches
  // the host modal's document-level listener and closes the whole task modal,
  // taking the panel and the unsent draft with it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      // An open @ list takes this Escape (it closes the list), not the panel.
      if (pickerOpen.current) return
      onClose()
    }
    document.addEventListener('keydown', onKey, true) // capture: beat the host
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const handleSend = () => {
    const text = draft.trim()
    if (!text || !convId) return
    setDraft('')
    startSend(async () => {
      const res = await sendMessage(convId, text)
      if (!res.ok) {
        // Restore only into an empty box — the user may have typed the next
        // message while this one was in flight, and that must not be clobbered.
        setDraft(prev => (prev.trim() ? prev : text))
        setLoadError(res.error)
        return
      }
      setLoadError(null)
      mergeMessage(res.data)
      scrollToBottom()
    })
  }
  const send = () => {
    handleSend()
    // On a phone only when the box had the focus: keep the keyboard where it was.
    if (!isTouch() || document.activeElement === taRef.current) taRef.current?.focus()
  }

  // Day-grouped feed
  const grouped: { label: string; rows: ChatMessage[] }[] = []
  for (const m of messages) {
    const label = dayLabel(m.createdAt)
    const last = grouped[grouped.length - 1]
    if (last && last.label === label) last.rows.push(m)
    else grouped.push({ label, rows: [m] })
  }

  if (!mounted) return null

  // Portalled to <body>: mounts live inside headings and modal subtrees, where
  // an inline <aside role="dialog"> would be invalid HTML and would inherit the
  // host's stacking context.
  // A React portal still bubbles events through the REACT tree, not the DOM
  // tree. When a <DiscussButton> is mounted inside a <ModalOverlay> (the social
  // calendar's Edit-item dialog), that overlay's outside-click handler sees the
  // portal's mousedown, finds the target outside its content ref, and closes the
  // host modal — taking this panel down with it. Below `md` the backdrop covers
  // the viewport, so EVERY click did it. Stop mousedown at the portal boundary:
  // clicks inside the panel are never "outside" some ancestor dialog.
  const stopHostClose = (e: React.MouseEvent) => e.stopPropagation()

  return createPortal(
    <>
      {/* Backdrop — mobile only. On desktop the page must stay clickable: a
          transparent full-screen catcher would swallow the first click on
          everything behind it, which is the opposite of a chatter panel. */}
      <div ref={backdropRef} className="fixed inset-0 z-[140] bg-black/30 md:hidden"
        onMouseDown={stopHostClose} onClick={e => { e.stopPropagation(); onClose() }} />

      <aside
        ref={panelRef}
        onMouseDown={stopHostClose}
        onClick={stopHostClose}
        style={{ maxWidth: PANEL_W }}
        className="fixed inset-y-0 right-0 z-[150] flex w-full flex-col border-l border-border bg-background shadow-2xl"
        role="dialog" aria-label="Discussion panel"
      >
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <MessageSquare className="h-4 w-4 shrink-0 text-violet-500" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{title || 'Discussion'}</p>
            {/* `capitalize` alone renders the raw key — "Plan_item discussion". */}
            <p className="text-[11px] text-muted-foreground capitalize">{entityType.replace(/_/g, ' ')} discussion</p>
          </div>
          <button
            onClick={() => convId && router.push(`/dashboard/chat?c=${convId}`)}
            disabled={!convId}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
            title="Open in the full chat page (threads, voice, files)">
            <ExternalLink className="h-3 w-3" /> Open in Chat
          </button>
          <button onClick={onClose} aria-label="Close discussion panel"
            className="rounded p-1.5 text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Feed */}
        <div ref={feedRef} className="flex-1 overflow-y-auto px-4 py-3">
          {loadError && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{loadError}</p>
          )}
          {!loadError && !convId && (
            <div className="flex h-full items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          )}
          {convId && messages.length === 0 && !loadError && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
              <MessageSquare className="h-7 w-7" />
              <p className="text-xs">No messages yet — start the discussion.</p>
            </div>
          )}
          {grouped.map(g => (
            <div key={g.label}>
              <div className="my-3 flex items-center gap-3">
                <div className="h-px flex-1 bg-border" />
                <span className="text-[11px] text-muted-foreground">{g.label}</span>
                <div className="h-px flex-1 bg-border" />
              </div>
              {g.rows.map(m => {
                const chip = KIND_CHIP[m.kind]
                return (
                  <div key={m.id} className="mb-3">
                    <div className="flex items-baseline gap-2">
                      <span className="text-xs font-semibold">
                        {m.senderId ? showName(m.senderName, m.senderCqid) || '…' : 'System'}
                      </span>
                      <span className="text-[10px] text-muted-foreground">{timeLabel(m.createdAt)}</span>
                    </div>
                    {m.deletedAt ? (
                      <p className="text-xs italic text-muted-foreground">Message deleted</p>
                    ) : m.kind === 'voice' ? (
                      <VoiceBubble
                        url={m.attachments[0]?.url ?? null}
                        durationMs={typeof m.metadata.durationMs === 'number' ? m.metadata.durationMs : 0}
                        peaks={Array.isArray(m.metadata.peaks) ? (m.metadata.peaks as number[]) : []}
                        transcript={typeof m.metadata.transcript === 'string' ? m.metadata.transcript : null}
                        transcriptStatus={typeof m.metadata.transcriptStatus === 'string' ? m.metadata.transcriptStatus : null}
                        fileName={m.attachments[0]?.fileName}
                      />
                    ) : m.kind === 'file' || m.attachments.length > 0 ? (
                      <div className="mt-1 space-y-1.5">
                        {m.body && <RichText text={m.body} mention={mention} />}
                        <div className="flex flex-wrap gap-1.5">
                          {m.attachments.map(a => isPicture(a.mimeType) && a.url ? (
                            <button key={a.id} type="button" onClick={() => setViewer({ images: pictures, startId: a.id })}
                              className="overflow-hidden rounded-lg border border-border" aria-label={`Open ${a.fileName}`}>
                              {/* Signed short-lived URL — next/image cannot optimize these. */}
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={a.thumbUrl ?? a.url} alt={a.fileName} loading="lazy" className="max-h-48 max-w-[16rem] bg-muted object-cover" />
                            </button>
                          ) : (
                            <a key={a.id} href={a.url ?? undefined} target="_blank" rel="noopener noreferrer"
                              className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground hover:text-foreground">
                              <Paperclip className="h-3 w-3 shrink-0" /> <span className="truncate">{a.fileName}</span>
                            </a>
                          ))}
                        </div>
                      </div>
                    ) : chip ? (
                      <button
                        onClick={() => convId && router.push(`/dashboard/chat?c=${convId}`)}
                        className="mt-0.5 inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                        title="Open in the full chat page">
                        <chip.icon className="h-3 w-3" /> {chip.label}
                      </button>
                    ) : (
                      <RichText text={m.body} mention={mention} />
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>

        {/* Composer — pr-16 keeps the send button clear of the app's global
            floating chat-bubble, which sits fixed in the bottom-right corner
            exactly where this button would otherwise land. */}
        <div className="border-t border-border p-3 pr-16">
          <div className="relative flex items-end gap-2">
            {picker.list}
            <textarea
              ref={taRef}
              value={draft}
              onChange={e => { setDraft(e.target.value); picker.track(e.target.value, e.target.selectionStart ?? e.target.value.length) }}
              onKeyDown={e => {
                if (picker.onKeyDown(e)) return
                // A computer: Enter sends. A phone: Enter is a new line and the button sends, as in Chat.
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey || (!e.shiftKey && !isTouch()))) { e.preventDefault(); send() }
              }}
              rows={1}
              enterKeyHint="enter"
              aria-label="Message"
              placeholder={convId ? 'Message… @ to mention' : 'Opening discussion…'}
              disabled={!convId}
              // 16px on a phone: smaller text makes iPhone zoom the page in when the box is tapped.
              className="max-h-32 min-h-[38px] flex-1 resize-y rounded-lg border border-border bg-secondary/30 px-3 py-2 text-[16px] focus:border-violet-500/50 focus:outline-none disabled:opacity-50 md:text-sm"
            />
            <button
              type="button"
              onPointerDown={keepFocus} onMouseDown={keepFocus}
              onClick={send}
              disabled={!convId || sending || !draft.trim()}
              aria-label="Send message"
              className="rounded-lg bg-violet-600 p-2.5 text-white transition-colors hover:bg-violet-500 disabled:opacity-40">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendIcon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </aside>
      {viewer && <ImageViewer images={viewer.images} startId={viewer.startId} onClose={() => setViewer(null)} />}
    </>,
    document.body,
  )
}
