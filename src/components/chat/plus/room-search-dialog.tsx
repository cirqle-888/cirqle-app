'use client'

/**
 * Search inside one chat: words, who sent it, files / pictures / links only,
 * and a date range. A result jumps to the message in the open chat.
 */
import { useEffect, useState } from 'react'
import { FileText, Image as ImageIcon, Link2, Loader2, Search, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'
import { searchInConversation, type RoomSearchFilters, type RoomSearchHit } from '@/app/(dashboard)/dashboard/chat/actions-plus'

const KINDS: [NonNullable<RoomSearchFilters['kind']>, string, typeof FileText | null][] = [
  ['all', 'All', null], ['files', 'Files', FileText], ['images', 'Pictures', ImageIcon], ['links', 'Links', Link2],
]

export function RoomSearchDialog({ conversationId, members, showName, onJump, onClose }: {
  conversationId: string
  members: { employeeId: string; cqid: string; name?: string | null }[]
  showName: (name?: string | null, cqid?: string | null) => string
  /** A thread reply carries its root: the thread opens instead. */
  onJump: (messageId: string, parentId: string | null) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<NonNullable<RoomSearchFilters['kind']>>('all')
  const [fromId, setFromId] = useState('')
  const [since, setSince] = useState('')
  const [until, setUntil] = useState('')
  const [hits, setHits] = useState<RoomSearchHit[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const active = q.trim().length >= 2 || kind !== 'all' || !!fromId || !!since || !!until
  useEffect(() => {
    if (!active) return
    let alive = true
    const t = setTimeout(async () => {
      setLoading(true)
      const res = await searchInConversation(conversationId, {
        q: q.trim(), kind, fromId: fromId || null,
        since: since ? new Date(`${since}T00:00:00`).toISOString() : null,
        until: until ? new Date(`${until}T23:59:59`).toISOString() : null,
      })
      if (!alive) return
      setLoading(false)
      if (res.ok) { setHits(res.data); setError('') } else { setHits([]); setError(res.error) }
    }, 250)
    return () => { alive = false; clearTimeout(t) }
  }, [active, conversationId, q, kind, fromId, since, until])

  const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl sm:rounded-2xl">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search in this chat…" aria-label="Search in this chat"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-2 border-b border-border px-4 py-2">
          <div className="flex flex-wrap gap-1.5">
            {KINDS.map(([k, label, Icon]) => (
              <button key={k} type="button" onClick={() => setKind(k)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${kind === k ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>
                {Icon && <Icon className="h-3 w-3" />}{label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Select value={fromId} onChange={e => setFromId(e.target.value)} aria-label="From"
              className="rounded-lg border border-border bg-background px-2 py-1">
              <option value="">Anyone</option>
              {members.map(m => <option key={m.employeeId} value={m.employeeId}>{showName(m.name, m.cqid)}</option>)}
            </Select>
            <input type="date" value={since} max={until || undefined} onChange={e => setSince(e.target.value)} aria-label="From date" className="rounded-lg border border-border bg-background px-2 py-1" />
            <span className="text-muted-foreground">to</span>
            <input type="date" value={until} min={since || undefined} onChange={e => setUntil(e.target.value)} aria-label="To date" className="rounded-lg border border-border bg-background px-2 py-1" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {error && <p className="px-4 py-2 text-xs text-red-500">{error}</p>}
          {loading && <p className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…</p>}
          {!loading && (!active || hits === null) && <p className="px-4 py-6 text-center text-xs text-muted-foreground">Type a word, or pick who, what kind, or when.</p>}
          {!loading && active && hits && hits.length === 0 && !error && <p className="px-4 py-6 text-center text-xs text-muted-foreground">Nothing matches.</p>}
          {active && hits?.map(h => (
            <button key={h.messageId} type="button" onClick={() => onJump(h.messageId, h.parentId)}
              className="block w-full px-4 py-2 text-left hover:bg-muted/50">
              <span className="flex items-center gap-2 text-xs">
                <span className="font-medium">{showName(null, h.senderCqid)}</span>
                <span className="text-muted-foreground">{when(h.createdAt)}</span>
                {h.parentId && <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">in thread</span>}
              </span>
              {h.snippet && <span className="block truncate text-sm">{h.snippet}</span>}
              {h.fileNames.length > 0 && <span className="block truncate text-xs text-muted-foreground">📎 {h.fileNames.join(', ')}</span>}
              {!h.snippet && h.kind === 'voice' && <span className="block text-xs text-muted-foreground">🎤 Voice message</span>}
            </button>
          ))}
        </div>
      </div>
    </ModalOverlay>
  )
}
