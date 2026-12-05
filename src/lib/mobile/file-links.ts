/**
 * Which links are files, and what kind.
 *
 * In the phone app a link to a stored file (a chat attachment, a reference
 * picture on a request, a client's logo, a résumé) left the app: the WebView
 * hands any address outside the site to the phone's browser. These helpers
 * tell a file link from a page link so the app can show the file itself
 * (see components/mobile/file-viewer.tsx).
 *
 * Pure, no DOM: tested in ./file-links.test.ts.
 */

export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'other'

const KIND_BY_EXT: Record<string, FileKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', avif: 'image', bmp: 'image', svg: 'image',
  mp4: 'video', webm: 'video', m4v: 'video', mov: 'video',
  mp3: 'audio', m4a: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', aac: 'audio', opus: 'audio',
  pdf: 'pdf',
  txt: 'text', csv: 'text', json: 'text', md: 'text', log: 'text',
}

/** Files the app cannot draw itself but can still hand to the phone. */
const OTHER_FILES = new Set([
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'rtf', 'zip', 'rar', '7z',
  'psd', 'ai', 'eps', 'indd', 'cdr', 'fig', 'tif', 'tiff', 'heic', 'heif', 'ttf', 'otf', 'vcf', 'ics',
])

/** Lower-case extension of a file name or path; '' when there is none. */
export function extOf(name: string): string {
  const last = (name.split(/[?#]/)[0].split(/[\\/]/).pop() ?? '')
  const m = /\.([a-z0-9]{1,5})$/i.exec(last)
  return m ? m[1].toLowerCase() : ''
}

/** What kind of file this is: its type when known, else its name. */
export function fileKind(name: string, mime?: string | null): FileKind {
  const type = (mime ?? '').split(';')[0].trim().toLowerCase()
  if (type.startsWith('image/')) return /heic|heif|tiff|photoshop/.test(type) ? 'other' : 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  if (type === 'application/pdf') return 'pdf'
  if (type.startsWith('text/') || type === 'application/json') return type === 'text/html' ? 'other' : 'text'
  return KIND_BY_EXT[extOf(name)] ?? 'other'
}

export interface FileLink {
  url: string
  name: string
  kind: FileKind
  mime: string | null
}

/** A stored file in Supabase Storage, whatever its name. */
const STORAGE_PATH = /\/storage\/v1\/object\//

function decode(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}

/**
 * The file behind a link, or null when the link is a page (or something the
 * app must not take over: an installer, another site's page).
 *
 * A link counts as a file when it points into Storage, or when its path ends
 * in a known file extension. `name` and `mime` come from the link itself when
 * the page marked them (data-file-name / data-file-type, or `download`).
 */
export function fileLinkFor(href: string, o: { origin: string; name?: string | null; mime?: string | null }): FileLink | null {
  if (!href) return null
  let u: URL
  try { u = new URL(href, o.origin) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const path = decode(u.pathname)
  const ext = extOf(path)
  const stored = STORAGE_PATH.test(u.pathname)
  const known = ext in KIND_BY_EXT || OTHER_FILES.has(ext)
  if (!stored && !known) return null
  const fromQuery = u.searchParams.get('download')
  const name = (o.name?.trim() || (fromQuery && fromQuery !== 'true' && fromQuery !== '1' ? fromQuery : '') || path.split('/').filter(Boolean).pop() || 'File').slice(0, 160)
  const mime = o.mime?.trim() || null
  // The address says what the file is more reliably than a made-up label does.
  const kind = mime ? fileKind(name, mime) : (KIND_BY_EXT[ext] ?? fileKind(name))
  return { url: u.href, name, kind, mime }
}

// ── The viewer's front door ─────────────────────────────────────────────────

type Opener = (file: FileLink) => void
let opener: Opener | null = null

/** The mounted viewer registers itself here. Returns the function that removes it. */
export function setFileViewer(fn: Opener): () => void {
  opener = fn
  return () => { if (opener === fn) opener = null }
}

/** Show a file inside the app. False when no viewer is mounted (the caller then does what it did before). */
export function viewFile(file: FileLink): boolean {
  if (!opener) return false
  opener(file)
  return true
}
