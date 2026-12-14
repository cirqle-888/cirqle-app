/**
 * Bridge to the Cirqle native mobile shell (Capacitor).
 *
 * The native app loads the live web app remotely (capacitor.config.json
 * `server.url`), so at runtime Capacitor injects `window.Capacitor` into the
 * WebView. Detection therefore needs NO `@capacitor/*` dependency in the web
 * bundle — web and desktop builds stay byte-identical. Specific native plugins
 * (camera, push, biometrics) are dynamic-imported later, guarded by isNative().
 *
 * Mirrors lib/desktop.ts: every helper degrades gracefully off-native, and
 * `typeof window === 'undefined'` guards keep it SSR-safe.
 */

export type NativePlatform = 'ios' | 'android' | 'web'

interface CapacitorGlobal {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
  Plugins?: Record<string, unknown>
}

function cap(): CapacitorGlobal | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor ?? null
}

/** True only inside the Capacitor native shell (iOS/Android) — never web/desktop. */
export function isNative(): boolean {
  return cap()?.isNativePlatform?.() === true
}

/** 'ios' | 'android' | 'web'. Returns 'web' on the server, in a browser, and in Electron. */
export function getPlatform(): NativePlatform {
  const p = cap()?.getPlatform?.()
  return p === 'ios' || p === 'android' ? p : 'web'
}

export function isIOS(): boolean {
  return getPlatform() === 'ios'
}

export function isAndroid(): boolean {
  return getPlatform() === 'android'
}

/**
 * Marker the Google Play build adds to its WebView's user agent
 * (`android.appendUserAgent`, set by mobile/scripts/patch-android-native.mjs
 * when CIRQLE_STORE=play). The sideloaded APK does not carry it.
 */
export const PLAY_STORE_UA_MARKER = 'CirqleStore/play'

/**
 * True inside the app installed from Google Play. Play does not allow an app
 * it distributes to update itself any other way, so the APK "Update available"
 * banner must stay hidden here: Play delivers the updates.
 */
export function isPlayStoreBuild(userAgent?: string): boolean {
  const ua = userAgent ?? (typeof navigator === 'undefined' ? '' : navigator.userAgent)
  return ua.includes(PLAY_STORE_UA_MARKER)
}

/**
 * Access a Capacitor native plugin (StatusBar, SplashScreen, Camera…) from the
 * runtime-injected `window.Capacitor.Plugins`. Returns null off-native, so no
 * `@capacitor/*` package is bundled into the web/desktop build. Callers guard
 * with isNative() and null-check each method (a plugin may not be installed).
 */
export function capPlugin<T = Record<string, (...args: never[]) => Promise<unknown>>>(
  name: string,
): T | null {
  const p = cap()?.Plugins?.[name]
  return (p as T | undefined) ?? null
}
