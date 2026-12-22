'use client'

/**
 * Voice notes UI (Cirqle Connect Wave C).
 *
 * <VoiceRecorderButton> — tap or hold the mic to record; letting go of a hold
 * pauses. Paused, you can listen, continue, send or discard — nothing is sent
 * until Send is tapped. Captures 64 amplitude peaks live via Web Audio so
 * bubbles render waveforms instantly. Records Opus/WebM at 32 kbps mono
 * (~240 KB/min); AAC in MP4 on Safari, which has no WebM.
 *
 * <VoiceBubble> — waveform playback: scrubbable bars, 1×/1.5×/2× speed,
 * duration countdown, download, expandable transcript.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Trash2, Download, FileText, Check, Pause, Play } from 'lucide-react'
import {
  VOICE_MAX_MS, VOICE_MIN_MS, clockElapsed, clockPause, clockResume, clockStart,
  downsamplePeaks, fmtDuration, pickVoiceMime, voiceBitrate, type VoiceClock,
} from '@/lib/chat/voice-recording'
import { SendIcon } from './send-icon'
import { watchEar, type EarSession } from '@/lib/chat/ear-speaker'

export interface VoiceRecording {
  blob: Blob
  durationMs: number
  peaks: number[]
  mimeType: string
}

// ── Recorder ──────────────────────────────────────────────────────────────────
//
// One mic button, and nothing is ever sent until Send is tapped:
//  · Tap the mic: records hands-free. Tap again (now a pause button) to pause.
//  · Hold the mic: records while held; letting go PAUSES — it never sends.
//  · Paused: listen to what you have, tap or hold the mic to continue, Send, or
//    the bin to discard (always on screen, one tap; a long one asks twice).
//  · The 5-minute limit pauses the recording; it does not send it.
//
// The mic button is the same element in every state (always the same child of
// the same root). iPhone keeps sending a held finger's events to the element it
// first touched; if that element were swapped out mid-hold, letting go would
// never be seen and the recorder would stay stuck holding.

type RecState = 'idle' | 'recording' | 'paused'
/** How long a press must last to count as holding rather than tapping. */
const HOLD_MS = 350

/**
 * One AudioContext for the page, made (or woken) inside the press itself.
 * A new context per recording started suspended on iPhone and gave a flat
 * waveform; closing and reopening the hardware graph each time also added
 * to the wait before the first bar moved.
 */
let sharedAudio: AudioContext | null = null
function audioContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null
  if (!sharedAudio || sharedAudio.state === 'closed') sharedAudio = new AudioContext()
  if (sharedAudio.state === 'suspended') void sharedAudio.resume().catch(() => {})
  return sharedAudio
}

/** The voice note playing right now, so starting another pauses it (one voice at a time). */
let playingNow: HTMLAudioElement | null = null
/** Beyond this, discarding asks for a second tap. */
const CONFIRM_DISCARD_MS = 60_000
/** Live bars shown while recording. */
const LIVE_BARS = 28

export function VoiceRecorderButton({ disabled, onRecorded, onActiveChange }: {
  disabled?: boolean
  onRecorded: (rec: VoiceRecording) => void
  /** Told when the recorder takes over the composer and when it gives it back. */
  onActiveChange?: (active: boolean) => void
}) {
  const [state, setState] = useState<RecState>('idle')
  const [holding, setHolding] = useState(false)     // a finger is on the mic right now
  const [elapsed, setElapsed] = useState(0)
  const [live, setLive] = useState<number[]>([])     // the last few peaks
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  /** What has been recorded so far, to listen to while paused. */
  const [sofar, setSofar] = useState<VoiceRecording | null>(null)
  const [maxed, setMaxed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mediaRef = useRef<{
    recorder: MediaRecorder
    stream: MediaStream
    /** The microphone's branch of the shared AudioContext; taken down with the recording. */
    graph: AudioNode[]
    chunks: Blob[]
    rawPeaks: number[]
    clock: VoiceClock
    timer: ReturnType<typeof setInterval>
    outcome: 'send' | 'discard'
    mimeType: string
  } | null>(null)
  /** The press in progress; `pauses` when it began while recording (a tap there pauses). */
  const press = useRef<{ at: number; pauses: boolean } | null>(null)
  const onRecordedRef = useRef(onRecorded)
  useEffect(() => { onRecordedRef.current = onRecorded }, [onRecorded])
  const onActiveRef = useRef(onActiveChange)
  useEffect(() => { onActiveRef.current = onActiveChange }, [onActiveChange])
  useEffect(() => { onActiveRef.current?.(state !== 'idle') }, [state])

  /** Stop the hardware; the recorder's onstop then sends or drops the recording. */
  const stopMedia = useCallback((outcome: 'send' | 'discard') => {
    const m = mediaRef.current
    if (!m) return
    m.outcome = outcome
    clearInterval(m.timer)
    m.clock = clockPause(m.clock, Date.now())
    try { if (m.recorder.state !== 'inactive') m.recorder.stop() } catch { /* already stopped */ }
    m.stream.getTracks().forEach(t => t.stop())
    m.graph.forEach(n => { try { n.disconnect() } catch { /* already gone */ } })
    mediaRef.current = null
  }, [])

  const reset = useCallback(() => {
    setState('idle'); setHolding(false); setLive([]); setConfirmDiscard(false); setSofar(null); setMaxed(false); setElapsed(0)
  }, [])

  const pause = useCallback(() => {
    const m = mediaRef.current
    if (!m || m.recorder.state !== 'recording') return
    m.recorder.pause()
    m.clock = clockPause(m.clock, Date.now())
    setElapsed(clockElapsed(m.clock, Date.now()))
    // Flush what was recorded so far, so it can be listened to while paused.
    try { m.recorder.requestData() } catch { /* older Safari: no listening while paused */ }
    setState('paused')
  }, [])

  const resume = useCallback(() => {
    const m = mediaRef.current
    if (!m || m.recorder.state !== 'paused' || clockElapsed(m.clock, Date.now()) >= VOICE_MAX_MS) return
    m.recorder.resume()
    m.clock = clockResume(m.clock, Date.now())
    setSofar(null); setConfirmDiscard(false)
    setState('recording')
  }, [])

  /** The mic is opening (permission prompt, hardware) — a second tap must not open another. */
  const startingRef = useRef(false)
  /**
   * Shown from the moment of the press: the microphone takes a moment to open
   * (the permission prompt the first time, the hardware every time, up to a
   * second on a phone), and nothing changing on screen in that time made
   * recording feel dead. The bin discards a note that is still opening.
   */
  const [opening, setOpening] = useState(false)
  const openCancelled = useRef(false)
  const start = async () => {
    if (disabled || mediaRef.current || startingRef.current) return
    startingRef.current = true
    openCancelled.current = false
    setOpening(true)
    try { await open() } finally { startingRef.current = false; setOpening(false) }
  }
  const open = async () => {
    setError(null)
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('This browser cannot record audio.'); return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setError('Allow the microphone to record.'); return
    }
    if (openCancelled.current || disabled) { stream.getTracks().forEach(t => t.stop()); return }
    const mimeType = pickVoiceMime(m => MediaRecorder.isTypeSupported(m))
    let recorder: MediaRecorder
    try {
      try {
        recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: voiceBitrate(mimeType) })
      } catch {
        recorder = new MediaRecorder(stream)   // said to be supported, then refused: whatever this browser records
      }
    } catch {
      stream.getTracks().forEach(t => t.stop())
      setError('This browser cannot record audio.'); return
    }
    const ctx = audioContext()
    if (!ctx) { stream.getTracks().forEach(t => t.stop()); setError('This browser cannot record audio.'); return }
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    source.connect(analyser)
    const buf = new Uint8Array(analyser.frequencyBinCount)

    const build = (): VoiceRecording => ({
      blob: new Blob(m.chunks, { type: m.mimeType }),
      durationMs: clockElapsed(m.clock, Date.now()),
      peaks: downsamplePeaks(m.rawPeaks),
      mimeType: m.mimeType,
    })
    const m = {
      recorder, stream, graph: [source, analyser] as AudioNode[], chunks: [] as Blob[], rawPeaks: [] as number[],
      clock: clockStart(Date.now()), outcome: 'discard' as 'send' | 'discard', mimeType: recorder.mimeType || mimeType || 'audio/webm',
      timer: setInterval(() => {
        if (m.clock.segmentStart === null) return   // paused: no sound, no time
        analyser.getByteTimeDomainData(buf)
        let max = 0
        for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i] - 128) / 128)
        m.rawPeaks.push(max)
        setLive(m.rawPeaks.slice(-LIVE_BARS))
        const ms = clockElapsed(m.clock, Date.now())
        setElapsed(ms)
        if (ms >= VOICE_MAX_MS) { setMaxed(true); pause() }   // the limit pauses; it never sends
      }, 120),
    }
    recorder.ondataavailable = e => {
      if (e.data.size) m.chunks.push(e.data)
      if (recorder.state === 'paused' && m.chunks.length) setSofar(build())
    }
    recorder.onstop = () => {
      const rec = build()
      if (m.outcome === 'discard' || rec.durationMs < VOICE_MIN_MS) { reset(); return }
      reset()
      onRecordedRef.current(rec)
    }
    mediaRef.current = m
    startedAt.current = Date.now()
    recorder.start(250)
    setElapsed(0); setLive([]); setConfirmDiscard(false); setSofar(null); setMaxed(false)
    setState('recording')
    // Let go while the mic was still opening (a quick tap, or a hold that ended
    // during the permission prompt): keep recording hands-free.
  }

  // Send takes the mic's place on screen, so a quick second tap meant for
  // the mic must not send a moment-old recording.
  const startedAt = useRef(0)
  const send = () => { if (Date.now() - startedAt.current >= 600) stopMedia('send') }
  const discard = (force = false) => {
    if (!force && elapsed > CONFIRM_DISCARD_MS && !confirmDiscard) {
      setConfirmDiscard(true)
      setTimeout(() => setConfirmDiscard(false), 3000)
      return
    }
    openCancelled.current = true   // a mic still opening is let go when it arrives
    stopMedia('discard')
    reset()
  }

  // The mic button, driven by press and release (a click is not always fired
  // when the button changes under the finger). Pressing from idle or paused
  // records at once; letting go after a hold pauses, after a quick tap keeps
  // recording. Pressing while recording pauses on release.
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* fine */ }
    if (state === 'recording') { press.current = { at: Date.now(), pauses: true }; return }
    press.current = { at: Date.now(), pauses: false }
    setHolding(true)
    // Inside the press: iPhone only lets sound start from a user gesture.
    audioContext()
    if (state === 'idle') void start()
    else resume()
  }
  const onPointerUp = () => {
    const p = press.current
    if (!p) return
    press.current = null
    setHolding(false)
    if (p.pauses || Date.now() - p.at >= HOLD_MS) pause()   // a hold ends in a pause, never a send
  }
  /** Keyboard only (Enter / Space give a click with detail 0); pointers are handled above. */
  const onMicClick = (e: React.MouseEvent) => {
    if (e.detail !== 0) return
    if (state === 'idle') void start()
    else if (state === 'paused') resume()
    else pause()
  }

  useEffect(() => {
    if (state === 'idle') return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); discard(true) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => () => stopMedia('discard'), [stopMedia]) // unmount safety

  const active = state !== 'idle' || opening
  const iconBtn = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-full md:h-9 md:w-9'
  const micLabel = state === 'recording' ? 'Pause recording' : state === 'paused' ? 'Continue recording' : 'Record a voice note'

  return (
    // Laid out bin · timer and wave · pause/continue · Send. Send sits at the
    // far right, where the mic and the text Send button sit, so the thumb finds
    // it in the same place. The mic stays the last element in the page (iPhone,
    // see above); CSS order alone draws it before Send.
    <div className={active ? 'flex min-w-0 flex-1 select-none items-center gap-1.5' : 'relative'}>
      {active && (
        <>
          <button type="button" onClick={() => discard()}
            className={`order-1 ${iconBtn} ${confirmDiscard ? 'w-auto bg-red-500 px-3 text-xs font-semibold text-white' : 'text-muted-foreground hover:bg-muted hover:text-destructive'}`}
            aria-label={confirmDiscard ? 'Tap again to discard' : 'Discard voice note'} title="Discard">
            {confirmDiscard ? 'Discard?' : <Trash2 className="h-[18px] w-[18px]" />}
          </button>
          <span className={`order-2 flex shrink-0 items-center gap-1.5 text-sm tabular-nums ${state === 'paused' ? 'text-muted-foreground' : 'text-red-500'}`}>
            <span className={`h-2 w-2 rounded-full ${state === 'paused' ? 'bg-muted-foreground' : 'animate-pulse bg-red-500'}`} />
            {fmtDuration(elapsed)}
          </span>
          {state === 'paused' ? (
            <span className="order-2 flex min-w-0 flex-1">
              {sofar
                ? <PreviewPlayer key={sofar.blob.size} rec={sofar} compact />
                : <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{maxed ? 'Limit reached — send or discard' : 'Paused'}</span>}
            </span>
          ) : (
            <span className="order-2 flex h-8 min-w-0 flex-1 basis-0 items-center justify-end gap-[2px] overflow-hidden" aria-hidden>
              {state === 'idle'
                ? <span className="truncate text-xs text-muted-foreground">Opening the microphone…</span>
                : holding
                ? <span className="truncate text-xs text-muted-foreground">Release to pause</span>
                : live.map((p, i) => <span key={i} className="w-[3px] shrink-0 rounded-full bg-red-500/70" style={{ height: `${Math.max(12, p * 100)}%` }} />)}
            </span>
          )}
          <button type="button" onClick={send} className={`order-4 ${iconBtn} bg-primary text-primary-foreground shadow-sm active:scale-95`} aria-label="Send voice note" title="Send">
            <SendIcon className="h-5 w-5 md:h-[18px] md:w-[18px]" />
          </button>
        </>
      )}
      <button
        key="mic"
        type="button"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={onMicClick}
        onContextMenu={e => e.preventDefault()}
        disabled={disabled || maxed && state === 'paused'}
        className={`touch-none select-none [-webkit-touch-callout:none] disabled:opacity-40 ${active
          ? `order-3 ${iconBtn} transition-transform ${holding ? 'scale-110 bg-red-500 text-white' : 'text-red-500 ring-1 ring-inset ring-red-500/40 hover:bg-red-500/10'}`
          : 'inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground md:h-9 md:w-9'}`}
        aria-label={micLabel}
        title={state === 'recording' ? 'Pause' : state === 'paused' ? 'Tap to continue · or hold' : 'Tap to record · or hold to record'}
      >
        {state === 'recording' && !holding ? <Pause className="h-[18px] w-[18px] md:h-4 md:w-4" /> : <Mic className="h-5 w-5 md:h-4 md:w-4" />}
      </button>
      {error && !active && (
        <span role="alert" className="absolute bottom-full right-0 mb-2 w-max max-w-[16rem] rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-destructive shadow-lg">
          {error}
        </span>
      )}
    </div>
  )
}

/** Listen to a recording before sending it. */
function PreviewPlayer({ rec, compact = false }: { rec: VoiceRecording; compact?: boolean }) {
  // One object URL per recording, released with it.
  const [url] = useState(() => URL.createObjectURL(rec.blob))
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  // Fewer, wider bars in the narrow paused bar, so none collapses to nothing.
  const bars = compact ? downsamplePeaks(rec.peaks, 24) : rec.peaks
  const toggle = () => { const a = audioRef.current; if (!a) return; if (playing) a.pause(); else void a.play() }
  const scrub = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = audioRef.current
    if (!a) return
    const rect = e.currentTarget.getBoundingClientRect()
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    // A fresh WebM has no duration until it has been played through; use the one we timed.
    a.currentTime = frac * (isFinite(a.duration) && a.duration ? a.duration : rec.durationMs / 1000)
    setProgress(frac)
  }
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <button type="button" onClick={toggle}
        className={`flex shrink-0 items-center justify-center rounded-full border border-border text-foreground hover:bg-muted ${compact ? 'h-8 w-8' : 'h-9 w-9'}`}
        aria-label={playing ? 'Pause playback' : 'Listen to the recording'}>
        {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
      </button>
      <div className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-[2px] overflow-hidden" onClick={scrub} role="slider"
        aria-label="Seek" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
        {bars.map((p, i) => (
          <span key={i} className={`min-w-[2px] flex-1 basis-0 rounded-full ${i / bars.length <= progress ? 'bg-foreground' : 'bg-muted-foreground/30'}`}
            style={{ height: `${Math.max(12, p * 100)}%` }} />
        ))}
      </div>
      {/* Compact (while paused) the recorder's own timer already shows the length. */}
      {!compact && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {fmtDuration(playing ? progress * rec.durationMs : rec.durationMs)}
      </span>}
      {(
        <audio ref={audioRef} src={url} preload="auto" className="hidden"
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setProgress(0) }}
          onTimeUpdate={e => { const a = e.currentTarget; const d = isFinite(a.duration) && a.duration ? a.duration : rec.durationMs / 1000; if (d) setProgress(Math.min(1, a.currentTime / d)) }} />
      )}
    </div>
  )
}

// ── Playback bubble ───────────────────────────────────────────────────────────

const SPEEDS = [1, 1.5, 2]

const BUBBLE_BARS = 40

export function VoiceBubble({ url, durationMs, peaks, transcript, transcriptStatus, fileName, onFirstPlay, playedLabel, refreshUrl }: {
  url: string | null
  durationMs: number
  peaks: number[]
  transcript: string | null
  transcriptStatus: string | null
  fileName?: string
  /** Fired once, the first time this bubble is played (recipient side). */
  onFirstPlay?: () => void
  /** Sender side: e.g. "Played" — shown once a recipient has listened. */
  playedLabel?: string | null
  /** The link has expired (a chat left open for hours): asks for a fresh one. */
  refreshUrl?: () => void
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0) // 0..1
  const [speedIdx, setSpeedIdx] = useState(0)
  const speedIdxRef = useRef(0)
  useEffect(() => { speedIdxRef.current = speedIdx }, [speedIdx])
  const [showTranscript, setShowTranscript] = useState(false)
  const firedPlay = useRef(false)
  const refreshed = useRef(false)
  // A shared sound file has no recorded length: read it from the file once it loads.
  const [fileMs, setFileMs] = useState(0)
  const totalMs = durationMs || fileMs

  // Held to the ear (Android app): the note plays through the earpiece and
  // the screen goes dark; away from the ear it carries on through the
  // loudspeaker from where it got to (lib/chat/ear-speaker).
  const ear = useRef<EarSession | null>(null)
  const atEarRef = useRef(false)
  const [atEar, setAtEar] = useState(false)
  const earPos = useRef(0)
  const leaveEar = useCallback(() => {
    ear.current?.stop()
    ear.current = null
    if (atEarRef.current) {
      atEarRef.current = false
      setAtEar(false)
      const a = audioRef.current
      if (a) { try { a.currentTime = earPos.current / 1000 } catch { /* not loaded */ } }
    }
  }, [])
  useEffect(() => () => { ear.current?.stop(); ear.current = null }, [])
  const watchForEar = () => {
    const a = audioRef.current
    if (ear.current || !a || !url) return
    ear.current = watchEar({
      url,
      rate: () => SPEEDS[speedIdxRef.current],
      onNear: () => {
        atEarRef.current = true
        setAtEar(true)
        earPos.current = a.currentTime * 1000
        a.pause()
        return earPos.current
      },
      onAway: positionMs => {
        atEarRef.current = false
        setAtEar(false)
        try { a.currentTime = positionMs / 1000 } catch { /* not loaded */ }
        void a.play().catch(() => undefined)
      },
      onProgress: (positionMs, ms) => {
        earPos.current = positionMs
        const d = ms || totalMs
        if (d) setProgress(Math.min(1, positionMs / d))
      },
      onEnded: () => {
        atEarRef.current = false
        setAtEar(false)
        setProgress(0)
        try { a.currentTime = 0 } catch { /* not loaded */ }
        ear.current?.stop()
        ear.current = null
      },
    })
  }

  // 40 bars that shrink with the bubble: 64 fixed 3px bars made the player
  // wider than a phone bubble and pushed the whole chat sideways.
  const bars = peaks.length ? downsamplePeaks(peaks, BUBBLE_BARS) : Array.from({ length: BUBBLE_BARS }, () => 0.4)

  /**
   * How long the note is. A WebM straight from MediaRecorder has no duration
   * header, so the element says Infinity until it has played through; the
   * recorder timed it, and that number is used then (the progress bar used
   * to stay frozen on Android for this reason).
   */
  const lengthOf = (a: HTMLAudioElement) => (a.duration && isFinite(a.duration) ? a.duration : totalMs / 1000)

  // Progress is drawn on every frame while playing, not on the ~4 Hz
  // timeupdate event that made the waveform step forward in jerks.
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const tick = () => {
      const a = audioRef.current
      if (a) { const d = lengthOf(a); if (d) setProgress(Math.min(1, a.currentTime / d)) }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing])

  /** Nothing is fetched for a bubble until it is about to be played. */
  const warm = () => {
    const a = audioRef.current
    if (a && a.preload === 'none') { a.preload = 'auto'; try { a.load() } catch { /* fine */ } }
  }
  const toggle = () => {
    const a = audioRef.current
    if (!a || !url) return
    if (atEarRef.current) { leaveEar(); return }
    if (playing) { a.pause(); return }
    warm()
    if (playingNow && playingNow !== a) playingNow.pause()
    playingNow = a
    a.playbackRate = SPEEDS[speedIdx]
    void a.play().catch(() => { if (!refreshed.current) { refreshed.current = true; refreshUrl?.() } })
  }

  const cycleSpeed = () => {
    const next = (speedIdx + 1) % SPEEDS.length
    setSpeedIdx(next)
    if (audioRef.current) audioRef.current.playbackRate = SPEEDS[next]
  }

  const scrub = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = audioRef.current
    if (!a || !url) return
    const d = lengthOf(a)
    if (!d) return
    const rect = e.currentTarget.getBoundingClientRect()
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    warm()
    a.currentTime = frac * d
    setProgress(frac)
  }

  return (
    <div className="mt-1 w-full min-w-0 max-w-sm rounded-xl border border-border bg-muted/30 px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2 md:gap-2.5">
        <button onClick={toggle} onPointerDown={warm} disabled={!url}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-foreground text-[color:var(--on-foreground,var(--background))] disabled:opacity-40"
          aria-label={playing || atEar ? 'Pause' : 'Play voice note'}>
          {playing || atEar
            ? <span className="flex gap-0.5"><span className="h-3 w-1 bg-current" /><span className="h-3 w-1 bg-current" /></span>
            : <span className="ml-0.5 h-0 w-0 border-y-[6px] border-l-[10px] border-y-transparent border-l-current" />}
        </button>

        {/* Waveform (scrubbable) */}
        <div className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-[2px] overflow-hidden" onClick={scrub} role="slider"
          aria-label="Seek" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          {bars.map((p, i) => (
            <span key={i}
              className={`min-w-[2px] flex-1 basis-0 rounded-full ${i / bars.length <= progress ? 'bg-foreground' : 'bg-muted-foreground/30'}`}
              style={{ height: `${Math.max(12, p * 100)}%` }} />
          ))}
        </div>

        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {fmtDuration(playing || atEar ? progress * totalMs : totalMs)}
        </span>
        <button onClick={cycleSpeed}
          className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground">
          {SPEEDS[speedIdx]}×
        </button>
        {url && (
          <a href={url} download={fileName ?? 'voice-note.webm'}
            className="shrink-0 text-muted-foreground hover:text-foreground" aria-label="Download voice note">
            <Download className="h-3.5 w-3.5" />
          </a>
        )}
      </div>

      {playedLabel && (
        <p className="mt-1 flex items-center gap-1 text-[11px] text-sky-500">
          <span className="inline-flex"><Check className="h-3 w-3" /><Check className="-ml-1.5 h-3 w-3" /></span>
          {playedLabel}
        </p>
      )}

      {/* Transcript */}
      {transcriptStatus === 'pending' && (
        <p className="mt-1.5 animate-pulse text-xs text-muted-foreground">Transcribing…</p>
      )}
      {transcript && (
        <>
          <button onClick={() => setShowTranscript(v => !v)}
            className="mt-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <FileText className="h-3 w-3" /> {showTranscript ? 'Hide transcript' : 'Show transcript'}
          </button>
          {showTranscript && (
            <p className="mt-1 whitespace-pre-wrap text-xs italic text-foreground/80">“{transcript}”</p>
          )}
        </>
      )}

      {url && (
        // preload none: forty bubbles used to make forty requests to storage
        // on open and again on every scroll back. A note is fetched when its
        // Play is pressed (see warm), which is well within the press.
        <audio
          ref={audioRef}
          src={url}
          // Voice notes know their length; a shared sound file loads just enough to learn it.
          preload={durationMs ? 'none' : 'metadata'}
          onLoadedMetadata={e => { const d = e.currentTarget.duration; if (!durationMs && d && isFinite(d)) setFileMs(Math.round(d * 1000)) }}
          onPlay={() => {
            setPlaying(true)
            watchForEar()
            if (!firedPlay.current) { firedPlay.current = true; onFirstPlay?.() }
          }}
          onPause={() => {
            setPlaying(false)
            if (playingNow === audioRef.current) playingNow = null
            // Paused to go to the ear: the ear carries on. Paused by a tap: stop watching.
            if (!atEarRef.current) leaveEar()
          }}
          onEnded={() => { setPlaying(false); setProgress(0); leaveEar() }}
          onError={() => { if (!refreshed.current) { refreshed.current = true; refreshUrl?.() } }}
          className="hidden"
        />
      )}
    </div>
  )
}
