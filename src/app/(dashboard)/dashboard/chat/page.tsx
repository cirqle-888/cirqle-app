import { canGroupChatsByOrg } from '@/lib/chat/org-grouping'
import { redirect } from 'next/navigation'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { ChatClient } from './chat-client'
import { listChatEmployees, listConversations } from './actions'
import { listMentionGroups } from './actions-plus'

export const dynamic = 'force-dynamic'

/**
 * Team chat — Cirqle Connect Phase 1.
 * Gate: chat.access (admins always pass). Live updates come from the browser's
 * direct Supabase Realtime subscription (RLS-authorized, migration 015).
 */
export default async function ChatPage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')
  if (!hasPermission(me, 'chat.access')) redirect('/dashboard')

  // The list, the @departments and the people I may chat with are read for
  // the page — but the page does not wait for them. It is sent at once, shows
  // the list this device already has, and these follow down the same
  // response when they are ready (no second trip to the server). Waiting for
  // the list here kept the whole screen blank for as long as it took to read.
  const initialLoad = Promise.all([
    listConversations().catch(() => null),
    listMentionGroups().catch(() => null),
    listChatEmployees().catch(() => null),
  ]).then(([initial, groups, people]) => ({
    conversations: initial?.ok ? initial.data : null,
    mentionGroups: groups?.ok ? groups.data : null,
    people: people?.ok ? people.data : null,
  }))

  return (
    // Keyed by the person: switching identity (an admin's "View as") starts
    // the chat screen afresh, so one person's list is never left on screen
    // while another's loads — or when the other's fails to load.
    <ChatClient
      key={me.employeeId}
      keepOnDevice={!me.isViewAs}
      initialLoad={initialLoad}
      me={{ employeeId: me.employeeId, cqid: me.cqid }}
      canCreateChannels={me.isAdmin || me.permissions.has('chat.create_channels')}
      isAdmin={me.isAdmin}
      canGroupByOrg={canGroupChatsByOrg(me)}
    />
  )
}
