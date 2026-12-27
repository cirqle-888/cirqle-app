/**
 * Words the publisher saves on a post and the calendar screen recognises.
 * Client-safe: no I/O, no server imports.
 */

/** Saved as publish_error when the request that makes a post public got no answer from Meta. */
export const UNCONFIRMED_PUBLISH = 'Meta did not confirm whether this was posted. Check the account before trying again: it may already be live.'

/** Whether a post's saved error says its last try may have gone out after all. */
export function mayBeLive(publishError: string | null | undefined): boolean {
  return (publishError ?? '').startsWith('Meta did not confirm')
}

/**
 * A post whose last try got no answer: it may be on the page already. That is
 * so while it is failed, and still so when it was cancelled after that: a
 * cancelled post can be approved again, and nobody has looked meanwhile.
 * Once someone has said they looked, the post moves on to another status and
 * is not asked about again, though the old words stay on the row.
 */
export function mayBeLivePost(post: { status?: string | null; publish_error?: string | null }): boolean {
  return (post.status === 'failed' || post.status === 'cancelled') && mayBeLive(post.publish_error)
}

/** Said when such a post is sent again by someone who has not said they looked. */
export const LOOK_BEFORE_RESEND = 'Meta did not answer the last time this was sent, so it may be on the page already. Open the page and look, then confirm it is not there before sending it again.'

/**
 * Why a post may not be sent, scheduled or passed on for approval yet; null
 * when it may. Every way of sending a post asks this, so a post that may be
 * live cannot go out a second time through a different button.
 */
export function resendProblem(post: { status?: string | null; publish_error?: string | null }, checkedNotLive: boolean | undefined): string | null {
  return mayBeLivePost(post) && checkedNotLive !== true ? LOOK_BEFORE_RESEND : null
}
