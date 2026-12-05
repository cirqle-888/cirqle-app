'use client'

/**
 * Super reactions in the chat: the picker sheet, the themed calm state of a
 * message (wash, medal, badge) and its one-time burst. Rules and storage are
 * in lib/chat/super-reactions; the styles in app/chat-super.css.
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Sparkles, X } from 'lucide-react'
import {
  SUPER_KINDS, SUPER_THEMES, burstKindFor, burstParticles, rememberSeen, superSeenKey, summarizeSuper, unseenSuper,
  type SuperKind, type SuperReaction, type SuperSummary,
} from '@/lib/chat/super-reactions'
import { useBackClose } from '@/lib/mobile/back-stack'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'
import { useSwipeDismiss } from '@/lib/ui/use-swipe-dismiss'

// ── Seen on this device ───────────────────────────────────────────────────────

const SEEN_KEY = 'cirqle.chat.superSeen.v1'
let seenCache: string[] | null = null

function loadSeen(): string[] {
  if (seenCache) return seenCache
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]')
    seenCache = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  } catch { seenCache = [] }
  return seenCache
}

function markSeen(keys: string[]) {
  seenCache = rememberSeen(loadSeen(), keys)
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seenCache)) } catch { /* private mode: plays again next time */ }
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

// ── On the message ────────────────────────────────────────────────────────────

/**
 * Drawn inside a themed bubble (which carries `data-super` and `super-bubble`):
 * the medal on the inner top corner, and the burst the first time this person
 * sees the reaction on screen. Nothing here takes a tap.
 */
export function SuperAura({ messageId, list, summary, mine }: {
  messageId: string
  list: SuperReaction[]
  summary: SuperSummary
  /** My own message: the medal sits on the left corner (the inner side). */
  mine: boolean
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [burst, setBurst] = useState<{ kind: SuperKind; n: number } | null>(null)
  const signature = list.map(r => superSeenKey(messageId, r)).join('|')

  useEffect(() => {
    if (!signature || messageId.startsWith('tmp-')) return
    const fresh = unseenSuper(messageId, list, new Set(loadSeen()))
    const kind = burstKindFor(fresh)
    const el = ref.current
    if (!kind || !el) return
    let done = false
    const play = () => {
      if (done) return
      done = true
      markSeen(fresh.map(r => superSeenKey(messageId, r)))
      if (!reducedMotion()) setBurst({ kind, n: Date.now() })
    }
    const onScreen = () => {
      const r = el.getBoundingClientRect()
      return r.bottom > 40 && r.top < window.innerHeight - 40
    }
    const io = new IntersectionObserver(entries => {
      const e = entries[entries.length - 1]
      const enough = e.isIntersecting && (e.intersectionRatio >= 0.5 || e.intersectionRect.height >= 160)
      if (enough && document.visibilityState === 'visible') play()
    }, { threshold: [0, 0.5, 1] })
    io.observe(el)
    const onVisible = () => { if (document.visibilityState === 'visible' && onScreen()) play() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', onVisible) }
    // `list` is read through its signature: a new array with the same reactions must not replay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageId, signature])

  const particles = useMemo(() => (burst ? burstParticles(burst.kind, messageId) : []), [burst, messageId])
  useEffect(() => {
    if (!burst) return
    const longest = particles.reduce((m, p) => Math.max(m, p.delay + p.duration), 0)
    const t = setTimeout(() => setBurst(null), longest + 80)
    return () => clearTimeout(t)
  }, [burst, particles])

  return (
    <>
      <span ref={ref} aria-hidden className="pointer-events-none absolute inset-0" />
      <span aria-hidden className={`super-medal ${mine ? '-left-2' : '-right-2'} ${burst ? 'super-medal-in' : ''}`}>
        {SUPER_THEMES[summary.theme].emoji}
      </span>
      {burst && (
        <span key={burst.n} aria-hidden className="super-burst" data-super={burst.kind}>
          <span className="super-flash" />
          {particles.map((p, i) => (
            <span key={i} className="super-p" data-piece={p.glyph ? undefined : ''}
              style={{
                '--x': `${p.x}%`, '--y': `${p.y}%`, '--mx': `${p.mx}px`, '--my': `${p.my}px`,
                '--dx': `${p.dx}px`, '--dy': `${p.dy}px`, '--rot': `${p.rot}deg`, '--s': p.scale,
                '--size': `${p.size}px`, '--delay': `${p.delay}ms`, '--dur': `${p.duration}ms`,
                ...(p.color ? { '--c': p.color } : {}),
              } as CSSProperties}>
              {p.glyph}
            </span>
          ))}
        </span>
      )}
    </>
  )
}

/** Who gave a kind, short: "You", "CQID004", "CQID004 +2". */
function whoLine(people: SuperReaction[], meId: string, mask: (cqid: string | null) => string): string {
  const sorted = [...people].sort((a, b) => (a.by === meId ? -1 : b.by === meId ? 1 : 0))
  const first = sorted[0].by === meId ? 'You' : mask(sorted[0].cqid)
  return sorted.length > 1 ? `${first} +${sorted.length - 1}` : first
}

/** The badge under a themed message: the leading kind, who gave it, and any others. */
export function SuperBadge({ summary, meId, mask, onOpen }: {
  summary: SuperSummary
  meId: string
  mask: (cqid: string | null) => string
  /** Opens the sheet (who gave what; give, change or take back mine). */
  onOpen?: () => void
}) {
  const [lead, ...others] = summary.groups
  const theme = SUPER_THEMES[lead.kind]
  const label = `Super reactions: ${summary.groups.map(g => `${SUPER_THEMES[g.kind].label} from ${g.people.map(p => (p.by === meId ? 'you' : mask(p.cqid))).join(', ')}`).join('; ')}`
  const body = (
    <>
      <span aria-hidden className="text-[13px] leading-none">{theme.emoji}</span>
      <span className="font-semibold">{theme.label}</span>
      <span aria-hidden className="opacity-90">· {whoLine(lead.people, meId, mask)}</span>
      {others.map(g => (
        <span key={g.kind} aria-hidden className="super-badge-chip ml-0.5 inline-flex items-center gap-0.5 rounded-full px-1.5 py-px">
          <span className="text-[11px] leading-none">{SUPER_THEMES[g.kind].emoji}</span>
          {g.people.length > 1 && <span>{g.people.length}</span>}
        </span>
      ))}
    </>
  )
  const cls = 'super-badge mt-1.5 inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11px] shadow-sm'
  return onOpen
    ? <button type="button" data-super={lead.kind} onClick={onOpen} aria-label={label} className={`${cls} transition-transform active:scale-95`}>{body}</button>
    : <span data-super={lead.kind} role="note" aria-label={label} className={cls}>{body}</span>
}

/** The sparkle at the end of a reaction pill: one deliberate tap to the super reactions. */
export function SuperSparkButton({ onClick, size = 'menu' }: { onClick: () => void; size?: 'menu' | 'small' }) {
  return (
    <button type="button" onClick={onClick} aria-label="Super reaction" title="Super reaction"
      className={`super-spark flex shrink-0 items-center justify-center rounded-full p-[2px] transition-transform hover:scale-110 active:scale-90 ${size === 'menu' ? 'h-11 w-11 md:h-9 md:w-9' : 'h-7 w-7'}`}>
      <span className="flex h-full w-full items-center justify-center rounded-full bg-background">
        <Sparkles className={size === 'menu' ? 'h-5 w-5 text-amber-500 md:h-4 md:w-4' : 'h-3.5 w-3.5 text-amber-500'} />
      </span>
    </button>
  )
}

// ── The picker ────────────────────────────────────────────────────────────────

/**
 * Choose a super reaction for one message (or see who gave what). A tap on a
 * kind gives it, replaces mine, or — on the one I gave — takes it back.
 * Closes on the backdrop, Escape, Android Back, or a pull down.
 */
export function SuperReactionSheet({ list, meId, ownMessage, mask, onPick, onClose }: {
  list: SuperReaction[]
  meId: string
  /** My own message: I can only see who gave what. */
  ownMessage: boolean
  mask: (cqid: string | null) => string
  onPick: (kind: SuperKind) => void
  onClose: () => void
}) {
  const backdropRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useScrollGuard(backdropRef, true)
  useBackClose(true, onClose)
  const close = useSwipeDismiss(panelRef, onClose)
  const summary = useMemo(() => summarizeSuper(list), [list])
  const myKind = list.find(r => r.by === meId)?.kind ?? null

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const before = document.activeElement as HTMLElement | null
    panelRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true })
    return () => { document.removeEventListener('keydown', onKey); if (before?.isConnected) before.focus({ preventScroll: true }) }
  }, [onClose])

  return (
    <div ref={backdropRef} className="sheet-backdrop-in fixed inset-0 z-[210] flex items-end justify-center bg-black/50 sm:items-center" onClick={close}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby="super-sheet-title"
        className="sheet-up w-full max-w-sm rounded-t-2xl border border-border bg-background px-4 pt-2 shadow-2xl sm:rounded-2xl sm:pt-4"
        onClick={e => e.stopPropagation()}>
        <div aria-hidden className="mx-auto mb-3 h-1 w-10 rounded-full bg-muted-foreground/30 sm:hidden" />
        <div className="flex items-start gap-3">
          <span aria-hidden className="super-spark flex h-9 w-9 shrink-0 items-center justify-center rounded-full p-[2px]">
            <span className="flex h-full w-full items-center justify-center rounded-full bg-background"><Sparkles className="h-4 w-4 text-amber-500" /></span>
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="super-sheet-title" className="text-sm font-semibold">Super reaction</h2>
            <p className="text-xs leading-snug text-muted-foreground">
              {ownMessage
                ? 'Your message lit up. Here is who gave what.'
                : 'Keep it for something truly outstanding. The message lights up for everyone in this chat.'}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="hidden rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground sm:block">
            <X className="h-4 w-4" />
          </button>
        </div>

        {!ownMessage && (
          <div role="group" aria-label="Choose a super reaction" className="mt-4 grid grid-cols-3 gap-2">
            {SUPER_KINDS.map((kind, i) => {
              const t = SUPER_THEMES[kind]
              const on = myKind === kind
              return (
                <button key={kind} type="button" data-super={kind} aria-pressed={on} data-autofocus={i === 0 ? '' : undefined}
                  aria-label={on ? `${t.label} — given by you. Tap to take it back` : `${t.label}: ${t.blurb}`}
                  onClick={() => onPick(kind)}
                  style={{ animationDelay: `${i * 30}ms` }}
                  className="super-tile react-pop relative flex min-w-0 flex-col items-center gap-1 rounded-2xl px-1.5 pb-2.5 pt-3 text-center outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring active:scale-95">
                  {on && <span className="super-badge absolute right-1 top-1 rounded-full px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide" data-super={kind}>Yours</span>}
                  <span aria-hidden className="text-[30px] leading-none">{t.emoji}</span>
                  <span className="text-xs font-semibold text-foreground">{t.label}</span>
                  <span className="line-clamp-2 text-[10px] leading-tight text-muted-foreground">{t.blurb}</span>
                </button>
              )
            })}
          </div>
        )}
        {!ownMessage && myKind && (
          <p className="mt-2 text-center text-[11px] text-muted-foreground">Tap {SUPER_THEMES[myKind].label} again to take yours back.</p>
        )}

        {summary && (
          <div className="mt-4 border-t border-border pt-3">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Given</p>
            <ul className="space-y-1.5">
              {summary.groups.map(g => (
                <li key={g.kind} className="flex items-center gap-2 text-xs">
                  <span aria-hidden className="text-base leading-none">{SUPER_THEMES[g.kind].emoji}</span>
                  <span className="font-medium">{SUPER_THEMES[g.kind].label}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {g.people.map(p => (p.by === meId ? 'You' : mask(p.cqid))).join(', ')}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="h-[max(1rem,env(safe-area-inset-bottom))]" />
      </div>
    </div>
  )
}
