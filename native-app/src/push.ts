import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import Constants from 'expo-constants'
import { api } from './api'

/**
 * Phone alerts. The server sends them through Firebase to every phone a
 * person is signed in on (src/lib/push/native-send in the web project); a
 * closed app's alert is drawn by the phone itself. This file gives the server
 * this phone's address, and opens the right chat when an alert is tapped.
 *
 * Needs the Firebase file for this app's id (native-app/google-services.json)
 * in the build. Without it nothing here fails: the phone just has no address
 * to give, and no alerts arrive.
 */

/** The same channel names the server puts on its alerts (src/lib/notifications/alert-kinds). */
const CHANNELS: [id: string, name: string, importance: Notifications.AndroidImportance][] = [
  ['messages', 'Messages', Notifications.AndroidImportance.HIGH],
  ['mentions', 'Mentions', Notifications.AndroidImportance.HIGH],
  ['urgent', 'Urgent messages', Notifications.AndroidImportance.MAX],
  ['reminders', 'Reminders', Notifications.AndroidImportance.HIGH],
]

let openChat: string | null = null
/** The chat on screen: an alert for it is not shown over it. */
export const setOpenChat = (id: string | null) => {
  openChat = id
  if (id) void Notifications.dismissAllNotificationsAsync().catch(() => undefined)
}

const chatOf = (n: Notifications.Notification): string | null => {
  const data = n.request.content.data as Record<string, unknown> | undefined
  const remote = (n.request.trigger as { remoteMessage?: { data?: Record<string, unknown> } } | null)?.remoteMessage?.data
  const id = data?.conversationId ?? remote?.conversationId
  return typeof id === 'string' && id ? id : null
}

Notifications.setNotificationHandler({
  handleNotification: async (n) => {
    const here = chatOf(n) !== null && chatOf(n) === openChat
    return { shouldShowBanner: !here, shouldShowList: !here, shouldPlaySound: !here, shouldSetBadge: false }
  },
})

let lastToken: string | null = null
async function give(token: string) {
  if (token === lastToken) return
  const build = Constants.expoConfig?.android?.versionCode ?? Constants.expoConfig?.version ?? ''
  // Not "cirqle-android/…": that name is the older app's, which draws its own alerts.
  const res = await api.post('push-token', { token, platform: Platform.OS, userAgent: `cirqle-native-${Platform.OS}/${build}` }).catch(() => null)
  if (res?.ok) lastToken = token
}

/** Ask once for permission, and tell the server where this phone is. Safe to call on every start. */
export async function register(): Promise<void> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return
  try {
    if (Platform.OS === 'android') {
      for (const [id, name, importance] of CHANNELS) {
        await Notifications.setNotificationChannelAsync(id, { name, importance, vibrationPattern: [0, 200, 100, 200], lightColor: '#0f766e' })
      }
    }
    let { granted } = await Notifications.getPermissionsAsync()
    if (!granted) ({ granted } = await Notifications.requestPermissionsAsync())
    if (!granted) return
    const token = await Notifications.getDevicePushTokenAsync()
    if (typeof token.data === 'string') await give(token.data)
  } catch { /* no Firebase in this build, or no Play services on this phone */ }
}

/** A new person signed in on this phone: its address is given again under their name. */
export const forget = () => { lastToken = null }

/** Calls back with the chat of an alert that was tapped, also the one that opened the app. Returns the way to stop. */
export function onTap(open: (conversationId: string) => void): () => void {
  const seen = new Set<string>()
  const handle = (r: Notifications.NotificationResponse | null) => {
    if (!r || seen.has(r.notification.request.identifier)) return
    seen.add(r.notification.request.identifier)
    const id = chatOf(r.notification)
    if (id) open(id)
  }
  try { handle(Notifications.getLastNotificationResponse()) } catch { /* none */ }
  const sub = Notifications.addNotificationResponseReceivedListener(handle)
  const renewed = Notifications.addPushTokenListener((t) => { if (typeof t.data === 'string') void give(t.data) })
  return () => { sub.remove(); renewed.remove() }
}
