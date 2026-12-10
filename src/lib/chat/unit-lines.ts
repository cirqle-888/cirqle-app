import 'server-only'

/**
 * Business-unit lines in chat (server-only, service role).
 *
 * A non-admin on a unit's team (lib/units) talks only with their own unit and
 * with admins. These helpers apply that to the things the service role does on
 * someone's behalf — reading a conversation, listing and searching them,
 * pushing an alert — the same way the database does for the browser
 * (chat_unit_blocked() in is_conversation_member()). The rule itself lives in
 * lib/chat/access.ts (blockedByUnitLine).
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { blockedByUnitLine, isUnitMember, type ChatAccessContext, type ConversationFacts } from './access'
import { loadUnitLineContext } from './access-load'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, 'public', any>

async function conversationFacts(admin: Admin, convIds: string[]): Promise<Map<string, ConversationFacts>> {
  const out = new Map<string, ConversationFacts>()
  if (!convIds.length) return out
  const [convs, members] = await Promise.all([
    admin.from('conversations').select('id, department_id, posting').in('id', convIds),
    admin.from('conversation_members').select('conversation_id, employee_id').in('conversation_id', convIds),
  ])
  if (convs.error) throw new Error(`Could not read conversations: ${convs.error.message}`)
  if (members.error) throw new Error(`Could not read conversation members: ${members.error.message}`)
  for (const c of (convs.data ?? []) as { id: string; department_id: string | null; posting?: string | null }[]) {
    out.set(c.id, { departmentId: c.department_id ?? null, posting: c.posting === 'admins' ? 'admins' : 'all', memberIds: [] })
  }
  for (const m of (members.data ?? []) as { conversation_id: string; employee_id: string }[]) {
    (out.get(m.conversation_id)?.memberIds as string[] | undefined)?.push(m.employee_id)
  }
  return out
}

/** How long the unit-line context may take before the conversations are read alongside it. */
const CONTEXT_HEAD_START_MS = 10

/** The conversations among `convIds` that a unit line closes to `viewerId`. */
export async function blockedConversationIds(
  admin: Admin, viewerId: string, convIds: string[], preloaded?: ChatAccessContext,
): Promise<Set<string>> {
  if (!convIds.length) return new Set()
  const ids = [...new Set(convIds)]
  // Who is behind a unit line and who is in these conversations are asked
  // together. This check runs on every chat opened and every message sent; it
  // used to make up to six trips to the database one after the other, and five
  // of them even for an admin, whom no line holds.
  //
  // Who is behind a unit line is reference data and is normally answered from
  // memory at once (lib/supabase/reference-cache). So it is given a moment
  // first: for an admin or anyone not on a unit's team — most people — no
  // line can apply, and the two reads of the conversations are not made at
  // all. If the answer is not there within that moment, the conversations are
  // asked for alongside it exactly as before, so nobody waits longer.
  const ctxReady: Promise<ChatAccessContext> = preloaded ? Promise.resolve(preloaded) : loadUnitLineContext(admin)
  ctxReady.catch(() => undefined) // reported where it is awaited below
  const early = await Promise.race([
    ctxReady.then(c => c, () => null),
    new Promise<null>(resolve => setTimeout(() => resolve(null), CONTEXT_HEAD_START_MS)),
  ])
  if (early && (early.adminIds.has(viewerId) || !isUnitMember(early, viewerId))) return new Set()
  const factsReady = conversationFacts(admin, ids)
  // If the context read fails, its error is the one reported; the facts must
  // not be left as an unhandled rejection beside it.
  factsReady.catch(() => undefined)
  const ctx = early ?? await ctxReady
  if (ctx.adminIds.has(viewerId) || !isUnitMember(ctx, viewerId)) return new Set()
  const facts = await factsReady
  return new Set([...facts].filter(([, f]) => blockedByUnitLine(ctx, viewerId, f)).map(([id]) => id))
}

/** Of `recipientIds`, those a unit line does not close this conversation to — for pushes and alerts. */
export async function recipientsPastUnitLines(admin: Admin, conversationId: string, recipientIds: string[]): Promise<string[]> {
  if (!recipientIds.length) return recipientIds
  // Same head start as above: when nobody named is on a unit's team, the
  // conversation is not read at all.
  const ctxReady = loadUnitLineContext(admin)
  ctxReady.catch(() => undefined)
  const early = await Promise.race([
    ctxReady.then(c => c, () => null),
    new Promise<null>(resolve => setTimeout(() => resolve(null), CONTEXT_HEAD_START_MS)),
  ])
  if (early && !recipientIds.some(r => isUnitMember(early, r))) return recipientIds
  const factsReady = conversationFacts(admin, [conversationId])
  factsReady.catch(() => undefined)
  const ctx = early ?? await ctxReady
  if (!recipientIds.some(r => isUnitMember(ctx, r))) return recipientIds
  const facts = (await factsReady).get(conversationId)
  if (!facts) return recipientIds
  return recipientIds.filter(r => !blockedByUnitLine(ctx, r, facts))
}
