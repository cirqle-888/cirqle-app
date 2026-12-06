/**
 * Which device is opening the downloads page, so it can say up front what
 * works there. The page offers a Mac app, a Windows app and an Android app;
 * people on an iPhone, an Intel Mac, or inside WhatsApp's own browser used to
 * tap a button that could never work for them.
 */
export type DeviceKind =
  | 'cirqle-android'  // inside the Cirqle Android app itself
  | 'cirqle-ios'      // inside a Cirqle iOS app build
  | 'iphone'          // iPhone or iPad: no app to download, use Add to Home Screen
  | 'android'         // a normal Android browser
  | 'android-inapp'   // inside WhatsApp, Instagram, Facebook or another app's browser
  | 'android-old'     // Android 6 or older: the app needs Android 7
  | 'mac-arm'         // Apple Silicon Mac: the Mac app
  | 'mac-intel'       // Intel Mac: the Mac app will not run
  | 'mac'             // a Mac whose chip could not be told
  | 'windows'         // a Windows computer: the Windows app
  | 'desktop-other'   // Linux, ChromeOS
  | 'unknown'

export interface DeviceInfo {
  userAgent: string
  /** navigator.maxTouchPoints: an iPad asks for the Mac site but has touch. */
  maxTouchPoints?: number
  /** The WebGL renderer, when the browser tells it ("Apple M2", "Intel Iris"). */
  gpu?: string | null
  /**
   * The Cirqle app's own shell, when the page runs inside it (window.Capacitor
   * says so). Its WebView carries "; wv)" like an in-app browser, and the page
   * used to tell people in the Cirqle app to tap ⋮ and open Chrome: there is
   * no ⋮ there, and they already have the app.
   */
  nativeApp?: 'android' | 'ios' | null
}

/** Android needs 7.0 (API 24) or newer: Capacitor 8's minimum. */
export const MIN_ANDROID_MAJOR = 7

export function detectDevice({ userAgent: ua, maxTouchPoints = 0, gpu, nativeApp }: DeviceInfo): DeviceKind {
  if (nativeApp === 'android') return 'cirqle-android'
  if (nativeApp === 'ios') return 'cirqle-ios'
  if (!ua) return 'unknown'
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iphone'
  if (/Macintosh/i.test(ua) && maxTouchPoints > 1) return 'iphone' // iPadOS asks for the Mac site
  if (/Android/i.test(ua)) {
    const major = Number(/Android\s+(\d+)/i.exec(ua)?.[1] ?? NaN)
    if (Number.isFinite(major) && major < MIN_ANDROID_MAJOR) return 'android-old'
    // In-app browsers (and bare WebViews, marked "; wv)") often drop downloads.
    if (/WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\/|Snapchat|; wv\)/i.test(ua)) return 'android-inapp'
    return 'android'
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    const g = (gpu ?? '').toLowerCase()
    // Safari says just "Apple GPU" on every Mac, Intel ones too: that tells nothing.
    if (/apple m\d/.test(g)) return 'mac-arm'
    if (/intel|amd|radeon|nvidia/.test(g)) return 'mac-intel'
    return 'mac'
  }
  // Windows Phone said "Windows" too, but it also said "Android" and never reaches here.
  if (/Windows NT/i.test(ua)) return 'windows'
  if (/Windows|Linux|CrOS/i.test(ua)) return 'desktop-other'
  return 'unknown'
}
