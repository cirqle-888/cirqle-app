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

  // Load the chat list with the page. It used to be fetched by the browser only
  // after the page had arrived and started up — a second trip to the server
  // before anything could be shown. A failure here is not fatal: the client
  // loads the list itself, as before.
  // The @department list comes with the page too. The browser used to ask for
  // it after starting up, and requests from one page are answered one at a
  // time — so the first chat opened waited behind it.
  // And so do the people I may start a chat with (CQIDs only): "New chat"
  // then opens with its list already there, and picking someone I already
  // talk to opens that chat with no request at all.
  const [initial, groups, people] = await Promise.all([
    listConversations().catch(() => null),
    listMentionGroups().catch(() => null),
    listChatEmployees().catch(() => null),
  ])

  return (
    <ChatClient
      initialConversations={initial?.ok ? initial.data : null}
      initialMentionGroups={groups?.ok ? groups.data : null}
      initialPeople={people?.ok ? people.data : null}
      me={{ employeeId: me.employeeId, cqid: me.cqid }}
      canCreateChannels={me.isAdmin || me.permissions.has('chat.create_channels')}
      isAdmin={me.isAdmin}
      canGroupByOrg={canGroupChatsByOrg(me)}
    />
  )
}
