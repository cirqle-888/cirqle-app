'use client'

/**
 * Saving and sharing a chat attachment in the best quality there is.
 *
 * A picture in chat is shown shrunk; the untouched file is kept beside it
 * when the sender asked for full quality. Save and Share take that one when
 * it exists, otherwise the file as shown. On a phone the file goes to the
 * share sheet (Save to Photos, Instagram, WhatsApp, Drive…); in a browser it
 * is saved through a link that carries `Content-Disposition: attachment`, so
 * it lands in Downloads instead of opening in a tab; the desktop app catches
 * that same link and puts it in its download shelf.
 */

import { getAttachmentUrl } from '@/app/(dashboard)/dashboard/chat/actions'
import { isNative } from '@/lib/native'
import { deliverFile } from '@/lib/native-files'

export interface MediaRef {
  id: string
  name: string
  mimeType?: string | null
  /** A link that saves the kept original, when there is one (ChatAttachment.originalUrl). */
  originalUrl?: string | null
}

export type ShareOutcome = 'shared' | 'saved' | 'cancelled' | 'failed'

/** A link that saves the file (the original when it was kept). */
export async function saveLinkFor(ref: MediaRef): Promise<string> {
  if (ref.originalUrl) return ref.originalUrl
  const res = await getAttachmentUrl(ref.id, { variant: 'original', download: true })
  if (!res.ok) throw new Error(res.error)
  return res.data.url
}

async function fetchFile(url: string, ref: MediaRef): Promise<File> {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error(`Could not read the file (${res.status}).`)
  const blob = await res.blob()
  return new File([blob], ref.name, { type: blob.type || ref.mimeType || 'application/octet-stream' })
}

function isCancel(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name ?? ''
  const msg = String((e as { message?: string } | null)?.message ?? '').toLowerCase()
  return name === 'AbortError' || msg.includes('cancel') || msg.includes('abort')
}

/** Save the file: share sheet on a phone, a download in a browser or the desktop app. */
export async function saveAttachment(ref: MediaRef): Promise<ShareOutcome> {
  const url = await saveLinkFor(ref)
  if (isNative()) {
    try { return (await deliverFile(await fetchFile(url, ref), ref.name)) ? 'saved' : 'failed' }
    catch {
      // The file could not be read into the app: the phone's browser saves it instead.
      window.open(url, '_blank', 'noopener')
      return 'saved'
    }
  }
  const a = document.createElement('a')
  a.href = url
  a.download = ref.name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  return 'saved'
}

/**
 * Share the file: the phone's share sheet, the browser's when it can take
 * files (Android Chrome, Safari), otherwise saved for sharing from the file.
 */
export async function shareAttachment(ref: MediaRef): Promise<ShareOutcome> {
  const url = await saveLinkFor(ref)
  if (isNative()) {
    try { return (await deliverFile(await fetchFile(url, ref), ref.name)) ? 'shared' : 'failed' }
    catch { window.open(url, '_blank', 'noopener'); return 'saved' }
  }
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean; share?: (d: ShareData) => Promise<void> }
  if (nav.share && nav.canShare) {
    try {
      const file = await fetchFile(url, ref)
      if (nav.canShare({ files: [file] })) {
        await nav.share({ files: [file], title: ref.name })
        return 'shared'
      }
    } catch (e) {
      if (isCancel(e)) return 'cancelled'
      // Could not read or share the file here: fall through to a plain save.
    }
  }
  return saveAttachment(ref)
}
