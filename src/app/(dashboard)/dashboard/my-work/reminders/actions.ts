'use server'

/**
 * Reminders — server actions for sending one person a message about their
 * own pending work.
 *
 * Permission: requests.manage, the same people who can open a team member's
 * board on My Work. A business-unit lead reaches only their own unit's team.
 *
 * The message is always built here from what is pending at the moment of
 * sending. Nothing the browser holds (a preview, a count) is trusted or sent.
 * Nothing is sent to WhatsApp.
 */

import { revalidateTag } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser, requireAdmin, requirePermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import { unitLockFor, unitTeamIds } from '@/lib/units/membership'
import { todayISO } from '@/lib/utils/local-date'
import { COMPANY_SETTINGS_TAG } from '@/lib/settings/company-settings'
import { getOrCreateDm } from '@/app/(dashboard)/dashboard/chat/actions'
import { indiaDayStart, type ReminderChannel } from '@/lib/reminders/pending'
import { loadActiveTeam, loadRemindersSince, loadTeamPending } from '@/lib/reminders/pending-load'
import { DAILY_KEY, sendReminder, type SendOutcome } from '@/lib/reminders/send'
import { reminderDeps } from '@/lib/reminders/send-run'

interface ActionResult<T = void> {
  ok: boolean
  error?: string
  data?: T
}

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.cirqle.work').replace(/\/$/, '')

/**
 * Sends one person their pending-work reminder over the chosen channel.
 * `skipIfRemindedToday` is what "Send to everyone" passes, so pressing it
 * twice does not message the whole team twice.
 */
export async function sendPendingReminder(input: {
  employeeId: string
  channel: ReminderChannel
  note?: string
  skipIfRemindedToday?: boolean
}): Promise<ActionResult<SendOutcome>> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (input.channel !== 'notify' && input.channel !== 'chat') return { ok: false, error: 'Pick how to send it.' }

  const me = await loadCurrentUser()
  if (!me) return { ok: false, error: 'Not signed in.' }
  const admin = createAdminClient()

  const [lock, unitTeam, team] = await Promise.all([unitLockFor(admin, me), unitTeamIds(admin, me), loadActiveTeam(admin)])
  if (lock === 'staff') return { ok: false, error: 'Reminders are for whoever runs the team.' }
  const person = team.find(m => m.id === input.employeeId)
  if (!person || (unitTeam && !unitTeam.has(person.id))) return { ok: false, error: 'This person is not on your team.' }

  const today = todayISO()
  if (input.skipIfRemindedToday) {
    const reminded = await loadRemindersSince(admin, indiaDayStart(today))
    if (reminded.has(person.id)) return { ok: true, data: { result: 'skipped', reason: 'already-reminded' } }
  }

  const [pending] = await loadTeamPending(admin, team, [person], today)
  const outcome = await sendReminder(
    pending,
    { channel: input.channel, note: input.note, sender: { employeeId: me.employeeId, cqid: me.cqid }, appUrl: APP_URL },
    reminderDeps(admin, {
      // The chat's own rules decide whether these two may message each other.
      openDm: async other => {
        const dm = await getOrCreateDm(other)
        return dm.ok ? { ok: true, conversationId: dm.data.id } : { ok: false, error: dm.error }
      },
    }),
  )
  if (outcome.result === 'sent') {
    void logActivity({
      actorId: me.employeeId, entityType: 'employee', entityId: person.id, action: 'reminded',
      detail: { label: `${person.cqid} · pending work · ${outcome.channel === 'chat' ? 'chat message' : 'notification'}` },
    })
  }
  return { ok: true, data: outcome }
}

/** Switches the automatic morning reminder on or off. Admins only. */
export async function setDailyReminders(on: boolean): Promise<ActionResult> {
  const guard = await requireAdmin()
  if (!guard.ok) return { ok: false, error: guard.error }
  const { error } = await createAdminClient()
    .from('company_settings').upsert({ key: DAILY_KEY, value: on ? 'on' : 'off' }, { onConflict: 'key' })
  if (error) return { ok: false, error: error.message }
  revalidateTag(COMPANY_SETTINGS_TAG, { expire: 0 })
  void logActivity({
    actorId: guard.employeeId, entityType: 'setting', action: 'changed',
    detail: { label: `${DAILY_KEY} = ${on ? 'on' : 'off'}` },
  })
  return { ok: true }
}
