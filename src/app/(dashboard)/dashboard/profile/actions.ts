'use server'

/**
 * My profile — what a person may do to their own record.
 * Today that is one thing: upload their own picture.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { requireSignedIn } from '@/lib/permissions/signed-in'
import { AVATAR_BUCKET, avatarStoragePath } from '@/lib/avatars/rules'

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

/**
 * A one-time address to upload my own photo to. The path is chosen here, inside
 * my own folder, so nobody can write a picture anywhere else. The photo has
 * already been made small in the app; saving it as my picture is a second step
 * (updateEmployeeAvatar), which checks the address again.
 */
export async function createMyAvatarUploadUrl(): Promise<Result<{ token: string; storagePath: string; publicUrl: string }>> {
  const auth = await requireSignedIn()
  if (!auth.ok) return auth
  const storagePath = avatarStoragePath(auth.me.employeeId, crypto.randomUUID())
  const admin = createAdminClient()
  const { data, error } = await admin.storage.from(AVATAR_BUCKET).createSignedUploadUrl(storagePath)
  if (error || !data) return { ok: false, error: 'Could not start the upload. Try again.' }
  const { data: pub } = admin.storage.from(AVATAR_BUCKET).getPublicUrl(storagePath)
  return { ok: true, data: { token: data.token, storagePath, publicUrl: pub.publicUrl } }
}
