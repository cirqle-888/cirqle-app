'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Download, Info } from 'lucide-react'
import { capPlugin, getPlatform } from '@/lib/native'
import { isNewerBuild } from '@/lib/native-update'
import { detectDevice, MIN_ANDROID_MAJOR, type DeviceKind } from './device'

const APP_URL = 'app.cirqle.work'

/** The published Android build, from public/mobile/latest.json. */
export interface LatestAndroid {
  versionCode: number
  versionName: string
  url?: string
}

function gpuName(): string | null {
  try {
    const gl = document.createElement('canvas').getContext('webgl')
    if (!gl) return null
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER))
  } catch { return null }
}

let cached: DeviceKind | null = null
const read = (): DeviceKind => {
  if (cached) return cached
  const platform = getPlatform()
  cached = detectDevice({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    gpu: /Mac/.test(navigator.userAgent) ? gpuName() : null,
    nativeApp: platform === 'web' ? null : platform,
  })
  return cached
}
const noop = () => () => {}

const NOTES: Partial<Record<DeviceKind, { tone: 'ok' | 'warn'; text: string }>> = {
  iphone: { tone: 'warn', text: `There is no app to download for iPhone or iPad yet. Open ${APP_URL} in Safari, tap Share, then Add to Home Screen: Cirqle then opens like an app.` },
  android: { tone: 'ok', text: 'This is an Android phone: use Download for Android below.' },
  'android-inapp': { tone: 'warn', text: `You opened this page inside another app (WhatsApp, Instagram…), where downloads often do not start. Tap ⋮ and choose Open in Chrome (or Open in browser), then download.` },
  'android-old': { tone: 'warn', text: `This phone runs an Android version older than ${MIN_ANDROID_MAJOR}. The Cirqle app needs Android ${MIN_ANDROID_MAJOR} or newer; use Cirqle in Chrome at ${APP_URL} instead.` },
  'mac-arm': { tone: 'ok', text: 'Your Mac has an Apple chip: use Download for Mac below.' },
  'mac-intel': { tone: 'warn', text: `This Mac has an Intel chip. Cirqle Desktop runs only on Macs with an Apple chip (M1 or newer). On this Mac, use Cirqle in your browser at ${APP_URL}.` },
  mac: { tone: 'ok', text: 'Cirqle Desktop needs a Mac with an Apple chip (M1 or newer). To check: Apple menu → About This Mac → Chip.' },
  windows: { tone: 'ok', text: 'This is a Windows computer: use Download for Windows below.' },
  'desktop-other': { tone: 'warn', text: `Cirqle Desktop is for Mac and Windows only for now. On this computer, use Cirqle in your browser at ${APP_URL}.` },
}

/** One line at the top: what works on the device that opened the page. */
export function DeviceNote({ android }: { android: LatestAndroid }) {
  const kind = useSyncExternalStore(noop, read, () => 'unknown' as DeviceKind)
  if (kind === 'cirqle-android' || kind === 'cirqle-ios') return <InAppNote kind={kind} latest={android} />
  const note = NOTES[kind]
  if (!note) return null
  return (
    <p data-device={kind} className={`mt-6 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm ${note.tone === 'warn'
      ? 'border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200'
      : 'border-border bg-muted/40 text-foreground'}`}>
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>{note.text}</span>
    </p>
  )
}

interface AppInfo { version: string; build: string }

/**
 * The page opened inside the Cirqle app (the sidebar's Get the apps). That
 * person already has the app, so say which version it is, offer the update
 * when a newer build is published, and give a way back: the app has no
 * address bar or back button of its own on this page.
 */
function InAppNote({ kind, latest }: { kind: 'cirqle-android' | 'cirqle-ios'; latest: LatestAndroid }) {
  const router = useRouter()
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => {
    const App = capPlugin<{ getInfo?: () => Promise<AppInfo> }>('App')
    let alive = true
    App?.getInfo?.()
      .then(i => { if (alive) setInfo({ version: i.version, build: i.build }) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  const behind = kind === 'cirqle-android' && !!info && isNewerBuild(info.build, latest.versionCode)
  const version = info ? `, version ${info.version}` : ''
  const text = behind
    ? `You are in the Cirqle app${version}. Version ${latest.versionName} is ready: tap Update. Chrome opens and downloads it; open the downloaded file to install it over this one. You stay signed in.`
    : info && kind === 'cirqle-android'
      ? `You are in the Cirqle app${version}, the latest. There is nothing to download on this phone.`
      : 'You are in the Cirqle app already. There is nothing else to install on this phone.'

  const back = () => {
    if (window.history.length > 1) window.history.back()
    else router.push('/dashboard')
  }

  return (
    <div data-device={kind} className={`mt-6 rounded-lg border px-3 py-3 text-sm ${behind
      ? 'border-violet-500/40 bg-violet-500/10 text-foreground'
      : 'border-border bg-muted/40 text-foreground'}`}>
      <p className="flex items-start gap-2">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>{text}</span>
      </p>
      <div className="mt-3 flex flex-wrap gap-2 pl-6">
        {behind && latest.url && (
          // Another host, so the app hands it to Chrome, which downloads the APK.
          <a href={latest.url}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-500">
            <Download className="h-4 w-4" aria-hidden /> Update to {latest.versionName}
          </a>
        )}
        <button type="button" onClick={back}
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium hover:bg-muted">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Back to Cirqle
        </button>
      </div>
    </div>
  )
}
