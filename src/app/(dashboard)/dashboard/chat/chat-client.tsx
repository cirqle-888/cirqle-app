'use client'

/**
 * ChatClient — team chat (Cirqle Connect, Phase 1 + 2).
 *
 * Panes: conversation list ⇄ thread ⇄ (optional) reply-thread panel.
 * Live: ONE Supabase Realtime subscription on `messages` for the open
 * conversation (RLS-authorized, migration 015); list polls every 30s.
 *
 * Phase 2: @mention autocomplete + bell notifications, reply threads,
 * emoji reactions, file attachments (signed-URL upload), message search,
 * ?c=<id> deep links (used by mention notifications).
 */

import { WorkCardBar } from '@/components/chat/work-card'
import { CLEAR_UNDO_DAYS, canUndoClear, clearUndoUntil } from '@/lib/chat/clear-chat'
import { useDragHidesKeyboard } from '@/lib/ui/use-drag-hides-keyboard'
import { roomTitle } from '@/lib/chat/room-name'
import { toWireMentions, hasMention } from '@/lib/chat/mention-labels'
import { guarded, OFFLINE_ACTION_EVENT } from '@/lib/errors/network'
import { useVisibleInterval } from '@/lib/hooks/use-visible-interval'
import { readChatList, writeChatList } from '@/lib/chat/list-cache'
import { dropChatPage, pageToStore, pruneChatPages, readChatPage, saveChatPage } from '@/lib/chat/message-store'
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Hash, Lock, MessageSquare, Plus, ArrowLeft, Users2,
  Trash2, RefreshCw, X, Paperclip, Search, SmilePlus, Reply, Download, FileText, ClipboardCheck,
  CornerUpLeft, Mic, Check, CheckCheck, Pencil, Pin, Megaphone, Shapes,
  MoreHorizontal, Star, Clock, Smile, BarChart3, Copy, Forward, Info, BellOff, ChevronDown, ShieldCheck, PinOff, Bell,
  Bookmark, AlertTriangle, ClipboardList, FolderInput, MessageSquarePlus, Archive, PanelLeftClose, PanelLeftOpen, PanelRight, AtSign, UserCircle, BellRing, MessageCircle,
  CheckCircle2, PencilLine, Sparkles, MoveHorizontal, Heart, Palette, Sticker as StickerIcon, type LucideIcon,
  ListChecks, Eye, EyeOff, LockOpen, ChevronsDownUp, ChevronsUpDown, Rows3, Eraser, Undo2, Share2,
  Layers,
  UserCheck,
  Crosshair,
} from 'lucide-react'
import Link from 'next/link'
import Header from '@/components/layout/header'
import { createClient } from '@/lib/supabase/client'
import { usePermissions } from '@/contexts/permission-context'
import { displayEmployee } from '@/lib/utils/employee-display'
import { EmployeePresenceDot, PresenceNote } from '@/components/ui/presence-dot'
import { usePresence } from '@/contexts/presence-context'
import { lastSeenLabel } from '@/lib/presence/status'
import { ApprovalCard } from '@/components/approvals/approval-card'
import { VoiceRecorderButton, VoiceBubble, type VoiceRecording } from '@/components/chat/voice'
import { isAudioAttachment, audioMimeFromName } from '@/lib/chat/audio-file'
import { SendIcon } from '@/components/chat/send-icon'
import { RequestApprovalDialog } from '@/components/approvals/request-approval-dialog'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  listConversations, createChannel, joinChannel, restoreConversation, getOrCreateDm,
  listChatEmployees, getMessages, getThread,  deleteMessage, editMessage, markRead, markConversationUnread, listWorkMentionPeople,
  toggleReaction, sendFileMessage, searchMessages,
  getMessage, getReadReceipts, markVoicePlayed,
  addMembersToConversation, removeMemberFromConversation, getOrCreateEntityConversation,
  clearChat, undoClearChat, getAttachmentUrl,
  type ChatAttachment, type ChatConversation, type ChatMessage, type ChatSearchHit, type ReplySnapshot, type ReadReceiptDetail,
  getMyHiddenReaders,
} from './actions'

import {
  setConversationPinned, setConversationNotify, toggleStar, togglePinMessage, votePoll,
  getOrCreateMyNotes, listMentionGroups, decideOnMessage, undoDecision, setAskForApproval, listMyClientTasks, postTaskToRoom, linkMessageToWork, listThreadWork, setTaskStatusFromChat, startWorkFromChat, startFocus, endFocus, catchUpSummary, createReminder,
  toggleSuperReaction,
  type NotifyLevel, type MessageDecision, type MessageDecisionStatus, type MyClientTask, type ThreadWork, type CatchUp,
} from './actions-plus'
import { readPoll } from '@/lib/chat/polls'
import type { LinkPreview } from '@/lib/chat/links'
import { writeClipboard } from '@/lib/native-capabilities'
import { ActionSheet, type SheetItem } from '@/components/chat/plus/action-sheet'
import { MentionTargets, keepFocus, useMentionPicker } from '@/components/chat/plus/mention-picker'
import { EmojiPicker, rememberEmoji } from '@/components/chat/plus/emoji-picker'
import { HiddenSectionsNote, SectionHeader } from '@/components/chat/plus/section-header'
import { useSectionPrefs } from '@/lib/chat/section-prefs'
import { StickerPanel, addStickerFile, bumpSticker, pictureSize, saveAttachmentAsSticker } from '@/components/chat/plus/sticker-panel'
import { sendSticker, type Sticker } from '@/app/(dashboard)/dashboard/chat/sticker-actions'
import { looksLikeSticker, readSticker, stickerIdOf, stickerReaction, MAX_STICKER_BYTES } from '@/lib/chat/stickers'
import { loadWithAttachment } from '@/lib/chat/attachment-wait'
import { MENU_REACTIONS } from '@/components/chat/plus/emoji-data'
import { SuperAura, SuperBadge, SuperReactionSheet, SuperSparkButton } from '@/components/chat/plus/super-reactions'
import { applySuperToggle, readSuperReactions, summarizeSuper, type SuperKind } from '@/lib/chat/super-reactions'
import { ImageViewer, type ViewerImage } from '@/components/chat/plus/image-viewer'
import { RoomSearchDialog, RoomSearchInline } from '@/components/chat/plus/room-search-dialog'
import { SwipeActionsDialog } from '@/components/chat/plus/swipe-actions-dialog'
import { loadSwipeActions, saveSwipeActions, type SwipeActionId, type SwipeActions } from '@/lib/chat/swipe-actions'
import { LIST_LOOKS, glassModeOf, useGlassPrefs, useListLook, type ListLook } from '@/lib/chat/list-look'
import { ListLookPicker } from '@/components/chat/plus/list-look-picker'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'
import { useSwipeDismiss } from '@/lib/ui/use-swipe-dismiss'
import { countChatUnread, publishChatUnread } from '@/lib/chat/unread-store'
import { usePrivateChats, withoutHidden, isChatHiddenNow } from '@/lib/chat/private-chats'
import { mentionsMe } from '@/lib/chat/mentions'
import { TypingContext, typingLabel, useChatTyping, useTypistsIn, announceMessageChanged, onMessageChanged } from '@/lib/chat/use-typing'
import { hourInQuiet, hourIn, hourLabel, nextQuietEnd, DEFAULT_QUIET, DEFAULT_TIMEZONE } from '@/lib/notifications/quiet-hours'
import { RichText, LinkPreviewCard, PollCard, ForwardedTag, ReminderCard, readReminder, type MentionResolver, readTaskCard, TaskCard } from '@/components/chat/plus/message-extras'
import { ReminderDialog } from '@/components/chat/plus/reminder-dialog'
import { notifyDefaults } from '@/lib/chat/notify-targets'
import { wantsQuickTasks } from '@/lib/chat/quick-tasks'
import { roomSlug } from '@/lib/chat/mention-render'
import { useMessageGestures } from '@/components/chat/plus/use-press'
import { useChatScroll } from '@/components/chat/plus/use-chat-scroll'
import { chatsToWarm, readChanges, readMessages } from '@/lib/chat/read-messages'
import { applyChanges, askFrom, laterPosition } from '@/lib/chat/sync-position'
import { syncStoredChats } from '@/lib/chat/device-sync'
import { keepChatMedia } from '@/lib/offline/shell'
import { searchKeptChats } from '@/lib/chat/offline-search'
import { INBOX_EVENT } from '@/lib/chat/push-inbox'
import { isPending, mergeLatestPage, overlaps, settleMessage, PENDING_PREFIX } from '@/lib/chat/merge-messages'
import { OUTBOX_MAX_FILE_BYTES } from '@/lib/chat/outbox'
import { onBehalfNote, sendAsChoices, type SendAsOwner } from '@/lib/chat/send-as'
import { SendAsBar, SendAsDialog, useSendAsSettings } from '@/components/chat/send-as'
import { checkOnline, onNetworkChange } from '@/lib/offline/network'
import {
  startOutbox, onOutboxSent, queueOutboxMessage, retryOutboxMessage, discardOutboxMessage, useOutboxRows, outboxMark, sendNeverArrived,
} from '@/lib/chat/outbox-runtime'
import { useBackClose } from '@/lib/mobile/back-stack'
import {
  ForwardDialog, MessageInfoDialog, ChatDetailsDialog, StarredDialog, ScheduleDialog, PollDialog, RequestFromMessageDialog, MoveToWorkDialog, QuickTasksDialog,
} from '@/components/chat/plus/dialogs'
import { RenameConversationDialog, ChangeChatTypeDialog, ConversationLifecycleDialog, ArchiveManagerDialog } from '@/components/chat/plus/conversation-management'
import { canChangeRoomKind } from '@/lib/chat/conversation-management'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'
import { MobileChatList, useChatListView } from '@/components/chat/plus/mobile-chat-list'
import { KindTag, KindTile } from '@/components/chat/plus/kind-tile'
import { chatKind, groupChats, GROUPING_LABEL, KIND_META, ORG_GROUPINGS, roomPicture, sortChats } from '@/lib/chat/kinds'
import { NewChatSheet, type NewChatCreated } from '@/components/chat/plus/new-chat-sheet'
import { newChannel, newDirectChat, type ChatPerson } from '@/lib/chat/new-chat'
import { useWideLayout } from '@/lib/hooks/use-wide-layout'
import { personBadge, personTone, type PersonTone } from '@/lib/chat/person-tone'
import { usePaneHistory } from '@/lib/chat/use-pane-history'
import { heldByHand, linkStillCurrent } from '@/lib/chat/pane-history'
import { canStartWork, isOpenWork, readWorkRef, WORK_STATUS_LABEL } from '@/lib/chat/work-link'
import { canHoldFocus, currentFocus, readFocus, readFocusEvent, readFocusFrom, type FocusRef } from '@/lib/chat/focus'
import { canSeeReceipts, latestSeenTarget, readersToShow } from '@/lib/chat/seen-by'
import { EmployeeAvatar, AvatarPicker } from '@/components/ui/employee-avatar'
import { updateEmployeeAvatar } from '../settings/employee-actions'
import { uploadMyAvatar } from '@/lib/avatars/upload'
import { uploadChatFile } from '@/lib/chat/upload-attachment'
import { prepareChatImage, isShrinkable } from '@/lib/chat/shrink-image'
import { saveAttachment, shareAttachment, type ShareOutcome } from '@/lib/chat/attachment-media'
import { PublishChip } from '@/components/chat/social-publish/publish-chip'
import { PublishSheetHost } from '@/components/chat/social-publish/publish-sheet-host'

const QUICK_EMOJI = ['👍', '❤️', '😂', '🎉', '✅', '👀']
/** How many of a chat's latest messages are kept for an instant re-open. */
const MESSAGE_CACHE_PAGE = 50
const NO_FILES: File[] = []

/**
 * The server's copy of a message takes the place of any row with its id, or
 * joins the end. The realtime echo of my own file or voice message arrives
 * first and without its attachment link; dropping the server's answer because
 * "the id is already there" left my own bubble with nothing to play until the
 * chat was reopened.
 */
function upsertMessage(list: ChatMessage[], msg: ChatMessage): ChatMessage[] {
  return list.some(m => m.id === msg.id) ? list.map(m => (m.id === msg.id ? msg : m)) : [...list, msg]
}

/** Fired on window when a chat action failed for a reason other than the connection. */
const CHAT_ACTION_FAILED_EVENT = 'cirqle:chat-action-failed'

/**
 * Run a chat action in the background. These used to be async transitions,
 * and React holds every transition until the slowest one in flight is done:
 * a slow reaction or "mark as read" kept a newly opened chat from drawing.
 * A lost connection is announced quietly (guarded); any other failure gets a
 * short notice instead of the error screen.
 */
function runAction(fn: () => Promise<void>): void {
  void guarded(fn)().catch(error => {
    console.error('[chat] action failed', error)
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHAT_ACTION_FAILED_EVENT))
  })
}

/** Change one message; the same list when it is not here or nothing changed, so nothing is drawn again. */
function patchOne(list: ChatMessage[], id: string, change: (m: ChatMessage) => ChatMessage): ChatMessage[] {
  const i = list.findIndex(m => m.id === id)
  if (i < 0) return list
  const next = change(list[i])
  if (next === list[i]) return list
  const out = list.slice()
  out[i] = next
  return out
}

/** Signed links younger than this are kept when a chat is reopened (they live 12 h). */
const URL_REUSE_MS = 4 * 60 * 60 * 1000

/** The server's messages, with the attachment links already on screen kept where the attachment is the same. */
function keepAttachmentUrls(next: ChatMessage[], shown: ChatMessage[]): ChatMessage[] {
  const known = new Map<string, ChatAttachment>()
  for (const m of shown) for (const a of m.attachments) if (a.url) known.set(a.id, a)
  if (!known.size) return next
  return next.map(m => {
    if (!m.attachments.some(a => known.has(a.id))) return m
    return { ...m, attachments: m.attachments.map(a => {
      const k = known.get(a.id)
      return k && a.url ? { ...a, url: k.url, thumbUrl: k.thumbUrl ?? a.thumbUrl, originalUrl: a.originalUrl && k.originalUrl ? k.originalUrl : a.originalUrl } : a
    }) }
  })
}

// ── Small helpers ─────────────────────────────────────────────────────────────

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
}
function dayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const that = new Date(d);  that.setHours(0, 0, 0, 0)
  const diff = Math.round((today.getTime() - that.getTime()) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
}
function initials(name: string): string {
  return name.split(/\s+/).map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?'
}
/** The other person in a DM, for their status dot. Null for every other kind
 *  of conversation — a channel has no single presence to show. */
function dmPartnerId(conv: ChatConversation, meId: string): string | null {
  if (conv.type !== 'dm') return null
  return conv.members.find(m => m.employeeId !== meId)?.employeeId ?? null
}
function formatBytes(n: number | null): string {
  if (!n) return ''
  if (n < 1024) return `${n} B`
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1048576).toFixed(1)} MB`
}

type Me = { employeeId: string; cqid: string }

// ── Component ─────────────────────────────────────────────────────────────────

type ChatProps = {
  me: Me; canCreateChannels: boolean; isAdmin?: boolean
  initialConversations?: ChatConversation[] | null
  /** Keep the list and each chat's latest messages on this device (off while an admin views as someone else). */
  keepOnDevice?: boolean
  initialMentionGroups?: { slug: string; name: string }[] | null
  /** Who I may start a chat with (CQIDs only). Sent with the page so "New chat" opens with its list. */
  initialPeople?: ChatPerson[] | null
  /** Offer "By department" and "By brand" in the list (admins and people who look after departments). */
  canGroupByOrg?: boolean
  /**
   * The list, the @departments and the people, still on their way from the
   * server when the page arrives. The page no longer waits for them: the list
   * kept on this device is shown at once and this brings it up to date.
   */
  initialLoad?: Promise<{
    conversations: ChatConversation[] | null
    mentionGroups: { slug: string; name: string }[] | null
    people: ChatPerson[] | null
  }>
}

export function ChatClient(props: ChatProps) {
  return (
    <Suspense>
      <ChatInner {...props} />
      {/* Social publishing from an approved design: its code loads only when opened. */}
      <PublishSheetHost />
    </Suspense>
  )
}

function ChatInner({ me, canCreateChannels, isAdmin = false, initialConversations = null, initialMentionGroups = null, initialPeople = null, canGroupByOrg = false, initialLoad, keepOnDevice = true }: ChatProps) {
  const searchParams = useSearchParams()
  const [listView, setListView] = useChatListView(canGroupByOrg)
  // Whose seen marks I may not see (Chat access → Seen marks): skipped as they arrive live.
  const hiddenReadersRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    getMyHiddenReaders().then(r => { if (r.ok) hiddenReadersRef.current = new Set(r.data) }).catch(() => {})
  }, [])
  const router = useRouter()
  const deepLinkId = searchParams.get('c')

  // ── Privacy: CQID-first everywhere; names only for admin + reveal toggle ──
  const { revealNames, can } = usePermissions()
  const canMakeRequests = can('requests.manage')
  const canUrgent = isAdmin || can('chat.moderate')
  const showName = useCallback(
    (name?: string | null, cqid?: string | null) =>
      displayEmployee({ name: name ?? '', cqid: cqid ?? '' }, { revealNames, canReveal: true }),
    [revealNames],
  )
  /** DM conversation names arrive as "CQID||Name" — resolve per privacy. */
  const convDisplayName = useCallback((conv: ChatConversation): string => {
    if (conv.customName) return conv.customName
    if (conv.type === 'dm' && conv.name?.includes('||')) {
      const [cqid, name] = conv.name.split('||')
      return showName(name, cqid)
    }
    // A DM is titled with the other person's CQID: show their name instead
    // when an admin lets me see it (Settings → Name visibility).
    if (conv.type === 'dm') {
      const other = conv.members.find(m => m.employeeId !== me.employeeId)
      if (other?.cqid) return showName(null, other.cqid)
    }
    // Channels and groups read in one standard form: "design-team" → "Design Team".
    return conv.type === 'dm' ? (conv.name ?? '') : roomTitle(conv.name)
  }, [showName, me.employeeId])

  // The page arrives with the list already in it (page.tsx), so the chats are
  // on screen with the first paint instead of after a second trip to the server.
  const [conversations, setConversations] = useState<ChatConversation[]>(initialConversations ?? [])
  // Private chats leave every list, badge and toast while "Hide private chats" is on (screen sharing).
  const privateChats = usePrivateChats()
  const { ids: privateIds, hiding: hidingPrivate } = privateChats
  const shownConvs = useMemo(() => withoutHidden(conversations, { ids: privateIds, hiding: hidingPrivate }), [conversations, privateIds, hidingPrivate])
  // The Chat tab, the rail and the app icon count from this list while chat is open.
  useEffect(() => { publishChatUnread(shownConvs) }, [shownConvs])
  const seeded = useRef(initialConversations != null || initialLoad != null)
  // Is there a list to show yet (from the page, this device, or the server)?
  const [listReady, setListReady] = useState(initialConversations != null)
  // Only a list the server sent is worth keeping on the device.
  const fromServer = useRef(initialConversations != null)
  // Before the first paint: the list as it was last seen on this device.
  useLayoutEffect(() => {
    if (fromServer.current || !keepOnDevice) return
    const saved = readChatList(me.employeeId)
    if (!saved) return
    setConversations(prev => (prev.length ? prev : saved))
    setListReady(true)
  }, [me.employeeId, keepOnDevice])
  useEffect(() => {
    if (!fromServer.current || !keepOnDevice) return
    const timer = setTimeout(() => {
      writeChatList(me.employeeId, conversations)
      // Messages kept for chats the server no longer lists for me are removed.
      void pruneChatPages(me.employeeId, conversations.map(c => c.id))
    }, 800)
    return () => clearTimeout(timer)
  }, [conversations, me.employeeId, keepOnDevice])
  const [listError, setListError] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [olderCursor, setOlderCursor] = useState<string | null>(null)
  const [threadRootId, setThreadRootId] = useState<string | null>(null)
  const [showNewMenu, setShowNewMenu] = useState<null | 'channel' | 'dm'>(null)
  const [showApprovalDialog, setShowApprovalDialog] = useState(false)
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)

  const [workNavFilter, setWorkNavFilter] = useState('All')
  const [workNavSearch, setWorkNavSearch] = useState('')
  const [chatListCollapsed, setChatListCollapsed] = useState(false)
  const [workPanel, setWorkPanel] = useState<'auto' | 'open' | 'closed'>('auto')
  const [showNewRequest, setShowNewRequest] = useState(false)
  // Quick tasks: the list typed so far ("" from the attach menu), or closed.
  const [quickTasks, setQuickTasks] = useState<string | null>(null)
  const [createdRequest, setCreatedRequest] = useState<{ id: string; conversationId: string | null } | null>(null)
  const [archivedUndo, setArchivedUndo] = useState<string | null>(null)
  const [undoPending, setUndoPending] = useState(false)
  const uploadBatch = useRef<{ cancelled: boolean; abort: AbortController } | null>(null)
  const [mentions, setMentions] = useState<{ loading?: boolean; error?: string; rows?: ChatSearchHit[] } | null>(null)
  const [draftIds, setDraftIds] = useState<Set<string>>(() => new Set())
  const [draftVersion, setDraftVersion] = useState(0)
  const openWorkPanel = () => { setThreadRootId(null); setWorkPanel('open') }
  // Before paint, with the pane itself: set after paint, the bottom nav went
  // one frame later than the pane, so the pane grew and the composer dropped
  // mid-slide — the visible hop when a chat opened on a phone.
  useLayoutEffect(() => {
    if (!activeId) return
    document.documentElement.dataset.chatOpen = ''
    return () => { delete document.documentElement.dataset.chatOpen }
  }, [activeId])
  const activeIdRef = useRef<string | null>(null)
  /** When this chat was opened: only messages newer than this slide in. History never animates. */
  const [openedAt, setOpenedAt] = useState(0)
  const conversationsRef = useRef<ChatConversation[]>([])
  const loadingOlder = useRef(false)
  /** An earlier page is being read: the spinner at the top shows only then. */
  const [olderBusy, setOlderBusy] = useState(false)
  /** A message to scroll to once it is on screen (from search, starred, pinned, a reply). */
  const pendingJump = useRef<{ id: string; tries: number } | null>(null)

  // ── Message menu, dialogs and per-chat extras ──
  const [menu, setMenu] = useState<{ m: ChatMessage; x: number; y: number } | null>(null)
  const [reactPickerFor, setReactPickerFor] = useState<string | null>(null)
  /** The message whose super reaction sheet is open. */
  const [superFor, setSuperFor] = useState<string | null>(null)
  const reactSheetRef = useRef<HTMLDivElement>(null)
  /** The emoji / sticker tab in the full reaction picker. */
  const [reactTab, setReactTab] = useState<'emoji' | 'stickers'>('emoji')
  useScrollGuard(reactSheetRef, !!reactPickerFor)
  const reactPanelRef = useRef<HTMLDivElement>(null)
  const closeReactPicker = useSwipeDismiss(reactPanelRef, () => setReactPickerFor(null), { enabled: !!reactPickerFor })
  const [convMenu, setConvMenu] = useState<{ conv: ChatConversation; x: number; y: number; room?: boolean } | null>(null)
  /** Phone only: the chat list's rarely used actions, behind one button. */
  const [listMenu, setListMenu] = useState<{ x: number; y: number } | null>(null)
  /** "Show or hide sections" for the wide list (the phone list has its own, in Sort and group). */
  const [sectionsMenu, setSectionsMenu] = useState<{ x: number; y: number } | null>(null)
  /** Wide screens: the one "New" button — message, channel, or the archive. */
  const [newMenu, setNewMenu] = useState<{ x: number; y: number } | null>(null)
  const [forwardIds, setForwardIds] = useState<string[] | null>(null)
  const [infoFor, setInfoFor] = useState<ChatMessage | null>(null)
  /** My file whose task is being chosen ("Which task is this for?"). */
  const [linkFor, setLinkFor] = useState<ChatMessage | null>(null)
  /** Search inside the open chat (words, who, files, links, dates). */
  const [roomSearch, setRoomSearch] = useState<false | 'inline' | 'sheet'>(false)
  /** What a swipe on a message does, per direction; kept on this device. */
  const [swipeActions, setSwipeActions] = useState<SwipeActions>(loadSwipeActions)
  const [listLook, pickListLook] = useListLook()
  const [lookPicker, setLookPicker] = useState(false)
  const [glassPrefs, pickGlassPrefs] = useGlassPrefs()
  /** The list's glass look (lib/chat/list-look, drawn by app/chat-glass.css), or null for a classic look. */
  const glassMode = glassModeOf(listLook)
  // While this page is open the app rail wears the same glass atmosphere.
  useEffect(() => {
    const root = document.documentElement
    if (glassMode) root.dataset.chatGlass = glassMode
    else delete root.dataset.chatGlass
    return () => { delete root.dataset.chatGlass }
  }, [glassMode])
  /** Collapsed / hidden chat-list sections (shared with the phone list's "By type" grouping). */
  const sectionPrefs = useSectionPrefs()
  /** A section's badges, counted like the app icon: a muted chat adds only its @mentions. */
  const unreadOf = (list: ChatConversation[]) => {
    const { messages, mentions } = countChatUnread(list)
    return { unread: messages, mentions }
  }
  const [showSwipeSettings, setShowSwipeSettings] = useState(false)
  /** "Catch me up": offered when a chat opens with many unread; then the summary itself. */
  const [catchUp, setCatchUp] = useState<{ conversationId: string; unread: number; loading?: boolean; data?: CatchUp; error?: string; dismissed?: boolean } | null>(null)
  const [details, setDetails] = useState<null | 'about' | 'pinned' | 'media' | 'scheduled'>(null)
  const [showStarred, setShowStarred] = useState(false)
  const [showMyPicture, setShowMyPicture] = useState(false)
  const [showSendAs, setShowSendAs] = useState(false)
  /** My picture once I have changed it here; until then it is read off the chat list. */
  const [myPictureSaved, setMyPictureSaved] = useState<string | null | undefined>(undefined)
  const [showPoll, setShowPoll] = useState(false)
  const [scheduleText, setScheduleText] = useState<string | null>(null)
  /** The reminder dialog, prefilled with the draft (empty string = open blank). */
  /** The reminder dialog: text to start from (the draft), and the message it is about when opened from a message's menu. */
  const [reminderFor, setReminderFor] = useState<{ text: string; about?: { messageId: string; who: string; preview: string }; recipients?: string[] } | null>(null)
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; startId: string } | null>(null)
  const [starredIds, setStarredIds] = useState<Set<string>>(new Set())
  const [editingId, setEditingId] = useState<string | null>(null)
  /** The first message that was unread when this chat was opened. */
  const [unreadFromId, setUnreadFromId] = useState<string | null>(null)
  const [pendingFiles, setPendingFiles] = useState<File[]>([])
  const [uploading, setUploading] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [requestFrom, setRequestFrom] = useState<ChatMessage | null>(null)
  const [moveFrom, setMoveFrom] = useState<ChatMessage | null>(null)
  // Phone: one tap on the messages closes the keyboard, as in WhatsApp. A tap
  // on a field, a button or a link does its own thing; a scroll is no click.
  const closeKeyboardOnTap = useCallback((e: React.MouseEvent) => {
    if (!window.matchMedia('(pointer: coarse)').matches) return
    const field = document.activeElement as HTMLElement | null
    if (!field || !(field.tagName === 'TEXTAREA' || field.tagName === 'INPUT' || field.isContentEditable)) return
    const target = e.target as HTMLElement
    if (target.closest('input, textarea, [contenteditable="true"], button, a, [role="button"]')) return
    field.blur()
  }, [])
  // Sent with the page. Asked for here only if the page could not supply it.
  const [mentionGroups, setMentionGroups] = useState<{ slug: string; name: string }[]>(initialMentionGroups ?? [])
  useEffect(() => {
    if (initialMentionGroups || initialLoad) return
    let alive = true
    listMentionGroups().then(r => { if (alive && r.ok) setMentionGroups(r.data) })
    return () => { alive = false }
  }, [initialMentionGroups, initialLoad])
  // Who I can start a chat with. Sent with the page; asked for here (once)
  // only if the page could not supply it and a dialog that needs it is opened.
  const [people, setPeople] = useState<ChatPerson[] | null>(initialPeople)
  const peopleAsked = useRef(initialPeople != null)
  const wantPeople = useCallback(() => {
    if (peopleAsked.current) return
    peopleAsked.current = true
    void listChatEmployees().then(
      res => { if (res.ok) setPeople(res.data); else peopleAsked.current = false },
      () => { peopleAsked.current = false },
    )
  }, [])
  const openNewChat = useCallback((mode: 'channel' | 'dm') => { wantPeople(); setShowNewMenu(mode) }, [wantPeople])
  // Only the chat list that can be seen is built: one list on a phone, the
  // grouped sidebar on a wide screen (both for the first paint).
  const wideList = useWideLayout(768)
  const [toast, setToast] = useState('')
  const flash = useCallback((text: string, ms = 2400) => { setToast(text); setTimeout(() => setToast(t => (t === text ? '' : t)), ms) }, [])
  // A server call that failed for lack of a connection (the phone waking up,
  // Wi-Fi to mobile data): say so quietly instead of losing the page.
  useEffect(() => {
    const onOffline = () => flash('No connection. Check your internet and try again.', 3200)
    const onFailed = () => flash('That did not work. Try again.', 3200)
    window.addEventListener(OFFLINE_ACTION_EVENT, onOffline)
    window.addEventListener(CHAT_ACTION_FAILED_EVENT, onFailed)
    return () => {
      window.removeEventListener(OFFLINE_ACTION_EVENT, onOffline)
      window.removeEventListener(CHAT_ACTION_FAILED_EVENT, onFailed)
    }
  }, [flash])

  // Pinned chats are saved for the person, so they follow them to every device.
  const pinnedIds = useMemo(() => conversations.filter(c => c.pinned).map(c => c.id), [conversations])
  const patchConversation = useCallback((id: string, patch: Partial<ChatConversation>) => {
    setConversations(prev => prev.map(c => (c.id === id ? { ...c, ...patch } : c)))
  }, [])
  const setPinned = useCallback(async (id: string, pinned: boolean) => {
    patchConversation(id, { pinned })
    const res = await setConversationPinned(id, pinned)
    if (!res.ok) { patchConversation(id, { pinned: !pinned }); flash(res.error) }
  }, [patchConversation, flash])
  const togglePin = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    void setPinned(id, !conversationsRef.current.find(c => c.id === id)?.pinned)
  }, [setPinned])
  const setNotify = useCallback(async (id: string, level: NotifyLevel, before: NotifyLevel) => {
    patchConversation(id, { notifyLevel: level })
    const res = await setConversationNotify(id, level)
    if (!res.ok) { patchConversation(id, { notifyLevel: before }); flash(res.error) }
  }, [patchConversation, flash])
  const [searchQ, setSearchQ] = useState('')
  const [searchScope, setSearchScope] = useState<'chats' | 'messages'>('chats')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [searchHits, setSearchHits] = useState<ChatSearchHit[] | null>(null)
  /** The results came from the chats kept on this device (no connection). */
  const [searchOffline, setSearchOffline] = useState(false)
  const [, startTransition] = useTransition()
  /** The chat whose first page is on its way with nothing held ready: the stand-in rows show. */
  const [openingId, setOpeningId] = useState<string | null>(null)
  /** "Start Discussion" has been tapped and is being made. */
  const [creating, setCreating] = useState(false)
  const openedLink = useRef<string | null>(null)
  // Set as soon as usePaneHistory below exists; openConversation is defined
  // before it and only ever reaches it from an event, never while rendering.
  const paneHistory = useRef<ReturnType<typeof usePaneHistory>>(null as never)
  // When the person last typed anywhere on this page, and last opened a chat
  // by hand. While either is fresh the ADDRESS may not switch chats: see heldByHand.
  const typedAt = useRef(0)
  const openedByHandAt = useRef(0)
  useEffect(() => {
    const typed = () => { typedAt.current = Date.now() }
    document.addEventListener('input', typed, true)
    return () => document.removeEventListener('input', typed, true)
  }, [])
  /**
   * The address asks for `pane` while another chat is open and in use: do not
   * follow it, put the open chat back in the address, and leave one line in
   * the server log (Vercel → Logs, "[client-error]" with boundary "chat-jump")
   * so the next report of a chat switching on its own names its cause.
   */
  const refuseAddress = useCallback((pane: string, via: string): boolean => {
    const open = activeIdRef.current
    if (!open || open === pane || !heldByHand(Date.now(), typedAt.current, openedByHandAt.current)) return false
    paneHistory.current.keep(open)
    // The address names the open chat again; that is not a link to act on.
    openedLink.current = open
    void fetch('/api/client-error', {
      method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        boundary: 'chat-jump', name: via,
        message: `typed ${Date.now() - typedAt.current}ms ago, opened ${Date.now() - openedByHandAt.current}ms ago`,
        userAgent: navigator.userAgent,
      }),
    }).catch(() => {})
    return true
  }, [])

  const active = useMemo(
    () => conversations.find(c => c.id === activeId) ?? null,
    [conversations, activeId],
  )

  useEffect(() => {
    const updateDrafts = () => setDraftIds(draftStore.chatsWithDrafts(me.employeeId))
    const timer = setTimeout(updateDrafts, 0)
    return () => clearTimeout(timer)
  }, [draftVersion, me.employeeId])

  // ── Conversation list: deferred initial load + 30s poll ────────────────────
  const refreshList = useCallback(async () => {
    // The first tick fires on mount; the page just delivered that same list.
    if (seeded.current) { seeded.current = false; return }
    const res = await listConversations()
    if (res.ok) {
      fromServer.current = true
      setListReady(true)
      // A chat that has not changed keeps the object it had, so the open chat,
      // its header and its rows are not drawn again by every background check.
      setConversations(prev => {
        const before = new Map(prev.map(c => [c.id, c]))
        let same = prev.length === res.data.length
        const next = res.data.map((c, i) => {
          const old = before.get(c.id)
          const kept = old && JSON.stringify(old) === JSON.stringify(c) ? old : c
          if (kept !== prev[i]) same = false
          return kept
        })
        return same ? prev : next
      })
      setListError(null)
    }
    else setListError(res.error)
  }, [])

  // EGRESS: listConversations() is an N+1 (last-message + unread count per
  // conversation). Every 30s in a tab left open all day was the most expensive
  // poll in the app. Realtime carries live messages; this is the safety net,
  // so it now pauses while hidden and ticks every 5 minutes while visible.
  // COST: it was 90s, and each tick is a Vercel function run that reads every
  // chat's last message and unread count — the heaviest call on the chat page,
  // which was the page using the most server CPU (31 Dec 2026). Realtime, the
  // catch-up on coming back online and the return-to-tab check keep the list
  // current; this is only the safety net.
  useVisibleInterval(refreshList, 300_000)

  // What the page was still reading when it arrived.
  useEffect(() => {
    if (!initialLoad) return
    let alive = true
    initialLoad.then(d => {
      if (!alive) return
      if (d.conversations) {
        fromServer.current = true
        setConversations(d.conversations)
        setListReady(true)
        setListError(null)
      } else { seeded.current = false; void refreshList() }
      if (d.mentionGroups) setMentionGroups(d.mentionGroups)
      else void listMentionGroups().then(r => { if (alive && r.ok) setMentionGroups(r.data) })
      if (d.people) { peopleAsked.current = true; setPeople(d.people) }
    }, () => { if (alive) { seeded.current = false; void refreshList() } })
    return () => { alive = false }
  }, [initialLoad, refreshList])

  // ── Open a conversation ────────────────────────────────────────────────────
  // What each chat showed when it was last open in this visit. Going back to a
  // chat puts that on screen at once and brings it up to date underneath,
  // instead of an empty pane until the server answers.
  const messageCache = useRef(new Map<string, { messages: ChatMessage[]; cursor: string | null; stars: string[]; signedAt: number }>())
  // The same page, kept on the device: a chat opens on it after a restart,
  // and it is what there is to read with no connection (lib/chat/message-store).
  const keepOnDeviceRef = useRef(keepOnDevice)
  useEffect(() => { keepOnDeviceRef.current = keepOnDevice }, [keepOnDevice])
  // Each chat's sync position: when the server last brought it up to date
  // (lib/chat/sync-position). Catching up asks only for what changed after it.
  const syncAts = useRef(new Map<string, string>())
  const notePosition = useCallback((id: string, at: string | null | undefined) => {
    const next = laterPosition(syncAts.current.get(id), at)
    if (next) syncAts.current.set(id, next)
  }, [])
  const keepPage = useCallback((id: string, list: readonly ChatMessage[], cursor: string | null, stars: string[]) => {
    if (!keepOnDeviceRef.current) return
    const page = pageToStore(list, cursor, isPending)
    if (page.messages.length) void saveChatPage(me.employeeId, id, { ...page, stars, syncAt: syncAts.current.get(id) ?? null })
  }, [me.employeeId])
  const messagesRef = useRef<ChatMessage[]>([])
  // Messages that arrived live (or that I sent) in the open chat, in order of
  // arrival. A page fetched from the server meanwhile must not wipe them out.
  const liveArrivals = useRef(new Map<string, number>())
  const liveSeq = useRef(0)
  const noteLive = useCallback((id: string) => { liveArrivals.current.set(id, ++liveSeq.current) }, [])
  const liveSince = useCallback((seq: number) => {
    const ids = new Set<string>()
    for (const [id, at] of liveArrivals.current) if (at > seq) ids.add(id)
    return ids
  }, [])
  const openConversation = useCallback((id: string, opts?: { fromHistory?: boolean }) => {
    // Keep what the chat being left looks like now, live updates included.
    const leaving = activeIdRef.current
    // Opening a chat is its own step in the browser's history, so Back — or an
    // iPhone's swipe from the edge — returns to the list of chats instead of
    // leaving for the dashboard. Not when the move came FROM the history: the
    // address is already right and another step would fight the one being undone.
    if (!opts?.fromHistory) { paneHistory.current.enter(id, leaving); openedByHandAt.current = Date.now() }
    // The address now names this chat; that is not a deep link to act on again.
    openedLink.current = id
    if (leaving && leaving !== id && messagesRef.current.length) {
      const kept = messageCache.current.get(leaving)
      messageCache.current.set(leaving, {
        messages: messagesRef.current.filter(m => !isPending(m.id)).slice(-MESSAGE_CACHE_PAGE),
        cursor: kept?.cursor ?? null, stars: kept?.stars ?? [], signedAt: kept?.signedAt ?? 0,
      })
      keepPage(leaving, messagesRef.current, kept?.cursor ?? null, kept?.stars ?? [])
      // A handful of chats is plenty; the oldest entry goes first.
      if (messageCache.current.size > 12) messageCache.current.delete(messageCache.current.keys().next().value as string)
    }
    const cached = messageCache.current.get(id)
    activeIdRef.current = id
    // What belonged to the chat being left does not follow into this one.
    liveArrivals.current.clear()
    const startSeq = liveSeq.current
    pendingJump.current = null
    loadingOlder.current = false
    setOlderBusy(false)
    setOpeningId(cached ? null : id)
    setActiveId(id)
    setOpenedAt(Date.now())
    setUploading(null)
    setWorkPanel('auto')
    setMessages(cached?.messages ?? [])
    setOlderCursor(cached?.cursor ?? null)
    setThreadRootId(null)
    setReplyTo(null)
    setEditingId(null)
    setPendingFiles([])
    setStarredIds(new Set(cached?.stars ?? []))
    // What was unread BEFORE this open — the "new messages" line is drawn there.
    const before = conversationsRef.current.find(c => c.id === id)
    setCatchUp(before && before.unread >= CATCH_UP_FROM && before.type !== 'dm' ? { conversationId: id, unread: before.unread } : null)
    const lastReadAt = before && before.unread > 0 ? before.lastReadAt : null
    const firstUnread = (list: ChatMessage[]) => lastReadAt
      ? list.find(m => m.createdAt > lastReadAt && m.senderId !== me.employeeId && !m.deletedAt)?.id ?? null
      : null
    // A chat held ready opens ON its "new messages" line at once, not at the
    // bottom first and at the line a moment later.
    setUnreadFromId(cached ? firstUnread(cached.messages) : null)
    // Nothing held ready: show what this device kept of the chat, at once.
    // The server's page replaces it underneath; offline, it is what there is.
    let answered = false
    let storedIds: Set<string> | null = null
    if (!cached && keepOnDeviceRef.current) {
      void readChatPage(me.employeeId, id).then(page => {
        if (!page || !page.messages.length || answered || activeIdRef.current !== id) return
        storedIds = new Set(page.messages.map(m => m.id))
        notePosition(id, page.syncAt)
        setMessages(prev => (prev.length ? prev : page.messages))
        setOlderCursor(cur => cur ?? page.cursor)
        setStarredIds(new Set(page.stars))
        setUnreadFromId(firstUnread(page.messages))
        setOpeningId(cur => (cur === id ? null : cur))
      })
    }
    runAction(async () => {
      // One request: the messages, what I starred here, and "read up to now".
      // Not a server action: those queue behind one another (see readMessages).
      const res = await readMessages(id, null, { opening: true }).finally(() => setOpeningId(cur => (cur === id ? null : cur)))
      if (activeIdRef.current !== id) return // switched away meanwhile
      if (res.ok) {
        answered = true
        const stored = storedIds
        // A chat opened from its cache painted at once, then every picture
        // went blank for a moment: the server's copy carries NEW signed links,
        // so every <img src> changed. Links signed recently are kept instead.
        const reuse = cached && Date.now() - cached.signedAt < URL_REUSE_MS
        const fresh = reuse ? keepAttachmentUrls(res.data.messages, cached.messages) : res.data.messages
        // Heavy work for a phone — fifty rows in one go — marked as a
        // transition so the pane's slide keeps its frames and a tap elsewhere
        // is not held up. Anything still on its way out stays on screen.
        startTransition(() => {
          // With the rows, so the line and the message under it arrive together.
          if (lastReadAt) setUnreadFromId(firstUnread(res.data.messages))
          // Whatever arrived live while this was on its way stays (it used to vanish).
          // Rows that came from the device's copy give way to the server's page.
          setMessages(prev => mergeLatestPage(stored ? prev.filter(m => !stored.has(m.id)) : prev, fresh, { liveIds: liveSince(startSeq) }))
          setOlderCursor(res.data.nextCursor)
          setStarredIds(new Set(res.data.starredIds ?? []))
          setConversations(prev => prev.map(c => (c.id === id ? { ...c, unread: 0, mentionUnread: 0, manuallyUnread: false, urgentUnread: false, lastReadAt: new Date().toISOString() } : c)))
        })
        notePosition(id, res.data.syncAt)
        keepPage(id, fresh, res.data.nextCursor, res.data.starredIds ?? [])
        messageCache.current.set(id, { messages: fresh, cursor: res.data.nextCursor, stars: res.data.starredIds ?? [], signedAt: reuse ? cached.signedAt : Date.now() })
      }
    })
  }, [me.employeeId, liveSince, keepPage, notePosition])
  useEffect(() => { messagesRef.current = messages }, [messages])

  // Chats the phone app fetched while it was closed (lib/chat/push-inbox) are
  // now in the device's copies: the chats held in memory give way to them, and
  // the open one takes in what is new at once, even with no connection.
  useEffect(() => {
    const onInbox = (e: Event) => {
      const ids = (e as CustomEvent<{ conversationIds?: string[] }>).detail?.conversationIds ?? []
      for (const id of ids) messageCache.current.delete(id)
      const open = activeIdRef.current
      if (!open || !ids.includes(open)) return
      void readChatPage(me.employeeId, open).then(page => {
        if (!page || activeIdRef.current !== open) return
        setMessages(prev => applyChanges(prev, keepAttachmentUrls(page.messages, prev)))
      })
    }
    window.addEventListener(INBOX_EVENT, onInbox)
    return () => window.removeEventListener(INBOX_EVENT, onInbox)
  }, [me.employeeId])

  // Voice notes in the open chat are kept on the device ahead of time, so one
  // not played yet still plays with no connection (push-sw.js keeps them).
  const mediaAsked = useRef(new Set<string>())
  useEffect(() => {
    if (!keepOnDevice || !messages.length) return
    const t = setTimeout(() => {
      const urls: string[] = []
      for (const m of messages.slice(-60)) {
        if (m.deletedAt) continue
        for (const a of m.attachments) {
          if (!a.url || !a.mimeType?.startsWith('audio/')) continue
          const bare = a.url.split('?')[0]
          if (mediaAsked.current.has(bare)) continue
          mediaAsked.current.add(bare)
          urls.push(a.url)
        }
      }
      if (urls.length) void keepChatMedia(urls)
    }, 1500)
    return () => clearTimeout(t)
  }, [messages, keepOnDevice])

  // ── The outbox: written with no connection, sent when it returns ──────────
  // What I wrote that has not reached the server yet is kept on the device and
  // drawn after the saved messages, each with a clock; it leaves by itself, in
  // order, when the connection is back (lib/chat/outbox).
  useEffect(() => { startOutbox(me.employeeId, { keepOnDevice }) }, [me.employeeId, keepOnDevice])
  const waitingRows = useOutboxRows(activeId, me)

  // ── Focus: the work this client chat is talking about (lib/chat/focus) ────
  // Read from the messages, so every device agrees. The clock is looked at
  // twice a minute, which is what lets a focus end by itself after half an
  // hour of silence.
  const [focusNow, setFocusNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setFocusNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const roomFocus = useMemo<FocusRef | null>(() => {
    if (!active || !canHoldFocus(active)) return null
    return currentFocus([...messages, ...waitingRows], focusNow)
  }, [active, messages, waitingRows, focusNow])

  // ── Send as: a message on someone's behalf (lib/chat/send-as) ─────────────
  // Chosen per chat and never carried to another: every chat opens on "Me".
  const { settings: sendAsSettings, reload: reloadSendAs } = useSendAsSettings(me.employeeId)
  const [sendAsPick, setSendAsPick] = useState<{ conversationId: string; owner: SendAsOwner } | null>(null)
  const activeMembers = conversations.find(c => c.id === activeId)?.members
  const sendAsOptions = useMemo(
    () => sendAsChoices(sendAsSettings.canSendAs, (activeMembers ?? []).map(m => m.employeeId), me.employeeId),
    [sendAsSettings.canSendAs, activeMembers, me.employeeId],
  )
  // Only while that person is still offered here: taken back, or gone from the chat, it is "Me" again.
  const sendAs = sendAsPick && sendAsPick.conversationId === activeId
    ? sendAsOptions.find(o => o.employeeId === sendAsPick.owner.employeeId) ?? null
    : null
  // For the live handler below: is a message "from me" that this device did
  // not write one that someone sent on my behalf? Only asked when I allow anyone.
  const mayBeSentForMe = useRef<(id: string) => boolean>(() => false)
  useEffect(() => {
    const writing = new Set(waitingRows.map(w => w.id.slice(PENDING_PREFIX.length)))
    const allowing = sendAsSettings.allowed.length > 0
    mayBeSentForMe.current = id => allowing && !writing.has(id)
  }, [waitingRows, sendAsSettings.allowed.length])
  const [offline, setOffline] = useState(false)
  useEffect(() => {
    let alive = true
    void checkOnline().then(online => { if (alive) setOffline(!online) })
    const stop = onNetworkChange(online => setOffline(!online))
    return () => { alive = false; stop() }
  }, [])
  const shownMessages = useMemo(() => {
    if (!waitingRows.length) return messages
    // Its live copy can arrive before the server's answer does (a voice note's
    // without its sound): until the answer, the waiting bubble stands in its place.
    const waiting = new Map(waitingRows.map(w => [w.id.slice(PENDING_PREFIX.length), w]))
    const placed = new Set<string>()
    const rows = messages.map(m => {
      const w = waiting.get(m.id)
      if (!w) return m
      placed.add(m.id)
      return w
    })
    for (const [id, w] of waiting) if (!placed.has(id)) rows.push(w)
    return rows
  }, [messages, waitingRows])

  // ── Catch up: what was missed while the connection was down ───────────────
  // Live updates only carry what happens while connected. After the phone
  // slept, the laptop lid closed, or Wi-Fi gave way to mobile data, the open
  // chat used to stay at the last message it had seen until it was reopened.
  const catchingUp = useRef(false)
  const lastCaughtUp = useRef(0)
  const catchUpMessages = useCallback(async () => {
    const id = activeIdRef.current
    if (!id || id.startsWith('client:') || catchingUp.current) return
    catchingUp.current = true
    lastCaughtUp.current = Date.now()
    const startSeq = liveSeq.current
    try {
      // Marked read only if someone is looking at it.
      const looking = document.visibilityState === 'visible' && document.hasFocus()
      // From the chat's sync position: only what changed after it, edits and
      // deletions of older messages included. Too much changed, or no
      // position yet: the newest page, as before.
      const from = askFrom(syncAts.current.get(id))
      if (from) {
        const changes = await readChanges(id, from).catch(() => null)
        if (activeIdRef.current !== id) return
        if (changes?.ok && !changes.data.more) {
          const fresh = keepAttachmentUrls(changes.data.messages, messagesRef.current)
          if (fresh.length) setMessages(prev => applyChanges(prev, fresh))
          notePosition(id, changes.data.syncAt)
          if (looking) void markRead(id)
          return
        }
      }
      const res = await readMessages(id, null, looking ? { opening: true } : undefined)
      if (!res.ok || activeIdRef.current !== id) return
      const shown = messagesRef.current
      const fresh = keepAttachmentUrls(res.data.messages, shown)
      // Earlier pages stay only if the new page meets them; across a gap the page starts the chat afresh.
      const joined = overlaps(shown, fresh)
      setMessages(prev => mergeLatestPage(prev, fresh, { liveIds: liveSince(startSeq), keepOlder: joined }))
      if (!joined) setOlderCursor(res.data.nextCursor)
      notePosition(id, res.data.syncAt)
    } catch { /* still offline: the next reconnect tries again */ }
    finally { catchingUp.current = false }
  }, [liveSince, notePosition])

  // Have the chats most likely to be opened ready before they are tapped: the
  // unread ones, then the latest. A tap then shows the messages at once and
  // only brings them up to date. Read without "opening", so nothing is marked
  // read; one after another, after the list has settled, and not on a phone
  // that has asked to save data.
  const warmed = useRef(false)
  useEffect(() => {
    if (warmed.current || conversations.length === 0) return
    warmed.current = true
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
    if (saveData) return
    let stopped = false
    const timer = setTimeout(async () => {
      const ids = chatsToWarm(conversationsRef.current, id => messageCache.current.has(id) || activeIdRef.current === id)
      for (const id of ids) {
        if (stopped || document.visibilityState !== 'visible') return
        const res = await readMessages(id, null).catch(() => null)
        // Opened meanwhile: that open has the fuller, newer copy.
        if (!res?.ok || stopped || messageCache.current.has(id) || activeIdRef.current === id) continue
        messageCache.current.set(id, { messages: res.data.messages, cursor: res.data.nextCursor, stars: [], signedAt: Date.now() })
        notePosition(id, res.data.syncAt)
        keepPage(id, res.data.messages, res.data.nextCursor, [])
      }
    }, 1200)
    return () => { stopped = true; clearTimeout(timer) }
  }, [conversations.length, keepPage, notePosition])

  /** Put the list back on screen. Does not touch history — callers decide. */
  const clearPane = useCallback(() => {
    activeIdRef.current = null
    setActiveId(null)
    setThreadRootId(null)
    setWorkPanel('auto')
    setDetails(null)
    // A picture left open would stand over the list of chats.
    setViewer(null)
  }, [])

  // The address says to open a pane: a client's group of rooms needs nothing
  // loaded, any other pane is a chat.
  const showPane = useCallback((pane: string) => {
    if (refuseAddress(pane, 'history')) return
    if (pane.startsWith('client:')) {
      activeIdRef.current = pane
      setActiveId(pane)
      setWorkPanel('auto')
      return
    }
    openConversation(pane, { fromHistory: true })
  }, [openConversation, refuseAddress])
  const paneIsOpen = useCallback((pane: string) => activeIdRef.current === pane, [])
  const history = usePaneHistory({ onOpen: showPane, onClose: clearPane, isOpen: paneIsOpen })
  // openConversation runs before this hook exists, so it reaches it through a ref.
  useEffect(() => { paneHistory.current = history }, [history])

  /** Leaving the open chat for the list, from the Back button in the page. */
  const closePane = history.leave

  /** A client's rooms gathered in the pane — a step of its own, like a chat. */
  const openClientGroup = useCallback((pane: string) => {
    history.enter(pane, activeIdRef.current)
    activeIdRef.current = pane
    setActiveId(pane)
  }, [history])

  // Deep link (?c=, from a notification) — open that conversation once the list
  // has loaded, then take the id out of the address. A later notification
  // changes the address again and is opened again, even for the same chat and
  // even when this page is already showing; nothing re-opens it otherwise.
  useEffect(() => {
    if (!deepLinkId) { openedLink.current = null; return }
    if (openedLink.current === deepLinkId || conversations.length === 0) return
    // The router's copy of the address can lag the address bar; acting on a
    // stale one re-opened a chat the person had already moved on from.
    if (!linkStillCurrent(deepLinkId, window.location.search)) return
    if (!conversations.some(c => c.id === deepLinkId)) return
    if (refuseAddress(deepLinkId, 'link')) return
    openedLink.current = deepLinkId
    // The address already names this chat, so opening it adds no step of its
    // own. It also stays in the address now, which is what makes the open chat
    // survive a refresh and makes the link worth sending to someone.
    setTimeout(() => openConversation(deepLinkId, { fromHistory: true }), 0)
  }, [deepLinkId, conversations, openConversation, refuseAddress])

  // ── Realtime: ONE workspace-wide subscription (RLS scopes events to my
  //    conversations). Open conversation renders instantly; other rooms get
  //    live unread bumps + alerts — no more waiting on the 30s poll.
  useEffect(() => { activeIdRef.current = activeId }, [activeId])
  // Publish the active conversation globally so the app-wide DesktopNotifier
  // can suppress a native notification for the conversation I'm reading.
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).__cirqleActiveConv = activeId
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return () => { (window as any).__cirqleActiveConv = null }
  }, [activeId])
  useEffect(() => { conversationsRef.current = conversations }, [conversations])

  // Typing indicators: a broadcast topic per chat (see lib/chat/use-typing),
  // so "… is typing" shows in the open room, its header, and the list.
  const typingRoomIds = useMemo(() => {
    const ids = conversations.filter(c => c.isMember && !c.deletedAt).map(c => c.id)
    return activeId && ids.includes(activeId) ? [activeId, ...ids.filter(id => id !== activeId)] : ids
  }, [conversations, activeId])
  const { typing, sendTyping, stopTyping, clearTypist } = useChatTyping(typingRoomIds, me)
  const typingBy = useMemo(() => (activeId ? typing[activeId] ?? {} : {}), [typing, activeId])
  const broadcastTyping = useCallback(() => sendTyping(activeIdRef.current), [sendTyping])

  // Messages arriving in the open chat are marked read — once for a burst.
  // Each used to send its own request, and a page's requests are answered one
  // at a time: five quick messages put five writes ahead of my own reply.
  const readTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const markReadSoon = useCallback((convId: string) => {
    if (readTimers.current.has(convId)) return
    readTimers.current.set(convId, setTimeout(() => { readTimers.current.delete(convId); void markRead(convId) }, 900))
  }, [])
  useEffect(() => {
    const timers = readTimers.current
    return () => { for (const [convId, t] of timers) { clearTimeout(t); void markRead(convId) } timers.clear() }
  }, [])
  // A message that lands while the window is in the background has not been
  // seen: it stays unread (and counted) until someone is back looking at it.
  const unseenIn = useRef<string | null>(null)
  const isLooking = () => document.visibilityState === 'visible' && document.hasFocus()
  /** The chat's row in the list: what was said last, and when. Keeps the list in step without a reload. */
  const noteLastMessage = useCallback((convId: string, row: { kind: string; body: string; createdAt: string; senderCqid: string | null }, unseen = false) => {
    setConversations(prev => prev.map(c => c.id === convId
      ? { ...c, unread: unseen ? c.unread + 1 : c.unread,
          lastMessage: { body: row.kind === 'text' ? row.body : `[${row.kind}]`, senderName: null, senderCqid: row.senderCqid, createdAt: row.createdAt } }
      : c))
  }, [])
  useEffect(() => {
    let hiddenAt = 0
    const onBack = () => {
      if (!isLooking()) return
      const id = unseenIn.current
      if (id && id === activeIdRef.current) {
        unseenIn.current = null
        setConversations(prev => prev.map(c => (c.id === id && c.unread ? { ...c, unread: 0, mentionUnread: 0 } : c)))
        void markRead(id)
      }
    }
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return }
      // Away for a while: the connection may have dropped without saying so.
      if (hiddenAt && Date.now() - hiddenAt > 20_000 && Date.now() - lastCaughtUp.current > 5_000) void catchUpMessages()
      onBack()
    }
    const onOnline = () => {
      void catchUpMessages()
      void refreshList()
      // The other chats with something new: their copies on this device are
      // brought up to date too, so they open on what was missed.
      if (keepOnDeviceRef.current) {
        const ids = conversationsRef.current.filter(c => c.unread > 0 && c.id !== activeIdRef.current && !c.id.startsWith('client:')).map(c => c.id)
        if (ids.length) void syncStoredChats(me.employeeId, ids)
      }
    }
    window.addEventListener('focus', onBack)
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onBack)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [catchUpMessages, refreshList, me.employeeId])

  const [alerts, setAlerts] = useState<{ id: string; title: string; body: string; convId: string }[]>([])
  const [showMembers, setShowMembers] = useState(false)

  // Presence of whoever is on the other end of the open DM — drives the dot on
  // the header bubble and the "Active now" line beneath the name.
  const { presenceOf, available: presenceAvailable } = usePresence()
  const activePartnerId = active ? dmPartnerId(active, me.employeeId) : null
  const activePartner = presenceOf(activePartnerId)
  const onlineCount = active && active.type !== 'dm' && presenceAvailable
    ? active.members.filter(mb => !['offline', 'away'].includes(presenceOf(mb.employeeId).status)).length : 0

  const notifyIncoming = useCallback((convId: string, senderId: string | null, kind: string, body: string, mentionsMe = false, urgent = false) => {
    if (isChatHiddenNow(convId)) return   // a private chat, while the screen is being shared
    const conv = conversationsRef.current.find(c => c.id === convId)
    // Muted chats stay quiet; "mentions only" speaks up just for a mention. Urgent always gets through.
    if (!urgent && (conv?.notifyLevel === 'none' || (conv?.notifyLevel === 'mentions' && !mentionsMe))) return
    const member = conv?.members.find(mm => mm.employeeId === senderId)
    const sender = member ? showName(member.name, member.cqid) : 'New message'
    const where = conv ? (conv.type === 'dm' ? '' : ` in ${convDisplayName(conv)}`) : ''
    const preview = kind === 'voice' ? '🎤 Voice message' : kind === 'file' ? '📎 File' : kind === 'approval' ? '🟡 Approval request' : body.slice(0, 80)
    // Sound + system notification are owned app-wide by FloatingCommsWidget
    // (browser) and DesktopNotifier (Electron shell) — both mounted in the
    // dashboard layout and live on this page too. Playing them here as well
    // double-alerted. This page only adds its richer in-page toast:
    const alertId = crypto.randomUUID()
    setAlerts(prev => [...prev.slice(-2), { id: alertId, title: `${sender}${where}`, body: preview, convId }])
    setTimeout(() => setAlerts(prev => prev.filter(a => a.id !== alertId)), 6000)
  }, [showName, convDisplayName])

  // (System-notification permission is requested app-wide by
  // FloatingCommsWidget on the user's first click — a gesture-tied prompt,
  // which browsers are far less likely to auto-suppress than one on load.)

  useEffect(() => {
    const supabase = createClient()
    // Unique per mount — a static topic name gets reused (returns the same,
    // already-subscribed channel) if the previous mount's async removeChannel
    // hasn't finished yet, which throws under React Strict Mode's dev
    // double-effect remount.
    const channel = supabase
      .channel(`workspace-chat-${crypto.randomUUID()}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages' },
        (payload) => {
          const row = payload.new as Record<string, unknown>
          // A row Supabase would not let this connection read arrives empty.
          // It says nothing, so it must not be announced as a new message.
          if (!row.id || !row.conversation_id) return
          const convId = String(row.conversation_id)
          const mine = row.sender_id === me.employeeId
          if (!mine && row.sender_id) clearTypist(convId, String(row.sender_id))

          if (convId === activeIdRef.current) {
            if (row.parent_id) {
              if (!mine) setMessages(prev => prev.map(m => m.id === row.parent_id ? { ...m, replyCount: m.replyCount + 1 } : m))
              return // thread replies render in the thread panel
            }
            noteLive(String(row.id))
            setMessages(prev => {
              if (prev.some(m => m.id === row.id)) return prev
              // My own message, still shown as "sending": the saved row takes its
              // place where it stands. It used to be added as a second bubble
              // until the server's answer arrived.
              const twin = mine ? PENDING_PREFIX + String(row.id) : null
              if (twin && prev.some(m => m.id === twin)) {
                return prev.map(m => (m.id === twin ? { ...m, id: String(row.id), createdAt: String(row.created_at) } : m))
              }
              return [...prev, {
                id: String(row.id),
                conversationId: convId,
                senderId: (row.sender_id as string | null) ?? null,
                senderName: null,
                senderCqid: mine ? me.cqid : null,
                body: String(row.body ?? ''),
                kind: String(row.kind ?? 'text'),
                createdAt: String(row.created_at),
                editedAt: null,
                deletedAt: (row.deleted_at as string | null) ?? null,
                parentId: null,
                metadata: (row.metadata as Record<string, unknown>) ?? {},
                replyCount: 0,
                reactions: {},
                attachments: [],
                readerIds: [],
                deliveredIds: [],
                playedByIds: [],
              }]
            })
            const seenNow = mine || isLooking()
            if (!mine && seenNow) markReadSoon(convId)
            if (!seenNow) unseenIn.current = convId
            noteLastMessage(convId, { kind: String(row.kind ?? 'text'), body: String(row.body ?? ''), createdAt: String(row.created_at), senderCqid: mine ? me.cqid : null }, !seenNow)
            // Files, voice notes and stickers get their attachment row just after
            // the message row, so load them again until it is there. Mine too:
            // my other devices only learn of the message from this event.
            if (row.kind !== 'text') {
              void loadWithAttachment(() => getMessage(String(row.id))).then(res => {
                if (res.ok) setMessages(prev => prev.map(m => (m.id === res.data.id ? res.data : m)))
              })
            } else if (mine && mayBeSentForMe.current(String(row.id))) {
              // Under my name, but not written here: if someone sent it on my
              // behalf, the server's copy says who. The live row never does.
              void getMessage(String(row.id)).then(res => {
                if (res.ok && res.data.onBehalf) setMessages(prev => prev.map(m => (m.id === res.data.id ? { ...m, onBehalf: res.data.onBehalf } : m)))
              }, () => undefined)
            }
            return
          }

          // Message in ANOTHER conversation: live unread bump + alert.
          if (mine) {
            // Sent from my other device: the list still shows it as the latest.
            if (!row.parent_id) noteLastMessage(convId, { kind: String(row.kind ?? 'text'), body: String(row.body ?? ''), createdAt: String(row.created_at), senderCqid: me.cqid })
            return
          }
          // A chat I was only just added to is not in my list yet: read the
          // list first, so the notice has a name and opens somewhere.
          if (!conversationsRef.current.some(c => c.id === convId)) {
            void refreshList().then(() => {
              if (conversationsRef.current.some(c => c.id === convId)) notifyIncoming(convId, (row.sender_id as string | null) ?? null, String(row.kind ?? 'text'), String(row.body ?? ''), mentionsMe(row.metadata, me.employeeId), (row.metadata as { urgent?: boolean } | null)?.urgent === true)
            })
            return
          }
          setConversations(prev => prev.map(c => c.id === convId
            ? {
                ...c,
                unread: c.unread + 1,
                urgentUnread: c.urgentUnread || (row.metadata as { urgent?: boolean } | null)?.urgent === true,
                mentionUnread: (c.mentionUnread ?? 0) + (mentionsMe(row.metadata, me.employeeId) ? 1 : 0),
                lastMessage: {
                  body: String(row.kind ?? 'text') === 'text' ? String(row.body ?? '') : `[${row.kind}]`,
                  senderName: null, senderCqid: null,
                  createdAt: String(row.created_at),
                },
              }
            : c))
          notifyIncoming(convId, (row.sender_id as string | null) ?? null, String(row.kind ?? 'text'), String(row.body ?? ''),
            Array.isArray((row.metadata as { mentions?: string[] } | null)?.mentions)
              && (row.metadata as { mentions: string[] }).mentions.includes(me.employeeId),
            (row.metadata as { urgent?: boolean } | null)?.urgent === true)
        })
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'message_reads' },
        (payload) => {
          const row = payload.new as { message_id?: string; employee_id?: string; conversation_id?: string }
          if (!row.message_id || !row.employee_id) return
          if (row.conversation_id !== activeIdRef.current) return
          if (hiddenReadersRef.current.has(row.employee_id)) return
          // Anyone's message: every member sees who has seen it (lib/chat/seen-by).
          setMessages(prev => patchOne(prev, row.message_id!, m =>
            m.senderId !== row.employee_id && !m.readerIds.includes(row.employee_id!)
              ? { ...m, readerIds: [...m.readerIds, row.employee_id!] } : m))
        })
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'message_deliveries' },
        (payload) => {
          const row = payload.new as { message_id?: string; employee_id?: string; conversation_id?: string }
          if (!row.message_id || !row.employee_id) return
          if (row.conversation_id !== activeIdRef.current) return
          if (hiddenReadersRef.current.has(row.employee_id)) return
          setMessages(prev => patchOne(prev, row.message_id!, m =>
            m.senderId === me.employeeId && !m.deliveredIds.includes(row.employee_id!)
              ? { ...m, deliveredIds: [...m.deliveredIds, row.employee_id!] } : m))
        })
      .on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'messages' },
        (payload) => {
          const row = payload.new as Record<string, unknown>
          if (row.conversation_id !== activeIdRef.current) return
          setMessages(prev => patchOne(prev, String(row.id), m => ({
            ...m,
            body: String(row.body ?? ''),
            deletedAt: (row.deleted_at as string | null) ?? null,
            editedAt: (row.edited_at as string | null) ?? null,
            metadata: (row.metadata as Record<string, unknown>) ?? m.metadata,
          })))
        })
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'message_plays' },
        (payload) => {
          const row = payload.new as { message_id?: string; employee_id?: string; conversation_id?: string }
          if (!row.message_id || !row.employee_id) return
          if (row.conversation_id !== activeIdRef.current) return
          if (hiddenReadersRef.current.has(row.employee_id)) return
          setMessages(prev => patchOne(prev, row.message_id!, m =>
            m.senderId === me.employeeId && !m.playedByIds.includes(row.employee_id!)
              ? { ...m, playedByIds: [...m.playedByIds, row.employee_id!] } : m))
        })
    // Joined again after a drop: read what was missed meanwhile.
    let joinedBefore = false
    channel.subscribe(status => {
      if (status !== 'SUBSCRIBED') return
      if (joinedBefore) { void catchUpMessages(); void refreshList() }
      joinedBefore = true
    })
    return () => { void supabase.removeChannel(channel) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.employeeId, me.cqid])

  // Reactions live in their own table, which the database does not send live:
  // whoever reacts says so on the chat's own topic, and everyone with the chat
  // open reads that one message again. (They used to appear only on reopening.)
  useEffect(() => onMessageChanged((conversationId, messageId) => {
    if (conversationId !== activeIdRef.current) return
    void getMessage(messageId).then(res => {
      if (res.ok && activeIdRef.current === conversationId) setMessages(prev => patchOne(prev, res.data.id, () => res.data))
    }).catch(() => undefined)
  }), [])

  const memberNames = useMemo(() => {
    const map = new Map<string, string>()
    active?.members.forEach(m => map.set(m.employeeId, showName(m.name, m.cqid)))
    return map
  }, [active, showName])
  /** The picture each member chose, if any. */
  const memberAvatars = useMemo(() => {
    const map = new Map<string, string>()
    active?.members.forEach(m => { if (m.avatarUrl) map.set(m.employeeId, m.avatarUrl) })
    return map
  }, [active])
  const myPicture = useMemo(() => {
    if (myPictureSaved !== undefined) return myPictureSaved
    for (const c of conversations) {
      const mine = c.members.find(m => m.employeeId === me.employeeId)
      if (mine) return mine.avatarUrl ?? null
    }
    return null
  }, [myPictureSaved, conversations, me.employeeId])

  // ── Actions ────────────────────────────────────────────────────────────────
  const handleSendRoot = useCallback(async (text: string, opts?: { urgent?: boolean }): Promise<boolean> => {
    const convId = activeId
    if (!convId) return false
    if (sendAs && opts?.urgent) throw new Error('An urgent message cannot be sent for someone else.')
    stopTyping(convId)
    const replySnap = replyTo
    const replyToId = replySnap?.id ?? null
    // The message's id is chosen here. Sent twice (a retry after a dropped
    // connection), the server keeps one; and the live copy of my own message
    // is recognised as this bubble instead of being drawn beside it.
    const replySnapshot = replySnap ? {
      messageId: replySnap.id, senderId: replySnap.senderId,
      senderName: replySnap.senderName ?? '', senderCqid: replySnap.senderCqid ?? '',
      kind: replySnap.kind, preview: replySnap.kind === 'text' ? replySnap.body.slice(0, 90) : replySnap.kind,
    } : null
    // Into the outbox: on screen at once with a clock, kept on the device, and
    // sent now — or, with no connection, by itself when it is back. The quote
    // bar goes with it, as the bubble now carries it.
    queueOutboxMessage({
      id: crypto.randomUUID(), owner: me.employeeId, conversationId: convId, kind: 'text',
      createdAt: new Date().toISOString(), body: text, replyToId, replyTo: replySnapshot, urgent: !!opts?.urgent,
      sendAs, focus: roomFocus,
    })
    if (replySnap) setReplyTo(current => (current?.id === replyToId ? null : current))
    return true
  }, [activeId, replyTo, me.employeeId, stopTyping, sendAs, roomFocus])

  // A waiting message has been saved: its bubble becomes the saved one where it
  // stands, the chat list shows it, and an urgent one says who it can reach.
  useEffect(() => onOutboxSent((item, saved) => {
    // A reply inside a thread: the thread's own panel shows it; here its count goes up.
    if (item.parentId) {
      if (activeIdRef.current === item.conversationId) setMessages(prev => prev.map(m => (m.id === item.parentId ? { ...m, replyCount: m.replyCount + 1 } : m)))
      return
    }
    noteLive(saved.id)
    if (activeIdRef.current === item.conversationId) setMessages(prev => settleMessage(prev, saved))
    noteLastMessage(item.conversationId, { kind: item.kind, body: item.body, createdAt: saved.createdAt, senderCqid: item.sendAs?.cqid ?? me.cqid })
    // Urgent can only ring a device that was set up for alerts — say how many.
    const reach = saved.urgentReach
    if (reach) {
      flash(reach.reachable >= reach.people
        ? `Urgent sent. All ${reach.people} can be alerted on a phone or browser.`
        : `Urgent sent, but only ${reach.reachable} of ${reach.people} can be alerted. The rest have not turned on notifications and will see it when they open Cirqle.`, 9000)
    }
  }), [noteLive, noteLastMessage, flash, me.cqid])

  // Keep only failed attachments queued for retry; never resend files already stored.
  const handleUploadMany = useCallback(async (files: File[], caption: string, opts?: { original?: boolean }): Promise<{ ok: boolean; captionSent: boolean }> => {
    if (!activeId || !files.length) return { ok: false, captionSent: false }
    // Only words and voice notes go on someone's behalf: a file sent now would
    // quietly go under my own name, so it is held back and said.
    if (sendAs) { flash('Files cannot be sent for someone else. Switch "Send as" to Me to send them.', 6000); return { ok: false, captionSent: false } }
    // Full quality asked for this send, or every picture here is kept (client rooms, print work).
    const keepOriginal = !!opts?.original || !!conversationsRef.current.find(c => c.id === activeId)?.keepOriginals
    if (uploadBatch.current) throw new Error('An attachment batch is already sending.')
    const batch = { cancelled: false, abort: new AbortController() }
    uploadBatch.current = batch
    const convId = activeId
    const failed: File[] = []
    let failure = ''
    let captionSent = false
    // With no connection a picture or file is kept on the device and sent when
    // it is back, like a message (lib/chat/outbox). The caption rides on the first.
    const keepForLater = (file: File): boolean => {
      if (file.size > OUTBOX_MAX_FILE_BYTES) return false
      queueOutboxMessage({
        id: crypto.randomUUID(), owner: me.employeeId, conversationId: convId, kind: 'file',
        createdAt: new Date().toISOString(), body: captionSent ? '' : caption, replyToId: null,
        file: { blob: file, name: file.name, mimeType: file.type || '', keepOriginal },
        focus: roomFocus,
      })
      captionSent = true
      return true
    }
    try {
      for (let i = 0; i < files.length; i++) {
        if (!batch.cancelled && typeof navigator !== 'undefined' && navigator.onLine === false) {
          if (keepForLater(files[i])) continue
          failed.push(files[i])
          failure = 'It is too large to keep until the connection is back.'
          continue
        }
        if (batch.cancelled) {
          failed.push(...files.slice(i))
          break
        }
        const original = files[i]
        // "Sending 2 of 3" while several go, the name while one does, and a
        // percentage once a file is big enough for the wait to be noticeable.
        const label = files.length > 1 ? `Sending ${i + 1} of ${files.length}` : `Sending ${original.name}`
        if (activeIdRef.current === convId) setUploading(`${label}…`)
        try {
          // A screenshot or photo is made small first: a fraction of the bytes,
          // no visible difference in a chat. The untouched file goes too when
          // full quality was asked for — shown small, saved in full (Save HD).
          const prepared = await prepareChatImage(original)
          const file = prepared.file
          const progress = (part: string) => (fraction: number) => {
            if (activeIdRef.current === convId) setUploading(`${label}${part}… ${Math.round(fraction * 100)}%`)
          }
          const storagePath = await uploadChatFile({
            conversationId: convId, file, fileName: file.name,
            signal: batch.abort.signal, onProgress: progress(''),
          })
          let originalStoragePath: string | null = null
          if (keepOriginal && prepared.original) {
            if (activeIdRef.current === convId) setUploading(`${label} (full quality)…`)
            originalStoragePath = await uploadChatFile({
              conversationId: convId, file: prepared.original, fileName: prepared.original.name,
              signal: batch.abort.signal, onProgress: progress(' (full quality)'),
            })
          }
          // Stop was pressed while the file was going up: it is not posted.
          if (batch.cancelled) { failed.push(...files.slice(i)); break }
          const res = await sendFileMessage({ conversationId: convId, storagePath, fileName: file.name,
            mimeType: file.type || null, sizeBytes: file.size, caption: captionSent ? '' : caption,
            originalStoragePath, originalSizeBytes: originalStoragePath ? prepared.original!.size : null,
            width: prepared.width, height: prepared.height, focusThreadId: roomFocus?.threadId ?? null })
          if (!res.ok) throw new Error(res.error)
          captionSent = true
          // The realtime echo of my own row usually lands first, without its
          // attachment link; the server's answer has it, so it takes that row's place.
          noteLive(res.data.id)
          if (activeIdRef.current === convId) setMessages(prev => upsertMessage(prev, res.data))
        } catch (error) {
          // The connection went while it was on its way: it waits in the outbox.
          if (!batch.cancelled && sendNeverArrived(error) && keepForLater(original)) continue
          failed.push(original)
          failure = error instanceof Error ? error.message : 'Could not send attachment.'
        }
      }
    } finally {
      uploadBatch.current = null
      if (activeIdRef.current === convId) { setUploading(null); setPendingFiles(failed) }
    }
    if (failed.length) flash(`${failed.length} attachment${failed.length === 1 ? '' : 's'} not sent. ${failure} ${activeIdRef.current === convId ? 'Use Send to retry.' : 'Reattach the unsent files in that chat.'}`, 7000)
    return { ok: failed.length === 0, captionSent }
  }, [activeId, flash, noteLive, me.employeeId, sendAs, roomFocus])

  const handleVoice = useCallback((rec: VoiceRecording, recordedIn?: string) => {
    // The chat whose composer recorded it, whatever is open by the time it is sent.
    const convId = recordedIn ?? activeId
    if (!convId) return
    const replySnap = replyTo
    setReplyTo(null)
    // Into the outbox with its recording: the bubble is there at once and can
    // be played; the sound is kept on the device until the server has it, so a
    // note recorded with no connection is sent when it is back, not lost.
    queueOutboxMessage({
      id: crypto.randomUUID(), owner: me.employeeId, conversationId: convId, kind: 'voice',
      createdAt: new Date().toISOString(), body: '', replyToId: replySnap?.id ?? null,
      replyTo: replySnap ? {
        messageId: replySnap.id, senderId: replySnap.senderId,
        senderName: replySnap.senderName ?? '', senderCqid: replySnap.senderCqid ?? '',
        kind: replySnap.kind, preview: replySnap.kind === 'text' ? replySnap.body.slice(0, 90) : replySnap.kind,
      } : null,
      voice: { blob: rec.blob, mimeType: rec.mimeType, durationMs: rec.durationMs, peaks: rec.peaks },
      // Only in the chat the choice was made in.
      sendAs: sendAs && convId === activeId ? sendAs : null,
      focus: convId === activeId ? roomFocus : null,
    })
  }, [activeId, replyTo, me.employeeId, sendAs, roomFocus])

  const handleReact = useCallback((messageId: string, emoji: string, stickerUrl?: string) => {
    // Optimistic toggle
    setMessages(prev => prev.map(m => {
      if (m.id !== messageId) return m
      const mine = (m.reactions[emoji] ?? []).includes(me.employeeId)
      const next = { ...m.reactions }
      next[emoji] = mine
        ? (next[emoji] ?? []).filter(id => id !== me.employeeId)
        : [...(next[emoji] ?? []), me.employeeId]
      if (next[emoji].length === 0) delete next[emoji]
      // A sticker reaction carries its picture so it shows before the next refresh.
      const sid = stickerUrl ? stickerIdOf(emoji) : null
      const stickers = sid ? { ...(m.stickers ?? {}), [sid]: stickerUrl! } : m.stickers
      return { ...m, reactions: next, stickers }
    }))
    const convId = activeIdRef.current
    runAction(async () => {
      let failure = ''
      try {
        const res = await toggleReaction(messageId, emoji)
        if (res.ok) { if (convId) announceMessageChanged(convId, messageId); return }
        failure = res.error
      } catch { failure = 'No connection.' }
      // Not saved: show what the server has instead of a reaction that is not there.
      flash(`Reaction not saved. ${failure}`)
      const fresh = await getMessage(messageId).catch(() => null)
      if (fresh?.ok) setMessages(prev => patchOne(prev, messageId, () => fresh.data))
    })
  }, [me.employeeId, flash])

  /** Give, swap or take back my super reaction. Shown at once; the server's list then replaces it. */
  const handleSuper = useCallback((messageId: string, kind: SuperKind) => {
    const withList = (m: ChatMessage, list: ReturnType<typeof readSuperReactions>): ChatMessage => {
      const metadata = { ...m.metadata }
      if (list.length) metadata.superReactions = list
      else delete metadata.superReactions
      return { ...m, metadata }
    }
    setMessages(prev => prev.map(m => m.id === messageId
      ? withList(m, applySuperToggle(readSuperReactions(m.metadata), { employeeId: me.employeeId, cqid: me.cqid }, kind, new Date().toISOString()))
      : m))
    runAction(async () => {
      const res = await toggleSuperReaction(messageId, kind)
      if (res.ok) { setMessages(prev => prev.map(m => (m.id === messageId ? withList(m, res.data) : m))); return }
      flash(res.error)
      const fresh = await getMessage(messageId)
      if (fresh.ok) setMessages(prev => prev.map(m => (m.id === messageId ? fresh.data : m)))
    })
  }, [me.employeeId, me.cqid, flash])

  const sendStickerTo = useCallback((sticker: Sticker) => {
    const conversationId = activeId
    if (!conversationId) return
    if (sendAs) { flash('Stickers cannot be sent for someone else. Switch "Send as" to Me first.', 6000); return }
    bumpSticker(sticker.id)
    runAction(async () => {
      const res = await sendSticker(conversationId, sticker.id)
      if (!res.ok) { flash(res.error); return }
      noteLive(res.data.id)
      // Realtime has usually added it already, without its picture: take the server's full copy.
      // Only into the chat it was sent to.
      if (activeIdRef.current === conversationId) setMessages(prev => upsertMessage(prev, res.data))
    })
  }, [activeId, flash, noteLive, sendAs])

  const showMessage = useCallback((messageId: string): boolean => {
    const el = document.getElementById(`msg-${messageId}`)
    if (!el) return false
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightId(messageId)
    setTimeout(() => setHighlightId(h => (h === messageId ? null : h)), 1600)
    return true
  }, [])

  const handleJoin = useCallback((id: string) => {
    runAction(async () => {
      const res = await joinChannel(id)
      if (res.ok) { await refreshList(); openConversation(id) }
      else flash(res.error)
    })
  }, [refreshList, openConversation, flash])

  const [renameTarget, setRenameTarget] = useState<ChatConversation | null>(null)
  const [typeTarget, setTypeTarget] = useState<ChatConversation | null>(null)
  const [lifecycleTarget, setLifecycleTarget] = useState<{ conv: ChatConversation; action: 'archive' | 'delete' } | null>(null)
  /** "Clear chat" waiting for a yes. */
  const [clearTarget, setClearTarget] = useState<ChatConversation | null>(null)
  const doClearChat = (conv: ChatConversation) => {
    setClearTarget(null)
    runAction(async () => {
      const res = await clearChat(conv.id)
      if (!res.ok) { flash(res.error); return }
      messageCache.current.delete(conv.id)
      void dropChatPage(me.employeeId, conv.id)
      if (activeIdRef.current === conv.id) { setMessages([]); setOlderCursor(null); setUnreadFromId(null) }
      patchConversation(conv.id, { clearedAt: res.data.clearedAt, lastMessage: null, unread: 0, mentionUnread: 0, manuallyUnread: false })
      flash(`Chat cleared for you. You can restore it for ${CLEAR_UNDO_DAYS} days.`, 4000)
    })
  }
  const doUndoClear = (conv: ChatConversation) => {
    runAction(async () => {
      const res = await undoClearChat(conv.id)
      if (!res.ok) { flash(res.error); return }
      messageCache.current.delete(conv.id)
      void dropChatPage(me.employeeId, conv.id)
      patchConversation(conv.id, { clearedAt: res.data.clearedAt })
      if (activeIdRef.current === conv.id) {
        const page = await getMessages(conv.id, null)
        if (page.ok && activeIdRef.current === conv.id) { setMessages(page.data.messages); setOlderCursor(page.data.nextCursor) }
      }
      void refreshList()
      flash('Messages restored')
    })
  }
  const [showArchive, setShowArchive] = useState(false)
  const askDeleteConv = (conv: ChatConversation) => setLifecycleTarget({ conv, action: 'delete' })

  const handleLoadOlder = useCallback(() => {
    if (!activeId || !olderCursor || loadingOlder.current) return
    loadingOlder.current = true
    setOlderBusy(true)
    const convId = activeId
    void (async () => {
      try {
        const res = await readMessages(convId, olderCursor)
        if (res.ok && activeIdRef.current === convId) {
          setMessages(prev => {
            const have = new Set(prev.map(m => m.id))
            return [...res.data.messages.filter(m => !have.has(m.id)), ...prev]
          })
          setOlderCursor(res.data.nextCursor)
        }
      } catch { /* offline: scrolling to the top again asks again */ }
      finally {
        // A failed read used to leave this set for good: no earlier message loaded until the chat was reopened.
        if (activeIdRef.current === convId) { loadingOlder.current = false; setOlderBusy(false) }
      }
    })()
  }, [activeId, olderCursor])

  // Jump to a message that may not be loaded yet: keep loading earlier pages
  // (a bounded number of times) until it is on screen.
  const jumpToMessage = useCallback((messageId: string) => {
    if (showMessage(messageId)) return
    pendingJump.current = { id: messageId, tries: 0 }
    handleLoadOlder()
  }, [showMessage, handleLoadOlder])
  const openAndJump = useCallback((conversationId: string, messageId: string) => {
    if (activeIdRef.current !== conversationId) openConversation(conversationId)
    pendingJump.current = { id: messageId, tries: 0 }
  }, [openConversation])
  useEffect(() => {
    const job = pendingJump.current
    if (!job || !messages.length) return
    const t = setTimeout(() => {
      if (showMessage(job.id)) { pendingJump.current = null; return }
      if (olderCursor && job.tries < 8) { job.tries++; handleLoadOlder() }
      else { pendingJump.current = null; flash('That message is too far back to open from here.') }
    }, 60)
    return () => clearTimeout(t)
  }, [messages, olderCursor, showMessage, handleLoadOlder, flash])

  const { scrollerRef, contentRef, topRef, onScroll: onListScroll, newBelow, showJump, toBottom } = useChatScroll({
    conversationId: activeId, rows: shownMessages, meId: me.employeeId,
    markerId: unreadFromId ? 'chat-unread-marker' : null,
    onReachTop: handleLoadOlder,
  })
  // Dragging the messages down puts the keyboard away (WhatsApp's gesture).
  useDragHidesKeyboard(scrollerRef, activeId)

  // ── Message actions (menu) ──
  const messageText = (m: ChatMessage) =>
    m.kind === 'voice' ? (typeof m.metadata.transcript === 'string' ? m.metadata.transcript : '') : m.body
  const copyMessage = useCallback(async (m: ChatMessage) => {
    const text = messageText(m) || m.attachments[0]?.fileName || ''
    flash(text && await writeClipboard(text) ? 'Copied' : 'Nothing to copy')
  }, [flash])
  const starMessage = useCallback(async (m: ChatMessage) => {
    const res = await toggleStar(m.id)
    if (!res.ok) { flash(res.error); return }
    setStarredIds(prev => { const next = new Set(prev); if (res.data.starred) next.add(m.id); else next.delete(m.id); return next })
    flash(res.data.starred ? 'Starred' : 'Star removed')
  }, [flash])
  const pinMessage = useCallback(async (m: ChatMessage) => {
    const res = await togglePinMessage(m.id)
    if (!res.ok) { flash(res.error); return }
    // The realtime update carries this to everyone; apply it here at once.
    setMessages(prev => prev.map(x => {
      if (x.id !== m.id) return x
      const metadata = { ...x.metadata }
      if (res.data.pinned) metadata.pinned = { by: me.cqid, byId: me.employeeId, at: new Date().toISOString() }
      else delete metadata.pinned
      return { ...x, metadata }
    }))
    flash(res.data.pinned ? 'Pinned for everyone in this chat' : 'Unpinned')
  }, [flash, me.cqid, me.employeeId])
  const voteOn = useCallback(async (m: ChatMessage, optionIds: string[]) => {
    const res = await votePoll(m.id, optionIds)
    if (!res.ok) { flash(res.error); return }
    setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, metadata: { ...x.metadata, poll: res.data } } : x)))
  }, [flash])
  const runCatchUp = useCallback((conversationId: string) => {
    setCatchUp(c => (c && c.conversationId === conversationId ? { ...c, loading: true, error: undefined } : c))
    runAction(async () => {
      const res = await catchUpSummary(conversationId)
      setCatchUp(c => {
        if (!c || c.conversationId !== conversationId) return c
        return res.ok ? { ...c, loading: false, data: res.data } : { ...c, loading: false, error: res.error }
      })
    })
  }, [])
  /** A message waiting for "Delete?" to be answered: one stray tap must not remove it. */
  const [deleteTarget, setDeleteTarget] = useState<ChatMessage | null>(null)
  const removeMessage = useCallback((m: ChatMessage) => setDeleteTarget(m), [])
  const doRemoveMessage = useCallback((m: ChatMessage) => {
    setDeleteTarget(null)
    // Gone from my screen at once; put back if the server says no.
    setMessages(prev => patchOne(prev, m.id, x => ({ ...x, deletedAt: x.deletedAt ?? new Date().toISOString() })))
    runAction(async () => {
      let failure = ''
      try {
        const res = await deleteMessage(m.id)
        if (res.ok) return
        failure = res.error
      } catch { failure = 'No connection. Try again.' }
      setMessages(prev => patchOne(prev, m.id, x => ({ ...x, deletedAt: m.deletedAt })))
      flash(failure)
    })
  }, [flash])
  /** Approve, or ask for changes on, someone's design or file right on the bubble. */
  const decide = useCallback((m: ChatMessage, status: MessageDecisionStatus) => {
    const before = m.metadata.decision
    const guess: MessageDecision = { status, byId: me.employeeId, byCqid: me.cqid, at: new Date().toISOString() }
    setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, metadata: { ...x.metadata, decision: guess } } : x)))
    if (status === 'changes') setReplyTo(m)
    runAction(async () => {
      const res = await decideOnMessage(m.id, status)
      if (!res.ok) {
        setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, metadata: { ...x.metadata, decision: before } } : x)))
        flash(res.error)
        return
      }
      setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, metadata: { ...x.metadata, decision: res.data } } : x)))
      flash(status === 'approved' ? 'Approved' : 'Changes requested. Say what to change.')
    })
  }, [flash, me.employeeId, me.cqid])
  /** Tapped Approve or Needs changes by mistake: take it back. */
  const undoDecide = useCallback((m: ChatMessage) => {
    const before = m.metadata.decision
    const strip = (x: ChatMessage) => { const meta = { ...x.metadata }; delete meta.decision; return { ...x, metadata: meta } }
    setMessages(prev => prev.map(x => (x.id === m.id ? strip(x) : x)))
    runAction(async () => {
      const res = await undoDecision(m.id)
      if (!res.ok) {
        setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, metadata: { ...x.metadata, decision: before } } : x)))
        flash(res.error)
        return
      }
      flash('Withdrawn')
    })
  }, [flash])
  /** Only posts the sender marks "for approval" carry Approve / Needs changes. */
  const askApproval = useCallback((m: ChatMessage, on: boolean) => {
    const patch = (x: ChatMessage) => { const meta = { ...x.metadata }; if (on) meta.askApproval = true; else delete meta.askApproval; return { ...x, metadata: meta } }
    setMessages(prev => prev.map(x => (x.id === m.id ? patch(x) : x)))
    runAction(async () => {
      const res = await setAskForApproval(m.id, on)
      if (!res.ok) {
        setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, metadata: m.metadata } : x)))
        flash(res.error)
        return
      }
      flash(on ? 'Asked for approval' : 'No longer asking for approval')
    })
  }, [flash])
  const react = useCallback((messageId: string, emoji: string) => { rememberEmoji(emoji); handleReact(messageId, emoji) }, [handleReact])

  /**
   * One tap to a person's direct chat — from their name, their picture, an
   * @mention, or "Reply privately" (which carries the message in as a quote).
   */
  const openDmWith = useCallback(async (employeeId: string, quote?: { from: ChatMessage; room: string }) => {
    if (!employeeId || employeeId === me.employeeId) return
    try {
      const res = await getOrCreateDm(employeeId)
      if (!res.ok) { flash(res.error); return }
      if (quote) {
        const text = quote.from.kind === 'voice' ? '🎤 voice message' : quote.from.kind === 'file' ? '📎 file' : quote.from.body.slice(0, 200)
        const who = quote.from.senderCqid ? showName(null, quote.from.senderCqid) : 'you'
        draftStore.set(`${me.employeeId}:${res.data.id}:main`, `> ${who} in #${quote.room}: ${text}\n\n`)
        setDraftVersion(value => value + 1)
      }
      if (!conversationsRef.current.some(c => c.id === res.data.id)) await refreshList()
      openConversation(res.data.id)
    } catch { flash('Could not open that chat.') }
  }, [me.employeeId, flash, showName, refreshList, openConversation])

  /**
   * "Notify again": the message is posted once more as a reminder that quotes
   * it, and the chosen people's phones get an alert. A picker asks who:
   * ticked at first are whoever has not seen my own message, or everyone but
   * me and the sender for someone else's — and any member can be picked or
   * left out.
   */
  const [notifyFor, setNotifyFor] = useState<{ m: ChatMessage; room: ChatConversation; ticked: string[] } | null>(null)
  const notifyAgain = (m: ChatMessage, room: ChatConversation) => {
    const others = room.members.map(x => x.employeeId).filter(id => id !== me.employeeId)
    if (others.length === 0) { flash('There is nobody else to notify'); return }
    setNotifyFor({ m, room, ticked: notifyDefaults(m, others, me.employeeId) })
  }
  const sendNotify = (m: ChatMessage, room: ChatConversation, targets: string[]) => {
    if (targets.length === 0) return
    const preview = (messageText(m) || m.attachments[0]?.fileName || (m.kind === 'voice' ? 'Voice message' : '')).replace(/\s+/g, ' ').slice(0, 120)
    runAction(async () => {
      try {
        const res = await createReminder(room.id, {
          title: preview ? `Please see: ${preview}` : 'Please see this message', remindAt: null, ring: false,
          messageId: m.id, recipients: targets,
        })
        if (!res.ok) { flash(res.error); return }
        flash(`Notified ${targets.length === 1 ? nameOfId(targets[0]) : `${targets.length} people`}`)
      } catch { flash('Could not notify them. Try again.') }
    })
  }

  /**
   * The press-and-hold menu, kept short: the four everyday actions as big
   * icon tiles, Pin and Delete as rows, everything else behind "More".
   */
  const menuItems = (m: ChatMessage): SheetItem[] => {
    const mine = m.senderId === me.employeeId
    const isPoll = !!m.metadata.poll
    const forwardable = ['text', 'file', 'voice'].includes(m.kind) && !isPoll
    const room = conversations.find(c => c.id === m.conversationId)
    const starred = starredIds.has(m.id)

    // Everyday actions, most used first. The first four become tiles.
    const everyday: SheetItem[] = [{ key: 'reply', label: 'Reply', icon: CornerUpLeft, onSelect: () => { focusComposer(); setReplyTo(m) } }]
    if (messageText(m) || m.attachments.length) everyday.push({ key: 'copy', label: 'Copy', icon: Copy, onSelect: () => void copyMessage(m) })
    if (forwardable) everyday.push({ key: 'forward', label: 'Forward', icon: Forward, onSelect: () => setForwardIds([m.id]) })
    if (mine && m.kind === 'text' && !isPoll) everyday.push({ key: 'edit', label: 'Edit', icon: Pencil, onSelect: () => { focusComposer(); setEditingId(m.id) } })
    // Delete sits with them as a tile, so it is one tap away like Reply and Edit:
    // my own messages, and anyone's for an admin.
    const deletable = (mine || isAdmin || m.onBehalf?.byId === me.employeeId) && !m.deletedAt && m.kind !== 'system'
    const tiles = everyday.slice(0, 4).map(it => ({ ...it, tier: 'top' as const }))
    if (deletable) tiles.push({ key: 'delete', label: 'Delete', icon: Trash2, danger: true, tier: 'top', onSelect: () => removeMessage(m) })
    const items: SheetItem[] = [...tiles, ...everyday.slice(4)]
    items.push({ key: 'star', label: starred ? 'Unstar' : 'Star', icon: Star, onSelect: () => void starMessage(m) })

    items.push({ key: 'pin', label: m.metadata.pinned ? 'Unpin' : 'Pin', icon: m.metadata.pinned ? PinOff : Pin, onSelect: () => void pinMessage(m) })
    // One tap: ping again whoever still needs to see it (my message: those who have not seen it).
    if (room && room.isMember && room.category !== 'self' && !m.deletedAt && !m.id.startsWith('tmp-')) {
      items.push({ key: 'notify', label: 'Notify again', icon: BellRing, onSelect: () => notifyAgain(m, room) })
    }
    // Approval: only when it is wanted. The sender asks; others decide; a decision can be taken back.
    {
      const decision = (m.metadata.decision ?? null) as MessageDecision | null
      const reviewable = m.attachments.length > 0 && !readSticker(m.metadata) && !m.deletedAt && !m.id.startsWith('tmp-')
        && !!room && room.isMember && room.category !== 'self'
      if (decision && decision.byId === me.employeeId) {
        items.push({ key: 'undo-decision', label: decision.status === 'approved' ? 'Undo approval' : 'Undo changes request', icon: Undo2, onSelect: () => undoDecide(m) })
      } else if (reviewable && !decision && mine) {
        const asked = m.metadata.askApproval === true
        items.push({ key: 'ask-approval', label: asked ? 'Stop asking for approval' : 'Ask for approval', icon: CheckCircle2, onSelect: () => askApproval(m, !asked) })
      } else if (reviewable && !decision && !mine) {
        items.push({ key: 'approve', label: 'Approve', icon: CheckCircle2, tier: 'more', onSelect: () => decide(m, 'approved') })
        items.push({ key: 'changes', label: 'Needs changes', icon: PencilLine, tier: 'more', onSelect: () => decide(m, 'changes') })
      }
    }

    // Rarely used: behind "More".
    items.push({ key: 'thread', label: 'Reply in thread', icon: Reply, tier: 'more', onSelect: () => setThreadRootId(m.id) })
    if (!mine && m.senderId && room && room.type !== 'dm' && room.category !== 'self') {
      const senderId = m.senderId
      items.push({ key: 'private', label: 'Reply privately', icon: MessageCircle, tier: 'more', onSelect: () => void openDmWith(senderId, { from: m, room: convDisplayName(room) }) })
    }
    if (canMakeRequests && messageText(m)) items.push({ key: 'request', label: 'Make a request', icon: ClipboardList, tier: 'more', onSelect: () => setRequestFrom(m) })
    // Posted in the client's room but it belongs to a request or task: move it there.
    // The server checks it is the sender or a room manager.
    if (room?.clientId && room.isMember && !m.parentId && m.kind !== 'system' && !m.deletedAt && !m.id.startsWith('tmp-')
      && (mine || isAdmin || room.canRename)) {
      items.push({ key: 'move', label: 'Move to request / task', icon: FolderInput, tier: 'more', onSelect: () => setMoveFrom(m) })
    }
    if (room && room.isMember && room.category !== 'self') {
      items.push({ key: 'remind', label: 'Remind later…', icon: Clock, tier: 'more', onSelect: () => {
        const preview = (messageText(m) || m.attachments[0]?.fileName || (m.kind === 'voice' ? 'Voice message' : '')).slice(0, 90)
        const design = m.attachments.length > 0 && !messageText(m)
        setReminderFor({ text: design ? 'Review and approve this design' : preview ? `Review and approve: ${preview}` : '', about: { messageId: m.id, who: showName(m.senderName, m.senderCqid), preview } })
      } })
    }
    {
      // A picture or video: share it (Instagram, WhatsApp, a client) or save it in the best quality there is.
      const media = m.attachments.find(a => (a.mimeType?.startsWith('image/') || a.mimeType?.startsWith('video/')) && a.url)
      if (media && !m.deletedAt && !readSticker(m.metadata)) {
        const ref = { id: media.id, name: media.fileName, mimeType: media.mimeType, originalUrl: media.originalUrl ?? null, url: media.url }
        const report = (p: Promise<ShareOutcome>) => p.then(r => {
          if (r === 'gallery') flash('Saved to your gallery')
          else if (r === 'denied') flash('Allow Cirqle to save photos in the phone\'s settings, then try again.')
          else if (r === 'failed') flash('Could not save the file. Try again.')
          else if (r === 'retry') flash('Ready — tap it again.')
        }, e => flash(e instanceof Error ? e.message : 'Could not save the file. Try again.'))
        items.push({ key: 'share', label: 'Share', icon: Share2, onSelect: () => void report(shareAttachment(ref)) })
        items.push({ key: 'save', label: media.originalUrl ? 'Save HD' : 'Save', icon: Download, onSelect: () => void report(saveAttachment(ref)) })
      }
    }
    {
      // A sticker, or any small picture, can go into my own sticker library.
      const pic = m.attachments.find(a => a.mimeType?.startsWith('image/') && (a.sizeBytes ?? 0) <= MAX_STICKER_BYTES)
      if (pic && !m.deletedAt) {
        const isSticker = !!readSticker(m.metadata)
        if (!(isSticker && m.senderId === me.employeeId)) items.push({
          key: 'sticker', label: 'Save as sticker', icon: StickerIcon, tier: 'more',
          onSelect: () => { void saveAttachmentAsSticker(pic.id).then(r => flash(r.ok ? 'Saved to your stickers' : r.error)) },
        })
      }
    }
    if (canSeeReceipts(m, room, me.employeeId)) items.push({ key: 'info', label: mine ? 'Message info' : 'Who has seen it', icon: Info, tier: 'more', onSelect: () => setInfoFor(m) })
    return items
  }

  /**
   * A link to this chat, for WhatsApp or anywhere: it opens the installed app
   * at this chat, or the browser where the app is not installed. Only people
   * already in the chat get in; the link carries no access of its own.
   */
  const shareChatLink = async (conv: ChatConversation) => {
    const url = `${window.location.origin}/dashboard/chat?c=${encodeURIComponent(conv.id)}`
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> }
    if (nav.share) {
      try { await nav.share({ title: 'Cirqle chat', url }); return } catch (e) {
        if ((e as Error)?.name === 'AbortError') return
      }
    }
    try { await navigator.clipboard.writeText(url); flash('Chat link copied') } catch { flash(url) }
  }

  /**
   * A chat's ⋯ menu (and long-press in the list). Search, reminder and the
   * work panel are icons in the room header, so the room menu leaves them
   * out; rarely used items sit behind "More".
   */
  const convMenuItems = (conv: ChatConversation, room = false): SheetItem[] => {
    const items: SheetItem[] = []
    if (room) {
      items.push({ key: 'info', label: 'Details, media and files', icon: Info, onSelect: () => setDetails('about') })
      items.push({ key: 'members', label: 'Members', icon: Users2, hint: String(conv.members.length), onSelect: () => setShowMembers(true) })
    }
    if (!room && conv.isMember && conv.category !== 'self') items.push({ key: 'reminder', label: 'Set a reminder', icon: BellRing, onSelect: () => setReminderFor({ text: '' }) })
    if (conv.isMember) {
      if (conv.notifyLevel === 'none') items.push({ key: 'unmute', label: 'Unmute', icon: Bell, onSelect: () => void setNotify(conv.id, 'all', conv.notifyLevel) })
      else items.push({ key: 'mute', label: 'Mute', icon: BellOff, onSelect: () => void setNotify(conv.id, 'none', conv.notifyLevel) })
      items.push({ key: 'pin', label: conv.pinned ? 'Unpin' : 'Pin to top', icon: conv.pinned ? PinOff : Pin, onSelect: () => void setPinned(conv.id, !conv.pinned) })
      items.push({ key: 'link', label: 'Share chat link', icon: Share2, onSelect: () => void shareChatLink(conv) })
      items.push({ key: 'unread', label: 'Mark as unread', icon: Bookmark, onSelect: () => {
        void markConversationUnread(conv.id).then(result => {
          if (!result.ok) { flash(result.error); return }
          if (activeIdRef.current === conv.id) { paneHistory.current.dropFromAddress(); clearPane() }
          patchConversation(conv.id, { unread: Math.max(1, conv.unread), manuallyUnread: true })
          flash('Marked as unread')
        }).catch(() => flash('Could not mark this chat as unread.'))
      } })
    }
    if (room) {
      items.push({ key: 'approval', label: 'Request approval', icon: ClipboardCheck, tier: 'more', onSelect: () => setShowApprovalDialog(true) })
      items.push({ key: 'swipe', label: 'Swipe actions', icon: MoveHorizontal, tier: 'more', onSelect: () => setShowSwipeSettings(true) })
    }
    if (conv.isMember) {
      const priv = privateChats.isPrivate(conv.id)
      items.push({
        key: 'private', label: priv ? 'Remove from private chats' : 'Keep private', icon: priv ? LockOpen : Lock,
        hint: priv ? undefined : 'hide when sharing screen', tier: room ? 'more' : undefined,
        onSelect: () => {
          privateChats.setPrivate(conv.id, !priv)
          if (!priv && hidingPrivate) closeIfOpen([conv.id])
          flash(priv ? 'No longer private' : hidingPrivate ? 'Kept private — hidden now' : 'Kept private. Turn on “Hide private chats” before sharing your screen.')
        },
      })
    }
    if (conv.isMember) {
      items.push({ key: 'clear', label: 'Clear chat', icon: Eraser, tier: 'more', onSelect: () => setClearTarget(conv) })
      if (canUndoClear(conv.clearedAt)) items.push({ key: 'unclear', label: 'Restore cleared messages', icon: Undo2, tier: 'more', onSelect: () => doUndoClear(conv) })
    }
    if (conv.canRename) items.push({ key: 'rename', label: conv.type === 'dm' ? 'Rename for me' : 'Rename', icon: Pencil, tier: 'more', onSelect: () => setRenameTarget(conv) })
    if (conv.canRename && canChangeRoomKind(conv)) items.push({ key: 'type', label: 'Change type', icon: Shapes, tier: 'more', onSelect: () => setTypeTarget(conv) })
    if (conv.canArchive) items.push({ key: 'archive', label: conv.type === 'dm' ? 'Archive for me' : 'Archive', icon: Archive, tier: 'more', onSelect: () => setLifecycleTarget({ conv, action: 'archive' }) })
    if (conv.canDelete) items.push({ key: 'delete', label: 'Delete chat', icon: Trash2, danger: true, tier: 'more', onSelect: () => askDeleteConv(conv) })
    return items
  }
  /** A private chat that is open goes off screen the moment it is hidden. */
  const closeIfOpen = (ids: string[]) => {
    if (activeIdRef.current && ids.includes(activeIdRef.current)) { paneHistory.current.dropFromAddress(); clearPane() }
  }
  const toggleHidingPrivate = () => {
    privateChats.setHiding(!hidingPrivate)
    if (!hidingPrivate) closeIfOpen(privateIds)
    flash(hidingPrivate ? 'Private chats are back' : privateIds.length ? 'Private chats hidden' : 'Nothing to hide yet — hold a chat and choose “Keep private”')
  }
  const openConvMenu = useCallback((conv: ChatConversation, point: { x: number; y: number }) => setConvMenu({ conv, ...point }), [])
  const openMyNotes = useCallback(() => {
    // Already in the list (it is, after the first use): open it with no request.
    const mine = conversationsRef.current.find(c => c.category === 'self' && c.isMember)
    if (mine) { openConversation(mine.id); return }
    runAction(async () => {
      const res = await getOrCreateMyNotes()
      if (!res.ok) { flash(res.error); return }
      await refreshList()
      openConversation(res.data.id)
    })
  }, [flash, refreshList, openConversation])
  // A chat that was just made opens at once, from what is already known about
  // it; the list is read again underneath to bring the real row in.
  const handleCreated = useCallback((created: NewChatCreated) => {
    setShowNewMenu(null)
    if (!conversationsRef.current.some(c => c.id === created.id)) {
      const fresh = created.kind === 'dm' ? newDirectChat(created.id, me, created.person) : newChannel(created.id, me, created)
      conversationsRef.current = [fresh, ...conversationsRef.current]
      setConversations(prev => (prev.some(c => c.id === created.id) ? prev : [fresh, ...prev]))
    }
    openConversation(created.id)
    void refreshList()
  }, [me, openConversation, refreshList])
  // In a direct chat, "Seen" sits under my latest message once the other person has read it.
  const lastOwnId = useMemo(() => [...messages].reverse().find(m => m.senderId === me.employeeId && !m.deletedAt && m.kind !== 'system')?.id ?? null, [messages, me.employeeId])

  /** Up arrow in an empty box: my latest text message opens for editing. */
  const editLastOwn = useCallback(() => {
    const list = messagesRef.current
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]
      if (m.senderId !== me.employeeId || m.deletedAt || isPending(m.id)) continue
      if (m.kind === 'text' && !m.metadata.poll) setEditingId(m.id)
      return
    }
  }, [me.employeeId])

  // Every picture loaded in this chat, oldest first — the viewer steps through them.
  const chatImages = useMemo<ViewerImage[]>(() => picturesIn(messages), [messages])
  /** The newest system line: when it changes, the room's work card reads the work again. */
  const lastSystemId = useMemo(() => [...messages].reverse().find(m => m.kind === 'system')?.id ?? '', [messages])
  const workCardPeople = useMemo(
    () => (active?.members ?? []).filter(m => m.cqid).map(m => ({ employeeId: m.employeeId, cqid: m.cqid })),
    [active?.members],
  )
  const showCqid = useCallback((cqid: string) => showName(null, cqid), [showName])
  const pinnedInView = useMemo(() => [...messages].reverse().find(m => m.metadata.pinned && !m.deletedAt) ?? null, [messages])

  // Search (debounced; state updates always deferred past the effect body)
  useEffect(() => {
    const short = searchScope !== 'messages' || searchQ.trim().length < 2
    const t = setTimeout(async () => {
      if (short) { setSearchHits(null); setSearchOffline(false); return }
      // No connection: search the chats kept on this device instead (lib/chat/offline-search).
      const fromDevice = async () => {
        if (!keepOnDevice) return
        const nameOf = (id: string) => { const c = conversationsRef.current.find(x => x.id === id); return c ? convDisplayName(c) : null }
        setSearchHits(await searchKeptChats(me.employeeId, searchQ, nameOf))
        setSearchOffline(true)
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) { await fromDevice(); return }
      try {
        const res = await searchMessages(searchQ)
        if (res.ok) { setSearchHits(res.data); setSearchOffline(false) }
      } catch { await fromDevice() }
    }, short ? 0 : 250)
    return () => clearTimeout(t)
  }, [searchQ, searchScope, keepOnDevice, me.employeeId, convDisplayName])

  // What a message row can do, in one object that stays the same from one
  // drawing of the page to the next. With it a row is drawn again only when
  // its own message changes — not when a toast appears, someone starts
  // typing, the list refreshes, or another message arrives.
  const chatImagesRef = useRef(chatImages)
  const jumpRef = useRef(jumpToMessage)
  useEffect(() => { chatImagesRef.current = chatImages; jumpRef.current = jumpToMessage }, [chatImages, jumpToMessage])
  const rowActions = useMemo<RowActions>(() => ({
    setEditing: (id, on) => setEditingId(on ? id : null),
    openPerson: id => { void openDmWith(id) },
    menu: (m, point) => setMenu({ m, ...point }),
    openImage: id => setViewer({ images: chatImagesRef.current, startId: id }),
    vote: (m, ids) => { void voteOn(m, ids) },
    remove: m => removeMessage(m),
    edit: async (m, body) => {
      setMessages(prev => prev.map(x => x.id === m.id ? { ...x, body, editedAt: new Date().toISOString() } : x))
      try {
        const res = await editMessage(m.id, body)
        if (!res.ok) throw new Error(res.error)
      } catch (error) {
        // Not saved (the server said no, or there was no connection): the old text comes back.
        setMessages(prev => patchOne(prev, m.id, x => ({ ...x, body: m.body, editedAt: m.editedAt })))
        throw error
      }
    },
    playVoice: id => { void markVoicePlayed(id) },
    react: (id, emoji) => react(id, emoji),
    superOpen: m => setSuperFor(m.id),
    thread: id => setThreadRootId(id),
    quote: m => setReplyTo(m),
    jumpTo: id => jumpRef.current(id),
    info: m => setInfoFor(m),
    decide,
    undoDecide,
    askWork: m => setLinkFor(m),
    openConversation: id => openConversation(id),
    swipe: swipeActions,
    onSwipe: (m, action) => {
      const mine = m.senderId === me.employeeId
      switch (action) {
        case 'reply': focusComposer(); setReplyTo(m); break
        case 'forward': if (['text', 'file', 'voice'].includes(m.kind) && !m.metadata.poll) setForwardIds([m.id]); else flash('This cannot be forwarded.'); break
        case 'thread': setThreadRootId(m.id); break
        case 'info': if (canSeeReceipts(m, conversationsRef.current.find(c => c.id === m.conversationId), me.employeeId)) setInfoFor(m); else flash(mine ? 'Nobody to show yet.' : 'In a direct chat only the sender sees this.'); break
        case 'heart': react(m.id, '❤️'); break
        case 'star': void starMessage(m); break
        case 'pin': void pinMessage(m); break
        case 'remind': {
          const preview = (messageText(m) || m.attachments[0]?.fileName || (m.kind === 'voice' ? 'Voice message' : '')).slice(0, 90)
          setReminderFor({ text: preview ? `Review: ${preview}` : '', about: { messageId: m.id, who: showName(m.senderName, m.senderCqid), preview } })
          break
        }
        case 'copy': void copyMessage(m); break
        case 'none': break
      }
    },
    nudge: (m, ids) => {
      const preview = (messageText(m) || m.attachments[0]?.fileName || (m.kind === 'voice' ? 'Voice message' : '')).slice(0, 90)
      setReminderFor({ text: preview ? `Please see: ${preview}` : 'Please see my message', about: { messageId: m.id, who: showName(null, me.cqid), preview }, recipients: ids })
    },
  }), [voteOn, removeMessage, react, openDmWith, decide, undoDecide, showName, me.cqid, me.employeeId, openConversation, swipeActions, starMessage, pinMessage, copyMessage, flash])
  /** In a group: who has seen the latest message, whoever sent it — the little row of pictures under it. */
  const seenTargetId = useMemo(() => latestSeenTarget(messages), [messages])
  const lastSeenBy = useMemo<SeenBy[] | null>(() => {
    if (!active || active.type === 'dm' || active.category === 'self' || !seenTargetId) return null
    const m = messages.find(x => x.id === seenTargetId)
    if (!m) return null
    const ids = readersToShow(m, me.employeeId)
    if (ids.length === 0) return null
    const byId = new Map(active.members.map(x => [x.employeeId, x]))
    return ids.flatMap(id => { const p = byId.get(id); return p ? [{ employeeId: id, cqid: p.cqid, avatarUrl: p.avatarUrl ?? null }] : [] })
  }, [active, messages, seenTargetId, me.employeeId])
  const nameOfId = useCallback((id: string) => (id === me.employeeId ? 'You' : memberNames.get(id) ?? 'Someone'), [me.employeeId, memberNames])
  // Rooms I am in, by the way they are written: #social-media-cirqle. Rebuilt
  // only when a room is added, renamed, joined or left — not on every unread
  // count change, which (through the resolver below) re-rendered every row.
  const roomIndexKey = conversations.map(c => (c.type === 'dm' || c.category === 'self' || !c.isMember ? '' : `${c.id}:${convDisplayName(c)}`)).filter(Boolean).join('|')
  const roomIndex = useMemo(() => {
    const rooms = new Map<string, { id: string; name: string }>()
    for (const c of conversations) {
      if (c.type === 'dm' || c.category === 'self' || !c.isMember) continue
      const name = convDisplayName(c)
      const slug = roomSlug(name)
      if (slug && !rooms.has(slug)) rooms.set(slug, { id: c.id, name })
    }
    return rooms
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomIndexKey])
  /** Who an @handle in a message is, so the bubble can draw it as a chip: a member's name, me, or a group. */
  const mentionInfo = useMemo<MentionResolver>(() => {
    const byCqid = new Map<string, { label: string; me: boolean; employeeId: string }>()
    active?.members.forEach(m => byCqid.set(m.cqid.toLowerCase(), { label: showName(m.name, m.cqid), me: m.employeeId === me.employeeId, employeeId: m.employeeId }))
    if (me.cqid) byCqid.set(me.cqid.toLowerCase(), { label: showName(null, me.cqid), me: true, employeeId: me.employeeId })
    const groups = new Map<string, string>([['everyone', 'everyone'], ['channel', 'channel']])
    mentionGroups.forEach(g => groups.set(g.slug.toLowerCase(), g.slug))
    return (handle: string, sigil: '@' | '#') => {
      const key = handle.toLowerCase()
      if (sigil === '#') {
        const room = roomIndex.get(key)
        return room ? { label: room.name, room: true, onClick: () => openConversation(room.id) } : null
      }
      const person = byCqid.get(key)
      if (person) return { label: person.label, me: person.me, onClick: person.me ? undefined : () => { void openDmWith(person.employeeId) } }
      const group = groups.get(key)
      if (group) return { label: group, me: true, onClick: () => setShowMembers(true) }
      return null
    }
  }, [active, me.cqid, me.employeeId, showName, mentionGroups, roomIndex, openConversation, openDmWith])
  /**
   * A task / request / post room: the people the work belongs to (assignees,
   * creator) who have not opened it yet. They are offered after an @ too, and
   * mentioning one brings them into the room (the server checks who may).
   */
  const [workPeople, setWorkPeople] = useState<{ roomId: string; people: { employeeId: string; name: string; cqid: string }[] } | null>(null)
  const workRoomId = active && ['task', 'request', 'plan_item'].includes(active.type) && active.isMember ? active.id : null
  const memberCount = active?.members.length ?? 0
  useEffect(() => {
    if (!workRoomId) return
    let alive = true
    listWorkMentionPeople(workRoomId)
      .then(r => { if (alive && r.ok) setWorkPeople({ roomId: workRoomId, people: r.data.map(p => ({ ...p, name: '' })) }) })
      .catch(() => { /* the members alone are offered */ })
    return () => { alive = false }
  }, [workRoomId, memberCount])
  /** Everyone the @ list offers here: the room's members, then the work's people not in it yet. */
  const mentionPeople = useMemo(() => {
    if (!active) return []
    const inRoom = active.members.filter(m => m.employeeId !== me.employeeId)
    const extra = workPeople?.roomId === active.id ? workPeople.people.filter(p => !inRoom.some(m => m.employeeId === p.employeeId)) : []
    return [...inRoom, ...extra]
  }, [active, me.employeeId, workPeople])
  /** Rooms the composer offers after a #: the ones I am in. */
  const roomMentions = useMemo(() => {
    const seen = new Set<string>()
    const out: { slug: string; name: string }[] = []
    conversations.forEach(c => {
      if (c.type === 'dm' || c.category === 'self' || !c.isMember) return
      const name = convDisplayName(c)
      const slug = roomSlug(name)
      if (slug && !seen.has(slug)) { seen.add(slug); out.push({ slug, name }) }
    })
    return out
  }, [conversations, convDisplayName])

  const grouped = useMemo(() => {
    const out: { label: string; rows: ChatMessage[] }[] = []
    for (const m of shownMessages) {
      const label = dayLabel(m.createdAt)
      const last = out[out.length - 1]
      if (last && last.label === label) last.rows.push(m)
      else out.push({ label, rows: [m] })
    }
    return out
  }, [shownMessages])

  const isChannelish = (c: ChatConversation) => c.type === 'channel' || c.type === 'group'
  const clientChannels = shownConvs.filter(c => isChannelish(c) && c.category === 'client')
  const allDiscussions = shownConvs.filter(c => c.category === 'discussion' && c.isMember)

  // Every task / request / plan / campaign discussion is filed under its
  // client — one consolidated place per client instead of a flat pile that
  // grows without bound. A client group appears whenever the client has a
  // channel OR any discussion, so a client with no channel still collects its
  // threads instead of scattering them. Discussions with no client at all fall
  // back to a standalone "Other discussions" section — never unreachable.
  type ClientGroup = { clientId: string; name: string; channel: ChatConversation | null; threads: ChatConversation[]; unreadTotal: number }
  const clientGroups = new Map<string, ClientGroup>()
  const groupFor = (clientId: string, name: string): ClientGroup => {
    let g = clientGroups.get(clientId)
    if (!g) { g = { clientId, name, channel: null, threads: [], unreadTotal: 0 }; clientGroups.set(clientId, g) }
    if (name && g.name === 'Client') g.name = name
    return g
  }
  for (const ch of clientChannels) {
    if (!ch.clientId) continue
    const g = groupFor(ch.clientId, convDisplayName(ch) || ch.clientName || 'Client')
    g.channel = ch
    g.unreadTotal += ch.unread
  }
  for (const d of allDiscussions) {
    if (d.type === 'client') {
      if (d.clientId) {
        const g = groupFor(d.clientId, convDisplayName(d) || d.clientName || 'Client')
        g.channel ??= d
        g.unreadTotal += d.unread
      }
      continue
    }
    if (!d.clientId) continue
    const g = groupFor(d.clientId, d.clientName ?? 'Client')
    g.threads.push(d)
    g.unreadTotal += d.unread
  }
  // Client channels that never got a clientId can't be grouped — keep them
  // visible as their own standalone entries rather than dropping them.
  const ungroupedClientChannels = clientChannels.filter(c => !c.clientId)
  const groupedIds = new Set(
    [...clientGroups.values()].flatMap(g => [g.channel?.id, ...g.threads.map(t => t.id)]).filter(Boolean) as string[],
  )
  const sortedClientGroups = [...clientGroups.values()].sort((a, b) => a.name.localeCompare(b.name))

  // Pinned chats sit in their own section at the top and leave their usual one.
  // (A pinned client channel stays under its client as well, so its threads keep their home.)
  const pinnedConvs = shownConvs.filter(c => c.pinned && c.isMember)
  // "By department" / "By brand" on the wide list: rooms only (work threads stay
  // in their client's room), sorted by activity, one section per department or brand.
  const orgSections = ORG_GROUPINGS.includes(listView.grouping) ? (() => {
    const roomClients = new Set(shownConvs.filter(c => c.clientId && !KIND_META[chatKind(c)].thread).map(c => c.clientId))
    const rooms = shownConvs.filter(c => !KIND_META[chatKind(c)].thread || !roomClients.has(c.clientId))
    return groupChats(sortChats(rooms, listView.sort, convDisplayName), listView.grouping, new Date())
  })() : null
  const groups = {
    general:     shownConvs.filter(c => !c.pinned && isChannelish(c) && (c.category ?? 'general') === 'general'),
    // (a "My notes" room has category 'self' and is listed with direct messages)
    internal:    shownConvs.filter(c => !c.pinned && isChannelish(c) && c.category === 'internal'),
    department:  shownConvs.filter(c => !c.pinned && isChannelish(c) && c.category === 'department'),
    discussion:  allDiscussions.filter(c => !c.pinned && !groupedIds.has(c.id)),
    dms:         shownConvs.filter(c => !c.pinned && (c.type === 'dm' || c.category === 'self')),
  }

  const activeClientGroup = useMemo(() => {
    if (activeId?.startsWith('client:')) return clientGroups.get(activeId.replace('client:', ''))
    if (active?.clientId) return clientGroups.get(active.clientId)
    return null
  }, [activeId, active, clientGroups])

  /** The wide list's sections on screen now, for one-tap "Collapse all / Expand all". */
  const wideKeys = (orgSections
    ? orgSections.filter(sec => sec.items.length > 0).map(sec => sec.key)
    : ([
        ['pinned', pinnedConvs.length], ['Clients', sortedClientGroups.length + ungroupedClientChannels.length],
        ['Team', groups.general.length], ['Internal groups', groups.internal.length], ['Departments', groups.department.length],
        ['Work threads', groups.discussion.length], ['Direct messages', 1],
      ] as [string, number][]).filter(([, n]) => n > 0).map(([k]) => k)
  ).filter(k => !sectionPrefs.isHidden(k))
  const wideAllFolded = wideKeys.length > 0 && wideKeys.every(k => sectionPrefs.isCollapsed(k))
  const toggleAllWide = (collapse: boolean) => sectionPrefs.setAllCollapsed(wideKeys, collapse)
  /** One section of the wide list: a folding heading, then its rows unless collapsed or hidden. */
  const wideSection = (key: string, label: string, count: number, badge: { unread: number; mentions: number }, rows: () => React.ReactNode) =>
    sectionPrefs.isHidden(key) ? null : (
      <div key={key}>
        <SectionHeader label={label} count={count} unread={badge.unread} mentions={badge.mentions}
          collapsed={sectionPrefs.isCollapsed(key)} onToggle={() => sectionPrefs.toggleCollapsed(key)}
          onToggleAll={toggleAllWide}
          onHide={() => sectionPrefs.setHidden(key, true)} />
        {!sectionPrefs.isCollapsed(key) && rows()}
      </div>
    )

  const openMentions = async () => {
    setMentions({ loading: true })
    try {
      const result = await searchMessages('', true)
      setMentions(current => current ? (result.ok ? { rows: result.data } : { error: result.error }) : null)
    } catch {
      setMentions(current => current ? { error: 'Could not load mentions.' } : null)
    }
  }

  const workPanelOpen = !!activeId && (workPanel === 'open' || (workPanel === 'auto' && !!activeClientGroup))
  const workClientId = activeClientGroup?.clientId ?? active?.clientId ?? null
  /** My open tasks for this client, for the strip at the top of the Work panel. */
  const [myTasks, setMyTasks] = useState<{ clientId: string; tasks: MyClientTask[] } | null>(null)
  useEffect(() => {
    if (!workClientId) return
    let alive = true
    listMyClientTasks(workClientId).then(res => { if (alive && res.ok) setMyTasks({ clientId: workClientId, tasks: res.data }) }).catch(() => undefined)
    return () => { alive = false }
  }, [workClientId])
  /** The client's main room: where a task card goes. */
  const clientRoomId = activeClientGroup?.channel?.id ?? (active?.type === 'client' ? active.id : null)
  const myOpenTasks = myTasks?.clientId === workClientId ? myTasks.tasks : null
  /** In the main room with several of my tasks open, a file cannot tell which it is for: the bubble asks. */
  const askWorkHere = !!activeId && activeId === clientRoomId && (myOpenTasks?.length ?? 0) >= 2
  // The status of the work behind each discussion, for the Work panel's dots.
  // Read again whenever a file is linked or decided in the open chat.
  const [threadWork, setThreadWork] = useState<Record<string, ThreadWork>>({})
  const threadIdsKey = (activeClientGroup?.threads ?? []).map(t => t.id).join(',')
  const workTick = useMemo(
    () => messages.map(m => (m.metadata.work ? ((m.metadata.decision as MessageDecision | undefined)?.status ?? 'w')[0] : '')).join(''),
    [messages],
  )
  const [workVersion, setWorkVersion] = useState(0)
  useEffect(() => {
    if (!threadIdsKey) return
    let alive = true
    const timer = setTimeout(() => {
      listThreadWork(threadIdsKey.split(',')).then(res => { if (alive && res.ok) setThreadWork(res.data) }).catch(() => undefined)
      if (workClientId) listMyClientTasks(workClientId).then(res => { if (alive && res.ok) setMyTasks({ clientId: workClientId, tasks: res.data }) }).catch(() => undefined)
    }, 600)
    return () => { alive = false; clearTimeout(timer) }
  }, [threadIdsKey, workTick, workVersion, workClientId])
  /** Change a task's status by hand, from the Work panel. */
  const setTaskStatus = useCallback(async (taskId: string, to: string) => {
    const res = await setTaskStatusFromChat(taskId, to)
    if (!res.ok) { flash(res.error); return }
    flash(`Marked ${WORK_STATUS_LABEL[to] ?? to}`)
    setWorkVersion(v => v + 1)
  }, [flash])
  /** Start a plan item or request from the Work panel: it becomes a task. */
  const startWork = useCallback(async (kind: 'plan' | 'request', id: string) => {
    const res = await startWorkFromChat(kind, id)
    flash(res.ok ? res.data.label : res.error)
    if (res.ok) setWorkVersion(v => v + 1)
  }, [flash])
  const linkWork = useCallback(async (m: ChatMessage, taskId: string) => {
    setLinkFor(null)
    const res = await linkMessageToWork(m.id, taskId)
    if (!res.ok) { flash(res.error); return }
    setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, metadata: { ...x.metadata, work: res.data.work, askApproval: true } } : x)))
  }, [flash])
  const discussTask = useCallback(async (task: MyClientTask) => {
    const res = await getOrCreateEntityConversation('task', task.id)
    if (!res.ok) { flash(res.error); return }
    await refreshList()
    openConversation(res.data.id)
  }, [flash, refreshList, openConversation])
  const postTask = useCallback(async (task: MyClientTask) => {
    if (!clientRoomId) { flash('Open the client\'s room first.'); return }
    const res = await postTaskToRoom(clientRoomId, task.id)
    if (!res.ok) { flash(res.error); return }
    flash('Posted to the room')
    if (activeId !== clientRoomId) openConversation(clientRoomId)
  }, [clientRoomId, flash, activeId, openConversation])
  /** Talk about this work in the client's chat: the band goes up, and what is said is kept in its discussion too. */
  const focusOn = useCallback(async (threadId: string) => {
    if (!clientRoomId) { flash('Open the client\'s chat first.'); return }
    const res = await startFocus(clientRoomId, threadId)
    if (!res.ok) { flash(res.error); return }
    setWorkPanel(current => (current === 'open' ? 'auto' : current))
    if (activeId !== clientRoomId) openConversation(clientRoomId)
    flash(`Talking about ${res.data.focus.label}`)
  }, [clientRoomId, activeId, flash, openConversation])
  const focusOnTask = useCallback(async (task: MyClientTask) => {
    const res = await getOrCreateEntityConversation('task', task.id)
    if (!res.ok) { flash(res.error); return }
    await focusOn(res.data.id)
    void refreshList()
  }, [flash, focusOn, refreshList])
  const finishFocus = useCallback(async () => {
    if (!activeId) return
    const res = await endFocus(activeId)
    if (!res.ok) flash(res.error)
  }, [activeId, flash])
  const remindTask = useCallback((task: MyClientTask) => {
    setReminderFor({ text: `Task${task.taskNumber ? ` #${task.taskNumber}` : ''}: ${task.title}`, recipients: [me.employeeId] })
  }, [me.employeeId])
  /** Who the edit box inside a message can @mention: the same people and groups as the message box. */
  const editTargets = useMemo(() => active ? {
    people: mentionPeople,
    groups: active.type === 'dm' || active.category === 'self' ? undefined : mentionGroups,
    mask: showName,
  } : null, [active, mentionPeople, mentionGroups, showName])

  const workActions = <>
    {createdRequest && createdRequest.conversationId === activeId && can('requests.view') && <Link href={`/dashboard/requests?focus=${encodeURIComponent(createdRequest.id)}`} className="rounded-lg border border-primary/30 px-3 py-2 text-xs text-primary hover:bg-muted">Open new request</Link>}
    {active?.recordHref && <Link href={active.recordHref} className="rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted">Open linked record</Link>}
    {canMakeRequests && <button onClick={() => setShowNewRequest(true)} className="rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted">New request</button>}
    {can('tasks.create') && <Link href={`/dashboard/tasks?create=1${workClientId ? `&client=${encodeURIComponent(workClientId)}` : ''}`} className="rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted">New task</Link>}
    {can('social.manage') && <Link href={`/dashboard/social-calendar?create=1${workClientId ? `&client=${encodeURIComponent(workClientId)}` : ''}`} className="rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted">New plan</Link>}
  </>

  return (
    // The app's top bar, then the messenger in the rest of the height. The
    // column is exactly <main>'s height, so <main> never scrolls: each pane
    // keeps its own scroller and the composer stays on screen.
    <TypingContext.Provider value={typing}>
    <MentionTargets.Provider value={editTargets}>
    <div className="flex h-full flex-col">
    {/* On a phone a chat takes the whole screen, as in any messenger: the app
        bar and the bottom nav step aside (globals.css, data-chat-open). */}
    <div className={activeId ? 'hidden md:block' : ''}><Header title="Chat" /></div>
    <div className="flex min-h-0 flex-1">
      {renameTarget && (
        <RenameConversationDialog conversation={renameTarget} title={convDisplayName(renameTarget)}
          onClose={() => setRenameTarget(null)} onSaved={() => { setRenameTarget(null); void refreshList(); flash('Chat renamed') }} />
      )}
      {typeTarget && (
        <ChangeChatTypeDialog conversation={typeTarget} title={convDisplayName(typeTarget)}
          onClose={() => setTypeTarget(null)}
          onSaved={change => {
            // Show it in its new place at once; the list read fills in the client's name and picture.
            patchConversation(typeTarget.id, change)
            setTypeTarget(null); void refreshList(); flash('Chat type changed')
          }} />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="Delete this message?"
          body="It is removed for everyone in this chat. This cannot be undone."
          confirmLabel="Delete"
          danger
          onConfirm={() => doRemoveMessage(deleteTarget)}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
      {clearTarget && (
        <ConfirmDialog
          title="Clear this chat?"
          body={`Every message here so far is hidden for you only; everyone else still sees them. Nothing is deleted: you can restore them for ${CLEAR_UNDO_DAYS} days from this chat's menu.`}
          confirmLabel="Clear chat"
          danger
          onConfirm={() => doClearChat(clearTarget)}
          onCancel={() => setClearTarget(null)}
        />
      )}
      {lifecycleTarget && (
        <ConversationLifecycleDialog conversation={lifecycleTarget.conv} title={convDisplayName(lifecycleTarget.conv)} action={lifecycleTarget.action}
          onClose={() => setLifecycleTarget(null)} onDone={() => {
            const { conv, action } = lifecycleTarget
            setLifecycleTarget(null)
            setConversations(prev => prev.filter(c => c.id !== conv.id))
            if (activeId === conv.id) { paneHistory.current.dropFromAddress(); clearPane() }
            void refreshList()
            if (action === 'archive') {
              setArchivedUndo(conv.id)
              setTimeout(() => setArchivedUndo(current => current === conv.id ? null : current), 9000)
            }
            flash(action === 'archive' ? 'Chat archived. Restore it from Archived chats.' : 'Chat moved to Recently deleted. Restore it from Archived chats.')
          }} />
      )}
      {mentions && <ModalOverlay onClose={() => setMentions(null)} sheetOnMobile>
        <section className="max-h-[80dvh] w-full overflow-y-auto rounded-2xl border border-border bg-background p-4 sm:w-[30rem]">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Mentions</h2>
            <button type="button" onClick={() => setMentions(null)} aria-label="Close mentions" className="rounded-lg p-2 hover:bg-muted"><X className="h-4 w-4" /></button>
          </div>
          {mentions.loading && <p role="status" className="p-3 text-sm text-muted-foreground">Loading mentions…</p>}
          {mentions.error && <p role="alert" className="p-3 text-sm text-destructive">{mentions.error} <button className="underline" onClick={() => void openMentions()}>Retry</button></p>}
          {mentions.rows?.length === 0 && <p className="p-3 text-sm text-muted-foreground">No recent mentions in active chats.</p>}
          {mentions.rows?.map(hit => <button type="button" key={hit.messageId} className="block w-full rounded-lg p-3 text-left hover:bg-muted" onClick={() => {
            setMentions(null)
            if (hit.parentId) {
              if (activeIdRef.current !== hit.conversationId) openConversation(hit.conversationId)
              setThreadRootId(hit.parentId)
            } else if (activeIdRef.current === hit.conversationId) jumpToMessage(hit.messageId)
            else openAndJump(hit.conversationId, hit.messageId)
          }}>
            <span className="block text-sm font-medium">{hit.conversationName ? (hit.conversationName.includes('||') ? hit.conversationName.split('||')[0] : roomTitle(hit.conversationName)) : 'Direct message'} · {dayLabel(hit.createdAt)}</span>
            <span className="block truncate text-sm text-muted-foreground">{hit.senderCqid ? `${showName(null, hit.senderCqid)}: ` : ''}{hit.snippet}</span>
          </button>)}
        </section>
      </ModalOverlay>}
      {newMenu && (
        <ActionSheet anchor={newMenu} onClose={() => setNewMenu(null)} items={[
          { key: 'dm', label: 'New message', icon: MessageSquarePlus, onSelect: () => openNewChat('dm') },
          ...(canCreateChannels ? [{ key: 'channel', label: 'New channel or group', icon: Hash, onSelect: () => openNewChat('channel') }] : []),
          { key: 'archive', label: 'Archived chats', icon: Archive, onSelect: () => setShowArchive(true) },
        ]} />
      )}
      {listMenu && (
        <ActionSheet anchor={listMenu} onClose={() => setListMenu(null)} items={[
          { key: 'mentions', label: 'Mentions', icon: AtSign, onSelect: () => void openMentions() },
          { key: 'starred', label: 'Starred messages', icon: Star, onSelect: () => setShowStarred(true) },
          { key: 'notes', label: 'My notes', icon: Bookmark, onSelect: openMyNotes },
          { key: 'archive', label: 'Archived chats', icon: Archive, onSelect: () => setShowArchive(true) },
          { key: 'picture', label: 'My chat picture', icon: UserCircle, onSelect: () => setShowMyPicture(true) },
          { key: 'sendas', label: 'Who can send as me', icon: UserCheck, hint: sendAsSettings.allowed.length ? `${sendAsSettings.allowed.length} allowed` : 'no one', onSelect: () => setShowSendAs(true) },
          { key: 'swipe', label: 'Swipe actions', icon: MoveHorizontal, hint: `${swipeActions.right} · ${swipeActions.left}`, onSelect: () => setShowSwipeSettings(true) },
          { key: 'look', label: 'Chat list style', icon: Palette, hint: LIST_LOOKS.find(l => l.id === listLook)?.label, onSelect: () => setLookPicker(true) },
          ...(isAdmin ? [{ key: 'access', label: 'Chat access rules', icon: ShieldCheck, onSelect: () => router.push('/dashboard/settings/chat-access') }] : []),
          { key: 'private', label: hidingPrivate ? 'Show private chats' : 'Hide private chats', icon: hidingPrivate ? Eye : EyeOff,
            hint: privateIds.length ? `${privateIds.length} private` : 'none marked yet', onSelect: toggleHidingPrivate },
          ...(wideList && canGroupByOrg ? (['type', 'department', 'brand'] as const).map(g => ({
            key: `group-${g}`, label: `Group ${GROUPING_LABEL[g].toLowerCase()}`, icon: Layers,
            hint: (ORG_GROUPINGS.includes(listView.grouping) ? listView.grouping : 'type') === g ? 'On' : undefined,
            onSelect: () => setListView({ grouping: g }) })) : []),
          ...(wideList && !orgSections ? [{ key: 'sections', label: 'Show or hide sections', icon: Rows3, onSelect: () => setSectionsMenu(listMenu) }] : []),
          { key: 'refresh', label: 'Refresh', icon: RefreshCw, onSelect: () => void refreshList() },
        ]} />
      )}
      {sectionsMenu && (() => {
        const all: [string, string, number][] = [
          ['pinned', 'Pinned', pinnedConvs.length],
          ['Clients', 'Clients', sortedClientGroups.length + ungroupedClientChannels.length],
          ['Team', 'Channels', groups.general.length],
          ['Internal groups', 'Internal groups', groups.internal.length],
          ['Departments', 'Departments', groups.department.length],
          ['Work threads', 'Other work threads', groups.discussion.length],
          ['Direct messages', 'Direct messages', groups.dms.length],
        ]
        const list = all.filter(([key, , n]) => n > 0 || sectionPrefs.isHidden(key) || key === 'Direct messages')
        const keys = list.map(([key]) => key)
        const folded = keys.every(k => sectionPrefs.isCollapsed(k))
        const anchor = sectionsMenu
        return (
          <ActionSheet anchor={anchor} label="Sections" title="Sections" onClose={() => setSectionsMenu(null)} items={[
            { key: 'fold', label: folded ? 'Expand all' : 'Collapse all', icon: folded ? ChevronsUpDown : ChevronsDownUp,
              onSelect: () => sectionPrefs.setAllCollapsed(keys, !folded) },
            // Each tap flips one section and keeps this menu open for the next.
            ...list.map(([key, label, n]) => {
              const hidden = sectionPrefs.isHidden(key)
              return { key: `s:${key}`, label, icon: hidden ? EyeOff : Eye, hint: hidden ? 'Hidden' : String(n),
                onSelect: () => { sectionPrefs.setHidden(key, !hidden); setSectionsMenu(anchor) } }
            }),
          ]} />
        )
      })()}
      {lookPicker && (
        <ListLookPicker look={listLook} prefs={glassPrefs} onLook={pickListLook} onPrefs={pickGlassPrefs} onClose={() => setLookPicker(false)} />
      )}
      {showArchive && <ArchiveManagerDialog nameOf={convDisplayName} onClose={() => setShowArchive(false)} onChanged={() => { void refreshList() }} />}

      {/* ── Pane 1: list + search ── */}
      {chatListCollapsed && <aside className="hidden shrink-0 border-r border-border p-2 md:block">
        <button type="button" onClick={() => setChatListCollapsed(false)} aria-label="Expand chat list" aria-expanded={false} className="rounded-lg p-2 hover:bg-muted"><PanelLeftOpen className="h-5 w-5" /></button>
      </aside>}
      <aside className={`${chatListCollapsed ? (activeId ? 'hidden' : 'flex md:hidden') : (activeId ? 'hidden md:flex' : 'flex')} chat-list-in relative w-full md:w-80 shrink-0 flex-col border-r border-border text-foreground ${glassMode ? '' : LIST_LOOK_CLASS[listLook as keyof typeof LIST_LOOK_CLASS]}`}
        data-glass={glassMode ?? undefined} data-glass-solid={(glassMode && glassPrefs.solid) || undefined}
        style={glassMode ? { '--g-opacity': glassPrefs.opacity / 100 } as React.CSSProperties : undefined}>
        {/* The glass panel (floats over the atmosphere in the glass looks; a plain wrapper otherwise). */}
        <div data-glass-panel className="flex min-h-0 flex-1 flex-col">
        {/* pl-14 on mobile clears the fixed global sidebar hamburger (see the
            thread header below); md:px-4 restores normal desktop padding. */}
        {/* Wide only: the page header already says "Chat" on a phone, where every row of height is a chat not shown. */}
        <div className="hidden items-center justify-between border-b border-border px-4 py-2 md:flex">
          <h1 className="text-base font-semibold tracking-tight">Chats</h1>
          <button type="button" onClick={() => setChatListCollapsed(true)} aria-label="Collapse chat list" aria-expanded={true} className="hidden rounded-lg p-2 text-muted-foreground hover:bg-muted md:inline-flex"><PanelLeftClose className="h-4 w-4" /></button>
          {/* One toolbar on every screen: New, Mentions, and the rest behind More. */}
          <div className="flex items-center gap-1">
            <button type="button" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setNewMenu({ x: r.left, y: r.bottom + 4 }) }}
              data-glass-btn className="hidden h-8 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 md:inline-flex"
              aria-label="New message or channel" title="New message or channel">
              <Plus className="h-4 w-4" /> New
            </button>
            {(privateIds.length > 0 || hidingPrivate) && (
              <button type="button" onClick={toggleHidingPrivate} aria-pressed={hidingPrivate}
                title={hidingPrivate ? 'Private chats hidden — show them' : 'Hide private chats (for screen sharing)'}
                aria-label={hidingPrivate ? 'Show private chats' : 'Hide private chats'}
                className={`hidden rounded-lg p-2 md:inline-flex ${hidingPrivate ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
                {hidingPrivate ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            )}
            <button onClick={() => void openMentions()} className="hidden rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground md:inline-flex" aria-label="Mentions" title="Mentions"><AtSign className="h-4 w-4" /></button>
            <button type="button" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setListMenu({ x: r.left, y: r.bottom + 4 }) }}
              aria-label="More" title="More" className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><MoreHorizontal className="h-5 w-5" /></button>
          </div>
        </div>

        <div className="space-y-2 border-b border-border px-3 py-2">
          {/* Starting a chat lives in the toolbar's New button (wide) or the round + button (phone). */}
          <div className="flex items-center gap-2">
          <div data-glass-field className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-border bg-background px-3 py-1.5 focus-within:ring-2 focus-within:ring-ring">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              value={searchQ}
              onChange={e => setSearchQ(e.target.value)}
              placeholder={searchScope === 'chats' ? 'Search chats…' : 'Search all messages…'}
              aria-label={searchScope === 'chats' ? 'Search chats' : 'Search all messages'}
              className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            {searchQ && (
              <button onClick={() => setSearchQ('')} aria-label="Clear search">
                <X className="h-3.5 w-3.5 text-muted-foreground" />
              </button>
            )}
          </div>
          {(privateIds.length > 0 || hidingPrivate) && (
            <button type="button" onClick={toggleHidingPrivate} aria-pressed={hidingPrivate}
              aria-label={hidingPrivate ? 'Show private chats' : 'Hide private chats'}
              className={`rounded-lg p-2 md:hidden ${hidingPrivate ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
              {hidingPrivate ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
          )}
          <button type="button" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setListMenu({ x: r.right - 200, y: r.bottom + 4 }) }}
            aria-label="More" title="More" className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"><MoreHorizontal className="h-5 w-5" /></button>
          </div>
          {/* Phone: the list has its own Unread filter, and the search scope matters only once typing. */}
          <div className={`${searchQ ? 'flex' : 'hidden md:flex'} items-center justify-between gap-2`}>
            <div data-glass-seg className="flex gap-1 rounded-lg bg-muted/70 p-0.5" aria-label="Search scope">
              {(['chats', 'messages'] as const).map(scope => <button key={scope} onClick={() => { setSearchScope(scope); setSearchHits(null) }} aria-pressed={searchScope === scope}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${searchScope === scope ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>{scope === 'chats' ? 'Chats' : 'Messages'}</button>)}
            </div>
            <div className="flex items-center gap-1">
            {/* One tap folds or unfolds every section; each heading keeps its unread and @mention counts. */}
            {!searchQ && !unreadOnly && wideKeys.length > 1 && (
              <button type="button" onClick={() => toggleAllWide(!wideAllFolded)}
                aria-label={wideAllFolded ? 'Expand all sections' : 'Collapse all sections'} title={wideAllFolded ? 'Expand all sections' : 'Collapse all sections'}
                className="hidden h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground md:inline-flex">
                {wideAllFolded ? <ChevronsUpDown className="h-4 w-4" /> : <ChevronsDownUp className="h-4 w-4" />}
              </button>
            )}
            <button data-glass-pill onClick={() => setUnreadOnly(v => !v)} aria-pressed={unreadOnly} className={`hidden rounded-full border px-3 py-1 text-xs md:inline-flex ${unreadOnly ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'}`}>Unread{shownConvs.some(c => c.unread > 0) ? ` · ${shownConvs.filter(c => c.unread > 0).length}` : ''}</button>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto pb-20 pt-1 md:pb-3">
          {listError && <p className="px-4 py-2 text-xs text-destructive">{listError}</p>}
          {!listReady && !listError && (
            <div aria-busy="true" aria-label="Loading chats">
              {[72, 54, 64, 46, 78, 58, 68, 50].map((w, i) => (
                <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="h-11 w-11 shrink-0 rounded-full bg-secondary/60 animate-pulse" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="h-3.5 rounded bg-secondary/60 animate-pulse" style={{ width: `${w - 20}%` }} />
                    <div className="h-3 rounded bg-secondary/40 animate-pulse" style={{ width: `${w}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}

          {searchScope === 'messages' && searchHits !== null ? (
            <>
              <SectionLabel>Results</SectionLabel>
              {searchOffline && <p className="px-4 pb-1 text-[11px] text-muted-foreground">No connection: searching the chats kept on this device.</p>}
              {searchHits.filter(h => !privateChats.isHidden(h.conversationId)).length === 0 && <p className="px-4 py-2 text-xs text-muted-foreground">No messages found.</p>}
              {searchHits.filter(h => !privateChats.isHidden(h.conversationId)).map(hit => (
                <button key={hit.messageId}
                  onClick={() => { setSearchQ(''); openAndJump(hit.conversationId, hit.messageId) }}
                  className="w-full px-4 py-2 text-left hover:bg-muted/50">
                  <span className="block text-xs font-medium">
                    {hit.conversationName ? (hit.conversationName.includes('||') ? hit.conversationName.split('||')[0] : roomTitle(hit.conversationName)) : 'Direct message'}
                    <span className="ml-2 font-normal text-muted-foreground">{dayLabel(hit.createdAt)}</span>
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {hit.senderCqid || hit.senderName ? `${showName(hit.senderName, hit.senderCqid)}: ` : ''}{hit.snippet}
                  </span>
                </button>
              ))}
            </>
          ) : (searchScope === 'chats' && searchQ.trim()) || unreadOnly ? (
            <>
              <SectionLabel>{unreadOnly ? 'Unread chats' : 'Matching chats'}</SectionLabel>
              {shownConvs.filter(c => (!unreadOnly || c.unread > 0) && (searchScope !== 'chats' || convDisplayName(c).toLowerCase().includes(searchQ.trim().toLowerCase()))).map(c => (
                <ConversationRow key={c.id} conv={{ ...c, hasDraft: draftIds.has(c.id) }} active={c.id === activeId} displayName={convDisplayName(c)} showName={showName} meId={me.employeeId} onMenu={openConvMenu}
                  onClick={() => c.isMember ? openConversation(c.id) : handleJoin(c.id)} />
              ))}
              {!shownConvs.some(c => (!unreadOnly || c.unread > 0) && (searchScope !== 'chats' || convDisplayName(c).toLowerCase().includes(searchQ.trim().toLowerCase()))) && <p className="px-4 py-8 text-center text-sm text-muted-foreground">{unreadOnly ? 'You’re all caught up.' : 'No chats match your search.'}</p>}
            </>
          ) : (
            <>
              {/* Phone: one list, newest first, like WhatsApp. Wide screens keep the grouped sidebar below. */}
              {wideList !== true && <div className="md:hidden">
                <MobileChatList conversations={shownConvs.map(c => ({ ...c, hasDraft: draftIds.has(c.id) }))} activeId={activeId} meId={me.employeeId}
                  nameOf={convDisplayName} showName={showName} onMenu={openConvMenu} canGroupByOrg={canGroupByOrg}
                  onOpen={c => (c.isMember ? openConversation(c.id) : handleJoin(c.id))} />
              </div>}
              {wideList !== false && <div className="hidden md:block">
              {/* By department / brand (admins and people who look after departments): one section each. */}
              {orgSections && orgSections.map(sec => wideSection(sec.key, sec.label, sec.items.length, unreadOf(sec.items), () => (
                <>
                  {sec.items.map(c => (
                    <ConversationRow key={c.id} conv={{ ...c, hasDraft: draftIds.has(c.id) }} active={c.id === activeId}
                      displayName={convDisplayName(c)} showName={showName} meId={me.employeeId}
                      onDelete={c.canDelete ? askDeleteConv : undefined} onMenu={openConvMenu}
                      onClick={() => (c.isMember ? openConversation(c.id) : handleJoin(c.id))} />
                  ))}
                </>
              )))}
              {!orgSections && <>
              {pinnedConvs.length > 0 && wideSection('pinned', 'Pinned', pinnedConvs.length, unreadOf(pinnedConvs), () => (
                <>
                  {pinnedConvs.map(c => (
                    <ConversationRow key={c.id} conv={{ ...c, hasDraft: draftIds.has(c.id) }} active={c.id === activeId}
                      displayName={convDisplayName(c)} showName={showName} meId={me.employeeId}
                      onDelete={c.canDelete ? askDeleteConv : undefined} onMenu={openConvMenu}
                      onClick={() => openConversation(c.id)} />
                  ))}
                </>
              ))}
              {/* ── Clients: channel + that client's threads underneath ── */}
              {(sortedClientGroups.length > 0 || ungroupedClientChannels.length > 0) && wideSection('Clients', 'Clients',
                sortedClientGroups.length + ungroupedClientChannels.length,
                unreadOf([...sortedClientGroups.flatMap(g => (g.channel ? [g.channel, ...g.threads] : g.threads)), ...ungroupedClientChannels]), () => (
                <>
                  {sortedClientGroups.map(g => {
                    const rowActive = g.channel?.id === activeId || g.threads.some(t => t.id === activeId) || activeId === `client:${g.clientId}`
                    return (
                    <div key={g.clientId}>
                      {g.channel ? (
                        <ConversationRow conv={{ ...g.channel, unread: g.unreadTotal, hasDraft: draftIds.has(g.channel.id) }} active={rowActive}
                          displayName={convDisplayName(g.channel)} showName={showName} meId={me.employeeId}
                          onDelete={g.channel.canDelete ? askDeleteConv : undefined} onMenu={openConvMenu}
                          onClick={() => (g.channel!.isMember ? openConversation(g.channel!.id) : handleJoin(g.channel!.id))} />
                      ) : (
                        <div className={`group/row flex w-full items-center transition-colors ${rowActive ? 'bg-muted' : 'hover:bg-muted/50'}`}>
                          <button onClick={() => { openClientGroup(`client:${g.clientId}`); openWorkPanel() }}
                            className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-4 pr-1 text-left">
                            <KindTile kind="client" name={g.name} size="sm" imageUrl={g.threads.find(t => t.clientLogoUrl)?.clientLogoUrl ?? null} />
                            <span className="min-w-0 flex-1">
                              <span className={`flex items-center gap-1.5 text-sm`}>
                                <span className={`truncate ${g.unreadTotal > 0 ? 'font-semibold text-foreground' : ''}`}>{g.name}</span>
                              </span>
                              {/* Not a chat: this client's work threads, gathered. Nothing here to delete. */}
                              <span className="block truncate text-xs text-muted-foreground">
                                {g.threads.length} work {g.threads.length === 1 ? 'thread' : 'threads'} · no channel yet
                              </span>
                            </span>
                            {g.unreadTotal > 0 && (
                              <span className="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">
                                {g.unreadTotal > 99 ? '99+' : g.unreadTotal}
                              </span>
                            )}
                          </button>
                          {/* One work thread here: its own menu (archive, delete, mute…). Several: each has
                              its menu in the work panel, which the row opens. */}
                          {g.threads.length === 1 && (
                            <button type="button" aria-label={`Options for ${g.name}`}
                              onClick={e => { const r = e.currentTarget.getBoundingClientRect(); openConvMenu(g.threads[0], { x: r.left, y: r.bottom }) }}
                              className="mr-2 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )})}
                  {ungroupedClientChannels.map(c => (
                    <ConversationRow key={c.id} conv={{ ...c, hasDraft: draftIds.has(c.id) }} active={c.id === activeId}
                      displayName={convDisplayName(c)} showName={showName} meId={me.employeeId}
                      onDelete={c.canDelete ? askDeleteConv : undefined} onMenu={openConvMenu}
                      onClick={() => (c.isMember ? openConversation(c.id) : handleJoin(c.id))} />
                  ))}
                </>
              ))}

              {([
                ['Team', 'Channels', groups.general],
                ['Internal groups', 'Internal groups', groups.internal],
                ['Departments', 'Departments', groups.department],
              ] as [string, string, ChatConversation[]][]).map(([key, label, list]) => (
                list.length > 0 && wideSection(key, label, list.length, unreadOf(list), () => (
                  <>
                    {list.map(c => (
                      <ConversationRow key={c.id} conv={{ ...c, hasDraft: draftIds.has(c.id) }} active={c.id === activeId}
                        displayName={convDisplayName(c)} showName={showName} meId={me.employeeId}
                        onDelete={c.canDelete ? askDeleteConv : undefined} onMenu={openConvMenu}
                        onClick={() => (c.isMember ? openConversation(c.id) : handleJoin(c.id))} />
                    ))}
                  </>
                ))
              ))}

              {groups.discussion.length > 0 && wideSection('Work threads', 'Other work threads', groups.discussion.length, unreadOf(groups.discussion), () => (
                <>
                  {groups.discussion.map(c => (
                    <ConversationRow key={c.id} conv={{ ...c, hasDraft: draftIds.has(c.id) }} active={c.id === activeId}
                      displayName={convDisplayName(c)} showName={showName} meId={me.employeeId}
                      onDelete={c.canDelete ? askDeleteConv : undefined} onMenu={openConvMenu}
                      onClick={() => openConversation(c.id)} />
                  ))}
                </>
              ))}

              {wideSection('Direct messages', 'Direct messages', groups.dms.length, unreadOf(groups.dms), () => (
                <>
                  {groups.dms.map(c => (
                    <ConversationRow key={c.id} conv={{ ...c, hasDraft: draftIds.has(c.id) }} active={c.id === activeId}
                      displayName={convDisplayName(c)} showName={showName} meId={me.employeeId}
                      onDelete={c.canDelete ? askDeleteConv : undefined} onMenu={openConvMenu}
                      onClick={() => openConversation(c.id)} />
                  ))}
                  {groups.dms.length === 0 && (
                    <p className="px-4 py-1 text-xs text-muted-foreground">No direct messages yet.</p>
                  )}
                </>
              ))}
              <HiddenSectionsNote hidden={sectionPrefs.hidden}
                labelOf={k => ({ pinned: 'Pinned', Team: 'Channels', 'Work threads': 'Other work threads' } as Record<string, string>)[k] ?? k}
                onShow={k => sectionPrefs.setHidden(k, false)} onShowAll={sectionPrefs.showAll} />
              </>}
              </div>}
            </>
          )}
        </div>
        </div>
        <button onClick={() => openNewChat('dm')} aria-label="New chat"
          className="absolute bottom-5 right-5 z-20 flex h-14 w-14 items-center justify-center rounded-full gradient-bg text-white shadow-xl active:scale-95 md:hidden">
          <MessageSquarePlus className="h-6 w-6" />
        </button>
      </aside>

      {/* ── Pane 2: thread ── */}
      <section
        onDragOver={e => { if (active && !active.blocked && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true) } }}
        onDragLeave={e => { if (e.currentTarget === e.target) setDragOver(false) }}
        onDrop={e => {
          if (!active || active.blocked || !e.dataTransfer.files.length) return
          e.preventDefault()
          setDragOver(false)
          setPendingFiles(prev => [...prev, ...e.dataTransfer.files].slice(0, 10))
        }}
        className={`${activeId && !threadRootId && workPanel !== 'open' ? 'flex' : 'hidden md:flex'} chat-pane-in relative min-w-0 flex-1 flex-col bg-background`}>
        {dragOver && (
          <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-violet-500/60 bg-background/80 text-sm font-medium">
            Drop to attach
          </div>
        )}
        {!active ? (
          activeClientGroup ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center px-4">
              <button type="button" onClick={closePane} className="rounded-lg border border-border px-3 py-2 text-sm md:hidden">Back to chats</button>
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                <Hash className="h-6 w-6 text-muted-foreground" />
              </div>
              <div>
                <h3 className="text-lg font-semibold text-foreground">General Discussion</h3>
                <button type="button" onClick={openWorkPanel} className="mt-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted">Open client work</button>
                <p className="mt-1 text-sm text-muted-foreground">Discuss anything related to this client here.</p>
              </div>
              <button disabled={creating}
                onClick={() => { setCreating(true); runAction(async () => {
                  try {
                    const name = activeClientGroup.name
                    const res = await createChannel({ name, topic: '', isPrivate: false, category: 'client', clientId: activeClientGroup.clientId })
                    if (res.ok) { await refreshList(); openConversation(res.data.id) }
                    else flash(res.error)
                  } finally { setCreating(false) }
                }) }}
                className="mt-2 rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background disabled:opacity-50">
                Start Discussion
              </button>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
              <span className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary"><MessageSquare className="h-7 w-7" /></span>
              <h2 className="text-xl font-semibold tracking-tight">Keep the conversation moving</h2>
              <p className="mt-2 max-w-sm text-sm leading-6 text-muted-foreground">Choose a chat for day-to-day messages. Use threads to keep replies and decisions together.</p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <button onClick={() => openNewChat('dm')} className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"><MessageSquarePlus className="h-4 w-4" /> New message</button>
                {canCreateChannels && <button onClick={() => openNewChat('channel')} className="inline-flex items-center gap-2 rounded-xl border border-border px-4 py-2.5 text-sm font-medium hover:bg-muted"><Hash className="h-4 w-4" /> Create channel</button>}
              </div>
            </div>
          )
        ) : (
          <>
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <button onClick={closePane} className="md:hidden rounded p-1 text-muted-foreground" aria-label="Back">
                <ArrowLeft className="h-4 w-4" />
              </button>
              {active.type === 'dm'
                ? (
                  <span className="relative flex h-7 w-7 items-center justify-center rounded-full bg-muted text-xs font-medium">
                    {initials(convDisplayName(active))}
                    <EmployeePresenceDot employeeId={activePartnerId} size="sm" className="absolute -bottom-0.5 -right-0.5" />
                  </span>
                )
                : active.category === 'self' ? <Bookmark className="h-4 w-4 text-muted-foreground" />
                : active.posting === 'admins' ? <Megaphone className="h-4 w-4 text-muted-foreground" />
                : active.isPrivate ? <Lock className="h-4 w-4 text-muted-foreground" /> : <Hash className="h-4 w-4 text-muted-foreground" />}
              <button type="button" onClick={() => setDetails('about')} className="min-w-0 flex-1 text-left md:pointer-events-none" aria-label="Chat details">
                <p className="truncate text-sm font-semibold md:text-lg">{convDisplayName(active)}</p>
                {/* In a DM the useful subtitle is whether they can answer you
                    right now — it replaces the topic line channels use. */}
                {Object.keys(typingBy).length > 0 ? (
                  // WhatsApp's place for it: under the name, in place of "online".
                  <p className="truncate text-xs font-medium text-primary">
                    {active.type === 'dm' ? 'typing…' : typingLabel(Object.values(typingBy).map(v => showName(null, v.cqid)))}
                  </p>
                ) : activePartnerId && presenceAvailable ? (
                  <p className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
                    <span>{lastSeenLabel(activePartner) ?? 'Offline'}</span>
                    <PresenceNote presence={activePartner} max={24} />
                  </p>
                ) : (
                  <p className="truncate text-xs text-muted-foreground">
                    {active.type !== 'dm' && active.category !== 'self'
                      ? <>{active.members.length} members{onlineCount > 0 ? `, ${onlineCount} online` : ''}{active.topic ? <span className="hidden md:inline"> · {active.topic}</span> : null}</>
                      : (active.topic || KIND_META[chatKind(active)].label)}
                  </p>
                )}
              </button>
              {/* The always-needed actions sit right in the header as icons:
                  search, reminder and the work panel. The rest are under ⋯. */}
              <span className="ml-auto inline-flex shrink-0 items-center md:gap-2">
                {/* A computer searches from the header itself, the chat still in view; a phone gets the sheet below. */}
                {roomSearch === 'inline' && (
                  <RoomSearchInline key={active.id} conversationId={active.id} members={active.members} showName={showName} loaded={messages}
                    onClose={() => setRoomSearch(false)}
                    onJump={(id, parentId) => { if (parentId) setThreadRootId(parentId); else jumpToMessage(id) }} />
                )}
                <button hidden={roomSearch === 'inline'} onClick={() => setRoomSearch(window.matchMedia('(min-width: 768px)').matches ? 'inline' : 'sheet')} aria-label="Search in this chat" title="Search in this chat"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground md:h-auto md:w-auto md:rounded-lg md:p-1.5">
                  <Search className="h-5 w-5 md:h-4 md:w-4" />
                </button>
                {active.isMember && active.category !== 'self' && (
                  <button onClick={() => setReminderFor({ text: '' })} aria-label="Set a reminder" title="Set a reminder"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground md:h-auto md:w-auto md:rounded-lg md:p-1.5">
                    <BellRing className="h-5 w-5 md:h-4 md:w-4" />
                  </button>
                )}
                <button type="button" onClick={openWorkPanel} aria-label="Open work panel" aria-controls="chat-work-panel"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground md:hidden">
                  <PanelRight className="h-5 w-5" />
                </button>
                <button onClick={() => setShowApprovalDialog(true)}
                  className="hidden items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground md:inline-flex"
                  title="Request approval in this conversation">
                  <ClipboardCheck className="h-3.5 w-3.5" /> Approval
                </button>
                <button onClick={() => setShowMembers(true)}
                  className="hidden items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors md:inline-flex">
                  <Users2 className="h-3.5 w-3.5" /> {active.members.length}
                </button>
                <button onClick={() => setDetails('about')} aria-label="Chat details: notifications, pinned, media and files"
                  title="Details · notifications · media"
                  className="hidden items-center gap-1 rounded-lg px-1.5 py-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors md:inline-flex">
                  {active.notifyLevel === 'none' && <BellOff className="h-3.5 w-3.5" />}
                  <Info className="h-4 w-4" /><span className="hidden text-xs sm:inline">Info</span>
                </button>
                <button onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setConvMenu({ conv: active, x: r.left, y: r.bottom + 4, room: window.innerWidth < 768 }) }} aria-label="Conversation actions" title="Rename, archive and more" className="-mr-1 inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground md:mr-0 md:h-auto md:w-auto md:rounded-lg md:p-2 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><MoreHorizontal className="h-5 w-5 md:h-4 md:w-4" /></button>
                <button type="button" onClick={openWorkPanel} aria-label="Open work panel" aria-controls="chat-work-panel" className="hidden items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs font-medium hover:bg-muted md:inline-flex">
                  <PanelRight className="h-4 w-4" /><span className="hidden lg:inline">Work</span>
                </button>
              </span>
            </div>

            {roomFocus && (
              <div className="flex items-center gap-2 border-b border-border bg-amber-500/10 px-4 py-1.5 text-xs" role="status">
                <Crosshair className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span className="shrink-0 text-muted-foreground">Talking about</span>
                <button type="button" onClick={() => openConversation(roomFocus.threadId)} title="Open its discussion"
                  className="min-w-0 truncate font-semibold underline-offset-2 hover:underline">{roomFocus.label}</button>
                <span className="hidden shrink-0 text-muted-foreground lg:inline">· messages are kept in its discussion too</span>
                <button type="button" onClick={() => void finishFocus()}
                  className="ml-auto shrink-0 rounded-full bg-amber-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-amber-700">Done</button>
              </div>
            )}

            {catchUp && catchUp.conversationId === active.id && !catchUp.dismissed && (
              <div className="border-b border-border bg-violet-500/5 px-4 py-2 text-sm">
                {!catchUp.data ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Sparkles className="h-4 w-4 text-violet-500" />
                    <span className="text-xs text-muted-foreground">{catchUp.unread} new messages since you were here.</span>
                    <button type="button" disabled={!!catchUp.loading} onClick={() => runCatchUp(active.id)}
                      className="rounded-full bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-60">
                      {catchUp.loading ? 'Reading…' : 'Catch me up'}
                    </button>
                    {catchUp.error && <span className="text-xs text-red-500">{catchUp.error}</span>}
                    <button type="button" onClick={() => setCatchUp(c => (c ? { ...c, dismissed: true } : c))} aria-label="Dismiss" className="ml-auto rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-violet-500" />
                      <span className="text-xs font-semibold">While you were away · {catchUp.data.count} messages</span>
                      <button type="button" onClick={() => setCatchUp(c => (c ? { ...c, dismissed: true } : c))} aria-label="Dismiss" className="ml-auto rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
                    </div>
                    <p className="mt-1 whitespace-pre-line text-sm"><RichText text={catchUp.data.summary} mention={mentionInfo} /></p>
                    {catchUp.data.asks.length > 0 && (
                      <ul className="mt-1.5 space-y-1">
                        {catchUp.data.asks.map(a => (
                          <li key={a.messageId} className="flex items-start gap-2 text-xs">
                            <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-violet-500" />
                            <span className="min-w-0 flex-1"><RichText text={a.text} mention={mentionInfo} /></span>
                            <button type="button" onClick={() => jumpToMessage(a.messageId)} className="shrink-0 font-medium text-violet-600 hover:underline dark:text-violet-300">Jump</button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
            {active && ['task', 'request', 'plan_item', 'plan'].includes(active.type) && (
              <WorkCardBar conversationId={active.id} people={workCardPeople} show={showCqid}
                refreshKey={lastSystemId} onError={flash} />
            )}
            {pinnedInView && (
              <button onClick={() => jumpToMessage(pinnedInView.id)}
                className="flex w-full items-center gap-2 border-b border-border bg-muted/40 px-4 py-1.5 text-left hover:bg-muted">
                <Pin className="h-3.5 w-3.5 shrink-0 fill-current text-violet-500" />
                <span className="min-w-0 flex-1 truncate text-xs">
                  <span className="font-medium">Pinned: </span>
                  {pinnedInView.kind === 'voice' ? 'Voice message' : pinnedInView.body || pinnedInView.attachments[0]?.fileName || 'File'}
                </span>
                <span role="link" tabIndex={0} onClick={e => { e.stopPropagation(); setDetails('pinned') }}
                  onKeyDown={e => { if (e.key === 'Enter') { e.stopPropagation(); setDetails('pinned') } }}
                  className="shrink-0 text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground">All pinned</span>
              </button>
            )}
            {/* data-chat-list-frame: useChatScroll slides the list, and what sits under this frame, when the keyboard opens or closes. */}
            <div data-chat-list-frame className="relative min-h-0 flex-1">
            <div ref={scrollerRef} onScroll={onListScroll} onClick={closeKeyboardOnTap} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-5 md:px-6 [overflow-anchor:none]">
              <div ref={contentRef}>
              <div ref={topRef} className="h-px" />
              {/* After a Clear chat: what came before is hidden for me, and can come back for a while. */}
              {!olderCursor && active && canUndoClear(active.clearedAt) && (
                <p className="mb-3 flex flex-wrap items-center justify-center gap-x-1.5 text-center text-xs text-muted-foreground">
                  <Eraser className="h-3 w-3" /> You cleared earlier messages.
                  <button type="button" onClick={() => doUndoClear(active)} className="font-medium text-primary hover:underline">Restore</button>
                  <span>· until {clearUndoUntil(active.clearedAt)!.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                </p>
              )}
              {olderCursor && olderBusy && (
                <p className="mb-3 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                  <RefreshCw className="h-3 w-3 animate-spin" /> Loading earlier messages…
                </p>
              )}
              {shownMessages.length === 0 && openingId === activeId && <ChatSkeleton />}
              {grouped.map(g => (
                <div key={g.label}>
                  <div className="my-3 flex items-center gap-3">
                    <div className="h-px flex-1 bg-border" />
                    <span className="text-xs text-muted-foreground">{g.label}</span>
                    <div className="h-px flex-1 bg-border" />
                  </div>
                  {g.rows.map((m, i) => (
                    <MessageItem key={isPending(m.id) ? m.id.slice(PENDING_PREFIX.length) : m.id} m={m} me={me}
                      avatarUrl={m.senderId ? memberAvatars.get(m.senderId) ?? null : null}
                      continued={m.id !== unreadFromId && continuesRun(g.rows[i - 1], m)}
                      senderName={m.senderId === me.employeeId
                        ? showName(null, me.cqid)
                        : (m.senderId ? memberNames.get(m.senderId) ?? showName(m.senderName, m.senderCqid)
                          : m.metadata?.source === 'whatsapp' ? 'WhatsApp' : 'System')}
                      isDm={active.type === 'dm'}
                      askWork={askWorkHere}
                      memberCount={active.members.length}
                      highlighted={highlightId === m.id}
                      starred={starredIds.has(m.id)}
                      seen={active.type === 'dm' && m.id === lastOwnId ? (m.readerIds.length > 0 ? 'seen' : m.deliveredIds.length > 0 ? 'delivered' : null) : null}
                      seenBy={m.id === seenTargetId ? lastSeenBy : null}
                      editing={editingId === m.id}
                      unreadStart={m.id === unreadFromId}
                      fresh={Date.parse(m.createdAt) > openedAt}
                      actions={rowActions} nameOfId={nameOfId} showName={showName} mention={mentionInfo}
                    />
                  ))}
                </div>
              ))}
              </div>
            </div>
            {showJump && (
              <button onClick={() => toBottom(true)} aria-label="Jump to the latest message"
                className="absolute bottom-3 right-4 z-10 flex h-10 min-w-10 items-center justify-center gap-1 rounded-full border border-border bg-background px-2.5 shadow-lg hover:bg-muted">
                {newBelow > 0 && <span className="rounded-full bg-violet-500 px-1.5 text-[11px] font-semibold text-white">{newBelow > 99 ? '99+' : newBelow}</span>}
                <ChevronDown className="h-4 w-4" />
              </button>
            )}
            </div>

            {Object.keys(typingBy).length > 0 && (
              <div className="flex items-center gap-1.5 px-4 pb-0.5 text-xs text-muted-foreground">
                <span className="flex gap-0.5">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground/60 [animation-delay:-0.3s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground/60 [animation-delay:-0.15s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground/60" />
                </span>
                {typingLabel(Object.values(typingBy).map(v => showName(null, v.cqid)))}
              </div>
            )}
            {/* Written with no connection: say that it is kept and will go by itself. */}
            {offline && waitingRows.some(w => outboxMark(w)?.state !== 'failed') && (
              <p role="status" className="flex items-center justify-center gap-1.5 px-3 py-1 text-center text-[11px] text-muted-foreground">
                <Clock className="h-3 w-3 shrink-0" /> No connection. {waitingRows.length === 1 ? 'Your message' : 'Your messages'} will be sent when it is back.
              </p>
            )}
            {active.blocked ? (
              <p className="border-t border-border px-4 py-4 text-center text-sm text-muted-foreground">
                Direct chat with this person is turned off by your admin. You can still read the earlier messages.
              </p>
            ) : !active.canPost ? (
              <p className="flex items-center justify-center gap-2 border-t border-border px-4 py-4 text-center text-sm text-muted-foreground">
                <Megaphone className="h-4 w-4 shrink-0" /> Only admins can post here.
              </p>
            ) : (<>
              <SendAsBar choices={sendAsOptions} value={sendAs} showName={showName}
                onChange={owner => setSendAsPick(owner ? { conversationId: active.id, owner } : null)} />
              <Composer
                key={active.id}
                draftKey={`${me.employeeId}:${active.id}:main`} onDraftChanged={() => setDraftVersion(value => value + 1)}
                canUrgent={canUrgent && active.category !== 'self' && !sendAs}
                groups={active.type === 'dm' || active.category === 'self' ? undefined : mentionGroups}
                rooms={roomMentions}
                placeholder={`Message ${convDisplayName(active)}`}
                members={mentionPeople}
                disabled={!!uploading}
                onSend={handleSendRoot}
                onTyping={broadcastTyping}
                files={pendingFiles}
                onFilesChange={setPendingFiles}
                onSendFiles={handleUploadMany}
                keepOriginals={!!active.keepOriginals}
                onSticker={sendStickerTo}
                uploading={uploading}
                onStopFiles={() => {
                  if (!uploadBatch.current) return
                  uploadBatch.current.cancelled = true
                  uploadBatch.current.abort.abort()   // also stops the file part-way through
                }}
                onSchedule={sendAs ? undefined : text => setScheduleText(text)}
                onReminder={active.category === 'self' || sendAs ? undefined : text => setReminderFor({ text })}
                onPoll={sendAs ? undefined : () => setShowPoll(true)}
                onRequest={canMakeRequests && active.clientId ? () => setShowNewRequest(true) : undefined}
                onQuickTasks={canMakeRequests && active.clientId ? text => setQuickTasks(text) : undefined}
                onVoice={rec => handleVoice(rec, active.id)}
                replyTo={replyTo}
                onCancelReply={() => setReplyTo(null)}
                showName={showName}
                onEditLast={editLastOwn}
              />
            </>)}
          </>
        )}
      </section>
      {/* ── Pane 3: Thread / Work Navigator ── */}
      {threadRootId && activeId ? (
        <ThreadPanel key={threadRootId} rootId={threadRootId} conversationId={activeId} me={me} members={active?.members ?? []} mention={mentionInfo} onOpenPerson={rowActions.openPerson} conversationTitle={active ? convDisplayName(active) : 'Conversation'} canReply={!!active?.isMember && !active.blocked && !active.archivedAt && !active.deletedAt}
          onClose={() => setThreadRootId(null)} onDraftChanged={() => setDraftVersion(value => value + 1)} />
      ) : workPanelOpen ? (
        <aside id="chat-work-panel" aria-label="Work" className={`${workPanel === 'open' ? 'flex' : 'hidden md:flex'} fixed inset-0 z-40 flex-col bg-background md:static md:z-auto md:w-80 md:shrink-0 md:border-l md:border-border`}>
          <WorkNavigatorPanel
            clientGroup={activeClientGroup ?? { name: 'Chat', threads: [] }} activeId={activeId}
            filter={workNavFilter} search={workNavSearch} pinnedIds={pinnedIds}
            setFilter={setWorkNavFilter} setSearch={setWorkNavSearch}
            togglePin={togglePin} onSelect={openConversation}
            myTasks={myOpenTasks}
            threadWork={threadWork} onSetTaskStatus={setTaskStatus} onStartWork={startWork}
            onDiscussTask={t => void discussTask(t)} onPostTask={clientRoomId ? t => void postTask(t) : undefined} onRemindTask={remindTask}
            onFocus={clientRoomId ? id => void focusOn(id) : undefined} onFocusTask={clientRoomId ? t => void focusOnTask(t) : undefined}
            focusedId={activeId === clientRoomId ? roomFocus?.threadId ?? null : null}
            onClose={() => setWorkPanel('closed')} actions={workActions}
            onDelete={askDeleteConv}
          />
        </aside>
      ) : null}

      {/* Incoming-message toasts */}
      {alerts.length > 0 && (
        // Wide screens only: on a phone this sat on the typing box, and the phone's own banner already says it.
        <div className="fixed bottom-4 right-4 z-50 hidden w-72 flex-col gap-2 md:flex">
          {alerts.map(a => (
            <button key={a.id}
              onClick={() => { setAlerts(prev => prev.filter(x => x.id !== a.id)); openConversation(a.convId) }}
              className="rounded-xl border border-border bg-background p-3 text-left shadow-xl transition-transform hover:scale-[1.02]">
              <span className="block text-xs font-semibold">{a.title}</span>
              <span className="block truncate text-xs text-muted-foreground">{a.body}</span>
            </button>
          ))}
        </div>
      )}

      {showApprovalDialog && activeId && (
        <RequestApprovalDialog
          conversationId={activeId}
          onClose={() => setShowApprovalDialog(false)}
          onCreated={() => {
            setShowApprovalDialog(false)
            // the kind='approval' message arrives via realtime; refresh as fallback
            openConversation(activeId)
          }}
        />
      )}

      {showNewMenu && (
        <NewChatSheet
          mode={showNewMenu} meId={me.employeeId} people={people} conversations={conversations}
          canAnnounce={canUrgent} canCreateChannels={canCreateChannels} showName={showName}
          onClose={() => setShowNewMenu(null)}
          onOpenExisting={id => { setShowNewMenu(null); openConversation(id) }}
          onOpenNotes={() => { setShowNewMenu(null); openMyNotes() }}
          onCreated={handleCreated}
        />
      )}

      {showMembers && active && (
        <MembersDialog
          conversation={active}
          me={me}
          people={people}
          onClose={() => setShowMembers(false)}
        />
      )}

      {/* ── Message menu: press and hold on a phone, right-click or ⋯ on a computer ── */}
      {menu && (
        <ActionSheet
          anchor={menu} onClose={() => setMenu(null)} items={menuItems(menu.m)}
          label={menu.m.kind === 'voice' ? 'Voice message' : menu.m.body.slice(0, 80) || menu.m.attachments[0]?.fileName || 'Message'}
          floatingHeader
          header={
            <div className="react-pop flex items-center gap-0.5 rounded-full border border-border bg-background p-1 shadow-xl md:w-full md:justify-between md:border-0 md:p-0 md:shadow-none">
              {MENU_REACTIONS.map((e, i) => {
                const on = (menu.m.reactions[e] ?? []).includes(me.employeeId)
                return (
                  <button key={e} type="button" aria-label={`React ${e}`} aria-pressed={on} onClick={() => { react(menu.m.id, e); setMenu(null) }}
                    style={{ animationDelay: `${i * 25}ms` }}
                    className={`react-pop relative flex h-11 w-11 items-center justify-center rounded-full text-[26px] leading-none transition-transform hover:scale-125 active:scale-90 md:h-9 md:w-9 md:text-xl ${on ? 'bg-muted' : ''}`}>
                    {e}
                  </button>
                )
              })}
              <button type="button" onClick={() => { setReactPickerFor(menu.m.id); setMenu(null) }} aria-label="More emoji"
                className="flex h-11 w-11 items-center justify-center rounded-full bg-muted text-muted-foreground hover:text-foreground md:h-9 md:w-9">
                <Plus className="h-5 w-5 md:h-4 md:w-4" />
              </button>
              {/* Rare and special: one deliberate tap, at the end, never in the way of everyday reacting. */}
              {menu.m.senderId !== me.employeeId && menu.m.kind !== 'system' && !menu.m.deletedAt && !menu.m.id.startsWith('tmp-') && (
                <SuperSparkButton onClick={() => { setSuperFor(menu.m.id); setMenu(null) }} />
              )}
            </div>
          }
        />
      )}
      {reactPickerFor && (
        <div ref={reactSheetRef} className="fixed inset-0 z-[210] flex items-end justify-center bg-black/50 sm:items-center" onClick={closeReactPicker}>
          <div ref={reactPanelRef} className="sheet-up w-full max-w-sm rounded-t-2xl border border-border bg-background pt-2 shadow-2xl sm:rounded-2xl" onClick={e => e.stopPropagation()}>
            <div aria-hidden className="mx-auto mb-2 h-1 w-10 rounded-full bg-muted-foreground/30 sm:hidden" />
            <div role="tablist" className="mx-2 mb-2 grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5 text-xs font-medium">
              {(['emoji', 'stickers'] as const).map(t => (
                <button key={t} type="button" role="tab" aria-selected={reactTab === t} onClick={() => setReactTab(t)}
                  className={`h-7 rounded-md ${reactTab === t ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                  {t === 'emoji' ? 'Emoji' : 'Sticker'}
                </button>
              ))}
            </div>
            {reactTab === 'stickers'
              ? <StickerPanel onPick={st => { bumpSticker(st.id); handleReact(reactPickerFor, stickerReaction(st.id), st.url); setReactPickerFor(null) }} />
              : <EmojiPicker onPick={e => { handleReact(reactPickerFor, e); setReactPickerFor(null) }} />}
            <div className="h-[max(0.5rem,env(safe-area-inset-bottom))]" />
          </div>
        </div>
      )}
      {superFor && (() => {
        const target = messages.find(x => x.id === superFor)
        if (!target) return null
        return (
          <SuperReactionSheet list={readSuperReactions(target.metadata)} meId={me.employeeId}
            ownMessage={target.senderId === me.employeeId} mask={cqid => showName(null, cqid)}
            onPick={kind => { handleSuper(target.id, kind); setSuperFor(null) }}
            onClose={() => setSuperFor(null)} />
        )
      })()}
      {convMenu && convMenuItems(convMenu.conv, convMenu.room).length > 0 && (
        <ActionSheet anchor={convMenu} onClose={() => setConvMenu(null)} items={convMenuItems(convMenu.conv, convMenu.room)} title={convDisplayName(convMenu.conv)} />
      )}
      {forwardIds && (
        <ForwardDialog messageIds={forwardIds} conversations={conversations} nameOf={convDisplayName}
          onClose={() => setForwardIds(null)}
          onDone={(sent, targets) => {
            setForwardIds(null)
            flash(sent ? `Forwarded to ${targets.length} chat${targets.length === 1 ? '' : 's'}` : 'Nothing was forwarded')
            if (activeId && targets.includes(activeId)) openConversation(activeId)
            else void refreshList()
          }} />
      )}
      {infoFor && <MessageInfoDialog message={infoFor} mask={showName} onClose={() => setInfoFor(null)} />}
      {linkFor && (
        <ModalOverlay onClose={() => setLinkFor(null)}>
          <div className="w-[min(24rem,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-4 shadow-xl">
            <h2 className="text-base font-semibold">Which task is this for?</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">It marks the task Started and lets others approve the file.</p>
            <div className="mt-3 max-h-[50dvh] space-y-1 overflow-y-auto">
              {(myOpenTasks ?? []).map(t => (
                <button key={t.id} type="button" onClick={() => void linkWork(linkFor, t.id)}
                  className="flex w-full items-center gap-2 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-muted">
                  <WorkDot status={t.status} />
                  <span className="min-w-0 flex-1 truncate">{t.taskNumber ? `#${t.taskNumber} ` : ''}{t.title}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{WORK_STATUS_LABEL[t.status] ?? t.status}</span>
                </button>
              ))}
            </div>
          </div>
        </ModalOverlay>
      )}
      {showSendAs && (
        <SendAsDialog meId={me.employeeId} people={people ?? []} settings={sendAsSettings} showName={showName}
          onChanged={reloadSendAs} onClose={() => setShowSendAs(false)} />
      )}
      {showSwipeSettings && (
        <SwipeActionsDialog value={swipeActions} onChange={next => { setSwipeActions(next); saveSwipeActions(next) }} onClose={() => setShowSwipeSettings(false)} />
      )}
      {roomSearch === 'sheet' && active && (
        <RoomSearchDialog conversationId={active.id} members={active.members} showName={showName} loaded={messages} onClose={() => setRoomSearch(false)}
          onJump={(id, parentId) => { setRoomSearch(false); if (parentId) setThreadRootId(parentId); else jumpToMessage(id) }} />
      )}
      {moveFrom && (
        <MoveToWorkDialog message={moveFrom} onClose={() => setMoveFrom(null)}
          onMoved={(_targetId, name) => {
            const id = moveFrom.id
            setMoveFrom(null)
            setMessages(prev => prev.filter(x => x.id !== id && x.parentId !== id))
            flash(`Moved to ${name}`)
          }} />
      )}
      {quickTasks !== null && (
        <QuickTasksDialog defaultClientId={workClientId} clientName={active?.clientId && active.clientId === workClientId ? active.clientName : null}
          initialText={quickTasks}
          onClose={() => setQuickTasks(null)}
          onCreated={ids => {
            setQuickTasks(null)
            if (ids.length === 1) setCreatedRequest({ id: ids[0], conversationId: activeId })
            openWorkPanel()
            flash(`${ids.length} task${ids.length === 1 ? '' : 's'} added — open one in Work to discuss it`)
          }} />
      )}
      {(requestFrom || showNewRequest) && (
        <RequestFromMessageDialog message={requestFrom} defaultClientId={workClientId} clientName={active?.clientId && active.clientId === workClientId ? active.clientName : null}
          senderLabel={requestFrom?.senderId === me.employeeId ? me.cqid : requestFrom?.senderCqid ?? 'a colleague'}
          onClose={() => { setRequestFrom(null); setShowNewRequest(false) }}
          onCreated={id => {
            if (id) setCreatedRequest({ id, conversationId: activeId })
            setRequestFrom(null)
            setShowNewRequest(false)
            openWorkPanel()
            flash('Request created')
          }} />
      )}
      {details && active && (
        <ChatDetailsDialog conversation={active} title={convDisplayName(active)} initialTab={details}
          onClose={() => setDetails(null)}
          onRename={active.canRename ? () => { setDetails(null); setRenameTarget(active) } : undefined}
          onChangeType={active.canRename && canChangeRoomKind(active) ? () => { setDetails(null); setTypeTarget(active) } : undefined}
          onArchive={active.canArchive ? () => { setDetails(null); setLifecycleTarget({ conv: active, action: 'archive' }) } : undefined}
          onDelete={active.canDelete ? () => { setDetails(null); askDeleteConv(active) } : undefined}
          onChanged={patch => patchConversation(active.id, patch)}
          onJump={jumpToMessage}
          onOpenImage={(images, startId) => setViewer({ images, startId })} />
      )}
      {showMyPicture && (
        <MyPictureDialog me={me} current={myPicture}
          onClose={() => setShowMyPicture(false)}
          onSaved={value => { setMyPictureSaved(value); setShowMyPicture(false); void refreshList() }} />
      )}
      {showStarred && (
        <StarredDialog onClose={() => setShowStarred(false)} onOpen={openAndJump}
          convName={(id, fallback) => {
            const c = conversations.find(x => x.id === id)
            return c ? convDisplayName(c) : (fallback ?? 'Chat')
          }} />
      )}
      {showPoll && activeId && (
        <PollDialog conversationId={activeId} onClose={() => setShowPoll(false)} onCreated={() => setShowPoll(false)} />
      )}
      {notifyFor && (
        <NotifyPickDialog
          members={notifyFor.room.members.filter(x => x.employeeId !== me.employeeId).map(x => ({ id: x.employeeId, label: nameOfId(x.employeeId), seen: notifyFor.m.readerIds.includes(x.employeeId) }))}
          initial={notifyFor.ticked}
          onClose={() => setNotifyFor(null)}
          onSend={ids => { const { m, room } = notifyFor; setNotifyFor(null); sendNotify(m, room, ids) }} />
      )}
      {reminderFor !== null && activeId && (
        <ReminderDialog conversationId={activeId} initialText={reminderFor.text} clientRoom={!!active?.clientId} showName={showName}
          about={reminderFor.about ?? null} meId={me.employeeId} initialRecipients={reminderFor.recipients ?? []}
          members={(active?.members ?? []).map(mb => ({ employeeId: mb.employeeId, cqid: mb.cqid }))}
          onClose={() => setReminderFor(null)}
          onDone={(r, now) => {
            const fromDraft = !reminderFor.about && !!reminderFor.text
            setReminderFor(null)
            if (fromDraft) { draftStore.set(`${me.employeeId}:${activeId}:main`, ''); setDraftVersion(value => value + 1) }
            flash(now ? 'Reminder sent to the chat' : `Reminder set for ${new Date(r.remindAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`)
          }} />
      )}
      {scheduleText !== null && activeId && (
        <ScheduleDialog conversationId={activeId} initialText={scheduleText} onClose={() => setScheduleText(null)}
          onScheduled={s => {
            setScheduleText(null)
            draftStore.set(`${me.employeeId}:${activeId}:main`, ''); setDraftVersion(value => value + 1)
            flash(`Scheduled for ${new Date(s.sendAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`)
          }} />
      )}
      {viewer && <ImageViewer images={viewer.images} startId={viewer.startId} onClose={() => setViewer(null)} />}
      {archivedUndo && <div className="fixed inset-x-0 bottom-36 z-[230] flex justify-center px-4">
        <div className="flex items-center gap-3 rounded-xl border border-border bg-popover px-4 py-2 text-sm shadow-lg">
          <span>Chat archived</span>
          <button type="button" disabled={undoPending} className="rounded px-2 py-1 font-medium text-primary hover:bg-muted" onClick={async () => {
            setUndoPending(true)
            try {
              const result = await restoreConversation(archivedUndo)
              if (!result.ok) { flash(result.error); return }
              setArchivedUndo(null)
              void refreshList()
              flash('Chat restored')
            } catch { flash('Could not restore this chat.') }
            finally { setUndoPending(false) }
          }}>{undoPending ? 'Restoring…' : 'Undo'}</button>
        </div>
      </div>}
      {toast && (
        <div role="status" className="pointer-events-none fixed inset-x-0 bottom-24 z-[230] flex justify-center px-4">
          <span className="rounded-full bg-foreground px-4 py-2 text-sm text-background shadow-xl">{toast}</span>
        </div>
      )}
    </div>
    </div>
    </MentionTargets.Provider>
    </TypingContext.Provider>
  )
}

// ── Composer (shared by main thread + reply panel) ───────────────────────────

/**
 * Drafts, kept on this device so a half-written message survives closing the
 * app or the tab (it used to be lost with the tab). Each is stamped with when
 * it was written and forgotten after two weeks.
 */
const DRAFT_PREFIX = 'chat_draft_v3:'
const DRAFT_KEEP_MS = 14 * 24 * 60 * 60 * 1000
const draftListeners = new Set<(key: string, value: string) => void>()
const draftStore = {
  read(key?: string): string {
    if (!key) return ''
    try {
      const raw = localStorage.getItem(DRAFT_PREFIX + key)
      if (!raw) return ''
      const bar = raw.indexOf('|')
      if (bar < 0 || Date.now() - Number(raw.slice(0, bar)) > DRAFT_KEEP_MS) { localStorage.removeItem(DRAFT_PREFIX + key); return '' }
      return raw.slice(bar + 1)
    } catch { return '' }
  },
  write(key: string | undefined, value: string) {
    if (!key) return
    try {
      if (value.trim()) localStorage.setItem(DRAFT_PREFIX + key, `${Date.now()}|${value}`)
      else localStorage.removeItem(DRAFT_PREFIX + key)
    } catch { /* private window — the draft lives for this visit only */ }
  },
  /** Written from outside the box (sent later, made into a reminder, restored after a failed send): the open box follows. */
  set(key: string | undefined, value: string) {
    if (!key) return
    draftStore.write(key, value)
    for (const listener of draftListeners) listener(key, value)
  },
  /** The chats that have something unsent in their main box. */
  chatsWithDrafts(employeeId: string): Set<string> {
    const ids = new Set<string>()
    const prefix = `${DRAFT_PREFIX}${employeeId}:`
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (!key?.startsWith(prefix)) continue
        if (!draftStore.read(key.slice(DRAFT_PREFIX.length)).trim()) continue
        const id = key.slice(prefix.length).split(':')[0]
        if (id) ids.add(id)
      }
    } catch { /* storage can be unavailable */ }
    return ids
  },
}

/** Read once: a phone's Enter is a new line, and its keyboard should not jump up for an emoji. */
const isTouchDevice = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches

/**
 * Put the cursor in the chat's message box now, while the tap that asked for
 * it is still going on. iPhone opens the keyboard only for a focus made during
 * a tap: Reply used to focus a moment later, so the keyboard never came up.
 * Edit calls it too: its own box appears a moment later and takes the focus
 * over, and the keyboard, already up, stays.
 */
function focusComposer() {
  if (typeof document === 'undefined') return
  const box = document.querySelector<HTMLTextAreaElement>('textarea[data-chat-composer="main"]:not([disabled])')
  box?.focus({ preventScroll: true })
}

function Composer({ placeholder, members, disabled, onSend, onTyping, onVoice, replyTo, onCancelReply, showName,
  draftKey, onDraftChanged, files = NO_FILES, onFilesChange, onSendFiles, keepOriginals = false, uploading, onStopFiles, onSchedule, onReminder, onPoll, onRequest, onQuickTasks, canUrgent = false, groups, rooms, onSticker, onEditLast }: {
  placeholder: string
  members: { employeeId: string; name: string; cqid: string }[]
  disabled: boolean
  onSend: (text: string, opts?: { urgent?: boolean }) => Promise<boolean>
  onTyping?: () => void
  onVoice?: (rec: VoiceRecording) => void
  replyTo?: ChatMessage | null
  onCancelReply?: () => void
  showName?: (name?: string | null, cqid?: string | null) => string
  /** Employee + conversation + thread — isolated drafts in this browser tab. */
  draftKey?: string
  onDraftChanged?: () => void
  /** Files waiting to be sent (picked, pasted or dropped). */
  files?: File[]
  onFilesChange?: (files: File[]) => void
  onSendFiles?: (files: File[], caption: string, opts?: { original?: boolean }) => Promise<{ ok: boolean; captionSent: boolean }>
  /** This room keeps every picture in full quality: the HD switch is on and fixed. */
  keepOriginals?: boolean
  /** e.g. "Sending 2 of 3…" while files upload. */
  uploading?: string | null
  onStopFiles?: () => void
  onSchedule?: (text: string) => void
  /** Set a reminder for the room, prefilled with the draft. */
  onReminder?: (text: string) => void
  onPoll?: () => void
  /** Start a request for this chat's client, from the + menu. */
  onRequest?: () => void
  /** Quick tasks (a list, one per line) for this chat's client: from the attach menu, or "/" at the start of the message box. */
  onQuickTasks?: (text: string) => void
  /** Admins may mark a message urgent: it alerts everyone, even in a muted chat. */
  canUrgent?: boolean
  /** Departments that can be mentioned as a group: @social-media. */
  groups?: { slug: string; name: string }[]
  /** Rooms I am in, mentionable as #social-media-cirqle: a tap on the chip opens the room. */
  rooms?: { slug: string; name: string }[]
  /** Send a sticker from my library. Without it there is no Stickers tab and pasting never offers one. */
  onSticker?: (sticker: Sticker) => void
  /** Up arrow in an empty box: edit my last message (as in Slack and WhatsApp desktop). */
  onEditLast?: () => void
}) {
  const mask = showName ?? ((_name?: string | null, cqid?: string | null) => cqid || '—')
  const [urgent, setUrgent] = useState(false)
  /** Send pictures in full quality too (Save HD for printing, clients). Off by default: a chat picture is sent small, for speed. */
  const [hd, setHd] = useState(false)
  const shrinkable = files.some(f => isShrinkable(f.type, f.size))
  /** Emoji or my stickers, in the smiley popover. */
  const [pickerTab, setPickerTab] = useState<'emoji' | 'stickers'>('emoji')
  /** A pasted picture that looks like a sticker: ask how to send it. */
  const [stickerOffer, setStickerOffer] = useState<{ file: File; url: string } | null>(null)
  const [stickerBusy, setStickerBusy] = useState<string | null>(null)
  useEffect(() => () => { if (stickerOffer) URL.revokeObjectURL(stickerOffer.url) }, [stickerOffer])
  const offerSticker = async (mode: 'send' | 'save' | 'photo') => {
    if (!stickerOffer) return
    const { file } = stickerOffer
    if (mode === 'photo') { addFiles([file]); setStickerOffer(null); return }
    setStickerBusy(mode === 'send' ? 'Sending sticker…' : 'Saving…')
    const res = await addStickerFile(file)
    setStickerBusy(null)
    if (!res.ok) { setSendError(res.error); return }
    setStickerOffer(null)
    if (mode === 'send') onSticker?.(res.sticker)
    else setSendError(null)
  }
  // Read with the first drawing: the box used to open empty and fill in a moment later.
  const [draft, setDraftState] = useState(() => draftStore.read(draftKey))
  const draftRef = useRef(draft)
  useEffect(() => { draftRef.current = draft }, [draft])
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  /** Composing during the team's quiet hours: the hint shows until dismissed, and stays away the rest of that night. */
  const [lateHint, setLateHint] = useState(() => {
    if (!hourInQuiet(hourIn(new Date(), DEFAULT_TIMEZONE), DEFAULT_QUIET)) return false
    try { return Number(localStorage.getItem(LATE_HINT_OFF_KEY) || 0) < Date.now() } catch { return true }
  })
  const dismissLateHint = () => {
    setLateHint(false)
    try { localStorage.setItem(LATE_HINT_OFF_KEY, String(nextQuietEnd().getTime())) } catch { /* not remembered */ }
  }
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const [sendError, setSendError] = useState<string | null>(null)
  // The draft was changed from outside this box ("Send later" took it, a failed send gave it back).
  useEffect(() => {
    const listener = (key: string, value: string) => { if (key === draftKey) setDraftState(value) }
    draftListeners.add(listener)
    return () => { draftListeners.delete(listener) }
  }, [draftKey])
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  /** The token after a # before the caret, while one is being typed. */
  const [roomQuery, setRoomQuery] = useState<string | null>(null)
  const [recording, setRecording] = useState(false)   // the voice recorder has the row
  const [showEmoji, setShowEmoji] = useState(false)
  const [showMore, setShowMore] = useState(false)
  // The phone's Back button closes the attach menu or the emoji panel, not the chat under it.
  useBackClose(showMore, () => setShowMore(false))
  useBackClose(showEmoji, () => setShowEmoji(false))
  const fileRef = useRef<HTMLInputElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  /** More than one line of text: the field takes the full width and the buttons drop below it, as in WhatsApp. */
  const [expanded, setExpanded] = useState(false)
  /** The field has focus — on a phone the keyboard is up, so the home-bar gap below the composer is dropped. */
  const [typing, setTyping] = useState(false)
  // The page only needs to know when a draft appears or goes (the "Draft"
  // mark in the list). Telling it on every letter re-drew the whole chat page,
  // every message included, once per keystroke.
  const setDraft = (value: string) => {
    const flipped = !value.trim() !== !draft.trim()
    setDraftState(value); draftStore.write(draftKey, value)
    if (flipped) onDraftChanged?.()
  }
  // Choosing Reply puts the cursor in the box: the next thing anyone does is
  // type. (After the menu has closed and given focus back, hence the tick.)
  const replyingTo = replyTo?.id ?? null
  useEffect(() => {
    if (!replyingTo) return
    const t = setTimeout(() => taRef.current?.focus(), 0)
    return () => clearTimeout(t)
  }, [replyingTo])

  const previews = useMemo(() => files.map(f => (f.type.startsWith('image/') ? URL.createObjectURL(f) : null)), [files])
  useEffect(() => () => { previews.forEach(u => { if (u) URL.revokeObjectURL(u) }) }, [previews])
  const addFiles = (list: FileList | File[]) => {
    const next = [...list].filter(f => f.size > 0).map(f => {
      // WhatsApp audio often comes without a type; label it so it plays in the chat.
      if (f.type && f.type !== 'application/octet-stream') return f
      const type = audioMimeFromName(f.name)
      return type ? new File([f], f.name, { type, lastModified: f.lastModified }) : f
    })
    if (next.length && onFilesChange) onFilesChange([...files, ...next].slice(0, 10))
  }

  const mentionMatches = useMemo(() => {
    if (mentionQuery === null) return []
    const q = mentionQuery.toLowerCase()
    return members
      .filter(m => !q || m.name.toLowerCase().includes(q) || m.cqid.toLowerCase().includes(q))
      .slice(0, 6)
  }, [mentionQuery, members])
  // Group mentions: everyone here, or everyone here from one department.
  const groupMatches = useMemo(() => {
    if (mentionQuery === null || !groups) return []
    const q = mentionQuery.toLowerCase()
    return [{ slug: 'everyone', name: 'Everyone in this chat' }, ...groups]
      .filter(g => !q || g.slug.includes(q) || g.name.toLowerCase().includes(q))
      .slice(0, 4)
  }, [mentionQuery, groups])
  const roomMatches = useMemo(() => {
    if (roomQuery === null || !rooms) return []
    const q = roomQuery.toLowerCase()
    return rooms.filter(r => !q || r.slug.includes(q) || r.name.toLowerCase().includes(q)).slice(0, 6)
  }, [roomQuery, rooms])
  /** Keyboard choice in the @ / # pickers: Up/Down move, Enter or Tab picks, Esc closes. Resets as the list changes. */
  // Highlighted row in the @ / # picker, keyed on the query so it resets to 0 as the user types.
  const [pick, setPick] = useState<{ key: string; idx: number }>({ key: '', idx: 0 })
  type MentionOption = { kind: 'group'; slug: string } | { kind: 'person'; person: { name: string; cqid: string } }
  const mentionOptions = useMemo<MentionOption[]>(() => [
    ...groupMatches.map(g => ({ kind: 'group' as const, slug: g.slug })),
    ...mentionMatches.map(m => ({ kind: 'person' as const, person: m })),
  ], [groupMatches, mentionMatches])
  const pickerCount = mentionQuery !== null ? mentionOptions.length : roomQuery !== null ? roomMatches.length : 0
  const pickKey = mentionQuery !== null ? `@${mentionQuery}` : roomQuery !== null ? `#${roomQuery}` : ''
  const pickIdx = pick.key === pickKey ? pick.idx : 0
  const setPickIdx = (idx: number) => setPick({ key: pickKey, idx })
  const pickAt = Math.min(pickIdx, Math.max(0, pickerCount - 1))
  const pickerOpen = pickerCount > 0
  useEffect(() => {
    if (!pickerOpen) return
    document.querySelector<HTMLElement>(`[data-pick-row="${pickAt}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [pickAt, pickerOpen])
  /**
   * Put `sigil + label + space` in place of the word being typed before the
   * caret, and leave the caret right after it (it used to jump to the end of
   * the text, so a name added mid-sentence sent the next letters to the end).
   */
  const placeToken = (sigil: '@' | '#', label: string) => {
    const ta = taRef.current
    const caret = ta?.selectionStart ?? draft.length
    const start = draft.slice(0, caret).lastIndexOf(sigil)
    if (start < 0) return
    const before = `${draft.slice(0, start)}${sigil}${label} `
    setDraft(before + draft.slice(caret).replace(/^ /, ''))
    const pos = before.length
    requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(pos, pos) })
  }
  const insertRoom = (slug: string) => { placeToken('#', slug); setRoomQuery(null) }
  const insertGroup = (slug: string) => { placeToken('@', slug); setMentionQuery(null) }

  const updateDraft = (value: string) => {
    setDraft(value)
    if (value.trim()) onTyping?.()
    // Mention autocomplete: token after the last '@' before the caret
    const caret = taRef.current?.selectionStart ?? value.length
    const upToCaret = value.slice(0, caret)
    const at = upToCaret.lastIndexOf('@')
    const hash = upToCaret.lastIndexOf('#')
    if (at >= 0 && at > hash && (at === 0 || /\s/.test(upToCaret[at - 1]))) {
      const token = upToCaret.slice(at + 1)
      if (!token.includes('\n') && token.length <= 24) { setMentionQuery(token); setRoomQuery(null); return }
    }
    setMentionQuery(null)
    // Room autocomplete: token after the last '#' before the caret
    if (rooms?.length && hash >= 0 && (hash === 0 || /\s/.test(upToCaret[hash - 1]))) {
      const token = upToCaret.slice(hash + 1)
      if (!token.includes('\n') && token.length <= 40) { setRoomQuery(token); return }
    }
    setRoomQuery(null)
  }

  const insertMention = (m: { name: string; cqid: string }) => {
    // The box shows the person as I see them (a name only if I may see it);
    // the message itself always carries the CQID (toWireMentions on the way out).
    placeToken('@', mask(m.name, m.cqid))
    setMentionQuery(null)
  }

  const insertEmoji = (emoji: string) => {
    const ta = taRef.current
    const start = ta?.selectionStart ?? draft.length, end = ta?.selectionEnd ?? draft.length
    setDraft(draft.slice(0, start) + emoji + draft.slice(end))
    // Put the caret after the emoji once React has written the new value.
    // Not on a phone: focusing the box there brings the keyboard up over the emoji panel being used.
    if (isTouchDevice()) return
    requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(start + emoji.length, start + emoji.length) })
  }

  /** What leaves the box: shown names back to CQIDs, so no name reaches the message. */
  const wire = (text: string) => toWireMentions(text, members.map(m => ({ label: mask(m.name, m.cqid), cqid: m.cqid })))
  const canSend = !!draft.trim() || files.length > 0
  // "/" (or "/task") at the start of the box is a quick-task list, not a message.
  const openQuickTasks = () => { if (!onQuickTasks) return; onQuickTasks(draft); setDraft('') }
  const send = async () => {
    if (onQuickTasks && wantsQuickTasks(draft) && !files.length) { openQuickTasks(); return }
    const text = wire(draft.trim())
    if ((!text && !files.length) || disabled || sendingRef.current) return
    setSendError(null)
    setMentionQuery(null)
    setRoomQuery(null)
    setShowEmoji(false)
    setShowMore(false)
    if (!(files.length && onSendFiles)) {
      // Plain text: the box is free again at once and the bubble is already on
      // screen. It used to be locked until the server answered, so a second
      // message could not be typed while the first was on its way.
      const typed = draft
      const wasUrgent = urgent
      setDraft('')
      setUrgent(false)
      if (!isTouchDevice() || document.activeElement === taRef.current) taRef.current?.focus()
      const giveBack = (reason: string) => {
        // Not sent: the words come back, ahead of anything typed since.
        if (mounted.current) {
          const now = draftRef.current
          setDraft(now.trim() ? `${typed}\n${now}` : typed)
          if (wasUrgent) setUrgent(true)
          setSendError(reason)
        } else {
          const kept = draftStore.read(draftKey)
          draftStore.write(draftKey, kept.trim() ? `${typed}\n${kept}` : typed)
          onDraftChanged?.()
        }
      }
      try {
        if (!await onSend(text, wasUrgent ? { urgent: true } : undefined)) giveBack('Message not sent. Your words are back in the box; try again.')
      } catch (error) {
        giveBack(error instanceof Error && error.message && !/fetch|network|load failed/i.test(error.message)
          ? error.message : 'Message not sent: no connection. Your words are back in the box; try again.')
      }
      return
    }
    sendingRef.current = true
    setSending(true)
    try {
      const result = await onSendFiles(files, text, { original: hd || keepOriginals })
      if (result.captionSent) setDraft('')
      if (!result.ok) { setSendError('Some files were not sent. Your remaining attachments are ready to retry.'); return }
      setDraft('')
      setUrgent(false)
      // On a phone only when the box still had the focus: otherwise this popped the keyboard up by itself.
      if (!isTouchDevice() || document.activeElement === taRef.current) taRef.current?.focus()
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Message not sent. Your draft is saved; try again.')
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  // Grow with the text (wrapped lines too, not just new lines), up to about six
  // lines, then scroll inside — and switch to the stacked layout past one line.
  // The one-line decision is made against the one-line field's width (kept from
  // when it was last on one line), so the layout cannot flip back and forth as
  // the field widens and narrows.
  const oneLineWidth = useRef(0)
  const measureCtx = useRef<CanvasRenderingContext2D | null>(null)
  useLayoutEffect(() => {
    const ta = taRef.current
    if (!ta) return
    const cs = getComputedStyle(ta)
    const line = parseFloat(cs.lineHeight) || 22
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
    if (!expanded && ta.clientWidth > 40) oneLineWidth.current = ta.clientWidth
    let next = false
    if (draft.includes('\n')) next = true
    else if (draft && oneLineWidth.current) {
      const ctx = (measureCtx.current ??= document.createElement('canvas').getContext('2d'))
      if (ctx) { ctx.font = `${cs.fontSize} ${cs.fontFamily}`; next = ctx.measureText(draft).width > oneLineWidth.current - padX - 4 }
    }
    if (next !== expanded) { setExpanded(next); return } // re-runs at the new width
    ta.style.height = 'auto'
    const max = line * 6 + pad
    ta.style.height = `${Math.min(ta.scrollHeight, max)}px`
    ta.style.overflowY = ta.scrollHeight > max ? 'auto' : 'hidden'
  }, [draft, recording, expanded])

  const iconBtn = 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 md:h-9 md:w-9'
  return (
    <div className={`relative border-t border-border bg-background px-2 pt-1.5 md:p-3 md:px-5 ${typing ? 'pb-1.5' : 'pb-[max(0.375rem,env(safe-area-inset-bottom))]'} md:pb-3`}>
      {sendError && <p role="alert" className="mb-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs text-destructive">{sendError}</p>}
      {/* Late at night a plain message alerts nobody until morning: offer to send it then.
          Not with an @mention: that rings now, as the writer meant it to. */}
      {lateHint && onSchedule && draft.trim() && mentionQuery === null && !hasMention(draft) && (
        <div className="mb-1.5 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-1 text-xs text-muted-foreground">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">No alerts till {QUIET_END_LABEL}</span>
          <button type="button" onClick={() => onSchedule(wire(draft))} className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline">Send at {QUIET_END_LABEL}</button>
          <button type="button" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={dismissLateHint} aria-label="Dismiss" className="-mr-1 shrink-0 rounded p-1 hover:text-foreground"><X className="h-3 w-3" /></button>
        </div>
      )}
      {replyTo && onCancelReply && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border-l-2 border-l-foreground/60 bg-muted/50 px-3 py-1.5">
          <CornerUpLeft className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-medium">
              Replying to {mask(replyTo.senderName, replyTo.senderCqid)}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {replyTo.kind === 'voice'
                ? <><Mic className="mr-0.5 inline h-3 w-3" />Voice message</>
                : replyTo.kind === 'file' ? 'File' : replyTo.body}
            </span>
          </span>
          <button type="button" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={onCancelReply} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Cancel reply">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {files.length > 0 && shrinkable && (
        <div className="mb-1 flex items-center justify-between gap-2 px-1 text-xs">
          <span className="truncate text-muted-foreground">
            {keepOriginals ? 'This room keeps pictures in full quality.' : hd ? 'Full quality: the original is kept for Save HD and printing.' : 'Pictures are sent small for speed.'}
          </span>
          <button type="button" role="switch" aria-checked={hd || keepOriginals} disabled={keepOriginals} onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => setHd(v => !v)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${hd || keepOriginals ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:text-foreground'} disabled:opacity-70`}
            title={keepOriginals ? 'Every picture here is kept in full quality' : 'Send the original too, in full quality'}>
            HD {hd || keepOriginals ? 'on' : 'off'}
          </button>
        </div>
      )}
      {files.length > 0 && (
        <div className="mb-2 flex gap-2 overflow-x-auto rounded-lg bg-muted/40 p-2">
          {files.map((f, i) => (
            <div key={`${f.name}-${i}`} className="relative shrink-0">
              {previews[i] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={previews[i]!} alt={f.name} className="h-16 w-16 rounded-lg border border-border object-cover" />
              ) : (
                <div className="flex h-16 w-28 flex-col justify-center rounded-lg border border-border bg-background px-2">
                  <FileText className="h-4 w-4 text-muted-foreground" />
                  <span className="truncate text-[11px]">{f.name}</span>
                  <span className="text-[10px] text-muted-foreground">{formatBytes(f.size)}</span>
                </div>
              )}
              <button type="button" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => onFilesChange?.(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}
                className="absolute -right-1.5 -top-1.5 rounded-full border border-border bg-background p-0.5 text-muted-foreground hover:text-foreground">
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      {uploading && <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <p role="status" className="flex items-center gap-1.5"><RefreshCw className="h-3 w-3 animate-spin" /> {uploading}</p>
        {onStopFiles && <button type="button" onClick={onStopFiles} className="rounded px-2 py-1 underline hover:text-foreground">Stop</button>}
      </div>}
      {urgent && (
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-red-500">
          <AlertTriangle className="h-3.5 w-3.5" /> Urgent: alerts everyone, muted or not
          <button type="button" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => setUrgent(false)} className="ml-auto rounded p-0.5 hover:bg-muted" aria-label="Not urgent"><X className="h-3 w-3" /></button>
        </p>
      )}
      {roomQuery !== null && roomMatches.length > 0 && (
        <div role="listbox" aria-label="Rooms" className="absolute bottom-full left-3 z-20 mb-1 max-h-[min(40dvh,18rem)] w-[min(18rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-xl border border-border bg-background shadow-lg">
          {roomMatches.map((r, i) => (
            <button key={r.slug} type="button" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => insertRoom(r.slug)} data-pick-row={i} aria-selected={i === pickAt} role="option"
              onMouseEnter={() => setPickIdx(i)}
              className={`flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted ${i === pickAt ? 'bg-muted' : ''}`}>
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-violet-500/20 text-violet-400"><Hash className="h-3.5 w-3.5" /></span>
              <span className="min-w-0 flex-1 truncate text-sm">{r.name}</span>
              <span className="truncate text-xs text-muted-foreground">#{r.slug}</span>
            </button>
          ))}
        </div>
      )}
      {mentionQuery !== null && (mentionMatches.length > 0 || groupMatches.length > 0) && (
        <div role="listbox" aria-label="Mentions" className="absolute bottom-full left-3 z-20 mb-1 max-h-[min(40dvh,18rem)] w-[min(18rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-xl border border-border bg-background shadow-lg">
          {groupMatches.map((g, i) => (
            <button key={g.slug} type="button" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => insertGroup(g.slug)} data-pick-row={i} aria-selected={i === pickAt} role="option"
              onMouseEnter={() => setPickIdx(i)}
              className={`flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted ${i === pickAt ? 'bg-muted' : ''}`}>
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-violet-500/20 text-violet-400"><Users2 className="h-3.5 w-3.5" /></span>
              <span className="min-w-0 flex-1 truncate text-sm">@{g.slug}</span>
              <span className="truncate text-xs text-muted-foreground">{g.slug === 'everyone' ? 'everyone' : 'department'}</span>
            </button>
          ))}
          {mentionMatches.map((m, j) => { const i = groupMatches.length + j; return (
            <button key={m.employeeId} type="button" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => insertMention(m)} data-pick-row={i} aria-selected={i === pickAt} role="option"
              onMouseEnter={() => setPickIdx(i)}
              className={`flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted ${i === pickAt ? 'bg-muted' : ''}`}>
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-[10px] font-medium">{initials(mask(m.name, m.cqid))}</span>
              <span className="text-sm">{mask(m.name, m.cqid)}</span>
              {mask(m.name, m.cqid) !== m.cqid && <span className="ml-auto text-xs text-muted-foreground">{m.cqid}</span>}
            </button>
          ) })}
        </div>
      )}
      {stickerOffer && (
        <div className="mx-3 mb-2 flex items-center gap-3 rounded-xl border border-border bg-muted/40 p-2">
          {/* A local preview of the pasted picture. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={stickerOffer.url} alt="Pasted sticker" className="h-14 w-14 shrink-0 object-contain" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium">{stickerBusy ?? 'This looks like a sticker'}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button type="button" disabled={!!stickerBusy} onClick={() => void offerSticker('send')}
                className="h-7 rounded-lg bg-primary px-2.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">Send as sticker</button>
              <button type="button" disabled={!!stickerBusy} onClick={() => void offerSticker('save')}
                className="h-7 rounded-lg bg-background px-2.5 text-[11px] font-medium ring-1 ring-border hover:bg-muted disabled:opacity-50">Save to my stickers</button>
              <button type="button" disabled={!!stickerBusy} onClick={() => void offerSticker('photo')}
                className="h-7 rounded-lg px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground disabled:opacity-50">Send as photo</button>
            </div>
          </div>
          <button type="button" onClick={() => setStickerOffer(null)} aria-label="Dismiss" className="self-start rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
      )}
      {showEmoji && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setShowEmoji(false)} />
          <div className="pop-up absolute bottom-full left-3 right-3 z-20 mb-1 max-w-sm origin-bottom-left overflow-hidden rounded-xl border border-border bg-background pt-2 shadow-xl">
            {onSticker && (
              <div role="tablist" className="mx-2 mb-2 grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5 text-xs font-medium">
                {(['emoji', 'stickers'] as const).map(t => (
                  <button key={t} type="button" role="tab" aria-selected={pickerTab === t} onClick={() => setPickerTab(t)}
                    className={`h-7 rounded-md ${pickerTab === t ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                    {t === 'emoji' ? 'Emoji' : 'Stickers'}
                  </button>
                ))}
              </div>
            )}
            {onSticker && pickerTab === 'stickers'
              ? <StickerPanel onPick={st => { setShowEmoji(false); onSticker(st) }} />
              : <EmojiPicker onPick={insertEmoji} />}
          </div>
        </>
      )}
      {onQuickTasks && wantsQuickTasks(draft) && !showMore && (
        <div className="absolute bottom-full left-3 z-20 mb-1">
          <button type="button" onMouseDown={e => e.preventDefault()} onClick={openQuickTasks}
            className="pop-up flex items-center gap-2 rounded-xl border border-border bg-background px-3 py-2 text-sm shadow-xl hover:bg-muted">
            <ListChecks className="h-4 w-4 text-primary" /> Quick tasks <span className="text-xs text-muted-foreground">one per line · Enter</span>
          </button>
        </div>
      )}
      {showMore && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setShowMore(false)} />
          <div role="menu" className="pop-up absolute bottom-full left-3 z-20 mb-1 w-56 origin-bottom-left overflow-hidden rounded-xl border border-border bg-background py-1 shadow-xl">
            <button onClick={() => { setShowMore(false); fileRef.current?.click() }} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted">
              <Paperclip className="h-4 w-4 text-muted-foreground" /> Photo or file
            </button>
            {onRequest && (
              <button onClick={() => { setShowMore(false); onRequest() }} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted">
                <ClipboardList className="h-4 w-4 text-muted-foreground" /> New request
              </button>
            )}
            {onQuickTasks && (
              <button onClick={() => { setShowMore(false); onQuickTasks(draft.trim()) }} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted">
                <ListChecks className="h-4 w-4 text-muted-foreground" /> Quick tasks
              </button>
            )}
            {onPoll && (
              <button onClick={() => { setShowMore(false); onPoll() }} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted">
                <BarChart3 className="h-4 w-4 text-muted-foreground" /> Poll
              </button>
            )}
            {onSchedule && (
              <button onClick={() => { setShowMore(false); onSchedule(wire(draft.trim())) }} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted">
                <Clock className="h-4 w-4 text-muted-foreground" /> Send later
              </button>
            )}
            {onReminder && (
              <button onClick={() => { setShowMore(false); onReminder(wire(draft.trim())) }} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted">
                <BellRing className="h-4 w-4 text-amber-500" /> Reminder
              </button>
            )}
            {canUrgent && (
              <button onClick={() => { setShowMore(false); setUrgent(u => !u) }} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted">
                <AlertTriangle className={`h-4 w-4 ${urgent ? 'text-red-500' : 'text-muted-foreground'}`} /> {urgent ? 'Not urgent' : 'Mark urgent'}
              </button>
            )}
          </div>
        </>
      )}
      {/* One line: [attach] [text] [emoji] [send]. Past one line the text takes the
          full width on top and the buttons sit in a row beneath it (WhatsApp). */}
      <div className={`flex flex-wrap items-end gap-x-0.5 rounded-[22px] border border-border bg-violet-50/50 px-1 py-1 shadow-sm focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/10 dark:bg-violet-950/20 ${expanded && !recording ? 'gap-y-0.5' : ''}`}>
        {onFilesChange && (
          <>
            <input ref={fileRef} type="file" multiple className="hidden"
              onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = '' }} />
            {!recording && <button onClick={() => setShowMore(v => !v)} disabled={disabled || sending} className={iconBtn} aria-label="Attach or add">
              <Paperclip className="h-5 w-5 md:h-4 md:w-4" />
            </button>}
          </>
        )}
        {!recording && <textarea
          ref={taRef}
          data-chat-composer={draftKey?.endsWith(':main') ? 'main' : 'thread'}
          onFocus={() => setTyping(true)}
          onBlur={() => setTyping(false)}
          value={draft}
          // Read-only, not disabled, while files go: a disabled box loses the
          // focus, which closed the phone's keyboard at every send of a photo.
          readOnly={disabled || sending}
          aria-disabled={disabled || sending || undefined}
          aria-label={placeholder}
          onChange={e => updateDraft(e.target.value)}
          onPaste={e => {
            // Some phones put a copied file only in the clipboard's items list.
            const fromFiles = [...e.clipboardData.files]
            const pasted = fromFiles.length ? fromFiles : [...e.clipboardData.items]
              .filter(it => it.kind === 'file').map(it => it.getAsFile()).filter((f): f is File => !!f)
            if (!pasted.length || !onFilesChange || disabled || sending) return
            e.preventDefault()
            // One small picture, WebP or a square up to 512 px: very likely a
            // sticker copied from WhatsApp. Ask instead of attaching it as a photo.
            const only = pasted.length === 1 ? pasted[0] : null
            if (onSticker && only && only.type.startsWith('image/') && only.size <= MAX_STICKER_BYTES) {
              void pictureSize(only).then(size => {
                if (looksLikeSticker(only, size)) setStickerOffer({ file: only, url: URL.createObjectURL(only) })
                else addFiles([only])
              })
              return
            }
            addFiles(pasted)
          }}
          onKeyDown={e => {
            // The @ / # picker takes the arrow keys, Enter and Tab while it is open.
            if (pickerOpen && !e.nativeEvent.isComposing) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setPickIdx((pickAt + 1) % pickerCount); return }
              if (e.key === 'ArrowUp') { e.preventDefault(); setPickIdx((pickAt - 1 + pickerCount) % pickerCount); return }
              if ((e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
                e.preventDefault()
                const o = mentionQuery !== null ? mentionOptions[pickAt] : null
                if (o?.kind === 'group') insertGroup(o.slug)
                else if (o?.kind === 'person') insertMention(o.person)
                else if (roomMatches[pickAt]) insertRoom(roomMatches[pickAt].slug)
                return
              }
            }
            // On a phone Enter is a new line (the Send button sends), as in WhatsApp.
            const touch = isTouchDevice()
            // Ctrl/Cmd+Enter always sends, on a phone with a keyboard too.
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); return }
            if (e.key === 'Enter' && !e.shiftKey && !touch && mentionQuery === null && roomQuery === null && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
            if (e.key === 'Escape') {
              // Esc closes what is open; with nothing open it cancels the reply.
              const open = mentionQuery !== null || roomQuery !== null || showEmoji || showMore
              setMentionQuery(null); setRoomQuery(null); setShowEmoji(false); setShowMore(false)
              if (!open && replyTo && onCancelReply) onCancelReply()
            }
            if (e.key === 'ArrowUp' && !draft && onEditLast && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onEditLast() }
          }}
          placeholder={placeholder}
          rows={1}
          enterKeyHint="enter"
          className={`min-w-0 resize-none bg-transparent px-2 py-[9px] aria-disabled:opacity-60 text-[16px] leading-[22px] outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap placeholder:text-muted-foreground md:py-[7px] md:text-sm md:leading-[22px] ${expanded ? 'order-first basis-full px-3 pt-2' : 'flex-1 basis-0'}`}
        />}
        {!recording && <button onClick={() => setShowEmoji(v => !v)} disabled={disabled || sending} className={iconBtn} aria-label="Emoji and stickers">
          <Smile className="h-5 w-5 md:h-4 md:w-4" />
        </button>}
        {/* Pushes Send to the right edge once the buttons have their own row. */}
        {expanded && !recording && <span aria-hidden className="flex-1" />}
        {onVoice && !canSend ? (
          <VoiceRecorderButton disabled={disabled || sending} onRecorded={onVoice} onActiveChange={setRecording} />
        ) : (
          <button type="button" onClick={() => void send()} onPointerDown={keepFocus} onMouseDown={keepFocus} disabled={!canSend || disabled || sending}
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-opacity disabled:opacity-40 md:h-9 md:w-9 ${urgent ? 'bg-red-500 text-white' : 'bg-primary text-primary-foreground'}`} aria-label={urgent ? 'Send as urgent' : 'Send'} title={sending ? 'Sending' : urgent ? 'Send as urgent' : 'Send'}>
            {sending ? <RefreshCw className="h-[18px] w-[18px] animate-spin md:h-4 md:w-4" /> : <SendIcon className="h-5 w-5 md:h-[18px] md:w-[18px]" />}
          </button>
        )}
      </div>
    </div>
  )
}

// ── Editing a message ─────────────────────────────────────────────────────────

/**
 * The box a message is edited in, inside its bubble: @ brings up the same
 * list of people as the message box, and the text leaves with CQIDs.
 * A computer: Enter saves, Shift+Enter is a new line. A phone: Enter is a
 * new line and Save saves, as in the message box.
 */
function EditBox({ draft, setDraft, saving, error, onSave, onCancel }: {
  draft: string
  setDraft: (next: string) => void
  saving: boolean
  error: string | null
  onSave: (text: string) => void
  onCancel: () => void
}) {
  const targets = useContext(MentionTargets)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const mask = targets?.mask ?? ((_n?: string | null, cqid?: string | null) => cqid || '—')
  const picker = useMentionPicker({ value: draft, setValue: setDraft, taRef, people: targets?.people ?? [], groups: targets?.groups, mask })
  const save = () => onSave(targets ? toWireMentions(draft, targets.people.map(p => ({ label: mask(p.name, p.cqid), cqid: p.cqid }))) : draft)
  // Opens with the caret at the end of the text, ready to add to it.
  useEffect(() => {
    const ta = taRef.current
    if (!ta) return
    ta.focus({ preventScroll: true })
    ta.setSelectionRange(ta.value.length, ta.value.length)
  }, [])
  return (
    <div className="relative mt-0.5">
      {picker.list}
      {error && <p role="alert" className="mb-1 text-xs text-destructive">{error}</p>}
      <textarea
        ref={taRef}
        value={draft}
        aria-label="Edit message"
        onChange={e => { setDraft(e.target.value); picker.track(e.target.value, e.target.selectionStart ?? e.target.value.length) }}
        onKeyDown={e => {
          if (picker.onKeyDown(e)) return
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey || (!e.shiftKey && !isTouchDevice()))) { e.preventDefault(); save() }
          if (e.key === 'Escape') { e.preventDefault(); onCancel() }
        }}
        rows={Math.min(6, Math.max(1, draft.split('\n').length))}
        enterKeyHint="enter"
        // 16px on a phone: smaller text makes iPhone zoom the whole page in when the box is tapped.
        className="w-full resize-none rounded-lg border border-border bg-background px-2.5 py-1.5 text-[16px] leading-[22px] text-foreground outline-none focus:ring-2 focus:ring-ring md:text-sm"
      />
      <div className="mt-1 flex items-center gap-2 text-xs">
        {/* Pressing Save keeps the keyboard up: letting it drop first moved the button away under the finger. */}
        <button type="button" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={save} disabled={saving}
          className="rounded bg-foreground px-3 py-1 font-medium text-[color:var(--on-foreground,var(--background))] disabled:opacity-50">Save</button>
        <button type="button" onClick={onCancel} className="px-1 py-1 text-muted-foreground hover:text-foreground">Cancel</button>
        <span className="hidden text-muted-foreground md:inline">Enter to save · Esc to cancel · @ to mention</span>
      </div>
    </div>
  )
}

// ── Message row ───────────────────────────────────────────────────────────────

type RowActions = {
  setEditing: (messageId: string, on: boolean) => void
  /** Open a direct chat with the sender. */
  openPerson: (employeeId: string) => void
  menu: (m: ChatMessage, point: { x: number; y: number }) => void
  openImage: (attachmentId: string) => void
  vote: (m: ChatMessage, optionIds: string[]) => void
  remove: (m: ChatMessage) => void
  edit: (m: ChatMessage, body: string) => Promise<void>
  playVoice: (messageId: string) => void
  react: (messageId: string, emoji: string) => void
  /** Open the super reaction sheet for a message. */
  superOpen: (m: ChatMessage) => void
  thread: (messageId: string) => void
  quote: (m: ChatMessage) => void
  jumpTo: (messageId: string) => void
  /** Who has seen this message of mine. */
  info: (m: ChatMessage) => void
  /** Approve or ask for changes on someone's design or file. */
  decide: (m: ChatMessage, status: MessageDecisionStatus) => void
  undoDecide: (m: ChatMessage) => void
  /** Say which task my file is for. */
  askWork: (m: ChatMessage) => void
  /** Ring the people I mentioned who have not seen the message yet. */
  nudge: (m: ChatMessage, employeeIds: string[]) => void
  /** Open another chat (a task card's own discussion). */
  openConversation: (conversationId: string) => void
  /** What the person chose for each swipe direction. */
  swipe: SwipeActions
  /** Do a swipe action on a message. */
  onSwipe: (m: ChatMessage, action: SwipeActionId) => void
}
/** One reader under my latest message in a group: picture or CQID badge. */
type SeenBy = { employeeId: string; cqid: string; avatarUrl: string | null }

/**
 * One message in the open chat. Memoised: everything it is given is either a
 * plain value or stays the same between drawings, so a chat of several
 * hundred messages is not drawn again for something that touched none of them.
 */
/** When quiet hours end, as shown in the composer's late-night hint. */
const QUIET_END_LABEL = hourLabel(DEFAULT_QUIET.end)
const LATE_HINT_OFF_KEY = 'chat-late-hint-off-until'
/** A chat opening with this many unread offers "Catch me up". */
const CATCH_UP_FROM = 8
/** The badge shown beside a row while it is being swiped. */
const SWIPE_ICON: Record<SwipeActionId, LucideIcon> = {
  reply: CornerUpLeft, forward: Forward, thread: Reply, info: Info, heart: Heart, star: Star, pin: Pin, remind: BellRing, copy: Copy, none: CornerUpLeft,
}
/** How long a mention may go unseen before the sender is offered "Remind them". */
const NUDGE_AFTER_MS = 3 * 60 * 60 * 1000

/**
 * Stand-in rows while a chat's first page is on its way (nothing cached):
 * the pane used to slide in empty and then fill in one jump.
 */
const SKELETON_ROWS: { mine: boolean; w: string; h: string }[] = [
  { mine: false, w: 'w-[58%]', h: 'h-10' }, { mine: false, w: 'w-[36%]', h: 'h-8' }, { mine: true, w: 'w-[48%]', h: 'h-9' },
  { mine: false, w: 'w-[64%]', h: 'h-24' }, { mine: true, w: 'w-[30%]', h: 'h-8' }, { mine: true, w: 'w-[55%]', h: 'h-10' },
  { mine: false, w: 'w-[42%]', h: 'h-8' }, { mine: true, w: 'w-[62%]', h: 'h-14' },
]
function ChatSkeleton() {
  return (
    <div className="animate-pulse space-y-2.5 pt-2" aria-hidden>
      {SKELETON_ROWS.map((r, i) => (
        <div key={i} className={`flex ${r.mine ? 'justify-end' : 'justify-start'}`}>
          <div className={`${r.w} ${r.h} rounded-[18px] ${r.mine ? 'bg-primary/15' : 'bg-muted'}`} />
        </div>
      ))}
    </div>
  )
}

const MessageItem = memo(function MessageItem({ m, me, senderName, avatarUrl, continued, isDm, memberCount, highlighted, starred, seen, seenBy = null, editing, unreadStart, fresh = false, askWork = false, actions, nameOfId, showName, mention }: {
  m: ChatMessage; me: Me; senderName: string; isDm: boolean; memberCount: number
  /** A client's main room where I have several tasks open: my files ask which one they are for. */
  askWork?: boolean
  /** Arrived after the chat was opened: slides in gently. */
  fresh?: boolean
  mention?: MentionResolver
  avatarUrl: string | null
  /** Follows a message from the same person a moment earlier: no name or picture again. */
  continued: boolean
  highlighted: boolean; starred: boolean
  /** Under my latest DM message: whether the other person has seen it, or only received it. */
  seen: 'seen' | 'delivered' | null
  editing: boolean
  /** Readers of my latest message in a group (pictures under the bubble). */
  seenBy?: SeenBy[] | null
  /** The first message that was unread when the chat was opened: the "New messages" line sits above it. */
  unreadStart: boolean
  actions: RowActions
  nameOfId: (employeeId: string) => string
  showName: (name?: string | null, cqid?: string | null) => string
}) {
  return (
    <div>
      {unreadStart && (
        <div id="chat-unread-marker" className="my-2 flex items-center gap-3">
          <div className="h-px flex-1 bg-red-500/50" />
          <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-500">New messages</span>
          <div className="h-px flex-1 bg-red-500/50" />
        </div>
      )}
      <MessageRow m={m} me={me} senderName={senderName} avatarUrl={avatarUrl} continued={continued} isDm={isDm} memberCount={memberCount}
        highlighted={highlighted} starred={starred} seenLabel={seen === 'seen' ? 'Seen' : seen === 'delivered' ? 'Delivered' : null} seenBy={seenBy} editing={editing} mention={mention} entering={fresh}
        onInfo={() => actions.info(m)}
        onDecide={status => actions.decide(m, status)}
        onAskWork={askWork ? () => actions.askWork(m) : undefined}
        onUndoDecision={() => actions.undoDecide(m)}
        onNudge={ids => actions.nudge(m, ids)}
        onOpenConversation={actions.openConversation}
        swipe={actions.swipe} onSwipe={action => actions.onSwipe(m, action)}
        onEditingChange={on => actions.setEditing(m.id, on)}
        onMenu={point => actions.menu(m, point)}
        onOpenImage={actions.openImage}
        onVote={ids => actions.vote(m, ids)}
        nameOfId={nameOfId}
        onDelete={() => actions.remove(m)}
        onEdit={body => actions.edit(m, body)}
        onPlayVoice={() => actions.playVoice(m.id)}
        onReact={emoji => actions.react(m.id, emoji)}
        onSuper={() => actions.superOpen(m)}
        onReply={() => actions.thread(m.id)}
        onQuote={() => actions.quote(m)}
        onJumpTo={actions.jumpTo}
        onOpenPerson={actions.openPerson}
        showName={showName}
      />
    </div>
  )
})

/** Messages from one person within this long read as one run: the name and picture show once. */
const RUN_GAP_MS = 5 * 60_000
function continuesRun(prev: ChatMessage | undefined, m: ChatMessage): boolean {
  if (!prev || !m.senderId || prev.senderId !== m.senderId) return false
  if (prev.kind === 'system' || m.kind === 'system' || prev.deletedAt) return false
  return Date.parse(m.createdAt) - Date.parse(prev.createdAt) < RUN_GAP_MS
}

/** A person's round picture: the one they chose, or their own colour with the end of their CQID. */
/** The chat list column: the app's dark theme, warmed to a deep purple-blue
 *  instead of near-black. The tokens are overridden on the column so every
 *  row, chip, field and popover inside picks the same tint up. */
// `!` because the theme's own `.dark { --background: … }` rule sits on the same element, outside any layer.
const LIST_DARK = '[--background:oklch(0.25_0.06_290)]! [--card:oklch(0.29_0.06_290)]! [--popover:oklch(0.29_0.06_290)]! [--muted:oklch(0.33_0.065_290)]! [--secondary:oklch(0.31_0.062_290)]! [--border:oklch(1_0_0/12%)]! [--input:oklch(1_0_0/14%)]! [--muted-foreground:oklch(0.76_0.035_290)]! [--foreground:oklch(0.97_0.01_290)]!'
/** The column itself: a soft top-to-bottom fade in the same indigo-violet, a touch lighter at the top where the search sits. */
const LIST_DARK_BG = 'bg-[linear-gradient(180deg,oklch(0.29_0.065_292),oklch(0.23_0.058_288))]'
/** A light, barely-violet column for people who find the indigo too heavy. */
const LIST_LAVENDER = '[--background:oklch(0.975_0.012_292)]! [--card:oklch(0.99_0.006_292)]! [--popover:oklch(0.99_0.006_292)]! [--muted:oklch(0.94_0.02_292)]! [--secondary:oklch(0.955_0.016_292)]! [--border:oklch(0.3_0.05_292/12%)]! [--input:oklch(0.3_0.05_292/16%)]! [--muted-foreground:oklch(0.48_0.04_292)]! [--foreground:oklch(0.2_0.04_292)]! bg-[linear-gradient(180deg,oklch(0.985_0.01_292),oklch(0.955_0.018_290))]'
/** Classes for each chat-list look (lib/chat/list-look). 'match' just uses the
 *  app's own tokens so the column is light in light mode and dark in dark mode. */
const LIST_LOOK_CLASS: Record<Exclude<ListLook, `glass-${string}`>, string> = {
  match: 'bg-background',
  indigo: `dark ${LIST_DARK} ${LIST_DARK_BG}`,
  lavender: LIST_LAVENDER,
}

/** My bubble is solid violet. The theme tokens are remapped inside it so quoted
 *  messages, link cards, voice players and ticks stay readable on the colour. */
/** Message text: WhatsApp's reading size on a phone, the denser desktop size on wide screens. */
const MESSAGE_TEXT = 'text-[16px] leading-[1.4] md:text-sm md:leading-relaxed'
// --on-foreground: the ink on a solid white (foreground) button inside my bubble.
// The bubble's own --background is see-through white, so `text-background`
// there was white on white: the Save button and the voice play icon vanished.
const MINE_BUBBLE = 'bg-[#6a61d4] text-white dark:bg-[#6a61d4] [--on-foreground:#6a61d4] [--foreground:#fff] [--muted-foreground:rgba(255,255,255,0.78)] [--muted:rgba(255,255,255,0.16)] [--border:rgba(255,255,255,0.28)] [--background:rgba(255,255,255,0.16)] [--primary:#fff]'
  // Mentions and quoted messages need their own contrast on the violet: a white chip with violet text, and a clearly lighter quote box.
  + ' [&_[data-mention]]:bg-white [&_[data-mention]]:text-violet-700 [&_[data-mention]]:shadow-sm hover:[&_[data-mention]]:bg-violet-50'
  + ' [&_[data-quote]]:border-l-white [&_[data-quote]]:bg-white/25 hover:[&_[data-quote]]:bg-white/35 [&_[data-quote]]:text-white'

function ChatAvatar({ avatarUrl, cqid, tone }: { avatarUrl?: string | null; cqid: string | null; tone: PersonTone | null }) {
  // Round and small, as in WhatsApp: the picture marks who, the bubble carries the message.
  if (avatarUrl) return <EmployeeAvatar avatarUrl={avatarUrl} cqid={cqid} size={28} rounded="full" />
  return (
    <span className={`flex h-7 w-7 select-none items-center justify-center rounded-full text-[10px] font-semibold text-white ${tone?.avatar ?? 'bg-muted-foreground/70'}`}>
      {tone ? personBadge(cqid) : (cqid ?? '?').slice(0, 1).toUpperCase()}
    </span>
  )
}

function MessageRow({ m, me, senderName, avatarUrl = null, continued = false, onDelete, onEdit, onPlayVoice, onReact, onSuper, onReply, onQuote, onJumpTo, onMenu, onOpenImage, onVote, nameOfId,
  editing: editingProp, onEditingChange, starred = false, seenLabel = null, seenBy = null, onInfo, onDecide, onAskWork, onUndoDecision, onNudge, onOpenConversation, swipe, onSwipe, isDm = false, memberCount = 2, highlighted = false, inThread = false, showName, mention, onOpenPerson, entering = false }: {
  m: ChatMessage
  me: Me
  /** Plays the short slide-in once, for a message that just arrived. */
  entering?: boolean
  /** A tap on the sender's name or picture opens a direct chat with them. */
  onOpenPerson?: (employeeId: string) => void
  /** Draws @handles in the text as chips (who they are, whether it is me). */
  mention?: MentionResolver
  senderName: string
  avatarUrl?: string | null
  continued?: boolean
  onDelete?: () => void
  onEdit?: (body: string) => Promise<void>
  onPlayVoice?: () => void
  onReact: (emoji: string) => void
  /** Opens the super reaction sheet (give one, or see who gave what). */
  onSuper?: () => void
  onReply?: () => void
  onQuote?: () => void
  onJumpTo?: (messageId: string) => void
  /** Press and hold (phone) or right-click (computer): open the message menu. */
  onMenu?: (point: { x: number; y: number }) => void
  onOpenImage?: (attachmentId: string) => void
  onVote?: (optionIds: string[]) => void
  nameOfId?: (employeeId: string) => string
  /** Editing can be started from the menu, so the parent may own this. */
  editing?: boolean
  onEditingChange?: (editing: boolean) => void
  starred?: boolean
  /** "Seen" under my latest message in a direct chat. */
  seenLabel?: string | null
  /** Readers' pictures under my latest message in a group. */
  seenBy?: SeenBy[] | null
  /** Opens the full list of who has seen the message and when. */
  onInfo?: () => void
  /** Approve or ask for changes on this design or file (not on my own). */
  onDecide?: (status: MessageDecisionStatus) => void
  /** Offered on my own file when the room cannot tell which task it is for. */
  onAskWork?: () => void
  onUndoDecision?: () => void
  /** Remind the people I mentioned who have not seen this yet. */
  onNudge?: (employeeIds: string[]) => void
  /** A task card's "Open discussion". */
  onOpenConversation?: (conversationId: string) => void
  /** What each swipe direction does, and the handler for it. Without them a swipe right replies. */
  swipe?: SwipeActions
  onSwipe?: (action: SwipeActionId) => void
  isDm?: boolean
  memberCount?: number
  highlighted?: boolean
  inThread?: boolean
  showName?: (name?: string | null, cqid?: string | null) => string
}) {
  const mask = showName ?? ((_name?: string | null, cqid?: string | null) => cqid || '—')
  const [showEmoji, setShowEmoji] = useState(false)
  const [editingLocal, setEditingLocal] = useState(false)
  const editing = editingProp ?? editingLocal
  const setEditing = onEditingChange ?? setEditingLocal
  // null = untouched, so an edit started from the menu still opens on the current text.
  const [draftEdit, setDraftEdit] = useState<string | null>(null)
  const draft = draftEdit ?? m.body
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const mine = m.senderId === me.employeeId
  const canEdit = mine && m.kind === 'text' && !!onEdit && !m.metadata.poll
  const closeEdit = () => { setEditing(false); setDraftEdit(null) }
  const beginEdit = () => { setDraftEdit(m.body); setEditing(true) }
  /** `text`: the edited words as they leave the box (shown names already back to CQIDs). */
  const saveEdit = async (text: string = draft) => {
    const next = text.trim()
    if (!next || next === m.body) { closeEdit(); return }
    setSavingEdit(true)
    setEditError(null)
    try { await onEdit?.(next); closeEdit() }
    catch (error) { setEditError(error instanceof Error ? error.message : 'Could not save changes. Try again.') }
    finally { setSavingEdit(false) }
  }
  const replySnap = (m.metadata.replyTo ?? null) as ReplySnapshot | null
  const replyUnavailable = m.metadata.replyToUnavailable === true
  const poll = readPoll(m.metadata)
  const linkPreview = (m.metadata.linkPreview ?? null) as LinkPreview | null
  const pinned = !!m.metadata.pinned
  const reminder = readReminder(m.metadata)
  const decision = (m.metadata.decision ?? null) as MessageDecision | null
  const taskCard = readTaskCard(m.metadata)
  const work = readWorkRef(m.metadata)
  // Said while the chat was on one piece of work, or the copy of that kept in the work's discussion (lib/chat/focus).
  const focusTag = useMemo(() => {
    const about = readFocus(m.metadata)
    if (about) return { id: about.threadId, label: about.label, title: 'Open its discussion' }
    const from = readFocusFrom(m.metadata)
    return from ? { id: from.conversationId, label: 'Said in the client chat', title: 'Open the client chat' } : null
  }, [m.metadata])
  const superList = useMemo(() => readSuperReactions(m.metadata), [m.metadata])
  const superSummary = useMemo(() => summarizeSuper(superList), [superList])
  const superTheme = superSummary && !m.deletedAt ? superSummary.theme : undefined
  const mentionsMe = !mine && Array.isArray(m.metadata.mentions) && (m.metadata.mentions as unknown[]).includes(me.employeeId)
  const temp = m.id.startsWith('tmp-')
  /** Waiting in the outbox: still to go (a clock), or refused by the server ("not sent"). */
  const waiting = temp ? outboxMark(m) : null
  const notSent = waiting?.state === 'failed'
  /** People I mentioned who have not seen this after a few hours: offer to ring them. */
  const [shownAt] = useState(() => Date.now())
  const unseenMentioned = useMemo(() => {
    if (!mine || inThread || temp || !onNudge || !Array.isArray(m.metadata.mentions)) return []
    if (shownAt - Date.parse(m.createdAt) < NUDGE_AFTER_MS) return []
    const seen = new Set(m.readerIds)
    return (m.metadata.mentions as unknown[]).filter((id): id is string => typeof id === 'string' && id !== me.employeeId && !seen.has(id))
  }, [mine, inThread, temp, onNudge, m.metadata.mentions, m.createdAt, m.readerIds, me.employeeId, shownAt])
  /** A design or file the sender asked to have approved: it can be decided on the spot. Other posts stay plain (the menu still offers it). */
  const askedApproval = m.metadata.askApproval === true && m.attachments.length > 0 && !decision && !readSticker(m.metadata) && !inThread
  const decidable = !!onDecide && !mine && !temp && askedApproval
  const swipeOk = !inThread && !temp && !editing
  const swipeRight: SwipeActionId = swipe?.right ?? 'reply'
  const swipeLeft: SwipeActionId = swipe?.left ?? 'none'
  const swipeHandler = (action: SwipeActionId) => {
    if (!swipeOk || action === 'none') return undefined
    if (onSwipe) return () => onSwipe(action)
    return action === 'reply' && onQuote ? onQuote : undefined
  }
  const gestures = useMessageGestures({
    onHold: onMenu && !temp && !editing ? onMenu : undefined,
    onSwipeRight: swipeHandler(swipeRight),
    onSwipeLeft: swipeHandler(swipeLeft),
    onDoubleTap: !temp && !editing ? () => onReact('❤️') : undefined,
  })
  const SwipeIcon = SWIPE_ICON[gestures.dx > 0 ? swipeRight : swipeLeft]
  // A message is a bubble on every screen — mine on the right, theirs on the
  // left, time and ticks inside it. Each person keeps one colour (bubble, name
  // and picture), so a group chat can be read by colour alone.
  const senderCqid = m.senderCqid ?? (/^CQID\d+$/i.test(senderName) ? senderName : null)
  const tone = !mine && m.senderId ? personTone(senderCqid, m.senderId) : null
  /** A sticker: drawn large, with no bubble behind it. */
  const isSticker = !!readSticker(m.metadata) && !m.deletedAt
  const stickerPic = isSticker ? m.attachments.find(a => a.mimeType?.startsWith('image/') && a.url) ?? null : null
  /** Its picture is still on the way (it is written just after the message): hold its place. */
  const stickerPending = isSticker && !stickerPic
  // A signed link that expired while the chat stayed open (hours) is fetched
  // again, once per attachment; the picture or note then loads as if nothing happened.
  const [freshUrls, setFreshUrls] = useState<Record<string, string>>({})
  const retried = useRef(new Set<string>())
  const refreshUrl = (a: ChatAttachment) => {
    if (!a.url || retried.current.has(a.id)) return
    retried.current.add(a.id)
    void getAttachmentUrl(a.id).then(res => { if (res.ok) setFreshUrls(u => ({ ...u, [a.id]: res.data.url })) })
  }
  const urlOf = (a: ChatAttachment) => freshUrls[a.id] ?? a.url
  const showSender = !mine && !isDm && !continued
  const hideHeader = !showSender && !pinned && !starred && !m.editedAt
  const time = timeLabel(m.createdAt)
  const behalfNote = onBehalfNote(m.onBehalf, m.senderId, senderCqid, me.employeeId, cqid => mask(null, cqid))
  const stampParts = (
    <>
      <span>{time}</span>
      {mine && !inThread && !temp && <ReadTicks m={m} isDm={isDm} memberCount={memberCount} mask={mask} onOpen={onInfo} />}
      {temp && (notSent
        ? <AlertTriangle className="h-3 w-3 text-destructive" aria-label="Not sent" />
        : <Clock className="h-3 w-3" aria-label={waiting?.state === 'queued' ? 'Waiting to send' : 'Sending'} />)}
    </>
  )
  // Plain text with nothing under it: the time rides on the last line, as in WhatsApp.
  const inlineTime = m.kind === 'text' && !!m.body && !editing && !reminder && !poll && !linkPreview && !taskCard && !stickerPic
    && m.attachments.length === 0 && Object.keys(m.reactions).length === 0 && !(m.replyCount > 0 && !inThread && onReply)
    && !decidable && !decision && !superSummary
  const stamp = (
    <span className="float-right ml-2.5 mt-[8px] flex items-center gap-1 text-[11px] leading-none text-muted-foreground md:text-[10px]">{stampParts}</span>
  )

  if (m.deletedAt) {
    return <p className={`py-1 text-xs italic text-muted-foreground ${mine ? 'text-right' : isDm ? 'md:pl-10' : 'pl-10'}`}>Message deleted</p>
  }

  if (m.kind === 'system') {
    // "… moved a message to REQUEST-12": a tap opens the chat it went to (or came from).
    const moved = m.metadata.movedTo as { conversationId?: string } | undefined
    const came = m.metadata.movedHere as { fromConversationId?: string } | undefined
    // "… is talking about #12 Menu card": a tap opens that work's discussion.
    const linkTo = moved?.conversationId ?? came?.fromConversationId ?? readFocusEvent(m.metadata)?.focus?.threadId
    const pill = 'rounded-full bg-muted/60 px-3 py-1 text-[11px] text-muted-foreground font-medium text-center'
    return (
      <div className="my-2 flex justify-center">
        {linkTo && onOpenConversation
          ? <button type="button" onClick={() => onOpenConversation(linkTo)} className={`${pill} underline-offset-2 hover:bg-muted hover:underline`}>{m.body}</button>
          : <span className={pill}>{m.body}</span>}
      </div>
    )
  }

  return (
    <div id={`msg-${m.id}`}
      {...gestures.handlers}
      onContextMenu={e => {
        if (!onMenu || temp || editing) return
        // A long press on Android also raises this — the hold already opened the menu.
        e.preventDefault()
        if (!gestures.wasHeld()) onMenu({ x: e.clientX, y: e.clientY })
      }}
      onClickCapture={e => { if (gestures.wasHeld()) { e.preventDefault(); e.stopPropagation() } }}
      style={gestures.dx ? { transform: `translateX(${gestures.dx}px)`, transition: 'none' } : undefined}
      // Touch: no text selection, so press and hold opens our menu and never iOS's
      // Copy / Look Up / Translate bar (Copy is in our menu). Not while editing.
      className={`group relative flex items-end gap-1.5 rounded-lg pb-0.5 md:gap-2.5 transition-[transform,background-color] duration-300 [-webkit-touch-callout:none] [touch-action:pan-y] ${editing ? '' : 'pointer-coarse:select-none'} ${continued ? 'pt-0.5' : 'pt-2'} ${mine ? 'flex-row-reverse' : ''} ${highlighted ? 'bg-amber-500/15' : ''} ${entering ? 'chat-row-in' : ''}`}>
      {gestures.dx !== 0 && (
        <span aria-hidden className={`absolute top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-muted text-muted-foreground ${gestures.dx > 0 ? '-left-9' : '-right-9'}`}
          style={{ opacity: Math.min(1, Math.abs(gestures.dx) / 56) }}>
          <SwipeIcon className="h-3.5 w-3.5" />
        </span>
      )}
      {/* The sender's picture — once per run, on their side of the bubble; mine too. */}
      {mine && (
        <span className="mb-1 hidden w-7 shrink-0 md:block" aria-hidden>
          {!continued && <ChatAvatar avatarUrl={avatarUrl} cqid={senderCqid} tone={m.senderId ? personTone(senderCqid, m.senderId) : null} />}
        </span>
      )}
      {!mine && (
        <span className="mb-0.5 w-7 shrink-0">
          {!continued && (onOpenPerson && m.senderId
            ? <button type="button" onClick={() => onOpenPerson(m.senderId!)} title={`Message ${senderName}`} aria-label={`Message ${senderName}`} className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ChatAvatar avatarUrl={avatarUrl} cqid={senderCqid} tone={tone} /></button>
            : <span aria-hidden><ChatAvatar avatarUrl={avatarUrl} cqid={senderCqid} tone={tone} /></span>)}
        </span>
      )}
      <div data-super={superTheme} className={`${superTheme ? 'super-bubble' : ''} ${isSticker ? `min-w-0 w-fit ${mine ? 'text-right' : ''} ${superTheme ? 'rounded-2xl p-1' : ''} ${mentionsMe ? 'rounded-2xl ring-1 ring-amber-500/50' : ''}` : `min-w-0 max-w-[82%] rounded-[18px] px-3 py-1.5 md:max-w-[min(75%,44rem)] md:rounded-[20px] md:px-4 md:py-2.5 ${editing ? 'w-full' : 'w-fit'} ${
        mine ? `${MINE_BUBBLE} ${continued ? '' : 'bubble-tail bubble-tail-right rounded-br-none'}` : `${tone?.bubble ?? 'bg-violet-50 dark:bg-violet-950/40'} ${continued ? '' : 'bubble-tail bubble-tail-left rounded-bl-none'}`} ${
        mentionsMe ? 'ring-1 ring-amber-500/50' : ''}`}`}>
        {superTheme && superSummary && <SuperAura messageId={m.id} list={superList} summary={superSummary} mine={mine} />}
        <p className={`mb-0.5 flex items-center gap-1 text-[14px] md:text-[13px] ${hideHeader ? 'hidden' : ''}`}>
          {showSender && (onOpenPerson && m.senderId
            ? <button type="button" onClick={() => onOpenPerson(m.senderId!)} title={`Message ${senderName}`} className={`font-semibold hover:underline ${tone?.name ?? 'text-violet-700 dark:text-violet-300'}`}>{senderName}</button>
            : <span className={`font-semibold ${tone?.name ?? 'text-violet-700 dark:text-violet-300'}`}>{senderName}</span>)}
          {m.editedAt && <span className="text-muted-foreground">(edited)</span>}
          {pinned && <Pin className="h-3 w-3 fill-current text-violet-500" aria-label="Pinned" />}
          {starred && <Star className="h-3 w-3 fill-amber-400 text-amber-400" aria-label="Starred" />}
        </p>
        {m.metadata.urgent === true && (
          <span className="mb-0.5 inline-flex items-center gap-1 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-500">
            <AlertTriangle className="h-3 w-3" /> Urgent
          </span>
        )}
        {m.metadata.forwarded === true && <ForwardedTag />}
        {focusTag && !m.deletedAt && (
          <button type="button" disabled={!onOpenConversation} onClick={() => onOpenConversation?.(focusTag.id)} title={focusTag.title}
            className="mb-0.5 flex max-w-full items-center gap-1 text-[10px] font-medium text-amber-700 underline-offset-2 enabled:hover:underline dark:text-amber-300">
            <Crosshair className="h-3 w-3 shrink-0" /><span className="truncate">{focusTag.label}</span>
          </button>
        )}
        {replySnap && (
          <button
            onClick={() => !replyUnavailable && onJumpTo?.(replySnap.messageId)}
            data-quote
            className={`mb-1 flex w-full max-w-sm items-center gap-2 rounded-lg border-l-2 border-l-foreground/50 bg-foreground/[0.06] px-2.5 py-1.5 text-left ${replyUnavailable ? 'cursor-default opacity-70' : 'hover:bg-foreground/10'}`}>
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] font-medium text-foreground/80">{mask(replySnap.senderName, replySnap.senderCqid)}</span>
              {replyUnavailable ? (
                <span className="block text-xs italic text-muted-foreground">
                  {replySnap.kind === 'voice' ? 'Original voice message unavailable' : 'Original message unavailable'}
                </span>
              ) : replySnap.kind === 'voice' ? (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Mic className="h-3 w-3 shrink-0" />
                  <span className="flex h-4 items-center gap-[1.5px]">
                    {(replySnap.peaks ?? Array.from({ length: 12 }, () => 0.5)).map((pk, i) => (
                      <span key={i} className="w-[2px] rounded-full bg-muted-foreground/60"
                        style={{ height: `${Math.max(20, pk * 100)}%` }} />
                    ))}
                  </span>
                  {typeof replySnap.durationMs === 'number' && (
                    <span className="tabular-nums">
                      {Math.floor(replySnap.durationMs / 60000)}:{String(Math.round(replySnap.durationMs / 1000) % 60).padStart(2, '0')}
                    </span>
                  )}
                </span>
              ) : (
                <span className="block truncate text-xs text-muted-foreground">
                  {replySnap.kind === 'file' && <FileText className="mr-0.5 inline h-3 w-3" />}
                  {replySnap.preview || (replySnap.kind === 'file' ? 'File' : '…')}
                </span>
              )}
            </span>
          </button>
        )}
        {m.kind === 'voice' ? (
          <VoiceBubble
            url={m.attachments[0] ? urlOf(m.attachments[0]) : null}
            refreshUrl={() => { if (m.attachments[0]) refreshUrl(m.attachments[0]) }}
            durationMs={typeof m.metadata.durationMs === 'number' ? m.metadata.durationMs : 0}
            peaks={Array.isArray(m.metadata.peaks) ? (m.metadata.peaks as number[]) : []}
            transcript={typeof m.metadata.transcript === 'string' ? m.metadata.transcript : null}
            transcriptStatus={typeof m.metadata.transcriptStatus === 'string' ? m.metadata.transcriptStatus : null}
            fileName={m.attachments[0]?.fileName}
            onFirstPlay={mine ? undefined : onPlayVoice}
            playedLabel={mine && m.playedByIds.length > 0
              ? (isDm ? 'Played' : `Played by ${m.playedByIds.length}`)
              : null}
          />
        ) : m.kind === 'approval' && typeof m.metadata.approvalId === 'string' ? (
          <ApprovalCard
            approvalId={m.metadata.approvalId}
            statusHint={typeof m.metadata.approvalStatus === 'string' ? m.metadata.approvalStatus : undefined}
            meId={me.employeeId}
          />
        ) : poll ? (
          <PollCard poll={poll} meId={me.employeeId} onVote={ids => onVote?.(ids)} nameOf={nameOfId} />
        ) : editing ? (
          <EditBox draft={draft} setDraft={setDraftEdit} saving={savingEdit} error={editError}
            onSave={text => void saveEdit(text)} onCancel={closeEdit} />
        ) : reminder ? (
          <ReminderCard reminder={reminder} setBy={reminder.byCqid ? mask(null, reminder.byCqid) : null} mention={mention} />
        ) : (
          m.body && <RichText text={m.body} mention={mention} className={MESSAGE_TEXT} trailing={inlineTime ? stamp : undefined} />
        )}

        {linkPreview && !editing && !poll && <LinkPreviewCard preview={linkPreview} />}
        {taskCard && <TaskCard task={taskCard} onOpenThread={onOpenConversation} />}

        {/* Attachments (a sticker is drawn on its own, large and without a frame) */}
        {stickerPic ? (
          <button type="button" onClick={() => onOpenImage?.(stickerPic.id)} aria-label="Sticker" className={`block ${mine ? 'ml-auto' : ''}`}>
            {/* Signed short-lived URL — next/image can't optimize these; plain img is intentional. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={stickerPic.url!} alt="Sticker" draggable={false} className="h-36 w-36 object-contain drop-shadow-sm sm:h-40 sm:w-40" />
          </button>
        ) : stickerPending ? (
          <div role="img" aria-label="Sticker loading" className={`h-36 w-36 animate-pulse rounded-3xl bg-muted/60 motion-reduce:animate-none sm:h-40 sm:w-40 ${mine ? 'ml-auto' : ''}`} />
        ) : m.kind !== 'voice' && m.attachments.map(a => {
          const url = urlOf(a)
          if (a.mimeType?.startsWith('image/') && url) return (
            <a key={a.id} href={url} target="_blank" rel="noopener noreferrer" className="relative mt-1 block w-fit max-w-sm"
              data-file-name={a.fileName} data-file-type={a.mimeType ?? undefined}
              onClick={e => { if (onOpenImage) { e.preventDefault(); onOpenImage(a.id) } }}>
              {/* Signed short-lived URL — next/image can't optimize these; plain img is intentional.
                  width/height reserve the picture's space before it loads, so the chat does not hop. */}
              {/* The bubble loads the picture's small copy when there is one (a fifth of the bytes);
                  the viewer opens the full picture. A soft grey holds the space until it arrives. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={freshUrls[a.id] ?? a.thumbUrl ?? url} alt={a.fileName} width={a.width ?? undefined} height={a.height ?? undefined} loading="lazy" decoding="async"
                onLoad={e => e.currentTarget.classList.remove('bg-muted')}
                onError={() => refreshUrl(a)} className="h-auto max-h-72 w-auto max-w-full rounded-xl bg-muted object-cover" />
              {a.originalUrl && <span className="absolute bottom-1.5 right-1.5 rounded bg-black/55 px-1 text-[10px] font-semibold text-white" title="Full quality kept — Save HD">HD</span>}
            </a>
          )
          if (a.mimeType?.startsWith('video/') && url) return (
            <div key={a.id} className="mt-1 w-fit max-w-[min(100%,24rem)]">
              {/* Plays here, in the app. As a plain link it opened the phone's browser instead. */}
              <video src={url} controls playsInline preload="metadata" width={a.width ?? undefined} height={a.height ?? undefined}
                onError={() => refreshUrl(a)} className={`h-auto max-h-72 w-auto max-w-full rounded-xl bg-black ${a.width ? '' : 'aspect-video w-72'}`} />
              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{a.fileName} · {formatBytes(a.sizeBytes)}</span>
            </div>
          )
          if (isAudioAttachment(a)) return (
            // Sound files (WhatsApp audio, MP3 …) play here, like a voice note,
            // instead of opening outside the app.
            <div key={a.id} className="mt-1 w-full max-w-xs min-w-0">
              <VoiceBubble url={url} refreshUrl={() => refreshUrl(a)} durationMs={0} peaks={[]}
                transcript={null} transcriptStatus={null} fileName={a.fileName} />
              <a href={url ?? '#'} target="_blank" rel="noopener noreferrer"
                data-file-name={a.fileName} data-file-type={a.mimeType ?? undefined}
                className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground hover:underline">
                <span className="truncate">{a.fileName}</span>
                <span className="shrink-0">· {formatBytes(a.sizeBytes)}</span>
                <Download className="h-3 w-3 shrink-0" />
              </a>
            </div>
          )
          return (
            // data-file-*: in the phone app this opens in the app's own viewer
            // under its real name (see lib/native-files), not in the browser.
            <a key={a.id} href={url ?? '#'} target="_blank" rel="noopener noreferrer"
              data-file-name={a.fileName} data-file-type={a.mimeType ?? undefined}
              className="mt-1 flex w-full max-w-xs min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm hover:bg-muted">
              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{a.fileName}</span>
                <span className="block text-xs text-muted-foreground">{formatBytes(a.sizeBytes)}</span>
              </span>
              <Download className="ml-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </a>
          )
        })}

        {/* Approve or ask for changes on a design or file, right here. */}
        {decidable && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" onClick={() => onDecide?.('approved')}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1 text-xs font-medium text-white shadow-sm hover:bg-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" /> Approve
            </button>
            <button type="button" onClick={() => onDecide?.('changes')}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground hover:bg-muted">
              <PencilLine className="h-3.5 w-3.5" /> Needs changes
            </button>
          </div>
        )}
        {work && (
          <p className="mt-1.5 flex max-w-full items-center gap-1.5 text-[11px] text-muted-foreground" title="The work this file is for">
            <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden />
            <span className="truncate">{work.label}</span>
          </p>
        )}
        {!work && onAskWork && mine && !temp && !inThread && m.attachments.length > 0 && !readSticker(m.metadata) && (
          <button type="button" onClick={onAskWork}
            className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground">
            Which task is this for?
          </button>
        )}
        {decision && (
          <p className={`mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${decision.status === 'approved' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'}`}>
            {decision.status === 'approved' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <PencilLine className="h-3.5 w-3.5" />}
            {decision.status === 'approved' ? 'Approved' : 'Changes requested'} by {mask(null, decision.byCqid)} · {timeLabel(decision.at)}
            {decision.byId === me.employeeId && onUndoDecision && (
              <button type="button" onClick={onUndoDecision} className="ml-1 rounded-full px-1.5 font-semibold underline underline-offset-2 hover:opacity-80">Undo</button>
            )}
          </p>
        )}
        {decision?.status === 'approved' && !temp && m.attachments.length > 0 && <PublishChip messageId={m.id} />}
        {mine && askedApproval && (
          <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-background/25 px-2 py-0.5 text-[11px] font-medium opacity-90">
            <Clock className="h-3.5 w-3.5" /> Waiting for approval
          </p>
        )}
        {/* Reaction chips */}
        {Object.keys(m.reactions).length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {Object.entries(m.reactions).map(([emoji, who]) => (
              <button key={emoji} onClick={() => onReact(emoji)}
                title={nameOfId ? who.map(nameOfId).join(', ') : undefined}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs shadow-sm transition-colors ${
                  who.includes(me.employeeId) ? 'bg-background ring-1 ring-violet-400/60' : 'bg-background/80 hover:bg-background'
                }`}>
                {stickerIdOf(emoji)
                  ? (m.stickers?.[stickerIdOf(emoji)!]
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={m.stickers[stickerIdOf(emoji)!]} alt="Sticker" className="h-6 w-6 object-contain" />
                    : <StickerIcon className="h-4 w-4" aria-label="Sticker" />)
                  : <span>{emoji}</span>}
                <span className="font-medium text-foreground/70">{who.length}</span>
              </button>
            ))}
          </div>
        )}

        {superSummary && (
          <div className={mine ? 'text-right' : ''}>
            <SuperBadge summary={superSummary} meId={me.employeeId} mask={cqid => mask(null, cqid)} onOpen={onSuper} />
          </div>
        )}

        {/* Reply-count link */}
        {!inThread && m.replyCount > 0 && onReply && (
          <button onClick={onReply} className="mt-1.5 inline-flex items-center gap-1 rounded-lg bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20">
            <Reply className="h-3 w-3" />{m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'} in thread
          </button>
        )}

        {/* Time and ticks: beside the last line of plain text, else at the bottom of the bubble. */}
        {!inlineTime && <p className="mt-1 flex items-center justify-end gap-1.5 text-[11px] leading-none text-muted-foreground md:text-[10px]">{stampParts}</p>}
        {/* Sent on someone's behalf: said to that person and to whoever sent it, to nobody else. */}
        {behalfNote && !m.deletedAt && (
          <p className="mt-1 flex items-center justify-end gap-1 text-[11px] leading-tight text-muted-foreground md:text-[10px]">
            <UserCheck className="h-3 w-3 shrink-0" aria-hidden /> {behalfNote}
          </p>
        )}
        {/* Refused by the server: it stays here to be sent again, or deleted. */}
        {notSent && (
          <p role="alert" className="mt-1.5 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-[11px] text-destructive">
            <span className="min-w-0">{waiting?.error && waiting.error !== 'Not sent.' ? `Not sent. ${waiting.error}` : 'Not sent.'}</span>
            <button type="button" onClick={() => retryOutboxMessage(m.id.slice(PENDING_PREFIX.length))}
              className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2.5 py-1 font-semibold hover:bg-destructive/20">
              <RefreshCw className="h-3 w-3" /> Send again
            </button>
            <button type="button" onClick={() => discardOutboxMessage(m.id.slice(PENDING_PREFIX.length))}
              className="rounded-full px-2 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Delete this unsent message">
              Delete
            </button>
          </p>
        )}
        {seenLabel && <p className="mt-0.5 text-right text-[10px] text-muted-foreground">{onInfo ? <button type="button" onClick={onInfo} className="hover:underline">{seenLabel}</button> : seenLabel}</p>}
        {unseenMentioned.length > 0 && (
          <p className="mt-1 flex flex-wrap items-center justify-end gap-x-1 text-[10px] text-muted-foreground">
            <span>Not seen by {unseenMentioned.slice(0, 3).map(id => nameOfId?.(id) ?? 'someone').join(', ')}{unseenMentioned.length > 3 ? ` +${unseenMentioned.length - 3}` : ''}</span>
            <button type="button" onClick={() => onNudge?.(unseenMentioned)} className="font-medium underline-offset-2 hover:underline">Remind them</button>
          </p>
        )}
        {/* Group: who has seen the latest message (anyone's), at a glance; tap for names and times. */}
        {seenBy && seenBy.length > 0 && (
          <button type="button" onClick={onInfo} aria-label={`Seen by ${seenBy.length}`}
            className={`mt-1 flex w-full items-center gap-1 text-[10px] text-muted-foreground hover:underline ${mine ? 'justify-end' : 'justify-start'}`}>
            <span className="flex -space-x-1">
              {seenBy.slice(0, 3).map(r => (
                <span key={r.employeeId} className="rounded-full ring-2 ring-white/70" title={mask(null, r.cqid)}>
                  <EmployeeAvatar avatarUrl={r.avatarUrl} cqid={r.cqid} size={18} />
                </span>
              ))}
            </span>
            <span>Seen by {seenBy.length}</span>
          </button>
        )}
      </div>

      {/* Actions sit beside the bubble: on hover (computer), always the "more" button (touch). On a phone also: press and hold, or swipe (each direction does what the person chose: reply, forward…). */}
      {/* On touch, press and hold opens the menu (as in WhatsApp), so no ⋯ beside every message. */}
      <div className={`z-10 flex shrink-0 items-center gap-0.5 self-start rounded-lg border border-border bg-background p-0.5 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${onMenu && !temp ? 'pointer-coarse:hidden' : 'pointer-coarse:opacity-100 pointer-coarse:[&>*:not(:last-child)]:hidden'}`}>
        <div className="relative">
          <button onClick={() => setShowEmoji(v => !v)} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="React">
            <SmilePlus className="h-3.5 w-3.5" />
          </button>
          {showEmoji && (
            <div className={`absolute top-full z-20 mt-1 flex gap-0.5 rounded-lg border border-border bg-background p-1 shadow-lg ${mine ? 'right-0' : 'left-0'}`}>
              {QUICK_EMOJI.map(e => (
                <button key={e} onClick={() => { onReact(e); setShowEmoji(false) }}
                  className="rounded p-1 text-sm hover:bg-muted">{e}</button>
              ))}
              {onSuper && !mine && !temp && (
                <span className="ml-0.5 flex items-center border-l border-border pl-1">
                  <SuperSparkButton size="small" onClick={() => { onSuper(); setShowEmoji(false) }} />
                </span>
              )}
            </div>
          )}
        </div>
        {!inThread && onQuote && (
          <button onClick={onQuote} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Reply in chat" title="Reply in chat">
            <CornerUpLeft className="h-3.5 w-3.5" />
          </button>
        )}
        {!inThread && onReply && (
          <button onClick={onReply} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Reply in thread" title="Reply in thread">
            <Reply className="h-3.5 w-3.5" />
          </button>
        )}
        {canEdit && !editing && (
          <button onClick={beginEdit} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Edit message">
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}
        {mine && !onMenu && onDelete && (
          <button onClick={onDelete} className="rounded p-1 text-muted-foreground hover:text-destructive" aria-label="Delete message">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
        {onMenu && !temp && (
          <button onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onMenu({ x: r.left, y: r.bottom + 4 }) }}
            className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="More actions">
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  )
}

// ── Read receipts (sender-only UI) ───────────────────────────────────────────
// ✓ grey   = sent (saved, nobody's app has it yet)
// ✓✓ grey  = delivered (their app received it: open on any page, came back to
//            the foreground, or a push reached their phone)
// ✓✓ blue  = seen
// Group: blue once everyone has seen it; the number is how many have seen it.
// A tap opens the detailed list. The endpoint re-verifies the sender.

function ReadTicks({ m, isDm, memberCount, mask, onOpen }: {
  m: ChatMessage; isDm: boolean; memberCount: number
  mask: (name?: string | null, cqid?: string | null) => string
  /** When given, a tap opens the full "who has seen it" dialog instead of the small popover. */
  onOpen?: () => void
}) {
  const [open, setOpen] = useState(false)
  const others = Math.max(1, memberCount - 1)
  const readCount = m.readerIds.length
  // A read is also a delivery: count the union.
  const deliveredCount = new Set([...m.readerIds, ...m.deliveredIds]).size
  const allRead = readCount >= others
  const anyDelivered = deliveredCount > 0
  const state: 'sent' | 'delivered' | 'seen' = allRead ? 'seen' : anyDelivered ? 'delivered' : 'sent'
  const title = isDm
    ? (state === 'seen' ? 'Seen' : state === 'delivered' ? 'Delivered' : 'Sent')
    : `Seen by ${readCount} of ${others} · delivered to ${deliveredCount}`

  return (
    <span className="relative inline-flex items-center">
      <button
        onClick={() => { if (onOpen) onOpen(); else setOpen(v => !v) }}
        className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground"
        aria-label={`Message info: ${title}`}
        title={title}
      >
        {state === 'sent'
          ? <Check className="h-3.5 w-3.5" />
          : <CheckCheck className={`h-3.5 w-3.5 ${state === 'seen' ? 'text-sky-500' : ''}`} />}
        {!isDm && readCount > 0 && !allRead && <span className="text-[10px] tabular-nums">{readCount}</span>}
      </button>
      {open && <ReceiptsPopover messageId={m.id} onClose={() => setOpen(false)} mask={mask} />}
    </span>
  )
}

function ReceiptsPopover({ messageId, onClose, mask }: {
  messageId: string; onClose: () => void
  mask: (name?: string | null, cqid?: string | null) => string
}) {
  const [detail, setDetail] = useState<ReadReceiptDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const t = setTimeout(async () => {
      const res = await getReadReceipts(messageId)
      if (res.ok) setDetail(res.data)
      else setError(res.error)
    }, 0)
    return () => clearTimeout(t)
  }, [messageId])

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute right-0 top-5 z-40 w-64 rounded-xl border border-border bg-background p-3 shadow-xl">
        <p className="mb-2 text-xs font-semibold">Read receipts</p>
        {error && <p className="text-xs text-destructive">{error}</p>}
        {!detail && !error && <p className="animate-pulse text-xs text-muted-foreground">Loading…</p>}
        {detail && (
          <div className="space-y-2">
            {detail.readers.length > 0 && (
              <div>
                <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Read by</p>
                {detail.readers.map(r => (
                  <div key={r.employeeId} className="flex items-center gap-2 py-0.5">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[9px] font-medium">{initials(mask(r.name, r.cqid))}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs">{mask(r.name, r.cqid)}</span>
                      {r.designation && <span className="block truncate text-[10px] text-muted-foreground">{r.designation}</span>}
                    </span>
                    <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                      {new Date(r.readAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {detail.delivered.length > 0 && (
              <div>
                <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Delivered to</p>
                {detail.delivered.map(r => (
                  <div key={r.employeeId} className="flex items-center gap-2 py-0.5">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[9px] font-medium">{initials(mask(r.name, r.cqid))}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs">{mask(r.name, r.cqid)}</span>
                      {r.designation && <span className="block truncate text-[10px] text-muted-foreground">{r.designation}</span>}
                    </span>
                    <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                      {new Date(r.deliveredAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {detail.unread.length > 0 && (
              <div>
                <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Not delivered yet</p>
                {detail.unread.map(u => (
                  <div key={u.employeeId} className="flex items-center gap-2 py-0.5 opacity-70">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[9px] font-medium">{initials(mask(u.name, u.cqid))}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs">{mask(u.name, u.cqid)}</span>
                      {u.designation && <span className="block truncate text-[10px] text-muted-foreground">{u.designation}</span>}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {detail.readers.length === 0 && detail.delivered.length === 0 && detail.unread.length === 0 && (
              <p className="text-xs text-muted-foreground">No other members.</p>
            )}
          </div>
        )}
      </div>
    </>
  )
}

// ── Thread panel ──────────────────────────────────────────────────────────────

/** Every picture in these messages, oldest first, in the shape the viewer steps through. */
function picturesIn(messages: readonly ChatMessage[]): ViewerImage[] {
  return messages.flatMap(m => (m.deletedAt || m.kind === 'voice' ? [] : m.attachments
    .filter(a => a.mimeType?.startsWith('image/') && a.url)
    .map(a => ({ id: a.id, url: a.url!, name: a.fileName, caption: m.body || undefined, mimeType: a.mimeType, originalUrl: a.originalUrl ?? null, originalSizeBytes: a.originalSizeBytes ?? null }))))
}

function ThreadPanel({ rootId, conversationId, conversationTitle, canReply, me, members, mention, onOpenPerson, onClose, onDraftChanged }: {
  rootId: string
  mention?: MentionResolver
  onOpenPerson?: (employeeId: string) => void
  conversationId: string
  conversationTitle: string
  canReply: boolean
  me: Me
  members: { employeeId: string; name: string; cqid: string; avatarUrl?: string | null }[]
  onClose: () => void
  onDraftChanged: () => void
}) {
  const [parent, setParent] = useState<ChatMessage | null>(null)
  const [replies, setReplies] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const endRef = useRef<HTMLDivElement>(null)
  const waitingReplies = useOutboxRows(conversationId, me, rootId)
  const waitingCount = waitingReplies.length
  const closeRef = useRef<HTMLButtonElement>(null)
  // A picture in a thread opens in the viewer, as it does in the chat. It used
  // to be a plain link, which on a phone opened the browser.
  const [picture, setPicture] = useState<string | null>(null)
  const pictures = useMemo(() => picturesIn(parent ? [parent, ...replies] : replies), [parent, replies])
  // The phone's Back button closes the thread and returns to the chat.
  useBackClose(true, onClose)

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let version = 0
    const refresh = async () => {
      const request = ++version
      try {
        const res = await getThread(rootId)
        if (!alive || request !== version) return
        if (res.ok) { setParent(res.data.parent); setReplies(res.data.replies); setError(null) }
        else setError(res.error)
      } catch { if (alive) setError('Could not load this thread. Try again.') }
      finally { if (alive) setLoading(false) }
    }
    void refresh()
    const supabase = createClient()
    const channel = supabase.channel(`chat-thread-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: `conversation_id=eq.${conversationId}` }, payload => {
        const row = payload.new as Record<string, unknown>
        if (row.id === rootId || row.parent_id === rootId) { clearTimeout(timer); timer = setTimeout(() => { void refresh() }, 120) }
      }).subscribe()
    return () => { alive = false; clearTimeout(timer); void supabase.removeChannel(channel) }
  }, [rootId, conversationId, retry])

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }) }, [replies.length, waitingCount])
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    return () => { if (before?.isConnected) before.focus() }
  }, [])

  const { revealNames } = usePermissions()
  const nameOf = (m: ChatMessage) => {
    const member = members.find(x => x.employeeId === m.senderId)
    return displayEmployee(
      { name: m.senderName ?? member?.name ?? '', cqid: m.senderCqid ?? member?.cqid ?? '' },
      { revealNames, canReveal: true },
    )
  }
  const avatarOf = (m: ChatMessage) => members.find(x => x.employeeId === m.senderId)?.avatarUrl ?? null

  // A reply goes through the outbox like any message: on screen at once with
  // a clock, kept on the device, sent now or when the connection is back.
  const sendReply = async (text: string): Promise<boolean> => {
    queueOutboxMessage({
      id: crypto.randomUUID(), owner: me.employeeId, conversationId, kind: 'text', parentId: rootId,
      createdAt: new Date().toISOString(), body: text, replyToId: null,
    })
    return true
  }
  useEffect(() => onOutboxSent((item, saved) => {
    if (item.parentId !== rootId) return
    setReplies(prev => (prev.some(m => m.id === saved.id) ? prev : [...prev, saved]))
  }), [rootId])
  const shownReplies = useMemo(() => {
    if (!waitingReplies.length) return replies
    const saved = new Set(replies.map(m => m.id))
    return [...replies, ...waitingReplies.filter(w => !saved.has(w.id.slice(PENDING_PREFIX.length)))]
  }, [replies, waitingReplies])

  const react = async (messageId: string, emoji: string) => {
    const res = await toggleReaction(messageId, emoji)
    if (!res.ok) { setError(res.error); return }
    setRetry(n => n + 1)
  }

  return (
    <aside aria-label="Reply thread" onKeyDown={e => { if (e.key === 'Escape' && !(e.target instanceof HTMLTextAreaElement)) onClose() }} className="fixed inset-0 z-40 flex min-h-0 flex-col bg-background md:static md:z-auto md:w-[22rem] md:shrink-0 md:border-l md:border-border xl:w-96">
      <div className="flex min-h-16 items-center justify-between gap-3 border-b border-border bg-primary/5 px-4 py-3">
        <div className="min-w-0"><h2 className="text-sm font-semibold">Thread</h2><p className="truncate text-xs text-muted-foreground">Replies in {conversationTitle}</p></div>
        <button ref={closeRef} onClick={onClose} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" aria-label="Close thread and return to conversation">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {loading && <p role="status" className="py-6 text-center text-sm text-muted-foreground">Loading thread…</p>}
        {error && <div role="alert" className="mb-3 rounded-xl border border-destructive/30 p-3 text-xs text-destructive">{error}<button onClick={() => setRetry(n => n + 1)} className="ml-2 underline">Try again</button></div>}
        {parent && (
          <>
            <div className="rounded-xl border border-border bg-muted/20 p-3"><p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Original message</p>
              <MessageRow m={parent} me={me} senderName={nameOf(parent)} avatarUrl={avatarOf(parent)} inThread mention={mention} onOpenPerson={onOpenPerson} onOpenImage={setPicture} onReact={e => { void react(parent.id, e) }} />
            </div>
            <div className="my-4 flex items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">{replies.filter(m => !m.deletedAt).length} {replies.filter(m => !m.deletedAt).length === 1 ? 'reply' : 'replies'}</span>
              <div className="h-px flex-1 bg-border" />
            </div>
            {shownReplies.length === 0 && <p className="py-4 text-center text-xs leading-5 text-muted-foreground">Keep the discussion focused.<br />Reply to this message below.</p>}
          </>
        )}
        {shownReplies.map(m => (
          <MessageRow key={isPending(m.id) ? m.id.slice(PENDING_PREFIX.length) : m.id} m={m} me={me} senderName={nameOf(m)} avatarUrl={avatarOf(m)} inThread mention={mention} onOpenPerson={onOpenPerson} onOpenImage={setPicture}
            onDelete={() => { void (async () => {
              const res = await deleteMessage(m.id)
              if (!res.ok) { setError(res.error); return }
              setReplies(prev => prev.map(x => x.id === m.id ? { ...x, deletedAt: new Date().toISOString(), body: '' } : x))
            })().catch(() => setError('Could not delete the message. Try again.')) }}
            onEdit={async body => { const res = await editMessage(m.id, body); if (!res.ok) throw new Error(res.error); setReplies(prev => prev.map(x => x.id === m.id ? { ...x, body, editedAt: new Date().toISOString() } : x)) }}
            onReact={e => { void react(m.id, e).catch(() => setError('Could not add your reaction. Try again.')) }} />
        ))}
        <div ref={endRef} />
      </div>
      {canReply ? <Composer key={rootId} draftKey={`${me.employeeId}:${conversationId}:thread:${rootId}`} placeholder="Reply in this thread…" onDraftChanged={onDraftChanged} members={members.filter(m => m.employeeId !== me.employeeId)} disabled={loading || !parent} onSend={sendReply} />
        : <p className="border-t border-border p-4 text-center text-xs text-muted-foreground">You can read this thread. Posting is restricted in this conversation.</p>}
      {picture && <ImageViewer images={pictures} startId={picture} onClose={() => setPicture(null)} />}
    </aside>
  )
}

// ── List row + dialog (unchanged from Phase 1) ───────────────────────────────

/** Choose the picture others see beside my messages. Optional — without one, my colour and CQID show. */
function MyPictureDialog({ me, current, onClose, onSaved }: {
  me: Me; current: string | null
  onClose: () => void
  onSaved: (value: string | null) => void
}) {
  const [value, setValue] = useState<string | null>(current)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const res = await updateEmployeeAvatar(me.employeeId, value)
      if (!res.ok) { setError(res.error ?? 'Could not save your picture. Try again.'); return }
      onSaved(value)
    } catch { setError('Could not save your picture. Try again.') }
    finally { setSaving(false) }
  }
  return (
    <ModalOverlay onClose={onClose}>
      <div className="w-full max-w-sm rounded-2xl border border-border bg-background p-5 shadow-xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-sm font-semibold">My chat picture</h3>
          <button onClick={onClose} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <AvatarPicker value={value} onChange={setValue} cqid={me.cqid} onUpload={uploadMyAvatar} />
        <p className="mt-3 text-xs text-muted-foreground">Optional. Others see it beside your messages; with none, they see your colour and CQID. <Link href="/dashboard/profile" className="underline">My profile</Link></p>
        {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground">Cancel</button>
          <button onClick={() => void save()} disabled={saving || value === current}
            className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </ModalOverlay>
  )
}

function SectionLabel({ children, count }: { children: React.ReactNode; count?: number }) {
  return (
    <p className="flex items-baseline justify-between px-4 pb-1 pt-4 text-xs font-semibold text-muted-foreground">
      <span>{children}</span>
      {count != null && count > 0 && <span className="tabular-nums text-muted-foreground/60">{count}</span>}
    </p>
  )
}

/** "@" — someone mentioned me here and I have not read it yet. Stands out from the count. */
function MentionBadge({ count, small = false }: { count: number; small?: boolean }) {
  return (
    <span aria-label={`${count} unread mention${count === 1 ? '' : 's'}`} title="You were mentioned"
      className={`ml-1 inline-flex shrink-0 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm ${small ? 'h-4 w-4' : 'h-5 w-5'}`}>
      <AtSign aria-hidden="true" strokeWidth={2.75} className={small ? 'h-2.5 w-2.5' : 'h-3 w-3'} />
    </span>
  )
}

function ConversationRow({ conv, active, onClick, onMenu, displayName, showName, indented, meId }: {
  conv: ChatConversation; active: boolean; onClick: () => void
  /** Press and hold (phone) or right-click (computer): pin, mute, delete. */
  onMenu?: (conv: ChatConversation, point: { x: number; y: number }) => void
  /** Only passed when the server would actually allow this caller to delete. */
  onDelete?: (conv: ChatConversation, displayName: string) => void
  displayName: string
  showName: (name?: string | null, cqid?: string | null) => string
  /** Nested under a client channel — indented with a thread rail. */
  indented?: boolean
  /** The viewer, so a DM row can find whose dot to show. */
  meId?: string
}) {
  const { presenceOf } = usePresence()
  const partnerId = meId ? dmPartnerId(conv, meId) : null
  const partner = presenceOf(partnerId)
  const gestures = useMessageGestures({ onHold: onMenu ? point => onMenu(conv, point) : undefined })
  const muted = conv.notifyLevel === 'none'
  const kind = chatKind(conv)
  const typists = useTypistsIn(conv.id)
  // The row and the delete control are SIBLINGS, never nested. A button inside
  // a role="button" row swallows Enter/Space on the inner control (the outer
  // keydown handler preventDefaults it), so the confirm could never be
  // triggered from the keyboard.
  return (
    <div {...gestures.handlers} data-chat-row data-active={active || undefined}
      onContextMenu={e => { if (!onMenu) return; e.preventDefault(); if (!gestures.wasHeld()) onMenu(conv, { x: e.clientX, y: e.clientY }) }}
      onClickCapture={e => { if (gestures.wasHeld()) { e.preventDefault(); e.stopPropagation() } }}
      className={`group/row flex w-full items-center transition-colors [-webkit-touch-callout:none] pointer-coarse:select-none ${
      active ? 'bg-primary/10 shadow-[inset_3px_0_0_var(--color-primary)]' : 'hover:bg-muted/50'
    } ${indented ? 'pl-4' : ''}`}>
      {indented && <span aria-hidden className="ml-4 mr-1 h-6 w-px shrink-0 bg-border" />}
      <button onClick={onClick} aria-current={active ? 'page' : undefined} title={displayName}
        className="flex min-w-0 flex-1 items-center gap-2.5 py-3 pl-4 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <KindTile kind={kind} name={displayName} isPrivate={conv.isPrivate} partnerId={partnerId} size="sm" imageUrl={roomPicture(kind, conv.clientLogoUrl)} />
        <span className="min-w-0 flex-1">
          <span className={`flex items-center gap-1.5 ${indented ? 'text-xs' : 'text-sm'}`}>
            <span className={`truncate ${conv.unread > 0 ? 'font-semibold' : ''}`}>{displayName}</span>
            {conv.urgentUnread && <span className="shrink-0 rounded bg-red-500 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-white">Urgent</span>}
            {partnerId && <PresenceNote presence={partner} max={14} className="shrink-0" />}
            {KIND_META[kind].thread && <KindTag kind={kind} />}
          </span>
          {typists.length > 0 && !indented ? (
            <span className="block truncate text-xs font-medium text-primary">
              {conv.type === 'dm' ? 'typing…' : typingLabel(typists.map(t => showName(null, t)))}
            </span>
          ) : conv.hasDraft ? <span className="block text-xs font-medium text-primary">Draft</span> : null}
          {conv.lastMessage && !conv.hasDraft && !indented && typists.length === 0 && (
            <span className="block truncate text-xs text-muted-foreground">
              {(conv.lastMessage.senderCqid || conv.lastMessage.senderName)
                ? `${showName(conv.lastMessage.senderName, conv.lastMessage.senderCqid)}: ` : ''}{conv.lastMessage.body}
            </span>
          )}
        </span>
        {!conv.isMember && <span className="text-[10px] text-muted-foreground">join</span>}
        {conv.pinned && <Pin className="h-3 w-3 shrink-0 fill-current text-muted-foreground" aria-label="Pinned" />}
        {muted && <BellOff className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Muted" />}
        {(conv.mentionUnread ?? 0) > 0 && <MentionBadge count={conv.mentionUnread ?? 0} />}
        {conv.unread > 0 && (
          <span className={`ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[10px] font-semibold ${muted ? 'bg-muted-foreground/40 text-background' : 'bg-primary text-primary-foreground'}`}>
            {conv.unread > 99 ? '99+' : conv.unread}
          </span>
        )}
        {/* The glass looks mark the open chat with a small glowing dot (hidden otherwise). */}
        {active && <span aria-hidden data-sel-dot className="ml-1 hidden" />}
      </button>
      {onMenu && (
        <button onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onMenu(conv, { x: r.left, y: r.bottom + 4 }) }}
          aria-label={`Actions for ${displayName}`} title="Chat actions" aria-haspopup="menu"
          className="mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <MoreHorizontal className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

/** Grey: not started. Green: started. Blue: delivered, waiting for the client. Amber: changes asked. */
function WorkDot({ status }: { status: string }) {
  const tone = status === 'in_progress' || status === 'started' ? 'bg-emerald-500'
    : status === 'delivered' ? 'bg-sky-500'
      : status === 'revision_requested' ? 'bg-amber-500'
        : status === 'done' || status === 'completed' || status === 'invoiced' ? 'bg-emerald-700'
          : 'bg-muted-foreground/40'
  return <span className={`h-2 w-2 shrink-0 rounded-full ${tone}`} aria-hidden />
}

const CHAT_TASK_STEPS = ['pending', 'in_progress', 'delivered']

/** A piece of work's status: a dot and a word, and for an open task a menu to change it by hand. */
function WorkStatus({ kind, status, onSet, onStart }: { kind: 'task' | 'request' | 'plan'; status: string; onSet?: (to: string) => void; onStart?: () => void }) {
  const label = WORK_STATUS_LABEL[status] ?? status
  if (onStart && canStartWork(kind, status)) {
    return (
      <button type="button" onClick={e => { e.stopPropagation(); onStart() }} title="Start: it becomes a task"
        className="shrink-0 rounded-full bg-emerald-600/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-600/20 dark:text-emerald-300">
        Start
      </button>
    )
  }
  if (!onSet || kind !== 'task' || !CHAT_TASK_STEPS.includes(status)) {
    return <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"><WorkDot status={status} />{label}</span>
  }
  return (
    <label className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
      <WorkDot status={status} />
      <Select value={status} onChange={e => onSet(e.target.value)} onClick={e => e.stopPropagation()} aria-label="Change status"
        className="text-fixed cursor-pointer rounded border border-transparent bg-transparent py-0 pl-0 pr-4 text-[11px] hover:border-border focus:border-border focus:outline-none">
        {CHAT_TASK_STEPS.map(step => <option key={step} value={step}>{WORK_STATUS_LABEL[step]}</option>)}
      </Select>
    </label>
  )
}

function WorkNavigatorRow({ conv, active, onClick, isPinned, togglePin, onDelete, work, onSetTaskStatus, onStartWork, onFocus, focused = false }: {
  /** Talk about this work in the client's chat (lib/chat/focus). Omitted where that is not possible. */
  onFocus?: (threadId: string) => void
  /** The client's chat is talking about this one now. */
  focused?: boolean
  onStartWork?: (kind: 'plan' | 'request', id: string) => void
  /** The status of the task or request this discussion is about. */
  work?: ThreadWork
  onSetTaskStatus?: (taskId: string, to: string) => void
  conv: ChatConversation; active: boolean; onClick: () => void;
  isPinned: boolean; togglePin: (e: React.MouseEvent) => void;
  /** Close this discussion. Omitted when the caller may not delete it. */
  onDelete?: (conv: ChatConversation, label: string) => void;
}) {
  const kind = chatKind(conv)
  const displayName = roomTitle(conv.name) || 'Untitled'

  return (
    <div className={`group/row flex w-full items-center transition-colors ${active ? 'bg-muted' : 'hover:bg-muted/50'}`}>
      <button onClick={onClick} className="flex min-w-0 flex-1 items-start gap-3 py-2 pl-4 pr-1 text-left">
        <div className="mt-0.5"><KindTile kind={kind} name={displayName} size="sm" imageUrl={roomPicture(kind, conv.clientLogoUrl)} /></div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={`truncate text-sm ${conv.unread > 0 ? 'font-semibold text-foreground' : 'font-medium text-foreground/90'}`}>{displayName}</span>
            {conv.urgentUnread && <span className="shrink-0 rounded bg-red-500 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-white">Urgent</span>}
            {(conv.mentionUnread ?? 0) > 0 && <MentionBadge count={conv.mentionUnread ?? 0} small />}
            {conv.unread > 0 && (
              <span className="shrink-0 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-semibold text-primary-foreground">
                {conv.unread > 99 ? '99+' : conv.unread}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5">
            <KindTag kind={kind} />
            {conv.topic && <span className="truncate text-xs text-muted-foreground">{conv.topic}</span>}
          </div>
        </div>
      </button>
      {focused
        ? <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">In focus</span>
        : onFocus && ['task', 'request', 'plan_item'].includes(conv.type) && (
          <button type="button" onClick={e => { e.stopPropagation(); onFocus(conv.id) }} title="Talk about this in the client's chat" aria-label={`Focus ${displayName}`}
            className="shrink-0 rounded p-1.5 text-muted-foreground opacity-0 transition-opacity hover:text-amber-600 group-hover/row:opacity-100 focus:opacity-100 pointer-coarse:opacity-70">
            <Crosshair className="h-3.5 w-3.5" />
          </button>
        )}
      {work && <WorkStatus kind={work.kind} status={work.status} onSet={onSetTaskStatus ? to => onSetTaskStatus(work.id, to) : undefined}
        onStart={onStartWork && work.kind !== 'task' ? () => onStartWork(work.kind as 'plan' | 'request', work.id) : undefined} />}
      <button onClick={togglePin} title={isPinned ? 'Unpin' : 'Pin to top'}
        className={`shrink-0 rounded p-1.5 transition-opacity hover:text-foreground ${isPinned ? 'text-foreground opacity-100' : 'text-muted-foreground opacity-0 group-hover/row:opacity-100 focus:opacity-100 pointer-coarse:opacity-70'}`}>
        <Pin className={`h-3.5 w-3.5 ${isPinned ? 'fill-current' : ''}`} />
      </button>
      {onDelete && (
        <button
          onClick={e => { e.stopPropagation(); onDelete(conv, displayName) }}
          title="Close this discussion"
          aria-label={`Close ${displayName}`}
          // Visible on touch screens: there is no hover there, and this row has no press-and-hold menu.
          className="mr-2 shrink-0 rounded p-1.5 text-muted-foreground opacity-0 transition-opacity hover:text-red-500 group-hover/row:opacity-100 focus:opacity-100 pointer-coarse:opacity-70">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
      {!onDelete && <span className="mr-2" />}
    </div>
  )
}

function WorkNavigatorPanel({
  clientGroup, activeId, filter, search, pinnedIds,
  setFilter, setSearch, togglePin, onSelect, onClose, onDelete, actions,
  myTasks = null, onDiscussTask, onPostTask, onRemindTask, threadWork = {}, onSetTaskStatus, onStartWork, onFocus, onFocusTask, focusedId = null,
}: {
  onFocus?: (threadId: string) => void
  onFocusTask?: (task: MyClientTask) => void
  /** The discussion the client's chat is talking about now. */
  focusedId?: string | null
  onStartWork?: (kind: 'plan' | 'request', id: string) => void
  /** The status of the work behind each discussion, by conversation id. */
  threadWork?: Record<string, ThreadWork>
  onSetTaskStatus?: (taskId: string, to: string) => void
  /** My open tasks for this client; null while loading or outside a client. */
  myTasks?: MyClientTask[] | null
  onDiscussTask?: (task: MyClientTask) => void
  onPostTask?: (task: MyClientTask) => void
  onRemindTask?: (task: MyClientTask) => void
  clientGroup: { name: string; threads: ChatConversation[] }
  activeId: string | null
  filter: string
  search: string
  pinnedIds: string[]
  setFilter: (f: string) => void
  setSearch: (s: string) => void
  togglePin: (id: string, e: React.MouseEvent) => void
  onSelect: (id: string) => void
  onClose?: () => void
  actions: React.ReactNode
  /** Close a discussion. Each row offers it only when that row allows it. */
  onDelete?: (conv: ChatConversation, label: string) => void
}) {
  const threads = useMemo(() => {
    let list = clientGroup.threads
    // A task, a request and a plan item are one thing at different moments, so
    // they are one list. "Open" hides what is delivered or finished.
    if (filter === 'Campaigns') list = list.filter(x => x.type === 'project')
    else if (filter === 'Open') list = list.filter(x => x.type !== 'project' && (!threadWork[x.id] || isOpenWork(threadWork[x.id].status)))
    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter(x => x.name?.toLowerCase().includes(q) || x.topic?.toLowerCase().includes(q))
    }
    return [...list].sort((a, b) => {
      const pA = pinnedIds.includes(a.id)
      const pB = pinnedIds.includes(b.id)
      if (pA && !pB) return -1
      if (!pA && pB) return 1
      const timeA = a.lastMessage?.createdAt ?? ''
      const timeB = b.lastMessage?.createdAt ?? ''
      return timeB.localeCompare(timeA)
    })
  }, [clientGroup.threads, filter, search, pinnedIds, threadWork])

  const pinned = threads.filter(t => pinnedIds.includes(t.id))
  const unpinned = threads.filter(t => !pinnedIds.includes(t.id))
  
  const grouped = {
    Work: unpinned.filter(t => ['task', 'plan', 'plan_item', 'request'].includes(t.type)),
    Campaigns: unpinned.filter(t => t.type === 'project'),
    Other: unpinned.filter(t => !['task', 'project', 'plan', 'plan_item', 'request'].includes(t.type))
  }

  return (
    <>
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 className="text-sm font-semibold truncate">{clientGroup.name} Work</h2>
        {onClose && (
          <button onClick={onClose} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Collapse work panel">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2 border-b border-border px-3 py-3">{actions}</div>
      <div className="border-b border-border px-3 py-2 space-y-2">
        <div className="flex items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search discussions…" aria-label="Search client work discussions"
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          {search && (
            <button onClick={() => setSearch('')} aria-label="Clear search"><X className="h-3.5 w-3.5 text-muted-foreground" /></button>
          )}
        </div>
        <div className="flex flex-wrap gap-1 pb-1">
          {['All', 'Open', 'Campaigns'].map(f => (
            <button key={f} onClick={() => setFilter(f)}
              className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${filter === f ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>
              {f}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto py-2">
        {myTasks && myTasks.length > 0 && (
          <div className="mb-4">
            <SectionLabel count={myTasks.length}>My tasks</SectionLabel>
            {myTasks.map(t => (
              <div key={t.id} className="mx-2 mb-1 rounded-lg border border-border px-3 py-2">
                <p className="truncate text-sm font-medium">{t.taskNumber ? `#${t.taskNumber} ` : ''}{t.title}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                  <WorkStatus kind="task" status={t.status} onSet={onSetTaskStatus ? to => onSetTaskStatus(t.id, to) : undefined} />
                  {t.taskDate && <span>Due {new Date(t.taskDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {onDiscussTask && <button type="button" onClick={() => onDiscussTask(t)} className="rounded-full bg-violet-600/10 px-2.5 py-0.5 text-[11px] font-medium text-violet-700 hover:bg-violet-600/20 dark:text-violet-300">Discuss</button>}
                  {onFocusTask && <button type="button" onClick={() => onFocusTask(t)} title="Talk about this in the client's chat" className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/25 dark:text-amber-300">Focus</button>}
                  {onPostTask && <button type="button" onClick={() => onPostTask(t)} className="rounded-full border border-border px-2.5 py-0.5 text-[11px] hover:bg-muted">Post to room</button>}
                  {onRemindTask && <button type="button" onClick={() => onRemindTask(t)} className="rounded-full border border-border px-2.5 py-0.5 text-[11px] hover:bg-muted">Remind me</button>}
                </div>
              </div>
            ))}
          </div>
        )}
        {threads.length === 0 && (!myTasks || myTasks.length === 0) && <p className="px-4 py-2 text-xs text-muted-foreground">No discussions found.</p>}
        {pinned.length > 0 && (
          <div className="mb-4">
            <SectionLabel count={pinned.length}>Pinned</SectionLabel>
            {pinned.map(t => <WorkNavigatorRow key={t.id} conv={t} active={t.id === activeId} onClick={() => onSelect(t.id)} isPinned togglePin={e => togglePin(t.id, e)} onDelete={t.canDelete ? onDelete : undefined} work={threadWork[t.id]} onSetTaskStatus={onSetTaskStatus} onStartWork={onStartWork} onFocus={onFocus} focused={focusedId === t.id} />)}
          </div>
        )}
        {Object.entries(grouped).map(([label, list]) => list.length > 0 && (
          <div key={label} className="mb-4">
            <SectionLabel count={list.length}>{label}</SectionLabel>
            {list.map(t => <WorkNavigatorRow key={t.id} conv={t} active={t.id === activeId} onClick={() => onSelect(t.id)} isPinned={false} togglePin={e => togglePin(t.id, e)} onDelete={t.canDelete ? onDelete : undefined} work={threadWork[t.id]} onSetTaskStatus={onSetTaskStatus} onStartWork={onStartWork} onFocus={onFocus} focused={focusedId === t.id} />)}
          </div>
        ))}
      </div>
    </>
  )
}

function MembersDialog({ conversation, me, people, onClose }: {
  conversation: ChatConversation
  me: { employeeId: string; cqid: string }
  /** The people I may add, when the page already has them. */
  people: ChatPerson[] | null
  onClose: () => void
}) {
  const { revealNames } = usePermissions()
  const { presenceOf } = usePresence()
  const mask = (name?: string | null, cqid?: string | null) =>
    displayEmployee({ name: name ?? '', cqid: cqid ?? '' }, { revealNames, canReveal: true })

  const [tab, setTab] = useState<'members' | 'add'>('members')
  const [loaded, setLoaded] = useState<ChatPerson[]>([])
  const employees = people ?? loaded
  const [filter, setFilter] = useState('')
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  // In-app confirmation. NOT window.confirm: the desktop shell returns false
  // from it immediately without ever drawing a dialog, so Remove/Leave would
  // silently do nothing there.
  const [removeTarget, setRemoveTarget] = useState<{ employeeId: string; name?: string | null; cqid?: string | null } | null>(null)

  useEffect(() => {
    if (people) return
    let alive = true
    listChatEmployees().then(res => { if (alive && res.ok) setLoaded(res.data) })
    return () => { alive = false }
  }, [people])

  const existingIds = new Set(conversation.members.map(m => m.employeeId))
  const addable = employees.filter(e => !existingIds.has(e.id))
  
  const filteredMembers = conversation.members.filter(m => 
    !filter || m.name?.toLowerCase().includes(filter.toLowerCase()) || m.cqid?.toLowerCase().includes(filter.toLowerCase()))
    
  const filteredAddable = addable.filter(e => 
    !filter || e.name.toLowerCase().includes(filter.toLowerCase()) || e.cqid.toLowerCase().includes(filter.toLowerCase()))

  const myMembership = conversation.members.find(m => m.employeeId === me.employeeId)
  
  const canRemove = (targetId: string, targetRole: string) => {
    if (targetId === me.employeeId) return true // can leave
    if (myMembership?.role === 'owner' && targetRole !== 'owner') return true
    if (myMembership?.role === 'moderator' && targetRole === 'member') return true
    return false
  }

  const RoleBadge = ({ role }: { role: string }) => {
    if (role === 'owner') return <span className="text-[10px] uppercase font-semibold text-amber-500 bg-amber-500/10 px-1.5 py-0.5 rounded">👑 Owner</span>
    if (role === 'moderator') return <span className="text-[10px] uppercase font-semibold text-blue-500 bg-blue-500/10 px-1.5 py-0.5 rounded">🛡️ Admin</span>
    return <span className="text-[10px] uppercase font-semibold text-muted-foreground bg-muted px-1.5 py-0.5 rounded">👤 Member</span>
  }

  return (
    <ModalOverlay onClose={onClose}>
      <div className="flex w-[min(26rem,calc(100vw-2rem))] max-h-[80dvh] flex-col rounded-2xl border border-border bg-card p-5 shadow-xl">
        <h2 className="mb-1 text-base font-semibold">Conversation members</h2>
        <p className="mb-4 text-xs text-muted-foreground">See who belongs to this conversation.</p>
        <div className="mb-4 flex items-center justify-between">
          <div className="flex gap-1 rounded-lg bg-muted p-0.5">
            <button onClick={() => { setTab('members'); setFilter('') }}
              className={`rounded-md px-3 py-1 text-xs font-medium ${tab === 'members' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
              Members ({conversation.members.length})
            </button>
            {conversation.type !== 'dm' && (
              <button onClick={() => { setTab('add'); setFilter('') }}
                className={`rounded-md px-3 py-1 text-xs font-medium ${tab === 'add' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                Add People
              </button>
            )}
          </div>
          <button onClick={onClose} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && <p className="mb-3 text-xs text-destructive">{error}</p>}

        <div className="mb-3 relative">
          <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
          <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Search members by CQID…" aria-label="Search conversation members"
            className="w-full rounded-lg border border-border bg-transparent pl-9 pr-3 py-2 text-sm outline-none focus:border-foreground/40" />
        </div>

        <div className="flex-1 overflow-y-auto min-h-0 space-y-0.5 -mx-2 px-2 scrollbar-thin">
          {tab === 'members' ? (
            <>
              {filteredMembers.map(m => (
                <div key={m.employeeId} className="flex items-center gap-3 rounded-lg p-2 hover:bg-muted/50 transition-colors">
                  <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
                    {initials(mask(m.name, m.cqid))}
                    <EmployeePresenceDot employeeId={m.employeeId} size="sm" className="absolute -bottom-0.5 -right-0.5" />
                  </span>
                  <div className="min-w-0 flex-1 flex flex-col justify-center">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{mask(m.name, m.cqid)}</span>
                      {m.employeeId === me.employeeId && <span className="text-[10px] text-muted-foreground">(You)</span>}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                      {mask(m.name, m.cqid) !== m.cqid && <span className="text-xs text-muted-foreground">{m.cqid}</span>}
                      <RoleBadge role={m.role} />
                    </div>
                    {/* Whatever they set for themselves, under the role badges —
                        the reason someone isn't answering is worth a line. */}
                    <PresenceNote presence={presenceOf(m.employeeId)} max={34} className="mt-0.5" />
                  </div>
                  {canRemove(m.employeeId, m.role) && (
                    <button 
                      disabled={pending}
                      onClick={() => setRemoveTarget(m)}
                      aria-label={m.employeeId === me.employeeId ? 'Leave conversation' : `Remove ${mask(m.name, m.cqid)}`}
                      className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors disabled:opacity-50">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
              {filteredMembers.length === 0 && <p className="p-4 text-center text-sm text-muted-foreground">No members found.</p>}
            </>
          ) : (
            <>
              {employees.length === 0 ? (
                <p className="p-4 text-center text-sm text-muted-foreground">Loading...</p>
              ) : filteredAddable.length === 0 ? (
                <p className="p-4 text-center text-sm text-muted-foreground">No matching people to add.</p>
              ) : (
                filteredAddable.map(e => (
                  <div key={e.id} className="flex items-center gap-3 rounded-lg p-2 hover:bg-muted/50 transition-colors">
                    <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
                      {initials(mask(e.name, e.cqid))}
                      <EmployeePresenceDot employeeId={e.id} size="sm" className="absolute -bottom-0.5 -right-0.5" />
                    </span>
                    <div className="min-w-0 flex-1 flex flex-col justify-center">
                      <span className="truncate text-sm font-medium">{mask(e.name, e.cqid)}</span>
                      {mask(e.name, e.cqid) !== e.cqid && <span className="text-xs text-muted-foreground mt-0.5">{e.cqid}</span>}
                    </div>
                    <button 
                      disabled={pending}
                      onClick={() => startTransition(guarded(async () => {
                        setError(null)
                        const res = await addMembersToConversation(conversation.id, [e.id])
                        if (!res.ok) setError(res.error)
                      }))}
                      className="shrink-0 rounded-md bg-foreground px-3 py-1.5 text-xs font-medium text-background transition-colors hover:bg-foreground/90 disabled:opacity-50">
                      Add
                    </button>
                  </div>
                ))
              )}
            </>
          )}
        </div>
        {removeTarget && (
          <ConfirmDialog
            title={removeTarget.employeeId === me.employeeId
              ? 'Leave this conversation?'
              : `Remove ${mask(removeTarget.name, removeTarget.cqid)}?`}
            body={removeTarget.employeeId === me.employeeId
              ? 'You stop receiving messages here and lose access to the history. Someone still in the conversation has to add you back.'
              : 'They stop receiving new messages here and lose access to the history. You can add them back at any time.'}
            confirmLabel={removeTarget.employeeId === me.employeeId ? 'Leave' : 'Remove'}
            danger
            onConfirm={() => {
              const target = removeTarget
              setRemoveTarget(null)
              startTransition(guarded(async () => {
                setError(null)
                const res = await removeMemberFromConversation(conversation.id, target.employeeId)
                if (!res.ok) setError(res.error)
                else if (target.employeeId === me.employeeId) onClose() // Close if self left
              }))
            }}
            onCancel={() => setRemoveTarget(null)}
          />
        )}
      </div>
    </ModalOverlay>
  )
}

/** Pick exactly who gets "Notify again". */
function NotifyPickDialog({ members, initial, onClose, onSend }: {
  members: { id: string; label: string; seen: boolean }[]
  initial: string[]
  onClose: () => void
  onSend: (ids: string[]) => void
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initial))
  const [filter, setFilter] = useState('')
  const toggle = (id: string) => setPicked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const shown = members.filter(x => !filter || x.label.toLowerCase().includes(filter.toLowerCase()))
  const unseen = members.filter(x => !x.seen).map(x => x.id)
  const chip = 'rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground'
  return (
    <ModalOverlay onClose={onClose}>
      <div className="flex w-[min(24rem,calc(100vw-2rem))] max-h-[80dvh] flex-col rounded-2xl border border-border bg-card p-5 shadow-xl">
        <h2 className="mb-1 text-base font-semibold">Notify again</h2>
        <p className="mb-3 text-xs text-muted-foreground">Only the people you tick get the alert.</p>
        <div className="mb-3 flex flex-wrap gap-1.5">
          <button type="button" className={chip} onClick={() => setPicked(new Set(unseen))}>Not seen yet ({unseen.length})</button>
          <button type="button" className={chip} onClick={() => setPicked(new Set(members.map(x => x.id)))}>Everyone</button>
          <button type="button" className={chip} onClick={() => setPicked(new Set())}>Clear</button>
        </div>
        {members.length > 6 && (
          <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Search members…"
            className="mb-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/30" />
        )}
        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto">
          {shown.map(x => (
            <label key={x.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted">
              <input type="checkbox" checked={picked.has(x.id)} onChange={() => toggle(x.id)} className="h-4 w-4 accent-primary" />
              <span className="min-w-0 flex-1 truncate text-sm">{x.label}</span>
              <span className={`text-[11px] ${x.seen ? 'text-muted-foreground' : 'font-medium text-amber-600'}`}>{x.seen ? 'Seen' : 'Not seen'}</span>
            </label>
          ))}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted">Cancel</button>
          <button type="button" disabled={picked.size === 0} onClick={() => onSend(members.filter(x => picked.has(x.id)).map(x => x.id))}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
            {picked.size === 0 ? 'Pick someone' : `Notify ${picked.size}`}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}
