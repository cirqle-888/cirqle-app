'use client'

/**
 * FloatingCommsWidget — an app-wide chat + alerts popup.
 *
 * A launcher button (bottom-right) with a combined unread badge (chat + bell
 * notifications). Opens a compact panel with two tabs:
 *   • Chat   — conversation list → tap into a lightweight thread + composer.
 *   • Alerts — the notification feed (mark-read, click-through).
 *
 * Runs everywhere in the dashboard (so it's available in the Cirqle Desktop
 * app too, which loads this same web app). Realtime is always live while
 * mounted — new messages/notifications bump the badge and slide in a toast
 * even when the panel is closed, which also removes the old 30s/60s poll lag
 * for anything shown here.
 *
 * Full chat features (threads, reactions, voice, files, search) stay on the
 * dedicated /dashboard/chat page; this is the quick "peek + reply" surface.
 */

import { claimDelivery, deliveredSince, deliveryJitterMs, needsDeliveryCatchUp, noteDeliveredAll } from '@/lib/chat/deliver-once'
import { mergeLatestPage, settleMessage, PENDING_PREFIX } from '@/lib/chat/merge-messages'
import { sendWithRetry } from '@/lib/chat/send-retry'
import { roomTitle } from '@/lib/chat/room-name'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import { SendIcon } from '@/components/chat/send-icon'
import { publishChatUnread } from '@/lib/chat/unread-store'
import { usePrivateChats, withoutHidden, isChatHiddenNow } from '@/lib/chat/private-chats'
import { mentionsMe } from '@/lib/chat/mentions'
import { MessageCircle, Bell, X, ArrowLeft, Hash, Lock, ChevronRight, ChevronLeft, Pin, PinOff } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useVisibleInterval } from '@/lib/hooks/use-visible-interval'
import { usePermissions } from '@/contexts/permission-context'
import { displayEmployee } from '@/lib/utils/employee-display'
import { EmployeePresenceDot, PresenceNote } from '@/components/ui/presence-dot'
import { usePresence } from '@/contexts/presence-context'
import { installChimeUnlock, isRinging, playAlert, stopRinging } from '@/lib/notifications/chime'
import { InAppBanner } from '@/components/comms/in-app-banner'
import { mergeBanner, shouldAnnounce, type Banner, type NewBanner } from '@/lib/comms/banner'
import { useBackClose } from '@/lib/mobile/back-stack'
import { isAlertKind, messageAlertKind, notificationAlertKind, type AlertKind } from '@/lib/notifications/alert-kinds'
import {
  listConversations, getMessages, sendMessage, markRead,
  type ChatConversation, type ChatMessage, markDelivered
} from '@/app/(dashboard)/dashboard/chat/actions'
import {
  markNotificationRead, markAllNotificationsRead,
  type NotificationRow,
} from '@/app/api/notifications/actions'
import { fetchSharedNotifications } from '@/lib/notifications/shared-fetch'
import { notificationMetrics } from '@/lib/notifications/digest'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'

type Tab = 'chat' | 'alerts'

/** True inside the Cirqle Desktop (Electron) shell, where the app-wide
 *  DesktopNotifier owns native notifications — the web Notification here
 *  would double-alert. The in-app chime still plays (it IS the desktop
 *  sound: the native banner is silent so audio never depends on OS
 *  notification permission). */
function inDesktopShell(): boolean {
  if (typeof window === 'undefined') return false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return typeof (window as any).__CIRQLE_DESKTOP__?.notify === 'function'
}

/** True while the user is actively reading conversation `convId` on the full
 *  chat page (it publishes `__cirqleActiveConv`) — no toast/chime for a
 *  message they're literally looking at. */
function isActivelyViewing(convId: string): boolean {
  if (typeof document === 'undefined') return false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const active = (window as any).__cirqleActiveConv as string | null | undefined
  return active === convId && document.visibilityState === 'visible'
}

function timeLabel(iso: string): string {
  const d = new Date(iso)
  const now = Date.now()
  const diff = now - d.getTime()
  if (diff < 60_000) return 'now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

function previewOf(kind: string, body: string): string {
  if (kind === 'voice') return '🎤 Voice message'
  if (kind === 'file') return '📎 File'
  if (kind === 'approval') return '🟡 Approval request'
  return body || ''
}

interface ClientGroup {
  clientId: string
  name: string
  /** The client's own channel, when it has one. */
  channel: ChatConversation | null
  /** Its task / request / plan / campaign discussions. */
  threads: ChatConversation[]
  unreadTotal: number
  /** Newest activity across the channel and every thread — for the row preview. */
  lastAt: string | null
}

/**
 * Same shape as the /dashboard/chat sidebar: channels and departments, then one
 * row per CLIENT holding that client's discussions, then DMs. The widget used
 * to render one flat recency-ordered pile, so a plan thread, a request thread
 * and a DM sat side by side with no clue which client they belonged to.
 */
function buildNav(convs: ChatConversation[]) {
  const isChannelish = (c: ChatConversation) => c.type === 'channel' || c.type === 'group'
  const clientChannels = convs.filter(c => isChannelish(c) && c.category === 'client')
  const discussions = convs.filter(c => c.category === 'discussion')

  const groups = new Map<string, ClientGroup>()
  const groupFor = (clientId: string, name: string): ClientGroup => {
    let g = groups.get(clientId)
    if (!g) { g = { clientId, name, channel: null, threads: [], unreadTotal: 0, lastAt: null }; groups.set(clientId, g) }
    if (name && g.name === 'Client') g.name = name
    return g
  }
  const touch = (g: ClientGroup, c: ChatConversation) => {
    g.unreadTotal += c.unread
    const at = c.lastMessage?.createdAt ?? null
    if (at && (!g.lastAt || at > g.lastAt)) g.lastAt = at
  }

  for (const ch of clientChannels) {
    if (!ch.clientId) continue
    const g = groupFor(ch.clientId, ch.clientName ?? ch.name ?? 'Client')
    g.channel = ch
    touch(g, ch)
  }
  for (const d of discussions) {
    // A room of type 'client' IS the client's channel, not a thread under it.
    if (d.type === 'client') {
      if (!d.clientId) continue
      const g = groupFor(d.clientId, d.clientName ?? d.name ?? 'Client')
      g.channel ??= d
      touch(g, d)
      continue
    }
    if (!d.clientId) continue
    const g = groupFor(d.clientId, d.clientName ?? 'Client')
    g.threads.push(d)
    touch(g, d)
  }

  const grouped = new Set(
    [...groups.values()].flatMap(g => [g.channel?.id, ...g.threads.map(t => t.id)]).filter(Boolean) as string[],
  )
  return {
    channels: convs.filter(c => isChannelish(c) && (c.category ?? 'general') === 'general'),
    departments: convs.filter(c => isChannelish(c) && c.category === 'department'),
    clientGroups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)),
    // A client channel with no clientId can't be grouped — keep it reachable.
    looseClientChannels: clientChannels.filter(c => !c.clientId),
    // A discussion with no client at all would otherwise be unreachable.
    otherDiscussions: discussions.filter(c => !grouped.has(c.id)),
    dms: convs.filter(c => c.type === 'dm'),
  }
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-3 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/60">
      {children}
    </p>
  )
}

export function FloatingCommsWidget() {
  const { user, revealNames } = usePermissions()
  const { presenceOf } = usePresence()
  const employeeId = user.employeeId
  const router = useRouter()

  const mask = useCallback(
    (name?: string | null, cqid?: string | null) =>
      displayEmployee({ name: name ?? '', cqid: cqid ?? '' }, { revealNames, canReveal: true }),
    [revealNames],
  )
  // DM titles arrive as "CQID||Name" — split then mask per privacy rules.
  const convTitle = useCallback((c: ChatConversation): string => {
    if (c.type === 'dm' && c.name?.includes('||')) {
      const [cqid, name] = c.name.split('||')
      return mask(name, cqid)
    }
    if (c.customName) return c.customName
    // A DM is titled with the other person's CQID: their name instead when an admin lets me see it.
    if (c.type === 'dm') {
      const other = c.members.find(m => m.employeeId !== employeeId)
      if (other?.cqid) return mask(null, other.cqid)
    }
    return c.type === 'dm' ? (c.name ?? 'Conversation') : (roomTitle(c.name) || 'Conversation')
  }, [mask, employeeId])

  // Read by handlers that are set up once and must still see the latest of these.
  const convTitleRef = useRef(convTitle)
  useEffect(() => { convTitleRef.current = convTitle }, [convTitle])
  const openConversationRef = useRef<(convId: string) => unknown>(() => {})

  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('chat')
  const [convs, setConvs] = useState<ChatConversation[]>([])
  const [notifs, setNotifs] = useState<NotificationRow[]>([])
  const [notifUnread, setNotifUnread] = useState(0)
  const [activeId, setActiveId] = useState<string | null>(null)
  /** Drilled into one client's rooms. Survives opening a thread, so the thread's
   *  back button returns to the client instead of the top of the list. */
  const [clientId, setClientId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [loadingThread, setLoadingThread] = useState(false)
  const [, startTransition] = useTransition()
  /** The one in-app banner. A ringing reminder stays until tapped; the rest leave by themselves. */
  const [toast, setToast] = useState<Banner | null>(null)

  // ── Getting out of the way ─────────────────────────────────────────────────
  // The launcher is fixed over the bottom-right corner, and nothing beneath it
  // reserves that space — so whatever lands there (a Save button, the last row
  // of a table, a day cell) is unclickable. Two escapes, because the annoyance
  // comes in two forms:
  //
  //   scrolling  it slides away while the page moves and returns when you
  //              stop, so reaching something under it is just a nudge of the
  //              wheel rather than a fight.
  //   parked     a deliberate collapse to a slim edge tab, remembered, for
  //              people who want the corner back permanently.
  const onChatPage = (usePathname() ?? '').startsWith('/dashboard/chat')
  /** Kept in step by the effect that refreshes the list on leaving the chat page. */
  const onChatPageRef = useRef(onChatPage)
  /**
   * Raise the banner, if this is a moment for one (see lib/comms/banner):
   * not while the app is out of sight, and not for a plain message when the
   * chat list that just moved it to the top is already on screen.
   */
  const announce = useCallback((next: NewBanner) => {
    if (typeof document === 'undefined') return
    const phone = window.innerWidth < 768
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chatOpen = !!(window as any).__cirqleActiveConv
    const listOnScreen = next.key.startsWith('chat:') && onChatPageRef.current && (!phone || !chatOpen)
    if (!shouldAnnounce({ kind: next.kind, sticky: next.sticky, pageVisible: document.visibilityState === 'visible', listOnScreen })) return
    setToast(prev => mergeBanner(prev, next))
  }, [])
  /**
   * Go to a chat from its banner. On the chat page that page opens it; on a
   * phone the chat page is the place for it (the small panel would sit over
   * whatever is on screen); on a computer the panel opens beside the work.
   */
  const goToChat = useCallback((convId: string) => {
    if (onChatPageRef.current || window.innerWidth < 768) { router.push(`/dashboard/chat?c=${convId}`); return }
    setOpen(true); setTab('chat'); void openConversationRef.current(convId)
  }, [router])
  // The phone's Back button closes the panel before it leaves the page.
  useBackClose(open, () => setOpen(false))
  const [parked, setParked] = useState(false)
  const [scrolling, setScrolling] = useState(false)
  useEffect(() => {
    try {
      setParked(localStorage.getItem('comms.parked') === '1')
    } catch { /* private mode — stays visible */ }
  }, [])
  useEffect(() => {
    // Capture phase: the app scrolls inner containers, not window, so a
    // listener bound to window alone would never fire.
    let t: ReturnType<typeof setTimeout>
    const onScroll = () => {
      setScrolling(true)
      clearTimeout(t)
      t = setTimeout(() => setScrolling(false), 700)
    }
    window.addEventListener('scroll', onScroll, true)
    return () => { window.removeEventListener('scroll', onScroll, true); clearTimeout(t) }
  }, [])
  function togglePark() {
    setParked(v => {
      const next = !v
      try { localStorage.setItem('comms.parked', next ? '1' : '0') } catch { /* ignore */ }
      return next
    })
  }
  // Never hide it while the panel is open — that would strand the only way to
  // close the thing the user is actively reading.
  const tucked = !open && (parked || scrolling)

  // ── Dismissing the panel ───────────────────────────────────────────────────
  // Clicking away closes it, which is what every popover in the app already
  // does and what people try first. Pinning opts out — while reading a thread
  // and working in the page at the same time, a panel that vanishes on the
  // first click elsewhere is worse than one you have to close by hand.
  const panelRef = useRef<HTMLDivElement>(null)
  useScrollGuard(panelRef, open)
  const [pinned, setPinned] = useState(false)
  useEffect(() => {
    try { setPinned(localStorage.getItem('comms.pinned') === '1') } catch { /* ignore */ }
  }, [])
  function togglePin() {
    setPinned(v => {
      const next = !v
      try { localStorage.setItem('comms.pinned', next ? '1' : '0') } catch { /* ignore */ }
      return next
    })
  }
  useEffect(() => {
    if (!open || pinned) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null
      if (!t) return
      // The launcher counts as inside: its own onClick toggles, and closing on
      // mousedown here would fight that into a no-op.
      if (panelRef.current?.contains(t)) return
      if ((t as Element).closest?.('[data-chat-launcher]')) return
      // A modal opened FROM the panel lives elsewhere in the DOM; closing the
      // panel out from under it would be jarring.
      if ((t as Element).closest?.('[data-modal-overlay]')) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, pinned])

  const activeIdRef = useRef<string | null>(null)
  const openRef = useRef(false)
  const convsRef = useRef<ChatConversation[]>([])
  /** The list has come in at least once: until then its empty badge would mean nothing. */
  const loadedConvs = useRef(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  useEffect(() => { activeIdRef.current = activeId }, [activeId])
  useEffect(() => { openRef.current = open }, [open])
  useEffect(() => { convsRef.current = convs }, [convs])
  // The desktop app's notifier (components/desktop/desktop-notifier) has no chat
  // list of its own: it reads each chat's mute setting from here.
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).__cirqleChatNotify = new Map(convs.map(c => [c.id, c.notifyLevel]))
  }, [convs])

  // Private chats drop out of this list, its badge and its alerts while hidden for screen sharing.
  const { ids: privateIds, hiding: hidingPrivate } = usePrivateChats()
  const shownConvs = useMemo(() => withoutHidden(convs, { ids: privateIds, hiding: hidingPrivate }), [convs, privateIds, hidingPrivate])
  const chatUnread = useMemo(() => shownConvs.reduce((s, c) => s + (c.unread || 0), 0), [shownConvs])
  // The Chat tab, the rail and the app icon read their badges from here. On
  // the chat page that page publishes instead, from its own, fresher list.
  useEffect(() => { if (!onChatPage && loadedConvs.current) publishChatUnread(shownConvs) }, [shownConvs, onChatPage])
  const totalBadge = chatUnread + notifUnread

  // ── Initial + light background refresh of the lists ──────────────────────────
  const refreshConvs = useCallback(async () => {
    const res = await listConversations()
    if (res.ok) loadedConvs.current = true
    if (res.ok) setConvs(res.data.filter(c => c.isMember).sort(
      (a, b) => (b.lastMessage?.createdAt ?? '').localeCompare(a.lastMessage?.createdAt ?? '')))
  }, [])
  const refreshNotifs = useCallback(async () => {
    // Shared with NotificationBell — see lib/notifications/shared-fetch. The
    // shared call fetches 30; slice back to the 20 this widget has always
    // shown so the list is unchanged.
    //
    // The badge counts ACTIONABLE unread only, the same rule the bell uses —
    // two badges on one screen disagreeing about how many notifications there
    // are is worse than either number on its own. Snoozes are not applied
    // here: they are per-group and this widget does not group.
    const res = await fetchSharedNotifications()
    if (res.ok && res.data) {
      const rows = res.data.rows.slice(0, 20)
      setNotifs(rows)
      setNotifUnread(notificationMetrics(rows).actionableUnread)
    }
  }, [])

  const openConversation = useCallback(async (convId: string) => {
    // Anchor the back button: a room that belongs to a client returns to that
    // client, anything else returns to the top of the list. This also keeps a
    // toast-opened thread from backing into an unrelated client.
    const conv = convsRef.current.find(c => c.id === convId)
    setClientId(conv?.clientId ?? null)
    setActiveId(convId)
    setLoadingThread(true)
    setMessages([])
    // Opening also marks the chat read, in the same request.
    const res = await getMessages(convId, null, { opening: true })
    // Another chat was opened while this one was loading: its answer is not for this pane.
    if (activeIdRef.current !== convId) return
    setLoadingThread(false)
    // Oldest first, as the server sends it (it was being turned upside down
    // here), with anything that arrived live or is still sending kept.
    if (res.ok) setMessages(prev => mergeLatestPage(prev.filter(m => m.conversationId === convId), res.data.messages))
    setConvs(prev => prev.map(c => c.id === convId ? { ...c, unread: 0, mentionUnread: 0 } : c))
  }, [])
  useEffect(() => { openConversationRef.current = openConversation }, [openConversation])

  // EGRESS: this widget is mounted by the dashboard layout, so this poll ran on
  // EVERY page for EVERY user — and listConversations() is an N+1 (two queries
  // per conversation, and entity rooms are created per task/request/client, so
  // the count only grows). At 120s in every open-but-ignored tab it was the
  // app's idle floor. Realtime already delivers live messages; this is only a
  // reconnect safety net, so it now pauses while the tab is hidden, catches up
  // once on focus, and ticks at 300s instead of 120s while visible.
  //
  // On the chat page itself the list is not asked for at all: the page arrives
  // with it and keeps it live, this widget is hidden there, and a browser
  // answers a page's requests one at a time — so this one made the first chat
  // opened wait behind it. It catches up on leaving the chat page, or if the
  // panel is opened there with nothing in it.
  useEffect(() => {
    const was = onChatPageRef.current
    onChatPageRef.current = onChatPage
    if (was && !onChatPage) void refreshConvs()
  }, [onChatPage, refreshConvs])
  useEffect(() => {
    if (open && onChatPageRef.current && convsRef.current.length === 0) void refreshConvs()
  }, [open, refreshConvs])
  useVisibleInterval(() => { if (!onChatPageRef.current) void refreshConvs(); void refreshNotifs() }, 300_000)

  // Unlock the chime's AudioContext on the first user gesture. Nothing else
  // rides on that gesture: the browser's notification permission used to be
  // requested here, on the first click anywhere, which put a system prompt in
  // front of people who had asked for nothing. It is asked only from the
  // notification switch now (PushToggle), where the person chose it.
  useEffect(() => {
    const cleanupChime = installChimeUnlock()
    // Any tap or key silences a ringing reminder; its toast stays until dismissed.
    const quiet = () => { if (isRinging()) stopRinging() }
    window.addEventListener('pointerdown', quiet, { passive: true })
    window.addEventListener('keydown', quiet)
    return () => { cleanupChime(); window.removeEventListener('pointerdown', quiet); window.removeEventListener('keydown', quiet) }
  }, [])

  // System notification for a message/alert the user isn't looking at —
  // browser only (desktop has native ones), and only when this tab isn't the
  // thing they're focused on. Tag dedupes against the Web Push notification
  // for the same conversation/alert, so a device with push enabled shows one
  // banner, not two.
  const systemNotify = useCallback((title: string, body: string, tag: string, onClick: () => void) => {
    if (inDesktopShell()) return
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    if (document.visibilityState === 'visible' && document.hasFocus()) return
    try {
      const n = new Notification(title, { body, tag })
      n.onclick = () => { window.focus(); onClick(); n.close() }
    } catch { /* unsupported */ }
  }, [])

  // Desktop toolbar bell click → open this widget on the Alerts tab, no
  // matter which page is currently showing.
  useEffect(() => {
    const onOpenNotifications = () => { setOpen(true); setTab('alerts') }
    // Header chat button → toggle this widget on the Chat tab. Same surface,
    // just a second way in for people who never look at the corner launcher.
    const onToggleChat = () => {
      setTab('chat')
      setOpen(o => !o)
    }
    window.addEventListener('cirqle:openNotifications', onOpenNotifications)
    window.addEventListener('cirqle:toggleChat', onToggleChat)
    return () => {
      window.removeEventListener('cirqle:openNotifications', onOpenNotifications)
      window.removeEventListener('cirqle:toggleChat', onToggleChat)
    }
  }, [])

  // Each chat's notification setting, readable from the realtime handler below.
  const notifyLevelRef = useRef(new Map<string, string>())
  useEffect(() => { notifyLevelRef.current = new Map(convs.map(c => [c.id, c.notifyLevel])) }, [convs])

  // ── Delivered receipts ──
  // This widget is mounted on every dashboard page, so it is where "my app has
  // the message" is known. Mark deliveries when the app opens, when it comes
  // back to the foreground, and (batched) whenever a message arrives live.
  // conversation → when its newest message arrived in this tab
  const deliverQueue = useRef(new Map<string, number>())
  const deliverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deliverSoon = useCallback((convId: string) => {
    deliverQueue.current.set(convId, Date.now())
    if (deliverTimer.current) return
    deliverTimer.current = setTimeout(() => {
      const heard = [...deliverQueue.current]
      deliverQueue.current.clear()
      deliverTimer.current = null
      // One tab reports for all of them (lib/chat/deliver-once).
      for (const [id, at] of heard) if (claimDelivery(id, at)) void markDelivered(id).catch(() => {})
    }, 1200 + deliveryJitterMs())
  }, [])
  useEffect(() => {
    if (!employeeId) return
    // All chats at once. The server reads only what is newer than the last
    // time this succeeded (lib/chat/deliver-once), which is usually nothing.
    const deliverAll = () => {
      const startedAt = Date.now()
      const since = deliveredSince(employeeId, startedAt)
      void markDelivered(undefined, since)
        .then(res => { if (res.ok) noteDeliveredAll(employeeId, startedAt, since) })
        .catch(() => {})
    }
    deliverAll()
    let hiddenAt = 0
    const onVisible = () => {
      if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return }
      // A glance at another window: the live connection never dropped, and
      // each message was reported as it arrived. Only a real absence asks.
      if (hiddenAt && !needsDeliveryCatchUp(Date.now() - hiddenAt)) return
      deliverAll()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      if (deliverTimer.current) clearTimeout(deliverTimer.current)
    }
  }, [employeeId])

  // ── Realtime: messages (RLS-scoped to my conversations) + my notifications ──
  useEffect(() => {
    if (!employeeId) return
    const supabase = createClient()
    // Unique per mount — a static topic name gets reused (returns the same,
    // already-subscribed channel) if the previous mount's async removeChannel
    // hasn't finished yet, which throws under React Strict Mode's dev
    // double-effect remount.
    const channel = supabase
      .channel(`comms-widget-${crypto.randomUUID()}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages' },
        (payload) => {
          const row = payload.new as Record<string, unknown>
          const convId = String(row.conversation_id ?? '')
          if (!convId || row.parent_id || row.deleted_at) return
          const mine = row.sender_id === employeeId
          if (!mine) deliverSoon(convId)
          const kind = String(row.kind ?? 'text')
          const body = String(row.body ?? '')

          // If this conversation's thread is open in the widget, append it live.
          if (openRef.current && activeIdRef.current === convId) {
            setMessages(prev => prev.some(m => m.id === row.id || m.id === PENDING_PREFIX + String(row.id)) ? prev : [...prev, {
              id: String(row.id), conversationId: convId,
              senderId: (row.sender_id as string | null) ?? null,
              senderName: null, senderCqid: null, body, kind,
              createdAt: String(row.created_at), editedAt: null, deletedAt: null,
              parentId: null, metadata: (row.metadata as Record<string, unknown>) ?? {},
              replyCount: 0, reactions: {}, attachments: [], readerIds: [], deliveredIds: [], playedByIds: [],
            }])
            if (!mine) void markRead(convId)
            return
          }
          if (mine) return

          // Otherwise bump that conversation's unread + move it to the top.
          setConvs(prev => {
            const found = prev.find(c => c.id === convId)
            if (!found) { void refreshConvs(); return prev }
            const updated: ChatConversation = {
              ...found, unread: found.unread + 1,
              mentionUnread: (found.mentionUnread ?? 0) + (mentionsMe(row.metadata, employeeId) ? 1 : 0),
              lastMessage: { body: previewOf(kind, body), senderName: null, senderCqid: null, createdAt: String(row.created_at) },
            }
            return [updated, ...prev.filter(c => c.id !== convId)]
          })
          // Reading this conversation on the full chat page right now → the
          // unread bump above is enough; no toast/chime/banner in their face.
          if (isActivelyViewing(convId)) return
          // A private chat while the screen is shared: counted, never announced.
          if (isChatHiddenNow(convId)) return
          // A muted chat makes no sound and shows no banner; "mentions only"
          // speaks up just when I am mentioned. The unread count above still moves.
          const level = notifyLevelRef.current.get(convId) ?? 'all'
          const alertKind = messageAlertKind(row.metadata as Record<string, unknown> | null, employeeId)
          const mentioned = alertKind === 'mention'
          const urgent = alertKind === 'urgent' || alertKind === 'reminder'
          if (!urgent && (level === 'none' || (level === 'mentions' && !mentioned))) return
          const preview = previewOf(kind, body).slice(0, 90)
          // Each kind has its own tone: a mention calls, urgent alarms, a reminder rings.
          playAlert(alertKind)
          const title = alertKind === 'reminder' ? '⏰ Reminder' : alertKind === 'urgent' ? '🚨 Urgent message' : alertKind === 'mention' ? '@ You were mentioned' : 'New message'
          // Both banners are headed by the chat it came from, so they say where to look.
          const from = convsRef.current.find(c => c.id === convId)
          const where = from ? convTitleRef.current(from) : ''
          systemNotify(where ? (alertKind === 'message' ? where : `${title} · ${where}`) : title, preview, `msg:${convId}`,
            () => { setOpen(true); setTab('chat'); void openConversation(convId) })
          // In-app banner when that conversation is not the one on screen.
          announce({
            key: `chat:${convId}`,
            title: alertKind === 'reminder' ? 'Reminder' : where ? (alertKind === 'urgent' ? `Urgent · ${where}` : alertKind === 'mention' ? `Mentioned you · ${where}` : where) : title,
            body: preview,
            kind: alertKind === 'reminder' || alertKind === 'urgent' || alertKind === 'mention' ? alertKind : 'message',
            sticky: alertKind === 'reminder',
            onClick: () => goToChat(convId),
          })
        })
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `employee_id=eq.${employeeId}` },
        (payload) => {
          const row = payload.new as unknown as NotificationRow
          setNotifs(prev => prev.some(n => n.id === row.id) ? prev : [row, ...prev].slice(0, 20))
          setNotifUnread(n => n + 1)
          playAlert(notificationAlertKind(row.type))
          systemNotify(row.title || '🔔 Notification', (row.message ?? '').slice(0, 120),
            `notif:${(row as { source_key?: string | null }).source_key ?? row.id}`,
            () => { setOpen(true); setTab('alerts'); if (row.link) router.push(row.link) })
          announce({
            key: 'notifications',
            title: row.title || 'Notification',
            body: (row.message ?? '').slice(0, 90),
            // With a page to go to, go there; the small panel is for the ones without.
            onClick: () => { if (row.link) router.push(row.link); else { setOpen(true); setTab('alerts') } },
          })
        })
      .subscribe()
    return () => { void supabase.removeChannel(channel) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId])

  // Relay the combined unread count to the Cirqle Desktop shell so it can show
  // a native top-bar + dock badge (no-op in a normal browser).
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b = (window as any).__CIRQLE_DESKTOP__
    if (b && typeof b.setBadge === 'function') b.setBadge(totalBadge)
  }, [totalBadge])

  // The push service worker tells open tabs about every push it shows, so the
  // tone for that kind plays (a reminder rings) even if the live connection
  // has dropped. The per-kind throttle in playAlert keeps this from doubling
  // the realtime handler above.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; kind?: string; title?: string; body?: string; url?: string } | null
      if (!d || d.type !== 'cirqle:push') return
      const kind: AlertKind = isAlertKind(d.kind) ? d.kind : 'message'
      playAlert(kind)
      if (kind === 'reminder' || kind === 'urgent') {
        announce({
          key: `push:${d.url ?? kind}`,
          title: d.title || (kind === 'reminder' ? 'Reminder' : 'Urgent message'),
          body: d.body ?? '',
          kind,
          sticky: kind === 'reminder',
          onClick: () => { if (d.url) router.push(d.url) },
        })
      }
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [router, announce])

  // Scroll thread to bottom when messages change.
  useEffect(() => { bottomRef.current?.scrollIntoView({ block: 'end' }) }, [messages])

  const send = () => {
    const text = draft.trim()
    const convId = activeId
    if (!text || !convId) return
    setDraft('')
    // The id is chosen here: a retry cannot post twice, and the live copy of
    // my own message is known to be this bubble, not a second one.
    const clientId = crypto.randomUUID()
    const tempId = PENDING_PREFIX + clientId
    const optimistic: ChatMessage = {
      id: tempId, conversationId: convId, senderId: employeeId,
      senderName: null, senderCqid: user.cqid, body: text, kind: 'text',
      createdAt: new Date().toISOString(), editedAt: null, deletedAt: null, parentId: null,
      metadata: {}, replyCount: 0, reactions: {}, attachments: [], readerIds: [], deliveredIds: [], playedByIds: [],
    }
    setMessages(prev => [...prev, optimistic])
    void (async () => {
      let sent = false
      try {
        const res = await sendWithRetry(() => sendMessage(convId, text, { clientId }))
        if (res.ok) { sent = true; setMessages(prev => (prev.some(m => m.conversationId === convId) || activeIdRef.current === convId ? settleMessage(prev, res.data) : prev)) }
      } catch { /* no connection: handled below */ }
      if (sent) return
      // Not sent: the bubble goes and the words come back to the box.
      setMessages(prev => prev.filter(m => m.id !== tempId))
      if (activeIdRef.current === convId) setDraft(current => (current.trim() ? current : text))
    })()
  }

  const openNotification = (n: NotificationRow) => {
    if (!n.read) {
      setNotifs(prev => prev.map(x => x.id === n.id ? { ...x, read: true } : x))
      setNotifUnread(c => Math.max(0, c - 1))
      void markNotificationRead(n.id)
    }
    if (n.link) { setOpen(false); router.push(n.link) }
  }

  const activeConv = convs.find(c => c.id === activeId) ?? null
  const nav = useMemo(() => buildNav(shownConvs), [shownConvs])
  // Hiding private chats also closes one that is open here (set while rendering, so it never paints).
  if (hidingPrivate && activeId && privateIds.includes(activeId)) setActiveId(null)
  const activeClient = clientId ? nav.clientGroups.find(g => g.clientId === clientId) ?? null : null

  /** One list row — used for channels, client threads and DMs alike. */
  const convRow = (c: ChatConversation, indented = false) => {
    // DMs carry the other person's dot; a channel has no single presence.
    const partnerId = c.type === 'dm'
      ? c.members.find(m => m.employeeId !== employeeId)?.employeeId ?? null
      : null
    const partner = presenceOf(partnerId)
    return (
    <button key={c.id} onClick={() => openConversation(c.id)}
      className={`flex w-full items-center gap-3 border-b border-border/50 py-2.5 pr-3 text-left hover:bg-muted/50 ${indented ? 'pl-6' : 'pl-3'}`}>
      <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
        {c.type === 'dm' ? convTitle(c).slice(0, 2).toUpperCase()
          : c.isPrivate ? <Lock className="h-4 w-4" /> : <Hash className="h-4 w-4" />}
        <EmployeePresenceDot employeeId={partnerId} size="sm" className="absolute -bottom-0.5 -right-0.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium">{convTitle(c)}</span>
            {partnerId && <PresenceNote presence={partner} max={12} className="shrink-0" />}
          </span>
          {c.lastMessage && <span className="shrink-0 text-[10px] text-muted-foreground">{timeLabel(c.lastMessage.createdAt)}</span>}
        </span>
        {c.lastMessage && <span className="block truncate text-xs text-muted-foreground">{c.lastMessage.body}</span>}
      </span>
      {c.unread > 0 && <span className="shrink-0 rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">{c.unread}</span>}
    </button>
    )
  }

  return (
    <>
      {/* The in-app banner (works even when the panel is closed): the top of
          the screen on a phone, the bottom-right corner on a computer. */}
      {toast && (
        <InAppBanner banner={toast}
          onOpen={() => { stopRinging(); toast.onClick(); setToast(null) }}
          onDismiss={() => { stopRinging(); setToast(null) }} />
      )}

      {/* Launcher */}
      <div
        // data-chat-launcher: globals.css hides this while a modal is open —
        // it shares z-50 with the modal overlay and would otherwise cover the
        // bottom-right of any mobile sheet, i.e. its footer buttons.
        data-chat-launcher
        // On the chat page itself the launcher only gets in the way — it sat on
        // top of the Send button — and the page already is the chat.
        // Above the phone's bottom bar (--bottom-nav-h is 0 on wider screens,
        // so desktop is unchanged). At bottom-5 it sat on the bar and covered
        // its More and Me tabs.
        className={`fixed bottom-[calc(var(--bottom-nav-h,0px)+1.25rem)] right-5 z-50 ${onChatPage && !open ? 'hidden' : 'flex'} items-center gap-1 transition-transform duration-200 ${
          tucked ? 'translate-x-[calc(100%-0.75rem)]' : 'translate-x-0'
        }`}
      >
        {/* Park / unpark. Hidden while the panel is open — the X inside the
            panel is the close action there, and two dismissals side by side
            would be a coin toss. */}
        {!open && (
          <button
            onClick={togglePark}
            aria-label={parked ? 'Show chat button' : 'Move chat button out of the way'}
            title={parked ? 'Show chat & alerts' : 'Tuck out of the way'}
            className="flex h-6 w-6 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow hover:text-foreground"
          >
            {parked ? <ChevronLeft className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>
        )}
        <button
          onClick={() => { if (parked) togglePark(); else setOpen(o => !o) }}
          aria-label="Chat & alerts"
          className="relative flex h-12 w-12 items-center justify-center rounded-full bg-foreground text-background shadow-lg transition-transform hover:scale-105"
        >
          {open ? <X className="h-5 w-5" /> : <MessageCircle className="h-5 w-5" />}
          {!open && totalBadge > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
              {totalBadge > 99 ? '99+' : totalBadge}
            </span>
          )}
        </button>
      </div>

      {/* Panel */}
      {open && (
        <div ref={panelRef} className="fixed bottom-[calc(var(--bottom-nav-h,0px)+5rem)] right-5 z-50 flex h-[540px] max-h-[calc(100dvh_-_var(--bottom-nav-h,0px)_-_6rem)] w-[360px] max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl">
          {/* Tabs */}
          <div className="flex items-center border-b border-border">
            <button onClick={() => { setTab('chat'); setActiveId(null); setClientId(null) }}
              className={`flex flex-1 items-center justify-center gap-1.5 py-2.5 text-sm font-medium ${tab === 'chat' ? 'border-b-2 border-foreground text-foreground' : 'text-muted-foreground'}`}>
              <MessageCircle className="h-4 w-4" /> Chat
              {chatUnread > 0 && <span className="rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">{chatUnread}</span>}
            </button>
            <button onClick={() => setTab('alerts')}
              className={`flex flex-1 items-center justify-center gap-1.5 py-2.5 text-sm font-medium ${tab === 'alerts' ? 'border-b-2 border-foreground text-foreground' : 'text-muted-foreground'}`}>
              <Bell className="h-4 w-4" /> Alerts
              {notifUnread > 0 && <span className="rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">{notifUnread}</span>}
            </button>
            <button
              onClick={togglePin}
              aria-pressed={pinned}
              title={pinned ? 'Unpin — close when you click away' : 'Keep open while you work'}
              className={`px-2.5 py-2.5 transition-colors ${pinned ? 'text-foreground' : 'text-muted-foreground/50 hover:text-foreground'}`}
            >
              {pinned ? <Pin className="h-4 w-4" /> : <PinOff className="h-4 w-4" />}
            </button>
          </div>

          {/* ── Chat: top level — channels, clients, DMs ── */}
          {tab === 'chat' && !activeId && !activeClient && (
            <div className="flex-1 overflow-y-auto pb-2">
              {shownConvs.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No conversations yet.</p>}

              {nav.channels.length > 0 && <SectionLabel>Channels</SectionLabel>}
              {nav.channels.map(c => convRow(c))}

              {nav.departments.length > 0 && <SectionLabel>Departments</SectionLabel>}
              {nav.departments.map(c => convRow(c))}

              {(nav.clientGroups.length > 0 || nav.looseClientChannels.length > 0) && <SectionLabel>Clients</SectionLabel>}
              {nav.clientGroups.map(g => {
                const rooms = g.threads.length + (g.channel ? 1 : 0)
                return (
                  <button key={g.clientId} onClick={() => setClientId(g.clientId)}
                    className="flex w-full items-center gap-3 border-b border-border/50 px-3 py-2.5 text-left hover:bg-muted/50">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted">
                      <Hash className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium">{g.name}</span>
                        {g.lastAt && <span className="shrink-0 text-[10px] text-muted-foreground">{timeLabel(g.lastAt)}</span>}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {rooms} {rooms === 1 ? 'conversation' : 'conversations'}
                      </span>
                    </span>
                    {g.unreadTotal > 0 && <span className="shrink-0 rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">{g.unreadTotal}</span>}
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                  </button>
                )
              })}
              {nav.looseClientChannels.map(c => convRow(c))}

              {nav.otherDiscussions.length > 0 && <SectionLabel>Other discussions</SectionLabel>}
              {nav.otherDiscussions.map(c => convRow(c))}

              {nav.dms.length > 0 && <SectionLabel>Direct messages</SectionLabel>}
              {nav.dms.map(c => convRow(c))}
            </div>
          )}

          {/* ── Chat: one client's rooms ── */}
          {tab === 'chat' && !activeId && activeClient && (
            <>
              <div className="flex items-center gap-2 border-b border-border px-2 py-2">
                <button onClick={() => setClientId(null)} aria-label="Back to conversations"
                  className="rounded p-1 text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /></button>
                <span className="truncate text-sm font-semibold">{activeClient.name}</span>
              </div>
              <div className="flex-1 overflow-y-auto pb-2">
                {activeClient.channel && (
                  <>
                    <SectionLabel>Channel</SectionLabel>
                    {convRow(activeClient.channel)}
                  </>
                )}
                {activeClient.threads.length > 0 && (
                  <>
                    <SectionLabel>Discussions</SectionLabel>
                    {activeClient.threads.map(c => convRow(c, true))}
                  </>
                )}
                {!activeClient.channel && activeClient.threads.length === 0 && (
                  <p className="p-6 text-center text-sm text-muted-foreground">Nothing here yet.</p>
                )}
              </div>
            </>
          )}

          {/* ── Chat thread ── */}
          {tab === 'chat' && activeId && (
            <>
              <div className="flex items-center gap-2 border-b border-border px-2 py-2">
                <button onClick={() => setActiveId(null)} className="rounded p-1 text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /></button>
                <span className="truncate text-sm font-semibold">{activeConv ? convTitle(activeConv) : 'Conversation'}</span>
                <button onClick={() => { setOpen(false); router.push(`/dashboard/chat?c=${activeId}`) }}
                  className="ml-auto text-[11px] text-muted-foreground hover:text-foreground">Open full ↗</button>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {loadingThread && <p className="text-center text-xs text-muted-foreground">Loading…</p>}
                {messages.map(m => {
                  const mine = m.senderId === employeeId
                  return (
                    <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[80%] rounded-2xl px-3 py-1.5 text-sm ${mine ? 'bg-foreground text-background' : 'bg-muted'}`}>
                        {!mine && <p className="mb-0.5 text-[10px] font-medium opacity-70">{mask(m.senderName, m.senderCqid)}</p>}
                        <p className="whitespace-pre-wrap break-words">{previewOf(m.kind, m.body)}</p>
                        <p className={`mt-0.5 text-[9px] ${mine ? 'text-background/60' : 'text-muted-foreground'}`}>{timeLabel(m.createdAt)}{m.editedAt ? ' · edited' : ''}</p>
                      </div>
                    </div>
                  )
                })}
                <div ref={bottomRef} />
              </div>
              <div className="flex items-end gap-2 border-t border-border p-2">
                <textarea
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
                  rows={1} placeholder="Message…"
                  className="max-h-24 flex-1 resize-none rounded-lg border border-border bg-transparent px-3 py-2 text-sm outline-none focus:border-foreground/30"
                />
                <button onClick={send} disabled={!draft.trim()}
                  className="rounded-lg bg-foreground p-2 text-background disabled:opacity-30" aria-label="Send">
                  <SendIcon className="h-4 w-4" />
                </button>
              </div>
            </>
          )}

          {/* ── Alerts tab ── */}
          {tab === 'alerts' && (
            <div className="flex-1 overflow-y-auto">
              <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">{notifUnread} unread</span>
                {notifUnread > 0 && (
                  <button onClick={() => { setNotifs(prev => prev.map(n => ({ ...n, read: true }))); setNotifUnread(0); void markAllNotificationsRead() }}
                    className="text-[11px] text-violet-500 hover:underline">Mark all read</button>
                )}
              </div>
              {notifs.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No notifications.</p>}
              {notifs.map(n => (
                <button key={n.id} onClick={() => openNotification(n)}
                  className={`flex w-full items-start gap-2 border-b border-border/50 px-3 py-2.5 text-left hover:bg-muted/50 ${n.read ? '' : 'bg-violet-500/5'}`}>
                  {!n.read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-violet-500" />}
                  <span className={`min-w-0 flex-1 ${n.read ? 'pl-4' : ''}`}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{n.title}</span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">{timeLabel(n.created_at)}</span>
                    </span>
                    {n.message && <span className="block truncate text-xs text-muted-foreground">{n.message}</span>}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  )
}
