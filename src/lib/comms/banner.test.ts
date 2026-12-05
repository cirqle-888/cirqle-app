import { describe, expect, it } from 'vitest'
import { bannerDuration, mergeBanner, shouldAnnounce, type Banner, type NewBanner } from './banner'

const msg = (key: string, over: Partial<NewBanner> = {}): NewBanner => ({ key, title: 'Design', body: 'hello', kind: 'message', onClick: () => {}, ...over })

describe('mergeBanner', () => {
  it('starts a banner at one', () => {
    expect(mergeBanner(null, msg('chat:a'), 10)).toMatchObject({ key: 'chat:a', count: 1, at: 10 })
  })
  it('counts up for the same chat and shows the latest text', () => {
    const first = mergeBanner(null, msg('chat:a'), 10)
    const second = mergeBanner(first, msg('chat:a', { body: 'again' }), 20)
    expect(second).toMatchObject({ count: 2, body: 'again', at: 20 })
  })
  it('starts over for another chat', () => {
    const first = mergeBanner(null, msg('chat:a'), 10)
    expect(mergeBanner(first, msg('chat:b'), 20).count).toBe(1)
  })
  it('does not let an ordinary message replace a waiting reminder', () => {
    const reminder: Banner = mergeBanner(null, msg('chat:a', { kind: 'reminder', sticky: true }), 10)
    expect(mergeBanner(reminder, msg('chat:b'), 20)).toBe(reminder)
  })
  it('lets a newer reminder replace an older one', () => {
    const reminder = mergeBanner(null, msg('chat:a', { kind: 'reminder', sticky: true }), 10)
    expect(mergeBanner(reminder, msg('chat:b', { kind: 'reminder', sticky: true }), 20).key).toBe('chat:b')
  })
})

describe('shouldAnnounce', () => {
  it('announces a message on another page', () => {
    expect(shouldAnnounce({ kind: 'message', pageVisible: true, listOnScreen: false })).toBe(true)
  })
  it('stays quiet for a plain message when the chat list is on screen', () => {
    expect(shouldAnnounce({ kind: 'message', pageVisible: true, listOnScreen: true })).toBe(false)
  })
  it('still announces a mention or an urgent message there', () => {
    expect(shouldAnnounce({ kind: 'mention', pageVisible: true, listOnScreen: true })).toBe(true)
    expect(shouldAnnounce({ kind: 'urgent', pageVisible: true, listOnScreen: true })).toBe(true)
  })
  it('raises nothing while the app is not being looked at, except a reminder', () => {
    expect(shouldAnnounce({ kind: 'urgent', pageVisible: false, listOnScreen: false })).toBe(false)
    expect(shouldAnnounce({ kind: 'reminder', sticky: true, pageVisible: false, listOnScreen: false })).toBe(true)
  })
})

describe('bannerDuration', () => {
  it('keeps a mention up longer than a plain message', () => {
    expect(bannerDuration('mention')).toBeGreaterThan(bannerDuration('message'))
  })
})
