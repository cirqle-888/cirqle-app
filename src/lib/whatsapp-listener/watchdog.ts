/**
 * Raises one alert when the WhatsApp listener has gone quiet in working hours
 * (rule: quietListenerAlarm in rules.ts). Called from the minute tick, every
 * quarter of an hour. One alert per outage: the key is the last time the
 * gateway was heard, so nothing repeats until it has been heard again and
 * stops again.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyAdmins } from '@/lib/notifications/create'
import { quietListenerAlarm } from './rules'

export async function checkListenerQuiet(admin: SupabaseClient, nowMs = Date.now()): Promise<boolean> {
  const { data } = await admin.from('company_settings').select('key, value').like('key', 'whatsapp_listener_%')
  const settings = Object.fromEntries(((data || []) as { key: string; value: string | null }[]).map(r => [r.key, r.value ?? '']))
  const alarm = quietListenerAlarm(settings, nowMs)
  if (!alarm) return false
  await notifyAdmins({
    type: 'whatsapp_listener_down',
    title: 'WhatsApp listener is quiet',
    message: `Nothing from the WhatsApp gateway for ${alarm.hours} hours, so client lists are not being captured. ` +
      'On the MacBook: connect the FQLab drive and double-click "Start WhatsApp Listener". Meanwhile share client lists with "Send to Cirqle".',
    link: '/dashboard/settings',
    sourceKey: `whatsapp_listener_quiet:${alarm.lastHeard}`,
    kind: 'reminder',
  })
  return true
}
