import { createAudioPlayer, setAudioModeAsync, type AudioPlayer, type AudioStatus } from 'expo-audio'
import { useSyncExternalStore } from 'react'
import * as files from './files'
import type { Message } from './types'

/**
 * Voice note playback. One note plays at a time, anywhere in the app: starting
 * another stops the first and remembers where it was. A bubble only draws what
 * this says, so only the bubble that is playing redraws while it plays.
 */
export interface Playback {
  /** The message playing, or loading to play. */
  id: string | null
  playing: boolean
  loading: boolean
  /** Seconds. */
  position: number
  duration: number
  failed: boolean
}
const IDLE: Playback = { id: null, playing: false, loading: false, position: 0, duration: 0, failed: false }

export const RATES = [1, 1.5, 2] as const
let rate: number = 1
let state: Playback = IDLE
let player: AudioPlayer | null = null
let listening: { remove(): void } | null = null
/** Which start is the current one: a file that arrives for an earlier tap is not played. */
let turn = 0
/** Where each note was left, in seconds: play again goes on from there. */
const leftAt = new Map<string, number>()
let ended: ((messageId: string) => void) | null = null
/** Called when a note plays to its end: the chat on screen starts the next one. */
export const onEnded = (fn: ((messageId: string) => void) | null) => { ended = fn }

const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
function set(next: Playback) { state = next; listeners.forEach(fn => fn()) }
const rateListeners = new Set<() => void>()

/** What this message's bubble should draw. The same object for every bubble that is not playing. */
export function useVoice(messageId: string): Playback {
  return useSyncExternalStore(subscribe, () => (state.id === messageId ? state : IDLE))
}
export function useRate(): number {
  return useSyncExternalStore(fn => { rateListeners.add(fn); return () => { rateListeners.delete(fn) } }, () => rate)
}
/** Where a note that is not playing was left (seconds), so its bubble shows it. */
export function useLeftAt(messageId: string): number {
  return useSyncExternalStore(subscribe, () => leftAt.get(messageId) ?? 0)
}
export const isPlaying = () => state.playing

function drop() {
  if (state.id && state.position > 0.2 && !state.failed) leftAt.set(state.id, state.position)
  listening?.remove(); listening = null
  try { player?.pause(); player?.remove() } catch { /* already released */ }
  player = null
}

/** Stop whatever plays: a recording is starting, or the person signed out. */
export function stop() {
  turn++
  drop()
  if (state.id) set(IDLE)
}

/** Play this voice note, or pause it if it is the one playing. */
export async function toggle(m: Message): Promise<void> {
  const file = m.attachments[0]
  if (!file) return
  if (state.id === m.id && player) {
    if (state.playing) player.pause()
    else player.play()
    return
  }
  const mine = ++turn
  drop()
  set({ ...IDLE, id: m.id, loading: true, position: leftAt.get(m.id) ?? 0, duration: (m.metadata?.durationMs ?? 0) / 1000 })
  try {
    const uri = await files.bring(file)
    if (mine !== turn) return
    await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'doNotMix', allowsRecording: false, shouldPlayInBackground: false, shouldRouteThroughEarpiece: false })
    if (mine !== turn) return
    const p = createAudioPlayer({ uri }, { updateInterval: 100 })
    player = p
    let ready = false
    listening = p.addListener('playbackStatusUpdate', (s: AudioStatus) => {
      if (mine !== turn) return
      if (s.isLoaded && !ready) {
        ready = true
        if (rate !== 1) p.setPlaybackRate(rate)
        const from = leftAt.get(m.id)
        if (from && from < (s.duration || Infinity) - 0.3) void p.seekTo(from)
      }
      if (s.didJustFinish) {
        leftAt.delete(m.id)
        turn++; drop(); set(IDLE)
        ended?.(m.id)
        return
      }
      set({
        id: m.id, playing: s.playing, loading: !s.isLoaded, failed: false,
        position: ready ? s.currentTime : state.position,
        duration: s.duration > 0 ? s.duration : state.duration,
      })
    })
    p.play()
  } catch {
    if (mine !== turn) return
    drop()
    set({ ...IDLE, id: m.id, failed: true, duration: (m.metadata?.durationMs ?? 0) / 1000 })
  }
}

/** Move to a place in a note (0 to 1). One that is not playing starts from there when played. */
export function seek(m: Message, fraction: number) {
  const total = state.id === m.id && state.duration > 0 ? state.duration : (m.metadata?.durationMs ?? 0) / 1000
  if (total <= 0) return
  const to = Math.max(0, Math.min(1, fraction)) * total
  if (state.id === m.id && player) { void player.seekTo(to); set({ ...state, position: to }) }
  else { leftAt.set(m.id, to); listeners.forEach(fn => fn()) }
}

/** 1× → 1.5× → 2× → 1×, kept for the notes that follow. */
export function nextRate() {
  rate = RATES[(RATES.indexOf(rate as typeof RATES[number]) + 1) % RATES.length]
  try { player?.setPlaybackRate(rate) } catch { /* nothing playing */ }
  rateListeners.forEach(fn => fn())
}
