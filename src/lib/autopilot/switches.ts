/**
 * One switch per autopilot job, stored in `company_settings` as 'on' / 'off'
 * and edited in Settings → Company → Automations. Same model as the owner
 * alerts (lib/owner-alerts/switches.ts): a missing row means the default.
 *
 * These jobs do work, not just notify, so each says exactly what it changes.
 */

export const AUTOPILOT_SWITCHES = [
  {
    key: 'autopilot_send_planned_posts',
    label: 'Send planned posts to designers',
    hint: 'Every morning, posts in Active plans go to Requests two days before their design is due (the design is due the lead time before the post date; 2 days unless set on the Plan page), the same as pressing Send to Requests. Draft plans and empty trend slots are never sent.',
    defaultOn: true,
  },
  {
    key: 'autopilot_monthly_drafts',
    label: 'AI drafts next month’s plans',
    hint: 'From the 10th, the app’s AI writes next month’s plan for one social client a day: clients with a Client Card and an Active plan this month. It arrives as a Draft plan to review; mark it Active when it is right.',
    defaultOn: true,
  },
  {
    key: 'autopilot_contribution_check',
    label: 'Contribution and pay check',
    hint: 'Daily, and before pay day: compares finished tasks with who sent the designs in the WhatsApp groups and with the clients’ Instagram posts, and lists missing tasks, missing or wrong contributors and work not billed.',
    defaultOn: true,
  },
  {
    key: 'autopilot_assign_requests',
    label: 'Give requests to the right designer',
    hint: 'New requests (last 14 days) with nobody assigned go to the person who usually does that client\u2019s work (from the last four months of tasks), so they show in that person\u2019s My Work; the task is created when they start, as now. Requests with no clear designer stay for a person. Runs in the morning and the evening.',
    defaultOn: true,
  },
  {
    key: 'autopilot_billing',
    label: 'Month-end billing check',
    hint: 'On the last two days of the month and the first three of the next: the month\u2019s draft invoices ready to send, finished work on no invoice, and work delivered over a week ago but not marked done (it cannot bill until it is). Draft invoices are already made by themselves when tasks are done; nothing is sent to clients.',
    defaultOn: true,
  },
  {
    key: 'autopilot_stale_posts',
    label: 'Flag old planned posts nobody started',
    hint: 'Every morning, planned posts whose date passed 3 or more days ago and that are still not started are listed to the admins, by client, to do, cancel or move to a new date. Nothing is changed by itself.',
    defaultOn: true,
  },
  {
    key: 'autopilot_team_report',
    label: 'Monthly team report in chat',
    hint: 'On the 1st, last month\u2019s Team Work Report for Social Media (work done per client, and each person\u2019s count) is posted in that department\u2019s chat room, and admins get a link. Nothing is sent to clients.',
    defaultOn: true,
  },
] as const

export type AutopilotKey = (typeof AUTOPILOT_SWITCHES)[number]['key']

export function autopilotOn(settings: Record<string, string | undefined>, key: AutopilotKey): boolean {
  const def = AUTOPILOT_SWITCHES.find(s => s.key === key)?.defaultOn ?? false
  const v = (settings[key] || '').trim().toLowerCase()
  if (v === 'on') return true
  if (v === 'off') return false
  return def
}
