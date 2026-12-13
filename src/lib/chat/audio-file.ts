/**
 * Is this attachment a sound file that can play in the chat?
 *
 * WhatsApp audio shared or pasted from a phone often arrives with an empty or
 * generic type (application/octet-stream), so the file name decides too.
 */
const AUDIO_EXT = /\.(opus|ogg|oga|m4a|mp3|aac|wav|amr|weba|flac|caf)$/i

export function isAudioAttachment(a: { mimeType?: string | null; fileName?: string | null }): boolean {
  if (a.mimeType?.startsWith('audio/')) return true
  if (a.mimeType && a.mimeType !== 'application/octet-stream' && !a.mimeType.startsWith('video/ogg')) return false
  return AUDIO_EXT.test(a.fileName ?? '')
}

/** The type to send for an audio file the phone did not label (helps iPhone play it). */
export function audioMimeFromName(name: string): string | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]
  switch (ext) {
    case 'opus': case 'ogg': case 'oga': return 'audio/ogg'
    case 'm4a': return 'audio/mp4'
    case 'mp3': return 'audio/mpeg'
    case 'aac': return 'audio/aac'
    case 'wav': return 'audio/wav'
    case 'amr': return 'audio/amr'
    case 'weba': return 'audio/webm'
    case 'flac': return 'audio/flac'
    case 'caf': return 'audio/x-caf'
    default: return null
  }
}
