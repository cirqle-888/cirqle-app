'use client'

/**
 * Voice notes to the ear, as in WhatsApp: held to the ear while a note plays,
 * the screen goes dark and the note carries on through the earpiece; away from
 * the ear it goes back to the loudspeaker, from where it got to.
 *
 * Only in the Android app, which has the VoiceEar plugin
 * (mobile/native/android/java/VoiceEarPlugin.java). A web page cannot choose
 * the earpiece, so the app plays the note itself while it is at the ear.
 * Everywhere else every function here does nothing.
 */

import { capPlugin, isAndroid } from '@/lib/native'

interface Handle { remove: () => Promise<void> | void }
interface VoiceEarPlugin {
  startWatch: () => Promise<{ available: boolean }>
  stopWatch: () => Promise<void>
  playEar: (o: { url: string; positionMs: number; rate: number }) => Promise<void>
  stopEar: () => Promise<{ positionMs: number }>
  addListener: (event: string, cb: (data: Record<string, unknown>) => void) => Promise<Handle> | Handle
}

function plugin(): VoiceEarPlugin | null {
  if (!isAndroid()) return null
  const p = capPlugin<VoiceEarPlugin>('VoiceEar')
  return p && typeof p.startWatch === 'function' ? p : null
}

/** Only a note kept online can be handed to the app: a recording still on the device stays on the loudspeaker. */
export const canGoToEar = (url: string | null | undefined): url is string => !!url && /^https?:\/\//.test(url)

/** On putting it to the ear, go back this far, so the words missed while lifting the phone are heard. */
export const EAR_REWIND_MS = 1500
export const earStartMs = (positionMs: number): number => Math.max(0, Math.round(positionMs - EAR_REWIND_MS))

export interface EarSession {
  /** Stop watching, and stop any earpiece playback. */
  stop: () => void
}

/**
 * Watch the sensor for one note while it plays. `onNear` should pause the
 * loudspeaker and return where it was; the note then plays at the ear.
 * `onAway` gets the place the ear reached, to carry on through the
 * loudspeaker; `onProgress` and `onEnded` report the ear's playback.
 * Returns null where there is no ear to go to.
 */
export function watchEar(input: {
  url: string
  rate: () => number
  onNear: () => number
  onAway: (positionMs: number) => void
  onProgress: (positionMs: number, durationMs: number) => void
  onEnded: () => void
}): EarSession | null {
  const ear = plugin()
  if (!ear || !canGoToEar(input.url)) return null
  let stopped = false
  let atEar = false
  const handles: Promise<Handle | null>[] = []
  const listen = (event: string, cb: (data: Record<string, unknown>) => void) => {
    handles.push(Promise.resolve(ear.addListener(event, data => { if (!stopped) cb(data) })).catch(() => null))
  }
  listen('proximity', data => {
    const near = data.near === true
    if (near && !atEar) {
      atEar = true
      const from = earStartMs(input.onNear())
      void ear.playEar({ url: input.url, positionMs: from, rate: input.rate() }).catch(() => {
        // The ear could not play it: back to the loudspeaker, where it was.
        atEar = false
        input.onAway(from)
      })
    } else if (!near && atEar) {
      atEar = false
      void ear.stopEar().then(r => input.onAway(Math.max(0, Number(r?.positionMs) || 0)), () => input.onAway(0))
    }
  })
  listen('earProgress', data => {
    if (atEar) input.onProgress(Number(data.positionMs) || 0, Number(data.durationMs) || 0)
  })
  listen('earEnded', () => { if (atEar) { atEar = false; input.onEnded() } })
  listen('earError', () => {
    if (!atEar) return
    atEar = false
    void ear.stopEar().then(r => input.onAway(Math.max(0, Number(r?.positionMs) || 0)), () => input.onAway(0))
  })
  void ear.startWatch().catch(() => undefined)
  return {
    stop: () => {
      if (stopped) return
      stopped = true
      void ear.stopWatch().catch(() => undefined)
      for (const h of handles) void h.then(x => x?.remove()).catch(() => undefined)
    },
  }
}
