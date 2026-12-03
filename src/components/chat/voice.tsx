'use client'

/**
 * Voice notes UI (Cirqle Connect Wave C).
 *
 * <VoiceRecorderButton> — tap to record hands-free (pause, resume, stop to
 * listen, send) or hold to record (release sends, slide left discards, slide
 * up for hands-free). Captures 64 amplitude peaks live via Web Audio so
 * bubbles render waveforms instantly. Records Opus/WebM at 32 kbps mono
 * (~240 KB/min); AAC in MP4 on Safari, which has no WebM.
 *
 * <VoiceBubble> — waveform playback: scrubbable bars, 1×/1.5×/2× speed,
 * duration countdown, download, expandable transcript.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Send, Trash2, Download, Lock, FileText, Check, Pause, Play, Square } from 'lucide-react'
import {
  PEAK_COUNT, VOICE_MAX_MS, VOICE_MIN_MS, clockElapsed, clockPause, clockResume, clockStart,
  downsamplePeaks, fmtDuration, pickVoiceMime, type VoiceClock,
} from '@/lib/chat/voice-recording'

export interface VoiceRecording {
  blob: Blob
  durationMs: number
  peaks: number[]
  mimeType: string
}

// ── Recorder ──────────────────────────────────────────────────────────────────
//
// Two ways in, both from the one mic button:
//  · Tap: records hands-free until Stop or Send. Pause and resume as needed.
//  · Hold: records while held; release sends, slide left discards, slide up
//    switches to hands-free.
// Stop goes to a preview: listen first, then send or discard. Discarding more
// than a few seconds asks for a second tap. The 5-minute limit stops the
// recording into the preview rather than sending behind the user's back.

type RecState = 'idle' | 'recording' | 'paused' | 'preview'
/** How long a press must last to count as holding rather than tapping. */
const HOLD_MS = 400
/** Beyond this, discarding asks for a second tap. */
const CONFIRM_DISCARD_MS = 5000
/** Live bars shown while recording. */
const LIVE_BARS = 28

export function VoiceRecorderButton({ disabled, onRecorded, onActiveChange }: {
  disabled?: boolean
  onRecorded: (rec: VoiceRecording) => void
  /** Told when the recorder takes over the composer and when it gives it back. */
  onActiveChange?: (active: boolean) => void
}) {
  const [state, setState] = useState<RecState>('idle')
  const [held, setHeld] = useState(false)           // hold mode (release sends)
  const [elapsed, setElapsed] = useState(0)
  const [slideHint, setSlideHint] = useState(0)     // px dragged left (discard progress)
  const [live, setLive] = useState<number[]>([])     // the last few peaks
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [preview, setPreview] = useState<VoiceRecording | null>(null)
  const [error, setError] = useState<string | null>(null)

  const mediaRef = useRef<{
    recorder: MediaRecorder
    stream: MediaStream
    ctx: AudioContext
    chunks: Blob[]
    rawPeaks: number[]
    clock: VoiceClock
    timer: ReturnType<typeof setInterval>
    outcome: 'send' | 'preview' | 'discard'
    mimeType: string
  } | null>(null)
  const press = useRef<{ x: number; y: number; at: number } | null>(null)
  /** Still pressed. Read once the mic is open, which can be after a quick tap has ended. */
  const holdRef = useRef(false)
  const onRecordedRef = useRef(onRecorded)
  useEffect(() => { onRecordedRef.current = onRecorded }, [onRecorded])
  const onActiveRef = useRef(onActiveChange)
  useEffect(() => { onActiveRef.current = onActiveChange }, [onActiveChange])
  useEffect(() => { onActiveRef.current?.(state !== 'idle') }, [state])

  /** Stop the hardware; the recorder's onstop then acts on `outcome`. */
  const stopMedia = useCallback((outcome: 'send' | 'preview' | 'discard') => {
    const m = mediaRef.current
    if (!m) return
    m.outcome = outcome
    clearInterval(m.timer)
    m.clock = clockPause(m.clock, Date.now())
    try { if (m.recorder.state !== 'inactive') m.recorder.stop() } catch { /* already stopped */ }
    m.stream.getTracks().forEach(t => t.stop())
    void m.ctx.close().catch(() => {})
    mediaRef.current = null
  }, [])

  const reset = useCallback(() => {
    setState('idle'); setHeld(false); setSlideHint(0); setLive([]); setConfirmDiscard(false); setPreview(null)
  }, [])

  const start = useCallback(async () => {
    if (disabled || mediaRef.current) return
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
    const mimeType = pickVoiceMime(m => MediaRecorder.isTypeSupported(m))
    let recorder: MediaRecorder
    try {
      recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 })
    } catch {
      stream.getTracks().forEach(t => t.stop())
      setError('This browser cannot record audio.'); return
    }
    const ctx = new AudioContext()
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    source.connect(analyser)
    const buf = new Uint8Array(analyser.frequencyBinCount)

    const m = {
      recorder, stream, ctx, chunks: [] as Blob[], rawPeaks: [] as number[],
      clock: clockStart(Date.now()), outcome: 'discard' as const, mimeType: recorder.mimeType || mimeType || 'audio/webm',
      timer: setInterval(() => {
        if (m.clock.segmentStart === null) return   // paused: no sound, no time
        analyser.getByteTimeDomainData(buf)
        let max = 0
        for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i] - 128) / 128)
        m.rawPeaks.push(max)
        setLive(m.rawPeaks.slice(-LIVE_BARS))
        const ms = clockElapsed(m.clock, Date.now())
        setElapsed(ms)
        if (ms >= VOICE_MAX_MS) { setState('preview'); stopMedia('preview') }
      }, 120),
    }
    recorder.ondataavailable = e => { if (e.data.size) m.chunks.push(e.data) }
    recorder.onstop = () => {
      const durationMs = clockElapsed(m.clock, Date.now())
      if (m.outcome === 'discard' || durationMs < VOICE_MIN_MS) { reset(); return }
      const rec: VoiceRecording = {
        blob: new Blob(m.chunks, { type: m.mimeType }),
        durationMs,
        peaks: downsamplePeaks(m.rawPeaks),
        mimeType: m.mimeType,
      }
      if (m.outcome === 'send') { reset(); onRecordedRef.current(rec) }
      else { setPreview(rec); setState('preview') }
    }
    mediaRef.current = m
    recorder.start(250)
    setElapsed(0); setLive([]); setConfirmDiscard(false)
    setHeld(holdRef.current)
    setState('recording')
  }, [disabled, stopMedia, reset])

  const pause = () => {
    const m = mediaRef.current
    if (!m || m.recorder.state !== 'recording') return
    m.recorder.pause(); m.clock = clockPause(m.clock, Date.now()); setState('paused')
  }
  const resume = () => {
    const m = mediaRef.current
    if (!m || m.recorder.state !== 'paused') return
    m.recorder.resume(); m.clock = clockResume(m.clock, Date.now()); setState('recording')
  }
  const send = () => {
    if (state === 'preview') { const p = preview; reset(); if (p) onRecordedRef.current(p); return }
    stopMedia('send')
  }
  const toPreview = () => stopMedia('preview')
  const discard = (force = false) => {
    if (!force && elapsed > CONFIRM_DISCARD_MS && !confirmDiscard) {
      setConfirmDiscard(true)
      setTimeout(() => setConfirmDiscard(false), 3000)
      return
    }
    if (state === 'preview') { reset(); return }
    stopMedia('discard')
    reset()
  }

  // Hold mode: pointer gestures on the mic.
  const onPointerDown = (e: React.PointerEvent) => {
    if (state !== 'idle') return
    press.current = { x: e.clientX, y: e.clientY, at: Date.now() }
    holdRef.current = true
    void start()
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (!held || state !== 'recording' || !press.current) return
    const dx = e.clientX - press.current.x
    const dy = e.clientY - press.current.y
    setSlideHint(Math.min(0, dx))
    if (dx < -90) { discard(true); press.current = null; holdRef.current = false; return }   // slide left → discard
    if (dy < -60) { holdRef.current = false; setHeld(false); setSlideHint(0) }                // slide up → hands-free
  }
  const onPointerUp = () => {
    if (!press.current) return
    const quick = Date.now() - press.current.at < HOLD_MS
    press.current = null
    const wasHolding = holdRef.current
    holdRef.current = false
    if (!wasHolding) return
    if (quick) { setHeld(false); setSlideHint(0); return }           // a tap: keep (or start) recording hands-free
    if (state === 'recording') stopMedia('send')                      // release → send
  }

  useEffect(() => {
    if (state === 'idle') return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); discard(true) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => () => stopMedia('discard'), [stopMedia]) // unmount safety

  if (state === 'idle') {
    return (
      <span className="relative">
        <button
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          disabled={disabled}
          className="touch-none select-none rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          aria-label="Record a voice note"
          title="Tap to record · or hold, release to send"
        >
          <Mic className="h-4 w-4" />
        </button>
        {error && (
          <span role="alert" className="absolute bottom-full right-0 mb-2 w-max max-w-[16rem] rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-destructive shadow-lg">
            {error}
          </span>
        )}
      </span>
    )
  }

  const iconBtn = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-full'
  const trash = (
    <button type="button" onClick={() => discard()}
      className={`${iconBtn} ${confirmDiscard ? 'w-auto bg-red-500 px-3 text-xs font-semibold text-white' : 'text-muted-foreground hover:bg-muted hover:text-destructive'}`}
      aria-label={confirmDiscard ? 'Tap again to discard' : 'Discard'}>
      {confirmDiscard ? 'Discard?' : <Trash2 className="h-4 w-4" />}
    </button>
  )
  const sendBtn = (
    <button type="button" onClick={send} className={`${iconBtn} bg-primary text-primary-foreground`} aria-label="Send voice note">
      <Send className="h-4 w-4" />
    </button>
  )

  if (state === 'preview' && preview) {
    return (
      <div className="flex flex-1 items-center gap-2">
        {trash}
        <PreviewPlayer rec={preview} />
        {sendBtn}
      </div>
    )
  }

  // Recording or paused.
  return (
    <div
      className="flex flex-1 touch-none select-none items-center gap-2"
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {held ? (
        <>
          <span className="flex shrink-0 items-center gap-1.5 text-sm tabular-nums text-red-500">
            <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />{fmtDuration(elapsed)}
          </span>
          <span className="flex-1 truncate text-center text-xs text-muted-foreground" style={{ opacity: 1 + slideHint / 120 }}>
            ‹ slide to discard · <Lock className="inline h-3 w-3" /> up for hands-free
          </span>
        </>
      ) : (
        <>
          {trash}
          <span className={`flex shrink-0 items-center gap-1.5 text-sm tabular-nums ${state === 'paused' ? 'text-muted-foreground' : 'text-red-500'}`}>
            <span className={`h-2 w-2 rounded-full ${state === 'paused' ? 'bg-muted-foreground' : 'animate-pulse bg-red-500'}`} />
            {fmtDuration(elapsed)}
          </span>
          <span className="flex h-8 min-w-0 flex-1 basis-0 items-center justify-end gap-[2px] overflow-hidden" aria-hidden>
            {state === 'paused'
              ? <span className="text-xs text-muted-foreground">Paused</span>
              : confirmDiscard ? null : live.map((p, i) => <span key={i} className="w-[3px] shrink-0 rounded-full bg-red-500/70" style={{ height: `${Math.max(12, p * 100)}%` }} />)}
          </span>
          {state === 'paused'
            ? <button type="button" onClick={resume} className={`${iconBtn} border border-border text-foreground hover:bg-muted`} aria-label="Resume recording"><Mic className="h-4 w-4" /></button>
            : <button type="button" onClick={pause} className={`${iconBtn} border border-border text-foreground hover:bg-muted`} aria-label="Pause recording"><Pause className="h-4 w-4" /></button>}
          <button type="button" onClick={toPreview} className={`${iconBtn} border border-border text-foreground hover:bg-muted`} aria-label="Stop and listen" title="Stop and listen before sending">
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
          {sendBtn}
        </>
      )}
    </div>
  )
}

/** Listen to a recording before sending it. */
function PreviewPlayer({ rec }: { rec: VoiceRecording }) {
  // One object URL per recording, released with it.
  const [url] = useState(() => URL.createObjectURL(rec.blob))
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const audioRef = useRef<HTMLAudioElement | null>(null)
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
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border text-foreground hover:bg-muted"
        aria-label={playing ? 'Pause' : 'Listen'}>
        {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
      </button>
      <div className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-[2px] overflow-hidden" onClick={scrub} role="slider"
        aria-label="Seek" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
        {rec.peaks.map((p, i) => (
          <span key={i} className={`min-w-0 flex-1 basis-0 rounded-full ${i / rec.peaks.length <= progress ? 'bg-foreground' : 'bg-muted-foreground/30'}`}
            style={{ height: `${Math.max(12, p * 100)}%` }} />
        ))}
      </div>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {fmtDuration(playing ? progress * rec.durationMs : rec.durationMs)}
      </span>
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

export function VoiceBubble({ url, durationMs, peaks, transcript, transcriptStatus, fileName, onFirstPlay, playedLabel }: {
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
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0) // 0..1
  const [speedIdx, setSpeedIdx] = useState(0)
  const [showTranscript, setShowTranscript] = useState(false)
  const firedPlay = useRef(false)

  const bars = peaks.length ? peaks : Array.from({ length: PEAK_COUNT }, () => 0.4)

  const toggle = () => {
    const a = audioRef.current
    if (!a || !url) return
    if (playing) { a.pause(); return }
    a.playbackRate = SPEEDS[speedIdx]
    void a.play()
  }

  const cycleSpeed = () => {
    const next = (speedIdx + 1) % SPEEDS.length
    setSpeedIdx(next)
    if (audioRef.current) audioRef.current.playbackRate = SPEEDS[next]
  }

  const scrub = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = audioRef.current
    if (!a || !url || !a.duration || !isFinite(a.duration)) return
    const rect = e.currentTarget.getBoundingClientRect()
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    a.currentTime = frac * a.duration
    setProgress(frac)
  }

  return (
    <div className="mt-1 w-full max-w-sm rounded-xl border border-border bg-muted/30 px-3 py-2.5">
      <div className="flex items-center gap-2.5">
        <button onClick={toggle} disabled={!url}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background disabled:opacity-40"
          aria-label={playing ? 'Pause' : 'Play voice note'}>
          {playing
            ? <span className="flex gap-0.5"><span className="h-3 w-1 bg-background" /><span className="h-3 w-1 bg-background" /></span>
            : <span className="ml-0.5 h-0 w-0 border-y-[6px] border-l-[10px] border-y-transparent border-l-background" />}
        </button>

        {/* Waveform (scrubbable) */}
        <div className="flex h-8 flex-1 cursor-pointer items-center gap-[2px]" onClick={scrub} role="slider"
          aria-label="Seek" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          {bars.map((p, i) => (
            <span key={i}
              className={`w-[3px] flex-1 rounded-full transition-colors ${i / bars.length <= progress ? 'bg-foreground' : 'bg-muted-foreground/30'}`}
              style={{ height: `${Math.max(12, p * 100)}%` }} />
          ))}
        </div>

        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {fmtDuration(playing ? progress * durationMs : durationMs)}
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
        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onPlay={() => {
            setPlaying(true)
            if (!firedPlay.current) { firedPlay.current = true; onFirstPlay?.() }
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setProgress(0) }}
          onTimeUpdate={e => {
            const a = e.currentTarget
            if (a.duration && isFinite(a.duration)) setProgress(a.currentTime / a.duration)
          }}
          className="hidden"
        />
      )}
    </div>
  )
}
