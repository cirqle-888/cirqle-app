// The unsent choices a person made in the Schedule sheet, kept on the device so
// a closed sheet can be picked up again.
//
// A draft belongs to whoever it was made for. A room that is linked to nobody
// first asks "Who is this for?", and the accounts and the posting times differ
// for every answer. A draft written for one answer, or before any answer, must
// not decide the accounts or the time for another: it used to, which left the
// sheet with no account picked and no time, or with another client's accounts
// in the batch and no way to take them out. The words a person typed are theirs
// whoever the post is for, so those are always kept.
import type { Placement } from './capabilities'

export interface DeviceDraft {
  /** The sheet's client or own-brand id the draft was made for; null while nobody is picked. */
  forId: string | null
  selected: string[]
  placement: Placement
  alsoStory: boolean
  caption: string
  hashtags: string
  fbOwn: boolean
  fbCaption: string
  altText: string
  firstComment: string
  timeKey: string
  customLocal: string
  expiresOn: string
}

const PLACEMENTS: Placement[] = ['feed', 'carousel', 'reel', 'story']
const text = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback)
const flag = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

/**
 * What the sheet opens with: the server's fresh defaults, with what was kept on
 * this device laid over them where it still applies.
 *
 * `saved` is whatever was read from storage and is trusted for nothing: a
 * missing or mistyped field falls back to the server's value.
 */
export function restoreDraft(server: DeviceDraft, saved: unknown, offered: { accountIds: string[]; timeKeys: string[] }): DeviceDraft {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return server
  const s = saved as Record<string, unknown>

  const out: DeviceDraft = {
    ...server,
    caption: text(s.caption, server.caption),
    hashtags: text(s.hashtags, server.hashtags),
    fbOwn: flag(s.fbOwn, server.fbOwn),
    fbCaption: text(s.fbCaption, server.fbCaption),
    altText: text(s.altText, server.altText),
    firstComment: text(s.firstComment, server.firstComment),
    expiresOn: text(s.expiresOn, server.expiresOn),
  }
  // Made for someone else, or before anyone was picked: the accounts, the
  // format and the time are the server's for who it is for now.
  if (server.forId === null || s.forId !== server.forId) return out

  if (Array.isArray(s.selected)) {
    const kept = s.selected.filter((id): id is string => typeof id === 'string' && offered.accountIds.includes(id))
    // Every saved account has since gone: start from the defaults, not from nothing.
    out.selected = kept.length > 0 || s.selected.length === 0 ? [...new Set(kept)] : server.selected
  }
  if (PLACEMENTS.includes(s.placement as Placement)) out.placement = s.placement as Placement
  out.alsoStory = flag(s.alsoStory, server.alsoStory)

  if (s.timeKey === 'custom' && typeof s.customLocal === 'string' && s.customLocal) {
    out.timeKey = 'custom'
    out.customLocal = s.customLocal
  } else if (typeof s.timeKey === 'string' && offered.timeKeys.includes(s.timeKey)) {
    out.timeKey = s.timeKey
  }
  return out
}
