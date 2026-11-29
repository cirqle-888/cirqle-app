import { loadCurrentUser, type CurrentUser, type GuardFail } from './check'
import { PREVIEW_REFUSAL } from './preview'

/**
 * The write guard for a change that no permission key governs: the person's own
 * favourites, read marks, push devices and the like. Anyone signed in may make
 * it, except an admin viewing as someone else, who may look but never act as
 * them. Reads use loadCurrentUser, which works in a preview.
 */
export async function requireSignedIn(): Promise<{ ok: true; me: CurrentUser } | GuardFail> {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  if (me.isArchived) return { ok: false, error: 'Your account is archived.' }
  if (me.isViewAs) return PREVIEW_REFUSAL
  return { ok: true, me }
}
