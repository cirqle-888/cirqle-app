/**
 * Who hears about what happened to a post the dispatcher handled.
 *
 * A post made from chat tells the person who confirmed it (or made it). A post
 * made on the Social calendar used to be sent by that screen's own publisher,
 * which told the admins when it failed; the dispatcher takes those posts over
 * once its migration is run, and the admins must go on hearing of them. And an
 * outcome somebody has to act on is never told to no one: with nobody recorded
 * against the post, it goes to the admins.
 */

export type NoticeOutcome = 'published' | 'failed' | 'needs_review' | 'manual' | 'checking'

/** The outcomes a person has to do something about. */
const NEEDS_A_PERSON: ReadonlySet<NoticeOutcome> = new Set(['failed', 'needs_review', 'manual'])

export interface NoticeAudience {
  /** The employee who confirmed or made the post, when one is recorded. */
  person: string | null
  /** Whether every admin is told as well. */
  admins: boolean
}

export function noticeAudience(input: { outcome: NoticeOutcome; fromChat: boolean; person: string | null | undefined }): NoticeAudience {
  const person = input.person || null
  const admins = NEEDS_A_PERSON.has(input.outcome) && (!input.fromChat || !person)
  return { person, admins }
}
