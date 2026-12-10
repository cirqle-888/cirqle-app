/**
 * Work that follows the chat.
 *
 * A file sent about a piece of work starts it; Approve on that file delivers
 * it; Needs changes opens it again. Nobody has to visit the Tasks page to say
 * what the chat already shows.
 *
 * Which work a message is about:
 *   · in a task's, request's or plan item's own discussion: that work;
 *   · in a client's main room: the sender's only open task for that client.
 *     With several open, nothing is guessed: the sender is asked (the bubble
 *     offers "Which task is this for?").
 *
 * The pure rules (what each event moves a status to) are at the top and unit
 * tested; work-link-server reads and writes.
 */
/** What a message's metadata.work carries. `label` is "#12 Title": never a person's name. */
export interface WorkRef { kind: 'task' | 'request'; id: string; label: string }
export type WorkEvent = 'started' | 'approved' | 'changes'

export function readWorkRef(metadata: unknown): WorkRef | null {
  const w = (metadata as { work?: unknown } | null)?.work as Partial<WorkRef> | undefined
  if (!w || (w.kind !== 'task' && w.kind !== 'request') || typeof w.id !== 'string') return null
  return { kind: w.kind, id: w.id, label: typeof w.label === 'string' ? w.label : '' }
}

/**
 * Where an event moves a task, or null when it leaves it alone. Done,
 * invoiced and cancelled work is never touched from the chat: Done is what
 * billing and contribution scores are counted on, so it stays a deliberate step.
 */
export function taskStatusAfter(event: WorkEvent, from: string): string | null {
  if (event === 'started') return from === 'pending' ? 'in_progress' : null
  if (event === 'approved') return from === 'pending' || from === 'in_progress' ? 'delivered' : null
  return from === 'delivered' || from === 'pending' ? 'in_progress' : null
}

/** The same for a request that has no task yet. */
export function requestStatusAfter(event: WorkEvent, from: string): string | null {
  const waiting = ['submitted', 'under_review', 'approved', 'waiting_for_content']
  const going = ['started', 'in_progress', 'revision_requested']
  if (event === 'started') return waiting.includes(from) ? 'in_progress' : null
  if (event === 'approved') return waiting.includes(from) || going.includes(from) ? 'delivered' : null
  return from === 'delivered' || waiting.includes(from) || from === 'started' || from === 'in_progress' ? 'revision_requested' : null
}

/** How a status reads in the chat. */
export const WORK_STATUS_LABEL: Record<string, string> = {
  pending: 'New', in_progress: 'Started', delivered: 'Delivered', done: 'Done', invoiced: 'Invoiced', cancelled: 'Cancelled',
  submitted: 'New', under_review: 'New', approved: 'New', started: 'Started', waiting_for_content: 'Waiting for content',
  revision_requested: 'Changes asked', completed: 'Done', rejected: 'Rejected', archived: 'Archived',
  planned: 'Planned',
}

/** Work that is still to be finished, for the Work panel's "Open" filter. */
export function isOpenWork(status: string): boolean {
  return !['delivered', 'done', 'invoiced', 'cancelled', 'completed', 'rejected', 'archived'].includes(status)
}

/** Not started yet, and not a task yet: the Work panel offers "Start". */
export function canStartWork(kind: string, status: string): boolean {
  if (kind === 'plan') return status === 'planned'
  return kind === 'request' && ['submitted', 'under_review', 'approved', 'waiting_for_content'].includes(status)
}
