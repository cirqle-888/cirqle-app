import { createAdminClient } from '@/lib/supabase/server'

/**
 * Whether an OAuth-connected MCP caller may still act: an active, non-archived
 * employee whose designation is still admin. Checked on every MCP request and
 * every token refresh, so demoting or archiving the person who approved the
 * connection cuts it off at once (only admins can approve one).
 */
export async function mcpAccountAllowed(employeeId: string): Promise<boolean> {
  const { data } = await createAdminClient().from('employees')
    .select('id, designation:designation_id ( is_admin )')
    .eq('id', employeeId).eq('is_active', true).eq('is_archived', false).maybeSingle()
  if (!data) return false
  const d = Array.isArray(data.designation) ? data.designation[0] : data.designation
  return (d as { is_admin?: boolean | null } | null | undefined)?.is_admin === true
}
