/**
 * Pending-work reminders — the automatic morning run, called from the daily
 * alerts job (api/cron/business-alerts, 09:00 IST).
 *
 * On by default. An admin can switch it off in My Work → Reminders, which
 * sets `pending_reminders_daily` in company_settings. It rests on Sundays. Each
 * notification carries the day as its key, so a second run the same morning
 * sends nothing twice. Notifications only: nothing is sent to WhatsApp, and
 * a chat message needs a person to send it.
 */
import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isSunday } from './pending'
import { loadActiveTeam, loadTeamPending } from './pending-load'
import { DAILY_KEY, dailyOn, sendDailyReminders, type DailySummary } from './send'
import { reminderDeps } from './send-run'

export interface DailyRun extends Omit<DailySummary, 'people'> { status: 'off' | 'sunday' | 'ran' }

const NOTHING = { sent: 0, skipped: 0, failed: 0, errors: [] as string[] }

export async function runDailyReminders(admin: SupabaseClient, today: string): Promise<DailyRun> {
  const { data } = await admin.from('company_settings').select('value').eq('key', DAILY_KEY).maybeSingle()
  if (!dailyOn((data as { value?: string | null } | null)?.value)) return { status: 'off', ...NOTHING }
  if (isSunday(today)) return { status: 'sunday', ...NOTHING }
  const team = await loadActiveTeam(admin)
  const people = await loadTeamPending(admin, team, team, today)
  return { status: 'ran', ...(await sendDailyReminders(people, today, reminderDeps(admin))) }
}
