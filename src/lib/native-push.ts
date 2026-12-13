/**
 * Native push registration (Capacitor iOS/APNs + Android/FCM).
 *
 * The web app already ships Web Push (VAPID) via <PushToggle>; that keeps
 * working in mobile browsers. Inside the native shell, however, the OS delivers
 * pushes through APNs/FCM, which need a device *registration token* handed to
 * the server so it can target the device. This module drives the runtime-
 * injected PushNotifications plugin, persists the token via a server action,
 * and exposes tap/received handlers.
 *
 * Off-native every export is a graceful no-op (returns null / empty cleanup),
 * so importing this anywhere is safe on web and desktop. Nothing here adds a
 * build-time `@capacitor/*` dependency — the plugin is only present at runtime
 * inside the native app (installed in mobile/package.json).
 *
 * Server delivery (sending a push to a stored token) requires FCM/APNs
 * credentials on the backend and is out of scope for the client abstraction —
 * see docs/MOBILE_NATIVE.md for the Firebase/APNs setup the account owner must
 * complete before pushes actually arrive.
 */
import { capPlugin, isNative, getPlatform } from '@/lib/native'
import { ANDROID_CHANNEL_SOUND, appHasSoundChannels, nativeAppLabel, soundChannelId, type AndroidChannel } from '@/lib/notifications/alert-kinds'
import { saveNativePushToken, removeNativePushToken, reportPushTap } from '@/lib/push/native-actions'
import { removePushSubscription } from '@/lib/push/actions'

type PermState = 'prompt' | 'prompt-with-rationale' | 'granted' | 'denied'

interface PushListenerHandle { remove: () => Promise<void> }

export interface PushNotificationPayload {
  title?: string
  body?: string
  id?: string
  /** Arbitrary key/value data delivered with the push. */
  data?: Record<string, unknown>
}

interface PushPlugin {
  checkPermissions: () => Promise<{ receive: PermState }>
  requestPermissions: () => Promise<{ receive: PermState }>
  register: () => Promise<void>
  /** Android only: a named notification channel (its sound and prominence). */
  createChannel?: (channel: { id: string; name: string; description?: string; importance: 1 | 2 | 3 | 4 | 5; visibility?: -1 | 0 | 1; vibration?: boolean; sound?: string }) => Promise<void>
  /** Android only: remove a channel this app made. */
  deleteChannel?: (channel: { id: string }) => Promise<void>
  removeAllListeners: () => Promise<void>
  addListener: (
    event: 'registration' | 'registrationError' | 'pushNotificationReceived' | 'pushNotificationActionPerformed',
    cb: (data: unknown) => void,
  ) => Promise<PushListenerHandle> | PushListenerHandle
}

export interface NativePushRegistration {
  token: string
  platform: 'ios' | 'android'
}

/**
 * Request permission, register with APNs/FCM, and persist the resulting device
 * token server-side. Resolves the registration on success, or null if off-
 * native, permission denied, the plugin is missing, or registration times out.
 * Safe to call more than once (the server action upserts on the unique token).
 */
export async function registerNativePush(timeoutMs = 15000, { ask = false }: { ask?: boolean } = {}): Promise<NativePushRegistration | null> {
  if (!isNative()) return null
  const platform = getPlatform()
  if (platform !== 'ios' && platform !== 'android') return null
  // Which app this is, so the server names channels this build really has.
  const userAgent = nativeAppLabel(platform, await appBuild())

  const Push = capPlugin<PushPlugin>('PushNotifications')
  if (!Push?.register) return null

  // Permission. The system dialog is shown only when the caller says the
  // person asked for it (`ask`) — never as a side effect of opening the app.
  try {
    let perm = await Push.checkPermissions()
    if (perm.receive !== 'granted' && ask) perm = await Push.requestPermissions()
    if (perm.receive !== 'granted') return null
  } catch { return null }

  return new Promise<NativePushRegistration | null>((resolve) => {
    let settled = false
    const handles: PushListenerHandle[] = []
    const finish = (result: NativePushRegistration | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      handles.forEach(h => { void h.remove().catch(() => {}) })
      resolve(result)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    const track = (h: Promise<PushListenerHandle> | PushListenerHandle) => {
      Promise.resolve(h).then(handle => handles.push(handle)).catch(() => {})
    }

    track(Push.addListener('registration', (data) => {
      const token = (data as { value?: string })?.value
      if (!token) return finish(null)
      // Persist server-side; resolve regardless of the network result so the
      // caller isn't blocked on a flaky connection (retry happens next launch).
      void saveNativePushToken({ token, platform, userAgent }).catch(() => {})
      finish({ token, platform })
    }))
    track(Push.addListener('registrationError', () => finish(null)))

    Push.register().catch(() => finish(null))
  })
}

/**
 * Subscribe to foreground-received pushes and notification taps. Returns a
 * cleanup function; off-native it's a no-op returning an empty cleanup.
 */
export function addPushNotificationHandlers(handlers: {
  onReceived?: (n: PushNotificationPayload) => void
  onActionPerformed?: (n: PushNotificationPayload) => void
}): () => void {
  if (!isNative()) return () => {}
  const Push = capPlugin<PushPlugin>('PushNotifications')
  if (!Push?.addListener) return () => {}

  const handles: PushListenerHandle[] = []
  const track = (h: Promise<PushListenerHandle> | PushListenerHandle) => {
    Promise.resolve(h).then(handle => handles.push(handle)).catch(() => {})
  }
  const normalize = (raw: unknown): PushNotificationPayload => {
    const n = (raw as { notification?: Record<string, unknown> })?.notification ?? raw
    const o = (n ?? {}) as Record<string, unknown>
    return {
      title: o.title as string | undefined,
      body: o.body as string | undefined,
      id: o.id as string | undefined,
      data: o.data as Record<string, unknown> | undefined,
    }
  }

  if (handlers.onReceived) {
    track(Push.addListener('pushNotificationReceived', raw => handlers.onReceived!(normalize(raw))))
  }
  if (handlers.onActionPerformed) {
    track(Push.addListener('pushNotificationActionPerformed', raw => handlers.onActionPerformed!(normalize(raw))))
  }
  return () => { handles.forEach(h => { void h.remove().catch(() => {}) }) }
}

/** Remove this device's token server-side (e.g. on sign-out). No-op off-native. */
export async function unregisterNativePush(token: string): Promise<void> {
  if (!isNative()) return
  await removeNativePushToken(token).catch(() => {})
}

const ANDROID_CHANNELS: { id: AndroidChannel; name: string; description: string; importance: 4 | 5 }[] = [
  { id: 'messages', name: 'Messages', description: 'Chat messages and Cirqle notifications', importance: 4 },
  { id: 'mentions', name: 'Mentions', description: 'Messages that mention you', importance: 5 },
  { id: 'urgent', name: 'Urgent', description: 'Messages an admin marked urgent', importance: 5 },
  { id: 'reminders', name: 'Reminders', description: 'Chat reminders at their time — rings', importance: 5 },
]

/** This installed app's build number, when it can be read. */
async function appBuild(): Promise<string | undefined> {
  try { return (await capPlugin<{ getInfo?: () => Promise<{ build?: string }> }>('App')?.getInfo?.())?.build } catch { return undefined }
}

/**
 * The first Android build that ships Firebase (google-services.json).
 *
 * On an older build `PushNotifications.register()` reaches for a Firebase app
 * that was never initialised, the native side throws, and the app closes. This
 * web code is served live to every installed app, old ones included, so
 * registration is switched on by the app's own build number and never
 * unconditionally. mobile/scripts/build-android.sh refuses to produce a build at
 * or past this number without the Firebase file — keep the two in step.
 *
 * iOS stays off until APNs is set up (docs/MOBILE_NATIVE.md).
 */
export const PUSH_MIN_ANDROID_BUILD = 4

/** Can this installed app register for push without crashing? Unknown build = no. */
export function buildHasPush(platform: string, build: string | number | undefined): boolean {
  if (platform !== 'android') return false
  const code = typeof build === 'number' ? build : parseInt(String(build ?? ''), 10)
  return Number.isFinite(code) && code >= PUSH_MIN_ANDROID_BUILD
}

/**
 * The page a tapped notification should open: the `url` the server sent, only
 * when it is a path inside this app. Anything else (another site, a
 * protocol-relative `//host`, a missing value) opens nothing.
 */
export function pushTargetPath(data: Record<string, unknown> | undefined): string | null {
  const url = data?.url
  if (typeof url !== 'string' || !url.startsWith('/')) return null
  if (url.startsWith('//') || url.includes('\\')) return null
  return url
}

const TOKEN_KEY = 'native_push_token'
/** How long a tapped notification's in-app navigation gets before the page is loaded outright. */
const TAP_SETTLE_MS = 2500

/**
 * Turn push on for a signed-in phone app: register this device for the
 * signed-in employee and open the right page when a notification is tapped.
 * Call once the user is inside the app (the token is saved against whoever is
 * signed in, so a second person signing in on the same phone takes it over).
 * Resolves a cleanup function. Does nothing off-native or on a build without
 * Firebase.
 */
export async function startNativePush(onOpen: (path: string) => void): Promise<() => void> {
  if (!isNative()) return () => {}
  const App = capPlugin<{ getInfo?: () => Promise<{ build?: string }> }>('App')
  let build: string | undefined
  try { build = (await App?.getInfo?.())?.build } catch { return () => {} }
  if (!buildHasPush(getPlatform(), build)) return () => {}

  // A tap that cold-started the app is held by the plugin until this listener exists.
  const stop = addPushNotificationHandlers({
    onActionPerformed: (n) => {
      const path = pushTargetPath(n.data)
      const from = window.location.pathname
      if (path) onOpen(path)
      // The in-app navigation can be lost while the app is still starting or
      // waking up. Give it a moment; if the page has not changed, load the
      // target outright. Either way, leave one line in the server log saying
      // what this tap did — see reportPushTap.
      window.setTimeout(() => {
        const landed = window.location.pathname
        const hard = path !== null && landed !== path.split('?')[0]
        const done = reportPushTap({
          keys: Object.keys(n.data ?? {}),
          target: path ? path.split('?')[0] : null,
          from,
          landed,
          hard,
          sinceLoadMs: performance.now(),
        }).catch(() => {})
        if (hard && path) {
          // Let the log line leave first; the page load would cancel it.
          void Promise.race([done, new Promise(resolve => setTimeout(resolve, 1000))])
            .then(() => { window.location.assign(path) })
        }
      }, TAP_SETTLE_MS)
    },
  })
  // One channel per kind of alert, so a mention, an urgent message or a
  // reminder can ring and show over whatever is on screen while ordinary
  // messages stay ordinary — and the person can give each its own sound in
  // Android's settings. Creating one that exists is a no-op; the server names
  // the channel per message (push/native-send.ts, lib/notifications/alert-kinds.ts).
  const Push = capPlugin<PushPlugin>('PushNotifications')
  // A build that carries Cirqle's own sounds makes its channels with them,
  // under their own ids, and drops the first set once it has registered. An older
  // build must not name a sound it does not have: that channel would be mute.
  const sounds = appHasSoundChannels(nativeAppLabel(getPlatform(), build))
  for (const c of ANDROID_CHANNELS) {
    void Push?.createChannel?.({
      id: sounds ? soundChannelId(c.id) : c.id, name: c.name, description: c.description,
      importance: c.importance, visibility: 1, vibration: true,
      ...(sounds ? { sound: ANDROID_CHANNEL_SOUND[c.id] } : {}),
    })?.catch(() => {})
  }

  // Register silently when notifications are already allowed (always the case
  // before Android 13). Otherwise nothing is asked here: the person turns them
  // on from the prompt in the app (enableNativePush), with the reason in view.
  void registerNativePush().then(reg => {
    remember(reg)
    // The server now knows this build has the sounding channels (the token was
    // saved with the build), so the first set is no longer named in a push.
    if (reg && sounds) for (const c of ANDROID_CHANNELS) void Push?.deleteChannel?.({ id: c.id })?.catch(() => {})
  })
  return stop
}

function remember(reg: NativePushRegistration | null): void {
  if (!reg) return
  try { window.localStorage.setItem(TOKEN_KEY, reg.token) } catch { /* private mode — sign-out just can't forget it */ }
}

/** Can this phone app be alerted, and if not, is it worth offering? */
export type NativePushState = 'unsupported' | 'on' | 'ask' | 'blocked'

/**
 * Where notifications stand on this phone app, without asking for anything.
 * 'ask' means the system has not been asked yet; 'blocked' means the person
 * said no, and only the phone's own settings can change that.
 */
export async function nativePushState(): Promise<NativePushState> {
  if (!isNative()) return 'unsupported'
  const App = capPlugin<{ getInfo?: () => Promise<{ build?: string }> }>('App')
  let build: string | undefined
  try { build = (await App?.getInfo?.())?.build } catch { return 'unsupported' }
  if (!buildHasPush(getPlatform(), build)) return 'unsupported'
  const Push = capPlugin<PushPlugin>('PushNotifications')
  if (!Push?.checkPermissions) return 'unsupported'
  try {
    const { receive } = await Push.checkPermissions()
    return receive === 'granted' ? 'on' : receive === 'denied' ? 'blocked' : 'ask'
  } catch { return 'unsupported' }
}

/**
 * The person tapped "Turn on": show the system's permission dialog and
 * register the phone. Resolves true when notifications are on.
 */
export async function enableNativePush(): Promise<boolean> {
  if ((await nativePushState()) === 'unsupported') return false
  const reg = await registerNativePush(15000, { ask: true })
  remember(reg)
  return reg !== null
}

/**
 * Stop this phone getting the signed-in employee's notifications. Call BEFORE
 * signing out — removing the token needs the session. Waits at most a few
 * seconds so a bad connection never blocks the sign-out itself.
 */
export async function forgetNativePush(): Promise<void> {
  if (!isNative()) return
  let token: string | null = null
  try {
    token = window.localStorage.getItem(TOKEN_KEY)
    window.localStorage.removeItem(TOKEN_KEY)
  } catch { return }
  if (!token) return
  await Promise.race([
    unregisterNativePush(token),
    new Promise<void>(resolve => setTimeout(resolve, 3000)),
  ])
}

/**
 * Stop this browser getting the signed-in employee's Web Push alerts: drop the
 * stored row and unsubscribe, so the next person to sign in here never sees the
 * last person's chats. Call BEFORE signing out (removing the row needs the
 * session). Waits at most a few seconds; never throws.
 */
export async function forgetWebPush(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const forget = async () => {
    const reg = await navigator.serviceWorker.getRegistration('/push-sw.js')
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return
    await removePushSubscription(sub.endpoint).catch(() => undefined)
    await sub.unsubscribe()
  }
  await Promise.race([
    forget().catch(() => undefined),
    new Promise<void>(resolve => setTimeout(resolve, 3000)),
  ])
}
