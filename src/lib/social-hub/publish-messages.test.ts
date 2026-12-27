import { describe, expect, it } from 'vitest'
import { LOOK_BEFORE_RESEND, UNCONFIRMED_PUBLISH, mayBeLive, mayBeLivePost, resendProblem } from './publish-messages'

describe('a post that may already be on the page', () => {
  it('is recognised by the words the publisher saves when Meta did not answer', () => {
    expect(mayBeLive(UNCONFIRMED_PUBLISH)).toBe(true)
    expect(mayBeLive('Error validating access token: Session has expired.')).toBe(false)
    expect(mayBeLive(null)).toBe(false)
    expect(mayBeLive(undefined)).toBe(false)
  })

  it('is a failed post with those words, and still one when it was cancelled after that', () => {
    expect(mayBeLivePost({ status: 'failed', publish_error: UNCONFIRMED_PUBLISH })).toBe(true)
    expect(mayBeLivePost({ status: 'failed', publish_error: '(#324) Requires upload file' })).toBe(false)
    // Cancelling is not looking. A cancelled post can be approved again, and
    // would then go out with nobody having opened the page.
    expect(mayBeLivePost({ status: 'cancelled', publish_error: UNCONFIRMED_PUBLISH })).toBe(true)
    expect(mayBeLivePost({ status: 'cancelled', publish_error: null })).toBe(false)
    // Sent for approval again by someone who looked: the old words stay on the
    // row, and the approver is not asked a second time.
    expect(mayBeLivePost({ status: 'awaiting_approval', publish_error: UNCONFIRMED_PUBLISH })).toBe(false)
    expect(mayBeLivePost({ status: 'published', publish_error: null })).toBe(false)
    expect(mayBeLivePost({})).toBe(false)
  })

  it('is not sent, scheduled or passed on again until someone says they looked', () => {
    const post = { status: 'failed', publish_error: UNCONFIRMED_PUBLISH }
    expect(resendProblem(post, undefined)).toBe(LOOK_BEFORE_RESEND)
    expect(resendProblem(post, false)).toBe(LOOK_BEFORE_RESEND)
    expect(resendProblem(post, true)).toBeNull()
    const cancelled = { status: 'cancelled', publish_error: UNCONFIRMED_PUBLISH }
    expect(resendProblem(cancelled, undefined)).toBe(LOOK_BEFORE_RESEND)
    expect(resendProblem(cancelled, true)).toBeNull()
  })

  it('does not hold back any other post', () => {
    for (const status of ['draft', 'awaiting_approval', 'approved', 'scheduled', 'changes_requested']) expect(resendProblem({ status, publish_error: null }, undefined)).toBeNull()
    // A plain refusal is safe to try again: Meta said no, so nothing went up.
    expect(resendProblem({ status: 'failed', publish_error: 'Error validating access token: Session has expired.' }, undefined)).toBeNull()
  })

  it('takes nothing but a plain yes as "I looked"', () => {
    const post = { status: 'failed', publish_error: UNCONFIRMED_PUBLISH }
    expect(resendProblem(post, 'yes' as unknown as boolean)).toBe(LOOK_BEFORE_RESEND)
    expect(resendProblem(post, 1 as unknown as boolean)).toBe(LOOK_BEFORE_RESEND)
  })
})
