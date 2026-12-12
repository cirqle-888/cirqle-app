import { describe, expect, it } from 'vitest'
import { ANDROID_CHANNEL_SOUND, SOUND_MIN_ANDROID_BUILD, androidChannelFor, androidChannelIdFor, appHasSoundChannels, nativeAppLabel, isAlertKind, messageAlertKind, notificationAlertKind, vibrationFor } from './alert-kinds'

describe('messageAlertKind', () => {
  it('is an ordinary message by default', () => {
    expect(messageAlertKind({}, 'me')).toBe('message')
    expect(messageAlertKind(null, 'me')).toBe('message')
  })
  it('is a mention only when I am in the list', () => {
    expect(messageAlertKind({ mentions: ['me', 'x'] }, 'me')).toBe('mention')
    expect(messageAlertKind({ mentions: ['x'] }, 'me')).toBe('message')
  })
  it('urgent beats a mention, a reminder beats both', () => {
    expect(messageAlertKind({ urgent: true, mentions: ['me'] }, 'me')).toBe('urgent')
    expect(messageAlertKind({ urgent: true, reminder: { id: 'r' } }, 'me')).toBe('reminder')
  })
})

describe('notificationAlertKind', () => {
  it('maps the chat types and falls back to alert', () => {
    expect(notificationAlertKind('chat_mention')).toBe('mention')
    expect(notificationAlertKind('chat_reminder')).toBe('reminder')
    expect(notificationAlertKind('approval')).toBe('alert')
    expect(notificationAlertKind(null)).toBe('alert')
  })
})

describe('channels and vibration', () => {
  it('names a channel per kind', () => {
    expect(androidChannelFor('message')).toBe('messages')
    expect(androidChannelFor('alert')).toBe('messages')
    expect(androidChannelFor('mention')).toBe('mentions')
    expect(androidChannelFor('urgent')).toBe('urgent')
    expect(androidChannelFor('reminder')).toBe('reminders')
  })
  it('a reminder buzzes longest', () => {
    const total = (p: number[]) => p.reduce((a, b) => a + b, 0)
    expect(total(vibrationFor('reminder'))).toBeGreaterThan(total(vibrationFor('urgent')))
    expect(total(vibrationFor('urgent'))).toBeGreaterThan(total(vibrationFor('message')))
  })
  it('recognises kinds', () => {
    expect(isAlertKind('mention')).toBe(true)
    expect(isAlertKind('loud')).toBe(false)
  })
})

describe('android channels with Cirqle sounds', () => {
  const NEW = nativeAppLabel('android', SOUND_MIN_ANDROID_BUILD)
  const OLD = nativeAppLabel('android', SOUND_MIN_ANDROID_BUILD - 1)

  it('a build with the sounds is sent to the sounding channels', () => {
    expect(androidChannelIdFor('message', NEW)).toBe('messages_s1')
    expect(androidChannelIdFor('alert', NEW)).toBe('messages_s1')
    expect(androidChannelIdFor('mention', NEW)).toBe('mentions_s1')
    expect(androidChannelIdFor('urgent', NEW)).toBe('urgent_s1')
    expect(androidChannelIdFor('reminder', NEW)).toBe('reminders_s1')
    expect(androidChannelIdFor('urgent', nativeAppLabel('android', '25'))).toBe('urgent_s1')
  })

  it('an older build, or one that never said what it is, keeps the first channels', () => {
    for (const label of [OLD, null, undefined, '', 'cirqle-android/', 'cirqle-android/abc', 'cirqle-ios/99', 'Mozilla/5.0 cirqle-android/99', nativeAppLabel('android', undefined)]) {
      expect(appHasSoundChannels(label), String(label)).toBe(false)
      expect(androidChannelIdFor('urgent', label), String(label)).toBe('urgent')
      expect(androidChannelIdFor('message', label), String(label)).toBe('messages')
    }
  })

  it('every sound a channel names is a file in the Android build', async () => {
    const { existsSync } = await import('fs')
    const path = await import('path')
    for (const sound of Object.values(ANDROID_CHANNEL_SOUND)) {
      expect(sound).toMatch(/^[a-z][a-z0-9_]*$/) // Android resource names
      expect(existsSync(path.join(process.cwd(), 'mobile/native/android/res/raw', `${sound}.ogg`)), sound).toBe(true)
    }
  })

  it('the app build that makes the sounding channels is the one being released', async () => {
    const { readFileSync } = await import('fs')
    const path = await import('path')
    const { versionCode } = JSON.parse(readFileSync(path.join(process.cwd(), 'mobile/app-version.json'), 'utf8'))
    expect(versionCode).toBeGreaterThanOrEqual(SOUND_MIN_ANDROID_BUILD)
  })
})
