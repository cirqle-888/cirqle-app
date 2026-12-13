/**
 * "Own work only" (scope.own_work_only): the holder sees only the tasks they
 * are on themselves (assigned, contributed or scored), and nothing dated
 * before they joined. Admins are never restricted.
 */
import { hasPermission, type CurrentUser } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'

export function isOwnWorkOnly(me: CurrentUser | null | undefined): boolean {
  return !!me && !me.isAdmin && hasPermission(me, PERMS.SCOPE_OWN_WORK_ONLY)
}

/** The day they joined: joined_date, else the day their account was made (YYYY-MM-DD). */
export function joinedFrom(row: { joined_date?: string | null; created_at?: string | null } | null | undefined): string | null {
  const d = row?.joined_date || row?.created_at || null
  return d ? d.slice(0, 10) : null
}

/** Only the viewer's own tasks, dated on or after `from` (a task with no date counts by nothing but ownership). */
export function keepOwnWork<T extends { id?: string | null; task_date?: string | null }>(
  tasks: T[], ownTaskIds: Iterable<string>, from: string | null,
): T[] {
  const own = new Set(ownTaskIds)
  return tasks.filter(t => !!t.id && own.has(t.id) && (!from || !t.task_date || t.task_date >= from))
}
