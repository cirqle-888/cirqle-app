/**
 * The in-app banner: the small card that says a message or a notification has
 * arrived while you are doing something else in the app.
 *
 * The rules that keep it from getting in the way live here, apart from the
 * drawing (components/comms/in-app-banner.tsx), so they can be tested:
 *   · one banner at a time. A second message from the same chat updates the
 *     one on screen and counts up; it does not slide a new card in.
 *   · a ringing reminder waits to be answered. An ordinary message arriving
 *     meanwhile is counted on the chat's badge but does not replace it.
 *   · a plain message is not announced where its chat list is already on
 *     screen: the row moving to the top with its badge is the announcement.
 */

export type BannerKind = 'message' | 'mention' | 'urgent' | 'reminder'

export interface Banner {
  /** What it is about: one chat, or the notifications as a group. Same key, same card. */
  key: string
  title: string
  body: string
  kind?: BannerKind
  /** Stays until tapped or dismissed (a reminder). */
  sticky?: boolean
  onClick: () => void
  /** How many arrivals this card stands for. */
  count: number
  /** When the latest one arrived: restarts the time the card stays up. */
  at: number
}

export type NewBanner = Omit<Banner, 'count' | 'at'>

/** The banner to show after `next` arrives while `prev` is (or is not) on screen. */
export function mergeBanner(prev: Banner | null, next: NewBanner, now: number = Date.now()): Banner {
  if (prev?.sticky && !next.sticky) return prev
  const count = prev && prev.key === next.key ? prev.count + 1 : 1
  return { ...next, count, at: now }
}

/**
 * Whether a banner should be raised at all.
 * `listOnScreen`: the chat list is visible right now (the chat page on a
 * computer, or on a phone with no chat open).
 */
export function shouldAnnounce(o: { kind: BannerKind | undefined; pageVisible: boolean; listOnScreen: boolean; sticky?: boolean }): boolean {
  // A reminder is shown whenever the app is next looked at.
  if (o.sticky) return true
  // Not looking at the app: the phone's or the computer's own notification
  // covers it, and a card raised now would only be stale on return.
  if (!o.pageVisible) return false
  if (o.listOnScreen && (o.kind === undefined || o.kind === 'message')) return false
  return true
}

/** How long a banner stays, in ms. Longer when it asks for more attention. */
export function bannerDuration(kind: BannerKind | undefined): number {
  return kind === 'urgent' || kind === 'mention' ? 6500 : 4500
}
