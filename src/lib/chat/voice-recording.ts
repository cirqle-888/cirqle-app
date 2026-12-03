/**
 * The parts of recording a voice note that need no microphone: which format
 * to ask the browser for, what to call the file, how long was actually
 * recorded once pauses are taken out, and the waveform the bubble draws.
 */

export const VOICE_MAX_MS = 5 * 60 * 1000
export const VOICE_MIN_MS = 600
export const PEAK_COUNT = 64

/** Formats in order of preference. Chrome, Edge and Firefox take the first;
 *  Safari (iPhone) takes audio/mp4. */
export const VOICE_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
] as const

export function pickVoiceMime(isSupported: (mime: string) => boolean): string | undefined {
  return VOICE_MIME_CANDIDATES.find(m => { try { return isSupported(m) } catch { return false } })
}

/** File extension for a recording, from its MIME type. */
export function voiceExtension(mimeType: string | null | undefined): 'webm' | 'm4a' | 'ogg' {
  const t = (mimeType ?? '').toLowerCase()
  if (t.startsWith('audio/mp4') || t.startsWith('audio/aac') || t.startsWith('audio/x-m4a')) return 'm4a'
  if (t.startsWith('audio/ogg')) return 'ogg'
  return 'webm'
}

export function voiceFileName(mimeType: string | null | undefined, day: string): string {
  return `voice-note-${day}.${voiceExtension(mimeType)}`
}

/**
 * A recording's clock: time spent recording, pauses left out.
 * `segmentStart` is when the current stretch began, null while paused.
 */
export interface VoiceClock { activeMs: number; segmentStart: number | null }

export function clockStart(now: number): VoiceClock { return { activeMs: 0, segmentStart: now } }
export function clockPause(c: VoiceClock, now: number): VoiceClock {
  return c.segmentStart === null ? c : { activeMs: c.activeMs + (now - c.segmentStart), segmentStart: null }
}
export function clockResume(c: VoiceClock, now: number): VoiceClock {
  return c.segmentStart === null ? { ...c, segmentStart: now } : c
}
export function clockElapsed(c: VoiceClock, now: number): number {
  return c.activeMs + (c.segmentStart === null ? 0 : now - c.segmentStart)
}

/** The 64 bars a bubble draws, from however many peaks were sampled, tallest = 1. */
export function downsamplePeaks(raw: number[], count = PEAK_COUNT): number[] {
  const src = raw.length ? raw : [0]
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const a = Math.floor((i / count) * src.length)
    const b = Math.max(a + 1, Math.floor(((i + 1) / count) * src.length))
    let max = 0
    for (let j = a; j < b; j++) max = Math.max(max, src[j])
    out.push(max)
  }
  const top = Math.max(0.15, ...out)
  return out.map(p => p / top)
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
