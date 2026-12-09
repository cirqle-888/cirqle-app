import { hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'

/** Admins, and people who look after departments, may group the chat list by department or brand. */
export function canGroupChatsByOrg(me: Parameters<typeof hasPermission>[0]): boolean {
  return !!me && (me.isAdmin || hasPermission(me, [PERMS.SETTINGS_MANAGE_ORG, PERMS.SCOPE_VIEW_ALL]))
}
