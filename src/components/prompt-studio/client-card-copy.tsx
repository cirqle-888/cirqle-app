'use client'

/**
 * One-tap Client Card copy, from anywhere in the app.
 *
 * - `CopyCardButton`: on a client's own page, one tap copies that client's card.
 * - `ClientCardPicker`: in the top bar on every page. Open it, type a few
 *   letters, tap a client: the card is on the clipboard. Recently copied
 *   clients sit at the top, so the usual ones are one tap after opening.
 *
 * The text is the same "CLIENT CARD" block every Prompt Studio prompt starts
 * with (renderClientCard), so it pastes straight into ChatGPT, Gemini, Claude,
 * a WhatsApp message or a brief. The card is read through loadClientCard, so
 * the same permission and department rule applies as everywhere else.
 */

import { useBackClose } from '@/lib/mobile/back-stack'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { Check, Copy, IdCard, Loader2, Search } from 'lucide-react'
import { usePermissions } from '@/contexts/permission-context'
import { copyToClipboard } from '@/lib/clipboard'
import { renderClientCard } from '@/lib/prompt-studio/render'
import { listCardClients, loadClientCard } from '@/app/(dashboard)/dashboard/prompt-studio/actions'

type CopyState = { id: string; state: 'busy' | 'done' | 'error'; message?: string } | null

const RECENT_KEY = 'cirqle:recent-card-clients'
const RECENT_MAX = 6

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch { return [] }
}
function pushRecent(id: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter(x => x !== id)].slice(0, RECENT_MAX))) } catch { /* private mode */ }
}

/** The copy itself, shared by the button and the picker. */
function useCardCopy() {
  const [status, setStatus] = useState<CopyState>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = useCallback(async (clientId: string) => {
    window.clearTimeout(timer.current)
    setStatus({ id: clientId, state: 'busy' })
    let message = 'Could not copy. Try again.'
    try {
      const r = await loadClientCard(clientId)
      if (!r.ok) message = r.error || 'Could not load the card.'
      else {
        const text = renderClientCard(r.data?.card ?? null)
        if (!text) message = 'This client has no Client Card yet.'
        else if (await copyToClipboard(text)) {
          pushRecent(clientId)
          setStatus({ id: clientId, state: 'done' })
          timer.current = window.setTimeout(() => setStatus(null), 1800)
          return true
        }
      }
    } catch { /* message above */ }
    setStatus({ id: clientId, state: 'error', message })
    timer.current = window.setTimeout(() => setStatus(null), 4000)
    return false
  }, [])

  return { status, copy }
}

/** One tap: this client's card on the clipboard. */
export function CopyCardButton({ clientId, compact = false, className = '' }: {
  clientId: string
  /** Icon-and-short-label form, for a header row that is already full. */
  compact?: boolean
  className?: string
}) {
  const { can } = usePermissions()
  const { status, copy } = useCardCopy()
  if (!clientId || !can('prompt_studio.view')) return null
  const mine = status?.id === clientId ? status : null
  const label = mine?.state === 'done' ? 'Copied' : mine?.state === 'error' ? 'Not copied' : compact ? 'Card' : 'Copy card'
  return (
    <button
      type="button"
      onClick={() => void copy(clientId)}
      disabled={mine?.state === 'busy'}
      title={mine?.state === 'error' ? mine.message : "Copy this client's Client Card in one tap"}
      aria-label="Copy client card"
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium transition-colors hover:border-primary/40 disabled:opacity-60 ${mine?.state === 'done' ? 'text-green-600' : mine?.state === 'error' ? 'text-red-500' : ''} ${className}`}
    >
      {mine?.state === 'busy' ? <Loader2 className="h-4 w-4 animate-spin" />
        : mine?.state === 'done' ? <Check className="h-4 w-4" />
        : <Copy className="h-4 w-4 text-primary" />}
      {label}
    </button>
  )
}

const PANEL_W = 320
const MARGIN = 8

/** Top-bar picker: any client's card, from any page, in one tap. */
export function ClientCardPicker() {
  const { can } = usePermissions()
  const [open, setOpen] = useState(false)
  useBackClose(open, () => setOpen(false))
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const [clients, setClients] = useState<{ id: string; name: string; code: string; hasCard: boolean }[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [q, setQ] = useState('')
  const [recent, setRecent] = useState<string[]>([])
  const { status, copy } = useCardCopy()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const r = triggerRef.current.getBoundingClientRect()
    const width = Math.min(PANEL_W, window.innerWidth - MARGIN * 2)
    setPos({ top: r.bottom + 6, left: Math.max(MARGIN, Math.min(r.right - width, window.innerWidth - width - MARGIN)) })
  }, [open])

  useEffect(() => {
    if (!open) return
    // Focus after the portal mounts.
    const t = window.setTimeout(() => inputRef.current?.focus(), 0)
    const onDown = (e: MouseEvent) => {
      const n = e.target as Node
      if (panelRef.current?.contains(n) || triggerRef.current?.contains(n)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const onResize = () => setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
    }
  }, [open])

  // The list is read each time the picker opens, so a card added a minute ago shows.
  useEffect(() => {
    if (!open) return
    let live = true
    listCardClients().then(
      r => {
        if (!live) return
        if (r.ok) { setLoadError(''); setClients(r.data ?? []) }
        else setLoadError(r.error || 'Could not load clients.')
      },
      () => { if (live) setLoadError('Could not load clients.') },
    )
    return () => { live = false }
  }, [open])

  const shown = useMemo(() => {
    if (!clients) return []
    const term = q.trim().toLowerCase()
    if (term) {
      return clients
        .filter(c => c.name.toLowerCase().includes(term) || c.code.toLowerCase().includes(term))
        .sort((a, b) => Number(b.hasCard) - Number(a.hasCard))
        .slice(0, 50)
    }
    const byId = new Map(clients.map(c => [c.id, c]))
    const top = recent.map(id => byId.get(id)).filter((c): c is NonNullable<typeof c> => !!c)
    const rest = clients.filter(c => c.hasCard && !recent.includes(c.id))
    return [...top, ...rest].slice(0, 50)
  }, [clients, q, recent])

  if (!can('prompt_studio.view')) return null

  async function pick(id: string) {
    if (await copy(id)) {
      setRecent(readRecent())
      window.setTimeout(() => setOpen(false), 700)
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => { if (!open) setRecent(readRecent()); setOpen(o => !o) }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Copy a client card"
        title="Client cards: copy any client's card in one tap"
        className="inline-flex items-center justify-center rounded-lg p-2 text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground"
      >
        <IdCard className="h-4 w-4" />
      </button>

      {open && pos && typeof document !== 'undefined' && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Copy a client card"
          style={{ position: 'fixed', top: pos.top, left: pos.left, width: Math.min(PANEL_W, window.innerWidth - MARGIN * 2) }}
          className="z-[120] rounded-xl border border-border bg-card p-1.5 text-sm shadow-lg"
        >
          <div className="px-2.5 pb-1.5 pt-1">
            <p className="text-xs font-semibold">Copy a client card</p>
            <p className="text-xs text-muted-foreground">Tap a client. Their card is copied, ready to paste.</p>
          </div>
          <label className="relative mx-1 mb-1 block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={inputRef}
              className="field w-full pl-8"
              placeholder="Search client name or code"
              value={q}
              onChange={e => setQ(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && shown[0]?.hasCard) void pick(shown[0].id) }}
              aria-label="Search clients"
            />
          </label>
          <div className="max-h-80 overflow-y-auto">
            {loadError && <p className="px-2.5 py-2 text-red-500">{loadError}</p>}
            {!clients && !loadError && <p className="px-2.5 py-2 text-muted-foreground">Loading…</p>}
            {clients && shown.length === 0 && (
              <p className="px-2.5 py-2 text-muted-foreground">{q.trim() ? 'No client matches.' : 'No Client Cards yet.'}</p>
            )}
            {!q.trim() && recent.length > 0 && shown.length > 0 && (
              <p className="px-2.5 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Recent first</p>
            )}
            {shown.map(c => {
              const s = status?.id === c.id ? status : null
              return (
                <div key={c.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!c.hasCard || s?.state === 'busy'}
                    onClick={() => void pick(c.id)}
                    title={c.hasCard ? `Copy ${c.name}'s card` : 'No Client Card yet'}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-secondary disabled:cursor-default disabled:hover:bg-transparent"
                  >
                    <span className={`flex-1 truncate ${c.hasCard ? '' : 'text-muted-foreground'}`}>
                      {c.name}{c.code && <span className="ml-1.5 text-xs text-muted-foreground">{c.code}</span>}
                    </span>
                    {s?.state === 'busy' && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                    {s?.state === 'done' && <span className="inline-flex items-center gap-1 text-xs text-green-600"><Check className="h-3.5 w-3.5" /> Copied</span>}
                    {s?.state === 'error' && <span className="max-w-[9rem] truncate text-xs text-red-500" title={s.message}>{s.message}</span>}
                    {!s && c.hasCard && <Copy className="h-3.5 w-3.5 text-muted-foreground" />}
                  </button>
                  {!c.hasCard && (
                    <Link
                      href={`/dashboard/prompt-studio?client=${c.id}&tab=cards`}
                      onClick={() => setOpen(false)}
                      className="shrink-0 px-2 text-xs font-medium text-primary hover:underline"
                    >
                      Add card
                    </Link>
                  )}
                </div>
              )
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
