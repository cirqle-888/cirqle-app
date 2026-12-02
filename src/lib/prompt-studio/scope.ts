/**
 * Prompt Studio's reach for the signed-in person, read once per request: the
 * clients they work with and, when asked, the template groups of their
 * department (see ./departments). The page and every action that touches a
 * client use this one rule, so a client hidden from the list is not one call
 * away either.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CurrentUser } from '@/lib/permissions/check'
import { loadDepartmentClientScope } from '@/lib/scope/department-clients'
import { unitsOfEmployee } from '@/lib/units/membership'
import { unitLockOf } from '@/lib/units/access'
import { ownTaskClientIds } from '@/lib/units/work-filter'
import { GROUPS_BY_TEAM, groupsFor, OPEN_SCOPE, STRICT_GROUPS, type StudioScope } from './departments'

export async function loadStudioScope(
  db: SupabaseClient,
  me: CurrentUser | null,
  opts: { groups?: boolean } = {},
): Promise<StudioScope> {
  const [dept, teams] = await Promise.all([
    loadDepartmentClientScope(db, me),
    // Admins are in no team for this purpose, the same as unitLockFor.
    me && !me.isAdmin && me.employeeId ? unitsOfEmployee(db, me.employeeId) : Promise.resolve([]),
  ])
  if (!dept.restricted) return OPEN_SCOPE

  const clientIds = new Set(dept.clientIds)
  // Unit STAFF get no clients from their unit, only those of the tasks given
  // to them, so they can still build prompts for their own work.
  if (unitLockOf(teams.map(t => t.role)) === 'staff' && me?.employeeId) {
    for (const id of await ownTaskClientIds(db, me.employeeId)) clientIds.add(id)
  }
  if (!opts.groups) return { clientIds, groups: null, departments: [] }

  // Their team (Departments & Brands) is what people call their department,
  // so a team on the list decides the template groups.
  const teamNames = teams.map(t => t.name.trim()).filter(Boolean).sort((a, b) => a.localeCompare(b))
  const byTeam = teams.length ? groupsFor(teams.map(t => t.slug), GROUPS_BY_TEAM) : null
  if (byTeam) return { clientIds, groups: byTeam, departments: teamNames }

  // Otherwise their departments (service categories). The rule is strict:
  // with no department on the list, or when they cannot be read, the person
  // sees Fix & Reuse only, never every group.
  const ids = [...dept.departmentIds]
  if (!ids.length) return { clientIds, groups: STRICT_GROUPS, departments: teamNames }
  const { data, error } = await db.from('service_categories').select('slug, name').in('id', ids)
  if (error || !data) return { clientIds, groups: STRICT_GROUPS, departments: teamNames }
  const rows = data as { slug: string | null; name: string | null }[]
  return {
    clientIds,
    groups: groupsFor(rows.map(r => r.slug ?? '')) ?? STRICT_GROUPS,
    departments: teamNames.length
      ? teamNames
      : rows.map(r => (r.name ?? '').trim()).filter(Boolean).sort((a, b) => a.localeCompare(b)),
  }
}
