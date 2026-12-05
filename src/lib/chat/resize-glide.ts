/**
 * The message list changes height by a keyboard's worth (the phone keyboard
 * opening or closing): everything on screen would move that far in one frame.
 * This works out where each part should START so it can slide to its new
 * place instead. Pure; `useChatScroll` runs the animation.
 */

/** A smaller change is the typing box growing a line, or a reply bar: it just lands. */
export const GLIDE_MIN = 120
export const GLIDE_MS = 240
/** Fast off the mark, soft landing: the move is under way in the first frame, so nothing feels late. */
export const GLIDE_EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

export interface GlidePlan {
  /** The messages, inside the list: start this far below where they now are. */
  content: number
  /** The whole list, inside its frame: start this far from where it now is (never positive). */
  list: number
  /** Everything laid out under the list (the typing box): start this far from where it now is. */
  below: number
}

/**
 * @param shrink   how much shorter the list became (negative: taller)
 * @param scrolled how far its scroll position moved to keep the place (positive: down)
 */
export function glidePlan(shrink: number, scrolled: number): GlidePlan | null {
  if (!Number.isFinite(shrink) || !Number.isFinite(scrolled)) return null
  if (Math.abs(shrink) < GLIDE_MIN) return null
  // The scroll position can never have moved further than the height changed.
  const moved = Math.max(-Math.abs(shrink), Math.min(Math.abs(shrink), scrolled))
  return {
    // Shorter: the messages were scrolled up to keep the last one in view.
    // Sliding them inside the list leaves its top edge where it is.
    content: shrink > 0 ? Math.max(0, moved) : 0,
    // Taller: the messages dropped. They cannot be slid inside the list (moving
    // them up would shorten what it can scroll), so the list itself slides,
    // cut off at the top of its frame.
    list: shrink < 0 ? Math.min(0, moved) : 0,
    below: shrink,
  }
}
