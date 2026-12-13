import { describe, it, expect } from 'vitest'
import { isAudioAttachment, audioMimeFromName } from './audio-file'

describe('audio attachments play in the chat', () => {
  it('knows audio by type', () => {
    expect(isAudioAttachment({ mimeType: 'audio/ogg', fileName: 'x' })).toBe(true)
  })
  it('knows WhatsApp audio by name when the type is missing or generic', () => {
    expect(isAudioAttachment({ mimeType: null, fileName: 'AUDIO-2026-12-13-17-15-22.opus' })).toBe(true)
    expect(isAudioAttachment({ mimeType: 'application/octet-stream', fileName: 'note.m4a' })).toBe(true)
  })
  it('leaves other files alone', () => {
    expect(isAudioAttachment({ mimeType: 'application/pdf', fileName: 'brief.pdf' })).toBe(false)
    expect(isAudioAttachment({ mimeType: null, fileName: 'brief.pdf' })).toBe(false)
    expect(isAudioAttachment({ mimeType: 'video/mp4', fileName: 'clip.mp4' })).toBe(false)
  })
  it('gives a type for unlabelled audio', () => {
    expect(audioMimeFromName('AUDIO-1.opus')).toBe('audio/ogg')
    expect(audioMimeFromName('a.M4A')).toBe('audio/mp4')
    expect(audioMimeFromName('a.pdf')).toBe(null)
  })
})
