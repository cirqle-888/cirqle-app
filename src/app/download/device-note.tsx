'use client'

import { useSyncExternalStore } from 'react'
import { Info } from 'lucide-react'
import { detectDevice, MIN_ANDROID_MAJOR, type DeviceKind } from './device'

const APP_URL = 'app.cirqle.work'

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
  cached = detectDevice({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints, gpu: /Mac/.test(navigator.userAgent) ? gpuName() : null })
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
  'desktop-other': { tone: 'warn', text: `Cirqle Desktop is for Mac only for now. On this computer, use Cirqle in your browser at ${APP_URL}.` },
}

/** One line at the top: what works on the device that opened the page. */
export function DeviceNote() {
  const kind = useSyncExternalStore(noop, read, () => 'unknown' as DeviceKind)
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
