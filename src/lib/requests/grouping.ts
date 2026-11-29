/**
 * How the Requests list is grouped, and what a row says about its due date.
 *
 * The list used to be one flat pile in priority order, with "Due 28 Nov 2026"
 * in small grey text on every row: nothing said which of them was for today
 * and which were already late. Grouping by due date puts Overdue and Today at
 * the top under their own headings; the other groupings (client, assignee)
 * suit a manager reviewing the pile. Inside a group the manual priority order
 * still decides, so dragging keeps working.
 *
 * Pure functions over ISO dates (yyyy-mm-dd), so they can be tested without a
 * browser and never drift with the machine's timezone: `today` comes from
 * todayISO(), the business calendar.
 */

export type GroupBy = 'due' | 'client' | 'assignee' | 'none'

export const GROUP_BY_OPTIONS: { value: GroupBy; label: string }[] = [
  { value: 'due', label: 'Group by due date' },
  { value: 'client', label: 'Group by client' },
  { value: 'assignee', label: 'Group by assignee' },
  { value: 'none', label: 'No grouping' },
]

export type DueBucket = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later' | 'none' | 'closed'

/** Display order of the due-date groups. */
export const DUE_BUCKET_ORDER: DueBucket[] = ['overdue', 'today', 'tomorrow', 'week', 'later', 'none', 'closed']

export const DUE_BUCKET_META: Record<DueBucket, { label: string; tone: string }> = {
  overdue:  { label: 'Overdue',          tone: 'text-red-600 dark:text-red-400' },
  today:    { label: 'Today',            tone: 'text-amber-600 dark:text-amber-400' },
  tomorrow: { label: 'Tomorrow',         tone: 'text-sky-600 dark:text-sky-400' },
  week:     { label: 'This week',        tone: 'text-emerald-600 dark:text-emerald-400' },
  later:    { label: 'Later',            tone: 'text-muted-foreground' },
  none:     { label: 'No due date',      tone: 'text-muted-foreground' },
  closed:   { label: 'Completed & closed', tone: 'text-muted-foreground' },
}

/** Statuses where a due date no longer asks for anything. */
const SETTLED = new Set(['completed', 'rejected', 'cancelled', 'archived'])

/** Whole days from `from` to `to`, both yyyy-mm-dd, as calendar days. */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10))
  return Math.round((b - a) / 86_400_000)
}

/** The due-date group of a request. Settled work goes to the bottom whatever its date. */
export function dueBucket(due: string | null | undefined, today: string, status?: string | null): DueBucket {
  if (status && SETTLED.has(status)) return 'closed'
  if (!due) return 'none'
  const days = daysBetween(today, due.slice(0, 10))
  if (days < 0) return 'overdue'
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days <= 7) return 'week'
  return 'later'
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Thu 4 Dec", with the year only when it is not this year. */
function shortDate(iso: string, today: string): string {
  const d = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)))
  const base = `${DAY[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`
  return iso.slice(0, 4) === today.slice(0, 4) ? base : `${base} ${iso.slice(0, 4)}`
}

export type DueText = { text: string; tone: 'late' | 'today' | 'soon' | 'plain' }

/**
 * What a row says about its due date: how late it is, or when it is due.
 * Settled work shows the plain date, never "late". Nothing for no date.
 */
export function dueText(due: string | null | undefined, today: string, status?: string | null): DueText | null {
  if (!due) return null
  const iso = due.slice(0, 10)
  const days = daysBetween(today, iso)
  if (status && SETTLED.has(status)) return { text: `Due ${shortDate(iso, today)}`, tone: 'plain' }
  if (days < 0) return { text: days === -1 ? '1 day late' : `${-days} days late`, tone: 'late' }
  if (days === 0) return { text: 'Due today', tone: 'today' }
  if (days === 1) return { text: 'Due tomorrow', tone: 'soon' }
  return { text: `Due ${shortDate(iso, today)}`, tone: days <= 7 ? 'soon' : 'plain' }
}

export const DUE_TEXT_TONE: Record<DueText['tone'], string> = {
  late:  'text-red-600 dark:text-red-400 font-semibold',
  today: 'text-amber-600 dark:text-amber-400 font-semibold',
  soon:  'text-foreground/80',
  plain: '',
}

/** The fields grouping reads; the Requests page passes its rows as-is. */
export interface GroupableRow {
  id: string
  status?: string | null
  due_date?: string | null
  client?: { id?: string | null; name?: string | null } | null
  agency?: { id?: string | null; name?: string | null } | null
  submitter_name?: string | null
  assigned_employee_id?: string | null
  assigned_employee?: { cqid?: string | null } | null
}

export interface RowGroup<R> {
  key: string
  label: string
  /** Text classes for the heading. */
  tone: string
  rows: R[]
}

const PLAIN = 'text-muted-foreground'

function groupOf(r: GroupableRow, by: GroupBy, today: string): { key: string; label: string; tone: string; order: number } {
  switch (by) {
    case 'due': {
      const b = dueBucket(r.due_date, today, r.status)
      return { key: `due:${b}`, label: DUE_BUCKET_META[b].label, tone: DUE_BUCKET_META[b].tone, order: DUE_BUCKET_ORDER.indexOf(b) }
    }
    case 'client': {
      if (r.client?.name) return { key: `client:${r.client.id ?? r.client.name}`, label: r.client.name, tone: PLAIN, order: 0 }
      if (r.agency?.name) return { key: `agency:${r.agency.id ?? r.agency.name}`, label: `Agency: ${r.agency.name}`, tone: PLAIN, order: 1 }
      return { key: 'client:guest', label: 'Guests', tone: PLAIN, order: 2 }
    }
    case 'assignee': {
      // The pile nobody owns comes first: it is the one that needs a decision.
      if (!r.assigned_employee_id) return { key: 'assignee:none', label: 'Unassigned', tone: 'text-amber-600 dark:text-amber-400', order: 0 }
      return { key: `assignee:${r.assigned_employee_id}`, label: r.assigned_employee?.cqid || 'Assigned', tone: PLAIN, order: 1 }
    }
    default:
      return { key: 'all', label: '', tone: PLAIN, order: 0 }
  }
}

/**
 * Splits rows into ordered groups, keeping each row's place among its group
 * mates (callers pass rows already in priority order). Due-date groups follow
 * DUE_BUCKET_ORDER; clients and assignees are alphabetical, with guests and
 * the unassigned pile placed as noted above.
 */
export function groupRows<R extends GroupableRow>(rows: readonly R[], by: GroupBy, today: string): RowGroup<R>[] {
  const groups = new Map<string, RowGroup<R> & { order: number }>()
  for (const r of rows) {
    const g = groupOf(r, by, today)
    const got = groups.get(g.key)
    if (got) got.rows.push(r)
    else groups.set(g.key, { key: g.key, label: g.label, tone: g.tone, order: g.order, rows: [r] })
  }
  return [...groups.values()]
    .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label))
    .map(g => ({ key: g.key, label: g.label, tone: g.tone, rows: g.rows }))
}

/** How many open rows are late, and how many are due today: the line under the tabs. */
export function dueSummary(rows: readonly GroupableRow[], today: string): { overdue: number; today: number } {
  let overdue = 0, due = 0
  for (const r of rows) {
    const b = dueBucket(r.due_date, today, r.status)
    if (b === 'overdue') overdue++
    else if (b === 'today') due++
  }
  return { overdue, today: due }
}
