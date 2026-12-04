'use client'

/**
 * New chat — one sheet, the way a phone messenger does it.
 *
 * It opens on people: type to search, press Enter or tap, and the chat is
 * open. A person you already have a chat with opens at once, with no trip to
 * the server (the chat list already holds it). "New channel" is one row in
 * the same sheet: a name is all it needs; who it is for, who to add, and the
 * rarer switches stay out of the way until asked for.
 */

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { ArrowLeft, Bookmark, Check, ChevronDown, ChevronRight, Hash, Loader2, Search, X } from 'lucide-react'
import {
  createChannel, getOrCreateDm, listClientsForChat,
  type ChatConversation,
} from '@/app/(dashboard)/dashboard/chat/actions'
import { listChatDepartments } from '@/app/(dashboard)/dashboard/chat/actions-plus'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'
import { existingDirectChat, matchesPerson, orderPeople, type ChatPerson } from '@/lib/chat/new-chat'
import { standardRoomName } from '@/lib/chat/room-name'
import { KindTile } from './kind-tile'

export type NewChatCreated =
  | { kind: 'dm'; id: string; person: ChatPerson }
  | { kind: 'channel'; id: string; name: string; topic: string; isPrivate: boolean; category: 'general' | 'internal' | 'department' | 'client'
      clientId: string | null; departmentId: string | null; posting: 'all' | 'admins'; people: ChatPerson[] }

type Audience = 'general' | 'internal' | 'department' | 'client'
const AUDIENCES: [Audience, string][] = [['general', 'Everyone'], ['internal', 'Internal'], ['department', 'Department'], ['client', 'Client']]

const FIELD = 'w-full rounded-xl border border-border bg-transparent px-3 py-2.5 text-sm outline-none placeholder:text-muted-foreground focus:border-foreground/40'

export function NewChatSheet({
  mode, meId, people, conversations, canCreateChannels, canAnnounce = false, showName, onClose, onOpenExisting, onCreated, onOpenNotes,
}: {
  /** Which step to open on. */
  mode: 'dm' | 'channel'
  meId: string
  /** null while the list is on its way. */
  people: ChatPerson[] | null
  conversations: ChatConversation[]
  canCreateChannels: boolean
  /** May create an announcement channel (admins and chat moderators). */
  canAnnounce?: boolean
  showName: (name?: string | null, cqid?: string | null) => string
  onClose: () => void
  /** A chat that is already in the list: opened with no request at all. */
  onOpenExisting: (conversationId: string) => void
  onCreated: (created: NewChatCreated) => void
  onOpenNotes?: () => void
}) {
  const [step, setStep] = useState<'people' | 'channel'>(mode === 'channel' && canCreateChannels ? 'channel' : 'people')
  const [error, setError] = useState<string | null>(null)

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="flex h-[85dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-xl sm:h-auto sm:max-h-[min(36rem,85dvh)] sm:w-[24rem] sm:rounded-2xl">
        <div className="flex items-center gap-1 px-3 pb-1 pt-3">
          {step === 'channel' && (
            <button type="button" onClick={() => { setStep('people'); setError(null) }} aria-label="Back to people"
              className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <h2 className={`flex-1 text-base font-semibold ${step === 'channel' ? '' : 'pl-2'}`}>{step === 'channel' ? 'New channel' : 'New chat'}</h2>
          <button type="button" onClick={onClose} aria-label="Close"
            className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
        {error && <p role="alert" className="mx-5 mb-1 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
        {step === 'people' ? (
          <PeopleStep meId={meId} people={people} conversations={conversations} showName={showName}
            canCreateChannels={canCreateChannels} onNewChannel={() => { setStep('channel'); setError(null) }}
            onOpenNotes={onOpenNotes} onOpenExisting={onOpenExisting} onCreated={onCreated} onError={setError} />
        ) : (
          <ChannelStep people={people} canAnnounce={canAnnounce} showName={showName} onCreated={onCreated} onError={setError} />
        )}
      </div>
    </ModalOverlay>
  )
}

// ── People: search, tap, chat ─────────────────────────────────────────────────

function PeopleStep({ meId, people, conversations, showName, canCreateChannels, onNewChannel, onOpenNotes, onOpenExisting, onCreated, onError }: {
  meId: string
  people: ChatPerson[] | null
  conversations: ChatConversation[]
  showName: (name?: string | null, cqid?: string | null) => string
  canCreateChannels: boolean
  onNewChannel: () => void
  onOpenNotes?: () => void
  onOpenExisting: (conversationId: string) => void
  onCreated: (created: NewChatCreated) => void
  onError: (message: string | null) => void
}) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [opening, setOpening] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // People I already talk to come first, most recent on top; then everyone else.
  const ordered = useMemo(() => orderPeople(people ?? [], conversations, meId), [people, conversations, meId])
  const shown = useMemo(() => {
    const q = query.trim()
    return q ? ordered.filter(row => matchesPerson(row.person, q, showName(row.person.name, row.person.cqid))) : ordered
  }, [ordered, query, showName])
  const active = Math.min(cursor, Math.max(0, shown.length - 1))
  const firstOther = shown.findIndex(row => !row.conversationId)

  const pick = (row: (typeof shown)[number]) => {
    if (opening) return
    onError(null)
    const known = row.conversationId ?? existingDirectChat(conversations, meId, row.person.id)?.id
    if (known) { onOpenExisting(known); return }
    setOpening(row.person.id)
    void getOrCreateDm(row.person.id).then(
      res => { if (res.ok) onCreated({ kind: 'dm', id: res.data.id, person: row.person }); else { onError(res.error); setOpening(null) } },
      () => { onError('Could not open this chat. Check the connection and try again.'); setOpening(null) },
    )
  }

  const move = (delta: number) => {
    const next = Math.max(0, Math.min(shown.length - 1, active + delta))
    setCursor(next)
    listRef.current?.querySelector<HTMLElement>(`[data-row="${next}"]`)?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <>
      <div className="px-4 pb-2 pt-1">
        <div className="flex items-center gap-2 rounded-xl bg-muted/60 px-3 focus-within:ring-2 focus-within:ring-ring">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input value={query} onChange={e => { setQuery(e.target.value); setCursor(0) }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
              else if (e.key === 'Enter' && shown[active]) { e.preventDefault(); pick(shown[active]) }
            }}
            placeholder="Search people" aria-label="Search people" autoComplete="off" enterKeyHint="go"
            className="w-full bg-transparent py-2.5 text-sm outline-none placeholder:text-muted-foreground" />
          {query && <button type="button" onClick={() => { setQuery(''); setCursor(0) }} aria-label="Clear search"><X className="h-3.5 w-3.5 text-muted-foreground" /></button>}
        </div>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {!query.trim() && (
          <div className="mb-1">
            {canCreateChannels && (
              <button type="button" onClick={onNewChannel} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-muted">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><Hash className="h-[18px] w-[18px]" /></span>
                <span className="flex-1 text-sm font-medium">New channel</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </button>
            )}
            {onOpenNotes && (
              <button type="button" onClick={onOpenNotes} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-muted">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Bookmark className="h-[18px] w-[18px]" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">My notes</span>
                  <span className="block text-xs text-muted-foreground">Message yourself</span>
                </span>
              </button>
            )}
          </div>
        )}

        {people === null ? (
          <p role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading people…</p>
        ) : shown.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{query.trim() ? 'Nobody matches that.' : 'There is nobody you can message yet.'}</p>
        ) : shown.map((row, i) => {
          const label = showName(row.person.name, row.person.cqid)
          return (
            <div key={row.person.id}>
              {!query.trim() && i === 0 && row.conversationId && <p className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Recent</p>}
              {!query.trim() && i === firstOther && <p className="px-2 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{firstOther === 0 ? 'People' : 'Everyone else'}</p>}
              <button type="button" data-row={i} disabled={!!opening && opening !== row.person.id}
                onClick={() => pick(row)} onMouseMove={() => { if (cursor !== i) setCursor(i) }}
                className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left disabled:opacity-50 ${i === active ? 'bg-muted' : ''}`}>
                <KindTile kind="direct" name={label} partnerId={row.person.id} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{label}</span>
                  {label !== row.person.cqid && row.person.cqid && <span className="block truncate text-xs text-muted-foreground">{row.person.cqid}</span>}
                </span>
                {opening === row.person.id && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Opening" />}
              </button>
            </div>
          )
        })}
      </div>
    </>
  )
}

// ── Channel: a name, and nothing else unless you want it ──────────────────────

function ChannelStep({ people, canAnnounce, showName, onCreated, onError }: {
  people: ChatPerson[] | null
  canAnnounce: boolean
  showName: (name?: string | null, cqid?: string | null) => string
  onCreated: (created: NewChatCreated) => void
  onError: (message: string | null) => void
}) {
  const [name, setName] = useState('')
  /** Once someone types a name it is theirs; until then a client or department names it. */
  const [named, setNamed] = useState(false)
  const [audience, setAudience] = useState<Audience>('general')
  const [clientId, setClientId] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [clients, setClients] = useState<{ id: string; name: string }[] | null>(null)
  const [departments, setDepartments] = useState<{ id: string; name: string }[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [showPeople, setShowPeople] = useState(false)
  const [peopleQuery, setPeopleQuery] = useState('')
  const [showMore, setShowMore] = useState(false)
  const [topic, setTopic] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  const [announce, setAnnounce] = useState(false)
  const [pending, startTransition] = useTransition()
  const asked = useRef({ clients: false, departments: false })
  const nameRef = useRef<HTMLInputElement>(null)
  // Arriving here from the people list, the cursor goes straight to the name.
  useEffect(() => { const t = setTimeout(() => nameRef.current?.focus(), 30); return () => clearTimeout(t) }, [])

  // The two lists are asked for only when their tab is first chosen.
  const choose = (next: Audience) => {
    setAudience(next)
    if (next === 'client' && !asked.current.clients) {
      asked.current.clients = true
      void listClientsForChat().then(res => setClients(res.ok ? res.data : []), () => setClients([]))
    }
    if (next === 'department' && !asked.current.departments) {
      asked.current.departments = true
      void listChatDepartments().then(res => setDepartments(res.ok ? res.data : []), () => setDepartments([]))
    }
  }
  const pickClient = (id: string) => {
    setClientId(id)
    const c = clients?.find(x => x.id === id)
    if (c && !named) setName(c.name)
  }
  const pickDepartment = (id: string) => {
    setDepartmentId(id)
    const d = departments?.find(x => x.id === id)
    if (d && !named) setName(d.name)
  }

  const candidates = useMemo(() => {
    const q = peopleQuery.trim()
    return (people ?? []).filter(p => !q || matchesPerson(p, q, showName(p.name, p.cqid)))
  }, [people, peopleQuery, showName])
  const toggle = (id: string) => setPicked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })

  const ready = !!name.trim() && !pending && (audience !== 'client' || !!clientId)
  const submit = () => {
    if (!ready) return
    onError(null)
    const chosen = (people ?? []).filter(p => picked.has(p.id))
    const input = {
      name: name.trim(), topic: topic.trim(), isPrivate: audience === 'internal' || isPrivate, category: audience,
      clientId: audience === 'client' ? clientId : null,
      departmentId: audience === 'department' && departmentId ? departmentId : null,
      posting: (announce ? 'admins' : 'all') as 'all' | 'admins',
    }
    startTransition(async () => {
      try {
        const res = await createChannel({ ...input, memberIds: chosen.map(p => p.id) })
        if (res.ok) onCreated({ kind: 'channel', id: res.data.id, ...input, people: chosen })
        else onError(res.error)
      } catch { onError('Could not create the channel. Check the connection and try again.') }
    })
  }

  return (
    <form onSubmit={e => { e.preventDefault(); submit() }} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-3 pt-1">
        <div className="flex items-center gap-2 rounded-xl border border-border px-3 focus-within:border-foreground/40">
          <Hash className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input ref={nameRef} value={name} onChange={e => { setName(e.target.value); setNamed(!!e.target.value.trim()) }} maxLength={60}
            placeholder={audience === 'client' ? 'Named after the client' : audience === 'department' ? 'Design Team' : audience === 'internal' ? 'Financial Planning' : 'Channel name'}
            aria-label="Channel name" autoComplete="off" className="w-full bg-transparent py-2.5 text-sm outline-none placeholder:text-muted-foreground" />
        </div>
        {/* Names are saved in one standard form; show it when it differs from what was typed. */}
        {name.trim() && standardRoomName(name) !== name.trim() && (
          <p className="-mt-2 px-1 text-xs text-muted-foreground">Saved as <span className="font-medium text-foreground">{standardRoomName(name)}</span></p>
        )}

        <div>
          <p className="mb-1.5 text-xs text-muted-foreground">Who is it for?</p>
          <div role="radiogroup" aria-label="Who is it for?" className="flex gap-1.5">
            {AUDIENCES.map(([key, label]) => (
              <button key={key} type="button" role="radio" aria-checked={audience === key} onClick={() => choose(key)}
                className={`flex-1 rounded-full border px-3 py-1.5 text-xs font-medium ${audience === key ? 'border-foreground bg-foreground text-background' : 'border-border text-muted-foreground hover:text-foreground'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {audience === 'internal' && (
          <p className="text-xs text-muted-foreground">An official room for a topic across departments. Private: only the people added see it.</p>
        )}
        {audience === 'client' && (
          <Select value={clientId} onChange={e => pickClient(e.target.value)} aria-label="Client" className={FIELD}>
            <option value="">{clients === null ? 'Loading clients…' : 'Choose client…'}</option>
            {(clients ?? []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        )}
        {audience === 'department' && (
          <>
            <Select value={departmentId} onChange={e => pickDepartment(e.target.value)} aria-label="Department" className={FIELD}>
              <option value="">{departments === null ? 'Loading departments…' : 'Open to every department'}</option>
              {(departments ?? []).map(d => <option key={d.id} value={d.id}>{d.name} only</option>)}
            </Select>
            {departmentId && <p className="text-xs text-muted-foreground">Only people in this department (and admins) will see and join this channel.</p>}
          </>
        )}

        {/* Add people now, the way a group is made on a phone. Optional: anyone can be added later. */}
        <div className="rounded-xl border border-border">
          <button type="button" onClick={() => setShowPeople(v => !v)} aria-expanded={showPeople}
            className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm">
            <span className="flex-1">Add people{picked.size > 0 && <span className="ml-1.5 rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">{picked.size}</span>}</span>
            <span className="text-xs text-muted-foreground">{picked.size ? '' : 'Optional'}</span>
            <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${showPeople ? 'rotate-180' : ''}`} />
          </button>
          {showPeople && (
            <div className="border-t border-border p-2">
              <input value={peopleQuery} onChange={e => setPeopleQuery(e.target.value)} placeholder="Search people" aria-label="Search people to add"
                onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
                className="mb-1 w-full rounded-lg bg-muted/60 px-3 py-2 text-sm outline-none placeholder:text-muted-foreground" />
              <div className="max-h-44 overflow-y-auto">
                {people === null && <p role="status" className="px-2 py-3 text-xs text-muted-foreground">Loading people…</p>}
                {people !== null && candidates.length === 0 && <p className="px-2 py-3 text-xs text-muted-foreground">Nobody matches that.</p>}
                {candidates.map(p => {
                  const on = picked.has(p.id)
                  const label = showName(p.name, p.cqid)
                  return (
                    <button key={p.id} type="button" role="checkbox" aria-checked={on} onClick={() => toggle(p.id)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-muted">
                      <KindTile kind="direct" name={label} size="sm" />
                      <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
                      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                        {on && <Check className="h-3 w-3" />}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        <div>
          <button type="button" onClick={() => setShowMore(v => !v)} aria-expanded={showMore}
            className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showMore ? 'rotate-180' : ''}`} /> More options
          </button>
          {showMore && (
            <div className="mt-2 space-y-1">
              <input value={topic} onChange={e => setTopic(e.target.value)} placeholder="What is it about? (optional)" aria-label="Channel topic" maxLength={140} className={FIELD} />
              <Toggle checked={audience === 'internal' || isPrivate} onChange={setIsPrivate} label="Private" note={audience === 'internal' ? 'An internal group is always private.' : 'Only people who are added can see it.'} />
              {canAnnounce && <Toggle checked={announce} onChange={setAnnounce} label="Announcements only" note="Everyone reads and reacts; only admins post." />}
            </div>
          )}
        </div>
      </div>

      <div className="border-t border-border px-4 py-3">
        <button type="submit" disabled={!ready}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40">
          {pending && <Loader2 className="h-4 w-4 animate-spin" />}
          {pending ? 'Creating…' : 'Create channel'}
        </button>
      </div>
    </form>
  )
}

function Toggle({ checked, onChange, label, note }: { checked: boolean; onChange: (next: boolean) => void; label: string; note: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className="flex w-full items-center gap-3 rounded-xl px-1 py-2 text-left">
      <span className="min-w-0 flex-1">
        <span className="block text-sm">{label}</span>
        <span className="block text-xs text-muted-foreground">{note}</span>
      </span>
      <span className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${checked ? 'bg-primary' : 'bg-muted-foreground/30'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left] ${checked ? 'left-[18px]' : 'left-0.5'}`} />
      </span>
    </button>
  )
}
