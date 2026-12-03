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
    const ids = rows.map(r => (r as { visible_id: string }).visible_id)
    const { data: people } = await admin
      .from('employees')
      .select('cqid, name')
      .in('id', ids)
    const out: Record<string, string> = {}
    for (const p of (people ?? []) as { cqid: string | null; name: string | null }[]) {
      if (p.cqid && p.name?.trim()) out[p.cqid] = p.name.trim()
    }
    return out
  } catch {
    return {}
  }
}
