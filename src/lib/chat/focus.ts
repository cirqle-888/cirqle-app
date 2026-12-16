/**
 * Focus: talking about one piece of work inside a client's main chat.
 *
 * Someone picks a task, request or post from the Work panel and presses Focus.
 * A band under the chat's header then says what is being talked about, every
 * message sent meanwhile carries that work's tag, and a copy of it is kept in
 * the work's own discussion, so opening the task later shows the whole talk.
 *
 * Nothing is stored about the focus itself: it is read from the messages.
 *   · a system line with `metadata.focusEvent` starts or ends it;
 *   · each message sent meanwhile carries `metadata.focus`.
 * It ends when someone presses Done, when another piece of work is focused
 * (or a message names another task as "#456"), or by itself once nobody has
 * said anything for half an hour. Read this way, every device agrees without a
 * new table, and a chat kept on the device (message-store) still knows it.
 *
 * Pure rules only; focus-server reads and writes.
 */

/** What is being talked about. `label` is the work chat's name ("#12 Menu card"): never a person's name. */
export interface FocusRef { threadId: string; label: string }

/** Half an hour with nothing said ends a focus. */
export const FOCUS_IDLE_MS = 30 * 60 * 1000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function asFocus(value: unknown): FocusRef | null {
  const f = value as Partial<FocusRef> | null | undefined
  if (!f || typeof f.threadId !== 'string' || !UUID.test(f.threadId)) return null
  return { threadId: f.threadId.toLowerCase(), label: typeof f.label === 'string' && f.label.trim() ? f.label.trim().slice(0, 120) : 'this work' }
}

/** The work a message was said about (`metadata.focus`). */
export function readFocus(metadata: unknown): FocusRef | null {
  return asFocus((metadata as { focus?: unknown } | null | undefined)?.focus)
}

/** A line that starts or ends a focus (`metadata.focusEvent`). */
export function readFocusEvent(metadata: unknown): { type: 'start' | 'end'; focus: FocusRef | null } | null {
  const meta = metadata as { focusEvent?: unknown; focus?: unknown } | null | undefined
  if (meta?.focusEvent !== 'start' && meta?.focusEvent !== 'end') return null
  return { type: meta.focusEvent, focus: asFocus(meta.focus) }
}

/** Where a copy kept in the work's discussion came from (`metadata.focusFrom`). */
export function readFocusFrom(metadata: unknown): { conversationId: string; messageId: string } | null {
  const f = (metadata as { focusFrom?: { conversationId?: unknown; messageId?: unknown } } | null | undefined)?.focusFrom
  if (!f || typeof f.conversationId !== 'string' || typeof f.messageId !== 'string') return null
  return { conversationId: f.conversationId, messageId: f.messageId }
}

export interface FocusMessage {
  createdAt: string
  kind?: string
  metadata?: unknown
  deletedAt?: string | null
  parentId?: string | null
}

/**
 * What the chat is talking about right now, from its messages (any order).
 * The newest message that says anything about a focus decides: an end line
 * means none, a start line or a tagged message means that work — unless the
 * chat has been silent for half an hour since its newest message.
 */
export function currentFocus(messages: readonly FocusMessage[], now: number = Date.now()): FocusRef | null {
  let newest = 0
  let decidedAt = 0
  let decided: FocusRef | null = null
  for (const m of messages) {
    if (m.parentId) continue   // a reply inside a thread is not the room talking
    const at = Date.parse(m.createdAt)
    if (!Number.isFinite(at)) continue
    if (at > newest) newest = at
    const event = m.kind === 'system' ? readFocusEvent(m.metadata) : null
    // A deleted message still shows the focus was on when it was sent.
    const focus = event ? (event.type === 'start' ? event.focus : null) : m.kind === 'system' ? undefined : readFocus(m.metadata) ?? undefined
    if (focus === undefined) continue
    if (at >= decidedAt) { decidedAt = at; decided = focus }
  }
  if (!decided || now - newest > FOCUS_IDLE_MS) return null
  return decided
}

/** Task numbers a message names, as "#456". Not part of a word or a longer number, and not a colour code. */
export function taskNumbersIn(text: string): number[] {
  const found: number[] = []
  for (const match of (text || '').matchAll(/(?:^|[\s(,;:])#(\d{1,7})(?![\w-])/g)) {
    const n = Number(match[1])
    if (n > 0 && !found.includes(n)) found.push(n)
  }
  return found.slice(0, 5)
}

/** The lines the room reads. CQID only: never a name. */
export const focusStartLine = (cqid: string, label: string) => `${cqid} is talking about ${label}`
export const focusEndLine = (cqid: string, label: string) => `${cqid} finished talking about ${label}`

/** May this kind of room hold a focus: a client's own chat, not a piece of work's discussion or a direct chat. */
export function canHoldFocus(room: { type?: string | null; clientId?: string | null }): boolean {
  if (!room.clientId) return false
  return !['plan_item', 'request', 'task', 'plan', 'dm'].includes(room.type ?? '')
}
