'use client'

import { createClient } from '@/lib/supabase/client'
import { createMyAvatarUploadUrl } from '@/app/(dashboard)/dashboard/profile/actions'
import { createRoomPictureUploadUrl } from '@/app/(dashboard)/dashboard/chat/actions'
import { AVATAR_BUCKET } from './rules'
import { compressAvatar } from './compress'

/**
 * Upload my own photo: made small on this device, then sent to my own folder.
 * Returns the address to save as my picture. Nothing is saved until the caller does so.
 */
export async function uploadMyAvatar(file: File): Promise<string> {
  const small = await compressAvatar(file)
  const prep = await createMyAvatarUploadUrl()
  if (!prep.ok) throw new Error(prep.error)
  const { error } = await createClient().storage.from(AVATAR_BUCKET)
    .uploadToSignedUrl(prep.data.storagePath, prep.data.token, small, { contentType: 'image/webp' })
  if (error) throw new Error('The photo could not be uploaded. Try again.')
  return prep.data.publicUrl
}

/**
 * Upload a picture for a chat room: made small (square) on this device, then
 * sent to the room's own folder. Returns the address to save with setRoomPicture.
 */
export async function uploadRoomPicture(conversationId: string, file: File): Promise<string> {
  const small = await compressAvatar(file)
  const prep = await createRoomPictureUploadUrl(conversationId)
  if (!prep.ok) throw new Error(prep.error)
  const { error } = await createClient().storage.from(AVATAR_BUCKET)
    .uploadToSignedUrl(prep.data.storagePath, prep.data.token, small, { contentType: 'image/webp' })
  if (error) throw new Error('The picture could not be uploaded. Try again.')
  return prep.data.publicUrl
}
