'use client'

/**
 * Send one file for a chat message, to whichever store it belongs in.
 *
 * The server decides where it goes and hands back a link that works once; the
 * file travels from this device straight to that store, never through the app.
 * Returns the address to record with the message.
 */

import { isNetworkError } from '@/lib/errors/network'
import { KEEP_FOREVER } from '@/lib/storage/upload-options'
import { createClient } from '@/lib/supabase/client'
import { createAttachmentUploadUrl } from '@/app/(dashboard)/dashboard/chat/actions'

export async function uploadChatFile(input: {
  conversationId: string
  file: Blob
  fileName: string
  /** How much has gone, 0 to 1. Only reported for a heavy file sent to R2. */
  onProgress?: (fraction: number) => void
  /** Abort a part-finished upload — what "Stop" does. */
  signal?: AbortSignal
}): Promise<string> {
  const prep = await createAttachmentUploadUrl({
    conversationId: input.conversationId,
    fileName: input.fileName,
    sizeBytes: input.file.size,
  })
  if (!prep.ok) throw new Error(prep.error)

  if (prep.data.store === 'r2') {
    await putWithProgress(prep.data.uploadUrl, input.file, input.onProgress, input.signal)
    return prep.data.storagePath
  }

  const { error } = await createClient().storage
    .from('chat-attachments')
    .uploadToSignedUrl(prep.data.storagePath, prep.data.token, input.file, KEEP_FOREVER)
  if (error) throw uploadError('Upload failed. Try again.', isNetworkError(error) || isNetworkError((error as { originalError?: unknown }).originalError))
  return prep.data.storagePath
}

/**
 * The words shown stay the same; `network` tells the outbox that the file
 * never reached the store (no connection), so it is tried again by itself.
 */
function uploadError(message: string, network: boolean): Error {
  return Object.assign(new Error(message), { network })
}

/**
 * PUT one file, reporting how far it has got. Sent through XMLHttpRequest
 * rather than fetch, which cannot report upload progress — and a 200 MB file
 * with no sign of movement looks like a hung app.
 */
function putWithProgress(
  url: string, file: Blob,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('Upload stopped.')); return }
    const xhr = new XMLHttpRequest()
    const stop = () => xhr.abort()
    signal?.addEventListener('abort', stop)
    const done = (finish: () => void) => { signal?.removeEventListener('abort', stop); finish() }

    xhr.open('PUT', url, true)
    xhr.setRequestHeader('content-type', file.type || 'application/octet-stream')
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total)
    }
    xhr.onload = () => done(() => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      // 403 here almost always means the link sat unused until it expired.
      else reject(new Error(xhr.status === 403
        ? 'The upload link expired. Try sending the file again.'
        : 'Upload failed — check your connection and try again.'))
    })
    xhr.onerror = () => done(() => reject(uploadError('Upload failed — check your connection and try again.', true)))
    xhr.ontimeout = () => done(() => reject(new Error('Upload timed out. Try again on a stronger connection.')))
    xhr.onabort = () => done(() => reject(new Error('Upload stopped.')))
    xhr.send(file)
  })
}
