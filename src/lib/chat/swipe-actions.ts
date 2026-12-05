/**
 * What a sideways swipe on a message does. Two directions, each set by the
 * person and kept on this device (localStorage): the defaults are the two
 * things people do most — reply, and forward.
 *
 * Pure: the list of actions, the defaults, and reading/writing the setting.
 */

export type SwipeActionId = 'reply' | 'forward' | 'thread' | 'info' | 'heart' | 'star' | 'pin' | 'remind' | 'copy' | 'none'

export const SWIPE_ACTIONS: { id: SwipeActionId; label: string; hint: string }[] = [
  { id: 'reply', label: 'Reply', hint: 'Quote the message in the composer' },
  { id: 'forward', label: 'Forward', hint: 'Send it to another chat' },
  { id: 'thread', label: 'Open thread', hint: 'Reply in a thread under it' },
  { id: 'info', label: 'Who has seen it', hint: 'Names and times (any message in a group)' },
  { id: 'heart', label: 'Heart', hint: 'React with ❤️' },
  { id: 'star', label: 'Star', hint: 'Keep it in Starred messages' },
  { id: 'pin', label: 'Pin', hint: 'Pin it for everyone in the chat' },
  { id: 'remind', label: 'Remind about it', hint: 'Set a reminder about the message' },
  { id: 'copy', label: 'Copy', hint: 'Copy the text' },
  { id: 'none', label: 'Nothing', hint: 'Swiping this way does nothing' },
]

export interface SwipeActions {
  /** Finger moving left to right. */
  right: SwipeActionId
  /** Finger moving right to left. */
  left: SwipeActionId
}

export const DEFAULT_SWIPE_ACTIONS: SwipeActions = { right: 'reply', left: 'forward' }

export const SWIPE_ACTIONS_KEY = 'chat-swipe-actions'

const isId = (v: unknown): v is SwipeActionId => SWIPE_ACTIONS.some(a => a.id === v)

/** Read the stored setting; anything unreadable falls back to the defaults, direction by direction. */
export function parseSwipeActions(raw: string | null | undefined): SwipeActions {
  if (!raw) return DEFAULT_SWIPE_ACTIONS
  try {
    const o = JSON.parse(raw) as Partial<SwipeActions>
    return {
      right: isId(o.right) ? o.right : DEFAULT_SWIPE_ACTIONS.right,
      left: isId(o.left) ? o.left : DEFAULT_SWIPE_ACTIONS.left,
    }
  } catch { return DEFAULT_SWIPE_ACTIONS }
}

export function loadSwipeActions(): SwipeActions {
  if (typeof window === 'undefined') return DEFAULT_SWIPE_ACTIONS
  try { return parseSwipeActions(window.localStorage.getItem(SWIPE_ACTIONS_KEY)) } catch { return DEFAULT_SWIPE_ACTIONS }
}

export function saveSwipeActions(actions: SwipeActions): void {
  try { window.localStorage.setItem(SWIPE_ACTIONS_KEY, JSON.stringify(actions)) } catch { /* private mode */ }
}
