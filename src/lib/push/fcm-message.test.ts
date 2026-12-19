import { describe, expect, it } from 'vitest'
import { BACKGROUND_FETCH_MIN_ANDROID_BUILD, fcmMessage, fetchesWhileClosed } from './fcm-message'

const payload = { title: 'Kiswa', body: 'CQ1: poster ready', url: '/dashboard/chat?c=abc', tag: 'msg:abc', conversationId: 'abc', icon: '/api/push-icon/x.png' }
type Msg = {
  notification?: unknown
  apns?: { payload: { aps: Record<string, unknown> } }
  android: { priority?: string; notification?: Record<string, unknown> }
  data: Record<string, string>
}

const base = { token: 't', payload, kind: 'message' as const, badge: 3, origin: 'https://app.cirqle.work', fetchQuery: 'e=1&c=abc&x=9&s=z' }

describe('fetchesWhileClosed', () => {
  it('is true only for Android builds with the push service', () => {
    expect(fetchesWhileClosed(`cirqle-android/${BACKGROUND_FETCH_MIN_ANDROID_BUILD}`)).toBe(true)
    expect(fetchesWhileClosed('cirqle-android/9')).toBe(false)
    expect(fetchesWhileClosed(null)).toBe(false)
    expect(fetchesWhileClosed('Mozilla/5.0 (iPhone)')).toBe(false)
  })
})

describe('fcmMessage', () => {
  it('an older build gets the alert drawn by Android, as before', () => {
    const m = fcmMessage({ ...base, appLabel: 'cirqle-android/9' }) as Msg
    expect(m.notification).toEqual({ title: 'Kiswa', body: 'CQ1: poster ready' })
    expect(m.android.notification).toMatchObject({ channel_id: 'messages_s1', notification_count: 3, tag: 'msg:abc', image: 'https://app.cirqle.work/api/push-icon/x.png' })
    expect(m.data).toEqual({ url: '/dashboard/chat?c=abc', tag: 'msg:abc', conversationId: 'abc' })
    expect(JSON.stringify(m)).not.toContain('push-fetch')
  })
  it('a new build gets a data message with everything to draw the alert and fetch the chat', () => {
    const m = fcmMessage({ ...base, appLabel: `cirqle-android/${BACKGROUND_FETCH_MIN_ANDROID_BUILD}` }) as Msg
    expect(m.notification).toBeUndefined()
    expect(m.apns).toBeUndefined()
    expect(m.android).toEqual({ priority: 'HIGH' })
    expect(m.data).toMatchObject({
      cirqle: '1', title: 'Kiswa', body: 'CQ1: poster ready', channel: 'messages_s1', badge: '3', tag: 'msg:abc',
      url: '/dashboard/chat?c=abc', conversationId: 'abc', image: 'https://app.cirqle.work/api/push-icon/x.png',
      fetch: 'https://app.cirqle.work/api/chat/push-fetch?e=1&c=abc&x=9&s=z',
    })
    // Firebase data values must all be strings.
    for (const v of Object.values(m.data)) expect(typeof v).toBe('string')
  })
  it('an iPhone keeps the notification message', () => {
    const m = fcmMessage({ ...base, appLabel: null }) as Msg
    expect(m.notification).toBeDefined()
    expect(m.apns?.payload.aps.badge).toBe(3)
  })
  it('a push that is not about a chat carries no fetch link', () => {
    const m = fcmMessage({ ...base, appLabel: `cirqle-android/${BACKGROUND_FETCH_MIN_ANDROID_BUILD}`, fetchQuery: null }) as Msg
    expect(m.data.fetch).toBeUndefined()
  })
})
