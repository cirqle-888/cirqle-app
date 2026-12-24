'use server'

/**
 * Chat — the WhatsApp/Slack conveniences added on top of chat/actions.ts:
 * pin and mute a chat, star and pin messages, forward, shared media, polls,
 * scheduled messages, and the admin's rules for who may chat with whom.
 *
 * Same pattern as actions.ts: check the caller, then write with the service
 * role. Pins, poll tallies and link previews are written into
 * messages.metadata, so every open client hears about them through the
 * realtime UPDATE it already listens to.
 */

import { readWorkRef, WORK_STATUS_LABEL, type WorkRef } from '@/lib/chat/work-link'
import { loadOfficeSide, loadReceiptRules } from '@/lib/chat/receipts-hidden-load'
import type { ReceiptRule } from '@/lib/chat/receipts-hidden'
import { after } from 'next/server'
import { stableSignedUrls } from '@/lib/storage/stable-signed-urls'
import { isR2Path } from '@/lib/chat/attachment-store'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireChatUser, requireChatWriter, requireMembership, requireCanPost, requireConversationOpen, requirePostAccess } from '@/lib/chat/guards'
import { hasPermission } from '@/lib/permissions/check'
import { departmentSlug } from '@/lib/chat/mentions'
import { loadChatAccess, loadChatAccessRules, loadDepartmentsByEmployee } from '@/lib/chat/access-load'
import { canChat, type ChatAccessMode, type ChatAccessRule } from '@/lib/chat/access'
import { buildPoll, readPoll, tallyVotes, type PollData } from '@/lib/chat/polls'
import { buildSuperReactions, isSuperKind, superKindOf, superReactionKey, SUPER_REACTION_PREFIX, type SuperReaction } from '@/lib/chat/super-reactions'
import { extractUrls } from '@/lib/chat/links'
import { pushToConversation } from '@/lib/chat/notify'
import { deliverReminder } from '@/lib/chat/reminders'
import { postReminder, validateReminder } from '@/lib/chat/reminder-text'
import { upcomingPosts } from '@/lib/mcp/social-actions'
import { blockedConversationIds } from '@/lib/chat/unit-lines'
import { logActivity } from '@/lib/activity/log'
import { currentFocus, focusEndLine, type FocusRef } from '@/lib/chat/focus'
import { focusForThread, sayFocusStarted, type FocusRoom } from '@/lib/chat/focus-server'

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

// ── My settings for one chat ──────────────────────────────────────────────────

/** Pin a chat to the top of my list (or unpin). Follows me to every device. */
export async function setConversationPinned(conversationId: string, pinned: boolean): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const { error } = await createAdminClient()
    .from('conversation_members')
    .update({ pinned_at: pinned ? new Date().toISOString() : null })
    .eq('conversation_id', conversationId).eq('employee_id', auth.me.employeeId)
  if (error) return { ok: false, error: /pinned_at/.test(error.message) ? 'Pinning needs the chat upgrade migration.' : error.message }
  return { ok: true, data: null }
}

export type NotifyLevel = 'all' | 'mentions' | 'none'

/** all = every message · mentions = only when I am mentioned · none = muted. */
export async function setConversationNotify(conversationId: string, level: NotifyLevel): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  if (!['all', 'mentions', 'none'].includes(level)) return { ok: false, error: 'Unknown setting.' }
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const { error } = await createAdminClient()
    .from('conversation_members')
    .update({ notify_level: level })
    .eq('conversation_id', conversationId).eq('employee_id', auth.me.employeeId)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

// ── Starred + pinned messages ─────────────────────────────────────────────────

export interface SavedMessage {
  id: string
  conversationId: string
  conversationName: string | null
  conversationType: string
  senderName: string | null
  senderCqid: string | null
  body: string
  kind: string
  createdAt: string
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toSaved(r: any): SavedMessage {
  const sender = Array.isArray(r.sender) ? r.sender[0] : r.sender
  const conv = Array.isArray(r.conversation) ? r.conversation[0] : r.conversation
  return {
    id: r.id,
    conversationId: r.conversation_id,
    conversationName: conv?.name ?? null,
    conversationType: conv?.type ?? 'channel',
    senderName: null,
    senderCqid: sender?.cqid ?? null,
    body: r.kind === 'voice' ? ((r.metadata?.transcript as string | undefined) ?? 'Voice message') : (r.body || (r.kind === 'file' ? 'File' : '')),
    kind: r.kind ?? 'text',
    createdAt: r.created_at,
  }
}

const SAVED_SELECT = 'id, conversation_id, body, kind, metadata, created_at, deleted_at, sender:sender_id(cqid), conversation:conversation_id(name, type)'

/** Star a message for myself (or remove the star). Returns the new state. */
export async function toggleStar(messageId: string): Promise<Result<{ starred: boolean }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages').select('id, conversation_id').eq('id', messageId).maybeSingle()
  if (!msg) return { ok: false, error: 'Message not found.' }
  const membership = await requireMembership(msg.conversation_id, me.employeeId)
  if (!membership.ok) return membership

  const { data: existing, error: readErr } = await admin.from('message_stars')
    .select('message_id').eq('message_id', messageId).eq('employee_id', me.employeeId).maybeSingle()
  if (readErr) return { ok: false, error: 'Starring needs the chat upgrade migration.' }
  if (existing) {
    await admin.from('message_stars').delete().eq('message_id', messageId).eq('employee_id', me.employeeId)
    return { ok: true, data: { starred: false } }
  }
  const { error } = await admin.from('message_stars')
    .insert({ message_id: messageId, employee_id: me.employeeId, conversation_id: msg.conversation_id })
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: { starred: true } }
}

/** Ids of the messages I starred in one conversation — to draw the star on them. */
export async function listStarredIds(conversationId: string): Promise<Result<string[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const { data, error } = await createAdminClient().from('message_stars')
    .select('message_id').eq('employee_id', auth.me.employeeId).eq('conversation_id', conversationId)
  if (error) return { ok: true, data: [] }
  return { ok: true, data: (data ?? []).map(r => r.message_id as string) }
}

/** Everything I starred, newest first — only from chats I am still in. */
export async function listStarred(): Promise<Result<SavedMessage[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const [{ data: stars, error }, { data: memberships }] = await Promise.all([
    admin.from('message_stars').select('message_id, created_at')
      .eq('employee_id', auth.me.employeeId).order('created_at', { ascending: false }).limit(100),
    admin.from('conversation_members').select('conversation_id').eq('employee_id', auth.me.employeeId),
  ])
  if (error || !stars?.length) return { ok: true, data: [] }
  const memberOf = (memberships ?? []).map(m => m.conversation_id as string)
  const closed = await blockedConversationIds(admin, auth.me.employeeId, memberOf)
  const mine = new Set(memberOf.filter(id => !closed.has(id)))
  const { data: rows } = await admin.from('messages').select(SAVED_SELECT).in('id', stars.map(s => s.message_id))
  const byId = new Map((rows ?? []).filter(r => !r.deleted_at && mine.has(r.conversation_id)).map(r => [r.id as string, toSaved(r)]))
  return { ok: true, data: stars.map(s => byId.get(s.message_id as string)).filter((m): m is SavedMessage => !!m) }
}

/** Pin a message for everyone in the chat (or unpin). Any member may. */
export async function togglePinMessage(messageId: string): Promise<Result<{ pinned: boolean }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages')
    .select('id, conversation_id, metadata, deleted_at').eq('id', messageId).maybeSingle()
  if (!msg || msg.deleted_at) return { ok: false, error: 'Message not found.' }
  const [membership, live] = await Promise.all([
    requireMembership(msg.conversation_id, me.employeeId),
    requireConversationOpen(msg.conversation_id, me.employeeId, admin),
  ])
  if (!membership.ok) return membership
  if (!live.ok) return live

  const metadata = { ...((msg.metadata as Record<string, unknown>) ?? {}) }
  const wasPinned = !!metadata.pinned
  if (wasPinned) delete metadata.pinned
  else metadata.pinned = { byId: me.employeeId, by: me.cqid, at: new Date().toISOString() }
  const { error } = await admin.from('messages').update({ metadata }).eq('id', messageId)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: { pinned: !wasPinned } }
}

export async function listPinnedMessages(conversationId: string): Promise<Result<SavedMessage[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const { data, error } = await createAdminClient().from('messages')
    .select(SAVED_SELECT)
    .eq('conversation_id', conversationId).is('deleted_at', null)
    .not('metadata->pinned', 'is', null)
    .order('created_at', { ascending: false }).limit(50)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: (data ?? []).map(toSaved) }
}

// ── Forward ───────────────────────────────────────────────────────────────────

/**
 * Forward messages into other chats. Text, files and voice notes can be
 * forwarded; approvals, polls and system lines cannot. A forwarded file points
 * at the same stored file — nothing is copied or re-uploaded.
 */
export async function forwardMessages(messageIds: string[], targetConversationIds: string[]): Promise<Result<{ sent: number }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const ids = [...new Set(messageIds)].slice(0, 20)
  const targets = [...new Set(targetConversationIds)].slice(0, 10)
  if (!ids.length || !targets.length) return { ok: false, error: 'Pick a message and at least one chat.' }

  const admin = createAdminClient()
  const [{ data: memberships }, { data: sources }] = await Promise.all([
    admin.from('conversation_members').select('conversation_id').eq('employee_id', me.employeeId),
    admin.from('messages')
      .select('id, conversation_id, body, kind, metadata, deleted_at, created_at')
      .in('id', ids).order('created_at', { ascending: true }),
  ])
  const memberOf = (memberships ?? []).map(m => m.conversation_id as string)
  const closed = await blockedConversationIds(admin, me.employeeId, memberOf)
  const mine = new Set(memberOf.filter(id => !closed.has(id)))
  const usable = (sources ?? []).filter(m =>
    !m.deleted_at && mine.has(m.conversation_id) && ['text', 'file', 'voice'].includes(m.kind)
    && !(m.metadata as Record<string, unknown> | null)?.poll)
  if (!usable.length) return { ok: false, error: 'These messages cannot be forwarded.' }

  const { data: convs } = await admin.from('conversations')
    .select('*, members:conversation_members(employee_id, role)').in('id', targets)
  const mayModerate = me.isAdmin || hasPermission(me, 'chat.moderate')
  const liveTargets = (convs ?? []).filter(c => {
    if (!mine.has(c.id) || c.archived_at || c.deleted_at) return false
    if (c.posting !== 'admins' || mayModerate) return true
    const myRole = ((c.members ?? []) as { employee_id: string; role: string }[]).find(m => m.employee_id === me.employeeId)?.role
    return myRole === 'owner' || myRole === 'moderator'
  })
  if (!liveTargets.length) return { ok: false, error: 'You are not a member of those chats.' }
  for (const target of liveTargets) {
    const live = await requireConversationOpen(target.id, me.employeeId, admin)
    if (!live.ok) return live
  }

  // A direct chat the admin has closed stays closed for forwards too.
  const dmTargets = liveTargets.filter(c => c.type === 'dm')
  if (dmTargets.length) {
    const access = await loadChatAccess(admin, me)
    for (const c of dmTargets) {
      const other = ((c.members ?? []) as { employee_id: string }[]).find(m => m.employee_id !== me.employeeId)?.employee_id
      if (other && !canChat(access, me.employeeId, other)) {
        return { ok: false, error: 'One of those direct chats is not open to you.' }
      }
    }
  }

  const { data: attachments } = await admin.from('message_attachments')
    .select('message_id, storage_path, file_name, mime_type, size_bytes').in('message_id', usable.map(m => m.id))

  let sent = 0
  for (const target of liveTargets) {
    for (const src of usable) {
      const meta = (src.metadata ?? {}) as Record<string, unknown>
      const metadata: Record<string, unknown> = { forwarded: true }
      if (src.kind === 'voice') {
        for (const k of ['durationMs', 'peaks', 'transcript', 'transcriptStatus']) if (meta[k] !== undefined) metadata[k] = meta[k]
      }
      if (meta.linkPreview) metadata.linkPreview = meta.linkPreview
      const { data: msg, error } = await admin.from('messages')
        .insert({ conversation_id: target.id, sender_id: me.employeeId, body: src.body ?? '', kind: src.kind, metadata })
        .select('id, created_at').single()
      if (error || !msg) continue
      const files = (attachments ?? []).filter(a => a.message_id === src.id)
      if (files.length) {
        await admin.from('message_attachments').insert(files.map(a => ({
          message_id: msg.id, storage_path: a.storage_path, file_name: a.file_name,
          mime_type: a.mime_type, size_bytes: a.size_bytes,
        })))
      }
      sent++
    }
    void admin.from('conversation_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', target.id).eq('employee_id', me.employeeId).then(undefined, () => {})
    const first = usable[0]
    const preview = first.kind === 'voice' ? '🎤 Voice message' : first.kind === 'file' ? '📎 File' : (first.body ?? '')
    after(() => pushToConversation(admin, target.id, me.employeeId, me.cqid, preview))
  }
  return { ok: true, data: { sent } }
}

// ── Media, files and links of one chat ────────────────────────────────────────

export interface SharedFile {
  attachmentId: string
  messageId: string
  fileName: string
  mimeType: string | null
  sizeBytes: number | null
  createdAt: string
  senderCqid: string | null
  /** Signed for an hour — images only, so the grid can show them. */
  url: string | null
  /** A link that saves the kept original, when the sender sent full quality. */
  originalUrl?: string | null
  originalSizeBytes?: number | null
}
export interface SharedLink { messageId: string; url: string; createdAt: string; senderCqid: string | null; title: string | null }

export async function listSharedContent(conversationId: string): Promise<Result<{ media: SharedFile[]; files: SharedFile[]; links: SharedLink[] }>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()

  const [{ data: atts }, { data: linkRows }] = await Promise.all([
    admin.from('message_attachments')
      .select('id, storage_path, original_storage_path, original_size_bytes, file_name, mime_type, size_bytes, message:message_id!inner(id, conversation_id, kind, deleted_at, created_at, sender:sender_id(cqid))')
      .eq('message.conversation_id', conversationId).is('message.deleted_at', null)
      .order('created_at', { ascending: false }).limit(120),
    admin.from('messages')
      .select('id, body, metadata, created_at, sender:sender_id(cqid)')
      .eq('conversation_id', conversationId).is('deleted_at', null).ilike('body', '%http%')
      .order('created_at', { ascending: false }).limit(80),
  ])

  const media: SharedFile[] = [], files: SharedFile[] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const a of (atts ?? []) as any[]) {
    const msg = Array.isArray(a.message) ? a.message[0] : a.message
    if (!msg || msg.kind === 'voice') continue
    const sender = Array.isArray(msg.sender) ? msg.sender[0] : msg.sender
    const item: SharedFile & { path: string; originalPath: string | null } = {
      attachmentId: a.id, messageId: msg.id, fileName: a.file_name, mimeType: a.mime_type, sizeBytes: a.size_bytes,
      createdAt: msg.created_at, senderCqid: sender?.cqid ?? null, url: null, path: a.storage_path,
      originalPath: a.original_storage_path ?? null, originalSizeBytes: a.original_size_bytes ?? null,
    }
    if ((a.mime_type ?? '').startsWith('image/') && media.length < 40) media.push(item)
    else files.push(item)
  }
  // The pictures as shown: the same reused links the chat itself hands out,
  // signed together — the browser already has these files if the chat was open.
  const shownByPath = await stableSignedUrls('chat-attachments', admin.storage.from('chat-attachments'),
    media.map(m => (m as SharedFile & { path: string }).path).filter(p => !isR2Path(p)))
  await Promise.all(media.map(async m => {
    const item = m as SharedFile & { path: string; originalPath: string | null }
    const [shown, original] = await Promise.all([
      shownByPath.has(item.path)
        ? Promise.resolve({ data: { signedUrl: shownByPath.get(item.path)! } })
        : admin.storage.from('chat-attachments').createSignedUrl(item.path, 3600),
      // The kept original, as a link that saves (R2 holds only files over 10 MB, which pictures are not).
      item.originalPath ? admin.storage.from('chat-attachments').createSignedUrl(item.originalPath, 3600, { download: item.fileName }) : Promise.resolve({ data: null }),
    ])
    m.url = shown.data?.signedUrl ?? null
    m.originalUrl = original.data?.signedUrl ?? null
  }))
  const strip = (list: SharedFile[]) => list.map(({ ...f }) => { delete (f as { path?: string }).path; delete (f as { originalPath?: string | null }).originalPath; return f })

  const links: SharedLink[] = []
  for (const r of linkRows ?? []) {
    const sender = Array.isArray(r.sender) ? r.sender[0] : r.sender
    const preview = (r.metadata as { linkPreview?: { url?: string; title?: string } } | null)?.linkPreview
    for (const url of extractUrls(r.body ?? '')) {
      links.push({
        messageId: r.id, url, createdAt: r.created_at,
        senderCqid: (sender as { cqid?: string } | null)?.cqid ?? null,
        title: preview?.title && links.every(l => l.messageId !== r.id) ? preview.title : null,
      })
    }
  }
  return { ok: true, data: { media: strip(media), files: strip(files), links: links.slice(0, 100) } }
}

// ── Polls ─────────────────────────────────────────────────────────────────────

export async function createPoll(conversationId: string, question: string, options: string[], multi: boolean): Promise<Result<{ id: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const mayPost = await requireCanPost(me, conversationId, membership.role)
  if (!mayPost.ok) return mayPost
  const built = buildPoll(question, options, multi)
  if (!built.ok) return built

  const admin = createAdminClient()
  const { data: conv } = await admin.from('conversations').select('archived_at').eq('id', conversationId).maybeSingle()
  if (!conv || conv.archived_at) return { ok: false, error: 'This conversation is archived or deleted. Restore it before posting.' }
  const { data, error } = await admin.from('messages')
    // The question is the body, so search and the chat list preview both find it.
    .insert({ conversation_id: conversationId, sender_id: me.employeeId, body: built.poll.question, kind: 'text', metadata: { poll: built.poll } })
    .select('id').single()
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not create the poll.' }
  after(() => pushToConversation(admin, conversationId, me.employeeId, me.cqid, `📊 ${built.poll.question}`))
  return { ok: true, data: { id: data.id } }
}

/** Set my vote. `optionIds` replaces whatever I chose before; empty removes my vote. */
export async function votePoll(messageId: string, optionIds: string[]): Promise<Result<PollData>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages')
    .select('id, conversation_id, metadata, deleted_at').eq('id', messageId).maybeSingle()
  if (!msg || msg.deleted_at) return { ok: false, error: 'Poll not found.' }
  const [membership, live] = await Promise.all([
    requireMembership(msg.conversation_id, me.employeeId),
    requireConversationOpen(msg.conversation_id, me.employeeId, admin),
  ])
  if (!membership.ok) return membership
  if (!live.ok) return live
  const poll = readPoll((msg.metadata as Record<string, unknown>) ?? {})
  if (!poll) return { ok: false, error: 'Poll not found.' }

  const valid = new Set(poll.options.map(o => o.id))
  let chosen = [...new Set(optionIds)].filter(id => valid.has(id))
  if (!poll.multi) chosen = chosen.slice(0, 1)

  const { error: delErr } = await admin.from('message_poll_votes').delete().eq('message_id', messageId).eq('employee_id', me.employeeId)
  if (delErr) return { ok: false, error: 'Polls need the chat upgrade migration.' }
  if (chosen.length) {
    const { error } = await admin.from('message_poll_votes')
      .insert(chosen.map(option_id => ({ message_id: messageId, employee_id: me.employeeId, option_id })))
    if (error) return { ok: false, error: error.message }
  }
  // Re-count from the votes table every time, so two people voting at once
  // can never leave a wrong total behind — the next count corrects it.
  const { data: rows } = await admin.from('message_poll_votes').select('employee_id, option_id').eq('message_id', messageId)
  const next: PollData = { ...poll, votes: tallyVotes(poll, (rows ?? []) as { employee_id: string; option_id: string }[]) }
  const { data: fresh } = await admin.from('messages').select('metadata').eq('id', messageId).maybeSingle()
  await admin.from('messages')
    .update({ metadata: { ...((fresh?.metadata as Record<string, unknown>) ?? {}), poll: next } })
    .eq('id', messageId)
  return { ok: true, data: next }
}

// ── Super reactions ───────────────────────────────────────────────────────────

/**
 * Give one message a super reaction, swap mine for another kind, or take mine
 * back (the same kind again). One per person per message, never on my own.
 * The rows in message_reactions are the truth; the list is then re-read and
 * mirrored into metadata.superReactions, so everyone in the chat sees it live.
 */
export async function toggleSuperReaction(messageId: string, kind: string): Promise<Result<SuperReaction[]>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  if (!isSuperKind(kind)) return { ok: false, error: 'Unknown super reaction.' }
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages')
    .select('id, conversation_id, sender_id, kind, deleted_at').eq('id', messageId).maybeSingle()
  if (!msg || msg.deleted_at || msg.kind === 'system') return { ok: false, error: 'Message not found.' }
  if (msg.sender_id === me.employeeId) return { ok: false, error: 'Super reactions are for other people’s messages.' }
  const [membership, live] = await Promise.all([
    requireMembership(msg.conversation_id, me.employeeId),
    requireConversationOpen(msg.conversation_id, me.employeeId, admin),
  ])
  if (!membership.ok) return membership
  if (!live.ok) return live

  const key = superReactionKey(kind)
  const pattern = `${SUPER_REACTION_PREFIX}%`
  const { data: mine } = await admin.from('message_reactions').select('emoji')
    .eq('message_id', messageId).eq('employee_id', me.employeeId).like('emoji', pattern)
  const had = (mine ?? []).some(r => r.emoji === key)
  if ((mine ?? []).length) {
    const { error } = await admin.from('message_reactions').delete()
      .eq('message_id', messageId).eq('employee_id', me.employeeId).like('emoji', pattern)
    if (error) return { ok: false, error: error.message }
  }
  if (!had) {
    const { error } = await admin.from('message_reactions').insert({ message_id: messageId, employee_id: me.employeeId, emoji: key })
    if (error) return { ok: false, error: error.message }
  }

  // Re-read every super reaction on the message, so two people at once always end in the right list.
  const { data: rows } = await admin.from('message_reactions').select('employee_id, emoji, created_at')
    .eq('message_id', messageId).like('emoji', pattern)
  const supers = ((rows ?? []) as { employee_id: string; emoji: string; created_at: string }[]).filter(r => superKindOf(r.emoji))
  const ids = [...new Set(supers.map(r => r.employee_id))]
  const { data: people } = ids.length ? await admin.from('employees').select('id, cqid').in('id', ids) : { data: [] }
  const cqidOf = new Map(((people ?? []) as { id: string; cqid: string | null }[]).map(p => [p.id, p.cqid]))
  const list = buildSuperReactions(supers, cqidOf)

  const { data: fresh } = await admin.from('messages').select('metadata').eq('id', messageId).maybeSingle()
  const metadata: Record<string, unknown> = { ...((fresh?.metadata as Record<string, unknown>) ?? {}) }
  if (list.length) metadata.superReactions = list
  else delete metadata.superReactions
  const { error } = await admin.from('messages').update({ metadata })
    .eq('id', messageId)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: list }
}

// ── Scheduled messages ────────────────────────────────────────────────────────

export interface ScheduledMessage { id: string; conversationId: string; body: string; sendAt: string }

export async function scheduleMessage(conversationId: string, body: string, sendAtIso: string): Promise<Result<ScheduledMessage>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const mayPost = await requireCanPost(me, conversationId, membership.role)
  if (!mayPost.ok) return mayPost
  const text = (body || '').trim()
  if (!text) return { ok: false, error: 'Message is empty.' }
  if (text.length > 8000) return { ok: false, error: 'Message is too long (8000 chars max).' }
  const at = new Date(sendAtIso).getTime()
  if (!Number.isFinite(at)) return { ok: false, error: 'Pick a date and time.' }
  if (at < Date.now() + 60_000) return { ok: false, error: 'Pick a time at least a minute from now.' }
  if (at > Date.now() + 366 * 86_400_000) return { ok: false, error: 'Pick a time within the next year.' }

  const { data, error } = await createAdminClient().from('chat_scheduled_messages')
    .insert({ conversation_id: conversationId, sender_id: me.employeeId, body: text, send_at: new Date(at).toISOString() })
    .select('id, conversation_id, body, send_at').single()
  if (error || !data) return { ok: false, error: error ? 'Scheduling needs the chat upgrade migration.' : 'Could not schedule.' }
  return { ok: true, data: { id: data.id, conversationId: data.conversation_id, body: data.body, sendAt: data.send_at } }
}

/** My messages still waiting to be sent, soonest first. */
export async function listScheduled(conversationId?: string): Promise<Result<ScheduledMessage[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  let q = createAdminClient().from('chat_scheduled_messages')
    .select('id, conversation_id, body, send_at')
    .eq('sender_id', auth.me.employeeId).is('sent_at', null).is('cancelled_at', null)
    .order('send_at', { ascending: true }).limit(50)
  if (conversationId) q = q.eq('conversation_id', conversationId)
  const { data, error } = await q
  if (error) return { ok: true, data: [] }
  return { ok: true, data: (data ?? []).map(r => ({ id: r.id, conversationId: r.conversation_id, body: r.body, sendAt: r.send_at })) }
}

export async function cancelScheduled(id: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const { error } = await createAdminClient().from('chat_scheduled_messages')
    .update({ cancelled_at: new Date().toISOString() })
    .eq('id', id).eq('sender_id', auth.me.employeeId).is('sent_at', null)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

// ── Reminders for the whole room ──────────────────────────────────────────────

export interface ChatReminder {
  id: string
  conversationId: string
  title: string
  note: string | null
  remindAt: string
  ring: boolean
  createdByCqid: string | null
  /** I set it, or I run the team: I may cancel it. */
  canCancel: boolean
}

/**
 * Set a reminder for everyone in this chat. `remindAt` null = now: it is
 * posted and rings straight away. Otherwise it goes off at that time
 * (lib/chat/reminders.ts).
 */
export async function createReminder(conversationId: string, input: {
  title: string; note?: string | null; remindAt: string | null; ring?: boolean
  /** The message this is about ("approve this design"): quoted when the reminder is posted. */
  messageId?: string | null
  /** Who it is for and who it rings. Empty or missing: everyone in the chat. Must be members. */
  recipients?: string[] | null
}): Promise<Result<ChatReminder>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const mayPost = await requireCanPost(me, conversationId, membership.role)
  if (!mayPost.ok) return mayPost
  const valid = validateReminder(input)
  if (!valid.ok) return valid
  const admin = createAdminClient()
  const recipients = [...new Set((input.recipients ?? []).filter(r => typeof r === 'string' && r))]
  if (recipients.length) {
    const { data: rows } = await admin.from('conversation_members').select('employee_id').eq('conversation_id', conversationId).in('employee_id', recipients)
    if ((rows ?? []).length !== recipients.length) return { ok: false, error: 'Pick people who are in this chat.' }
  }
  let messageId: string | null = null
  if (input.messageId) {
    const { data: msg } = await admin.from('messages').select('id').eq('id', input.messageId).eq('conversation_id', conversationId).maybeSingle()
    if (!msg) return { ok: false, error: 'That message is not in this chat.' }
    messageId = msg.id
  }
  const targeted = recipients.length > 0 || messageId !== null
  const { data, error } = await admin.from('chat_reminders')
    .insert({
      conversation_id: conversationId, created_by: me.employeeId,
      title: valid.title, note: valid.note,
      remind_at: new Date(valid.at ?? Date.now()).toISOString(), ring: input.ring !== false,
      ...(targeted ? { message_id: messageId, recipient_ids: recipients.length ? recipients : null } : {}),
    })
    .select('id, conversation_id, title, note, remind_at, ring').single()
  if (error || !data) {
    return { ok: false, error: error
      ? (targeted ? 'Reminders about a message need the chat reminder targets migration.' : 'Reminders need the chat reminders migration.')
      : 'Could not set the reminder.' }
  }
  // "Now": post it before answering, so the room sees it the moment the dialog closes.
  if (valid.at === null) await deliverReminder(admin, data.id).catch(() => undefined)
  return { ok: true, data: { id: data.id, conversationId: data.conversation_id, title: data.title, note: data.note, remindAt: data.remind_at, ring: data.ring, createdByCqid: me.cqid, canCancel: true } }
}

/** Reminders still to come in this chat, soonest first. Anyone in the chat may see them. */
export async function listReminders(conversationId: string): Promise<Result<ChatReminder[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const { data, error } = await createAdminClient().from('chat_reminders')
    .select('id, conversation_id, title, note, remind_at, ring, created_by, creator:created_by(cqid)')
    .eq('conversation_id', conversationId).is('delivered_at', null).is('cancelled_at', null)
    .order('remind_at', { ascending: true }).limit(50)
  if (error) return { ok: true, data: [] }
  const manager = auth.me.isAdmin || hasPermission(auth.me, 'chat.moderate') || membership.role !== 'member'
  return { ok: true, data: (data ?? []).map(r => {
    const creator = Array.isArray(r.creator) ? r.creator[0] : r.creator
    return {
      id: r.id, conversationId: r.conversation_id, title: r.title, note: r.note, remindAt: r.remind_at, ring: r.ring !== false,
      createdByCqid: (creator as { cqid?: string } | null)?.cqid ?? null,
      canCancel: manager || r.created_by === auth.me.employeeId,
    }
  }) }
}

export async function cancelReminder(id: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data: row } = await admin.from('chat_reminders').select('conversation_id, created_by').eq('id', id).is('delivered_at', null).maybeSingle()
  if (!row) return { ok: false, error: 'This reminder has already gone out.' }
  const membership = await requireMembership(row.conversation_id, auth.me.employeeId)
  if (!membership.ok) return membership
  const manager = auth.me.isAdmin || hasPermission(auth.me, 'chat.moderate') || membership.role !== 'member'
  if (!manager && row.created_by !== auth.me.employeeId) return { ok: false, error: 'Only the person who set it, or an admin, can cancel this reminder.' }
  const { error } = await admin.from('chat_reminders')
    .update({ cancelled_at: new Date().toISOString() })
    .eq('id', id).is('delivered_at', null)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

export interface PlannedPostPick { id: string; title: string; remindAt: string; date: string; platforms: string[] }

/**
 * A client room's planned social posts over the next two weeks, ready to turn
 * into "Post on Instagram: …" reminders the morning of each post.
 */
export async function plannedPostsForReminder(conversationId: string): Promise<Result<PlannedPostPick[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const { data: conv } = await admin.from('conversations').select('client_id').eq('id', conversationId).maybeSingle()
  const clientId = (conv as { client_id?: string | null } | null)?.client_id
  if (!clientId) return { ok: true, data: [] }
  const day = (d: Date) => d.toISOString().slice(0, 10)
  const from = new Date(), to = new Date(Date.now() + 14 * 86_400_000)
  const res = await upcomingPosts(admin, { from: day(from), to: day(to), clientId })
  if (!res.ok) return { ok: true, data: [] }
  return { ok: true, data: res.items.slice(0, 20).map((i: { id: string; title: string | null; platforms?: string[] | null; scheduled_date: string }) => {
    const r = postReminder({ title: i.title, platforms: i.platforms, scheduledDate: i.scheduled_date })
    return { id: i.id, title: r.title, remindAt: r.remindAt.toISOString(), date: i.scheduled_date, platforms: i.platforms ?? [] }
  }) }
}

// ── My notes: a chat with only me in it ───────────────────────────────────────

/**
 * Open (or create) my own notes chat — a private room with one member, for
 * links, files and reminders to myself. It works like any other chat: search,
 * star, pin and forward all apply.
 */
export async function getOrCreateMyNotes(): Promise<Result<{ id: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const { data: existing } = await admin.from('conversations')
    .select('id, members:conversation_members!inner(employee_id)')
    .eq('category', 'self').eq('created_by', me.employeeId).is('archived_at', null)
    .eq('members.employee_id', me.employeeId)
    .limit(1)
  if (existing?.length) return { ok: true, data: { id: existing[0].id as string } }

  const { data: conv, error } = await admin.from('conversations')
    .insert({ type: 'group', name: 'My notes', topic: 'Only you can see this', is_private: true, category: 'self', created_by: me.employeeId })
    .select('id').single()
  if (error || !conv) return { ok: false, error: error?.message ?? 'Could not create your notes.' }
  const { error: memErr } = await admin.from('conversation_members')
    .insert({ conversation_id: conv.id, employee_id: me.employeeId, role: 'owner' })
  if (memErr) return { ok: false, error: memErr.message }
  return { ok: true, data: { id: conv.id as string } }
}

/** Departments as they are written in a mention: @social-media. */
export async function listMentionGroups(): Promise<Result<{ slug: string; name: string }[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const { data } = await createAdminClient().from('service_categories').select('name').order('name')
  return {
    ok: true,
    data: ((data ?? []) as { name: string }[]).map(d => ({ slug: departmentSlug(d.name), name: d.name })).filter(d => d.slug),
  }
}

// ── Departments, for a department channel ─────────────────────────────────────

/** Departments I can make a channel for: mine, or all of them for an admin. */
export async function listChatDepartments(): Promise<Result<{ id: string; name: string }[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const [{ data }, byEmployee] = await Promise.all([
    admin.from('service_categories').select('id, name').order('name'),
    auth.me.isAdmin ? Promise.resolve(null) : loadDepartmentsByEmployee(admin),
  ])
  const mine = byEmployee?.get(auth.me.employeeId)
  return { ok: true, data: ((data ?? []) as { id: string; name: string }[]).filter(d => !byEmployee || mine?.has(d.id)) }
}

// ── Admin: who may chat with whom ─────────────────────────────────────────────

export interface ChatAccessSettings {
  departments: { id: string; name: string }[]
  employees: { id: string; name: string; cqid: string; departmentIds: string[]; isAdmin: boolean }[]
  rules: ChatAccessRule[]
  /** Who does not see the office side's "Seen" marks. */
  receiptRules: ReceiptRule[]
  /** Admins and the office team: whose marks those rules hide. */
  officeSideIds: string[]
  /** False until the migration is applied — the page then says so instead of failing on save. */
  ready: boolean
}

export async function getChatAccessSettings(): Promise<Result<ChatAccessSettings>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  if (!auth.me.isAdmin) return { ok: false, error: 'Only an admin can manage chat access.' }
  const admin = createAdminClient()
  const [departments, employees, deptByEmp, rules, probe, receiptRules, officeSide] = await Promise.all([
    admin.from('service_categories').select('id, name').order('name'),
    admin.from('employees').select('id, cqid, is_archived, designation:designation_id(is_admin)').order('cqid'),
    loadDepartmentsByEmployee(admin),
    loadChatAccessRules(admin),
    admin.from('chat_access_rules').select('id').limit(1),
    loadReceiptRules(admin),
    loadOfficeSide(admin),
  ])
  return {
    ok: true,
    data: {
      departments: ((departments.data ?? []) as { id: string; name: string }[]),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      employees: ((employees.data ?? []) as any[]).filter(e => !e.is_archived).map(e => {
        const d = Array.isArray(e.designation) ? e.designation[0] : e.designation
        return { id: e.id, name: '', cqid: e.cqid ?? '', departmentIds: [...(deptByEmp.get(e.id) ?? [])], isAdmin: d?.is_admin === true }
      }),
      rules,
      receiptRules,
      officeSideIds: [...officeSide],
      ready: !probe.error,
    },
  }
}

const MODES: ChatAccessMode[] = ['everyone', 'own_department', 'custom', 'none']

export async function saveChatAccessRule(rule: ChatAccessRule): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  if (!me.isAdmin) return { ok: false, error: 'Only an admin can manage chat access.' }
  if (!['department', 'employee'].includes(rule.subjectType) || !rule.subjectId || !MODES.includes(rule.mode)) {
    return { ok: false, error: 'Invalid rule.' }
  }
  const custom = rule.mode === 'custom'
  const { error } = await createAdminClient().from('chat_access_rules').upsert({
    subject_type: rule.subjectType,
    subject_id: rule.subjectId,
    mode: rule.mode,
    department_ids: custom ? [...new Set(rule.departmentIds)] : [],
    employee_ids: custom ? [...new Set(rule.employeeIds)] : [],
    updated_by: me.employeeId,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'subject_type,subject_id' })
  if (error) return { ok: false, error: /chat_access_rules/.test(error.message) ? 'Chat access needs the chat upgrade migration.' : error.message }
  void logActivity({
    actorId: me.employeeId, entityType: 'message', entityId: rule.subjectId,
    action: 'updated', category: 'chat',
    detail: { label: `Chat access (${rule.subjectType}): ${rule.mode}` },
  })
  return { ok: true, data: null }
}

/** Hide (on) or show (off) the office side's "Seen" marks for a department or person. */
export async function setReceiptRule(subjectType: 'department' | 'employee', subjectId: string, on: boolean): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  if (!auth.me.isAdmin) return { ok: false, error: 'Only an admin can manage chat access.' }
  if (!['department', 'employee'].includes(subjectType) || !subjectId) return { ok: false, error: 'Invalid rule.' }
  const table = createAdminClient().from('chat_receipt_rules')
  const { error } = on
    ? await table.upsert({ subject_type: subjectType, subject_id: subjectId, created_by: auth.me.employeeId }, { onConflict: 'subject_type,subject_id' })
    : await table.delete().eq('subject_type', subjectType).eq('subject_id', subjectId)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

/** Remove a rule — the department or person goes back to the default. */
export async function removeChatAccessRule(subjectType: 'department' | 'employee', subjectId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  if (!auth.me.isAdmin) return { ok: false, error: 'Only an admin can manage chat access.' }
  const { error } = await createAdminClient().from('chat_access_rules')
    .delete().eq('subject_type', subjectType).eq('subject_id', subjectId)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

// ── Approve or ask for changes on a message ───────────────────────────────────
// A design or file shared in a room gets a decision right on the bubble. The
// decision is written into the message's metadata (so every open client sees
// it through the realtime UPDATE), a system line records it, the sender is
// told, and any reminder set about that message closes itself.

export type MessageDecisionStatus = 'approved' | 'changes'
export interface MessageDecision {
  status: MessageDecisionStatus; byId: string; byCqid: string; at: string; note?: string | null
  /** The status change this decision made to the work the message is about, so taking it back can undo that too. */
  work?: { from: string; to: string } | null
}

export async function decideOnMessage(messageId: string, status: MessageDecisionStatus, note?: string | null): Promise<Result<MessageDecision>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  if (status !== 'approved' && status !== 'changes') return { ok: false, error: 'Unknown decision.' }
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages')
    .select('id, conversation_id, sender_id, body, metadata, deleted_at, kind')
    .eq('id', messageId).maybeSingle()
  if (!msg || msg.deleted_at) return { ok: false, error: 'Message not found.' }
  if (msg.sender_id === me.employeeId) return { ok: false, error: 'You cannot approve your own message.' }
  const membership = await requireMembership(msg.conversation_id, me.employeeId)
  if (!membership.ok) return membership
  const mayPost = await requireCanPost(me, msg.conversation_id, membership.role)
  if (!mayPost.ok) return mayPost

  const decision: MessageDecision = {
    status, byId: me.employeeId, byCqid: me.cqid, at: new Date().toISOString(),
    note: (note ?? '').trim().slice(0, 500) || null,
  }
  // The work this file is about follows the decision: approved is delivered,
  // changes opens it again (lib/chat/work-link).
  const work = readWorkRef(msg.metadata)
  if (work) {
    const { applyWorkEvent, logChatRevision } = await import('@/lib/chat/work-link-server')
    decision.work = await applyWorkEvent(admin, work, status, me)
    // Each "Needs changes" is one revision round on the request (counted in performance).
    if (status === 'changes') await logChatRevision(admin, work, decision.note, me)
  }
  const metadata = { ...((msg.metadata as Record<string, unknown>) ?? {}), decision }
  const { error } = await admin.from('messages').update({ metadata }).eq('id', messageId)
  if (error) return { ok: false, error: error.message }

  // The room's record of it, quoting what was decided. CQIDs only: never a name.
  const what = msg.kind === 'file' || msg.kind === 'voice' ? 'this' : (msg.body ?? '').trim().slice(0, 60) || 'this'
  const line = status === 'approved' ? `${me.cqid} approved ${what === 'this' ? 'this' : `“${what}”`}` : `${me.cqid} asked for changes on ${what === 'this' ? 'this' : `“${what}”`}`
  await admin.from('messages').insert({
    conversation_id: msg.conversation_id, sender_id: me.employeeId, kind: 'system',
    body: `${decision.note ? `${line}: ${decision.note}` : line}${work && decision.work ? ` · ${work.label} is now ${WORK_STATUS_LABEL[decision.work.to] ?? decision.work.to}` : ''}`,
    metadata: { decisionOf: messageId, replyTo: { id: messageId } },
  })
  // A reminder "approve this design" about it is done now.
  await admin.from('chat_reminders').update({ cancelled_at: new Date().toISOString() })
    .eq('message_id', messageId).is('delivered_at', null).is('cancelled_at', null).then(undefined, () => undefined)

  if (msg.sender_id) {
    const { createNotification } = await import('@/lib/notifications/create')
    const { sendWebPush } = await import('@/lib/push/send')
    const title = status === 'approved' ? `✅ ${me.cqid} approved your message` : `✏️ ${me.cqid} asked for changes`
    void createNotification({
      employeeId: msg.sender_id, type: 'chat_decision', title,
      message: decision.note ?? what, link: `/dashboard/chat?c=${msg.conversation_id}`,
      sourceKey: `chat_decision:${messageId}:${decision.at}`,
    })
    void sendWebPush(msg.sender_id, { title, body: decision.note ?? (what === 'this' ? '' : what), url: `/dashboard/chat?c=${msg.conversation_id}`, tag: `decision:${messageId}`, kind: 'mention' })
  }
  void logActivity({ actorId: me.employeeId, entityType: 'message', entityId: messageId, action: status === 'approved' ? 'approved' : 'changes_requested', conversationId: msg.conversation_id, detail: { note: decision.note } })
  return { ok: true, data: decision }
}

/**
 * Take back my own Approve or Needs changes (tapped by mistake). The bubble
 * goes back to undecided, and the room's line about it says it was withdrawn,
 * so the sender, who was told, knows to ignore it.
 */
export async function undoDecision(messageId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages')
    .select('id, conversation_id, metadata, deleted_at')
    .eq('id', messageId).maybeSingle()
  if (!msg || msg.deleted_at) return { ok: false, error: 'Message not found.' }
  const meta = (msg.metadata as Record<string, unknown>) ?? {}
  const decision = meta.decision as MessageDecision | undefined
  if (!decision) return { ok: true, data: null }
  if (decision.byId !== me.employeeId) return { ok: false, error: 'Only the person who decided can undo it.' }
  const membership = await requireMembership(msg.conversation_id, me.employeeId)
  if (!membership.ok) return membership

  const rest = { ...meta }
  delete rest.decision
  const { error } = await admin.from('messages').update({ metadata: rest }).eq('id', messageId)
  if (error) return { ok: false, error: error.message }

  const work = readWorkRef(meta)
  if (work && decision.work) {
    const { undoWorkMove } = await import('@/lib/chat/work-link-server')
    await undoWorkMove(admin, work, decision.work, me)
  }

  const line = decision.status === 'approved' ? `${me.cqid} withdrew the approval` : `${me.cqid} withdrew the request for changes`
  await admin.from('messages').update({ body: line })
    .eq('conversation_id', msg.conversation_id).eq('sender_id', me.employeeId).eq('kind', 'system')
    .contains('metadata', { decisionOf: messageId })
    .then(undefined, () => undefined)
  void logActivity({ actorId: me.employeeId, entityType: 'message', entityId: messageId, action: 'decision_withdrawn', conversationId: msg.conversation_id, detail: { was: decision.status } })
  return { ok: true, data: null }
}

/**
 * Not every post wants a verdict. The sender marks a design or file "for
 * approval", and only then does it carry Approve / Needs changes buttons.
 */
export async function setAskForApproval(messageId: string, on: boolean): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages')
    .select('id, conversation_id, sender_id, metadata, deleted_at')
    .eq('id', messageId).maybeSingle()
  if (!msg || msg.deleted_at) return { ok: false, error: 'Message not found.' }
  if (msg.sender_id !== me.employeeId) return { ok: false, error: 'Only the sender can ask for approval.' }
  const meta = { ...((msg.metadata as Record<string, unknown>) ?? {}) }
  if (on) meta.askApproval = true
  else delete meta.askApproval
  const { error } = await admin.from('messages').update({ metadata: meta }).eq('id', messageId)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}

// ── My tasks in a client's room ──────────────────────────────────────────────
// The Work panel of a client room lists the tasks given to me for that client,
// so a piece of work can be discussed, posted into the room, or set as a
// reminder without leaving the chat.

export interface MyClientTask {
  id: string; taskNumber: number | null; title: string; status: string; taskDate: string | null
}

const OPEN_TASK_STATUSES = ['pending', 'in_progress', 'delivered']

export async function listMyClientTasks(clientId: string): Promise<Result<MyClientTask[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) return { ok: false, error: 'Bad client.' }
  const admin = createAdminClient()
  const { data: mine } = await admin.from('task_assignments').select('task_id').eq('employee_id', me.employeeId)
  const ids = [...new Set((mine ?? []).map(r => r.task_id as string))]
  if (ids.length === 0) return { ok: true, data: [] }
  const { data, error } = await admin.from('tasks')
    .select('id, task_number, title, status, task_date')
    .in('id', ids.slice(0, 500)).eq('client_id', clientId).is('deleted_at', null).in('status', OPEN_TASK_STATUSES)
    .order('task_date', { ascending: true, nullsFirst: false }).limit(50)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: (data ?? []).map(t => ({ id: t.id, taskNumber: t.task_number ?? null, title: t.title ?? 'Task', status: t.status ?? 'pending', taskDate: t.task_date ?? null })) }
}

/** What a task card in a bubble carries (messages.metadata.taskCard). */
export interface TaskCardMeta { taskId: string; taskNumber: number | null; title: string; status: string; taskDate: string | null; threadId: string | null }

/**
 * Put a task into a room as a card, linked to the task's own discussion, so
 * the room can talk about it ("can we discuss each person's tasks in the
 * client room"). Anyone who may post in the room and see the task can do it.
 */
export async function postTaskToRoom(conversationId: string, taskId: string): Promise<Result<{ messageId: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const mayPost = await requireCanPost(me, conversationId, membership.role)
  if (!mayPost.ok) return mayPost
  const admin = createAdminClient()
  const { data: task } = await admin.from('tasks').select('id, task_number, title, status, task_date, client_id, deleted_at').eq('id', taskId).maybeSingle()
  if (!task || task.deleted_at) return { ok: false, error: 'Task not found.' }
  // The task's own thread, so the card can open it (same permission gate as the Discuss button).
  const { getOrCreateEntityConversation } = await import('./actions')
  const thread = await getOrCreateEntityConversation('task', taskId)
  if (!thread.ok) return thread
  const card: TaskCardMeta = { taskId: task.id, taskNumber: task.task_number ?? null, title: task.title ?? 'Task', status: task.status ?? 'pending', taskDate: task.task_date ?? null, threadId: thread.data.id }
  const body = `📋 Task${card.taskNumber ? ` #${card.taskNumber}` : ''}: ${card.title}`
  const { data: msg, error } = await admin.from('messages')
    .insert({ conversation_id: conversationId, sender_id: me.employeeId, body, kind: 'text', metadata: { taskCard: card } })
    .select('id').single()
  if (error || !msg) return { ok: false, error: error?.message ?? 'Could not post the task.' }
  void admin.from('conversation_members').update({ last_read_at: new Date().toISOString() }).eq('conversation_id', conversationId).eq('employee_id', me.employeeId).then(undefined, () => undefined)
  after(() => pushToConversation(admin, conversationId, me.employeeId, me.cqid, body))
  return { ok: true, data: { messageId: msg.id } }
}

// ── Work that follows the chat ───────────────────────────────────────────────
// See lib/chat/work-link. These are the hand controls beside the automatic
// ones: say which task a file is for, read each discussion's status for the
// Work panel, and set a task's status without leaving the chat.

/** Say which task my file is for (a client's main room, with several tasks open). It starts that task and can then be approved. */
export async function linkMessageToWork(messageId: string, taskId: string): Promise<Result<{ work: WorkRef }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages')
    .select('id, conversation_id, sender_id, metadata, deleted_at').eq('id', messageId).maybeSingle()
  if (!msg || msg.deleted_at) return { ok: false, error: 'Message not found.' }
  if (msg.sender_id !== me.employeeId) return { ok: false, error: 'Only the sender can say what a file is for.' }
  const membership = await requireMembership(msg.conversation_id, me.employeeId)
  if (!membership.ok) return membership
  const [{ data: conv }, { data: task }] = await Promise.all([
    admin.from('conversations').select('client_id').eq('id', msg.conversation_id).maybeSingle(),
    admin.from('tasks').select('id, task_number, title, client_id, deleted_at').eq('id', taskId).maybeSingle(),
  ])
  if (!task || task.deleted_at) return { ok: false, error: 'Task not found.' }
  if (!conv?.client_id || task.client_id !== conv.client_id) return { ok: false, error: 'That task is for another client.' }
  const work: WorkRef = { kind: 'task', id: task.id, label: `${task.task_number ? `#${task.task_number} ` : ''}${(task.title ?? 'Task').slice(0, 80)}` }
  const meta = { ...((msg.metadata as Record<string, unknown>) ?? {}), work, askApproval: true }
  const { error } = await admin.from('messages').update({ metadata: meta }).eq('id', messageId)
  if (error) return { ok: false, error: error.message }
  const { applyWorkEvent } = await import('@/lib/chat/work-link-server')
  const move = await applyWorkEvent(admin, work, 'started', me)
  if (move) {
    await admin.from('messages').insert({
      conversation_id: msg.conversation_id, sender_id: me.employeeId, kind: 'system',
      body: `${me.cqid} started ${work.label}`, metadata: { workEvent: 'started', work },
    }).then(undefined, () => undefined)
  }
  return { ok: true, data: { work } }
}

export interface ThreadWork { kind: 'task' | 'request' | 'plan'; id: string; status: string }

/** The status of the work behind each discussion I belong to, for the Work panel's dots. */
export async function listThreadWork(conversationIds: string[]): Promise<Result<Record<string, ThreadWork>>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  const ids = [...new Set(conversationIds.filter(id => /^[0-9a-f-]{36}$/i.test(id)))].slice(0, 200)
  if (ids.length === 0) return { ok: true, data: {} }
  const admin = createAdminClient()
  const { data: mine } = await admin.from('conversation_members').select('conversation_id').eq('employee_id', me.employeeId).in('conversation_id', ids)
  const allowed = (mine ?? []).map(r => r.conversation_id as string)
  if (allowed.length === 0) return { ok: true, data: {} }
  const { data: convs } = await admin.from('conversations').select('id, task_id, request_id, plan_item_id').in('id', allowed)
  const rows = (convs ?? []) as { id: string; task_id: string | null; request_id: string | null; plan_item_id: string | null }[]
  const itemIds = rows.filter(c => c.plan_item_id).map(c => c.plan_item_id as string)
  const { data: items } = itemIds.length
    ? await admin.from('social_calendar_items').select('id, task_id, request_id').in('id', itemIds)
    : { data: [] as { id: string; task_id: string | null; request_id: string | null }[] }
  const itemById = new Map((items ?? []).map(i => [i.id as string, i]))
  const taskOf = new Map<string, string>()
  const requestOf = new Map<string, string>()
  /** Plan items not yet a request or a task. */
  const planned: Record<string, ThreadWork> = {}
  for (const c of rows) {
    const item = c.plan_item_id ? itemById.get(c.plan_item_id) : null
    const taskId = c.task_id ?? item?.task_id ?? null
    const requestId = c.request_id ?? item?.request_id ?? null
    if (taskId) taskOf.set(c.id, taskId)
    else if (requestId) requestOf.set(c.id, requestId)
    else if (item) planned[c.id] = { kind: 'plan', id: item.id as string, status: 'planned' }
  }
  const { data: reqs } = requestOf.size
    ? await admin.from('task_requests').select('id, status, promoted_task_id').in('id', [...new Set(requestOf.values())])
    : { data: [] as { id: string; status: string; promoted_task_id: string | null }[] }
  const reqById = new Map((reqs ?? []).map(r => [r.id as string, r]))
  for (const [convId, requestId] of requestOf) {
    const promoted = reqById.get(requestId)?.promoted_task_id
    if (promoted) { taskOf.set(convId, promoted); requestOf.delete(convId) }
  }
  const { data: tasks } = taskOf.size
    ? await admin.from('tasks').select('id, status').in('id', [...new Set(taskOf.values())]).is('deleted_at', null)
    : { data: [] as { id: string; status: string }[] }
  const taskById = new Map((tasks ?? []).map(t => [t.id as string, t.status as string]))
  const out: Record<string, ThreadWork> = { ...planned }
  for (const [convId, taskId] of taskOf) { const status = taskById.get(taskId); if (status) out[convId] = { kind: 'task', id: taskId, status } }
  for (const [convId, requestId] of requestOf) { const r = reqById.get(requestId); if (r) out[convId] = { kind: 'request', id: requestId, status: r.status } }
  return { ok: true, data: out }
}

/**
 * Start a plan item or a request from the Work panel. It becomes a task the
 * way My Work makes one, with My Work's own checks (it must be my work).
 */
export async function startWorkFromChat(kind: 'plan' | 'request', id: string): Promise<Result<{ label: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  if ((kind !== 'plan' && kind !== 'request') || !/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: 'Nothing to start.' }
  const { moveMyWork } = await import('@/app/(dashboard)/dashboard/my-work/actions')
  const res = await moveMyWork(id, 'working', kind)
  if (!res.ok) return { ok: false, error: res.error ?? 'Could not start it.' }
  return { ok: true, data: { label: res.data?.taskCreated ? 'Started. It is a task now.' : 'Started' } }
}

/** The statuses a task may be given from the chat. Done is set on the Tasks page: billing and scores count on it. */
const CHAT_TASK_STATUSES = ['pending', 'in_progress', 'delivered']

/**
 * Set a task's status by hand from the chat. For the people working on it:
 * someone it is given to, a member of its discussion, or an admin.
 */
export async function setTaskStatusFromChat(taskId: string, to: string): Promise<Result<{ status: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  if (!CHAT_TASK_STATUSES.includes(to)) return { ok: false, error: 'Set that on the Tasks page.' }
  const admin = createAdminClient()
  const { data: task } = await admin.from('tasks').select('id, status, deleted_at').eq('id', taskId).maybeSingle()
  if (!task || task.deleted_at) return { ok: false, error: 'Task not found.' }
  if (task.status === to) return { ok: true, data: { status: to } }
  if (!CHAT_TASK_STATUSES.includes(String(task.status))) return { ok: false, error: 'This task is finished. Change it on the Tasks page.' }
  let allowed = me.isAdmin === true
  if (!allowed) {
    const { data: given } = await admin.from('task_assignments').select('task_id').eq('task_id', taskId).eq('employee_id', me.employeeId).limit(1)
    allowed = !!given?.length
  }
  if (!allowed) {
    const { data: threads } = await admin.from('conversations').select('id').eq('task_id', taskId)
    const threadIds = (threads ?? []).map(t => t.id as string)
    if (threadIds.length) {
      const { data: member } = await admin.from('conversation_members').select('conversation_id').eq('employee_id', me.employeeId).in('conversation_id', threadIds).limit(1)
      allowed = !!member?.length
    }
  }
  if (!allowed) return { ok: false, error: 'Only the people working on this task can change it here.' }
  const { moveTask } = await import('@/lib/chat/work-link-server')
  if (!(await moveTask(admin, taskId, to, me))) return { ok: false, error: 'Could not change the status. Try again.' }
  return { ok: true, data: { status: to } }
}

// ── Search inside one chat ───────────────────────────────────────────────────
// What people reach for in a long room: "the file she sent", "links from last
// week", "what did he say about the invoice". Words, who, what kind, and when.

export interface RoomSearchFilters {
  q?: string
  /** Only messages from this member. */
  fromId?: string | null
  kind?: 'all' | 'files' | 'images' | 'links'
  /** ISO dates (inclusive day bounds applied by the caller as timestamps). */
  since?: string | null
  until?: string | null
}
export interface RoomSearchHit {
  messageId: string; parentId: string | null; senderCqid: string | null; kind: string
  snippet: string; createdAt: string; fileNames: string[]
}

export async function searchInConversation(conversationId: string, filters: RoomSearchFilters): Promise<Result<RoomSearchHit[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const membership = await requireMembership(conversationId, auth.me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const q = (filters.q ?? '').trim()
  const kind = filters.kind ?? 'all'
  if (!q && kind === 'all' && !filters.fromId && !filters.since && !filters.until) return { ok: true, data: [] }

  const withAttachments = kind === 'files' || kind === 'images'
  let query = admin.from('messages')
    .select(`id, parent_id, body, kind, created_at, sender:sender_id(cqid), attachments:message_attachments${withAttachments ? '!inner' : ''}(file_name, mime_type)`)
    .eq('conversation_id', conversationId).is('deleted_at', null).neq('kind', 'system')
  if (filters.fromId) query = query.eq('sender_id', filters.fromId)
  if (kind === 'images') query = query.like('message_attachments.mime_type', 'image/%')
  if (kind === 'links') query = query.ilike('body', '%http%')
  if (filters.since) query = query.gte('created_at', filters.since)
  if (filters.until) query = query.lte('created_at', filters.until)
  if (q.length >= 2) query = query.textSearch('body_search', q, { type: 'websearch', config: 'english' })
  const { data, error } = await query.order('created_at', { ascending: false }).limit(60)
  if (error) return { ok: false, error: error.message }
  return {
    ok: true,
    data: (data ?? []).map(r => {
      const sender = Array.isArray(r.sender) ? r.sender[0] : r.sender
      const files = (Array.isArray(r.attachments) ? r.attachments : []) as { file_name: string | null }[]
      const body: string = r.body ?? ''
      return {
        messageId: r.id, parentId: r.parent_id ?? null,
        senderCqid: (sender as { cqid?: string } | null)?.cqid ?? null, kind: r.kind ?? 'text',
        snippet: body.length > 140 ? `${body.slice(0, 140)}…` : body, createdAt: r.created_at,
        fileNames: files.map(f => f.file_name ?? '').filter(Boolean),
      }
    }),
  }
}

// ── Catch me up ──────────────────────────────────────────────────────────────
// A room I have been away from: a few lines on what happened and what is
// asked of me, each with a jump to the message. The text goes to the same
// AI helper the Requests inbox already uses (lib/ai/groq); senders are CQIDs,
// never names.

export interface CatchUp { summary: string; asks: { messageId: string; text: string }[]; count: number }

export async function catchUpSummary(conversationId: string): Promise<Result<CatchUp>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const { data: member } = await admin.from('conversation_members').select('last_read_at').eq('conversation_id', conversationId).eq('employee_id', me.employeeId).maybeSingle()
  // Up to a day back when nothing was ever read here, and never more than the last 120 messages.
  const since = member?.last_read_at ?? new Date(Date.now() - 24 * 3600_000).toISOString()
  const { data: rows, error } = await admin.from('messages')
    .select('id, body, kind, created_at, sender_id, sender:sender_id(cqid), attachments:message_attachments(file_name)')
    .eq('conversation_id', conversationId).is('deleted_at', null).is('parent_id', null).neq('kind', 'system')
    .gt('created_at', since).order('created_at', { ascending: true }).limit(120)
  if (error) return { ok: false, error: error.message }
  const list = (rows ?? []).filter(r => r.sender_id !== me.employeeId)
  if (list.length < 4) return { ok: false, error: 'Not enough new messages to sum up.' }

  const lines = list.map((r, i) => {
    const sender = Array.isArray(r.sender) ? r.sender[0] : r.sender
    const files = (Array.isArray(r.attachments) ? r.attachments : []) as { file_name: string | null }[]
    const text = (r.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 400)
    const extra = files.length ? ` [files: ${files.map(f => f.file_name).filter(Boolean).join(', ')}]` : r.kind === 'voice' ? ' [voice message]' : ''
    return `[${i + 1}] ${(sender as { cqid?: string } | null)?.cqid ?? 'someone'}: ${text}${extra}`
  })
  const { callGroqJSON } = await import('@/lib/ai/groq')
  let out: { summary?: unknown; asks?: unknown }
  try {
    out = await callGroqJSON(
      `You summarise a work chat for one team member, whose id is ${me.cqid}, after they were away. People are named by ids like CQID012; keep those ids exactly as written and never invent names. ` +
      `Write "summary": 2 to 5 short plain sentences on what happened, most important first. ` +
      `Write "asks": the things asked of ${me.cqid} or decisions waiting on them, each as {"n": <the [number] of the message>, "text": <one short line>}; an empty list if none. ` +
      `Do not think out loud, do not explain. Respond with ONLY a JSON object with keys summary and asks.`,
      lines.join('\n'), { maxTokens: 600 },
    )
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'The summary is not available right now.' }
  }
  const summary = typeof out.summary === 'string' ? out.summary.trim().slice(0, 1200) : ''
  if (!summary) return { ok: false, error: 'The summary came back empty. Try again.' }
  const asks = (Array.isArray(out.asks) ? out.asks : []).flatMap(a => {
    const n = Number((a as { n?: unknown })?.n), text = (a as { text?: unknown })?.text
    const row = Number.isInteger(n) && n >= 1 && n <= list.length ? list[n - 1] : null
    return row && typeof text === 'string' && text.trim() ? [{ messageId: row.id, text: text.trim().slice(0, 200) }] : []
  }).slice(0, 8)
  return { ok: true, data: { summary, asks, count: list.length } }
}

// ── Move a message into the right work thread ────────────────────────────────
// Work for one request sometimes lands in the client's main room by mistake.
// The sender, or whoever manages that room, can move it (with its replies,
// files and reactions) into the request's, task's or plan's own chat. It keeps
// its sender and time; both rooms get a line saying who moved it and where.

const WORK_THREAD_TYPES = ['task', 'request', 'plan', 'plan_item', 'project']

export interface MoveTarget { id: string; name: string; type: string; closed: boolean }

async function moveContext(messageId: string) {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const admin = createAdminClient()
  const { data: msg } = await admin.from('messages')
    .select('id, conversation_id, sender_id, kind, parent_id, deleted_at, metadata, body')
    .eq('id', messageId).maybeSingle()
  if (!msg || msg.deleted_at || msg.kind === 'system') return { ok: false as const, error: 'Message not found.' }
  if (msg.parent_id) return { ok: false as const, error: 'Move the first message of the thread; its replies go with it.' }
  const { data: source } = await admin.from('conversations')
    .select('id, type, name, client_id, created_by').eq('id', msg.conversation_id).maybeSingle()
  if (!source?.client_id) return { ok: false as const, error: 'Only messages in a client chat can be moved to its work.' }
  const membership = await requireMembership(source.id, me.employeeId)
  if (!membership.ok) return membership
  const mayManage = me.isAdmin || hasPermission(me, 'chat.moderate') || membership.role !== 'member'
    || source.created_by === me.employeeId
  if (msg.sender_id !== me.employeeId && !mayManage) {
    return { ok: false as const, error: 'Only the person who sent it, or whoever manages this chat, can move it.' }
  }
  return { ok: true as const, me, admin, msg, source }
}

/** The client's work chats I am in, open ones first: where this message may go. */
export async function listMoveTargets(messageId: string): Promise<Result<MoveTarget[]>> {
  const ctx = await moveContext(messageId)
  if (!ctx.ok) return ctx
  const { me, admin, source } = ctx
  const { data: mine } = await admin.from('conversation_members').select('conversation_id').eq('employee_id', me.employeeId)
  const ids = (mine ?? []).map(r => r.conversation_id as string)
  if (!ids.length) return { ok: true, data: [] }
  const rows: { id: string; type: string; name: string | null; request_id: string | null; task_id: string | null }[] = []
  for (let i = 0; i < ids.length; i += 300) {
    const { data } = await admin.from('conversations')
      .select('id, type, name, request_id, task_id')
      .in('id', ids.slice(i, i + 300))
      .eq('client_id', source.client_id)
      .in('type', WORK_THREAD_TYPES)
      .is('archived_at', null).is('deleted_at', null)
    rows.push(...((data ?? []) as typeof rows))
  }
  const { WORK_CLOSED } = await import('@/lib/chat/work-threads')
  const closedOf = async (table: string, col: 'request_id' | 'task_id', statuses: readonly string[]) => {
    const ids = rows.map(r => r[col]).filter(Boolean) as string[]
    if (!ids.length) return new Set<string>()
    const { data } = await admin.from(table).select('id').in('id', ids).in('status', [...statuses])
    return new Set((data ?? []).map(r => r.id as string))
  }
  const [closedRequests, closedTasks] = await Promise.all([
    closedOf('task_requests', 'request_id', WORK_CLOSED.request),
    closedOf('tasks', 'task_id', WORK_CLOSED.task),
  ])
  const data = rows.map(r => ({
    id: r.id, type: r.type, name: r.name || 'Untitled',
    closed: (!!r.request_id && closedRequests.has(r.request_id)) || (!!r.task_id && closedTasks.has(r.task_id)),
  })).sort((a, b) => Number(a.closed) - Number(b.closed) || a.name.localeCompare(b.name))
  return { ok: true, data }
}

export async function moveMessageToWork(messageId: string, targetConversationId: string): Promise<Result<{ targetId: string }>> {
  const ctx = await moveContext(messageId)
  if (!ctx.ok) return ctx
  const { me, admin, msg, source } = ctx
  const { data: target } = await admin.from('conversations')
    .select('id, type, name, client_id, archived_at, deleted_at').eq('id', targetConversationId).maybeSingle()
  if (!target || target.archived_at || target.deleted_at || !WORK_THREAD_TYPES.includes(target.type)) {
    return { ok: false, error: 'That work chat is not available.' }
  }
  if (target.client_id !== source.client_id) return { ok: false, error: 'A message can only move to work for the same client.' }
  const inTarget = await requireMembership(target.id, me.employeeId)
  if (!inTarget.ok) return { ok: false, error: 'Join that work chat first, then move the message.' }

  // The message and its replies, and every per-message record that also names the room.
  const { data: replies } = await admin.from('messages').select('id').eq('parent_id', msg.id)
  const moving = [msg.id, ...(replies ?? []).map(r => r.id as string)]
  const at = new Date().toISOString()
  const metadata = {
    ...((msg.metadata as Record<string, unknown>) ?? {}),
    movedFrom: { conversationId: source.id, name: source.name ?? null, byCqid: me.cqid, at },
  }
  const { error } = await admin.from('messages').update({ conversation_id: target.id }).in('id', moving)
  if (error) return { ok: false, error: error.message }
  await admin.from('messages').update({ metadata }).eq('id', msg.id)
  await Promise.all(['approvals', 'chat_reminders', 'message_deliveries', 'message_plays', 'message_reads', 'message_stars'].map(table =>
    admin.from(table).update({ conversation_id: target.id }).in('message_id', moving).then(undefined, () => undefined)))

  // CQIDs only in the lines both rooms see: never a name.
  const targetName = target.name || 'the work chat'
  await admin.from('messages').insert([
    {
      conversation_id: source.id, sender_id: me.employeeId, kind: 'system',
      body: `${me.cqid} moved a message to ${targetName}`,
      metadata: { movedTo: { conversationId: target.id, messageId: msg.id, name: targetName } },
    },
    {
      conversation_id: target.id, sender_id: me.employeeId, kind: 'system',
      body: `${me.cqid} moved a message here from ${source.name || 'the client chat'}`,
      metadata: { movedHere: { messageId: msg.id, fromConversationId: source.id } },
    },
  ])
  void logActivity({
    actorId: me.employeeId, action: 'chat.message_moved', entityType: 'message', entityId: msg.id, conversationId: target.id,
    detail: { from: source.id, to: target.id, replies: moving.length - 1 },
  })
  return { ok: true, data: { targetId: target.id } }
}

// ── Focus: talking about one piece of work in a client's chat ────────────────
// See lib/chat/focus. Starting and ending are system lines in the room; every
// device reads the focus from the messages, so nothing else is stored.

async function focusContext(conversationId: string) {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const access = await requirePostAccess(me, conversationId)
  if (!access.ok) return access
  return { ok: true as const, me, admin: createAdminClient(), room: access.conversation as FocusRoom }
}

/** The room's newest messages, enough to read its focus from (half an hour of talk is rarely more). */
async function roomFocus(admin: ReturnType<typeof createAdminClient>, conversationId: string): Promise<FocusRef | null> {
  const { data } = await admin.from('messages')
    .select('created_at, kind, metadata, deleted_at, parent_id')
    .eq('conversation_id', conversationId).is('parent_id', null)
    .order('created_at', { ascending: false }).limit(60)
  return currentFocus((data ?? []).map(m => ({
    createdAt: m.created_at as string, kind: m.kind as string, metadata: m.metadata,
    deletedAt: m.deleted_at as string | null, parentId: m.parent_id as string | null,
  })))
}

/** Start talking about a piece of work here. I must be in that work's discussion (or run the team). */
export async function startFocus(conversationId: string, threadId: string): Promise<Result<{ focus: FocusRef }>> {
  const ctx = await focusContext(conversationId)
  if (!ctx.ok) return ctx
  const { me, admin, room } = ctx
  const focus = await focusForThread(admin, room, threadId)
  if (!focus) return { ok: false, error: 'Focus works in a client\'s chat, on that client\'s open work.' }
  if (!me.isAdmin && !hasPermission(me, 'chat.moderate')) {
    const inThread = await requireMembership(focus.threadId, me.employeeId)
    if (!inThread.ok) return { ok: false, error: 'Open that work\'s discussion first, then focus it.' }
  }
  const now = await roomFocus(admin, conversationId)
  if (now?.threadId === focus.threadId) return { ok: true, data: { focus } }
  if (!(await sayFocusStarted(admin, conversationId, me, focus))) return { ok: false, error: 'Could not start the focus. Try again.' }
  return { ok: true, data: { focus } }
}

/** Done talking about it. Anyone who may post here can end it. */
export async function endFocus(conversationId: string): Promise<Result<null>> {
  const ctx = await focusContext(conversationId)
  if (!ctx.ok) return ctx
  const { me, admin } = ctx
  const focus = await roomFocus(admin, conversationId)
  if (!focus) return { ok: true, data: null }
  const { error } = await admin.from('messages').insert({
    conversation_id: conversationId, sender_id: me.employeeId, kind: 'system',
    body: focusEndLine(me.cqid, focus.label), metadata: { focusEvent: 'end', focus },
  })
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: null }
}
