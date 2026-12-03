/**
 * The kinds of alert Cirqle raises, shared by the server (push payloads), the
 * service worker (vibration, staying on screen) and the app (which tone plays).
 *
 *   message  – an ordinary chat message
 *   mention  – someone wrote @me (or @everyone / my department)
 *   urgent   – an admin marked the message urgent
 *   reminder – a chat reminder whose time has come: rings for a while
 *   alert    – everything else on the bell (approvals, pay, system)
 */
export type AlertKind = 'message' | 'mention' | 'urgent' | 'reminder' | 'alert'

export const ALERT_KINDS: readonly AlertKind[] = ['message', 'mention', 'urgent', 'reminder', 'alert']

export const ALERT_LABEL: Record<AlertKind, string> = {
  message: 'Message',
  mention: 'Mention',
  urgent: 'Urgent',
  reminder: 'Reminder',
  alert: 'Alert',
}

/** Kinds that must not slip by: they stay on screen and buzz longer. */
export const HIGH_PRIORITY: ReadonlySet<AlertKind> = new Set<AlertKind>(['mention', 'urgent', 'reminder'])

export const isAlertKind = (v: unknown): v is AlertKind => typeof v === 'string' && (ALERT_KINDS as string[]).includes(v)

/** Which alert a chat message is, for the person `meId`, from its metadata. */
export function messageAlertKind(metadata: Record<string, unknown> | null | undefined, meId: string): AlertKind {
  const md = metadata ?? {}
  if (md.reminder && typeof md.reminder === 'object') return 'reminder'
  if (md.urgent === true) return 'urgent'
  const mentions = md.mentions
  if (Array.isArray(mentions) && mentions.includes(meId)) return 'mention'
  return 'message'
}

/** Which alert a bell notification is, from its `type` column. */
export function notificationAlertKind(type: string | null | undefined): AlertKind {
  if (type === 'chat_mention') return 'mention'
  if (type === 'chat_reminder') return 'reminder'
  if (type === 'chat_urgent') return 'urgent'
  return 'alert'
}

/** The Android notification channel a kind lands in (created by the phone app, lib/native-push.ts). */
export function androidChannelFor(kind: AlertKind): 'messages' | 'mentions' | 'urgent' | 'reminders' {
  if (kind === 'urgent') return 'urgent'
  if (kind === 'mention') return 'mentions'
  if (kind === 'reminder') return 'reminders'
  return 'messages'
}

/** Vibration pattern (ms on/off) for the browser notification. */
export function vibrationFor(kind: AlertKind): number[] {
  switch (kind) {
    case 'reminder': return [600, 200, 600, 200, 600, 200, 600, 200, 600]
    case 'urgent': return [300, 120, 300, 120, 300]
    case 'mention': return [250, 100, 250]
    default: return [200, 100, 200]
  }
}
