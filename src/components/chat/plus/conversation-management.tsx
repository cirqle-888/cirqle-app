'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, ArrowLeft, Check, Loader2, MessageSquare, Pencil, Search, Trash2, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'
import {
  archiveConversation, deleteConversation, getMessages, getThread, listArchivedConversations,
  listDeletedConversations, renameConversation, restoreConversation,
  type ChatConversation, type ChatMessage,
} from '@/app/(dashboard)/dashboard/chat/actions'
import { RichText } from './message-extras'

const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50'
const shell = 'flex max-h-[88dvh] w-[calc(100vw-2rem)] max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl'
const date = (value: string) => new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

function DialogHeading({ title, subtitle, onClose, pending = false }: { title: string; subtitle: string; onClose: () => void; pending?: boolean }) {
  return <div className="flex shrink-0 items-start gap-4 border-b border-border p-5">
    <div className="min-w-0 flex-1"><h2 className="text-base font-semibold">{title}</h2><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{subtitle}</p></div>
    <button type="button" disabled={pending} onClick={onClose} aria-label="Close dialog" className={`${button} shrink-0 px-2 hover:bg-muted`}><X className="h-4 w-4" /></button>
  </div>
}

export function RenameConversationDialog({ conversation, title, onClose, onSaved }: {
  conversation: ChatConversation; title: string; onClose: () => void; onSaved: () => void
}) {
  const personal = conversation.type === 'dm'
  const [name, setName] = useState(personal ? conversation.customName ?? '' : title)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (lock.current) return
    lock.current = true; setPending(true); setError('')
    try {
      const result = await renameConversation(conversation.id, name.trim())
      if (!result.ok) { setError(result.error); return }
      onSaved()
    } catch { setError('Could not save the name. Please try again.') }
    finally { lock.current = false; setPending(false) }
  }
  return <ModalOverlay onClose={() => { if (!pending) onClose() }}>
    <form onSubmit={save} className={shell}>
      <DialogHeading title={personal ? 'Rename chat for you' : 'Rename conversation'}
        subtitle={personal ? 'Your nickname is only visible to you. The participant’s identity stays the same.' : 'This conversation name is visible to everyone in the chat. Linked client and work records keep their existing names.'}
        onClose={onClose} pending={pending} />
      <div className="space-y-2 p-5">
        <label htmlFor="conversation-display-name" className="block text-sm font-medium">{personal ? 'Chat nickname' : 'Conversation name'}</label>
        <input id="conversation-display-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} disabled={pending}
          placeholder={personal ? 'Leave blank to use the original name' : 'Enter a conversation name'}
          className="min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary" />
        <div className="flex justify-between gap-3 text-xs text-muted-foreground"><span>{personal ? 'Clear the nickname to reset it.' : 'Use a short, recognizable name.'}</span><span>{name.length}/80</span></div>
        {error && <p role="alert" className="pt-2 text-sm text-destructive">{error}</p>}
      </div>
      <div className="flex justify-end gap-2 border-t border-border bg-muted/20 px-5 py-4">
        <button type="button" onClick={onClose} disabled={pending} className={`${button} hover:bg-muted`}>Cancel</button>
        <button type="submit" disabled={pending || (!personal && !name.trim())} className={`${button} bg-primary text-primary-foreground hover:bg-primary/90`}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Save name
        </button>
      </div>
    </form>
  </ModalOverlay>
}

export function ConversationLifecycleDialog({ conversation, title, action, onClose, onDone }: {
  conversation: ChatConversation; title: string; action: 'archive' | 'delete'; onClose: () => void; onDone: () => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const personal = conversation.type === 'dm'
  const deleting = action === 'delete'
  const label = `${deleting ? 'Delete' : 'Archive'}${personal ? ' for me' : ' conversation'}`
  const explanation = deleting
    ? personal ? 'This chat moves to your Recently deleted list. It stays visible to the other person. You can restore your chat and its history later.'
      : 'This conversation moves to Recently deleted for everyone and becomes read-only. Its history is retained and authorized members can restore it.'
    : personal ? 'This chat moves out of your active list into Archived chats. Only your list changes. Restore it there when you need it again.'
      : 'This conversation moves to Archived chats for everyone. Messages remain available to read, and sending is paused until it is restored.'
  const submit = async () => {
    if (lock.current) return
    lock.current = true; setPending(true); setError('')
    try {
      const result = await (deleting ? deleteConversation(conversation.id) : archiveConversation(conversation.id))
      if (!result.ok) { setError(result.error); return }
      onDone()
    } catch { setError(`Could not ${action} this conversation. Please try again.`) }
    finally { lock.current = false; setPending(false) }
  }
  return <ModalOverlay onClose={() => { if (!pending) onClose() }} isConfirmation>
    <div className={shell}>
      <DialogHeading title={`${deleting ? 'Delete' : 'Archive'} “${title}”?`} subtitle={personal ? 'This affects your chat list only.' : 'This affects everyone in this conversation.'} onClose={onClose} pending={pending} />
      <div className="space-y-3 p-5 text-sm leading-relaxed"><p>{explanation}</p>
        {(conversation.clientId || conversation.category === 'discussion') && <p className="text-muted-foreground">The linked client, task, or project will remain unchanged.</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-border bg-muted/20 px-5 py-4">
        <button type="button" disabled={pending} onClick={onClose} className={`${button} hover:bg-muted`}>Cancel</button>
        <button type="button" disabled={pending} onClick={submit} className={`${button} ${deleting ? 'bg-destructive text-white hover:bg-destructive/90' : 'bg-primary text-primary-foreground hover:bg-primary/90'}`}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : deleting ? <Trash2 className="h-4 w-4" /> : <Archive className="h-4 w-4" />} {label}
        </button>
      </div>
    </div>
  </ModalOverlay>
}

export function ArchiveManagerDialog({ nameOf, onClose, onChanged }: {
  nameOf: (conversation: ChatConversation) => string; onClose: () => void; onChanged: () => void
}) {
  const [tab, setTab] = useState<'archived' | 'deleted'>('archived')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [rows, setRows] = useState<ChatConversation[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selected, setSelected] = useState<ChatConversation | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<ChatConversation | null>(null)
  const [revision, setRevision] = useState(0)
  const restoringRef = useRef(false)

  useEffect(() => {
    let alive = true
    setLoading(true); setError(''); setSelected(null); setRows([])
    const request = tab === 'archived' ? listArchivedConversations() : listDeletedConversations()
    request.then(result => {
      if (!alive) return
      if (result.ok) setRows(result.data)
      else { setRows([]); setError(result.error) }
    }).catch(() => { if (alive) setError('Could not load conversations. Please try again.') })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [tab, revision])

  const restore = useCallback(async (conversation: ChatConversation) => {
    if (restoringRef.current) return
    restoringRef.current = true; setRestoring(conversation.id); setError(''); setNotice('')
    try {
      const result = await restoreConversation(conversation.id)
      if (!result.ok) { setError(result.error); return }
      setRows(current => current.filter(row => row.id !== conversation.id))
      setSelected(current => current?.id === conversation.id ? null : current)
      setNotice('Conversation restored to your active chats.'); onChanged()
    } catch { setError('Could not restore this conversation. Please try again.') }
    finally { restoringRef.current = false; setRestoring(null) }
  }, [onChanged])

  const filtered = rows.filter(row => {
    const client = row.category === 'client' || row.type === 'client'
    const matchesKind = kind === 'all' || (kind === 'dm' ? row.type === 'dm' : kind === 'client' ? client : !client && row.type !== 'dm')
    return matchesKind && `${nameOf(row)} ${row.topic ?? ''}`.toLowerCase().includes(query.trim().toLowerCase())
  })

  if (confirmDelete) return <ConversationLifecycleDialog conversation={confirmDelete} title={nameOf(confirmDelete)} action="delete"
    onClose={() => setConfirmDelete(null)} onDone={() => { setConfirmDelete(null); setRevision(value => value + 1); setNotice('Conversation moved to Recently deleted.'); onChanged() }} />

  return <ModalOverlay onClose={() => { if (!restoring) onClose() }}>
    <div className="flex h-[min(46rem,88dvh)] w-[calc(100vw-2rem)] max-w-5xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
      <DialogHeading title="Archived chats" subtitle="Keep your active list focused. Browse history and restore conversations when you need them." onClose={onClose} pending={!!restoring} />
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <div className="flex gap-1 rounded-lg bg-muted p-1" aria-label="Conversation status">
          {(['archived', 'deleted'] as const).map(value => <button key={value} type="button" disabled={!!restoring} aria-pressed={tab === value}
            onClick={() => { setTab(value); setNotice('') }} className={`${button} ${tab === value ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
            {value === 'archived' ? <Archive className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}{value === 'archived' ? 'Archived' : 'Recently deleted'}
          </button>)}
        </div>
        <span className="text-xs text-muted-foreground sm:ml-auto">{loading ? 'Loading…' : `${filtered.length} conversation${filtered.length === 1 ? '' : 's'}`}</span>
      </div>
      {error && <div role="alert" className="flex items-center justify-between gap-3 border-b border-destructive/20 bg-destructive/5 px-5 py-3 text-sm text-destructive">{error}<button className={`${button} hover:bg-destructive/10`} onClick={() => setRevision(value => value + 1)}>Retry</button></div>}
      {notice && <p role="status" className="border-b border-border bg-primary/5 px-5 py-3 text-sm">{notice}</p>}
      <div className="flex min-h-0 flex-1">
        <section aria-label="Archived conversation list" className={`${selected ? 'hidden md:flex' : 'flex'} min-w-0 flex-1 flex-col md:max-w-sm md:border-r md:border-border`}>
          <div className="space-y-2 border-b border-border p-4">
            <label className="flex min-h-10 items-center gap-2 rounded-lg border border-input bg-background px-3 focus-within:ring-2 focus-within:ring-primary">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" /><input aria-label="Search archived conversations" placeholder="Search conversations…" value={query} onChange={event => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none" />
            </label>
            <Select aria-label="Filter by conversation type" value={kind} onChange={event => setKind(event.target.value)} className="min-h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary">
              <option value="all">All conversation types</option><option value="client">Clients</option><option value="channel">Channels & work chats</option><option value="dm">Direct messages</option>
            </Select>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {loading ? <p className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading conversations…</p>
              : !error && !filtered.length ? <div className="px-4 py-12 text-center"><Archive className="mx-auto mb-3 h-8 w-8 text-muted-foreground" /><p className="text-sm font-medium">{query || kind !== 'all' ? 'No matching conversations' : tab === 'archived' ? 'No archived chats' : 'No deleted chats'}</p><p className="mt-1 text-xs leading-relaxed text-muted-foreground">{query || kind !== 'all' ? 'Try a different name or conversation type.' : 'Conversations you move here will appear in this window.'}</p></div> : filtered.map(row => <button key={row.id} type="button" onClick={() => setSelected(row)} aria-pressed={selected?.id === row.id}
                className={`mb-1 flex w-full items-start gap-3 rounded-xl border p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary ${selected?.id === row.id ? 'border-primary/30 bg-primary/10' : 'border-transparent hover:bg-muted'}`}>
                <MessageSquare className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" /><span className="min-w-0"><span className="block truncate text-sm font-medium">{nameOf(row)}</span><span className="mt-1 block text-xs text-muted-foreground">{row.type === 'dm' ? 'Only you' : 'Shared conversation'}</span><span className="mt-1 block text-xs text-muted-foreground">{(row.deletedAt || row.archivedAt) && date((row.deletedAt || row.archivedAt)!)}</span></span>
              </button>)}
          </div>
        </section>
        <section aria-label="Conversation preview" className={`${selected ? 'flex' : 'hidden md:flex'} min-w-0 flex-1 flex-col bg-background/60`}>
          {selected ? <>
            <div className="shrink-0 border-b border-border p-4">
              <button type="button" onClick={() => setSelected(null)} className={`${button} mb-2 px-0 text-muted-foreground md:hidden`}><ArrowLeft className="h-4 w-4" /> Back to list</button>
              <h3 className="break-words font-semibold">{nameOf(selected)}</h3><p className="mt-1 text-xs text-muted-foreground">Read-only preview · {selected.members.length} members</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {selected.canRestore && <button disabled={!!restoring} type="button" onClick={() => void restore(selected)} className={`${button} bg-primary text-primary-foreground hover:bg-primary/90`}>{restoring === selected.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArchiveRestore className="h-4 w-4" />} Restore chat</button>}
                {tab === 'archived' && selected.canDelete && <button disabled={!!restoring} type="button" onClick={() => setConfirmDelete(selected)} className={`${button} text-destructive hover:bg-destructive/10`}><Trash2 className="h-4 w-4" /> Delete</button>}
                {!selected.canRestore && <p className="text-xs text-muted-foreground">A conversation owner, moderator, or admin can restore this chat.</p>}
              </div>
            </div>
            <ArchivedMessagePreview key={selected.id} conversationId={selected.id} />
          </> : <div className="m-auto max-w-xs p-6 text-center"><MessageSquare className="mx-auto mb-3 h-9 w-9 text-muted-foreground/60" /><p className="text-sm font-medium">Select a conversation</p><p className="mt-1 text-sm leading-relaxed text-muted-foreground">Preview its history or restore it to active chats.</p></div>}
        </section>
      </div>
    </div>
  </ModalOverlay>
}

function ArchivedMessagePreview({ conversationId }: { conversationId: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let alive = true
    setLoading(true); setError('')
    getMessages(conversationId).then(result => {
      if (!alive) return
      if (result.ok) { setMessages(result.data.messages); setCursor(result.data.nextCursor) }
      else setError(result.error)
    }).catch(() => { if (alive) setError('Could not load message history.') }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [conversationId, revision])
  const loadEarlier = async () => {
    if (!cursor || loading) return
    setLoading(true); setError('')
    try {
      const result = await getMessages(conversationId, cursor)
      if (result.ok) { setMessages(current => [...result.data.messages, ...current]); setCursor(result.data.nextCursor) }
      else setError(result.error)
    } catch { setError('Could not load earlier messages.') }
    finally { setLoading(false) }
  }
  return <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
    {error && <div role="alert" className="text-sm text-destructive">{error}<button onClick={() => setRevision(value => value + 1)} className={`${button} ml-2`}>Retry</button></div>}
    {cursor && <button disabled={loading} onClick={() => void loadEarlier()} className={`${button} w-full border border-border hover:bg-muted`}>Load earlier messages</button>}
    {loading && <p role="status" className="flex items-center justify-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading history…</p>}
    {!loading && !error && !messages.length && <p className="py-8 text-center text-sm text-muted-foreground">No messages in this conversation.</p>}
    {messages.map(message => <article key={message.id} className="rounded-xl border border-border bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"><span className="font-semibold">{message.senderCqid ?? 'System'}</span><time className="text-muted-foreground" dateTime={message.createdAt}>{date(message.createdAt)}</time>{message.editedAt && <Pencil aria-label="Edited" className="h-3 w-3 text-muted-foreground" />}</div>
      {message.deletedAt ? <p className="text-sm italic text-muted-foreground">Message deleted</p> : <>
        <div className="whitespace-pre-wrap break-words text-sm leading-relaxed"><RichText text={message.body || (message.kind === 'voice' ? 'Voice message' : message.attachments.length ? 'Attachment' : 'Message')} /></div>
        {message.attachments.map(file => file.url ? <a key={file.id} href={file.url} data-file-name={file.fileName} target="_blank" rel="noopener noreferrer" className="mt-2 block truncate text-sm text-primary underline">Open {file.fileName}</a> : <p key={file.id} className="mt-2 text-xs text-muted-foreground">{file.fileName} · unavailable</p>)}
        {message.replyCount > 0 && <ArchivedReplies rootId={message.id} count={message.replyCount} />}
      </>}
    </article>)}
  </div>
}

function ArchivedReplies({ rootId, count }: { rootId: string; count: number }) {
  const [open, setOpen] = useState(false)
  const [replies, setReplies] = useState<ChatMessage[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open || replies) return
    let alive = true
    getThread(rootId).then(result => {
      if (!alive) return
      if (result.ok) setReplies(result.data.replies)
      else setError(result.error)
    }).catch(() => { if (alive) setError('Could not load replies. Close and reopen to retry.') })
    return () => { alive = false }
  }, [open, replies, rootId])
  return <div className="mt-3">
    <button type="button" aria-expanded={open} onClick={() => { setOpen(value => !value); setError('') }} className="min-h-10 text-sm font-medium text-primary underline underline-offset-4">{open ? 'Hide' : 'View'} {count} thread {count === 1 ? 'reply' : 'replies'}</button>
    {open && <div className="space-y-3 border-l-2 border-primary/30 pl-3">
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : !replies ? <p className="text-xs text-muted-foreground">Loading replies…</p> : replies.map(reply => <div key={reply.id} className="py-2"><p className="mb-1 text-xs text-muted-foreground">{reply.senderCqid ?? 'System'} · {date(reply.createdAt)}</p><RichText text={reply.deletedAt ? 'Message deleted' : reply.body || 'Attachment'} />{!reply.deletedAt && reply.attachments.map(file => file.url && <a key={file.id} href={file.url} data-file-name={file.fileName} target="_blank" rel="noopener noreferrer" className="mt-1 block text-sm text-primary underline">Open {file.fileName}</a>)}</div>)}
    </div>}
  </div>
}
