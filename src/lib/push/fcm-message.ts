/**
 * The Firebase message for one phone (src/lib/push/native-send.ts). Pure, so
 * the two shapes can be tested.
 *
 * Most phones get a "notification" message: Android (or iOS) draws the alert
 * and none of the app's code runs. An Android build that has Cirqle's own push
 * service (mobile/native/android/java/CirqleMessagingService.java, build
 * BACKGROUND_FETCH_MIN_ANDROID_BUILD and later) gets a "data" message with the
 * same content instead: the service draws the same alert itself and then
 * fetches the chat's newest messages through `fetch`, so the chat is on the
 * phone before it is opened, even if the connection is gone by then. An older
 * build would draw nothing for a data message, so it never gets one.
 */

import { androidChannelIdFor, HIGH_PRIORITY, type AlertKind } from '@/lib/notifications/alert-kinds'
import type { PushPayload } from './send'

/** The first Android build with CirqleMessagingService (mobile/app-version.json 0.15.0). */
export const BACKGROUND_FETCH_MIN_ANDROID_BUILD = 10

/** Does this phone's app draw its own alerts and fetch while closed? */
export function fetchesWhileClosed(appLabel: string | null | undefined): boolean {
  const m = /^cirqle-android\/(\d+)$/.exec(appLabel ?? '')
  return m !== null && parseInt(m[1], 10) >= BACKGROUND_FETCH_MIN_ANDROID_BUILD
}

export function fcmMessage(input: {
  token: string
  appLabel: string | null | undefined
  payload: PushPayload
  kind: AlertKind
  badge: number | null
  /** The app's address, e.g. https://app.cirqle.work. */
  origin: string
  /** The signed query for /api/chat/push-fetch (lib/push/fetch-link), for a chat push. */
  fetchQuery: string | null
}): Record<string, unknown> {
  const { token, appLabel, payload, kind, badge, origin, fetchQuery } = input
  const channel = androidChannelIdFor(kind, appLabel)
  const image = payload.icon ? `${origin}${payload.icon}` : null
  // Read by the app when the alert is tapped, to open the right screen.
  const tapData = { url: payload.url ?? '/dashboard', tag: payload.tag ?? '', conversationId: payload.conversationId ?? '' }

  if (fetchesWhileClosed(appLabel)) {
    return {
      token,
      data: {
        ...tapData,
        cirqle: '1',
        title: payload.title,
        body: payload.body ?? '',
        channel,
        kind,
        ...(badge != null ? { badge: String(badge) } : {}),
        ...(image ? { image } : {}),
        ...(fetchQuery ? { fetch: `${origin}/api/chat/push-fetch?${fetchQuery}` } : {}),
      },
      // High priority wakes the phone from Doze to run the service.
      android: { priority: 'HIGH' },
    }
  }

  return {
    token,
    notification: { title: payload.title, body: payload.body ?? '' },
    data: tapData,
    // The phone app creates a channel per kind of alert (native-push.ts);
    // "urgent" rings and shows over whatever is on screen. A build that
    // carries Cirqle's own sounds has a second set made with them, and
    // says so when it registers. A phone that has not created its
    // channels yet falls back to Android's default one.
    android: {
      priority: 'HIGH',
      notification: {
        channel_id: channel,
        ...(badge != null ? { notification_count: badge } : {}),
        ...(payload.tag ? { tag: payload.tag } : {}),
        // The sender's (or room's) picture beside the message. Android
        // still shows the Cirqle icon as the small one.
        ...(image ? { image } : {}),
      },
    },
    // A mention, an urgent message or a reminder is time-sensitive: it
    // breaks through Focus modes the person allowed Cirqle through.
    apns: { payload: { aps: {
      sound: 'default',
      ...(badge != null ? { badge } : {}),
      ...(HIGH_PRIORITY.has(kind) ? { 'interruption-level': 'time-sensitive' } : {}),
      ...(payload.tag ? { 'thread-id': payload.tag } : {}),
    } } },
  }
}
