'use client'

import { useBackClose } from '@/lib/mobile/back-stack'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AtSign, BellOff, Briefcase, CheckSquare, Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Eye, EyeOff, Inbox, MessageCircle, Pin, SlidersHorizontal, MoreHorizontal, Users } from 'lucide-react'
import type { ChatConversation } from '@/app/(dashboard)/dashboard/chat/actions'
import {
  chatKind, groupChats, GROUPING_LABEL, KIND_META, ORG_GROUPINGS, roomPicture, SORT_LABEL, sortChats,
  type ChatGrouping, type ChatSort,
} from '@/lib/chat/kinds'
import { KindTag, KindTile } from './kind-tile'
import { useMessageGestures } from './use-press'
import { typingLabel, useTypistsIn } from '@/lib/chat/use-typing'
import { HiddenSectionsNote, SectionHeader } from './section-header'
import { useStuck } from './use-stuck'
import { useSectionPrefs } from '@/lib/chat/section-prefs'
import { countChatUnread } from '@/lib/chat/unread-store'
import { isClosed, nestWorkThreads, threadSummary } from '@/lib/chat/work-threads'

type Filter = 'all' | 'unread' | 'direct' | 'team' | 'clients' | 'work'
/** Order: everything, what needs me, then clients (the busiest rooms), then the rest. */
const FILTERS: [Filter, string, typeof Inbox | null][] = [
  ['all', 'All', null], ['unread', 'Unread', AtSign], ['clients', 'Clients', Briefcase],
  ['direct', 'Direct', MessageCircle], ['team', 'Team', Users], ['work', 'Work', CheckSquare],
]

/** Remembered on this device only — a convenience, never shared state. */
const VIEW_KEY = 'cirqle_chat_list_view'
type View = { sort: ChatSort; grouping: ChatGrouping }
const DEFAULT_VIEW: View = { sort: 'recent', grouping: 'type' }

const VIEW_EVENT = 'cirqle:chat-list-view'

function parseView(raw: string): View {
  try {
    const v = JSON.parse(raw || 'null') as Partial<View> | null
    return {
      sort: v?.sort && v.sort in SORT_LABEL ? v.sort : DEFAULT_VIEW.sort,
      grouping: v?.grouping && v.grouping in GROUPING_LABEL ? v.grouping : DEFAULT_VIEW.grouping,
    }
  } catch { return DEFAULT_VIEW }
}
// The saved view as a string snapshot: '' on the server and when storage is
// unavailable, so the first paint always matches and nothing throws.
const readRaw = () => { try { return localStorage.getItem(VIEW_KEY) ?? '' } catch { return '' } }
const subscribeView = (onChange: () => void) => {
  window.addEventListener('storage', onChange)
  window.addEventListener(VIEW_EVENT, onChange)
  return () => { window.removeEventListener('storage', onChange); window.removeEventListener(VIEW_EVENT, onChange) }
}

/**
 * The list's sort and grouping, remembered on this device and shared by the
 * phone list and the desktop sidebar. Department / brand grouping falls back
 * to "By type" for anyone not allowed it.
 */
export function useChatListView(canGroupByOrg: boolean): [View, (next: Partial<View>) => void] {
  const rawView = useSyncExternalStore(subscribeView, readRaw, () => '')
  const view = useMemo(() => {
    const v = parseView(rawView)
    return !canGroupByOrg && ORG_GROUPINGS.includes(v.grouping) ? { ...v, grouping: DEFAULT_VIEW.grouping } : v
  }, [rawView, canGroupByOrg])
  const choose = useCallback((next: Partial<View>) => {
    try { localStorage.setItem(VIEW_KEY, JSON.stringify({ ...view, ...next })) } catch { /* private window: not remembered */ }
    window.dispatchEvent(new Event(VIEW_EVENT))
  }, [view])
  return [view, choose]
}

function when(iso: string): string {
  const d = new Date(iso), now = new Date()
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86_400_000)
  if (diff === 0) return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
  if (diff === 1) return 'Yesterday'
  if (diff < 7) return d.toLocaleDateString('en-IN', { weekday: 'short' })
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

/**
 * The phone's chat list: newest first by default, with filters on top and a
 * View menu to sort (recent, unread first, A–Z) and group (by day, type or
 * client). Each row shows what kind of chat it is by shape and a quiet word.
 */
export function MobileChatList({ conversations, activeId, meId, nameOf, showName, onOpen, onMenu, canGroupByOrg = false }: {
  conversations: ChatConversation[]
  /** Offer "By department" and "By brand" (admins and people who look after departments). */
  canGroupByOrg?: boolean
  activeId: string | null
  meId: string
  nameOf: (c: ChatConversation) => string
  showName: (name?: string | null, cqid?: string | null) => string
  /** Opens a chat I am in; joins one I am not. */
  onOpen: (c: ChatConversation) => void
  onMenu: (c: ChatConversation, point: { x: number; y: number }) => void
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const [view, setView] = useChatListView(canGroupByOrg)
  const [menuOpen, setMenuOpen] = useState(false)
  // The phone's Back button closes this before it leaves the page.
  useBackClose(menuOpen, () => setMenuOpen(false))
  const filtersRef = useRef<HTMLDivElement | null>(null)
  useStuck(filtersRef)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menuOpen) return
    const close = (e: PointerEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false) }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { setMenuOpen(false); menuRef.current?.querySelector('button')?.focus() } }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape) }
  }, [menuOpen])
  const choose = setView

  const prefs = useSectionPrefs()
  // Hidden sections stay out of the list, except under Unread: nothing waiting is ever out of sight.
  const honourHidden = filter !== 'unread'
  const unreadCount = useMemo(() => conversations.filter(c => c.isMember && c.unread > 0).length, [conversations])

  const { sections, threadsOf } = useMemo(() => {
    const list = conversations.filter(c => {
      const k = chatKind(c)
      if (filter === 'unread') return c.isMember && c.unread > 0
      if (filter === 'direct') return k === 'direct' || k === 'notes'
      if (filter === 'team') return ['channel', 'announcement', 'internal', 'department', 'group'].includes(k)
      if (filter === 'clients') return k === 'client' || !!c.clientId
      if (filter === 'work') return KIND_META[k].thread
      return true
    })
    // All and Clients fold each client's work threads under the client's room.
    // Unread and Work list them one by one: there the thread itself is the point.
    const nest = filter === 'all' || filter === 'clients'
    const nested = nest ? nestWorkThreads(list) : { list, threadsOf: new Map<string, ChatConversation[]>(), activityOf: new Map<string, string>() }
    return {
      sections: groupChats(sortChats(nested.list, view.sort, nameOf, c => nested.activityOf.get(c.id)), view.grouping, new Date()),
      threadsOf: nested.threadsOf,
    }
  }, [conversations, filter, view, nameOf])
  // Folds opened on this visit; the one holding the open chat is always open.
  const [openFolds, setOpenFolds] = useState<Set<string>>(() => new Set())
  const foldOpen = (id: string, threads: ChatConversation[]) => openFolds.has(id) || threads.some(t => t.id === activeId)
  const toggleFold = (id: string) => setOpenFolds(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  /** A section's badges with each room's folded work threads, counted like the app icon (a muted chat adds only its @mentions). */
  const badgeOf = (items: ChatConversation[]) => {
    const { messages, mentions } = countChatUnread(items.flatMap(c => [c, ...(threadsOf.get(c.id) ?? [])]))
    return { unread: messages, mentions }
  }
  const shown = sections.filter(sec => !(honourHidden && sec.label && prefs.isHidden(sec.key)))
  const hiddenHere = honourHidden ? sections.filter(sec => sec.label && sec.items.length > 0 && prefs.isHidden(sec.key)).map(sec => sec.key) : []
  const labelOfKey = (k: string) => sections.find(sec => sec.key === k)?.label ?? (k === 'pinned' ? 'Pinned' : k)
  const empty = sections.every(s => s.items.length === 0)
  const custom = view.sort !== DEFAULT_VIEW.sort || view.grouping !== DEFAULT_VIEW.grouping
  // Hiding a day ("Today") would hide whatever arrives next; only types, clients and Pinned hide.
  const canHide = (key: string) => view.grouping !== 'recent' || key === 'pinned'
  const labelled = sections.filter(sec => sec.label && sec.items.length > 0)
  const labelledKeys = labelled.map(sec => sec.key)
  const allFolded = labelledKeys.length > 0 && labelledKeys.every(k => prefs.isCollapsed(k))

  return (
    // --list-sticky-top: where the section headings stick, right under the filter bar
    // (its 42px, less the 4px it rides up over the list's top padding).
    <div className="[--list-sticky-top:2.375rem]">
      {/* The filters stay in reach however far the list is scrolled. -top-1: a sticky
          offset counts from inside the scroller's padding (pt-1), and at 0 the rows
          showed through that 4px strip above the bar. */}
      <div ref={filtersRef} data-list-filters className="sticky -top-1 z-20 flex items-center gap-2 bg-background/95 px-3 pb-1.5 pt-1 backdrop-blur-sm data-[stuck]:bg-background">
        {/* No scrollbar under the chips: the row is swiped, and a bar there covered them on Android. */}
        <div className="hide-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto overscroll-x-contain pr-4 [mask-image:linear-gradient(to_right,#000_calc(100%-1.25rem),transparent)]">
          {FILTERS.map(([key, label, Icon]) => (
            // Soft filled chips; the chosen one takes the brand colour (the glass looks tint it instead).
            <button key={key} data-glass-pill onClick={() => setFilter(key)} aria-pressed={filter === key}
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-[13px] transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] ${filter === key
                ? 'border-primary bg-primary font-semibold text-primary-foreground'
                : 'border-transparent bg-muted text-muted-foreground'}`}>
              {Icon && <Icon className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />}
              {label}{key === 'unread' && unreadCount > 0 ? ` · ${unreadCount}` : ''}
            </button>
          ))}
        </div>
        {labelled.length > 1 && (
          <button type="button" onClick={() => prefs.setAllCollapsed(labelledKeys, !allFolded)}
            aria-label={allFolded ? 'Expand all sections' : 'Collapse all sections'}
            data-glass-pill className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-transparent bg-muted text-muted-foreground transition-transform duration-150 active:scale-[0.95]">
            {allFolded ? <ChevronsUpDown className="h-4 w-4" /> : <ChevronsDownUp className="h-4 w-4" />}
          </button>
        )}
        <div ref={menuRef} className="relative shrink-0">
          <button onClick={() => setMenuOpen(o => !o)} aria-label="Sort and group" aria-expanded={menuOpen}
            data-glass-pill className={`relative flex h-8 w-8 items-center justify-center rounded-full border transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.95] ${custom ? 'border-primary/50 bg-primary/10 text-primary' : 'border-transparent bg-muted text-muted-foreground'}`}>
            <SlidersHorizontal className="h-4 w-4" />
          </button>
          {menuOpen && (
            <div role="menu" className="menu-pop origin-top-right absolute right-0 top-10 z-40 max-h-[70vh] w-60 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1 shadow-xl">
              <MenuGroup title="Sort by">
                {(Object.keys(SORT_LABEL) as ChatSort[]).map(s => (
                  <MenuItem key={s} label={SORT_LABEL[s]} on={view.sort === s} onPick={() => choose({ sort: s })} />
                ))}
              </MenuGroup>
              <div className="my-1 h-px bg-border" />
              <MenuGroup title="Group">
                {(Object.keys(GROUPING_LABEL) as ChatGrouping[]).filter(g => canGroupByOrg || !ORG_GROUPINGS.includes(g)).map(g => (
                  <MenuItem key={g} label={GROUPING_LABEL[g]} on={view.grouping === g} onPick={() => choose({ grouping: g })} />
                ))}
              </MenuGroup>
              {labelled.length > 0 && (
                <>
                  <div className="my-1 h-px bg-border" />
                  <MenuGroup title="Sections">
                    <button role="menuitem" onClick={() => prefs.setAllCollapsed(labelledKeys, !allFolded)}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-muted">
                      {allFolded ? <ChevronsUpDown className="h-4 w-4 text-muted-foreground" /> : <ChevronsDownUp className="h-4 w-4 text-muted-foreground" />}
                      {allFolded ? 'Expand all' : 'Collapse all'}
                    </button>
                    {labelled.filter(sec => canHide(sec.key)).map(sec => (
                      <button key={sec.key} role="menuitemcheckbox" aria-checked={!prefs.isHidden(sec.key)}
                        onClick={() => prefs.setHidden(sec.key, !prefs.isHidden(sec.key))}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-muted">
                        {prefs.isHidden(sec.key) ? <EyeOff className="h-4 w-4 text-muted-foreground" /> : <Eye className="h-4 w-4 text-foreground/70" />}
                        <span className={`min-w-0 flex-1 truncate ${prefs.isHidden(sec.key) ? 'text-muted-foreground line-through decoration-muted-foreground/40' : ''}`}>{sec.label}</span>
                        <span className="text-xs tabular-nums text-muted-foreground">{sec.items.length}</span>
                      </button>
                    ))}
                  </MenuGroup>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {shown.map(s => s.items.length > 0 && (
        <div key={s.key}>
          {s.label && (
            <SectionHeader sticky label={s.label} count={s.items.length}
              unread={badgeOf(s.items).unread} mentions={badgeOf(s.items).mentions}
              collapsed={prefs.isCollapsed(s.key)} onToggle={() => prefs.toggleCollapsed(s.key)}
              onToggleAll={collapse => prefs.setAllCollapsed(labelledKeys, collapse)}
              onHide={canHide(s.key) ? () => prefs.setHidden(s.key, true) : undefined} />
          )}
          {!(s.label && prefs.isCollapsed(s.key)) && s.items.map(c => {
            const threads = threadsOf.get(c.id)
            return (
              <div key={c.id}>
                <Row conv={c} active={c.id === activeId} meId={meId} name={nameOf(c)} showName={showName}
                  hideClient={view.grouping === 'client'} hideKind={view.grouping === 'type'} onOpen={onOpen} onMenu={onMenu}
                  fold={threads && threads.length > 0 ? { threads, open: foldOpen(c.id, threads), onToggle: () => toggleFold(c.id) } : undefined} />
                {threads && threads.length > 0 && foldOpen(c.id, threads) && (
                  <ThreadFold threads={threads}>
                    {list => list.map(t => (
                      <Row key={t.id} conv={t} active={t.id === activeId} meId={meId} name={nameOf(t)} showName={showName}
                        hideClient hideKind={false} nested onOpen={onOpen} onMenu={onMenu} />
                    ))}
                  </ThreadFold>
                )}
              </div>
            )
          })}
        </div>
      ))}
      <HiddenSectionsNote hidden={hiddenHere} labelOf={labelOfKey} onShow={k => prefs.setHidden(k, false)} onShowAll={prefs.showAll} />
      {empty && (
        <p className="px-6 py-10 text-center text-sm text-muted-foreground">
          {filter === 'unread' ? 'You are all caught up.' : filter === 'all' ? 'No chats yet. Tap + to start one.' : 'Nothing here yet.'}
        </p>
      )}
    </div>
  )
}

function MenuGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{title}</p>
      {children}
    </div>
  )
}

function MenuItem({ label, on, onPick }: { label: string; on: boolean; onPick: () => void }) {
  return (
    <button role="menuitemradio" aria-checked={on} onClick={onPick}
      className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm hover:bg-muted">
      {label}{on && <Check className="h-4 w-4" />}
    </button>
  )
}

/**
 * The folded line under a client's room: "3 requests · 1 closed", with what is
 * waiting in them. Tapped, it opens in place; finished work stays folded under
 * Closed until asked for.
 */
/** A client room's work threads, opened under it: open work, then Closed. */
function ThreadFold({ threads, children }: {
  threads: ChatConversation[]
  children: (list: ChatConversation[]) => React.ReactNode
}) {
  const [showClosed, setShowClosed] = useState(false)
  const live = threads.filter(t => !isClosed(t))
  const closed = threads.filter(isClosed)
  return (
    <div className="ml-[2.6rem] border-l-2 border-border/60">
      {children(live)}
      {closed.length > 0 && (
        <>
          <button type="button" onClick={() => setShowClosed(v => !v)} aria-expanded={showClosed}
            className="flex w-full items-center gap-2 py-2 pl-4 pr-4 text-left text-[13px] text-muted-foreground active:bg-muted">
            <ChevronRight aria-hidden className={`h-3.5 w-3.5 shrink-0 transition-transform ${showClosed ? 'rotate-90' : ''}`} />
            Closed · {closed.length}
          </button>
          {showClosed && <div className="opacity-70">{children(closed)}</div>}
        </>
      )}
    </div>
  )
}

/**
 * On the client row itself: how many work threads it holds, and a tap opens
 * them under it. New activity in them shows here, so a folded row still says so.
 */
function FoldChip({ threads, open, onToggle }: { threads: ChatConversation[]; open: boolean; onToggle: () => void }) {
  const unread = threads.reduce((n, t) => n + (t.isMember && t.notifyLevel !== 'none' ? t.unread : 0), 0)
  const mentions = threads.reduce((n, t) => n + (t.mentionUnread ?? 0), 0)
  const urgent = threads.some(t => t.urgentUnread)
  const hot = urgent ? 'bg-red-500 text-white' : mentions > 0 ? 'bg-amber-500 text-white' : unread > 0 ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
  return (
    <button type="button" onClick={onToggle} aria-expanded={open}
      aria-label={`${threadSummary(threads)}${unread ? `, ${unread} unread` : ''}. ${open ? 'Hide' : 'Show'} work chats`}
      title={threadSummary(threads)}
      className={`flex h-7 shrink-0 items-center gap-0.5 rounded-full pl-2 pr-1.5 text-[12px] font-semibold tabular-nums focus-visible:ring-2 focus-visible:ring-ring ${hot}`}>
      {unread > 0 ? (unread > 99 ? '99+' : unread) : threads.length}
      <ChevronDown aria-hidden className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  )
}

function Row({ conv, active, meId, name, showName, hideClient, hideKind, nested = false, fold, onOpen, onMenu }: {
  conv: ChatConversation; active: boolean; meId: string; name: string
  showName: (name?: string | null, cqid?: string | null) => string
  /** Grouped by client already — do not repeat the client on each row. */
  hideClient: boolean
  /** Grouped by type already — the heading says what each row is; a work thread still shows its label. */
  hideKind: boolean
  /** Folded under its client's room: smaller, indented. */
  nested?: boolean
  /** A client room with work threads folded under it: the chip that opens them. */
  fold?: { threads: ChatConversation[]; open: boolean; onToggle: () => void }
  onOpen: (c: ChatConversation) => void
  onMenu: (c: ChatConversation, point: { x: number; y: number }) => void
}) {
  const gestures = useMessageGestures({ onHold: point => onMenu(conv, point) })
  const kind = chatKind(conv)
  const meta = KIND_META[kind]
  const partnerId = kind === 'direct' ? conv.members.find(m => m.employeeId !== meId)?.employeeId ?? null : null
  const muted = conv.notifyLevel === 'none'
  const last = conv.lastMessage
  const who = last && kind !== 'direct' && (last.senderCqid || last.senderName) ? `${showName(last.senderName, last.senderCqid)}: ` : ''
  const unread = conv.unread > 0
  const where = meta.thread && conv.clientName && !hideClient ? conv.clientName : null
  const typists = useTypistsIn(conv.id)
  const mentions = conv.mentionUnread ?? 0
  // Sized like WhatsApp's list: 52px pictures, 17px names, 15px previews.
  return (
    <div className={`flex items-center ${active ? 'bg-primary/10' : ''}`}>
    <button
      {...gestures.handlers}
      onContextMenu={e => { e.preventDefault(); if (!gestures.wasHeld()) onMenu(conv, { x: e.clientX, y: e.clientY }) }}
      onClick={() => { if (!gestures.wasHeld()) onOpen(conv) }}
      aria-current={active ? 'page' : undefined}
      className={`relative flex min-w-0 flex-1 select-none items-center ${nested ? 'gap-3 pt-2 pl-3' : 'gap-3.5 pt-2.5 pl-4'} pr-1 text-left [-webkit-touch-callout:none] active:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}>
      {unread && !muted && <span aria-hidden className="absolute left-0 top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-primary" />}
      <span className={`${nested ? 'mb-2' : 'mb-2.5'} shrink-0`}><KindTile kind={kind} name={name} isPrivate={conv.isPrivate} partnerId={partnerId} size={nested ? 'md' : 'lg'} imageUrl={roomPicture(kind, conv.clientLogoUrl)} /></span>
      <span className="min-w-0 flex-1 border-b border-border/50 pb-3">
        <span className="flex items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate font-semibold ${nested ? 'text-[15px] leading-5' : 'text-[17px] leading-6'}`}>{name}</span>
          {conv.urgentUnread && <span className="shrink-0 self-center rounded bg-red-500 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-white">Urgent</span>}
          {last && <span className={`shrink-0 text-[13px] tabular-nums ${unread && !muted ? 'font-semibold text-primary' : 'text-muted-foreground'}`}>{when(last.createdAt)}</span>}
        </span>
        <span className="mt-1 flex min-h-[22px] items-center gap-1.5">
          {kind !== 'direct' && (!hideKind || meta.thread) && <KindTag kind={kind} />}
          {where && <span className="max-w-[40%] shrink-0 truncate text-[14px] text-muted-foreground">{where} ·</span>}
          <span className={`min-w-0 flex-1 truncate text-[15px] leading-[22px] ${unread ? 'text-foreground/80' : 'text-muted-foreground'}`}>
            {typists.length > 0
              ? <span className="font-medium text-primary">{kind === 'direct' ? 'typing…' : typingLabel(typists.map(t => showName(null, t)))}</span>
              : conv.hasDraft ? <span className="font-medium text-primary">Draft</span> : !conv.isMember ? 'Tap to join' : last ? `${who}${last.body}` : conv.topic || 'No messages yet'}
          </span>
          {conv.pinned && <Pin className="h-4 w-4 shrink-0 fill-current text-muted-foreground" aria-label="Pinned" />}
          {muted && <BellOff className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="Muted" />}
          {mentions > 0 && (
            <span aria-label={`${mentions} unread mention${mentions === 1 ? '' : 's'}`} title="You were mentioned"
              className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-amber-500 text-white">
              <AtSign aria-hidden="true" strokeWidth={2.75} className="h-3.5 w-3.5" />
            </span>
          )}
          {unread && (
            <span className={`inline-flex h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-full px-1.5 text-[12px] font-semibold ${muted ? 'bg-muted-foreground/40 text-background' : 'bg-primary text-primary-foreground'}`}>
              {conv.unread > 99 ? '99+' : conv.unread}
            </span>
          )}
        </span>
      </span>
    </button>
    {fold && <FoldChip threads={fold.threads} open={fold.open} onToggle={fold.onToggle} />}
    <button onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onMenu(conv, { x: r.left, y: r.bottom + 4 }) }}
      aria-label={`Actions for ${name}`} aria-haspopup="menu" className="mr-1 flex h-10 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"><MoreHorizontal className="h-4 w-4" /></button>
    </div>
  )
}
