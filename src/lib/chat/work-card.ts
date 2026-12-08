/**
 * The work card at the top of a discussion room: which record the room is
 * about, and how its status reads. Pure — the reads and writes live in the
 * chat's work-card-actions.
 */

export type WorkCardKind = 'task' | 'request' | 'plan_item' | 'plan'

export interface WorkCard {
  kind: WorkCardKind
  id: string
  /** "#1042" for a task, the reference number of a request. */
  ref: string | null
  title: string
  status: string
  statusLabel: string
  date: string | null
  dateLabel: string
  client: string | null
  service: string | null
  /** CQIDs only: the browser masks names as it may. */
  assignees: { employeeId: string; cqid: string }[]
  href: string
  /** Statuses this person may move it to; empty when they may not. */
  statusOptions: { value: string; label: string }[]
  canAssign: boolean
  multiAssign: boolean
  /** Reference pictures and links of the work, pictures first. */
  references: WorkReference[]
}

export interface WorkReference { url: string; label: string; image: boolean }

/** Lines of a description that are nothing but a web address (how a request carries its reference pictures). */
export function urlLines(text: string | null | undefined): { url: string }[] {
  return (text ?? '').split('\n').map(l => l.trim()).filter(l => /^https?:\/\/\S+$/i.test(l)).map(url => ({ url }))
}

const IMAGE_URL = /\.(png|jpe?g|webp|gif|avif)(\?|#|$)/i

/**
 * The work's references as one list: web links only (http/https), each once,
 * pictures first. A link is a picture when its address ends like one or it
 * sits in the plan's reference-picture store.
 */
export function collectReferences(links: { url?: unknown; label?: unknown }[], max = 24): WorkReference[] {
  const out: WorkReference[] = []
  for (const l of links) {
    if (typeof l?.url !== 'string' || !l.url.trim()) continue
    let href: string
    try {
      const u = new URL(l.url.trim())
      if (u.protocol !== 'https:' && u.protocol !== 'http:') continue
      href = u.href
    } catch { continue }
    if (out.some(x => x.url === href)) continue
    const image = IMAGE_URL.test(href) || href.includes('/social-refs/')
    const label = typeof l.label === 'string' && l.label.trim() ? l.label.trim().slice(0, 60) : image ? 'Reference' : new URL(href).hostname.replace(/^www\./, '')
    out.push({ url: href, label, image })
  }
  return [...out.filter(r => r.image), ...out.filter(r => !r.image)].slice(0, max)
}

/** Request statuses a person sets by hand from the card (the rest are the system's or the review screen's). */
export const REQUEST_CARD_STATUSES = ['in_progress', 'waiting_for_content', 'revision_requested', 'delivered', 'completed', 'cancelled'] as const

interface RoomLinks {
  type?: string | null
  task_id?: string | null
  request_id?: string | null
  plan_item_id?: string | null
  plan_id?: string | null
}

/**
 * The record a room's card shows. One piece of work can be a post, then a
 * request, then a task, all sharing one room: the card follows the work to
 * its latest form, where it is actually managed.
 */
export function pickWorkRecord(room: RoomLinks | null | undefined): { kind: WorkCardKind; id: string } | null {
  if (!room) return null
  const type = room.type ?? ''
  if (['task', 'request', 'plan_item'].includes(type)) {
    if (room.task_id) return { kind: 'task', id: room.task_id }
    if (room.request_id) return { kind: 'request', id: room.request_id }
    if (room.plan_item_id) return { kind: 'plan_item', id: room.plan_item_id }
    return null
  }
  if (type === 'plan' && room.plan_id) return { kind: 'plan', id: room.plan_id }
  return null
}

const LABELS: Record<string, string> = {
  pending: 'Pending', in_progress: 'In progress', delivered: 'Delivered', done: 'Done',
  cancelled: 'Cancelled', invoiced: 'Invoiced', paid: 'Paid',
  submitted: 'New', under_review: 'Under review', approved: 'Approved', started: 'Started',
  waiting_for_content: 'Waiting for content', revision_requested: 'Revision requested',
  completed: 'Completed', rejected: 'Rejected', archived: 'Archived',
}

/** A status in plain words; one we do not know is shown as written, tidied. */
export function statusLabel(kind: WorkCardKind, status: string): string {
  if (!status) return '—'
  if (kind === 'request' && status === 'delivered') return 'With client'
  return LABELS[status] ?? status.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())
}

export type StatusTone = 'todo' | 'doing' | 'waiting' | 'done' | 'off'

/** The colour family of a status chip. */
export function statusTone(status: string): StatusTone {
  if (['done', 'completed', 'paid', 'invoiced', 'posted', 'published'].includes(status)) return 'done'
  if (['cancelled', 'rejected', 'archived'].includes(status)) return 'off'
  if (['waiting_for_content', 'revision_requested', 'delivered'].includes(status)) return 'waiting'
  if (['in_progress', 'started', 'active', 'tasked', 'requested'].includes(status)) return 'doing'
  return 'todo'
}

export const KIND_LABEL: Record<WorkCardKind, string> = { task: 'Task', request: 'Request', plan_item: 'Post', plan: 'Plan' }

/** The usual order work moves in, per kind: the one step a person takes next. */
const NEXT: Partial<Record<WorkCardKind, Record<string, { value: string; label: string }>>> = {
  task: {
    pending: { value: 'in_progress', label: 'Start' },
    in_progress: { value: 'delivered', label: 'Delivered' },
    delivered: { value: 'done', label: 'Done' },
  },
  request: {
    submitted: { value: 'in_progress', label: 'Start' },
    under_review: { value: 'in_progress', label: 'Start' },
    approved: { value: 'in_progress', label: 'Start' },
    in_progress: { value: 'delivered', label: 'Sent to client' },
    revision_requested: { value: 'delivered', label: 'Sent to client' },
    delivered: { value: 'completed', label: 'Completed' },
  },
}

/**
 * The single next step for this work, as a one-tap button on the card, or
 * null when there is none or this person may not take it. Everything else
 * (going back, cancelling) stays behind the card's "Move to".
 */
export function nextStep(card: Pick<WorkCard, 'kind' | 'status' | 'statusOptions'>): { value: string; label: string } | null {
  const step = NEXT[card.kind]?.[card.status]
  return step && card.statusOptions.some(o => o.value === step.value) ? step : null
}
