import { describe, expect, it } from 'vitest'
import { detectDevice } from './device'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5.2 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const WHATSAPP_ANDROID = 'Mozilla/5.0 (Linux; Android 13; Redmi Note 12; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36'
const OLD_ANDROID = 'Mozilla/5.0 (Linux; Android 6.0.1; SM-G920F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/106.0.0.0 Mobile Safari/537.36'
const INSTAGRAM = 'Mozilla/5.0 (Linux; Android 12; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 Instagram 300.0.0.0 Android'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

describe('detectDevice', () => {
  it('sees an iPhone, and an iPad that asks for the Mac site', () => {
    expect(detectDevice({ userAgent: IPHONE })).toBe('iphone')
    expect(detectDevice({ userAgent: MAC, maxTouchPoints: 5 })).toBe('iphone')
  })
  it('tells Mac chips apart by the graphics name', () => {
    expect(detectDevice({ userAgent: MAC, gpu: 'Apple M2' })).toBe('mac-arm')
    expect(detectDevice({ userAgent: MAC, gpu: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)' })).toBe('mac-arm')
    expect(detectDevice({ userAgent: MAC, gpu: 'Intel(R) Iris(TM) Plus Graphics 655' })).toBe('mac-intel')
    expect(detectDevice({ userAgent: MAC, gpu: null })).toBe('mac')
    expect(detectDevice({ userAgent: MAC, gpu: 'Apple GPU' })).toBe('mac') // Safari hides the chip
  })
  it('sees Android, its in-app browsers and phones too old for the app', () => {
    expect(detectDevice({ userAgent: CHROME_ANDROID })).toBe('android')
    expect(detectDevice({ userAgent: WHATSAPP_ANDROID })).toBe('android-inapp')
    expect(detectDevice({ userAgent: INSTAGRAM })).toBe('android-inapp')
    expect(detectDevice({ userAgent: OLD_ANDROID })).toBe('android-old')
  })
  it('knows the Cirqle app itself, whose WebView looks like an in-app browser', () => {
    // The Android shell's WebView carries "; wv)" exactly like WhatsApp's browser.
    expect(detectDevice({ userAgent: WHATSAPP_ANDROID, nativeApp: 'android' })).toBe('cirqle-android')
    expect(detectDevice({ userAgent: IPHONE, nativeApp: 'ios' })).toBe('cirqle-ios')
    expect(detectDevice({ userAgent: WHATSAPP_ANDROID, nativeApp: null })).toBe('android-inapp')
  })
  it('sees other computers, and gives up politely', () => {
    expect(detectDevice({ userAgent: WINDOWS })).toBe('windows')
    expect(detectDevice({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' })).toBe('desktop-other')
    expect(detectDevice({ userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' })).toBe('desktop-other')
    expect(detectDevice({ userAgent: '' })).toBe('unknown')
  })
})
