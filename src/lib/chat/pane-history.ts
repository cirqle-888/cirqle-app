/**
 * Chat panes and the browser's own Back.
 *
 * The chat page shows two things in one address: the list of chats, and one
 * open chat. Opening a chat only changed what React held, so the phone's back
 * gesture — and the browser's Back button — left the page altogether and
 * landed on the dashboard. Opening a chat is a step of its own now, so Back
 * means "the list of chats", as it does in every messaging app.
 *
 * Switching straight from one chat to another replaces that step instead of
 * stacking another, so Back always means the list and never "the chat before
 * this one" — no one wants to press Back eleven times after reading eleven
 * chats.
 */

/** The query parameter carrying the open chat. Also what a notification links to. */
export const PANE_PARAM = 'c'

/** Which chat the address says is open, if any. */
export function paneFromSearch(search: string): string | null {
  const pane = new URLSearchParams(search).get(PANE_PARAM)
  return pane ? pane : null
}

/**
 * Opening a chat while `open` is on screen: a new step in the history, or does
 * it stand in for the step we are on? Coming from the list is a new step;
 * moving between chats, or re-opening the one already open, is not.
 */
export function historyAction(open: string | null): 'push' | 'replace' {
  return open === null ? 'push' : 'replace'
}

/** The address for a pane — the bare page when nothing is open. */
export function paneUrl(pathname: string, pane: string | null, search = ''): string {
  const params = new URLSearchParams(search)
  if (pane) params.set(PANE_PARAM, pane)
  else params.delete(PANE_PARAM)
  const rest = params.toString()
  return rest ? `${pathname}?${rest}` : pathname
}

/** What this app keeps in a history entry of its own. */
export interface PaneState { cirqlePane?: boolean }

/**
 * The state to hand `history.replaceState` when moving between chats: only
 * our own marker, never the entry's whole state.
 *
 * Next.js wraps `replaceState`. Handed a state that already carries its own
 * bookkeeping (`__NA`, which every entry it made has), it assumes Next made the
 * call and does NOT tell its router the address changed. The address bar then
 * said chat B while `useSearchParams` still said chat A, and the deep-link
 * effect, seeing "A" next time the list updated, opened A again: on a wide
 * screen, where switching chats replaces the step, every chat snapped back to
 * the first one opened. Handed a state without it, Next copies its bookkeeping
 * over itself and keeps its router in step.
 */
export function ownPaneState(current: unknown): PaneState {
  const mine = (current as PaneState | null)?.cirqlePane
  return mine ? { cirqlePane: true } : {}
}

/**
 * Is `link` (what the router says `?c=` is) still what the address bar says?
 * When not, the router's copy is stale and must not be acted on.
 */
export function linkStillCurrent(link: string, search: string): boolean {
  return paneFromSearch(search) === link
}
