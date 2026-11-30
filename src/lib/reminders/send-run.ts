/**
 * Pending-work reminders — the real side effects behind send.ts.
 *
 * `openDm` is handed in by the caller: opening a direct chat needs the
 * signed-in sender (and the chat rules about who may message whom), which the
 * automatic run does not have. Without it the chat channel reports that plainly.
 */
import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendWebPush } from '@/lib/push/send'
import { REMINDER_TYPE } from './pending-load'
import type { ReminderDeps } from './send'

/** Longest a send waits for the push services before moving on (the same bound notifications use). */
const PUSH_WAIT_MS = 8000

async function pushBounded(employeeId: string, payload: Parameters<typeof sendWebPush>[1]): Promise<void> {
  await Promise.race([
    Promise.resolve(sendWebPush(employeeId, payload)).catch(() => {}),
    new Promise(resolve => setTimeout(resolve, PUSH_WAIT_MS)),
  ])
}

export function reminderDeps(admin: SupabaseClient, o: { openDm?: ReminderDeps['openDm'] } = {}): ReminderDeps {
  return {
    now: () => new Date().toISOString(),

    async notify(input) {
      const { error } = await admin.from('notifications').insert({
        employee_id: input.employeeId,
        type: REMINDER_TYPE,
        title: input.title,
        message: input.message,
        link: input.link,
        source_key: input.sourceKey,
      })
      // Unique on (type, source_key, employee_id): this morning's reminder is already there.
      if (error?.code === '23505') return { ok: false, duplicate: true }
      if (error) return { ok: false, error: error.message }
      await pushBounded(input.employeeId, {
        title: input.title, body: input.message, url: input.link, tag: input.sourceKey ?? undefined,
      })
      return { ok: true }
    },

    openDm: o.openDm ?? (async () => ({ ok: false, error: 'A chat message can only be sent by someone signed in.' })),

    async postToDm(input) {
      const { data, error } = await admin.from('messages').insert({
        conversation_id: input.conversationId,
        // No sender: the chat shows it as from "System".
        sender_id: null,
        body: input.body,
        kind: 'text',
        metadata: { source: REMINDER_TYPE, to: input.to, sentBy: input.sentBy },
      }).select('id, created_at').single()
      if (error || !data) return { ok: false, error: error?.message || 'The chat message could not be posted.' }
      // The sender has seen what they sent: it must not count as unread for them.
      await admin.from('conversation_members')
        .update({ last_read_at: data.created_at })
        .eq('conversation_id', input.conversationId).eq('employee_id', input.sentBy)
        .then(undefined, () => {})
      const { data: member } = await admin.from('conversation_members')
        .select('notify_level')
        .eq('conversation_id', input.conversationId).eq('employee_id', input.to).maybeSingle()
      return { ok: true, muted: (member as { notify_level?: string | null } | null)?.notify_level === 'none' }
    },

    push: (employeeId, payload) => pushBounded(employeeId, payload),
  }
}
