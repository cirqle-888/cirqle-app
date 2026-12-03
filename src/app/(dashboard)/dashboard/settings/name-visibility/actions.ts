'use server'

/**
 * Settings → Name visibility: the admin decides, person by person, whose
 * real names someone may see instead of CQIDs. Admin only. The names here
 * are read for the admin doing the mapping; what each viewer then sees comes
 * from lib/names/visible-names.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser } from '@/lib/permissions/check'
import { loadDepartmentsByEmployee } from '@/lib/chat/access-load'

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

export interface NameVisibilityPerson {
  id: string
  cqid: string
  /** The real name — shown to the admin on this page only. */
  name: string
  departmentIds: string[]
}

export interface NameVisibilitySettings {
  people: NameVisibilityPerson[]
  departments: { id: string; name: string }[]
  /** viewer id → ids of the people whose names they may see */
  mapping: Record<string, string[]>
  /** False until the migration is applied. */
  ready: boolean
}

/** The admin calling. Reading is fine during a view-as preview (the page itself
 *  turns non-admins away); saving refuses the preview below. */
async function adminCaller() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false as const, error: 'Not signed in.' }
  if (!me.isAdmin) return { ok: false as const, error: 'Only an admin can manage name visibility.' }
  return { ok: true as const, me }
}

export async function getNameVisibilitySettings(): Promise<Result<NameVisibilitySettings>> {
  const auth = await adminCaller()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const [people, departments, deptByEmp, rows] = await Promise.all([
    admin.from('employees').select('id, cqid, name, is_archived').order('cqid'),
    admin.from('service_categories').select('id, name').order('name'),
    loadDepartmentsByEmployee(admin),
    admin.from('employee_name_visibility').select('viewer_id, visible_id'),
  ])
  if (people.error) return { ok: false, error: people.error.message }
  const mapping: Record<string, string[]> = {}
  for (const r of (rows.data ?? []) as { viewer_id: string; visible_id: string }[]) {
    (mapping[r.viewer_id] ??= []).push(r.visible_id)
  }
  return {
    ok: true,
    data: {
      people: ((people.data ?? []) as { id: string; cqid: string | null; name: string | null; is_archived: boolean | null }[])
        .filter(p => !p.is_archived && p.cqid)
        .map(p => ({ id: p.id, cqid: p.cqid!, name: (p.name ?? '').trim(), departmentIds: [...(deptByEmp.get(p.id) ?? [])] })),
      departments: (departments.data ?? []) as { id: string; name: string }[],
      mapping,
      ready: !rows.error,
    },
  }
}

/** Replace the list of people whose names `viewerId` may see. */
export async function saveNameVisibility(viewerId: string, visibleIds: string[]): Promise<Result<null>> {
  const auth = await adminCaller()
  if (!auth.ok) return auth
  if (auth.me.isViewAs) return { ok: false, error: 'Not available while previewing another account.' }
  if (!viewerId) return { ok: false, error: 'Choose a person.' }
  const admin = createAdminClient()
  const ids = [...new Set(visibleIds.filter(id => id && id !== viewerId))]
  const del = await admin.from('employee_name_visibility').delete().eq('viewer_id', viewerId)
  if (del.error) return { ok: false, error: del.error.message }
  if (ids.length) {
    const ins = await admin.from('employee_name_visibility')
      .insert(ids.map(visible_id => ({ viewer_id: viewerId, visible_id, created_by: auth.me.employeeId })))
    if (ins.error) return { ok: false, error: ins.error.message }
  }
  return { ok: true, data: null }
}
