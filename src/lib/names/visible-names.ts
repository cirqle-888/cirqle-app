import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * The real names one person is allowed to see, by CQID.
 *
 * The app identifies people by CQID. An admin may map, per person, whose names
 * they see instead (Settings → Name visibility; table
 * employee_name_visibility). This is the ONE place a name is read for that
 * purpose: it returns only the names the viewer was granted, keyed by CQID,
 * and the browser swaps them in for CQIDs (lib/utils/employee-display).
 * Anyone not mapped stays a CQID. Before the migration, or on any error, it
 * returns nothing and everyone sees CQIDs, as before.
 */
export async function loadVisibleNames(viewerEmployeeId: string): Promise<Record<string, string>> {
  if (!viewerEmployeeId) return {}
  try {
    const admin = createAdminClient()
    const { data: rows, error } = await admin
      .from('employee_name_visibility')
      .select('visible_id')
      .eq('viewer_id', viewerEmployeeId)
    if (error || !rows?.length) return {}
    const out: Record<string, string> = {}
    for (const p of await namesOf(rows.map(r => (r as { visible_id: string }).visible_id))) out[p.cqid] = p.name
    return out
  } catch {
    return {}
  }
}

/**
 * What each viewer should call one person in a notification: that person's
 * name for the viewers an admin granted it to, and nothing for everyone else
 * (they get the CQID). Used for phone pushes and bell notifications, which are
 * written per recipient, so a name only ever reaches someone allowed to see it.
 */
export async function nameSeenBy(viewerIds: readonly string[], subjectId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!subjectId || !viewerIds.length) return out
  try {
    const admin = createAdminClient()
    const { data: rows, error } = await admin
      .from('employee_name_visibility')
      .select('viewer_id')
      .eq('visible_id', subjectId)
      .in('viewer_id', [...new Set(viewerIds)])
    if (error || !rows?.length) return out
    const [subject] = await namesOf([subjectId])
    if (!subject) return out
    for (const r of rows as { viewer_id: string }[]) out.set(r.viewer_id, subject.name)
    return out
  } catch {
    return out
  }
}

/** The single name read: CQID and trimmed name for each id that has both. */
async function namesOf(ids: readonly string[]): Promise<{ cqid: string; name: string }[]> {
  if (!ids.length) return []
  const { data: people } = await createAdminClient()
    .from('employees')
    .select('cqid, name')
    .in('id', [...ids])
  return ((people ?? []) as { cqid: string | null; name: string | null }[])
    .filter(p => p.cqid && p.name?.trim())
    .map(p => ({ cqid: p.cqid as string, name: (p.name as string).trim() }))
}
