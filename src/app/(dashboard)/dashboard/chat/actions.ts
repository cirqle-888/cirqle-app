'use server'

/**
 * Chat Phase 1 server actions — Cirqle Connect.
 *
 * Pattern (matches the codebase): every mutation starts with
 * requireChatWriter() (signed in, chat access, not a "view as" preview), does
 * the write with the admin client, then fire-and-forget logs to the timeline.
 * Reads use requireChatUser() and verify membership first.
 *
 * Live delivery is NOT done here: browsers subscribe to Supabase Realtime
 * (postgres_changes on `messages`, authorized by the RLS in migration 015).
 *
 * Design: CHAT_MODULE_PLAN.md §3–6, docs/cirqle-connect/API_DESIGN.md.
 */

import { canSeeReceipts } from '@/lib/chat/seen-by'
import { CLEAR_UNDO_DAYS, canUndoClear, isCleared } from '@/lib/chat/clear-chat'
import { SYNC_UNAVAILABLE } from '@/lib/chat/sync-position'
import { FEED_LIMIT, isFeedCursor, isFeedMissing, planFeed, settleFeed, type FeedPage } from '@/lib/chat/change-feed'
import { fetchLinkKey, readFetchQuery } from '@/lib/push/fetch-link'
import { standardRoomName } from '@/lib/chat/room-name'
import { nameSeenBy } from '@/lib/names/visible-names'
import { after } from 'next/server'
import { stableSignedUrls } from '@/lib/storage/stable-signed-urls'
import { createAdminClient } from '@/lib/supabase/admin'
import { WORK_CLOSED } from '@/lib/chat/work-threads'
import { clientAvatar, roomAvatar } from '@/lib/chat/client-avatars'
import { AVATAR_BUCKET, roomPictureOwner, roomPictureStoragePath } from '@/lib/avatars/rules'
import { loadCurrentUser, hasPermission, requireAnyPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { canGroupChatsByOrg } from '@/lib/chat/org-grouping'
import { hiddenReadersFor } from '@/lib/chat/receipts-hidden-load'
import { logActivity } from '@/lib/activity/log'
import { createNotification } from '@/lib/notifications/create'
import { sendWebPush } from '@/lib/push/send'
import { transcribeAudio } from '@/lib/ai/transcribe'
import { todayISO } from '@/lib/utils/local-date'
import { voiceFileName } from '@/lib/chat/voice-recording'
import { anyUnitLines, loadChatAccess, loadChatAccessRules, loadDepartmentsByEmployee } from '@/lib/chat/access-load'
import { departmentSlug, mentionsHandle as mentions } from '@/lib/chat/mentions'
import { requireChatUser, requireChatWriter, requireConversationOpen, requireMembership, requirePostAccess } from '@/lib/chat/guards'
import { blockedByUnitLine, canChat, canSeeDepartmentChannel, isUnitMember, reachable, type ChatAccessContext } from '@/lib/chat/access'
import { blockedConversationIds, recipientsPastUnitLines } from '@/lib/chat/unit-lines'
import { attachLinkPreview } from '@/lib/chat/link-preview'
import { alertRoom, pushToConversation } from '@/lib/chat/notify'
import { mentionAlert, messageAlert, replyAlert } from '@/lib/chat/alert-text'
import { deliverDueScheduled } from '@/lib/chat/scheduled'
import { deliverDueReminders } from '@/lib/chat/reminders'
import { deliverDueWorkspaceReminders } from '@/lib/reminders/workspace'
import { findWorkThreads, isWorkType, mergeThreads, resolveWorkLinks } from '@/lib/chat/work-thread-db'
import { isUuid, missingLinks, pickThread, type WorkLinks } from '@/lib/chat/work-thread'
import { canChangeRoomKind, canManageConversation, conversationState, roomKindPatch, validateConversationName, type ConversationState, type RoomKind } from '@/lib/chat/conversation-management'
import { findOrCreateDm, isManagementSchemaMissing, membershipsOf } from '@/lib/chat/direct'
import { shownAvatar } from '@/lib/avatars/rules'
import { chooseStore, isR2Path, markR2, r2Key } from '@/lib/chat/attachment-store'
import { stickerIdOf } from '@/lib/chat/stickers'
import { makeThumbsLater, thumbPathFor, wantsThumb } from '@/lib/chat/thumbnails'
import { isSuperKey } from '@/lib/chat/super-reactions'
import { cqidsWhoLeft, isWorkRoom, workPeopleIds, workPeopleOutside, workTeamIds, type TeamRoom, type WorkRoom } from '@/lib/chat/work-people'
import { r2Ready } from '@/lib/r2/config'
import type { OnBehalf } from '@/lib/chat/send-as'
import { loadOnBehalf, markSendAs, resolveSendAs, sameSendAs, sentOnBehalfBy, unmarkSendAs, type SendAsMark } from '@/lib/chat/send-as-server'
import { r2DownloadUrl, r2ObjectSize, r2UploadUrl } from '@/lib/r2/objects'
import { focusForMessage, focusForThread, mirrorIdOf, mirrorToFocus, sayFocusStarted, syncMirror, type FocusRoom } from '@/lib/chat/focus-server'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ChatMember {
  employeeId: string
  name: string
  cqid: string
  role: 'owner' | 'moderator' | 'member'
  /** The picture they chose, if any: a built-in illustration or their own uploaded photo. */
  avatarUrl?: string | null
}

export interface ChatConversation {
  id: string
  type: 'channel' | 'dm' | 'group' | 'project' | 'task' | 'client' | 'request' | 'plan' | 'plan_item'
  name: string | null          // resolved display name (DM = other person)
  topic: string | null
  isPrivate: boolean
  isMember: boolean
  unread: number
  /** Sidebar grouping: general | department | client | discussion (entity rooms) */
  category: string | null
  lastMessage: { body: string; senderName: string | null; senderCqid: string | null; createdAt: string } | null
  members: ChatMember[]
  /** Capabilities are derived from the same policy used by management actions. */
  canDelete: boolean
  canRename: boolean
  canArchive: boolean
  canRestore: boolean
  archivedAt: string | null
  deletedAt: string | null
  /** Personal DM label; never changes another employee's identity. */
  customName: string | null
  /** A task or request thread whose work is finished (done, delivered, cancelled, archived). */
  workClosed?: boolean
  /** Client this room belongs to, when any — lets the sidebar nest a client's
   *  task/request/plan discussions under that client's own channel. */
  clientId: string | null
  recordHref?: string
  manuallyUnread?: boolean
  hasDraft?: boolean
  /** Name of that client, so the sidebar can head a client group even when
   *  the client has no channel of its own yet. */
  clientName: string | null
  /** The client's logo from their client card, shown as the room's picture. */
  clientLogoUrl: string | null
  /** I pinned this chat to the top of my list (saved for me, on every device). */
  pinned: boolean
  /** An urgent message is waiting here, unread. Such chats lead the list. */
  urgentUnread: boolean
  /** Unread messages here that @mention me — shown as an @ badge. */
  mentionUnread?: number
  /** all = every message alerts me · mentions = only mentions · none = muted. */
  notifyLevel: 'all' | 'mentions' | 'none'
  /** When I last read it — the "new messages" line is drawn after this. */
  lastReadAt: string | null
  /** I cleared this chat: messages up to here are hidden for me only (Clear chat). */
  clearedAt?: string | null
  /** Department this channel belongs to, when it is a department channel. */
  departmentId: string | null
  /** A direct chat the admin's rules have closed: history stays, sending is off. */
  blocked: boolean
  /** 'admins' = an announcement channel: everyone reads, only admins and moderators post. */
  posting: 'all' | 'admins'
  /** Whether I may post here (always true unless it is an announcement channel). */
  canPost: boolean
  /** Every picture sent here is kept in full quality too (client rooms, print work): Save HD on all of them. */
  keepOriginals: boolean
  /** For "By department" / "By brand": only filled in for those allowed to group so. */
  departmentName?: string | null
  brandName?: string | null
  /** A picture uploaded for this room, if any (shown in place of any other). */
  pictureUrl?: string | null
}

export interface ChatAttachment {
  id: string
  fileName: string
  mimeType: string | null
  sizeBytes: number | null
  /** Signed link to show it (ATTACHMENT_URL_SECONDS) — regenerate via getAttachmentUrl. */
  url: string | null
  /** A small copy of a picture for the bubble, once one has been made (lib/chat/thumbnails). */
  thumbUrl?: string | null
  /**
   * The untouched file the sender chose, when it was kept: pictures are
   * otherwise sent shrunk for speed. A link that SAVES (attachment
   * disposition), for printing, clients and sharing in full quality.
   */
  originalUrl?: string | null
  originalSizeBytes?: number | null
  /** Pixel size of a picture, when known: the bubble reserves the space before it loads. */
  width?: number | null
  height?: number | null
}

/**
 * How long a signed attachment link lives. A chat left open through a working
 * day still shows its pictures; past this the bubble asks for a fresh link
 * when the old one fails (see getAttachmentUrl).
 */
const ATTACHMENT_URL_SECONDS = 12 * 3600
const ATTACHMENT_COLUMNS = 'id, message_id, storage_path, file_name, mime_type, size_bytes, original_storage_path, original_size_bytes, width, height'

export interface ChatMessage {
  id: string
  /** Only on the reply to sending an urgent message: how many of the other
   *  people have a phone or browser that can be alerted. */
  urgentReach?: { people: number; reachable: number }
  conversationId: string
  senderId: string | null
  senderName: string | null
  senderCqid: string | null
  body: string
  kind: string
  createdAt: string
  editedAt: string | null
  deletedAt: string | null
  parentId: string | null
  metadata: Record<string, unknown>
  replyCount: number
  /** emoji → employee ids who reacted */
  reactions: Record<string, string[]>
  attachments: ChatAttachment[]
  /** Employee ids who read this message. Every member of the chat may see
   *  them (lib/chat/seen-by); message_reads' own RLS already allows members. */
  readerIds: string[]
  /** Employee ids whose app has received this message (delivered), own
   *  messages only, like readerIds. A read also counts as delivered, so the
   *  ticks use the union of the two. Empty until migration 20261204090000. */
  deliveredIds: string[]
  /** Pictures for sticker reactions on this message: sticker id → signed URL. */
  stickers?: Record<string, string>
  /** Employee ids who PLAYED this voice note — own voice messages only. */
  playedByIds: string[]
  /**
   * Sent by someone else on the sender's behalf (lib/chat/send-as). Filled in
   * ONLY for the sender shown and for the person who really sent it; everyone
   * else receives an ordinary message.
   */
  onBehalf?: OnBehalf
}

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

const MESSAGE_PAGE = 50
/** The most changes one catch-up returns; past this the newest page is read instead. */
const CHANGES_LIMIT = 200

// ── Internal helpers ──────────────────────────────────────────────────────────

interface AttachmentRow {
  id: string; message_id: string; storage_path: string
  file_name: string; mime_type: string | null; size_bytes: number | null
  original_storage_path?: string | null; original_size_bytes?: number | null
  width?: number | null; height?: number | null
}

/**
 * Signed links for a set of stored files, in ONE request to Supabase storage
 * (R2 links are computed here, with no request). `download` makes links that
 * save the file under its name instead of showing it in the tab.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function signPaths(admin: any, items: { path: string; fileName: string; mimeType: string | null }[], download: boolean): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const byPath = new Map(items.filter(i => i.path).map(i => [i.path, i]))
  const supabasePaths = [...byPath.keys()].filter(p => !isR2Path(p))
  if (supabasePaths.length && !download) {
    // Links that show a file are reused for half a day, so the browser can
    // keep its copy instead of downloading the same picture on every visit.
    for (const [path, url] of await stableSignedUrls('chat-attachments', admin.storage.from('chat-attachments'), supabasePaths)) out.set(path, url)
  } else if (supabasePaths.length) {
    const { data: signed } = await admin.storage.from('chat-attachments')
      .createSignedUrls(supabasePaths, ATTACHMENT_URL_SECONDS, { download: true })
    for (const u of (signed ?? []) as { path: string | null; signedUrl: string | null; error: string | null }[]) {
      if (u.path && u.signedUrl && !u.error) out.set(u.path, u.signedUrl)
    }
  }
  for (const [path, item] of byPath) {
    if (!isR2Path(path) || out.has(path)) continue
    const url = r2DownloadUrl(r2Key(path), { fileName: item.fileName, mimeType: item.mimeType, inline: !download })
    if (url) out.set(path, url)
  }
  return out
}

function attachmentOf(a: AttachmentRow, urlByPath: Map<string, string>, originalByPath: Map<string, string>): ChatAttachment {
  return {
    id: a.id, fileName: a.file_name, mimeType: a.mime_type,
    sizeBytes: a.size_bytes, url: urlByPath.get(a.storage_path) ?? null,
    thumbUrl: wantsThumb(a) ? urlByPath.get(thumbPathFor(a.storage_path)) ?? null : null,
    originalUrl: a.original_storage_path ? originalByPath.get(a.original_storage_path) ?? null : null,
    originalSizeBytes: a.original_size_bytes ?? null,
    width: a.width ?? null, height: a.height ?? null,
  }
}

/** The sticker pictures one message's reactions need, or undefined when none. */
function stickerMapFor(reactions: Record<string, string[]> | undefined, urls: Map<string, string>): Record<string, string> | undefined {
  if (!reactions || !urls.size) return undefined
  const out: Record<string, string> = {}
  for (const key of Object.keys(reactions)) {
    const id = stickerIdOf(key)
    if (id && urls.has(id)) out[id] = urls.get(id)!
  }
  return Object.keys(out).length ? out : undefined
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapMessage(r: any): ChatMessage {
  const sender = Array.isArray(r.sender) ? r.sender[0] : r.sender
  return {
    id: r.id,
    conversationId: r.conversation_id,
    senderId: r.sender_id ?? null,
    // Always null: a sender is identified by CQID. The field stays so the
    // message shape is unchanged; no real name is loaded to fill it.
    senderName: null,
    senderCqid: sender?.cqid ?? null,
    body: r.deleted_at ? '' : (r.body ?? ''),
    kind: r.kind ?? 'text',
    createdAt: r.created_at,
    editedAt: r.edited_at ?? null,
    deletedAt: r.deleted_at ?? null,
    parentId: r.parent_id ?? null,
    // A deleted message keeps nothing readable: its poll, link preview, quote
    // and reminder text used to travel on to every member in the metadata.
    metadata: r.deleted_at ? {} : (r.metadata ?? {}),
    replyCount: 0,
    reactions: {},
    attachments: [],
    readerIds: [],
    deliveredIds: [],
    playedByIds: [],
  }
}

/**
 * Enrich a page of messages with reply counts, reactions and signed
 * attachment URLs (three bounded queries per page, not per message).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function enrichMessages(admin: any, msgs: ChatMessage[], meId?: string): Promise<ChatMessage[]> {
  if (msgs.length === 0) return msgs
  const ids = msgs.map(m => m.id)
  // Marks this person may not see (Chat access → Seen marks): asked for now, used below.
  const hiddenReady: Promise<Set<string>> = meId ? hiddenReadersFor(admin, meId).catch(() => new Set<string>()) : Promise.resolve(new Set<string>())
  // A deleted message's files are not signed or sent: the link used to stay in the page's data.
  const liveIds = msgs.filter(m => !m.deletedAt).map(m => m.id)
  // Delivery ticks are the sender's alone; who has SEEN a message is shown to
  // every member of the chat (see lib/chat/seen-by), so reads load for all.
  const ownIds = meId ? msgs.filter(m => m.senderId === meId).map(m => m.id) : []
  // Voice "played" receipts — own voice messages only (migration 021).
  const ownVoiceIds = meId ? msgs.filter(m => m.senderId === meId && m.kind === 'voice').map(m => m.id) : []
  // Quoted-reply targets: check which originals were deleted since.
  const replyTargetIds = [...new Set(msgs
    .map(m => (m.metadata as { replyTo?: { messageId?: string } }).replyTo?.messageId)
    .filter((x): x is string => typeof x === 'string'))]

  const [repliesRes, reactionsRes, attachRes, readsRes, replyTargetsRes, playsRes, deliveriesRes] = await Promise.all([
    admin.from('messages').select('parent_id').in('parent_id', ids).is('deleted_at', null),
    admin.from('message_reactions').select('message_id, employee_id, emoji').in('message_id', ids),
    liveIds.length
      ? admin.from('message_attachments').select(ATTACHMENT_COLUMNS).in('message_id', liveIds)
      : Promise.resolve({ data: [] }),
    meId
      ? admin.from('message_reads').select('message_id, employee_id').in('message_id', ids)
      : Promise.resolve({ data: [] }),
    replyTargetIds.length
      ? admin.from('messages').select('id, deleted_at').in('id', replyTargetIds)
      : Promise.resolve({ data: [] }),
    // Graceful pre-migration: swallow errors if message_plays (021) not applied.
    ownVoiceIds.length
      ? admin.from('message_plays').select('message_id, employee_id').in('message_id', ownVoiceIds).then(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (r: any) => (r.error ? { data: [] } : r))
      : Promise.resolve({ data: [] }),
    // Delivered receipts: graceful before migration 20261204090000.
    ownIds.length
      ? admin.from('message_deliveries').select('message_id, employee_id').in('message_id', ownIds).then(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (r: any) => (r.error ? { data: [] } : r), () => ({ data: [] }))
      : Promise.resolve({ data: [] }),
  ])

  const replyCount = new Map<string, number>()
  for (const r of repliesRes.data ?? []) {
    replyCount.set(r.parent_id, (replyCount.get(r.parent_id) ?? 0) + 1)
  }

  const reactions = new Map<string, Record<string, string[]>>()
  for (const r of reactionsRes.data ?? []) {
    // Super reactions travel in metadata.superReactions, not as chips.
    if (isSuperKey(r.emoji)) continue
    const byEmoji = reactions.get(r.message_id) ?? {}
    ;(byEmoji[r.emoji] ??= []).push(r.employee_id)
    reactions.set(r.message_id, byEmoji)
  }

  // Signed links for every attachment on the page in ONE request to storage.
  // Each used to be signed by its own request — fifty pictures, fifty trips.
  const attachments = new Map<string, ChatAttachment[]>()
  {
    const rows = (attachRes.data ?? []) as AttachmentRow[]
    // Two batches to storage: the files as shown, and the kept originals as
    // links that save. Each used to be signed by its own request.
    // The small copy of each picture rides in the first batch; one not made
    // yet simply comes back unsigned, and is made after this response.
    const thumbs = rows.filter(wantsThumb).map(a => ({ path: thumbPathFor(a.storage_path), fileName: a.file_name, mimeType: 'image/webp' }))
    const [urlByPath, originalByPath] = await Promise.all([
      signPaths(admin, [...rows.map(a => ({ path: a.storage_path, fileName: a.file_name, mimeType: a.mime_type })), ...thumbs], false),
      signPaths(admin, rows.filter(a => a.original_storage_path).map(a => ({ path: a.original_storage_path as string, fileName: a.file_name, mimeType: a.mime_type })), true),
    ])
    // Should storage ever refuse the whole batch over a small copy not made
    // yet, the pictures themselves are signed again on their own.
    if (thumbs.length && rows.some(a => !isR2Path(a.storage_path) && !urlByPath.has(a.storage_path))) {
      const again = await signPaths(admin, rows.map(a => ({ path: a.storage_path, fileName: a.file_name, mimeType: a.mime_type })), false)
      for (const [k, v] of again) if (!urlByPath.has(k)) urlByPath.set(k, v)
    }
    for (const a of rows) {
      const list = attachments.get(a.message_id) ?? []
      list.push(attachmentOf(a, urlByPath, originalByPath))
      attachments.set(a.message_id, list)
    }
    makeThumbsLater(admin, rows.filter(a => wantsThumb(a) && !urlByPath.has(thumbPathFor(a.storage_path))).map(a => a.storage_path))
  }

  const readers = new Map<string, string[]>()
  for (const r of ('data' in readsRes ? readsRes.data : []) ?? []) {
    if (!readers.has(r.message_id)) readers.set(r.message_id, [])
    readers.get(r.message_id)!.push(r.employee_id)
  }

  // Sticker reactions: one signed link per sticker used on this page.
  const stickerUrl = new Map<string, string>()
  {
    const ids = [...new Set((reactionsRes.data ?? [])
      .map((r: { emoji: string }) => stickerIdOf(r.emoji)).filter((x: string | null): x is string => !!x))]
    if (ids.length) {
      const { data: rows } = await admin.from('chat_stickers').select('id, storage_path').in('id', ids)
        .then((r: { data: unknown; error: unknown }) => (r.error ? { data: [] } : r), () => ({ data: [] }))
      const list = (rows ?? []) as { id: string; storage_path: string }[]
      if (list.length) {
        const byPath = await stableSignedUrls('chat-attachments', admin.storage.from('chat-attachments'), list.map(r => r.storage_path))
        for (const r of list) { const u = byPath.get(r.storage_path); if (u) stickerUrl.set(r.id, u) }
      }
    }
  }

  const delivered = new Map<string, string[]>()
  for (const r of (deliveriesRes?.data ?? []) as { message_id: string; employee_id: string }[]) {
    if (!delivered.has(r.message_id)) delivered.set(r.message_id, [])
    delivered.get(r.message_id)!.push(r.employee_id)
  }

  const players = new Map<string, string[]>()
  for (const r of ('data' in playsRes ? playsRes.data : []) ?? []) {
    if (!players.has(r.message_id)) players.set(r.message_id, [])
    players.get(r.message_id)!.push(r.employee_id)
  }

  const deletedTargets = new Set(
    ((('data' in replyTargetsRes ? replyTargetsRes.data : []) ?? [])
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .filter((t: any) => t.deleted_at)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((t: any) => t.id)),
  )
  const existingTargets = new Set(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((('data' in replyTargetsRes ? replyTargetsRes.data : []) ?? []).map((t: any) => t.id)),
  )

  const hidden = await hiddenReady
  // Who really sent a message sent on someone's behalf: for those two people only.
  const onBehalf = await loadOnBehalf(admin, liveIds, meId)
  const shown = (list: string[] | undefined) => (list ?? []).filter(id => !hidden.has(id))
  return msgs.map(m => {
    const replyToId = (m.metadata as { replyTo?: { messageId?: string } }).replyTo?.messageId
    const replyToUnavailable = typeof replyToId === 'string' &&
      (deletedTargets.has(replyToId) || !existingTargets.has(replyToId))
    return {
      ...m,
      metadata: replyToUnavailable ? { ...m.metadata, replyToUnavailable: true } : m.metadata,
      replyCount: replyCount.get(m.id) ?? 0,
      reactions: reactions.get(m.id) ?? {},
      attachments: attachments.get(m.id) ?? [],
      readerIds: shown(readers.get(m.id)),
      deliveredIds: shown(delivered.get(m.id)),
      stickers: stickerMapFor(reactions.get(m.id), stickerUrl),
      playedByIds: shown(players.get(m.id)),
      ...(onBehalf.has(m.id) ? { onBehalf: onBehalf.get(m.id) } : {}),
    }
  })
}

// ── Quoted replies (WhatsApp-style, Wave C+) ─────────────────────────────────
// A quote reply is a normal message whose metadata.replyTo carries a SNAPSHOT
// of the original (sender, kind, preview, mini-peaks) — bubbles render without
// joins; availability is re-checked in enrichMessages. Distinct from threads:
// parent_id keeps powering the thread panel, replies stay in the main flow.

export interface ReplySnapshot {
  messageId: string
  senderId: string | null
  senderName: string
  senderCqid: string
  kind: string
  preview: string          // body / transcript / file name snippet
  durationMs?: number      // voice originals
  peaks?: number[]         // 12-bar mini waveform for voice originals
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function buildReplySnapshot(admin: any, replyToId: string, conversationId: string): Promise<ReplySnapshot | null> {
  const { data: t } = await admin
    .from('messages')
    .select('id, conversation_id, sender_id, body, kind, metadata, deleted_at, sender:sender_id(cqid)')
    .eq('id', replyToId).maybeSingle()
  if (!t || t.conversation_id !== conversationId || t.deleted_at) return null
  const sender = Array.isArray(t.sender) ? t.sender[0] : t.sender
  const meta = (t.metadata ?? {}) as { durationMs?: number; peaks?: number[]; transcript?: string | null; sticker?: unknown }
  let preview = (t.body || '').slice(0, 90)
  if (t.kind === 'voice') preview = (meta.transcript || 'Voice message').slice(0, 90)
  if (t.kind === 'file' && !preview) preview = meta.sticker ? 'Sticker' : 'File'
  const fullPeaks = Array.isArray(meta.peaks) ? meta.peaks : []
  // Downsample 64 → 12 bars for the compact preview
  const peaks = fullPeaks.length
    ? Array.from({ length: 12 }, (_, i) => fullPeaks[Math.floor((i / 12) * fullPeaks.length)] ?? 0)
    : undefined
  return {
    messageId: t.id,
    senderId: t.sender_id ?? null,
    senderName: sender?.cqid ?? 'Someone',
    senderCqid: sender?.cqid ?? '',
    kind: t.kind ?? 'text',
    preview,
    durationMs: typeof meta.durationMs === 'number' ? meta.durationMs : undefined,
    peaks,
  }
}

/** Shared post-send hooks for quote replies: notify original sender + timeline. */
function afterReplyHooks(me: { employeeId: string; cqid: string }, snapshot: ReplySnapshot, conversationId: string, newMessageId: string): void {
  // After the answer has gone back, and held open until done: loose work is
  // usually cut off when the function returns, and the alert never arrives.
  after(async () => {
    const admin = createAdminClient()
    const quoted = snapshot.senderId && snapshot.senderId !== me.employeeId ? snapshot.senderId : null
    // Like a mention: only someone still in the room, who has not muted it, and past no unit line.
    let replying = false
    if (quoted) {
      const { data: member } = await admin.from('conversation_members')
        .select('notify_level').eq('conversation_id', conversationId).eq('employee_id', quoted).maybeSingle()
      replying = !!member && member.notify_level !== 'none'
        && (await recipientsPastUnitLines(admin, conversationId, [quoted])).includes(quoted)
    }
    // Notifications go to OTHER employees and persist — always CQID, never the real name.
    const alert = replying
      ? replyAlert(await alertRoom(admin, conversationId), me.cqid, snapshot.kind === 'voice' ? 'voice message' : 'message', snapshot.preview)
      : null
    await Promise.all([
      quoted && alert
        ? createNotification({
            employeeId: quoted,
            type: 'chat_reply',
            title: alert.title,
            message: alert.body || undefined,
            link: `/dashboard/chat?c=${conversationId}`,
            sourceKey: `chat_reply:${newMessageId}`,
            // A chat message: quiet hours hold it back like any other.
            kind: 'message',
          })
        : null,
      logActivity({
        actorId: me.employeeId, entityType: 'message', entityId: newMessageId,
        action: 'replied', category: 'chat', conversationId,
        detail: { label: snapshot.kind === 'voice' ? 'voice message' : snapshot.preview.slice(0, 40) },
      }),
    ]).catch(() => undefined)
  })
}

/** Longest a message (or caption) may be, when sent and when edited. */
const MESSAGE_MAX_CHARS = 8000

// ── Mentions ─────────────────────────────────────────────────────────────────
// Syntax: @CQID — resolved against conversation members only
// (you can't ping someone who can't read the message). Parsed server-side so
// notifications can't be forged for arbitrary employees.

function extractMentions(
  body: string,
  members: { employeeId: string; name: string; cqid: string }[],
  senderId: string,
): string[] {
  if (!body.includes('@')) return []
  const lower = body.toLowerCase()
  const hit = new Set<string>()
  for (const m of members) {
    if (m.employeeId === senderId) continue
    if (mentions(lower, m.cqid || '')) {
      hit.add(m.employeeId)
    }
  }
  if (mentions(lower, 'everyone') || mentions(lower, 'channel')) {
    members.forEach(m => { if (m.employeeId !== senderId) hit.add(m.employeeId) })
  }
  return [...hit]
}

/** Everyone a message @mentions: people by CQID, @everyone, and @department-name (everyone here in that department). */
async function resolveMentions(
  admin: ReturnType<typeof createAdminClient>,
  text: string,
  members: { employeeId: string; name: string; cqid: string }[],
  senderId: string,
): Promise<string[]> {
  const mentionIds = extractMentions(text, members, senderId)
  if (text.includes('@')) {
    const lower = text.toLowerCase()
    const { data: depts } = await admin.from('service_categories').select('id, name')
    const hit = ((depts ?? []) as { id: string; name: string }[]).filter(d => mentions(lower, departmentSlug(d.name)))
    if (hit.length) {
      const byEmployee = await loadDepartmentsByEmployee(admin)
      for (const m of members) {
        if (m.employeeId === senderId || mentionIds.includes(m.employeeId)) continue
        if (hit.some(d => byEmployee.get(m.employeeId)?.has(d.id))) mentionIds.push(m.employeeId)
      }
    }
  }
  return mentionIds
}

/**
 * The "mentioned you" alerts. Once per message and person (source_key), so a
 * message edited to add a name alerts only that person; respects each
 * member's notify level, and never crosses a unit line.
 */
async function notifyMentioned(
  admin: ReturnType<typeof createAdminClient>,
  me: { employeeId: string; cqid: string },
  { conversationId, messageId, text, mentionIds, members }: {
    conversationId: string; messageId: string; text: string; mentionIds: string[]
    members: { employeeId: string; notifyLevel: string }[]
  },
): Promise<void> {
  if (!mentionIds.length) return
  const mentionable = new Set(await recipientsPastUnitLines(admin, conversationId, mentionIds))
  // My name for the people an admin lets see it; my CQID for everyone else.
  const [mentionNamed, room] = await Promise.all([
    mentionable.size ? nameSeenBy([...mentionable], me.employeeId) : Promise.resolve(new Map<string, string>()),
    alertRoom(admin, conversationId),
  ])
  await Promise.all(mentionIds.map(empId => {
    const member = members.find(m => m.employeeId === empId)
    if (!member || member.notifyLevel === 'none' || !mentionable.has(empId)) return null
    // Which chat, who mentioned them, and what was said.
    const alert = mentionAlert(room, mentionNamed.get(empId) ?? me.cqid, text)
    return createNotification({
      employeeId: empId,
      type: 'chat_mention',
      title: alert.title,
      message: alert.body,
      link: `/dashboard/chat?c=${conversationId}`,
      sourceKey: `chat_mention:${messageId}:${empId}`,
      kind: 'mention',
    })
  })).catch(() => undefined)
}

/**
 * In a work room, the work's assignees and creator who are @mentioned but not
 * in the room yet are added to it (and to `members`, so the mention reaches
 * them). Nobody else can be added this way, and never past a unit line.
 */
async function bringInMentionedWorkPeople(
  admin: ReturnType<typeof createAdminClient>,
  conversationId: string,
  conv: WorkRoom,
  members: { employeeId: string; notifyLevel: string; name: string; cqid: string }[],
  text: string,
): Promise<void> {
  if (!text.includes('@') || !isWorkRoom(conv)) return
  const lower = text.toLowerCase()
  const outside = await workPeopleOutside(admin, conv, members.map(m => m.employeeId))
  const named = outside.filter(p => mentions(lower, p.cqid))
  if (!named.length) return
  const allowed = new Set(await recipientsPastUnitLines(admin, conversationId, named.map(p => p.employeeId)))
  const joining = named.filter(p => allowed.has(p.employeeId))
  if (!joining.length) return
  const { error } = await admin.from('conversation_members').upsert(
    joining.map(p => ({ conversation_id: conversationId, employee_id: p.employeeId, role: 'member' })),
    { onConflict: 'conversation_id,employee_id', ignoreDuplicates: true },
  )
  if (error) return
  for (const p of joining) members.push({ employeeId: p.employeeId, notifyLevel: 'all', name: '', cqid: p.cqid })
}

/**
 * Keep a work room open to its team: the work's own people and everyone in
 * its department(s) join as members. Unit lines still hold, nobody's role is
 * touched (ignoreDuplicates), a hidden room stays hidden, and someone who
 * left the room or was taken out of it is not brought back.
 */
async function joinWorkTeam(admin: ReturnType<typeof createAdminClient>, conversationId: string): Promise<void> {
  const { data: conv } = await admin.from('conversations')
    .select('type, task_id, request_id, plan_item_id, plan_id, archived_at')
    .eq('id', conversationId).maybeSingle()
  if (!conv || conv.archived_at) return
  const room = conv as TeamRoom
  if (!isWorkRoom(room) && !(room.type === 'plan' && room.plan_id)) return
  const team = await workTeamIds(admin, room)
  if (!team.length) return
  const { data: rows } = await admin.from('conversation_members').select('employee_id').eq('conversation_id', conversationId)
  const inRoom = new Set(((rows ?? []) as { employee_id: string }[]).map(r => r.employee_id))
  let joining = team.filter(id => !inRoom.has(id))
  if (!joining.length) return
  const [{ data: notes }, { data: people }] = await Promise.all([
    admin.from('messages').select('body').eq('conversation_id', conversationId).eq('kind', 'system')
      .or('body.ilike.%left the conversation.%,body.ilike.%from this conversation.%'),
    admin.from('employees').select('id, cqid').in('id', joining),
  ])
  const gone = cqidsWhoLeft(((notes ?? []) as { body: string | null }[]).map(n => n.body ?? ''))
  if (gone.size) {
    const cqidOf = new Map(((people ?? []) as { id: string; cqid: string | null }[]).map(p => [p.id, (p.cqid ?? '').toUpperCase()]))
    joining = joining.filter(id => !gone.has(cqidOf.get(id) ?? ''))
  }
  joining = await recipientsPastUnitLines(admin, conversationId, joining)
  if (!joining.length) return
  await admin.from('conversation_members').upsert(
    joining.map(id => ({ conversation_id: conversationId, employee_id: id, role: 'member' })),
    { onConflict: 'conversation_id,employee_id', ignoreDuplicates: true },
  )
}

/** Work people not yet in this room, offered in the @ list of a task / request / post room. */
export async function listWorkMentionPeople(conversationId: string): Promise<Result<{ employeeId: string; cqid: string }[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const [{ data: conv }, { data: rows }] = await Promise.all([
    admin.from('conversations').select('type, task_id, request_id, plan_item_id').eq('id', conversationId).maybeSingle(),
    admin.from('conversation_members').select('employee_id').eq('conversation_id', conversationId),
  ])
  if (!conv || !isWorkRoom(conv as WorkRoom)) return { ok: true, data: [] }
  const outside = await workPeopleOutside(admin, conv as WorkRoom, (rows ?? []).map(r => r.employee_id as string))
  const allowed = new Set(await recipientsPastUnitLines(admin, conversationId, outside.map(p => p.employeeId)))
  return { ok: true, data: outside.filter(p => allowed.has(p.employeeId) && p.employeeId !== auth.me.employeeId) }
}

/**
 * Everyone the @ list offers in a room, for the small discussion panel on a
 * task / request / plan page: the members (not me), then the work's people
 * not in it yet. CQIDs only — the panel shows people by CQID.
 */
export async function listMentionPeople(conversationId: string): Promise<Result<{ employeeId: string; cqid: string }[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const { data: rows } = await admin
    .from('conversation_members')
    .select('employee_id, employee:employee_id(cqid)')
    .eq('conversation_id', conversationId)
  const members = (rows ?? []).map(r => {
    const emp = Array.isArray(r.employee) ? r.employee[0] : r.employee
    return { employeeId: r.employee_id as string, cqid: (emp as { cqid?: string } | null)?.cqid ?? '' }
  })
  const extra = await listWorkMentionPeople(conversationId)
  const people = [...members.filter(m => m.cqid && m.employeeId !== auth.me.employeeId), ...(extra.ok ? extra.data : [])]
  return { ok: true, data: people.filter((p, i) => people.findIndex(x => x.employeeId === p.employeeId) === i) }
}

// ── Conversations ─────────────────────────────────────────────────────────────

/** All conversations for the sidebar: memberships + joinable public channels. */
/** Ids a hundred at a time: a request carries its ids in its address, and an address has a length limit. */
function idChunks(ids: string[], size = 100): string[][] {
  const out: string[][] = []
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size))
  return out
}

export async function listConversations(): Promise<Result<ChatConversation[]>> {
  return listConversationView('active')
}

export async function listArchivedConversations(): Promise<Result<ChatConversation[]>> {
  return listConversationView('archived')
}

export async function listDeletedConversations(): Promise<Result<ChatConversation[]>> {
  return listConversationView('deleted')
}

async function listConversationView(view: ConversationState): Promise<Result<ChatConversation[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const canModerate = me.isAdmin || hasPermission(me, 'chat.moderate')
  // Needed further down and independent of everything before it, so it is
  // asked for now and travels alongside the membership query.
  const rulesReady = loadChatAccessRules(admin).catch(() => [] as Awaited<ReturnType<typeof loadChatAccessRules>>)
  // So are my per-chat names and archive markers, and whether any unit line
  // exists: all three are asked for now and collected below, instead of each
  // waiting for the one before it.
  const personalReady = admin.from('chat_conversation_preferences')
    .select('conversation_id, custom_name, archived_at, deleted_at, manually_unread, cleared_at').eq('employee_id', me.employeeId)
  const unitLinesReady = anyUnitLines(admin).catch(() => false)

  // Memberships: per-conversation last_read_at, role, and the DM hide marker.
  //
  // EGRESS: hidden_at used to be fetched in a SECOND request, so that a pre-026
  // database — where the column doesn't exist — still returned the other
  // columns rather than failing the whole select. That guard cost an extra
  // round-trip on every sidebar refresh, forever, on a schema that has had the
  // column since migration 026. Ask for all four columns up front and only pay
  // for the second request if the column really is missing.
  type MembershipRow = {
    conversation_id: string; last_read_at: string; role: string; hidden_at?: string | null
    pinned_at?: string | null; notify_level?: string | null
  }
  let memberships: MembershipRow[] = []
  // Per-member hide (DM "delete"). Missing column pre-026 → nothing hidden.
  const hiddenByConv = new Map<string, string>()
  {
    let withHidden = await admin
      .from('conversation_members')
      .select('conversation_id, last_read_at, role, hidden_at, notify_level, pinned_at')
      .eq('employee_id', me.employeeId)
    // pinned_at arrives with the chat upgrade migration — without it, fall back.
    if (withHidden.error) {
      withHidden = await admin
        .from('conversation_members')
        .select('conversation_id, last_read_at, role, hidden_at, notify_level')
        .eq('employee_id', me.employeeId) as typeof withHidden
    }
    if (!withHidden.error) {
      memberships = (withHidden.data ?? []) as MembershipRow[]
      for (const m of memberships) {
        if (m.hidden_at) hiddenByConv.set(m.conversation_id, m.hidden_at)
      }
    } else {
      const base = await admin
        .from('conversation_members')
        .select('conversation_id, last_read_at, role')
        .eq('employee_id', me.employeeId)
      if (base.error) {
        // Table missing → migration 015 not applied
        return { ok: false, error: 'Chat is not set up yet — apply migration 015_chat_module.sql.' }
      }
      memberships = (base.data ?? []) as MembershipRow[]
    }
  }
  const lastReadByConv = new Map(memberships.map(m => [m.conversation_id, m.last_read_at]))
  const myRoleByConv = new Map(memberships.map(m => [m.conversation_id, m.role as ChatMember['role']]))
  const prefsByConv = new Map(memberships.map(m => [m.conversation_id, {
    pinned: !!m.pinned_at,
    notifyLevel: (['all', 'mentions', 'none'].includes(m.notify_level ?? '') ? m.notify_level : 'all') as ChatConversation['notifyLevel'],
  }]))

  // Anything scheduled whose time has come goes out now, after this response.
  // Not in a preview: looking must never send anyone's message.
  if (!me.isViewAs) after(() => Promise.all([deliverDueScheduled(admin), deliverDueReminders(admin), deliverDueWorkspaceReminders(admin)]).then(() => undefined, () => undefined))
  const memberIds = [...lastReadByConv.keys()]
  const { data: personalRows, error: personalError } = await personalReady
  if (personalError && !isManagementSchemaMissing(personalError)) return { ok: false, error: personalError.message }
  const personalByConv = new Map((personalRows ?? []).map(p => [p.conversation_id as string, p]))

  // My conversations + public channels I could join.
  //
  // My conversations are asked for a hundred ids at a time, side by side.
  // They used to go in ONE request with every id in its address — and every
  // task, request and plan that is discussed adds a conversation, so the
  // address grew without limit: at a few hundred chats it is longer than a
  // web address may be, the request is refused, and the whole chat list
  // fails to load. Split like this the list has no such ceiling.
  //
  // select('*') tolerates an older database while the lifecycle migration is
  // being deployed. Only the explicitly mapped fields below leave the server.
  const CONV_COLUMNS = '*, members:conversation_members(employee_id, role, employee:employee_id(id, cqid, avatar_url))'
  const convsReady = Promise.all([
    // Public channels I am not in are listed only for admins and moderators:
    // everyone else joins a channel only when someone adds them.
    ...(canModerate ? [admin.from('conversations').select(CONV_COLUMNS).eq('type', 'channel').eq('is_private', false)] : []),
    ...idChunks(memberIds).map(chunk => admin.from('conversations').select(CONV_COLUMNS).in('id', chunk)),
  ]).then(parts => {
    const failed = parts.find(part => part.error)
    if (failed) return { data: null, error: failed.error }
    const seen = new Set<string>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any[] = []
    for (const part of parts) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const row of (part.data ?? []) as any[]) {
        if (!seen.has(row.id)) { seen.add(row.id); data.push(row) }
      }
    }
    return { data, error: null }
  })

  // The admin's rules: hide department channels that are not mine, and mark
  // direct chats the rules have closed. Loaded only when there is something
  // to decide. When a rule or a unit line already says it will be needed, it
  // is loaded WHILE the conversations are read rather than after them.
  const [rules, hasUnitLines] = await Promise.all([rulesReady, unitLinesReady])
  const accessEarly = rules.length || hasUnitLines ? loadChatAccess(admin, me, rules) : null
  accessEarly?.catch(() => undefined) // reported below, when it is awaited
  const convRes = await convsReady
  const { error: convErr } = convRes
  if (convErr) return { ok: false, error: convErr.message }

  let access: ChatAccessContext | null = null
  {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyDeptChannel = (convRes.data ?? []).some((c: any) => c.department_id)
    if (accessEarly) access = await accessEarly
    else if (anyDeptChannel) access = await loadChatAccess(admin, me, rules)
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const convs = ((convRes.data ?? []) as any[]).filter(c => {
    if (!lastReadByConv.has(c.id) && access && !canSeeDepartmentChannel(access, me.employeeId, c.department_id ?? null)) return false
    const personal = personalByConv.get(c.id)
    return conversationState(c.archived_at ?? personal?.archived_at, c.deleted_at ?? personal?.deleted_at) === view
  })

  // Last message + unread count per conversation (bounded parallel queries —
  // fine at team scale; swap for an RPC when conversations grow past ~50).
  // Entity rooms created before client_id was stamped (or before migration 026
  // backfilled it) would never nest under their client. Resolve them from the
  // linked record here and persist the answer, so the repair happens once
  // rather than on every sidebar refresh.
  const clientIdByConv = new Map<string, string>()
  // Runs beside the summaries below, not before them. The link columns come
  // with the conversations themselves (select('*')), so the rooms are no
  // longer read a second time to find them; a room whose record has no client
  // can never be repaired, and used to cost two extra trips on every refresh.
  const orphansReady = (async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const orphans = ((convs ?? []) as any[]).filter(c =>
      ENTITY_CONV_TYPES.includes(c.type) && c.type !== 'client' && !c.client_id)
    if (!orphans.length) return
    const byType: Record<string, { col: string; table: string; ids: string[] }> = {
      task:    { col: 'task_id',    table: 'tasks',            ids: [] },
      request: { col: 'request_id', table: 'task_requests',    ids: [] },
      project: { col: 'project_id', table: 'ad_projects',      ids: [] },
      plan:    { col: 'plan_id',    table: 'social_calendars', ids: [] },
    }
    const convByEntity = new Map<string, string>()
    for (const c of orphans) {
      const cfg = byType[c.type]
      const entityId = cfg && c[cfg.col]
      if (!cfg || !entityId) continue
      cfg.ids.push(entityId)
      convByEntity.set(`${c.type}:${entityId}`, c.id)
    }
    await Promise.all(Object.entries(byType).map(async ([type, cfg]) => {
      if (!cfg.ids.length) return
      const parts = await Promise.all(idChunks(cfg.ids).map(chunk => admin.from(cfg.table).select('id, client_id').in('id', chunk)))
      for (const { data } of parts) {
        for (const row of (data ?? []) as { id: string; client_id: string | null }[]) {
          const convId = convByEntity.get(`${type}:${row.id}`)
          if (convId && row.client_id) clientIdByConv.set(convId, row.client_id)
        }
      }
    }))
    // Persist (best-effort — the sidebar already has its answer in memory).
    if (!me.isViewAs) {
      for (const [convId, clientId] of clientIdByConv) {
        void admin.from('conversations').update({ client_id: clientId }).eq('id', convId).then(undefined, () => {})
      }
    }
  })().catch(() => undefined)

  // Client names for the sidebar's per-client grouping headers.
  // Asked for now, awaited after the summaries: the two do not depend on each other.
  const clientNames = new Map<string, string>()
  const clientLogos = new Map<string, string>()
  const clientNamesReady = (async () => {
    await orphansReady
    const ids = [...new Set([
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ...(convs ?? []).map((c: any) => c.client_id as string | null),
      ...clientIdByConv.values(),
    ].filter(Boolean) as string[])]
    const [parts, cards] = await Promise.all([
      Promise.all(idChunks(ids).map(chunk => admin.from('clients').select('id, name').in('id', chunk))),
      // The logo the client card holds ("Logo for designs") doubles as the room's picture.
      Promise.all(idChunks(ids).map(chunk => admin.from('prompt_client_cards').select('client_id, card').in('client_id', chunk))),
    ])
    for (const { data } of parts) {
      for (const c of (data ?? []) as { id: string; name: string | null }[]) {
        clientNames.set(c.id, c.name ?? 'Client')
      }
    }
    for (const { data } of cards) {
      for (const row of (data ?? []) as { client_id: string; card: unknown }[]) {
        const logo = row.card && typeof row.card === 'object' ? (row.card as { logo?: unknown }).logo : null
        if (typeof logo === 'string' && /^https?:\/\//i.test(logo.trim())) clientLogos.set(row.client_id, logo.trim())
      }
    }
  })().catch(() => undefined)

  // Department and brand of each room, for "By department" / "By brand" in
  // the list. Only for admins and people who look after departments (org
  // settings or all-scope reach); everyone else gets nothing here.
  // A client's department is the one set on the client, else the category of
  // the service most of its tasks are for; its brand is that department's
  // brand, else that service's brand, else the default brand. A department
  // channel uses its own department.
  const orgByConv = new Map<string, { department: string | null; brand: string | null }>()
  const orgReady = (async () => {
    if (!canGroupChatsByOrg(me)) return
    await orphansReady
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = (convs ?? []) as any[]
    const clientOf = (c: { id: string; client_id: string | null }) => c.client_id ?? clientIdByConv.get(c.id) ?? null
    const clientIds = [...new Set(rows.map(clientOf).filter(Boolean) as string[])]
    const [{ data: cats }, { data: brands }, clientParts, taskParts] = await Promise.all([
      admin.from('service_categories').select('id, name, brand_id'),
      admin.from('brands').select('id, name, is_default'),
      Promise.all(idChunks(clientIds).map(chunk => admin.from('clients').select('id, department_id').in('id', chunk))),
      Promise.all(idChunks(clientIds).map(chunk => admin.from('tasks').select('client_id, service:service_id(category_id, brand_id)')
        .in('client_id', chunk).not('service_id', 'is', null).order('created_at', { ascending: false }).limit(2000))),
    ])
    const catById = new Map(((cats ?? []) as { id: string; name: string; brand_id: string | null }[]).map(c => [c.id, c]))
    const brandRows = (brands ?? []) as { id: string; name: string; is_default: boolean | null }[]
    const brandName = new Map(brandRows.map(b => [b.id, b.name]))
    const defaultBrand = brandRows.find(b => b.is_default)?.name ?? null
    const clientDept = new Map<string, string | null>()
    for (const { data } of clientParts) for (const c of (data ?? []) as { id: string; department_id: string | null }[]) clientDept.set(c.id, c.department_id)
    // The service most used for each client: category and brand.
    const counts = new Map<string, Map<string, number>>()
    for (const { data } of taskParts) {
      for (const t of (data ?? []) as unknown as { client_id: string; service: { category_id: string | null; brand_id: string | null } | null }[]) {
        if (!t.service) continue
        const key = `${t.service.category_id ?? ''}|${t.service.brand_id ?? ''}`
        const m = counts.get(t.client_id) ?? new Map<string, number>()
        m.set(key, (m.get(key) ?? 0) + 1); counts.set(t.client_id, m)
      }
    }
    const topService = (clientId: string) => {
      const m = counts.get(clientId)
      if (!m) return { category: null, brand: null }
      const [key] = [...m.entries()].sort((a, b) => b[1] - a[1])[0]
      const [category, brand] = key.split('|')
      return { category: category || null, brand: brand || null }
    }
    const resolve = (categoryId: string | null, serviceBrand: string | null) => {
      const cat = categoryId ? catById.get(categoryId) : undefined
      const brandId = cat?.brand_id ?? serviceBrand
      return { department: cat?.name ?? null, brand: (brandId ? brandName.get(brandId) : null) ?? defaultBrand }
    }
    for (const c of rows) {
      if (c.type === 'dm') continue
      const clientId = clientOf(c)
      if (clientId) {
        const top = topService(clientId)
        orgByConv.set(c.id, resolve(clientDept.get(clientId) ?? top.category, top.brand))
      } else if (c.department_id) {
        orgByConv.set(c.id, resolve(c.department_id as string, null))
      }
    }
  })().catch(() => undefined)

  // Work threads whose task or request is finished (done, delivered,
  // cancelled, archived). The phone list files them under their client's
  // "Closed" fold instead of beside the live ones.
  const closedConvs = new Set<string>()
  const closedReady = (async () => {
    const lookups: { type: string; col: string; table: string; closed: string[] }[] = [
      { type: 'request', col: 'request_id', table: 'task_requests', closed: [...WORK_CLOSED.request] },
      { type: 'task', col: 'task_id', table: 'tasks', closed: [...WORK_CLOSED.task] },
    ]
    await Promise.all(lookups.map(async ({ type, col, table, closed }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rooms = ((convs ?? []) as any[]).filter(c => c.type === type && c[col])
      if (!rooms.length) return
      const convByEntity = new Map<string, string>(rooms.map(c => [c[col] as string, c.id as string]))
      const parts = await Promise.all(idChunks([...convByEntity.keys()]).map(chunk =>
        admin.from(table).select('id').in('id', chunk).in('status', closed)))
      for (const { data } of parts) for (const row of (data ?? []) as { id: string }[]) {
        const convId = convByEntity.get(row.id)
        if (convId) closedConvs.add(convId)
      }
    }))
  })().catch(() => undefined)

  // Chats where an urgent message is waiting, unread — they lead the list.
  const urgentConvs = new Set<string>()
  const urgentReady = (async () => {
    const mine = (convs ?? []).map((c: { id: string }) => c.id).filter((id: string) => lastReadByConv.has(id))
    if (!mine.length) return
    const parts = await Promise.all(idChunks(mine).map(chunk => admin.from('messages')
      .select('conversation_id, created_at')
      .in('conversation_id', chunk)
      .eq('metadata->>urgent', 'true')
      .neq('sender_id', me.employeeId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(200)))
    for (const { data } of parts) {
      for (const r of (data ?? []) as { conversation_id: string; created_at: string }[]) {
        if (r.created_at > (lastReadByConv.get(r.conversation_id) ?? '')) urgentConvs.add(r.conversation_id)
      }
    }
  })().catch(() => undefined)

  // Unread messages that @mention me, per chat — the @ badge. Same shape and
  // cost as the urgent query above: only my rooms, newest 200 per chunk.
  const mentionCounts = new Map<string, number>()
  const mentionsReady = (async () => {
    const mine = (convs ?? []).map((c: { id: string }) => c.id).filter((id: string) => lastReadByConv.has(id))
    if (!mine.length) return
    const parts = await Promise.all(idChunks(mine).map(chunk => admin.from('messages')
      .select('conversation_id, created_at')
      .in('conversation_id', chunk)
      .contains('metadata', { mentions: [me.employeeId] })
      .neq('sender_id', me.employeeId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(200)))
    for (const { data } of parts) {
      for (const r of (data ?? []) as { conversation_id: string; created_at: string }[]) {
        if (r.created_at > (lastReadByConv.get(r.conversation_id) ?? '')) mentionCounts.set(r.conversation_id, (mentionCounts.get(r.conversation_id) ?? 0) + 1)
      }
    }
  })().catch(() => undefined)

  // Last message + unread count for every conversation, in ONE round-trip.
  //
  // EGRESS: this used to be two PostgREST requests per conversation — a GET for
  // the last message and a HEAD for the unread count. At ~30 rooms that is ~60
  // requests every time the sidebar refreshes, and it refreshes on a 90s timer
  // on the chat page, a 5-minute timer app-wide (FloatingCommsWidget is mounted
  // in the dashboard layout, so it runs on every page), and on realtime events.
  // It was the project's single largest source of Supabase traffic — 16,203
  // requests to /rest/v1/messages in one day against six users — and it pushed
  // the org past the Free plan's 5 GB monthly egress. See migration
  // 20260826120000_chat_sidebar_summary_rpc.sql.
  type ConvSummary = {
    body: string | null; kind: string | null; deletedAt: string | null; createdAt: string | null
    senderName: string | null; senderCqid: string | null; unread: number
  }
  const summaries = new Map<string, ConvSummary>()
  {
    const convIds = (convs ?? []).map((c: { id: string }) => c.id)
    if (convIds.length) {
      const { data: rows, error: rpcErr } = await admin.rpc('chat_sidebar_summary', {
        p_employee_id: me.employeeId,
        p_conversation_ids: convIds,
      })
      if (!rpcErr) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const r of (rows ?? []) as any[]) {
          summaries.set(r.conversation_id as string, {
            body: r.last_body ?? null,
            kind: r.last_kind ?? null,
            deletedAt: r.last_deleted_at ?? null,
            createdAt: r.last_created_at ?? null,
            senderName: null,
            senderCqid: r.last_sender_cqid ?? null,
            unread: (r.unread_count as number | null) ?? 0,
          })
        }
      } else {
        // RPC absent → this database hasn't run the migration yet. Fall back to
        // the old per-conversation queries so chat keeps working (just as
        // expensively as before) rather than rendering an empty sidebar.
        await Promise.all(convIds.map(async (id: string) => {
          const isMember = lastReadByConv.has(id)
          const [lastRes, unreadRes] = await Promise.all([
            admin.from('messages')
              // cqid is REQUIRED here, not just name — the client's displayEmployee()
              // falls back to showing the raw name whenever cqid is empty, so
              // dropping cqid from this select silently leaked real names into every
              // DM's last-message preview regardless of the reveal-names toggle.
              .select('body, kind, deleted_at, created_at, sender:sender_id(cqid)')
              .eq('conversation_id', id)
              .is('parent_id', null)
              .order('created_at', { ascending: false })
              .limit(1).maybeSingle(),
            isMember
              ? admin.from('messages')
                  .select('id', { count: 'exact', head: true })
                  .eq('conversation_id', id)
                  .gt('created_at', lastReadByConv.get(id) as string)
                  .neq('sender_id', me.employeeId)
                  .is('deleted_at', null)
                  // Thread replies are not shown in the room: they do not make it unread.
                  .is('parent_id', null)
              : Promise.resolve({ count: 0 }),
          ])
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const l: any = (lastRes as any)?.data ?? null
          const ls = l ? (Array.isArray(l.sender) ? l.sender[0] : l.sender) : null
          summaries.set(id, {
            body: l?.body ?? null,
            kind: l?.kind ?? null,
            deletedAt: l?.deleted_at ?? null,
            createdAt: l?.created_at ?? null,
            senderName: null,
            senderCqid: ls?.cqid ?? null,
            unread: ('count' in unreadRes ? unreadRes.count : 0) ?? 0,
          })
        }))
      }
    }
  }

  await Promise.all([clientNamesReady, urgentReady, mentionsReady, closedReady, orgReady])

  const results = (convs ?? []).map((c) => {
    const isMember = lastReadByConv.has(c.id)
    const summary = summaries.get(c.id) ?? null
    // A conversation with no messages still comes back from the RPC, as an
    // all-null row — treat that as "no last message", same as maybeSingle() did.
    // A chat I cleared shows no last message until someone writes again.
    const clearedAt = (personalByConv.get(c.id)?.cleared_at ?? null) as string | null
    const last = summary && summary.createdAt && !isCleared(summary.createdAt, clearedAt)
      ? { ...summary, createdAt: summary.createdAt }
      : null

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const members: ChatMember[] = ((c as any).members ?? []).map((m: any) => {
      const emp = Array.isArray(m.employee) ? m.employee[0] : m.employee
      return { employeeId: m.employee_id, role: m.role, name: '', cqid: emp?.cqid ?? '', avatarUrl: shownAvatar(emp?.avatar_url, process.env.NEXT_PUBLIC_SUPABASE_URL) }
    })

    // A DM is titled with the other person's CQID — never their name.
    const personal = personalByConv.get(c.id)
    const customName = c.type === 'dm' ? personal?.custom_name ?? null : null
    let name = c.name
    if (c.type === 'dm') {
      const other = members.find(m => m.employeeId !== me.employeeId)
      name = customName || other?.cqid || 'Direct message'
    }

    // Entity rooms group under "Discussions" in the sidebar. 'plan' must be
    // listed here too — without it a plan room matches no sidebar group at all
    // and becomes unreachable from the chat page.
    const category = ENTITY_CONV_TYPES.includes(c.type)
      ? 'discussion'
      : (c.category ?? 'general')

    const myRole = myRoleByConv.get(c.id)
    const canManage = !personalError && !me.isViewAs && !(c.type === 'dm' && (c.archived_at || c.deleted_at)) && canManageConversation({
      type: c.type, isMember, role: myRole, isCreator: c.created_by === me.employeeId, canModerate,
    })
    const archivedAt = (c.archived_at ?? personal?.archived_at ?? null) as string | null
    const deletedAt = (c.deleted_at ?? personal?.deleted_at ?? null) as string | null

    return {
      id: c.id,
      type: c.type,
      name,
      topic: c.topic ?? null,
      isPrivate: c.is_private,
      isMember,
      unread: isMember ? Math.max(personal?.manually_unread ? 1 : 0, summary?.unread ?? 0) : 0,
      manuallyUnread: !!personal?.manually_unread,
      recordHref: isMember && c.type === 'task' && c.task_id ? `/dashboard/tasks?task=${c.task_id}`
        : isMember && c.type === 'request' && c.request_id ? `/dashboard/requests?focus=${c.request_id}`
        : isMember && c.type === 'plan' && c.plan_id ? `/dashboard/social-calendar?calendar=${c.plan_id}`
        : undefined,
      category,
      clientId: (c.client_id as string | null) ?? clientIdByConv.get(c.id) ?? null,
      workClosed: closedConvs.has(c.id),
      departmentName: orgByConv.get(c.id)?.department ?? null,
      brandName: orgByConv.get(c.id)?.brand ?? null,
      clientName: clientNames.get(((c.client_id as string | null) ?? clientIdByConv.get(c.id)) ?? '') ?? null,
      clientLogoUrl: (roomPictureOwner(c.picture_url, process.env.NEXT_PUBLIC_SUPABASE_URL) === c.id ? c.picture_url as string : null) ?? roomAvatar(c.id) ?? clientAvatar((c.client_id as string | null) ?? clientIdByConv.get(c.id)) ?? clientLogos.get(((c.client_id as string | null) ?? clientIdByConv.get(c.id)) ?? '') ?? null,
      lastMessage: last ? {
        body: last.deletedAt ? 'Message deleted' : (last.kind === 'text' ? (last.body ?? '') : `[${last.kind}]`),
        senderName: last.senderName,
        senderCqid: last.senderCqid,
        createdAt: last.createdAt,
      } : null,
      members,
      canDelete: canManage && !deletedAt,
      canRename: canManage && !deletedAt,
      canArchive: canManage && !archivedAt && !deletedAt,
      // A room archived for me alone (finished work does that by itself) is mine to bring back.
      canRestore: (canManage && !!(archivedAt || deletedAt))
        || (!personalError && !me.isViewAs && isMember && !c.archived_at && !c.deleted_at && !!personal?.archived_at && !personal?.deleted_at),
      archivedAt, deletedAt, customName,
      pinned: prefsByConv.get(c.id)?.pinned ?? false,
      notifyLevel: prefsByConv.get(c.id)?.notifyLevel ?? 'all',
      urgentUnread: isMember && urgentConvs.has(c.id) && (summary?.unread ?? 0) > 0,
      mentionUnread: isMember && (summary?.unread ?? 0) > 0 ? Math.min(mentionCounts.get(c.id) ?? 0, summary?.unread ?? 0) : 0,
      lastReadAt: lastReadByConv.get(c.id) ?? null,
      clearedAt,
      departmentId: (c.department_id as string | null) ?? null,
      blocked: (() => {
        if (c.type !== 'dm' || !access) return false
        const other = members.find(m => m.employeeId !== me.employeeId)
        return !!other && !canChat(access, me.employeeId, other.employeeId)
      })(),
      posting: c.posting === 'admins' ? 'admins' : 'all',
      canPost: !archivedAt && !deletedAt && (c.posting !== 'admins' || canModerate || myRole === 'owner' || myRole === 'moderator'),
      keepOriginals: c.keep_originals === true,
      pictureUrl: roomPictureOwner(c.picture_url, process.env.NEXT_PUBLIC_SUPABASE_URL) === c.id ? c.picture_url as string : null,
    } satisfies ChatConversation
  })

  // Drop conversations this member hid, unless something was said since —
  // a new message brings a hidden DM back, exactly like every messenger.
  // A business-unit team member never sees one across their unit line.
  const unitView = access && isUnitMember(access, me.employeeId) ? access : null
  const visible = results.filter(c => {
    if (unitView && blockedByUnitLine(unitView, me.employeeId, {
      departmentId: c.departmentId, posting: c.posting, memberIds: c.members.map(m => m.employeeId),
    })) return false
    const hiddenAt = hiddenByConv.get(c.id)
    if (view !== 'active' || !hiddenAt) return true
    return !!c.lastMessage && c.lastMessage.createdAt > hiddenAt
  })

  // Sort: a waiting urgent message first, then most recent activity
  visible.sort((a, b) => {
    const at = a.lastMessage?.createdAt ?? '', bt = b.lastMessage?.createdAt ?? ''
    if (view !== 'active') return (b.deletedAt ?? b.archivedAt ?? '').localeCompare(a.deletedAt ?? a.archivedAt ?? '')
    return Number(b.urgentUnread) - Number(a.urgentUnread) || bt.localeCompare(at)
  })
  return { ok: true, data: visible }
}

/** "Own work only" people talk only in the chats they are added to. */
const ownWorkOnly = (me: NonNullable<Parameters<typeof hasPermission>[0]>) => !me.isAdmin && hasPermission(me, 'scope.own_work_only')
const OWN_WORK_ONLY_REFUSAL = 'You can chat only in the chats you have been added to.'

/** Create a channel or group. Creator becomes owner. */
export async function createChannel(input: {
  name: string
  topic?: string
  isPrivate?: boolean
  memberIds?: string[]
  type?: 'channel' | 'group'
  /** Sidebar group: general (default) | internal (an official private room for a topic) | department | client */
  category?: 'general' | 'internal' | 'department' | 'client'
  /** For client channels: links the conversation to the CRM client */
  clientId?: string | null
  /** For department channels: only that department's people see and join it */
  departmentId?: string | null
  /** 'admins' makes it an announcement channel (admins and chat moderators only may create one) */
  posting?: 'all' | 'admins'
}): Promise<Result<{ id: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  if (ownWorkOnly(me)) return { ok: false, error: OWN_WORK_ONLY_REFUSAL }
  if (!hasPermission(me, 'chat.create_channels')) {
    return { ok: false, error: 'You do not have permission to create channels.' }
  }
  // One standard form for every room name: "design-team" is saved as "Design Team".
  const name = standardRoomName(input.name)
  if (!name) return { ok: false, error: 'Channel name is required.' }

  const admin = createAdminClient()
  const insertRow: Record<string, unknown> = {
    type: input.type ?? 'channel',
    name,
    topic: (input.topic || '').trim() || null,
    is_private: input.category === 'internal' || (input.isPrivate ?? false),
    created_by: me.employeeId,
    category: input.category ?? 'general',
    client_id: input.clientId ?? null,
  }
  if (input.departmentId) insertRow.department_id = input.departmentId
  if (input.posting === 'admins') {
    if (!me.isAdmin && !hasPermission(me, 'chat.moderate')) {
      return { ok: false, error: 'Only an admin can create an announcement channel.' }
    }
    insertRow.posting = 'admins'
  }
  // You can only bring in people you are allowed to chat with.
  let invitees = (input.memberIds ?? []).filter(id => id !== me.employeeId)
  if (invitees.length) {
    const access = await loadChatAccess(admin, me)
    invitees = invitees.filter(id => canChat(access, me.employeeId, id))
  }
  // One live group per client: asking for a second one opens the first, with
  // the people picked here added to it. (An archived or deleted group does not
  // count, so a client can be given a fresh group after the old one is closed.)
  const isClientGroup = insertRow.type === 'channel' && insertRow.category === 'client' && !!input.clientId
  const joinClientGroup = async (): Promise<Result<{ id: string }> | null> => {
    const { data: live } = await admin.from('conversations').select('id, is_private')
      .eq('type', 'channel').eq('category', 'client').eq('client_id', input.clientId!)
      .is('archived_at', null).is('deleted_at', null)
      .order('created_at', { ascending: true }).limit(1).maybeSingle()
    if (!live) return null
    if (live.is_private) {
      const { data: mine } = await admin.from('conversation_members').select('employee_id')
        .eq('conversation_id', live.id).eq('employee_id', me.employeeId).maybeSingle()
      if (!mine) return { ok: false, error: 'This client already has a private group. Ask its owner to add you.' }
    }
    const { error } = await admin.from('conversation_members').upsert(
      [me.employeeId, ...invitees].map(id => ({ conversation_id: live.id, employee_id: id, role: 'member' })),
      { onConflict: 'conversation_id,employee_id', ignoreDuplicates: true },
    )
    if (error) return { ok: false, error: error.message }
    return { ok: true, data: { id: live.id as string } }
  }
  if (isClientGroup) {
    const joined = await joinClientGroup()
    if (joined) return joined
  }
  let res = await admin.from('conversations').insert(insertRow).select('id').single()
  // Migration 019 not applied → retry without the new column
  if (res.error && /category/.test(res.error.message)) {
    delete insertRow.category
    res = await admin.from('conversations').insert(insertRow).select('id').single()
  }
  // Unique-index race: someone made this client's group between the lookup and the insert.
  if (res.error?.code === '23505' && isClientGroup) {
    const joined = await joinClientGroup()
    if (joined) return joined
  }
  if (res.error || !res.data) return { ok: false, error: res.error?.message ?? 'Insert failed' }
  const convId = res.data.id as string

  const memberRows = [
    { conversation_id: convId, employee_id: me.employeeId, role: 'owner' },
    ...invitees.map(id => ({ conversation_id: convId, employee_id: id, role: 'member' })),
  ]
  const { error: memErr } = await admin.from('conversation_members').insert(memberRows)
  if (memErr) return { ok: false, error: memErr.message }

  void logActivity({
    actorId: me.employeeId, entityType: 'message', entityId: convId,
    action: 'created', category: 'chat', conversationId: convId,
    detail: { label: `#${name}` },
  })
  return { ok: true, data: { id: convId } }
}

/** Open (or create) the 1:1 DM with another employee. */
export async function getOrCreateDm(otherEmployeeId: string): Promise<Result<{ id: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  if (ownWorkOnly(me)) return { ok: false, error: OWN_WORK_ONLY_REFUSAL }
  if (!otherEmployeeId || otherEmployeeId === me.employeeId) {
    return { ok: false, error: 'Pick another person to message.' }
  }
  const admin = createAdminClient()
  // My memberships are read while the access check runs; used only once that check has passed.
  const [access, { data: myDms }] = await Promise.all([
    loadChatAccess(admin, me),
    membershipsOf(admin, me.employeeId),
  ])
  if (!canChat(access, me.employeeId, otherEmployeeId)) {
    return { ok: false, error: 'Direct chat with this person is not open to you.' }
  }
  return findOrCreateDm(admin, me.employeeId, otherEmployeeId, myDms)
}

/** Join a public channel. */
const SELF_JOIN_REFUSAL = 'Ask an admin or someone in this chat to add you.'

export async function joinChannel(conversationId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  // Nobody adds themselves to a channel: an admin or a moderator adds them.
  if (!me.isAdmin && !hasPermission(me, 'chat.moderate')) {
    return { ok: false, error: SELF_JOIN_REFUSAL }
  }
  const admin = createAdminClient()

  const { data: conv } = await admin
    .from('conversations')
    .select('*')
    .eq('id', conversationId).maybeSingle()
  if (!conv) return { ok: false, error: 'Conversation not found.' }
  if (conv.archived_at || conv.deleted_at) return { ok: false, error: 'Restore this channel before joining it.' }
  if (conv.type !== 'channel' || conv.is_private) {
    return { ok: false, error: 'This conversation is invite-only.' }
  }
  if (conv.department_id) {
    const access = await loadChatAccess(admin, me)
    if (!canSeeDepartmentChannel(access, me.employeeId, conv.department_id as string)) {
      return { ok: false, error: 'This channel belongs to another department.' }
    }
  }
  // A unit's team cannot join a channel that holds people outside their unit.
  if ((await blockedConversationIds(admin, me.employeeId, [conversationId])).size) {
    return { ok: false, error: 'This channel includes people outside your unit.' }
  }
  const { error } = await admin.from('conversation_members')
    .upsert({ conversation_id: conversationId, employee_id: me.employeeId, role: 'member' },
            { onConflict: 'conversation_id,employee_id' })
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

/** Employees available for DMs / channel invites (active only, minimal fields).
 *
 *  Scoped to colleagues the viewer shares services with — so a designer in one
 *  department cannot start a DM with, or even see, someone in another.
 *
 *  NOTE, recorded because it is a real cost: this restricts who a person can
 *  START a conversation with. Existing conversations are unaffected, and
 *  managers (mode 'all') still see everyone, but a designer can no longer
 *  reach another department directly from chat. That was a deliberate choice,
 *  taken with the trade-off understood. */
export async function listChatEmployees(): Promise<Result<{ id: string; name: string; cqid: string }[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('employees')
    .select('id, cqid, is_archived')
    .or('is_archived.is.null,is_archived.eq.false')
    .order('cqid')
  if (error) return { ok: false, error: error.message }

  // The admin's rules decide who you can reach; with no rule for you it is
  // the people you share work with, as before.
  const access = await loadChatAccess(admin, auth.me)
  return {
    ok: true,
    data: reachable(access, auth.me.employeeId, data ?? [])
      .map(e => ({ id: e.id, name: '', cqid: e.cqid ?? '' })),
  }
}

// ── Messages ──────────────────────────────────────────────────────────────────

export async function getMessages(
  conversationId: string,
  cursor?: string | null,
  /** Opening the chat (not paging back): also returns what I starred here, and
   *  marks the chat read once the reply has gone — one request where the
   *  browser used to make three, each waiting for the one before. */
  opts?: { opening?: boolean },
): Promise<Result<{ messages: ChatMessage[]; nextCursor: string | null; starredIds?: string[]; syncAt?: string }>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  // This page is complete up to the moment it was asked for: the chat's sync
  // position on the device starts here (lib/chat/sync-position).
  const syncAt = new Date().toISOString()

  const admin = createAdminClient()
  let q = admin
    .from('messages')
    .select('id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at, sender:sender_id(cqid)')
    .eq('conversation_id', conversationId)
    .is('parent_id', null) // thread replies load via getThread
    .order('created_at', { ascending: false })
    .limit(MESSAGE_PAGE + 1)
  if (cursor) q = q.lt('created_at', cursor)

  // The page is read while membership is being checked, and thrown away
  // unread if the check fails — nothing leaves the server before it passes.
  const [membership, { data, error }, stars, clearedAt] = await Promise.all([
    requireMembership(conversationId, me.employeeId),
    q,
    opts?.opening
      ? admin.from('message_stars').select('message_id').eq('employee_id', me.employeeId).eq('conversation_id', conversationId)
      : null,
    myClearedAt(admin, me.employeeId, conversationId),
  ])
  if (!membership.ok) return membership
  if (error) return { ok: false, error: error.message }

  // Cleared for me (Clear chat): nothing before that point, and nothing older to page back to.
  const all = data ?? []
  const rows = clearedAt ? all.filter(r => !isCleared(r.created_at as string, clearedAt)) : all
  const hasMore = rows.length > MESSAGE_PAGE && rows.length === all.length
  const page = hasMore ? rows.slice(0, MESSAGE_PAGE) : rows
  const enriched = await enrichMessages(admin, page.map(mapMessage), me.employeeId)
  // Looking in a preview must never mark anything read in someone's name.
  if (opts?.opening && !me.isViewAs) {
    after(() => writeRead(admin, me.employeeId, conversationId).then(() => undefined, () => undefined))
  }
  return {
    ok: true,
    data: {
      messages: enriched.reverse(), // oldest-first for rendering
      nextCursor: hasMore ? page[page.length - 1].created_at : null,
      ...(stars ? { starredIds: ((stars.data ?? []) as { message_id: string }[]).map(r => r.message_id) } : {}),
      ...(cursor ? {} : { syncAt }),
    },
  }
}

/**
 * A chat's newest page for the phone app's background service, which has no
 * sign-in of its own: the push carried a short-lived link for one person and
 * one chat (lib/push/fetch-link). Checked as the open app would be: the
 * person is active and still a member, "cleared for me" holds. Nothing is
 * marked read. `owner` says whose page it is, so the app files it under the
 * right person.
 */
export async function getMessagesByPushLink(query: string): Promise<Result<{ owner: string; conversationId: string; messages: ChatMessage[]; nextCursor: string | null; syncAt: string }>> {
  const key = fetchLinkKey()
  const link = key ? readFetchQuery(key, new URLSearchParams(query)) : null
  if (!link) return { ok: false, error: 'This link has run out.' }
  const { employeeId, conversationId } = link
  const syncAt = new Date().toISOString()
  const admin = createAdminClient()
  const [person, membership, { data, error }, clearedAt] = await Promise.all([
    admin.from('employees').select('is_active, is_archived').eq('id', employeeId).maybeSingle(),
    requireMembership(conversationId, employeeId),
    admin
      .from('messages')
      .select('id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at, sender:sender_id(cqid)')
      .eq('conversation_id', conversationId)
      .is('parent_id', null)
      .order('created_at', { ascending: false })
      .limit(MESSAGE_PAGE + 1),
    myClearedAt(admin, employeeId, conversationId),
  ])
  const p = person.data as { is_active?: boolean; is_archived?: boolean } | null
  if (!p || p.is_active === false || p.is_archived) return { ok: false, error: 'This link has run out.' }
  if (!membership.ok) return membership
  if (error) return { ok: false, error: error.message }
  const all = data ?? []
  const rows = clearedAt ? all.filter(r => !isCleared(r.created_at as string, clearedAt)) : all
  const hasMore = rows.length > MESSAGE_PAGE && rows.length === all.length
  const page = hasMore ? rows.slice(0, MESSAGE_PAGE) : rows
  const enriched = await enrichMessages(admin, page.map(mapMessage), employeeId)
  return {
    ok: true,
    data: {
      owner: employeeId,
      conversationId,
      messages: enriched.reverse(),
      nextCursor: hasMore ? page[page.length - 1].created_at : null,
      syncAt,
    },
  }
}

/**
 * What changed in a chat after its sync position: new messages, edits,
 * deletions, reactions and new thread replies (lib/chat/sync-position).
 * `more` says the change list was cut at CHANGES_LIMIT; the caller then reads
 * the newest page instead. Before migration 20261220100000 there is no
 * position to read from, and the answer says so (SYNC_UNAVAILABLE).
 */
export async function getChangesSince(
  conversationId: string,
  since: string,
): Promise<Result<{ messages: ChatMessage[]; syncAt: string; more: boolean }>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  if (Number.isNaN(Date.parse(since))) return { ok: false, error: 'Bad sync position.' }
  const startedAt = new Date().toISOString()

  const admin = createAdminClient()
  const [membership, { data, error }, clearedAt] = await Promise.all([
    requireMembership(conversationId, me.employeeId),
    admin
      .from('messages')
      .select('id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at, updated_at, sender:sender_id(cqid)')
      .eq('conversation_id', conversationId)
      .is('parent_id', null)
      .gt('updated_at', since)
      .order('updated_at', { ascending: true })
      .limit(CHANGES_LIMIT + 1),
    myClearedAt(admin, me.employeeId, conversationId),
  ])
  if (!membership.ok) return membership
  if (error) return { ok: false, error: /updated_at/.test(error.message) ? SYNC_UNAVAILABLE : error.message }

  const all = (data ?? []) as { created_at: string; updated_at: string }[]
  const more = all.length > CHANGES_LIMIT
  const rows = (more ? all.slice(0, CHANGES_LIMIT) : all)
    .filter(r => !clearedAt || !isCleared(r.created_at, clearedAt))
  const enriched = await enrichMessages(admin, rows.map(mapMessage), me.employeeId)
  enriched.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  return { ok: true, data: { messages: enriched, syncAt: startedAt, more } }
}

/**
 * The phone app's catch-up: everything that changed for me, in every chat,
 * after a position (lib/chat/change-feed). With no position it answers where
 * the list is now, and `reset`: read the chats afresh, then go on from there.
 *
 *  messages     changed messages, as they are now
 *  gone         messages to take off the phone (deleted for good, or cleared)
 *  resetChats   chats whose copy on the phone starts again (I joined, left or cleared)
 *  listChanged  the chat list itself changed (a name, a pin, a member …)
 *  waiting      something newer is about to be readable: ask again in a moment
 *
 * Before migration 20261222100000 the answer is SYNC_UNAVAILABLE.
 */
export async function getChatFeed(after: string | null): Promise<Result<{
  messages: ChatMessage[]; gone: string[]; resetChats: string[]; listChanged: boolean
  cursor: string; more: boolean; reset: boolean; waiting: boolean
}>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  if (after !== null && !isFeedCursor(after)) return { ok: false, error: 'Bad sync position.' }

  const admin = createAdminClient()
  const { data, error } = await admin.rpc('chat_feed', { p_employee: me.employeeId, p_after: after, p_limit: FEED_LIMIT })
  if (error) return { ok: false, error: isFeedMissing(error) ? SYNC_UNAVAILABLE : error.message }
  const page = data as FeedPage
  const chats = [...new Set(page.rows.map(r => r.c))]
  const plan = planFeed(page.rows, await blockedConversationIds(admin, me.employeeId, chats))
  const position = { cursor: page.cursor, more: page.more, reset: page.reset, waiting: page.waiting === true, resetChats: plan.resetChats, listChanged: plan.listChanged }
  if (!plan.messageIds.length) return { ok: true, data: { ...position, messages: [], gone: [] } }

  const [found, cleared] = await Promise.all([
    admin
      .from('messages')
      .select('id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at, sender:sender_id(cqid)')
      .in('id', plan.messageIds)
      // Only from the chats the list named: the list already checked I am in them.
      .in('conversation_id', chats)
      .is('parent_id', null),
    admin.from('chat_conversation_preferences').select('conversation_id, cleared_at')
      .eq('employee_id', me.employeeId).in('conversation_id', chats),
  ])
  // A failed read must not look like "deleted": the phone asks again from the same position.
  if (found.error) return { ok: false, error: found.error.message }
  if (cleared.error) return { ok: false, error: cleared.error.message }
  const clearedAt = new Map((cleared.data ?? []).map(p => [p.conversation_id as string, (p.cleared_at as string | null) ?? null]))
  const { rows, gone } = settleFeed(plan.messageIds, found.data ?? [], clearedAt)
  const messages = await enrichMessages(admin, rows.map(mapMessage), me.employeeId)
  messages.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  return { ok: true, data: { ...position, messages, gone } }
}

/** A thread: the parent message + all its replies (oldest-first). */
export async function getThread(parentId: string): Promise<Result<{ parent: ChatMessage; replies: ChatMessage[] }>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const cols = 'id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at, sender:sender_id(cqid)'

  // The parent and its replies are asked for together; the replies are only
  // used once the parent's conversation has passed the membership check.
  const [{ data: parentRow, error: pErr }, { data: replyRows, error: rErr }] = await Promise.all([
    admin.from('messages').select(cols).eq('id', parentId).maybeSingle(),
    admin.from('messages').select(cols).eq('parent_id', parentId).order('created_at', { ascending: true }).limit(200),
  ])
  if (pErr || !parentRow) return { ok: false, error: 'Message not found.' }

  const membership = await requireMembership(parentRow.conversation_id, auth.me.employeeId)
  if (!membership.ok) return membership
  if (rErr) return { ok: false, error: rErr.message }

  const [[parent], replies] = await Promise.all([
    enrichMessages(admin, [mapMessage(parentRow)], auth.me.employeeId),
    enrichMessages(admin, (replyRows ?? []).map(mapMessage), auth.me.employeeId),
  ])
  return { ok: true, data: { parent, replies } }
}

export async function sendMessage(
  conversationId: string,
  body: string,
  opts?: {
    parentId?: string | null; replyToId?: string | null; urgent?: boolean
    /** The id the sender's device gave this message. Sending it twice stores it once. */
    clientId?: string | null
    /** Send it on this person's behalf (lib/chat/send-as): they must have allowed me, and be in this chat. */
    asEmployeeId?: string | null
    /** The work this client chat is talking about (lib/chat/focus): the message is tagged and copied to it. */
    focusThreadId?: string | null
  },
): Promise<Result<ChatMessage>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  // `real` is the person signed in. `me` is whose message it is: the same
  // person, unless it is sent on someone's behalf (settled below).
  const real = auth.me
  let me: { employeeId: string; cqid: string } = real
  const asEmployeeId = opts?.asEmployeeId && opts.asEmployeeId !== real.employeeId ? opts.asEmployeeId : null
  if (asEmployeeId && (!isUuid(asEmployeeId) || opts?.parentId)) return { ok: false, error: 'A thread reply cannot be sent for someone else.' }
  // Sent for someone, the message always has an id before it is stored: its mark is written first.
  const clientId = opts?.clientId && isUuid(opts.clientId) ? opts.clientId.toLowerCase() : asEmployeeId ? crypto.randomUUID() : null
  const admin = createAdminClient()
  // None of these three depends on another, so they go together: the access
  // check (member, unit line, conversation open, may post), the thread's parent,
  // and the message being quoted.
  const [access, parentRes, replySnapshot] = await Promise.all([
    requirePostAccess(real, conversationId, !!opts?.parentId),
    opts?.parentId
      ? admin.from('messages').select('id, conversation_id, parent_id').eq('id', opts.parentId).maybeSingle()
      : null,
    opts?.replyToId ? buildReplySnapshot(admin, opts.replyToId, conversationId) : null,
  ])
  if (!access.ok) return access
  // Urgent reaches people even in a chat they muted, so only those who run the team may use it.
  const urgent = !!opts?.urgent && !opts?.parentId
  if (urgent && !real.isAdmin && !hasPermission(real, 'chat.moderate')) {
    return { ok: false, error: 'Only an admin can mark a message urgent.' }
  }
  if (asEmployeeId) {
    const as = await resolveSendAs(admin, real.employeeId, asEmployeeId, access.members, urgent)
    if (!as.ok) return as
    me = as.owner
  }

  const text = (body || '').trim()
  if (!text) return { ok: false, error: 'Message is empty.' }
  if (text.length > MESSAGE_MAX_CHARS) return { ok: false, error: `Message is too long (${MESSAGE_MAX_CHARS} chars max).` }

  // Threads: parent must exist in the SAME conversation and be a root message.
  let parentId: string | null = null
  if (opts?.parentId) {
    const parent = parentRes?.data as { id: string; conversation_id: string; parent_id: string | null } | null | undefined
    if (!parent || parent.conversation_id !== conversationId) {
      return { ok: false, error: 'Thread parent not found in this conversation.' }
    }
    parentId = parent.parent_id ?? parent.id // replying to a reply nests under the root
  }

  // Mentions: resolved against members server-side (can't ping non-members).
  // The member list came with the access check above.
  const members = access.members
  // A task / request / post room: the people the work belongs to can be
  // mentioned even before they have opened it; the mention brings them in.
  await bringInMentionedWorkPeople(admin, conversationId, access.conversation as WorkRoom, members, text)
  const mentionIds = await resolveMentions(admin, text, members, me.employeeId)

  // Quoted reply (WhatsApp-style): the original's snapshot goes into metadata.
  if (opts?.replyToId && !replySnapshot) return { ok: false, error: 'The message you are replying to is unavailable.' }

  const metadata: Record<string, unknown> = {}
  if (mentionIds.length) metadata.mentions = mentionIds
  if (replySnapshot) metadata.replyTo = replySnapshot
  if (urgent) metadata.urgent = true
  // The chat is on one piece of work (lib/chat/focus): this message is about it.
  const focused = opts?.focusThreadId && !parentId
    ? await focusForMessage(admin, access.conversation as FocusRoom, opts.focusThreadId, text) : null
  const focusMirrorId = focused ? crypto.randomUUID() : null
  if (focused) {
    metadata.focus = { ...focused.focus, mirrorId: focusMirrorId }
    // The words named another task: the room is told first, so the line sits above the message.
    if (focused.switched) await sayFocusStarted(admin, conversationId, me, focused.focus)
  }

  const MESSAGE_COLUMNS = 'id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at'
  // Who really sent it, written before the message: only the two of us can read it.
  let mark: SendAsMark | null = null
  if (asEmployeeId && clientId) {
    const marked = await markSendAs(admin, clientId, me.employeeId, real.employeeId)
    if (!marked.ok) return marked
    mark = marked.mark
  }
  const onBehalf: OnBehalf | undefined = mark ? { byId: real.employeeId, byCqid: real.cqid } : undefined
  const inserted = await admin
    .from('messages')
    .insert({
      // The sender's device chose the id, so the same send arriving twice (a
      // retry after an answer that never came back) is one message, not two.
      ...(clientId ? { id: clientId } : {}),
      conversation_id: conversationId,
      sender_id: me.employeeId,
      parent_id: parentId,
      body: text,
      kind: 'text',
      metadata,
    })
    .select(MESSAGE_COLUMNS)
    .single()
  if (inserted.error) {
    // 23505: that id is already stored. If it is this same message from this
    // same person, the first attempt got through — answer with it and stop,
    // without alerting anyone a second time.
    if (clientId && inserted.error.code === '23505') {
      const { data: existing } = await admin.from('messages').select(MESSAGE_COLUMNS).eq('id', clientId).maybeSingle()
      if (existing && existing.sender_id === me.employeeId && existing.conversation_id === conversationId
          && (!mark || sameSendAs(mark, existing.created_at as string))) {
        return { ok: true, data: { ...mapMessage(existing), senderName: null, senderCqid: me.cqid, ...(onBehalf ? { onBehalf } : {}) } }
      }
      await unmarkSendAs(admin, mark)
      return { ok: false, error: 'Message not sent. Try again.' }
    }
    await unmarkSendAs(admin, mark)
    return { ok: false, error: inserted.error.message }
  }
  const data = inserted.data
  if (!data) { await unmarkSendAs(admin, mark); return { ok: false, error: 'Message not sent. Try again.' } }

  // After the answer has gone back to the sender, but held open until done
  // (work left running loose is usually cut off when the function returns):
  // my own read mark, and the mention alerts.
  after(async () => {
    // Sending also reads: bump my last_read_at so my own message isn't "unread".
    // (The person who typed it: sent for someone, it stays new for them to see.)
    await admin.from('conversation_members')
      .update({ last_read_at: data.created_at })
      .eq('conversation_id', conversationId)
      .eq('employee_id', real.employeeId)
      .then(undefined, () => {})
    await notifyMentioned(admin, me, { conversationId, messageId: data.id, text, mentionIds, members })
  })
  if (focused && focusMirrorId) {
    after(() => mirrorToFocus(admin, { focus: focused.focus, mirrorId: focusMirrorId, roomId: conversationId, messageId: data.id, senderId: me.employeeId, body: text, kind: 'text' }))
  }

  if (replySnapshot) afterReplyHooks(me, replySnapshot, conversationId, data.id)

  // A link in the message gets its preview (title, picture) a moment later.
  if (/https?:\/\//i.test(text)) after(() => attachLinkPreview(data.id, text).then(undefined, () => undefined))
  // A room opened from the chat list never went through Discuss: keep its team in it too.
  if (['task', 'request', 'plan_item', 'plan'].includes((access.conversation as { type?: string }).type ?? '')) {
    after(() => joinWorkTeam(admin, conversationId).then(() => undefined, () => undefined))
  }

  // Device push (Web Push) to the other members, so a closed tab / phone still
  // hears about the message — realtime only reaches OPEN tabs. Root messages
  // only (thread replies stay quiet; a mention inside one already notified via
  // createNotification, which pushes too — mentioned members are excluded here
  // for the same reason). The tag collapses this with any in-tab Notification
  // for the same conversation, and the SW skips the banner when the app is
  // focused, so nobody gets alerted twice.
  if (!parentId) {
    const preview = text.length > 120 ? `${text.slice(0, 120)}…` : text
    after(async () => {
      // Nobody is alerted about a conversation a unit line closes to them.
      const reachableIds = new Set(await recipientsPastUnitLines(admin, conversationId, members.map(m => m.employeeId)))
      // An urgent message goes to everyone, muted or mentioned alike: the
      // mention's own notification is an ordinary one, and urgent must not be.
      const recipients = members.filter(m => m.employeeId !== me.employeeId && m.employeeId !== real.employeeId && reachableIds.has(m.employeeId)
        // Whoever was mentioned or quoted already has that alert; a second one for the same message is noise.
        && (urgent || (m.notifyLevel === 'all' && !mentionIds.includes(m.employeeId) && m.employeeId !== replySnapshot?.senderId)))
      // My name for the recipients an admin lets see it; my CQID for everyone else.
      if (!recipients.length) return
      const [named, room] = await Promise.all([
        nameSeenBy(recipients.map(m => m.employeeId), me.employeeId),
        alertRoom(admin, conversationId),
      ])
      await Promise.all(recipients
        .map(m => sendWebPush(m.employeeId, {
          // The chat as the title and "Sender: message" as the body, so the alert says where it is from.
          ...messageAlert(room, named.get(m.employeeId) ?? me.cqid, preview, urgent),
          url: `/dashboard/chat?c=${conversationId}`,
          tag: `msg:${conversationId}`,
          urgent,
          conversationId,
        })))
    })
  }

  // An urgent message can only alert a device that has been set up for alerts.
  // Tell the sender how many of the others it can actually reach, so "urgent"
  // is never assumed to have rung a phone that was never registered.
  let urgentReach: ChatMessage['urgentReach']
  if (urgent) {
    const others = members.map(m => m.employeeId).filter(id => id !== me.employeeId)
    if (others.length) {
      const [phones, browsers] = await Promise.all([
        admin.from('native_push_tokens').select('employee_id').in('employee_id', others),
        admin.from('push_subscriptions').select('employee_id').in('employee_id', others),
      ])
      const reachable = new Set([
        ...((phones.data ?? []) as { employee_id: string }[]).map(r => r.employee_id),
        ...((browsers.data ?? []) as { employee_id: string }[]).map(r => r.employee_id),
      ])
      urgentReach = { people: others.length, reachable: reachable.size }
    }
  }

  return {
    ok: true,
    data: { ...mapMessage(data), senderName: null, senderCqid: me.cqid, ...(urgentReach ? { urgentReach } : {}), ...(onBehalf ? { onBehalf } : {}) },
  }
}

/** Toggle an emoji reaction on a message (add if absent, remove if present). */
export async function toggleReaction(messageId: string, emoji: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const stickerId = stickerIdOf(emoji ?? '')
  // Super reactions have their own action (one per person, mirrored into metadata).
  if (!emoji || isSuperKey(emoji) || (emoji.length > 16 && !stickerId)) return { ok: false, error: 'Invalid reaction.' }

  const admin = createAdminClient()
  const { data: msg } = await admin
    .from('messages').select('id, conversation_id').eq('id', messageId).maybeSingle()
  if (!msg) return { ok: false, error: 'Message not found.' }
  const [membership, live] = await Promise.all([
    requireMembership(msg.conversation_id, me.employeeId),
    requireConversationOpen(msg.conversation_id, me.employeeId),
  ])
  if (!membership.ok) return membership
  if (!live.ok) return live

  const { data: existing } = await admin
    .from('message_reactions')
    .select('message_id')
    .eq('message_id', messageId).eq('employee_id', me.employeeId).eq('emoji', emoji)
    .maybeSingle()

  // A sticker reaction must be one of my own stickers when I add it.
  if (!existing && stickerId) {
    const { data: own } = await admin.from('chat_stickers').select('id')
      .eq('id', stickerId).eq('employee_id', me.employeeId).maybeSingle()
    if (!own) return { ok: false, error: 'That sticker is not in your library.' }
    void admin.from('chat_stickers').update({ last_used_at: new Date().toISOString() }).eq('id', stickerId).then(undefined, () => {})
  }

  const { error } = existing
    ? await admin.from('message_reactions').delete()
        .eq('message_id', messageId).eq('employee_id', me.employeeId).eq('emoji', emoji)
    : await admin.from('message_reactions').insert({
        message_id: messageId, employee_id: me.employeeId, emoji,
      })
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

// ── Attachments ───────────────────────────────────────────────────────────────

/**
 * Where the browser should send one file, and under what name.
 *
 * Up to 10 MB that is Supabase storage, as it always was. Above it — once R2
 * has been set up — the file goes straight to R2 instead, and its address
 * carries the "r2:" mark so every later read knows where to look.
 */
export type AttachmentUpload =
  | { store: 'supabase'; signedUrl: string; token: string; storagePath: string }
  | { store: 'r2'; uploadUrl: string; storagePath: string }

/** Step 1: get a signed upload URL (path is server-generated). */
export async function createAttachmentUploadUrl(input: {
  conversationId: string
  fileName: string
  sizeBytes: number
}): Promise<Result<AttachmentUpload>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const [membership, live] = await Promise.all([
    requireMembership(input.conversationId, auth.me.employeeId),
    requireConversationOpen(input.conversationId, auth.me.employeeId),
  ])
  if (!membership.ok) return membership
  if (!live.ok) return live
  const chosen = chooseStore(input.sizeBytes, r2Ready())
  if (!chosen.ok) return { ok: false, error: chosen.error }

  const safeName = (input.fileName || 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 120)
  const key = `${input.conversationId}/${crypto.randomUUID()}/${safeName}`

  if (chosen.store === 'r2') {
    const uploadUrl = r2UploadUrl(key)
    if (!uploadUrl) return { ok: false, error: 'Large file storage is not set up yet.' }
    return { ok: true, data: { store: 'r2', uploadUrl, storagePath: markR2(key) } }
  }

  const admin = createAdminClient()
  const { data, error } = await admin.storage
    .from('chat-attachments')
    .createSignedUploadUrl(key)
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not create upload URL.' }
  return { ok: true, data: { store: 'supabase', signedUrl: data.signedUrl, token: data.token, storagePath: key } }
}

/**
 * An uploaded file is really there, in the store its path names, and is the
 * size the browser said — a signed upload link cannot enforce a length, so a
 * file could otherwise be sent past the limit by understating it. Returns
 * the size the store holds.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function confirmUpload(admin: any, conversationId: string, storagePath: string, claimedBytes: number): Promise<Result<number>> {
  // The path must be one we generated for THIS conversation. The "r2:" mark
  // is not part of the path itself, so it comes off first.
  const key = r2Key(storagePath)
  if (!key.startsWith(`${conversationId}/`)) return { ok: false, error: 'Invalid attachment path.' }
  if (isR2Path(storagePath)) {
    if (!r2Ready()) return { ok: false, error: 'Large file storage is not set up yet.' }
    const stored = await r2ObjectSize(key)
    if (stored === null) return { ok: false, error: 'Upload not found — try again.' }
    const allowed = chooseStore(stored, true)
    if (!allowed.ok) return { ok: false, error: allowed.error }
    return { ok: true, data: stored }
  }
  const folder = key.split('/').slice(0, -1).join('/')
  const leaf   = key.split('/').pop() as string
  const { data: objects } = await admin.storage.from('chat-attachments').list(folder)
  const obj = (objects ?? []).find((o: { name: string }) => o.name === leaf) as { metadata?: { size?: number } | null } | undefined
  if (!obj) return { ok: false, error: 'Upload not found — try again.' }
  // The size as stored, not the size the browser claimed: a file claimed small
  // (so it got this 10 MB tier) but uploaded larger is refused and removed.
  const stored = obj.metadata?.size
  if (typeof stored !== 'number') return { ok: true, data: claimedBytes }
  const allowed = chooseStore(stored, false)
  if (!allowed.ok) {
    await admin.storage.from('chat-attachments').remove([key]).then(undefined, () => {})
    return { ok: false, error: allowed.error }
  }
  return { ok: true, data: stored }
}


/** A content type as browsers write one ("image/png"); anything else is not stored. */
const safeMimeType = (value: string | null | undefined): string | null =>
  typeof value === 'string' && /^[\w.+-]{1,60}\/[\w.+-]{1,80}(;[\w =.+-]{1,60})?$/.test(value) ? value : null

/**
 * After a file or voice message is stored: my own read mark and the phone
 * alert for the others. Runs once the answer has gone back to the sender, and
 * is held open until done — loose work is usually cut off before it finishes.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function afterAttachmentSent(admin: any, me: { employeeId: string; cqid: string }, conversationId: string, createdAt: string, preview: string,
  /** The person who really sent it, when it was sent on `me`'s behalf: it is read for them, and they are not alerted. */
  typedBy: string = me.employeeId): void {
  after(async () => {
    await Promise.all([
      admin.from('conversation_members')
        .update({ last_read_at: createdAt })
        .eq('conversation_id', conversationId)
        .eq('employee_id', typedBy)
        .then(undefined, () => {}),
      // Realtime only reaches an open app: a closed phone hears of a photo or a
      // voice note the same way it hears of a text.
      pushToConversation(admin, conversationId, me.employeeId, me.cqid, preview, typedBy).catch(() => undefined),
    ])
  })
}

/** Step 2: after the browser uploads, create the file message + attachment row. */
export async function sendFileMessage(input: {
  conversationId: string
  storagePath: string
  fileName: string
  mimeType: string | null
  sizeBytes: number
  caption?: string
  /**
   * The untouched picture, uploaded beside the shrunk one when the sender
   * asked for full quality (or the room keeps originals). Saved for Save HD,
   * printing and sharing; the bubble still shows the small one.
   */
  originalStoragePath?: string | null
  originalSizeBytes?: number | null
  /** Pixel size of a picture, so bubbles can reserve its space before it loads. */
  width?: number | null
  height?: number | null
  /** The id the sender's device gave this message. Sending it twice stores it once. */
  clientId?: string | null
  /** The work this client chat is talking about (lib/chat/focus). */
  focusThreadId?: string | null
}): Promise<Result<ChatMessage>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const clientId = input.clientId && isUuid(input.clientId) ? input.clientId.toLowerCase() : null
  // Member, unit line, conversation open, direct chat allowed, may post: one trip.
  const access = await requirePostAccess(me, input.conversationId)
  if (!access.ok) return access

  const admin = createAdminClient()
  const [stored, original] = await Promise.all([
    confirmUpload(admin, input.conversationId, input.storagePath, input.sizeBytes),
    input.originalStoragePath
      ? confirmUpload(admin, input.conversationId, input.originalStoragePath, input.originalSizeBytes ?? 0)
      : Promise.resolve<Result<number> | null>(null),
  ])
  if (!stored.ok) return stored
  if (original && !original.ok) return original
  const sizeBytes = stored.data
  const caption = (input.caption || '').trim()
  if (caption.length > MESSAGE_MAX_CHARS) return { ok: false, error: `Caption is too long (${MESSAGE_MAX_CHARS} chars max).` }
  const dimension = (n: number | null | undefined) => (Number.isInteger(n) && (n as number) > 0 && (n as number) <= 50_000 ? n : null)

  // A file about a piece of work starts it, and can be approved on the bubble
  // (lib/chat/work-link). Known before the row is written, so the sender's own
  // copy of the message carries it too.
  const { workForFile, applyWorkEvent } = await import('@/lib/chat/work-link-server')
  const { ref: work, justStarted } = await workForFile(admin, input.conversationId, me.employeeId)
  const focus = await focusForThread(admin, access.conversation as FocusRoom, input.focusThreadId)
  const focusMirrorId = focus ? crypto.randomUUID() : null
  const fileMeta: Record<string, unknown> = {
    ...(work ? { work, askApproval: true } : {}),
    ...(focus ? { focus: { ...focus, mirrorId: focusMirrorId } } : {}),
  }

  const FILE_COLUMNS = 'id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at'
  const { data: msg, error: msgErr } = await admin
    .from('messages')
    .insert({
      // Chosen by the sender's device, so a file sent again after an answer
      // that never came back is one message, not two.
      ...(clientId ? { id: clientId } : {}),
      conversation_id: input.conversationId,
      sender_id: me.employeeId,
      body: caption,
      kind: 'file',
      ...(Object.keys(fileMeta).length ? { metadata: fileMeta } : {}),
    })
    .select(FILE_COLUMNS)
    .single()
  if (msgErr) {
    // 23505: that id is already stored. If it is this same file from this same
    // person, the first attempt got through: answer with it, alert nobody twice.
    if (clientId && msgErr.code === '23505') {
      const { data: existing } = await admin.from('messages').select(FILE_COLUMNS).eq('id', clientId).maybeSingle()
      if (existing && existing.sender_id === me.employeeId && existing.conversation_id === input.conversationId && existing.kind === 'file') {
        const [saved] = await enrichMessages(admin, [mapMessage(existing)], me.employeeId)
        if (saved.attachments.length) return { ok: true, data: { ...saved, senderName: null, senderCqid: me.cqid } }
      }
      return { ok: false, error: 'File not sent. Try again.' }
    }
    return { ok: false, error: msgErr.message }
  }

  const { error: attErr } = await admin.from('message_attachments').insert({
    message_id: msg.id,
    storage_path: input.storagePath,
    file_name: String(input.fileName || 'file').slice(0, 255),
    mime_type: safeMimeType(input.mimeType),
    size_bytes: sizeBytes,
    original_storage_path: original ? input.originalStoragePath : null,
    original_size_bytes: original && original.ok ? original.data : null,
    width: dimension(input.width),
    height: dimension(input.height),
  })
  if (attErr) {
    // Without its file the message is an empty bubble for everyone: take back
    // the row this call just wrote, so a retry starts clean.
    await admin.from('messages').delete().eq('id', msg.id).eq('sender_id', me.employeeId)
    return { ok: false, error: attErr.message }
  }

  afterAttachmentSent(admin, me, input.conversationId, msg.created_at,
    caption || ((safeMimeType(input.mimeType) ?? '').startsWith('image/') ? '📷 Photo' : `📎 ${String(input.fileName || 'File').slice(0, 80)}`))
  if (focus && focusMirrorId) {
    after(() => mirrorToFocus(admin, { focus, mirrorId: focusMirrorId, roomId: input.conversationId, messageId: msg.id, senderId: me.employeeId, body: caption, kind: 'file' }))
  }
  if (work) {
    after(async () => {
      const move = justStarted ? true : await applyWorkEvent(admin, work, 'started', me)
      // Said once, when the status really moved. CQID only: never a name.
      if (move) {
        await admin.from('messages').insert({
          conversation_id: input.conversationId, sender_id: me.employeeId, kind: 'system',
          body: `${me.cqid} started ${work.label}`, metadata: { workEvent: 'started', work },
        }).then(undefined, () => undefined)
      }
    })
  }

  const [enriched] = await enrichMessages(admin, [mapMessage(msg)], me.employeeId)
  return { ok: true, data: { ...enriched, senderName: null, senderCqid: me.cqid } }
}

/**
 * Fresh signed URL for one attachment (membership-checked). The bubble asks
 * for one when a link has expired; Save and Share ask for the `original`
 * (the file as shown when none was kept) as a link that saves.
 */
export async function getAttachmentUrl(attachmentId: string, options?: {
  variant?: 'preview' | 'original'
  /** A link that saves the file under its name instead of showing it in the tab. */
  download?: boolean
}): Promise<Result<{ url: string; hd: boolean }>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data: att } = await admin
    .from('message_attachments')
    .select('storage_path, original_storage_path, file_name, mime_type, message:message_id(conversation_id)')
    .eq('id', attachmentId).maybeSingle()
  if (!att) return { ok: false, error: 'Attachment not found.' }
  const msg = Array.isArray(att.message) ? att.message[0] : att.message
  const membership = await requireMembership(
    (msg as { conversation_id: string }).conversation_id, auth.me.employeeId)
  if (!membership.ok) return membership

  const hd = options?.variant === 'original' && !!att.original_storage_path
  const path: string = hd ? att.original_storage_path : att.storage_path
  const download = !!options?.download
  if (isR2Path(path)) {
    const url = r2DownloadUrl(r2Key(path), { fileName: att.file_name, mimeType: att.mime_type, inline: !download })
    if (!url) return { ok: false, error: 'Large file storage is not set up yet.' }
    return { ok: true, data: { url, hd } }
  }

  if (!download) {
    const url = (await stableSignedUrls('chat-attachments', admin.storage.from('chat-attachments'), [path])).get(path)
    if (!url) return { ok: false, error: 'Could not sign URL.' }
    return { ok: true, data: { url, hd } }
  }
  const { data: signed, error } = await admin.storage
    .from('chat-attachments')
    .createSignedUrl(path, ATTACHMENT_URL_SECONDS, { download: att.file_name })
  if (error || !signed) return { ok: false, error: error?.message ?? 'Could not sign URL.' }
  return { ok: true, data: { url: signed.signedUrl, hd } }
}

// ── Search ────────────────────────────────────────────────────────────────────

export interface ChatSearchHit {
  parentId?: string | null
  messageId: string
  conversationId: string
  conversationName: string | null
  senderName: string | null
  senderCqid: string | null
  snippet: string
  createdAt: string
}

/** Full-text search across MY conversations only (membership-scoped). */
export async function searchMessages(query: string, mentionsOnly = false): Promise<Result<ChatSearchHit[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const q = (query || '').trim()
  if (!mentionsOnly && q.length < 2) return { ok: true, data: [] }

  const admin = createAdminClient()
  const { data: memberships } = await admin
    .from('conversation_members')
    .select('conversation_id')
    .eq('employee_id', auth.me.employeeId)
  const memberOf = (memberships ?? []).map(m => m.conversation_id)
  const closed = await blockedConversationIds(admin, auth.me.employeeId, memberOf)
  let convIds = memberOf.filter(id => !closed.has(id))
  if (mentionsOnly) {
    const active = await listConversations()
    if (!active.ok) return active
    const visible = new Set(active.data.map(c => c.id))
    convIds = convIds.filter(id => visible.has(id))
  }
  if (convIds.length === 0) return { ok: true, data: [] }

  let messages = admin
    .from('messages')
    .select('id, conversation_id, body, parent_id, created_at, sender:sender_id(cqid), conversation:conversation_id(name, type)')
    .in('conversation_id', convIds)
    .is('deleted_at', null)
  if (mentionsOnly) messages = messages.contains('metadata', { mentions: [auth.me.employeeId] }).neq('sender_id', auth.me.employeeId)
  if (!mentionsOnly || q.length >= 2) messages = messages.textSearch('body_search', q, { type: 'websearch', config: 'english' })
  const { data, error } = await messages
    .order('created_at', { ascending: false })
    .limit(mentionsOnly ? 50 : 20)
  if (error) return { ok: false, error: error.message }
  const { data: clears } = await admin.from('chat_conversation_preferences')
    .select('conversation_id, cleared_at').eq('employee_id', auth.me.employeeId).not('cleared_at', 'is', null)
  const clearedBy = new Map(((clears ?? []) as { conversation_id: string; cleared_at: string }[]).map(c => [c.conversation_id, c.cleared_at]))

  return {
    ok: true,
    data: (data ?? []).filter(r => !isCleared(r.created_at, clearedBy.get(r.conversation_id))).map((r) => {
      const sender = Array.isArray(r.sender) ? r.sender[0] : r.sender
      const conv   = Array.isArray(r.conversation) ? r.conversation[0] : r.conversation
      const body: string = r.body ?? ''
      return {
        messageId: r.id,
        parentId: r.parent_id,
        conversationId: r.conversation_id,
        conversationName: (conv as { name?: string } | null)?.name ?? null,
        senderName: null,
        senderCqid: (sender as { cqid?: string } | null)?.cqid ?? null,
        snippet: body.length > 140 ? `${body.slice(0, 140)}…` : body,
        createdAt: r.created_at,
      }
    }),
  }
}

/** Soft-delete own message (moderators: any message). */
export async function deleteMessage(messageId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()

  const { data: msg } = await admin
    .from('messages')
    .select('id, sender_id, conversation_id, deleted_at, metadata')
    .eq('id', messageId).maybeSingle()
  if (!msg) return { ok: false, error: 'Message not found.' }
  const [membership, live] = await Promise.all([
    requireMembership(msg.conversation_id, me.employeeId),
    requireConversationOpen(msg.conversation_id, me.employeeId),
  ])
  if (!membership.ok) return membership
  if (!live.ok) return live
  if (msg.deleted_at) return { ok: true, data: null }

  const canModerate = me.isAdmin || hasPermission(me, 'chat.moderate')
  // A message I sent on someone's behalf is mine to take back, as theirs to.
  if (msg.sender_id !== me.employeeId && !canModerate && !(await sentOnBehalfBy(admin, messageId, me.employeeId))) {
    return { ok: false, error: 'You can only delete your own messages.' }
  }
  const { error } = await admin
    .from('messages')
    .update({ deleted_at: new Date().toISOString(), body: '' })
    .eq('id', messageId)
  if (error) return { ok: false, error: error.message }
  // Its copy in the work's discussion (lib/chat/focus) goes with it.
  if (mirrorIdOf(msg.metadata)) after(() => syncMirror(admin, messageId, msg.metadata, { deleted: true }))
  return { ok: true, data: null }
}

/** Edit a text message's body. Own messages only (moderators cannot rewrite
 *  someone's words — deletion is the moderation tool). Voice/approval/file
 *  cards aren't editable. The realtime UPDATE handler propagates body +
 *  edited_at to open clients for free. */
export async function editMessage(messageId: string, body: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const text = (body || '').trim()
  if (!text) return { ok: false, error: 'Message cannot be empty.' }
  if (text.length > MESSAGE_MAX_CHARS) return { ok: false, error: `Message is too long (${MESSAGE_MAX_CHARS} chars max).` }

  const admin = createAdminClient()
  const { data: msg } = await admin
    .from('messages')
    .select('id, sender_id, conversation_id, kind, deleted_at, metadata')
    .eq('id', messageId).maybeSingle()
  if (!msg) return { ok: false, error: 'Message not found.' }
  const [membership, live, memberRes] = await Promise.all([
    requireMembership(msg.conversation_id, me.employeeId),
    requireConversationOpen(msg.conversation_id, me.employeeId),
    admin.from('conversation_members')
      .select('employee_id, notify_level, employee:employee_id(cqid)')
      .eq('conversation_id', msg.conversation_id),
  ])
  if (!membership.ok) return membership
  if (!live.ok) return live
  if (msg.deleted_at) return { ok: false, error: 'Cannot edit a deleted message.' }
  if (msg.sender_id !== me.employeeId) return { ok: false, error: 'You can only edit your own messages.' }
  if (msg.kind !== 'text') return { ok: false, error: 'Only text messages can be edited.' }

  // The edited text decides who is mentioned, as a new message would: a name
  // added is mentioned (and alerted), a name taken out is not any more.
  const members = (memberRes.data ?? []).map(m => {
    const emp = Array.isArray(m.employee) ? m.employee[0] : m.employee
    return {
      employeeId: m.employee_id as string,
      notifyLevel: (m.notify_level as string) ?? 'all',
      name: '',
      cqid: (emp as { cqid?: string } | null)?.cqid ?? '',
    }
  })
  if (live.conversation) await bringInMentionedWorkPeople(admin, msg.conversation_id, live.conversation as WorkRoom, members, text)
  const mentionIds = await resolveMentions(admin, text, members, me.employeeId)
  const before = (msg.metadata ?? {}) as Record<string, unknown>
  const hadMentions = Array.isArray(before.mentions) ? (before.mentions as unknown[]).filter((x): x is string => typeof x === 'string') : []
  const sameMentions = mentionIds.length === hadMentions.length && mentionIds.every(id => hadMentions.includes(id))
  const update: Record<string, unknown> = { body: text, edited_at: new Date().toISOString() }
  // Metadata is written only when the mentions changed, so an edit cannot
  // wipe out a reaction or pin saved a moment before it.
  if (!sameMentions) {
    const metadata: Record<string, unknown> = { ...before }
    if (mentionIds.length) metadata.mentions = mentionIds
    else delete metadata.mentions
    update.metadata = metadata
  }

  const { error } = await admin
    .from('messages')
    .update(update)
    .eq('id', messageId)
  if (error) return { ok: false, error: error.message }

  if (mirrorIdOf(before)) after(() => syncMirror(admin, messageId, before, { body: text }))
  const added = mentionIds.filter(id => !hadMentions.includes(id))
  if (added.length) {
    after(() => notifyMentioned(admin, me, { conversationId: msg.conversation_id, messageId, text, mentionIds: added, members }))
  }
  return { ok: true, data: null }
}

/** Record that the caller played a voice note (idempotent, first play only).
 *  The sender sees a "played" tick via the message_plays realtime publication.
 *  Graceful pre-migration: swallows the error if migration 021 isn't applied. */
export async function markVoicePlayed(messageId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()

  const { data: msg } = await admin
    .from('messages')
    .select('id, sender_id, conversation_id, kind')
    .eq('id', messageId).maybeSingle()
  if (!msg || msg.kind !== 'voice') return { ok: true, data: null } // nothing to record
  if (msg.sender_id === me.employeeId) return { ok: true, data: null } // don't record own plays

  const membership = await requireMembership(msg.conversation_id, me.employeeId)
  if (!membership.ok) return membership

  try {
    await admin.from('message_plays').upsert(
      { message_id: messageId, employee_id: me.employeeId, conversation_id: msg.conversation_id },
      { onConflict: 'message_id,employee_id', ignoreDuplicates: true },
    )
  } catch { /* migration 021 not applied yet */ }
  return { ok: true, data: null }
}

/** Mark a conversation read up to now.
 *  Also writes normalized per-message receipts (migration 018) — the upsert
 *  is idempotent, so re-opening after being offline back-fills anything
 *  missed (reconnect/offline sync comes free). */
export async function markConversationUnread(conversationId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const { employeeId } = auth.me
  const membership = await requireMembership(conversationId, employeeId)
  if (!membership.ok) return membership
  const { error } = await createAdminClient().from('chat_conversation_preferences')
    .upsert({ conversation_id: conversationId, employee_id: employeeId, manually_unread: true },
      { onConflict: 'conversation_id,employee_id' })
  return error ? { ok: false, error: managementError(error) } : { ok: true, data: null }
}

export async function markRead(conversationId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  return writeRead(createAdminClient(), me.employeeId, conversationId)
}

/** The writes behind "read up to now". The caller has checked membership. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function writeRead(admin: any, employeeId: string, conversationId: string): Promise<Result<null>> {
  // The three do not depend on each other; they used to run one after another.
  const [{ error }, { error: preferenceError }, unreadRes] = await Promise.all([
    admin
      .from('conversation_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('employee_id', employeeId),
    admin.from('chat_conversation_preferences')
      .update({ manually_unread: false }).eq('conversation_id', conversationId)
      .eq('employee_id', employeeId).eq('manually_unread', true),
    // Per-message receipts: everything from others I haven't receipted yet.
    // Bounded to the latest 200 messages per call; graceful when migration 018
    // is not applied (error swallowed — last_read_at still works).
    admin
      .from('messages')
      .select('id')
      .eq('conversation_id', conversationId)
      .neq('sender_id', employeeId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(200)
      .then((r: unknown) => r, () => ({ data: null })),
  ])
  if (error) return { ok: false, error: error.message }
  if (preferenceError && !isManagementSchemaMissing(preferenceError)) return { ok: false, error: preferenceError.message }

  try {
    const unread = (unreadRes as { data: { id: string }[] | null }).data
    if (unread?.length) {
      await admin.from('message_reads').upsert(
        unread.map(m => ({
          message_id: m.id,
          employee_id: employeeId,
          conversation_id: conversationId,
        })),
        { onConflict: 'message_id,employee_id', ignoreDuplicates: true },
      )
      // Seen implies delivered; keeps the delivered list complete for the
      // message info dialog. Swallowed before the deliveries migration.
      await admin.from('message_deliveries').upsert(
        unread.map(m => ({ message_id: m.id, employee_id: employeeId, conversation_id: conversationId })),
        { onConflict: 'message_id,employee_id', ignoreDuplicates: true },
      ).then(() => {}, () => {})
    }
  } catch { /* migration 018 not applied yet */ }

  return { ok: true, data: null }
}

/**
 * Delivered receipts: "my app has these messages". Called by the app when a
 * message arrives live on any page, when it opens or comes back to the
 * foreground, and by the push service worker when a notification reaches the
 * phone. With a conversation: that chat's recent messages from others. Without:
 * recent messages from others across every chat I am in.
 *
 * Idempotent (ignoreDuplicates keeps the first delivery time) and bounded.
 * A no-op before migration 20261204090000.
 */
export async function markDelivered(conversationId?: string, sinceIso?: string): Promise<Result<null>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  // An admin viewing the app as someone else must not mark that person's
  // messages delivered. Quietly do nothing: this runs in the background.
  if (auth.me.isViewAs) return { ok: true, data: null }
  const employeeId = auth.me.employeeId
  const admin = createAdminClient()

  let convIds: string[]
  if (conversationId) {
    const membership = await requireMembership(conversationId, employeeId)
    if (!membership.ok) return membership
    convIds = [conversationId]
  } else {
    const { data } = await admin.from('conversation_members').select('conversation_id').eq('employee_id', employeeId)
    convIds = ((data ?? []) as { conversation_id: string }[]).map(r => r.conversation_id)
    if (!convIds.length) return { ok: true, data: null }
  }

  // `sinceIso`: the app saying "everything before this I have already marked"
  // (all-chats call only). It can only ever narrow the week below, and only
  // for the caller's own receipts; anything that does not read as a past time
  // is ignored.
  const weekAgo = Date.now() - 7 * 86_400_000
  const asked = !conversationId && typeof sinceIso === 'string' ? Date.parse(sinceIso) : NaN
  const since = new Date(Number.isFinite(asked) && asked > weekAgo && asked <= Date.now() ? asked : weekAgo).toISOString()
  const { data: msgs } = await admin
    .from('messages')
    .select('id, conversation_id')
    .in('conversation_id', convIds)
    .neq('sender_id', employeeId)
    .is('deleted_at', null)
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(conversationId ? 200 : 500)
  const rows = ((msgs ?? []) as { id: string; conversation_id: string }[])
  if (!rows.length) return { ok: true, data: null }

  try {
    await admin.from('message_deliveries').upsert(
      rows.map(m => ({ message_id: m.id, employee_id: employeeId, conversation_id: m.conversation_id })),
      { onConflict: 'message_id,employee_id', ignoreDuplicates: true },
    )
  } catch { /* deliveries migration not applied yet */ }
  return { ok: true, data: null }
}

// ── Read receipts (Wave C+) ───────────────────────────────────────────────────

export interface ReadReceiptDetail {
  readers: { employeeId: string; name: string; cqid: string; designation: string | null; readAt: string }[]
  /** Delivered to their app but not seen yet. */
  delivered: { employeeId: string; name: string; cqid: string; designation: string | null; deliveredAt: string }[]
  /** Not seen and not delivered yet (sent only). */
  unread:  { employeeId: string; name: string; cqid: string; designation: string | null }[]
}

/** Detailed receipt list for ONE message — for its sender, and in a group for every member. */
/** Whose seen / delivered / played marks I may not see — the open chat skips them as they arrive live. */
export async function getMyHiddenReaders(): Promise<Result<string[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const hidden = await hiddenReadersFor(createAdminClient(), auth.me.employeeId).catch(() => new Set<string>())
  return { ok: true, data: [...hidden] }
}

export async function getReadReceipts(messageId: string): Promise<Result<ReadReceiptDetail>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()

  const { data: msg } = await admin
    .from('messages')
    .select('id, sender_id, conversation_id')
    .eq('id', messageId).maybeSingle()
  if (!msg) return { ok: false, error: 'Message not found.' }
  if (msg.sender_id !== me.employeeId) {
    // Not my message: only a member of a group chat may look (lib/chat/seen-by).
    // A direct chat's other side is just me; my own notes have no readers.
    const { data: conv } = await admin.from('conversations')
      .select('type, category').eq('id', msg.conversation_id).maybeSingle()
    if (!canSeeReceipts({ senderId: msg.sender_id }, conv as { type: string; category: string | null } | null, me.employeeId)) {
      return { ok: false, error: 'Only the sender can see who has read a direct message.' }
    }
  }

  const [{ data: reads }, { data: members }, deliveriesRes] = await Promise.all([
    admin.from('message_reads')
      .select('employee_id, read_at, employee:employee_id(cqid, designation:designation_id(name))')
      .eq('message_id', messageId)
      .order('read_at', { ascending: true }),
    admin.from('conversation_members')
      .select('employee_id, employee:employee_id(cqid, designation:designation_id(name))')
      .eq('conversation_id', msg.conversation_id),
    admin.from('message_deliveries')
      .select('employee_id, delivered_at')
      .eq('message_id', messageId)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .then((r: any) => (r.error ? { data: [] } : r), () => ({ data: [] })),
  ])

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const unwrap = (e: any) => {
    const emp = Array.isArray(e) ? e[0] : e
    const des = emp?.designation ? (Array.isArray(emp.designation) ? emp.designation[0] : emp.designation) : null
    return { name: '', cqid: emp?.cqid ?? '', designation: des?.name ?? null }
  }

  // Members only: someone outside the chat learns nothing about it here.
  if (!(members ?? []).some(m => m.employee_id === me.employeeId)) {
    return { ok: false, error: 'Message not found.' }
  }
  // People whose marks I may not see (Chat access → Seen marks) are left out of every list.
  const hidden = await hiddenReadersFor(admin, me.employeeId).catch(() => new Set<string>())
  const readIds = new Set((reads ?? []).map(r => r.employee_id))
  const deliveredAt = new Map<string, string>(
    ((deliveriesRes?.data ?? []) as { employee_id: string; delivered_at: string }[]).map(d => [d.employee_id, d.delivered_at]))
  // Everyone but the sender who has not read it (the sender never "reads" their own message).
  const others = (members ?? []).filter(m => m.employee_id !== msg.sender_id && !readIds.has(m.employee_id) && !hidden.has(m.employee_id))
  return {
    ok: true,
    data: {
      readers: (reads ?? []).filter(r => !hidden.has(r.employee_id)).map(r => ({
        employeeId: r.employee_id,
        readAt: r.read_at,
        ...unwrap(r.employee),
      })),
      delivered: others
        .filter(m => deliveredAt.has(m.employee_id))
        .map(m => ({ employeeId: m.employee_id, deliveredAt: deliveredAt.get(m.employee_id)!, ...unwrap(m.employee) }))
        .sort((a, b) => a.deliveredAt.localeCompare(b.deliveredAt)),
      unread: others
        .filter(m => !deliveredAt.has(m.employee_id))
        .map(m => ({ employeeId: m.employee_id, ...unwrap(m.employee) })),
    },
  }
}

// ── Voice notes (Wave C) ──────────────────────────────────────────────────────
// A voice note = a kind='voice' message + one attachment in chat-attachments
// (same bucket + signed-URL flow as files) + metadata { durationMs, peaks,
// transcript, transcriptStatus }. Transcription runs post-response via
// next/server after() — free Groq Whisper; failure leaves the note playable.

const MAX_VOICE_MS = 5 * 60 * 1000 // 5 minutes

export async function sendVoiceMessage(input: {
  conversationId: string
  storagePath: string
  durationMs: number
  peaks: number[]
  mimeType?: string
  sizeBytes: number
  replyToId?: string | null
  /** The id the sender's device gave this voice note. Sending it twice stores it once. */
  clientId?: string | null
  /** Send it on this person's behalf (lib/chat/send-as): they must have allowed me, and be in this chat. */
  asEmployeeId?: string | null
  /** The work this client chat is talking about (lib/chat/focus). */
  focusThreadId?: string | null
}): Promise<Result<ChatMessage>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  // `real` is the person signed in; `me` is whose voice note it is (see sendMessage).
  const real = auth.me
  let me: { employeeId: string; cqid: string } = real
  const asEmployeeId = input.asEmployeeId && input.asEmployeeId !== real.employeeId ? input.asEmployeeId : null
  if (asEmployeeId && !isUuid(asEmployeeId)) return { ok: false, error: 'Choose someone else to send as.' }
  const clientId = input.clientId && isUuid(input.clientId) ? input.clientId.toLowerCase() : asEmployeeId ? crypto.randomUUID() : null
  // Member, unit line, conversation open, direct chat allowed, may post: one trip.
  const access = await requirePostAccess(real, input.conversationId)
  if (!access.ok) return access

  if (!Number.isFinite(input.durationMs) || input.durationMs < 0) return { ok: false, error: 'That recording could not be read.' }
  if (input.durationMs > MAX_VOICE_MS) return { ok: false, error: 'Voice notes are limited to 5 minutes.' }
  // A voice note is always small enough for Supabase storage, and the
  // transcription below reads it from there; nothing should have routed one
  // to R2, so say plainly that it did rather than fail as a bad path.
  if (isR2Path(input.storagePath)) return { ok: false, error: 'That recording is too long to send.' }
  if (!input.storagePath.startsWith(`${input.conversationId}/`)) {
    return { ok: false, error: 'Invalid attachment path.' }
  }

  const admin = createAdminClient()
  if (asEmployeeId) {
    const as = await resolveSendAs(admin, real.employeeId, asEmployeeId, access.members)
    if (!as.ok) return as
    me = as.owner
  }
  const folder = input.storagePath.split('/').slice(0, -1).join('/')
  const leaf   = input.storagePath.split('/').pop() as string
  const { data: objects } = await admin.storage.from('chat-attachments').list(folder)
  if (!(objects ?? []).some(o => o.name === leaf)) {
    return { ok: false, error: 'Upload not found — try again.' }
  }

  // 64 sanitized peaks (0..1) for instant waveform rendering
  const peaks = (input.peaks ?? []).slice(0, 64).map(p =>
    Math.max(0, Math.min(1, Number(p) || 0)))

  // Quoted reply support: voice→voice, voice→text, voice→file all work the
  // same way — the snapshot describes whatever the original was.
  let replySnapshot: ReplySnapshot | null = null
  if (input.replyToId) {
    replySnapshot = await buildReplySnapshot(admin, input.replyToId, input.conversationId)
    if (!replySnapshot) return { ok: false, error: 'The message you are replying to is unavailable.' }
  }

  const voiceMeta: Record<string, unknown> = {
    durationMs: Math.round(input.durationMs), peaks, transcript: null, transcriptStatus: 'pending',
  }
  if (replySnapshot) voiceMeta.replyTo = replySnapshot
  const voiceFocus = await focusForThread(admin, access.conversation as FocusRoom, input.focusThreadId)
  const voiceMirrorId = voiceFocus ? crypto.randomUUID() : null
  if (voiceFocus) voiceMeta.focus = { ...voiceFocus, mirrorId: voiceMirrorId }

  const VOICE_COLUMNS = 'id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at'
  // Who really sent it, written before the message: only the two of us can read it.
  let mark: SendAsMark | null = null
  if (asEmployeeId && clientId) {
    const marked = await markSendAs(admin, clientId, me.employeeId, real.employeeId)
    if (!marked.ok) return marked
    mark = marked.mark
  }
  const onBehalf: OnBehalf | undefined = mark ? { byId: real.employeeId, byCqid: real.cqid } : undefined
  const { data: msg, error: msgErr } = await admin
    .from('messages')
    .insert({
      // Chosen by the sender's device: a note sent again after an answer that
      // never came back (a phone finding its connection) is one note, not two.
      ...(clientId ? { id: clientId } : {}),
      conversation_id: input.conversationId,
      sender_id: me.employeeId,
      body: '',
      kind: 'voice',
      metadata: voiceMeta,
    })
    .select(VOICE_COLUMNS)
    .single()
  if (msgErr) {
    // 23505: that id is already stored. If it is this same note from this same
    // person, the first attempt got through: answer with it, alert nobody twice.
    if (clientId && msgErr.code === '23505') {
      const { data: existing } = await admin.from('messages').select(VOICE_COLUMNS).eq('id', clientId).maybeSingle()
      if (existing && existing.sender_id === me.employeeId && existing.conversation_id === input.conversationId && existing.kind === 'voice'
          && (!mark || sameSendAs(mark, existing.created_at as string))) {
        const [saved] = await enrichMessages(admin, [mapMessage(existing)], real.employeeId)
        if (saved.attachments.length) return { ok: true, data: { ...saved, senderName: null, senderCqid: me.cqid, ...(onBehalf ? { onBehalf } : {}) } }
        // Stored, but its sound never was: the mark stays with the message.
        return { ok: false, error: 'Voice note not sent. Try again.' }
      }
      await unmarkSendAs(admin, mark)
      return { ok: false, error: 'Voice note not sent. Try again.' }
    }
    await unmarkSendAs(admin, mark)
    return { ok: false, error: msgErr.message }
  }

  const { error: attErr } = await admin.from('message_attachments').insert({
    message_id: msg.id,
    storage_path: input.storagePath,
    file_name: voiceFileName(input.mimeType, todayISO()),
    mime_type: safeMimeType(input.mimeType) ?? 'audio/webm',
    size_bytes: Number.isFinite(input.sizeBytes) && input.sizeBytes > 0 ? Math.round(input.sizeBytes) : null,
  })
  if (attErr) {
    // A voice note with no recording is an empty bubble for everyone: take back the row just written.
    await admin.from('messages').delete().eq('id', msg.id).eq('sender_id', me.employeeId)
    await unmarkSendAs(admin, mark)
    return { ok: false, error: attErr.message }
  }

  afterAttachmentSent(admin, me, input.conversationId, msg.created_at, '🎤 Voice message', real.employeeId)
  if (voiceFocus && voiceMirrorId) {
    after(() => mirrorToFocus(admin, { focus: voiceFocus, mirrorId: voiceMirrorId, roomId: input.conversationId, messageId: msg.id, senderId: me.employeeId, body: '', kind: 'voice', metadata: voiceMeta }))
  }

  // Transcribe after the response is sent (Vercel keeps the lambda alive for after()).
  after(() => transcribeVoiceNote(msg.id, input.storagePath))

  if (replySnapshot) afterReplyHooks(me, replySnapshot, input.conversationId, msg.id)

  const [enriched] = await enrichMessages(admin, [mapMessage(msg)], real.employeeId)
  return { ok: true, data: { ...enriched, senderName: null, senderCqid: me.cqid, ...(onBehalf ? { onBehalf } : {}) } }
}

/** Internal: download the audio, run Whisper, store the transcript on the message. */
async function transcribeVoiceNote(messageId: string, storagePath: string): Promise<void> {
  const admin = createAdminClient()
  const fail = () => admin.from('messages')
    .update({ metadata: { transcriptStatus: 'failed' } }) // merged below — read first
  try {
    const { data: current } = await admin
      .from('messages').select('metadata').eq('id', messageId).maybeSingle()
    const meta = (current?.metadata ?? {}) as Record<string, unknown>

    const { data: blob, error } = await admin.storage
      .from('chat-attachments').download(storagePath)
    if (error || !blob) {
      await admin.from('messages')
        .update({ metadata: { ...meta, transcriptStatus: 'failed' } }).eq('id', messageId)
      return
    }
    const text = await transcribeAudio(blob, voiceFileName(blob.type, todayISO()))
    await admin.from('messages')
      .update({
        metadata: {
          ...meta,
          transcript: text,
          transcriptStatus: text ? 'done' : 'failed',
        },
      })
      .eq('id', messageId)
  } catch (err) {
    console.warn('[voice] transcription failed:', err)
    try { await fail().eq('id', messageId) } catch { /* best-effort */ }
  }
}

/** Fetch ONE enriched message — used by clients to hydrate realtime-received
 *  voice/file messages with signed attachment URLs. */
export async function getMessage(messageId: string): Promise<Result<ChatMessage>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data: row } = await admin
    .from('messages')
    .select('id, conversation_id, sender_id, parent_id, body, kind, metadata, edited_at, deleted_at, created_at, sender:sender_id(cqid)')
    .eq('id', messageId).maybeSingle()
  if (!row) return { ok: false, error: 'Message not found.' }
  const membership = await requireMembership(row.conversation_id, auth.me.employeeId)
  if (!membership.ok) return membership
  const [enriched] = await enrichMessages(admin, [mapMessage(row)], auth.me.employeeId)
  return { ok: true, data: enriched }
}

// ── Client list + entity discussions (F5/F6) ──────────────────────────────────

/** Active clients for the "client channel" dropdown. */
export async function listClientsForChat(): Promise<Result<{ id: string; name: string }[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('clients')
    .select('id, name, is_active')
    .eq('is_active', true)
    .order('name')
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: (data ?? []).map(c => ({ id: c.id, name: c.name ?? '' })) }
}

/** Active services, for the request form in chat. */
export async function listServicesForChat(): Promise<Result<{ id: string; name: string }[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data, error } = await admin.from('services').select('id, name')
    .eq('is_active', true).order('display_order').order('name')
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: (data ?? []).map(s => ({ id: s.id as string, name: (s.name as string) ?? '' })) }
}

/**
 * The service most of this client's work has been: the request form starts
 * there. Counts the client's recent tasks and requests; null when there are none.
 */
export async function usualServiceForClient(clientId: string): Promise<Result<string | null>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  if (!clientId) return { ok: true, data: null }
  const admin = createAdminClient()
  const [tasks, requests] = await Promise.all([
    admin.from('tasks').select('service_id').eq('client_id', clientId).not('service_id', 'is', null)
      .order('created_at', { ascending: false }).limit(200),
    admin.from('task_requests').select('service_id').eq('client_id', clientId).not('service_id', 'is', null)
      .order('created_at', { ascending: false }).limit(200),
  ])
  const counts = new Map<string, number>()
  for (const r of [...(tasks.data ?? []), ...(requests.data ?? [])]) {
    const id = r.service_id as string
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]
  return { ok: true, data: top ? top[0] : null }
}

export type DiscussEntityType = 'task' | 'project' | 'request' | 'client' | 'plan' | 'plan_item'

/** Conversation types that are auto-created per CRM record, not by a person. */
const ENTITY_CONV_TYPES = ['task', 'project', 'request', 'client', 'plan', 'plan_item']

const ENTITY_TABLE: Record<DiscussEntityType, {
  table: string; labelCol: string; convCol: string; labelSelect?: string
  /** Caller must hold one of these to open the room — see the note below. */
  viewPerms: string[]
}> = {
  task:    { table: 'tasks',            labelCol: 'title',         convCol: 'task_id',
             labelSelect: 'id, title, client_id',
             viewPerms: [PERMS.TASKS_VIEW_ALL, PERMS.TASKS_VIEW_OWN, PERMS.TASKS_VIEW_BY_SERVICE] },
  project: { table: 'ad_projects',      labelCol: 'campaign_name', convCol: 'project_id',
             labelSelect: 'id, campaign_name, client_id',
             viewPerms: [PERMS.ADVERTISING_VIEW] },
  request: { table: 'task_requests',    labelCol: 'title',         convCol: 'request_id',
             labelSelect: 'id, title, client_id',
             viewPerms: [PERMS.REQUESTS_VIEW] },
  client:  { table: 'clients',          labelCol: 'name',          convCol: 'client_id',
             viewPerms: [PERMS.CLIENTS_VIEW] },
  // Social-calendar month plan (migration 026). title is nullable — the label
  // falls back to "<client> — <Mon YYYY>" composed from the joined client.
  plan:    { table: 'social_calendars', labelCol: 'title',         convCol: 'plan_id',
             labelSelect: 'id, title, month, client_id, client:clients(name)',
             viewPerms: [PERMS.SOCIAL_VIEW] },
  // A SINGLE item inside a month plan — one room per post/story, so a debate
  // about one caption doesn't bury the whole month's plan room. The owning
  // client hangs off the parent calendar, not the item, hence the join.
  plan_item: { table: 'social_calendar_items', labelCol: 'title',  convCol: 'plan_item_id',
             labelSelect: 'id, title, scheduled_date, calendar_id, calendar:social_calendars(client_id, month, client:clients(name))',
             viewPerms: [PERMS.SOCIAL_VIEW] },
}

/**
 * The client that owns an entity — used to file the room under that client's
 * channel. Most entities carry `client_id` directly; a plan item inherits it
 * from its parent calendar.
 */
function ownerClientIdOf(entityType: DiscussEntityType, entityId: string, entity: Record<string, unknown>): string | null {
  if (entityType === 'client') return entityId
  if (entityType === 'plan_item') {
    const cal = entity.calendar as { client_id?: string } | { client_id?: string }[] | null
    return (Array.isArray(cal) ? cal[0]?.client_id : cal?.client_id) ?? null
  }
  return (entity.client_id as string | null) ?? null
}

/** Compose a room name for entities whose label column may be empty. */
function entityLabel(entityType: DiscussEntityType, entity: Record<string, unknown>, labelCol: string): string {
  const direct = entity[labelCol]
  if (typeof direct === 'string' && direct.trim()) return direct
  if (entityType === 'plan') {
    const client = entity.client as { name?: string } | { name?: string }[] | null
    const clientName = (Array.isArray(client) ? client[0]?.name : client?.name) ?? 'Plan'
    const month = typeof entity.month === 'string'
      ? new Date(entity.month + 'T00:00:00').toLocaleString('en-IN', { month: 'short', year: 'numeric' })
      : ''
    return `${clientName}${month ? ` — ${month}` : ''}`
  }
  if (entityType === 'plan_item') {
    // An untitled item is still a real card on the calendar; name the room by
    // its date so it's identifiable in the sidebar rather than "plan_item".
    const day = typeof entity.scheduled_date === 'string'
      ? new Date(entity.scheduled_date + 'T00:00:00').toLocaleString('en-IN', { day: 'numeric', month: 'short' })
      : ''
    return day ? `Untitled — ${day}` : 'Untitled item'
  }
  return entityType
}

/**
 * Find (or create) the discussion room for a CRM entity, join the caller,
 * and return the conversation id. Powers the "Discuss" buttons on requests,
 * tasks, advertising projects, clients and social-calendar plans — one live
 * room per entity (unique indexes in migrations 019/026).
 */
export async function getOrCreateEntityConversation(
  entityType: DiscussEntityType,
  entityId: string,
): Promise<Result<{ id: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const cfg = ENTITY_TABLE[entityType]
  if (!cfg) return { ok: false, error: 'Unsupported entity type.' }

  // SECURITY: joining IS the read grant — the RLS in migration 015 authorizes
  // message reads and realtime delivery purely from conversation_members. So
  // chat.access alone must NOT open an arbitrary record's room: the caller
  // needs the same view permission that gates the module the record lives in,
  // or any employee could read a client's strategy discussion by guessing a
  // UUID and calling this action straight from the console.
  const entityGuard = await requireAnyPermission(cfg.viewPerms)
  if (!entityGuard.ok) {
    return { ok: false, error: `You do not have access to ${entityType} records.` }
  }

  // Entity must exist (also yields the room name). Dynamic column → cast.
  const { data: entityRaw } = await admin
    .from(cfg.table).select(cfg.labelSelect ?? `id, ${cfg.labelCol}`).eq('id', entityId).maybeSingle()
  const entity = entityRaw as unknown as Record<string, unknown> | null
  if (!entity) return { ok: false, error: 'Record not found.' }
  const label = entityLabel(entityType, entity, cfg.labelCol)

  // Reuse the linked work thread across plans, requests and tasks.
  // Archived or deleted discussions must be restored from chat first.
  const work: WorkLinks | null = isWorkType(entityType) ? await resolveWorkLinks(admin, entityType, entityId) : null
  // null: a link column is not migrated yet, so the one-record lookup below is used.
  const candidates = work ? await findWorkThreads(admin, work) : null
  let existing: { id: string; archived_at: string | null } | null = null
  if (candidates) {
    const picked = pickThread(candidates)
    if (picked) {
      existing = picked.keep
      if (!picked.keep.archived_at) {
        if (picked.extras.length) await mergeThreads(admin, picked.keep.id, picked.extras.map(t => t.id))
        const stamp = missingLinks(picked.keep, work!)
        if (Object.keys(stamp).length) await admin.from('conversations').update(stamp).eq('id', picked.keep.id)
      }
    }
  } else {
    const { data } = await admin
      .from('conversations')
      .select('id, archived_at')
      .eq('type', entityType)
      .eq(cfg.convCol, entityId)
      .order('archived_at', { ascending: true, nullsFirst: true })
      .limit(1)
      .maybeSingle()
    existing = data
  }

  let convId = existing?.id as string | undefined
  if (convId && existing?.archived_at) {
    return { ok: false, error: 'This discussion is archived or deleted. Restore it from the chat Archive manager before opening it.' }
  }

  // An existing discussion is joined only by admins, moderators and the
  // people the work belongs to (its assignees and creator). Anyone else is
  // added by someone already in it.
  if (convId && !me.isAdmin && !hasPermission(me, 'chat.moderate')) {
    const { data: already } = await admin.from('conversation_members')
      .select('employee_id').eq('conversation_id', convId).eq('employee_id', me.employeeId).maybeSingle()
    if (!already) {
      const { data: room } = await admin.from('conversations')
        .select('type, task_id, request_id, plan_item_id').eq('id', convId).maybeSingle()
      const onTheWork = room ? (await workPeopleIds(admin, room as WorkRoom)).includes(me.employeeId) : false
      if (!onTheWork) return { ok: false, error: SELF_JOIN_REFUSAL }
    }
  }

  if (!convId) {
    // Stamp the owning client so the sidebar can file this discussion under
    // that client's channel instead of one flat "Discussions" pile.
    const ownerClientId = ownerClientIdOf(entityType, entityId, entity)

    const { data: conv, error } = await admin
      .from('conversations')
      .insert({
        type: entityType,
        name: label.slice(0, 80),
        is_private: false,
        [cfg.convCol]: entityId,
        // Every record of the work, so each of their buttons finds this thread.
        ...(candidates ? work : {}),
        ...(entityType !== 'client' && ownerClientId ? { client_id: ownerClientId } : {}),
        created_by: me.employeeId,
      })
      .select('id').single()
    if (error) {
      // Pre-migration degradation: plan rooms need migration 026's plan_id
      // column. PostgREST reports an unknown insert column as PGRST204.
      if (entityType === 'plan' && (error.code === 'PGRST204' || /plan_id/.test(error.message))) {
        return { ok: false, error: 'Plan discussions need migration 026_chat_plan_discussions.sql — run it in the Supabase SQL editor first.' }
      }
      if (entityType === 'plan_item' && (error.code === 'PGRST204' || /plan_item_id/.test(error.message))) {
        return { ok: false, error: 'Per-item discussions need migration 20260806090000_chat_plan_item_discussions.sql — run it in the Supabase SQL editor first.' }
      }
      // Unique-index race: someone created it between our lookup and insert.
      // Only a LIVE room is a valid race winner — an archived hit here would
      // be the zombie case the lookup above already handles.
      const raced = candidates ? pickThread(((await findWorkThreads(admin, work!)) ?? []).filter(t => !t.archived_at))?.keep : null
      const retry = raced ?? (await admin
        .from('conversations').select('id')
        .eq('type', entityType).eq(cfg.convCol, entityId)
        .is('archived_at', null).maybeSingle()).data
      if (!retry) return { ok: false, error: error.message }
      convId = retry.id
    } else {
      convId = conv.id
      void logActivity({
        actorId: me.employeeId, entityType: 'message', entityId: convId,
        action: 'created', category: 'chat', conversationId: convId,
        detail: { label: `Discussion: ${label.slice(0, 50)}` },
      })
    }
  }

  // Auto-join the caller (idempotent) — Discuss = open + become a member.
  // ignoreDuplicates matters: a plain upsert would rewrite role='member' and
  // silently demote an existing owner/moderator of this room.
  await admin.from('conversation_members').upsert(
    { conversation_id: convId, employee_id: me.employeeId, role: 'member' },
    { onConflict: 'conversation_id,employee_id', ignoreDuplicates: true },
  )
  // Un-hide for the caller: opening a room you had hidden brings it back.
  // Separate statement (not part of the upsert payload) so the whole action
  // still works before migration 026 adds the column.
  await admin.from('conversation_members')
    .update({ hidden_at: null })
    .eq('conversation_id', convId).eq('employee_id', me.employeeId)
  // The rest of the team joins too — after the reply, so opening stays quick.
  const teamRoom = convId!
  after(() => joinWorkTeam(admin, teamRoom).then(() => undefined, () => undefined))

  return { ok: true, data: { id: convId! } }
}

function managementError(error: { code?: string; message: string }) {
  if (isManagementSchemaMissing(error)) return 'Chat management is not ready yet. Ask an admin to finish the chat update.'
  if (error.code === '23505') return 'Another active discussion already exists for this item. Open that discussion instead.'
  return error.message
}

/** Authorize against the room on the server; UI capabilities are never trusted. */
async function conversationManagementContext(conversationId: string) {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const { me } = auth
  const admin = createAdminClient()
  const { data: conv, error } = await admin.from('conversations').select('*').eq('id', conversationId).maybeSingle()
  if (error) return { ok: false as const, error: error.message }
  if (!conv) return { ok: false as const, error: 'Conversation not found.' }
  if ((await blockedConversationIds(admin, me.employeeId, [conversationId])).size) {
    return { ok: false as const, error: 'This conversation includes people outside your unit.' }
  }
  const membership = await requireMembership(conversationId, me.employeeId)
  // Global moderators may manage discoverable public channels. They may not
  // guess a private room id to gain authority over someone else's conversation.
  if (!membership.ok && (conv.type !== 'channel' || conv.is_private)) return membership
  if (!membership.ok && conv.department_id) {
    const access = await loadChatAccess(admin, me)
    if (!canSeeDepartmentChannel(access, me.employeeId, conv.department_id)) return { ok: false as const, error: 'This channel belongs to another department.' }
  }
  const canModerate = me.isAdmin || hasPermission(me, 'chat.moderate')
  if (!canManageConversation({ type: conv.type, isMember: membership.ok, role: membership.ok ? membership.role : null,
    isCreator: conv.created_by === me.employeeId, canModerate })) {
    return { ok: false as const, error: 'Only the chat owner, a moderator, or an admin can manage this conversation.' }
  }
  return { ok: true as const, me, admin, conv }
}

/** Rename a shared chat title, or a private label for the caller's direct chat. */
/**
 * Keep every picture sent to this room in full quality (beside the small copy
 * the chat shows), so Save HD works on all of them: client rooms and print
 * work. The same people who can rename the room can set it.
 */
export async function setConversationKeepOriginals(conversationId: string, on: boolean): Promise<Result<null>> {
  const ctx = await conversationManagementContext(conversationId)
  if (!ctx.ok) return ctx
  const { error } = await ctx.admin.from('conversations').update({ keep_originals: on === true }).eq('id', conversationId)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

/**
 * A one-time address to upload a picture for this room. Only the people who can
 * rename the room may; the path is chosen here, inside the room's own folder.
 * The picture is made small on the device first; setRoomPicture saves it.
 */
export async function createRoomPictureUploadUrl(conversationId: string): Promise<Result<{ token: string; storagePath: string; publicUrl: string }>> {
  const ctx = await conversationManagementContext(conversationId)
  if (!ctx.ok) return ctx
  if (ctx.conv.type === 'dm') return { ok: false, error: 'A direct chat shows the person’s own picture.' }
  if (ctx.conv.deleted_at) return { ok: false, error: 'Restore this conversation first.' }
  const storagePath = roomPictureStoragePath(conversationId, crypto.randomUUID())
  const { data, error } = await ctx.admin.storage.from(AVATAR_BUCKET).createSignedUploadUrl(storagePath)
  if (error || !data) return { ok: false, error: 'Could not start the upload. Try again.' }
  const { data: pub } = ctx.admin.storage.from(AVATAR_BUCKET).getPublicUrl(storagePath)
  return { ok: true, data: { token: data.token, storagePath, publicUrl: pub.publicUrl } }
}

/** Save (or with null, remove) the room's picture. Only a picture in this room's own folder is accepted. */
export async function setRoomPicture(conversationId: string, url: string | null): Promise<Result<null>> {
  const ctx = await conversationManagementContext(conversationId)
  if (!ctx.ok) return ctx
  if (ctx.conv.type === 'dm') return { ok: false, error: 'A direct chat shows the person’s own picture.' }
  if (ctx.conv.deleted_at) return { ok: false, error: 'Restore this conversation first.' }
  if (url !== null && roomPictureOwner(url, process.env.NEXT_PUBLIC_SUPABASE_URL) !== conversationId.toLowerCase()) {
    return { ok: false, error: 'That picture could not be used. Upload it again.' }
  }
  const { error } = await ctx.admin.from('conversations').update({ picture_url: url }).eq('id', conversationId)
  if (error) return { ok: false, error: managementError(error) }
  return { ok: true, data: null }
}

export async function renameConversation(conversationId: string, name: string): Promise<Result<null>> {
  const context = await conversationManagementContext(conversationId)
  if (!context.ok) return context
  const { admin, me, conv } = context
  const valid = conv.type === 'dm' && typeof name === 'string' && !name.trim()
    ? { ok: true as const, name: null } : validateConversationName(name)
  if (!valid.ok) return valid
  if (conv.deleted_at) return { ok: false, error: 'Restore this conversation before renaming it.' }
  if (conv.type === 'dm') {
    const { data: preference, error: readError } = await admin.from('chat_conversation_preferences')
      .select('deleted_at').eq('conversation_id', conversationId).eq('employee_id', me.employeeId).maybeSingle()
    if (readError) return { ok: false, error: managementError(readError) }
    if (preference?.deleted_at) return { ok: false, error: 'Restore this conversation before renaming it.' }
    const { error } = await admin.from('chat_conversation_preferences').upsert({
      conversation_id: conversationId, employee_id: me.employeeId, custom_name: valid.name,
    }, { onConflict: 'conversation_id,employee_id' })
    if (error) return { ok: false, error: managementError(error) }
    // Do not copy a private alias into the shared activity timeline.
  } else {
    const shared = standardRoomName(valid.name)
    if (!shared) return { ok: false, error: 'Enter a conversation name.' }
    const { error } = await admin.from('conversations').update({ name: shared }).eq('id', conversationId).is('deleted_at', null)
    if (error) return { ok: false, error: managementError(error) }
    void logActivity({ actorId: me.employeeId, entityType: 'message', entityId: conversationId,
      action: 'renamed', category: 'chat', conversationId, detail: { label: shared, previousName: conv.name } })
  }
  return { ok: true, data: null }
}

/**
 * Change what kind of room a chat is after it was made: a team channel that
 * is really a client's, a channel that should be a department's, and so on.
 * The same people who can rename the room can do it. Messages and members
 * stay as they are; a private room stays private.
 */
export async function changeConversationType(conversationId: string, input: {
  kind: RoomKind; clientId?: string | null; departmentId?: string | null
}): Promise<Result<{ category: RoomKind; clientId: string | null; departmentId: string | null; isPrivate: boolean }>> {
  const context = await conversationManagementContext(conversationId)
  if (!context.ok) return context
  const { admin, me, conv } = context
  if (!canChangeRoomKind(conv)) return { ok: false, error: 'This kind of chat cannot be changed to another type.' }
  if (conv.deleted_at || conv.archived_at) return { ok: false, error: 'Restore this conversation before changing its type.' }
  const change = roomKindPatch(input)
  if (!change.ok) return change
  const { patch } = change

  if (patch.category === 'client') {
    if (!isUuid(patch.client_id!)) return { ok: false, error: 'Choose the client this chat is for.' }
    const { data: client } = await admin.from('clients').select('id').eq('id', patch.client_id!).maybeSingle()
    if (!client) return { ok: false, error: 'That client was not found.' }
    // One live room per client, as when a client room is made.
    const { data: other } = await admin.from('conversations').select('id')
      .eq('type', 'channel').eq('category', 'client').eq('client_id', patch.client_id!)
      .is('archived_at', null).is('deleted_at', null).neq('id', conversationId).limit(1).maybeSingle()
    if (other) return { ok: false, error: 'This client already has a chat. Use that one, or archive it first.' }
  }
  if (patch.department_id) {
    if (!isUuid(patch.department_id)) return { ok: false, error: 'Choose a department.' }
    const { data: department } = await admin.from('service_categories').select('id').eq('id', patch.department_id).maybeSingle()
    if (!department) return { ok: false, error: 'That department was not found.' }
    // As when making one: a department room only for a department I am in.
    if (!me.isAdmin && patch.department_id !== conv.department_id) {
      const mine = (await loadDepartmentsByEmployee(admin)).get(me.employeeId)
      if (!mine?.has(patch.department_id)) return { ok: false, error: 'You can only choose a department you are in.' }
    }
  }

  const { error } = await admin.from('conversations').update(patch).eq('id', conversationId).is('deleted_at', null)
  if (error) {
    if (error.code === '23505') return { ok: false, error: 'This client already has a chat. Use that one, or archive it first.' }
    return { ok: false, error: managementError(error) }
  }
  void logActivity({ actorId: me.employeeId, entityType: 'message', entityId: conversationId,
    action: 'updated', category: 'chat', conversationId,
    detail: { label: conv.name, typeFrom: conv.category ?? 'general', typeTo: patch.category, clientId: patch.client_id } })
  return { ok: true, data: { category: patch.category, clientId: patch.client_id, departmentId: patch.department_id, isPrivate: patch.is_private ?? !!conv.is_private } }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function myClearedAt(admin: any, employeeId: string, conversationId: string): Promise<string | null> {
  const { data } = await admin.from('chat_conversation_preferences').select('cleared_at')
    .eq('conversation_id', conversationId).eq('employee_id', employeeId).maybeSingle()
  return (data?.cleared_at as string | null | undefined) ?? null
}

/**
 * Clear chat — for me only. Everything said so far is hidden from my view of
 * this chat; nobody else's changes, and nothing is deleted, so it can be
 * undone for CLEAR_UNDO_DAYS (undoClearChat). Also marks the chat read.
 */
export async function clearChat(conversationId: string): Promise<Result<{ clearedAt: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const previous = await myClearedAt(admin, me.employeeId, conversationId)
  const clearedAt = new Date().toISOString()
  const { error } = await admin.from('chat_conversation_preferences').upsert({
    conversation_id: conversationId, employee_id: me.employeeId, cleared_at: clearedAt, cleared_prev_at: previous,
  }, { onConflict: 'conversation_id,employee_id' })
  if (error) return { ok: false, error: managementError(error) }
  await writeRead(admin, me.employeeId, conversationId)
  return { ok: true, data: { clearedAt } }
}

/** Bring back what the latest Clear chat hid, within CLEAR_UNDO_DAYS of it. */
export async function undoClearChat(conversationId: string): Promise<Result<{ clearedAt: string | null }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const { data, error: readError } = await admin.from('chat_conversation_preferences').select('cleared_at, cleared_prev_at')
    .eq('conversation_id', conversationId).eq('employee_id', me.employeeId).maybeSingle()
  if (readError) return { ok: false, error: managementError(readError) }
  if (!data?.cleared_at) return { ok: false, error: 'This chat has not been cleared.' }
  if (!canUndoClear(data.cleared_at as string)) return { ok: false, error: `A clear can be undone for ${CLEAR_UNDO_DAYS} days only.` }
  const back = (data.cleared_prev_at as string | null) ?? null
  const { error } = await admin.from('chat_conversation_preferences')
    .update({ cleared_at: back, cleared_prev_at: null })
    .eq('conversation_id', conversationId).eq('employee_id', me.employeeId)
  if (error) return { ok: false, error: managementError(error) }
  return { ok: true, data: { clearedAt: back } }
}

/** Archive is personal for DMs; shared rooms become read-only for everyone. */
export async function archiveConversation(conversationId: string): Promise<Result<null>> {
  return changeConversationState(conversationId, 'archived')
}

/** Soft delete retains messages and membership; it can be undone in the manager. */
export async function deleteConversation(conversationId: string): Promise<Result<null>> {
  return changeConversationState(conversationId, 'deleted')
}

export async function restoreConversation(conversationId: string): Promise<Result<null>> {
  // A shared room that only I have archived (finished work is archived for
  // each member by itself): bring it back for me. Any member may.
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data: conv } = await admin.from('conversations').select('type, archived_at, deleted_at').eq('id', conversationId).maybeSingle()
  if (conv && conv.type !== 'dm' && !conv.archived_at && !conv.deleted_at) {
    const membership = await requireMembership(conversationId, auth.me.employeeId)
    if (!membership.ok) return membership
    const { error } = await admin.from('chat_conversation_preferences')
      .update({ archived_at: null, auto_archived: false })
      .eq('conversation_id', conversationId).eq('employee_id', auth.me.employeeId)
    if (error) return { ok: false, error: managementError(error) }
    return { ok: true, data: null }
  }
  return changeConversationState(conversationId, 'active')
}

async function changeConversationState(conversationId: string, next: ConversationState): Promise<Result<null>> {
  const context = await conversationManagementContext(conversationId)
  if (!context.ok) return context
  const { admin, me, conv } = context
  const now = new Date().toISOString()
  if (conv.type === 'dm') {
    const { data: preference, error: readError } = await admin.from('chat_conversation_preferences')
      .select('archived_at, deleted_at').eq('conversation_id', conversationId).eq('employee_id', me.employeeId).maybeSingle()
    if (readError) return { ok: false, error: managementError(readError) }
    if (next === 'archived' && preference?.deleted_at) return { ok: false, error: 'Restore this deleted chat before archiving it.' }
    // Old globally archived DMs cannot be revived on behalf of the other party.
    if (conv.archived_at || conv.deleted_at) return { ok: false, error: 'This direct chat was closed for everyone. Start a new direct chat instead.' }
    const { error } = await admin.from('chat_conversation_preferences').upsert({
      conversation_id: conversationId, employee_id: me.employeeId,
      archived_at: next === 'archived' ? preference?.archived_at ?? now : null,
      deleted_at: next === 'deleted' ? preference?.deleted_at ?? now : null,
    }, { onConflict: 'conversation_id,employee_id' })
    if (error) return { ok: false, error: managementError(error) }
    if (next === 'active') {
      const { error: hiddenError } = await admin.from('conversation_members').update({ hidden_at: null })
        .eq('conversation_id', conversationId).eq('employee_id', me.employeeId)
      if (hiddenError) return { ok: false, error: hiddenError.message }
    }
  } else {
    if (next === 'archived' && conv.deleted_at) return { ok: false, error: 'Restore this deleted conversation before archiving it.' }
    const { error } = await admin.from('conversations').update({
      archived_at: next === 'active' ? null : conv.archived_at ?? now,
      deleted_at: next === 'deleted' ? conv.deleted_at ?? now : null,
    }).eq('id', conversationId)
    if (error) return { ok: false, error: managementError(error) }
    void logActivity({ actorId: me.employeeId, entityType: 'message', entityId: conversationId,
      action: next === 'active' ? 'restored' : next, category: 'chat', conversationId,
      detail: { label: (conv.name ?? 'Conversation').slice(0, 80) } })
  }
  return { ok: true, data: null }
}

export async function addMembersToConversation(conversationId: string, targetEmployeeIds: string[]): Promise<Result<void>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me

  // Must be a member to add someone.
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership

  // Only real ids, each once, and not hundreds in one go.
  targetEmployeeIds = [...new Set((Array.isArray(targetEmployeeIds) ? targetEmployeeIds : []).filter(isUuid))]
  if (targetEmployeeIds.length === 0) return { ok: true, data: undefined }
  if (targetEmployeeIds.length > 50) return { ok: false, error: 'Add up to 50 people at a time.' }

  const admin = createAdminClient()
  const { data: conv } = await admin.from('conversations').select('type, category, archived_at, deleted_at').eq('id', conversationId).single()
  if (!conv) return { ok: false, error: 'Conversation not found.' }
  if (conv.type === 'dm') return { ok: false, error: 'Cannot add members to a direct message.' }
  if (conv.category === 'self') return { ok: false, error: 'Your notes are private to you.' }
  if (conv.archived_at || conv.deleted_at) return { ok: false, error: 'This conversation is archived. Restore it first.' }

  // Filter out existing members
  const { data: existing } = await admin.from('conversation_members')
    .select('employee_id')
    .eq('conversation_id', conversationId)
    .in('employee_id', targetEmployeeIds)
  
  const existingSet = new Set(existing?.map(e => e.employee_id) ?? [])
  // You can only bring in people you are allowed to chat with.
  const access = await loadChatAccess(admin, me)
  const toAdd = targetEmployeeIds.filter(id => !existingSet.has(id) && canChat(access, me.employeeId, id))
  
  if (toAdd.length === 0) return { ok: true, data: undefined }

  const { error } = await admin.from('conversation_members').insert(
    toAdd.map(id => ({
      conversation_id: conversationId,
      employee_id: id,
      role: 'member'
    }))
  )
  if (error) return { ok: false, error: error.message }

  // System message — CQIDs only. This body is PERSISTED to messages.body and
  // shown to every participant forever, so a real name here is a permanent
  // leak that no render-time privacy mask can undo.
  const { data: targets } = await admin.from('employees').select('cqid').in('id', toAdd)
  const targetCqids = targets?.map(t => t.cqid).filter(Boolean).join(' and ') || 'new members'
  const body = `${me.cqid} added ${targetCqids} to this conversation.`
  
  await admin.from('messages').insert({
    conversation_id: conversationId,
    sender_id: me.employeeId,
    body,
    kind: 'system'
  })

  return { ok: true, data: undefined }
}

export async function removeMemberFromConversation(conversationId: string, targetEmployeeId: string): Promise<Result<void>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me

  const myMembership = await requireMembership(conversationId, me.employeeId)
  if (!myMembership.ok) return myMembership
  
  const isSelf = me.employeeId === targetEmployeeId
  
  if (!isSelf) {
    if (myMembership.role === 'member') {
      return { ok: false, error: 'You do not have permission to remove members.' }
    }
    const targetMembership = await requireMembership(conversationId, targetEmployeeId)
    if (!targetMembership.ok) return { ok: true, data: undefined } 
    if (targetMembership.role === 'owner') {
      return { ok: false, error: 'Cannot remove the conversation owner.' }
    }
    if (myMembership.role === 'moderator' && targetMembership.role === 'moderator') {
      return { ok: false, error: 'Moderators cannot remove other moderators.' }
    }
  }

  const admin = createAdminClient()
  const { data: conv } = await admin.from('conversations').select('type').eq('id', conversationId).single()
  if (conv?.type === 'dm') return { ok: false, error: 'Cannot leave a direct message. Delete it instead.' }

  const { error } = await admin.from('conversation_members')
    .delete()
    .eq('conversation_id', conversationId)
    .eq('employee_id', targetEmployeeId)
    
  if (error) return { ok: false, error: error.message }
  
  // CQIDs only — see the note in addMembers: this body is persisted.
  let body = ''
  if (isSelf) {
    body = `${me.cqid} left the conversation.`
  } else {
    const { data: target } = await admin.from('employees').select('cqid').eq('id', targetEmployeeId).single()
    body = `${me.cqid} removed ${target?.cqid ?? 'a member'} from this conversation.`
  }
  
  await admin.from('messages').insert({
    conversation_id: conversationId,
    sender_id: me.employeeId,
    body,
    kind: 'system'
  })

  return { ok: true, data: undefined }
}
