import { describe, it, expect } from 'vitest'
import { isPlayStoreBuild, PLAY_STORE_UA_MARKER } from './native'

describe('isPlayStoreBuild', () => {
  const webview = 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36'

  it('is true for the Play build (marker appended to the WebView user agent)', () => {
    expect(isPlayStoreBuild(`${webview} ${PLAY_STORE_UA_MARKER}`)).toBe(true)
  })

  it('is false for the sideloaded APK and for browsers', () => {
    expect(isPlayStoreBuild(webview)).toBe(false)
    expect(isPlayStoreBuild('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15')).toBe(false)
    expect(isPlayStoreBuild('')).toBe(false)
  })
})
