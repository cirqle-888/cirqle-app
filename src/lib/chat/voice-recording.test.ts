import { describe, expect, it } from 'vitest'
import {
  clockElapsed, clockPause, clockResume, clockStart, downsamplePeaks, fmtDuration,
  pickVoiceMime, voiceBitrate, voiceExtension, voiceFileName,
} from './voice-recording'

describe('pickVoiceMime', () => {
  it('prefers AAC, which every phone can play', () => {
    expect(pickVoiceMime(() => true)).toBe('audio/mp4;codecs=mp4a.40.2')
  })
  it('takes Opus in WebM where the browser cannot record AAC', () => {
    expect(pickVoiceMime(m => m.startsWith('audio/webm'))).toBe('audio/webm;codecs=opus')
  })
  it('gives AAC the higher bitrate it needs', () => {
    expect(voiceBitrate('audio/mp4;codecs=mp4a.40.2')).toBe(64_000)
    expect(voiceBitrate('audio/webm;codecs=opus')).toBe(32_000)
    expect(voiceBitrate(undefined)).toBe(32_000)
  })
  it('falls back to mp4 on Safari, which has no WebM', () => {
    expect(pickVoiceMime(m => m === 'audio/mp4')).toBe('audio/mp4')
  })
  it('lets the browser choose when nothing is known to work', () => {
    expect(pickVoiceMime(() => false)).toBeUndefined()
    expect(pickVoiceMime(() => { throw new Error('no MediaRecorder') })).toBeUndefined()
  })
})

describe('voice file names', () => {
  it('match the format recorded', () => {
    expect(voiceExtension('audio/webm;codecs=opus')).toBe('webm')
    expect(voiceExtension('audio/mp4')).toBe('m4a')
    expect(voiceExtension('audio/mp4;codecs=mp4a.40.2')).toBe('m4a')
    expect(voiceExtension('audio/ogg;codecs=opus')).toBe('ogg')
    expect(voiceExtension(undefined)).toBe('webm')
    expect(voiceFileName('audio/mp4', '2026-12-03')).toBe('voice-note-2026-12-03.m4a')
  })
})

describe('the recording clock', () => {
  it('leaves pauses out of the duration', () => {
    let c = clockStart(1000)
    expect(clockElapsed(c, 4000)).toBe(3000)
    c = clockPause(c, 4000)
    expect(clockElapsed(c, 9000)).toBe(3000)
    c = clockResume(c, 9000)
    expect(clockElapsed(c, 10_500)).toBe(4500)
  })
  it('ignores a second pause or resume', () => {
    let c = clockPause(clockStart(0), 100)
    expect(clockPause(c, 500)).toEqual(c)
    c = clockResume(c, 500)
    expect(clockResume(c, 900)).toEqual(c)
  })
})

describe('downsamplePeaks', () => {
  it('always gives 64 bars, the loudest at 1', () => {
    const bars = downsamplePeaks([0.1, 0.5, 0.2, 0.9, 0.3])
    expect(bars).toHaveLength(64)
    expect(Math.max(...bars)).toBe(1)
    expect(bars.every(b => b >= 0 && b <= 1)).toBe(true)
  })
  it('keeps a silent recording flat instead of dividing by zero', () => {
    expect(downsamplePeaks([])).toEqual(Array(64).fill(0))
  })
})

describe('fmtDuration', () => {
  it('reads m:ss', () => {
    expect(fmtDuration(0)).toBe('0:00')
    expect(fmtDuration(65_400)).toBe('1:05')
    expect(fmtDuration(300_000)).toBe('5:00')
  })
})
