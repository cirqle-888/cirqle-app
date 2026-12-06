'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { isNative, capPlugin } from '@/lib/native'
import { routeForDeepLink } from '@/lib/deep-link'
import { syncRoute } from '@/lib/mobile/last-route'
import { trackKeyboard } from '@/lib/mobile/keyboard'
import { startNativePush } from '@/lib/native-push'
import { installNativeFiles } from '@/lib/native-files'
import { OfflineIndicator } from '@/components/mobile/offline-indicator'
import { UpdateBanner } from '@/components/mobile/update-banner'
import { NotifyPrompt } from '@/components/mobile/notify-prompt'
import { FileViewerHost } from '@/components/mobile/file-viewer'
import { closeTopLayer, dismissOpenDialog } from '@/lib/mobile/back-stack'

interface StatusBarPlugin {
  setStyle?: (o: { style: 'DARK' | 'LIGHT' }) => Promise<void>
  setOverlaysWebView?: (o: { overlay: boolean }) => Promise<void>
  setBackgroundColor?: (o: { color: string }) => Promise<void>
}
interface SplashScreenPlugin {
  hide?: () => Promise<void>
}

interface PluginListenerHandle { remove: () => Promise<void> }
interface AppPlugin {
  addListener: (
    event: 'backButton' | 'appUrlOpen' | 'appStateChange',
    cb: (data: { canGoBack?: boolean; url?: string; isActive?: boolean }) => void,
  ) => Promise<PluginListenerHandle> | PluginListenerHandle
  exitApp?: () => Promise<void>
}

/** How long the app must have been in the background before a resume refreshes the page. */
const RESUME_REFRESH_AFTER_MS = 60_000

/**
 * Native shell configuration for the Capacitor app. Renders nothing and does
 * nothing off-native (isNative() gate) — web and Electron are untouched.
 *
 * - StatusBar: non-overlay so the WebView starts below the status bar (Android;
 *   iOS uses contentInset:"always" from capacitor.config, so no overlay there).
 *   Style follows the app theme and re-syncs when the .dark class toggles.
 * - SplashScreen: hidden as soon as the web app has mounted. It is the only
 *   launch screen; nothing else is shown between it and the app.
 * - Last route: remembered across launches, because Capacitor always boots the
 *   WebView at the site root and keeps no page state of its own. See
 *   @/lib/mobile/last-route.
 * - Files: downloads, Print and Share hand the file to the phone (share
 *   sheet) instead of doing nothing in the WebView. See @/lib/native-files.
 *   A link that shows a stored file opens in the app's own viewer
 *   (FileViewerHost) instead of the phone's browser.
 * - Back: closes what is open on top before it leaves the page.
 *
 * Plugins come from the runtime-injected window.Capacitor.Plugins, so nothing
 * is added to the web bundle. Every call is null-checked and wrapped.
 */
export function MobileShell() {
  const router = useRouter()
  const pathname = usePathname()

  useEffect(() => {
    if (!isNative()) return
    installNativeFiles()

    const StatusBar = capPlugin<StatusBarPlugin>('StatusBar')
    const SplashScreen = capPlugin<SplashScreenPlugin>('SplashScreen')
    // iPhone: drop the WebView's "˄ ˅ ✓" bar above the keyboard — it sits
    // between the chat box and the keys and no messenger has it. Needs the
    // @capacitor/keyboard plugin in the native build; without it this no-ops.
    capPlugin<{ setAccessoryBarVisible?: (o: { isVisible: boolean }) => Promise<void> }>('Keyboard')
      ?.setAccessoryBarVisible?.({ isVisible: false }).catch(() => {})

    // Capacitor StatusBar.Style: 'DARK' = light text (for a dark background),
    // 'LIGHT' = dark text (for a light background).
    const isDark = () => document.documentElement.classList.contains('dark')
    const applyStatusBar = () => {
      StatusBar?.setOverlaysWebView?.({ overlay: false }).catch(() => {})
      StatusBar?.setStyle?.({ style: isDark() ? 'DARK' : 'LIGHT' }).catch(() => {})
      StatusBar?.setBackgroundColor?.({ color: isDark() ? '#0b0f1a' : '#fafbfc' }).catch(() => {})
    }

    applyStatusBar()
    // The app is on screen: take the launch screen down. There used to be a
    // second, designed cover here that stayed for 1.5 s after the app was
    // already ready — two covers in a row, and a slower start for it.
    SplashScreen?.hide?.().catch(() => {})

    // Re-sync the status bar when the theme (.dark class) changes.
    const obs = new MutationObserver(applyStatusBar)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => { obs.disconnect() }
  }, [])

  // Hide the bottom nav while the keyboard is up (see lib/mobile/keyboard) —
  // in the phone's browser too, not only the app: Android Chrome now makes the
  // page shorter for the keyboard (interactive-widget, app/layout.tsx), so the
  // nav would ride up onto the keys there as well.
  useEffect(() => trackKeyboard(), [])

  // Native app lifecycle: Android hardware back button, cirqle:// deep links,
  // and data refresh on resume. Off-native this whole effect no-ops.
  useEffect(() => {
    if (!isNative()) return
    const App = capPlugin<AppPlugin>('App')
    if (!App?.addListener) return

    const handles: PluginListenerHandle[] = []
    const track = (h: Promise<PluginListenerHandle> | PluginListenerHandle) => {
      Promise.resolve(h).then(handle => handles.push(handle)).catch(() => {})
    }

    // Android Back (the button or the edge swipe), in the order a phone app
    // answers it: first close what is open on top (a sheet, a picture, a
    // dialog, a menu), then go back a page, and only at the first page leave
    // the app. Before this, Back went straight to the page underneath and left
    // the sheet standing over it. See lib/mobile/back-stack.
    track(App.addListener('backButton', ({ canGoBack }) => {
      if (closeTopLayer() || dismissOpenDialog()) return
      if (canGoBack ?? window.history.length > 1) window.history.back()
      else App.exitApp?.().catch(() => {})
    }))

    // cirqle:// deep links opened while the app is running (or cold-started).
    track(App.addListener('appUrlOpen', ({ url }) => {
      const route = url ? routeForDeepLink(url) : null
      if (route) router.push(route)
    }))

    // Revalidate server data when the app returns to the foreground. React
    // client state (open forms, scroll) is preserved by router.refresh().
    //
    // Only after a real absence. `appStateChange` also fires for the
    // notification shade, the app switcher, a permission dialog, the share
    // sheet and a glance at another app — and every one of those used to
    // re-run every query on the page and download the result again. Away for
    // under a minute, the page is as fresh as it was; realtime covers the rest.
    let awaySince: number | null = null
    track(App.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) {
        // Keep the FIRST moment it left: a second "inactive" with no "active"
        // between must not shorten the absence.
        awaySince ??= Date.now()
        return
      }
      const away = awaySince === null ? 0 : Date.now() - awaySince
      awaySince = null
      if (away > RESUME_REFRESH_AFTER_MS) router.refresh()
    }))

    return () => { handles.forEach(h => { void h.remove().catch(() => {}) }) }
  }, [router])

  // Remember the page across app launches, and restore it on the first mount of
  // a fresh WebView session. Capacitor boots at the site root (which redirects
  // to /dashboard) and saves no page state, so without this every process death
  // or swipe-away relaunch drops the user on the dashboard. Off-native this
  // no-ops entirely — the browser and the desktop app reload in place already.
  //
  // Restore and record are ONE ordered pass (syncRoute) on purpose: the restore
  // has to read storage before the /dashboard landing page overwrites it, which
  // makes it independent of effect declaration order. The once-per-launch flag
  // burns on the first call, so every later navigation just records.
  //
  // A cirqle:// deep link still wins: its appUrlOpen listener fires
  // asynchronously, after this, and pushes over whatever was restored.
  //
  // Two deliberate limits: a query-only change (a filter, a tab) does not move
  // `pathname`, so the stored route is the URL as of the last real navigation;
  // and a launch that lands on /login burns the flag, so signing in by hand
  // takes you to the dashboard rather than back to a page whose permissions may
  // have changed underneath you.
  useEffect(() => {
    if (!isNative()) return
    syncRoute(
      window.location.pathname + window.location.search,
      (to) => router.replace(to),
    )
  }, [pathname, router])

  // Phone notifications: register this device for the signed-in employee and
  // open the right page when a notification is tapped. Only inside the app (the
  // token is saved against whoever is signed in), and only on a build that
  // ships Firebase — see startNativePush. No permission dialog is raised here:
  // where Android needs one, NotifyPrompt offers it and the person decides. Re-runs after a sign-out and sign-in, so the phone follows
  // the person who is signed in now.
  const signedIn = pathname?.startsWith('/dashboard') ?? false
  useEffect(() => {
    if (!isNative() || !signedIn) return
    let stop = () => {}
    let gone = false
    void startNativePush(path => router.push(path)).then((s) => {
      if (gone) s()
      else stop = s
    })
    return () => { gone = true; stop() }
  }, [signedIn, router])

  // Both render null off-native: offline/sync status + native update prompt.
  return (
    <>
      <OfflineIndicator />
      <UpdateBanner />
      <NotifyPrompt active={signedIn} />
      <FileViewerHost />
    </>
  )
}
