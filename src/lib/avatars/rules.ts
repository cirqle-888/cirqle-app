/**
 * What a person's picture may be.
 *
 *   null         no picture: their colour and the end of their CQID show
 *   preset:1…8   one of the built-in illustrations
 *   https://…    a photo they uploaded themselves, made small in the app first
 *
 * An uploaded photo lives in a folder named after the person, and nothing else
 * is accepted as a picture address — not a link to another site (which would
 * tell that site every time the picture is shown), and not someone else's folder.
 */

/** A public bucket that already exists; pictures sit under their own folder in it. */
export const AVATAR_BUCKET = 'company-branding'
export const AVATAR_FOLDER = 'avatars'

const PRESET = /^preset:[1-8]$/
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const UPLOAD_PATH = new RegExp(`^/storage/v1/object/public/${AVATAR_BUCKET}/${AVATAR_FOLDER}/(${UUID})/[\\w.-]+$`, 'i')

export function isPresetAvatar(value: unknown): value is string {
  return typeof value === 'string' && PRESET.test(value)
}

/** Where a new upload for this person goes. */
export function avatarStoragePath(employeeId: string, fileId: string): string {
  return `${AVATAR_FOLDER}/${employeeId}/${fileId}.webp`
}

/**
 * Whose uploaded photo this address is, or null when it is not one of ours.
 * `storageOrigin` is this app's own storage address; when given, a look-alike
 * path on any other site is refused.
 */
export function uploadedAvatarOwner(value: unknown, storageOrigin?: string | null): string | null {
  if (typeof value !== 'string' || !value.startsWith('https://')) return null
  let url: URL
  try { url = new URL(value) } catch { return null }
  if (url.search || url.hash) return null
  if (storageOrigin) {
    try { if (new URL(storageOrigin).origin !== url.origin) return null } catch { return null }
  }
  return UPLOAD_PATH.exec(url.pathname)?.[1]?.toLowerCase() ?? null
}

/** May this value be saved as this person's picture? */
export function isAllowedAvatar(value: string | null, employeeId: string, storageOrigin?: string | null): boolean {
  if (value === null) return true
  if (isPresetAvatar(value)) return true
  return uploadedAvatarOwner(value, storageOrigin) === employeeId.toLowerCase()
}

/** The picture to show for a person, or null when what is stored is not a picture we accept. */
export function shownAvatar(value: unknown, storageOrigin?: string | null): string | null {
  if (isPresetAvatar(value)) return value
  return uploadedAvatarOwner(value, storageOrigin) ? (value as string) : null
}

/** A chat room's picture: room-pictures/<conversation id>/<file>.webp in the same bucket. */
export const ROOM_PICTURE_FOLDER = 'room-pictures'
const ROOM_PATH = new RegExp(`^/storage/v1/object/public/${AVATAR_BUCKET}/${ROOM_PICTURE_FOLDER}/(${UUID})/[\\w.-]+$`, 'i')

export function roomPictureStoragePath(conversationId: string, fileId: string): string {
  return `${ROOM_PICTURE_FOLDER}/${conversationId}/${fileId}.webp`
}

/** Which room this uploaded room picture belongs to, or null when it is not one of ours. */
export function roomPictureOwner(value: unknown, storageOrigin?: string | null): string | null {
  if (typeof value !== 'string' || !value.startsWith('https://')) return null
  let url: URL
  try { url = new URL(value) } catch { return null }
  if (url.search || url.hash) return null
  if (storageOrigin) {
    try { if (new URL(storageOrigin).origin !== url.origin) return null } catch { return null }
  }
  return ROOM_PATH.exec(url.pathname)?.[1]?.toLowerCase() ?? null
}
