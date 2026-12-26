import { Directory, File, Paths, UploadType } from 'expo-file-system'
import { api } from './api'
import { SUPABASE_KEY } from './config'
import type { Attachment, Result } from './types'

/**
 * Files on the phone: what is being sent, and a kept copy of every voice
 * note, picture and file that was opened, so it plays and shows again with no
 * connection and without downloading twice.
 */

/** Where the server said a file should go (createAttachmentUploadUrl on the server). */
export type UploadTarget =
  | { store: 'supabase'; signedUrl: string; token: string; storagePath: string }
  | { store: 'r2'; uploadUrl: string; storagePath: string }

/** The store said no, or the file is not on this phone any more. Trying the same thing again will not help. */
export class UploadRefused extends Error {}
/** No answer from the store: the connection, most likely. Tried again by itself. */
export class UploadLost extends Error {}

export const exists = (uri: string) => { try { return new File(uri).exists } catch { return false } }
export const sizeOf = (uri: string) => { try { return new File(uri).size ?? 0 } catch { return 0 } }
export const remove = (uri: string) => { try { const f = new File(uri); if (f.exists) f.delete() } catch { /* already gone */ } }

/** Sends one file straight to the store, saying how far it has got (0 to 1). */
export async function upload(target: UploadTarget, uri: string, mimeType: string, onProgress?: (fraction: number) => void): Promise<void> {
  const file = new File(uri)
  if (!file.exists) throw new UploadRefused('The file is no longer on this phone.')
  const url = target.store === 'r2' ? target.uploadUrl : target.signedUrl
  let res: { status: number }
  try {
    res = await file.upload(url, {
      httpMethod: 'PUT',
      uploadType: UploadType.BINARY_CONTENT,
      mimeType,
      headers: {
        'content-type': mimeType,
        ...(target.store === 'supabase' ? { 'x-upsert': 'false', 'cache-control': 'max-age=31536000', ...(SUPABASE_KEY ? { apikey: SUPABASE_KEY } : {}) } : {}),
      },
      onProgress: p => { if (p.totalBytes > 0) onProgress?.(Math.min(1, p.bytesSent / p.totalBytes)) },
    })
  } catch (e) {
    throw new UploadLost(e instanceof Error ? e.message : 'Upload failed.')
  }
  if (res.status >= 200 && res.status < 300) return
  if (res.status === 429 || res.status >= 500) throw new UploadLost(`Store ${res.status}`)
  throw new UploadRefused(res.status === 403 ? 'The upload link ran out. Try again.' : 'Upload failed. Try again.')
}

// ── Kept copies ─────────────────────────────────────────────────────────────

const folder = () => {
  const dir = new Directory(Paths.document, 'media')
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
  return dir
}
const EXT: Record<string, string> = {
  'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic',
  'application/pdf': 'pdf', 'video/mp4': 'mp4',
}
/** The file type as its ending: from the name, or from what kind of file the server says it is. */
export function extensionOf(a: { fileName: string; mimeType: string | null }): string {
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(a.fileName)?.[1]?.toLowerCase()
  const kind = (a.mimeType ?? '').split(';')[0].trim().toLowerCase()
  // A voice note's name says "webm" for anything unknown: trust the type first there.
  return EXT[kind] ?? fromName ?? 'bin'
}
const keptFile = (a: Attachment) => new File(folder(), `${a.id}.${extensionOf(a)}`)

/** The copy on this phone, if there is one: of a file not sent yet, or one kept from before. */
export function onPhone(a: Attachment): string | null {
  if (a.localUri && exists(a.localUri)) return a.localUri
  try { const f = keptFile(a); return f.exists ? f.uri : null } catch { return null }
}

const fetching = new Map<string, Promise<string>>()
/**
 * Brings a file to the phone and says where it is. Asked for twice at once, it
 * is fetched once. An old link that no longer works is renewed first.
 */
export function bring(a: Attachment, onProgress?: (fraction: number) => void): Promise<string> {
  const have = onPhone(a)
  if (have) return Promise.resolve(have)
  const going = fetching.get(a.id)
  if (going) return going
  const work = (async () => {
    const dest = keptFile(a)
    // Written beside it first: a download cut short must never look like the whole file.
    const part = new File(folder(), `${a.id}.part`)
    const get = async (url: string) => {
      if (part.exists) part.delete()
      await File.downloadFileAsync(url, part, {
        idempotent: true,
        onProgress: p => { if (p.totalBytes > 0) onProgress?.(Math.min(1, p.bytesWritten / p.totalBytes)) },
      })
    }
    try {
      if (!a.url) throw new Error('no link')
      await get(a.url)
    } catch {
      const fresh: Result<{ url: string }> = await api.get<{ url: string }>(`attachment-url?id=${a.id}`)
      if (!fresh.ok) throw new Error(fresh.error)
      await get(fresh.data.url)
    }
    if (dest.exists) dest.delete()
    part.moveSync(dest)
    return dest.uri
  })().finally(() => { fetching.delete(a.id) })
  fetching.set(a.id, work)
  return work
}

/** A file this phone just sent becomes the kept copy of the stored one: nothing to download later. */
export function adopt(localUri: string, stored: Attachment) {
  try {
    const from = new File(localUri)
    const dest = keptFile(stored)
    if (!from.exists || dest.exists) return
    from.copySync(dest)
  } catch { /* it will be downloaded when opened */ }
}

/** Signing out: nobody else finds this person's files on the phone. */
export function forgetAll() {
  try { const dir = new Directory(Paths.document, 'media'); if (dir.exists) dir.delete() } catch { /* nothing kept */ }
}

/** A size as people read it. */
export function readableSize(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Open a file with whatever on the phone can show it (a PDF reader, a player, the gallery). Downloads it first if needed. */
export async function open(a: Attachment): Promise<void> {
  const uri = await bring(a)
  await new File(uri).preview()
}

/** A link that still works for a picture whose kept link has run out. */
export async function freshLink(a: Attachment): Promise<string | null> {
  try {
    const res = await api.get<{ url: string }>(`attachment-url?id=${a.id}`)
    return res.ok ? res.data.url : null
  } catch { return null }
}
