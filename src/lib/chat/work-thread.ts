/**
 * One discussion per piece of work.
 *
 * A social post can become a request, and a request becomes a task; the
 * database keeps those links (social_calendar_items.request_id / task_id,
 * task_requests.promoted_task_id). The chat used to key a thread on the one
 * record that was clicked, so the task got a second, empty thread beside the
 * request's. These helpers describe the whole chain of a piece of work so
 * that any of its records opens the same thread.
 *
 * Pure: the database reads and writes live in ./work-thread-db.
 */

/** The record ids one piece of work can be known by. */
export interface WorkLinks {
  plan_item_id?: string | null
  request_id?: string | null
  task_id?: string | null
}

export const LINK_COLS = ['plan_item_id', 'request_id', 'task_id'] as const
export type LinkCol = (typeof LINK_COLS)[number]

/** Conversation types that are a record's own thread (not a channel or DM). */
export const WORK_THREAD_TYPES = ['plan_item', 'request', 'task'] as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A well-formed id: the only kind that may go into a filter string. */
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

/** Only well-formed ids, so a value can never carry filter syntax. */
export function cleanLinks(links: WorkLinks): WorkLinks {
  const out: WorkLinks = {}
  for (const col of LINK_COLS) {
    const v = links[col]
    if (isUuid(v)) out[col] = v.toLowerCase()
  }
  return out
}

/** PostgREST `or` filter matching a thread on any link of the work: "task_id.eq.…,request_id.eq.…". */
export function linkFilter(links: WorkLinks): string | null {
  const parts = LINK_COLS.flatMap(col => (links[col] ? [`${col}.eq.${links[col]}`] : []))
  return parts.length ? parts.join(',') : null
}

export interface ThreadRow extends WorkLinks {
  id: string
  type: string
  archived_at: string | null
  created_at: string
}

/**
 * Which thread the work keeps, and which live duplicates fold into it.
 *
 * Live threads beat archived ones; among live ones the oldest keeps its id,
 * so links people already shared stay valid and the history reads in order.
 * Archived duplicates are left as they are: they are out of sight, and the
 * one that comes back is always the chosen one.
 */
export function pickThread(rows: readonly ThreadRow[]): { keep: ThreadRow; extras: ThreadRow[] } | null {
  if (!rows.length) return null
  const sorted = [...rows].sort((a, b) =>
    Number(!!a.archived_at) - Number(!!b.archived_at) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
  const keep = sorted[0]
  const extras = keep.archived_at ? [] : sorted.slice(1).filter(r => !r.archived_at)
  return { keep, extras }
}

/** The link columns the kept thread is still missing, so later lookups hit it directly. */
export function missingLinks(keep: WorkLinks, links: WorkLinks): Partial<Record<LinkCol, string>> {
  const out: Partial<Record<LinkCol, string>> = {}
  for (const col of LINK_COLS) {
    const want = links[col]
    if (want && !keep[col]) out[col] = want
  }
  return out
}

/**
 * The link a record is about to lose when it is deleted: the thread keeps
 * living under its other records only when it has any. A thread that belongs
 * to the deleted record alone goes with it, as before.
 */
export function otherLinksFilter(col: LinkCol): string {
  return LINK_COLS.filter(c => c !== col).map(c => `${c}.not.is.null`).join(',')
}
