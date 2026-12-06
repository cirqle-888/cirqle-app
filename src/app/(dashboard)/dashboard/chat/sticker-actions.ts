'use server'

/**
 * Chat stickers: each person's own library, sending a sticker, and saving one
 * someone else sent. Files live in the chat-attachments bucket under
 * stickers/<employee_id>/; the table is chat_stickers (server only).
 * Every read and write here is the signed-in person's own library.
 */

import { after } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireChatUser, requireChatWriter, requireMembership, requirePostAccess } from '@/lib/chat/guards'
import { pushToConversation } from '@/lib/chat/notify'
import { isR2Path } from '@/lib/chat/attachment-store'
import { MAX_STICKER_BYTES, MAX_STICKERS, isStickerMime, stickerExt } from '@/lib/chat/stickers'
import { getMessage, type ChatMessage } from './actions'

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

const BUCKET = 'chat-attachments'
const SIGN_SECONDS = 12 * 3600
const MISSING = 'Stickers are not set up yet: run migration 20261204100000_chat_stickers.sql.'

export interface Sticker {
  id: string
  url: string
  mimeType: string
  width: number | null
  height: number | null
}

interface StickerRow {
  id: string; storage_path: string; mime_type: string; width: number | null; height: number | null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tableMissing = (error: any) => !!error && (error.code === '42P01' || error.code === 'PGRST205' || /chat_stickers/.test(error.message ?? ''))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function signRows(admin: any, rows: StickerRow[]): Promise<Sticker[]> {
  if (!rows.length) return []
  const { data } = await admin.storage.from(BUCKET).createSignedUrls(rows.map(r => r.storage_path), SIGN_SECONDS)
  const byPath = new Map<string, string>(((data ?? []) as { path: string | null; signedUrl: string }[])
    .filter(s => s.path && s.signedUrl).map(s => [s.path as string, s.signedUrl]))
  return rows.flatMap(r => {
    const url = byPath.get(r.storage_path)
    return url ? [{ id: r.id, url, mimeType: r.mime_type, width: r.width, height: r.height }] : []
  })
}

/** My sticker library, most recently used first. */
export async function listMyStickers(): Promise<Result<Sticker[]>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data, error } = await admin.from('chat_stickers')
    .select('id, storage_path, mime_type, width, height')
    .eq('employee_id', auth.me.employeeId)
    .order('last_used_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(MAX_STICKERS)
  if (error) return tableMissing(error) ? { ok: true, data: [] } : { ok: false, error: error.message }
  return { ok: true, data: await signRows(admin, (data ?? []) as StickerRow[]) }
}

/** Step 1 of adding a sticker: a one-time upload link into my sticker folder. */
export async function createStickerUpload(input: { mimeType: string; sizeBytes: number }): Promise<Result<{ signedUrl: string; token: string; storagePath: string }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  if (!isStickerMime(input.mimeType)) return { ok: false, error: 'A sticker must be a WebP, PNG, GIF or JPEG picture.' }
  if (!(input.sizeBytes > 0) || input.sizeBytes > MAX_STICKER_BYTES) return { ok: false, error: 'A sticker must be under 1 MB.' }
  const admin = createAdminClient()
  const { count, error: countErr } = await admin.from('chat_stickers')
    .select('id', { count: 'exact', head: true }).eq('employee_id', auth.me.employeeId)
  if (countErr) return { ok: false, error: tableMissing(countErr) ? MISSING : countErr.message }
  if ((count ?? 0) >= MAX_STICKERS) return { ok: false, error: `Your library is full (${MAX_STICKERS}). Remove some stickers first.` }
  const storagePath = `stickers/${auth.me.employeeId}/${crypto.randomUUID()}.${stickerExt(input.mimeType)}`
  const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(storagePath)
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not prepare the upload.' }
  return { ok: true, data: { signedUrl: data.signedUrl, token: data.token, storagePath } }
}

/** Step 2: the file is uploaded; add it to my library. */
export async function saveSticker(input: { storagePath: string; mimeType: string; width?: number | null; height?: number | null }): Promise<Result<Sticker>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const prefix = `stickers/${auth.me.employeeId}/`
  if (!input.storagePath.startsWith(prefix) || input.storagePath.includes('..')) return { ok: false, error: 'Invalid sticker file.' }
  if (!isStickerMime(input.mimeType)) return { ok: false, error: 'Not a picture.' }
  const admin = createAdminClient()
  const leaf = input.storagePath.slice(prefix.length)
  const { data: objects } = await admin.storage.from(BUCKET).list(prefix.slice(0, -1), { search: leaf })
  const obj = ((objects ?? []) as { name: string; metadata?: { size?: number } }[]).find(o => o.name === leaf)
  if (!obj) return { ok: false, error: 'Upload not found. Try again.' }
  const size = obj.metadata?.size ?? null
  if (size !== null && size > MAX_STICKER_BYTES) {
    void admin.storage.from(BUCKET).remove([input.storagePath])
    return { ok: false, error: 'A sticker must be under 1 MB.' }
  }
  const dim = (n: unknown) => (typeof n === 'number' && n > 0 && n < 10000 ? Math.round(n) : null)
  const { data, error } = await admin.from('chat_stickers').insert({
    employee_id: auth.me.employeeId, storage_path: input.storagePath, mime_type: input.mimeType.toLowerCase(),
    size_bytes: size, width: dim(input.width), height: dim(input.height), last_used_at: new Date().toISOString(),
  }).select('id, storage_path, mime_type, width, height').single()
  if (error || !data) return { ok: false, error: tableMissing(error) ? MISSING : (error?.message ?? 'Could not save the sticker.') }
  const [signed] = await signRows(admin, [data as StickerRow])
  return signed ? { ok: true, data: signed } : { ok: false, error: 'Saved, but the picture could not be loaded.' }
}

/** Save a sticker (or any small picture) someone sent in a chat I am in to my own library. */
export async function saveStickerFromAttachment(attachmentId: string): Promise<Result<Sticker>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const { data: att } = await admin.from('message_attachments')
    .select('storage_path, mime_type, size_bytes, message:message_id(conversation_id, metadata)')
    .eq('id', attachmentId).maybeSingle()
  if (!att) return { ok: false, error: 'Picture not found.' }
  const msg = (Array.isArray(att.message) ? att.message[0] : att.message) as { conversation_id: string; metadata: Record<string, unknown> | null } | null
  if (!msg) return { ok: false, error: 'Picture not found.' }
  const membership = await requireMembership(msg.conversation_id, auth.me.employeeId)
  if (!membership.ok) return membership
  if (isR2Path(att.storage_path) || !isStickerMime(att.mime_type)) return { ok: false, error: 'Only small pictures can be saved as stickers.' }
  if ((att.size_bytes ?? 0) > MAX_STICKER_BYTES) return { ok: false, error: 'This picture is too large for a sticker (1 MB at most).' }

  const { count, error: countErr } = await admin.from('chat_stickers')
    .select('id', { count: 'exact', head: true }).eq('employee_id', auth.me.employeeId)
  if (countErr) return { ok: false, error: tableMissing(countErr) ? MISSING : countErr.message }
  if ((count ?? 0) >= MAX_STICKERS) return { ok: false, error: `Your library is full (${MAX_STICKERS}). Remove some stickers first.` }

  // Already mine (I sent it from my library, or saved it before)?
  const { data: existing } = await admin.from('chat_stickers')
    .select('id, storage_path, mime_type, width, height')
    .eq('employee_id', auth.me.employeeId).eq('storage_path', att.storage_path).maybeSingle()
  if (existing) {
    const [signed] = await signRows(admin, [existing as StickerRow])
    if (signed) return { ok: true, data: signed }
  }

  const mime = (att.mime_type as string).toLowerCase()
  const target = `stickers/${auth.me.employeeId}/${crypto.randomUUID()}.${stickerExt(mime)}`
  const { error: copyErr } = await admin.storage.from(BUCKET).copy(att.storage_path, target)
  if (copyErr) return { ok: false, error: copyErr.message }
  const { data, error } = await admin.from('chat_stickers').insert({
    employee_id: auth.me.employeeId, storage_path: target, mime_type: mime,
    size_bytes: att.size_bytes ?? null, last_used_at: new Date().toISOString(),
  }).select('id, storage_path, mime_type, width, height').single()
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not save the sticker.' }
  const [signed] = await signRows(admin, [data as StickerRow])
  return signed ? { ok: true, data: signed } : { ok: false, error: 'Saved, but the picture could not be loaded.' }
}

/** Remove a sticker from my library. Messages already sent keep showing it. */
export async function deleteSticker(stickerId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const { error } = await createAdminClient().from('chat_stickers')
    .delete().eq('id', stickerId).eq('employee_id', auth.me.employeeId)
  return error ? { ok: false, error: error.message } : { ok: true, data: null }
}

/** Send one of my stickers to a chat. */
export async function sendSticker(conversationId: string, stickerId: string): Promise<Result<ChatMessage>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const access = await requirePostAccess(me, conversationId)
  if (!access.ok) return access
  const admin = createAdminClient()
  const { data: sticker, error: stErr } = await admin.from('chat_stickers')
    .select('id, storage_path, mime_type, size_bytes, width, height')
    .eq('id', stickerId).eq('employee_id', me.employeeId).maybeSingle()
  if (stErr) return { ok: false, error: tableMissing(stErr) ? MISSING : stErr.message }
  if (!sticker) return { ok: false, error: 'That sticker is not in your library.' }

  const { data: msg, error: msgErr } = await admin.from('messages').insert({
    conversation_id: conversationId,
    sender_id: me.employeeId,
    body: '',
    kind: 'file',
    metadata: { sticker: { id: sticker.id } },
  }).select('id, created_at').single()
  if (msgErr || !msg) return { ok: false, error: msgErr?.message ?? 'Could not send.' }

  const { error: attErr } = await admin.from('message_attachments').insert({
    message_id: msg.id,
    storage_path: sticker.storage_path,
    file_name: `sticker.${stickerExt(sticker.mime_type)}`,
    mime_type: sticker.mime_type,
    size_bytes: sticker.size_bytes ?? 0,
  })
  if (attErr) {
    await admin.from('messages').delete().eq('id', msg.id).eq('sender_id', me.employeeId)
    return { ok: false, error: attErr.message }
  }

  void admin.from('chat_stickers').update({ last_used_at: new Date().toISOString() }).eq('id', sticker.id).then(undefined, () => {})
  void admin.from('conversation_members').update({ last_read_at: msg.created_at })
    .eq('conversation_id', conversationId).eq('employee_id', me.employeeId).then(undefined, () => {})
  after(() => pushToConversation(admin, conversationId, me.employeeId, me.cqid, 'Sticker'))

  return getMessage(msg.id)
}

/** Note a sticker was used as a reaction, so it moves to the front of my library. */
export async function touchSticker(stickerId: string): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  await createAdminClient().from('chat_stickers').update({ last_used_at: new Date().toISOString() })
    .eq('id', stickerId).eq('employee_id', auth.me.employeeId).then(undefined, () => {})
  return { ok: true, data: null }
}
