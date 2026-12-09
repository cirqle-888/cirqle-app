'use client'

/**
 * Search inside one chat: words, who sent it, files / pictures / links only,
 * and a date range. A result jumps to the message in the open chat.
 *
 * Two shapes of the same search. On a computer it is a box in the chat's own
 * header with the results dropping down under it: nothing covers the chat, so
 * a result can be tried and the next one is still there. On a phone, where the
 * header has no room, it is a sheet.
 *
 * Messages already on screen are matched in the browser the moment a letter
 * is typed; the server's answer (the whole history) replaces them when it
 * arrives. That is what makes typing feel instant.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FileText, Image as ImageIcon, Link2, Loader2, Search, SlidersHorizontal, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'
import { searchInConversation, type RoomSearchFilters, type RoomSearchHit } from '@/app/(dashboard)/dashboard/chat/actions-plus'

type Kind = NonNullable<RoomSearchFilters['kind']>
const KINDS: [Kind, string, typeof FileText | null][] = [
  ['all', 'All', null], ['files', 'Files', FileText], ['images', 'Pictures', ImageIcon], ['links', 'Links', Link2],
]

/** A message already loaded in the open chat: enough to match and show it at once. */
export interface LoadedMessage {
  id: string; body: string; kind: string; createdAt: string
  senderCqid: string | null; parentId: string | null; deletedAt: string | null
}

interface Props {
  conversationId: string
  members: { employeeId: string; cqid: string; name?: string | null }[]
  showName: (name?: string | null, cqid?: string | null) => string
  /** A thread reply carries its root: the thread opens instead. */
  onJump: (messageId: string, parentId: string | null) => void
  onClose: () => void
  loaded?: LoadedMessage[]
}

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/** The words around the match, so the hit is visible in a long message. */
function around(body: string, q: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  const at = flat.toLowerCase().indexOf(q.toLowerCase())
  if (at < 40) return flat.slice(0, 160)
  return `…${flat.slice(at - 30, at + 130)}`
}

/** The typed words in bold inside a result. */
function Marked({ text, q }: { text: string; q: string }): ReactNode {
  const needle = q.trim()
  if (needle.length < 2) return text
  const out: ReactNode[] = []
  const lower = text.toLowerCase()
  const n = needle.toLowerCase()
  let from = 0
  for (let at = lower.indexOf(n); at >= 0 && out.length < 40; at = lower.indexOf(n, from)) {
    if (at > from) out.push(text.slice(from, at))
    out.push(<mark key={at} className="rounded bg-yellow-300/60 px-0.5 text-inherit dark:bg-yellow-500/40">{text.slice(at, at + n.length)}</mark>)
    from = at + n.length
  }
  out.push(text.slice(from))
  return out
}

function useRoomSearch(conversationId: string, loaded: LoadedMessage[] | undefined) {
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<Kind>('all')
  const [fromId, setFromId] = useState('')
  const [since, setSince] = useState('')
  const [until, setUntil] = useState('')
  /** The server's answer, and the question it answers. */
  const [answer, setAnswer] = useState<{ key: string; hits: RoomSearchHit[]; error: string } | null>(null)

  const word = q.trim()
  const filtered = kind !== 'all' || !!fromId || !!since || !!until
  const active = word.length >= 2 || filtered
  const key = JSON.stringify([conversationId, word, kind, fromId, since, until])

  useEffect(() => {
    if (!active) return
    let alive = true
    const t = setTimeout(async () => {
      const res = await searchInConversation(conversationId, {
        q: word, kind, fromId: fromId || null,
        since: since ? new Date(`${since}T00:00:00`).toISOString() : null,
        until: until ? new Date(`${until}T23:59:59`).toISOString() : null,
      })
      if (!alive) return
      setAnswer(res.ok ? { key, hits: res.data, error: '' } : { key, hits: [], error: res.error })
    }, 220)
    return () => { alive = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key carries every input
  }, [active, key])

  // Words only: the messages on screen answer at once. Filters need the server.
  const local = useMemo<RoomSearchHit[]>(() => {
    if (!loaded || filtered || word.length < 2) return []
    const n = word.toLowerCase()
    const out: RoomSearchHit[] = []
    for (let i = loaded.length - 1; i >= 0 && out.length < 30; i--) {
      const m = loaded[i]
      if (m.deletedAt || !m.body || !m.body.toLowerCase().includes(n)) continue
      out.push({ messageId: m.id, parentId: m.parentId, senderCqid: m.senderCqid, kind: m.kind, snippet: around(m.body, word), createdAt: m.createdAt, fileNames: [] })
    }
    return out
  }, [loaded, filtered, word])

  const answered = answer?.key === key
  const hits = !active ? [] : answered ? answer.hits : local
  return {
    q, setQ, kind, setKind, fromId, setFromId, since, setSince, until, setUntil,
    word, active, hits, loading: active && !answered, error: answered ? answer.error : '',
    filterCount: Number(kind !== 'all') + Number(!!fromId) + Number(!!since || !!until),
  }
}
type SearchState = ReturnType<typeof useRoomSearch>

function Filters({ s, members, showName }: { s: SearchState; members: Props['members']; showName: Props['showName'] }) {
  return (
    <div className="space-y-2 border-b border-border px-3 py-2">
      <div className="flex flex-wrap gap-1.5">
        {KINDS.map(([k, label, Icon]) => (
          <button key={k} type="button" onClick={() => s.setKind(k)}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${s.kind === k ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>
            {Icon && <Icon className="h-3 w-3" />}{label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Select value={s.fromId} onChange={e => s.setFromId(e.target.value)} aria-label="From"
          className="rounded-lg border border-border bg-background px-2 py-1">
          <option value="">Anyone</option>
          {members.map(m => <option key={m.employeeId} value={m.employeeId}>{showName(m.name, m.cqid)}</option>)}
        </Select>
        <input type="date" value={s.since} max={s.until || undefined} onChange={e => s.setSince(e.target.value)} aria-label="From date" className="rounded-lg border border-border bg-background px-2 py-1" />
        <span className="text-muted-foreground">to</span>
        <input type="date" value={s.until} min={s.since || undefined} onChange={e => s.setUntil(e.target.value)} aria-label="To date" className="rounded-lg border border-border bg-background px-2 py-1" />
      </div>
    </div>
  )
}

function Results({ s, showName, picked, onPick, onJump }: {
  s: SearchState; showName: Props['showName']; picked: number
  onPick: (i: number) => void; onJump: Props['onJump']
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('[data-picked="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [picked])
  return (
    <div ref={list} className="min-h-0 flex-1 overflow-y-auto py-1" role="listbox" aria-label="Search results">
      {s.error && <p className="px-3 py-2 text-xs text-red-500">{s.error}</p>}
      {!s.active && <p className="px-3 py-5 text-center text-xs text-muted-foreground">Type a word. Use the filter button for files, pictures, a person or dates.</p>}
      {s.active && s.loading && s.hits.length === 0 && <p className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…</p>}
      {s.active && !s.loading && s.hits.length === 0 && !s.error && <p className="px-3 py-5 text-center text-xs text-muted-foreground">Nothing matches.</p>}
      {s.hits.map((h, i) => (
        <button key={h.messageId} type="button" role="option" aria-selected={i === picked} data-picked={i === picked}
          onMouseEnter={() => onPick(i)} onClick={() => { onPick(i); onJump(h.messageId, h.parentId) }}
          className={`block w-full px-3 py-2 text-left ${i === picked ? 'bg-muted' : 'hover:bg-muted/50'}`}>
          <span className="flex items-center gap-2 text-xs">
            <span className="font-medium">{showName(null, h.senderCqid)}</span>
            <span className="text-muted-foreground">{when(h.createdAt)}</span>
            {h.parentId && <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">in thread</span>}
          </span>
          {h.snippet && <span className="line-clamp-2 text-sm"><Marked text={h.snippet} q={s.word} /></span>}
          {h.fileNames.length > 0 && <span className="block truncate text-xs text-muted-foreground">📎 {h.fileNames.join(', ')}</span>}
          {!h.snippet && h.kind === 'voice' && <span className="block text-xs text-muted-foreground">🎤 Voice message</span>}
        </button>
      ))}
      {s.hits.length > 0 && (
        <p className="flex items-center gap-2 px-3 py-1.5 text-[11px] text-muted-foreground">
          {s.loading ? <><Loader2 className="h-3 w-3 animate-spin" /> Looking through older messages…</> : `${s.hits.length} found · ↑ ↓ to move, Enter to open`}
        </p>
      )}
    </div>
  )
}

/** ↑ ↓ move through the results, Enter opens the picked one, Esc closes. */
function useResultKeys(s: SearchState, onJump: Props['onJump'], onClose: () => void) {
  const [picked, setPicked] = useState(0)
  const at = Math.min(picked, Math.max(0, s.hits.length - 1))
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (!s.hits.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setPicked((at + 1) % s.hits.length) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setPicked((at - 1 + s.hits.length) % s.hits.length) }
    else if (e.key === 'Enter') { e.preventDefault(); const h = s.hits[at]; onJump(h.messageId, h.parentId) }
  }
  return { picked: at, setPicked, onKeyDown }
}

/** Computer: the search box in the chat header, results under it, the chat still in view. */
export function RoomSearchInline({ conversationId, members, showName, onJump, onClose, loaded }: Props) {
  const s = useRoomSearch(conversationId, loaded)
  const keys = useResultKeys(s, onJump, onClose)
  const [filters, setFilters] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const away = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) onClose() }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [onClose])
  const open = s.active || filters
  return (
    <span ref={root} className="relative inline-flex" onKeyDown={keys.onKeyDown}>
      <span className="flex h-9 w-72 items-center gap-2 rounded-lg border border-border bg-background px-2.5 focus-within:border-primary lg:w-80">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
        <input autoFocus value={s.q} onChange={e => { s.setQ(e.target.value); keys.setPicked(0) }} placeholder="Search in this chat…" aria-label="Search in this chat"
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
        <button type="button" onClick={() => setFilters(v => !v)} aria-label="Filters" aria-pressed={filters} title="Files, pictures, a person or dates"
          className={`relative rounded p-1 ${filters || s.filterCount ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}>
          <SlidersHorizontal className="h-4 w-4" />
          {s.filterCount > 0 && <span className="text-fixed absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-primary text-[9px] font-semibold text-primary-foreground">{s.filterCount}</span>}
        </button>
        <button type="button" onClick={onClose} aria-label="Close search" className="rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
      </span>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 flex max-h-[70vh] w-[28rem] max-w-[90vw] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
          {filters && <Filters s={s} members={members} showName={showName} />}
          <Results s={s} showName={showName} picked={keys.picked} onPick={keys.setPicked} onJump={onJump} />
        </div>
      )}
    </span>
  )
}

/** Phone: the same search as a sheet. */
export function RoomSearchDialog({ conversationId, members, showName, onJump, onClose, loaded }: Props) {
  const s = useRoomSearch(conversationId, loaded)
  const keys = useResultKeys(s, onJump, onClose)
  const [filters, setFilters] = useState(false)
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div onKeyDown={keys.onKeyDown} className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl sm:rounded-2xl">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input autoFocus value={s.q} onChange={e => { s.setQ(e.target.value); keys.setPicked(0) }} placeholder="Search in this chat…" aria-label="Search in this chat"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          <button type="button" onClick={() => setFilters(v => !v)} aria-label="Filters" aria-pressed={filters}
            className={`rounded p-1 ${filters || s.filterCount ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}><SlidersHorizontal className="h-4 w-4" /></button>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        {filters && <Filters s={s} members={members} showName={showName} />}
        <Results s={s} showName={showName} picked={keys.picked} onPick={keys.setPicked} onJump={onJump} />
      </div>
    </ModalOverlay>
  )
}
