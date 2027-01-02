import {
  getRecordingPermissionsAsync, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type RecordingOptions,
} from 'expo-audio'
import * as Haptics from 'expo-haptics'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import * as files from '../files'
import * as player from '../player'
import type { Recording } from '../sync'
import { barsFrom, levelOf } from './format'

/**
 * Recording a voice note the way WhatsApp does:
 *
 *   hold the mic      records while the finger is down
 *   let go            sends it
 *   slide left        throws it away
 *   slide up          locks it: hands free, with pause, delete and send
 *
 * A touch shorter than a second sends nothing and says how it works.
 */
export type Phase = 'idle' | 'starting' | 'holding' | 'locked' | 'paused'

/** Speech, small: one channel of AAC in an .m4a, which every phone and browser plays. */
const VOICE: RecordingOptions = {
  extension: '.m4a', sampleRate: 44100, numberOfChannels: 1, bitRate: 64000, isMeteringEnabled: true,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: { outputFormat: 'aac ', audioQuality: 96 },
  web: { mimeType: 'audio/webm', bitsPerSecond: 64000 },
}
/** As the website names the same format, so both sides store one kind of voice note. */
const VOICE_MIME = 'audio/mp4;codecs=mp4a.40.2'
/** The server takes voice notes up to five minutes; the recorder sends a moment before that. */
export const MAX_MS = 5 * 60 * 1000 - 1500
const MIN_MS = 1000
const TICK_MS = 100
const KEEP_AWAKE = 'cirqle-voice'
const QUIET_MODE = { allowsRecording: false, playsInSilentMode: true, interruptionMode: 'doNotMix', shouldPlayInBackground: false, shouldRouteThroughEarpiece: false } as const

export function useRecorder(opts: {
  onDone: (rec: Recording) => void
  /** About ten times a second while recording: the others are told "recording audio…". */
  onTick?: () => void
  /** Recording ended, sent or not. */
  onEnd?: () => void
}) {
  const recorder = useAudioRecorder(VOICE)
  const [phase, setPhaseState] = useState<Phase>('idle')
  const [elapsed, setElapsed] = useState(0)
  /** The last few levels, for the moving bars of a locked recording. */
  const [levels, setLevels] = useState<number[]>([])
  const [hint, setHint] = useState<string | null>(null)

  const phaseRef = useRef<Phase>('idle')
  /** What the finger did while the microphone was still starting. */
  const pending = useRef<'send' | 'cancel' | 'lock' | null>(null)
  const clock = useRef({ ms: 0, since: 0 })
  const peaks = useRef<number[]>([])
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null)
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef(opts)
  useEffect(() => { latest.current = opts })

  const setPhase = (p: Phase) => { phaseRef.current = p; setPhaseState(p) }
  const elapsedNow = () => clock.current.ms + (clock.current.since ? Date.now() - clock.current.since : 0)
  const say = useCallback((text: string) => {
    setHint(text)
    if (hintTimer.current) clearTimeout(hintTimer.current)
    hintTimer.current = setTimeout(() => setHint(null), 2600)
  }, [])
  const stopTicker = () => { if (ticker.current) { clearInterval(ticker.current); ticker.current = null } }

  const finish = useCallback(async (how: 'send' | 'cancel') => {
    const was = phaseRef.current
    if (was === 'idle') return
    if (was === 'starting') { pending.current = how; return }
    const ms = elapsedNow()
    stopTicker()
    setPhase('idle'); setElapsed(0); setLevels([])
    latest.current.onEnd?.()
    void deactivateKeepAwake(KEEP_AWAKE).catch(() => undefined)
    try { await recorder.stop() } catch { /* nothing was recording */ }
    const uri = recorder.uri
    void setAudioModeAsync(QUIET_MODE).catch(() => undefined)
    if (how === 'cancel' || !uri) {
      if (uri) files.remove(uri)
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined)
      return
    }
    if (ms < MIN_MS) { files.remove(uri); say('Hold to record, release to send'); return }
    latest.current.onDone({ uri, durationMs: ms, peaks: barsFrom(peaks.current, 64), mimeType: VOICE_MIME })
  // The recorder object lives as long as this screen.
  }, [recorder, say])

  const tick = useCallback(() => {
    const now = elapsedNow()
    let level = 0
    try { level = levelOf(recorder.getStatus().metering) } catch { /* between two states */ }
    if (phaseRef.current !== 'paused') {
      peaks.current.push(level)
      setLevels(prev => [...prev.slice(-27), level])
      latest.current.onTick?.()
    }
    setElapsed(now)
    if (now >= MAX_MS) void finish('send')
  }, [finish, recorder])

  const begin = useCallback(async () => {
    if (phaseRef.current !== 'idle') return
    pending.current = null
    setPhase('starting')
    try {
      let perm = await getRecordingPermissionsAsync()
      if (!perm.granted) {
        if (perm.canAskAgain) perm = await requestRecordingPermissionsAsync()
        // The phone's own question took the finger off the button: they hold it again.
        setPhase('idle')
        say(perm.granted ? 'Hold to record, release to send' : 'Allow the microphone for Cirqle in the phone’s settings')
        return
      }
      player.stop()
      await setAudioModeAsync({ ...QUIET_MODE, allowsRecording: true })
      await recorder.prepareToRecordAsync()
      recorder.record()
      clock.current = { ms: 0, since: Date.now() }
      peaks.current = []
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined)
      void activateKeepAwakeAsync(KEEP_AWAKE).catch(() => undefined)
      const meanwhile = pending.current
      pending.current = null
      setPhase(meanwhile === 'lock' ? 'locked' : 'holding')
      stopTicker()
      ticker.current = setInterval(tick, TICK_MS)
      if (meanwhile === 'send' || meanwhile === 'cancel') await finish(meanwhile)
    } catch {
      stopTicker()
      setPhase('idle')
      say('Could not start recording')
    }
  }, [finish, recorder, say, tick])

  /** Slide up: keep recording with the finger off the screen. */
  const lock = useCallback(() => {
    if (phaseRef.current === 'starting') { pending.current = 'lock'; return }
    if (phaseRef.current !== 'holding') return
    setPhase('locked')
    void Haptics.selectionAsync().catch(() => undefined)
  }, [])

  const pause = useCallback(() => {
    if (phaseRef.current !== 'locked' && phaseRef.current !== 'holding') return
    try { recorder.pause() } catch { return }
    clock.current = { ms: elapsedNow(), since: 0 }
    setPhase('paused')
  }, [recorder])
  const resume = useCallback(() => {
    if (phaseRef.current !== 'paused') return
    try { recorder.record() } catch { return }
    clock.current = { ms: clock.current.ms, since: Date.now() }
    setPhase('locked')
  }, [recorder])

  // The app left the screen (a call, the home button): what is recorded so far
  // waits, paused, to be sent or deleted when the person is back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s !== 'active') pause() })
    return () => sub.remove()
  }, [pause])

  // Leaving the chat throws an unfinished recording away.
  useEffect(() => () => {
    stopTicker()
    if (hintTimer.current) clearTimeout(hintTimer.current)
    if (phaseRef.current !== 'idle' && phaseRef.current !== 'starting') {
      void recorder.stop().catch(() => undefined)
      void deactivateKeepAwake(KEEP_AWAKE).catch(() => undefined)
      void setAudioModeAsync(QUIET_MODE).catch(() => undefined)
    }
    phaseRef.current = 'idle'
  }, [])

  return { phase, phaseRef, elapsed, levels, hint, begin, finish, lock, pause, resume }
}
