/**
 * Design previews — what is allowed inside an uploaded zip.
 *
 * planSite() decides from the zip's list of entries alone, before a byte is
 * unpacked, so the dashboard can run it in the browser the moment a file is
 * picked and the server runs the very same check again on what arrived.
 * (The server never trusts the browser's answer.)
 *
 * The limits are in rules.ts. The checks, in the order they are made:
 *   · no path that leaves the zip: "..", an absolute path, a drive letter;
 *   · no backslash paths, no control characters, no symlinks;
 *   · junk a Mac or Windows adds on its own is dropped, not refused
 *     (__MACOSX/, .DS_Store, ._name, Thumbs.db, desktop.ini): every zip made
 *     with Finder's "Compress" has it;
 *   · at most MAX_FILES files, MAX_UNPACKED_BYTES unpacked;
 *   · index.html at the top, or inside the one top-level folder (which is
 *     then stripped);
 *   · every name storable, every extension on the allow-list.
 *
 * Sizes in a zip's listing are whatever its author wrote. inflateEntry()
 * therefore counts the bytes as they come out and stops at the declared size,
 * so a file that claims 1 KB and unpacks to 4 GB is cut off at 1 KB.
 */
import type JSZip from 'jszip'
import {
  ALLOWED_EXTENSIONS, MAX_FILES, MAX_UNPACKED_BYTES, MAX_ZIP_BYTES, contentTypeFor, formatBytes, isSafeSegment,
} from './rules'

export interface ZipEntryInfo {
  /** The name exactly as the zip has it (before any tidying by the zip library). */
  name: string
  dir: boolean
  /** Unpacked size the zip declares for this entry. */
  size: number
  /** Unix mode bits when the zip was made on a Unix system, else null. */
  unixMode: number | null
}

export interface PlannedFile {
  /** The entry's name in the zip. */
  entry: string
  /** Where it goes inside the version: "index.html", "assets/logo.png". */
  path: string
  size: number
}

export type SitePlan =
  | { ok: true; files: PlannedFile[]; totalBytes: number; strippedFolder: string | null }
  | { ok: false; error: string }

const fail = (error: string): SitePlan => ({ ok: false, error })

const JUNK_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])
/** Files an operating system adds to a zip by itself. Dropped, never stored. */
function isJunk(parts: readonly string[]): boolean {
  const leaf = parts[parts.length - 1]
  return parts.includes('__MACOSX') || JUNK_NAMES.has(leaf.toLowerCase()) || leaf.startsWith('._')
}

const S_IFMT = 0o170000
const S_IFLNK = 0o120000

/** Up to three names, then how many more: enough to find them, short enough to read. */
function some(names: readonly string[]): string {
  const shown = names.slice(0, 3).map(n => `"${n}"`).join(', ')
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown
}

export function zipSizeProblem(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'The zip is empty.'
  if (bytes > MAX_ZIP_BYTES) return `The zip is ${formatBytes(bytes)}. The limit is ${formatBytes(MAX_ZIP_BYTES)}.`
  return null
}

export function planSite(entries: readonly ZipEntryInfo[]): SitePlan {
  const kept: { entry: string; parts: string[]; size: number }[] = []

  for (const e of entries) {
    const name = e.name
    if (/[\u0000-\u001f\u007f]/.test(name)) return fail('A file name in the zip has a hidden control character. Rename it and zip again.')
    if (name.includes('\\')) {
      return fail(`"${name}" uses a backslash path. Zip the folder again with your computer's own Compress / "Send to → Compressed folder".`)
    }
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
      return fail(`"${name}" is an absolute path. Zip the design folder itself and try again.`)
    }
    // "./index.html" is the same file as "index.html"; some zip tools write it that way.
    const parts = name.replace(/^(?:\.\/)+/, '').split('/').filter((p, i, all) => p !== '' || i < all.length - 1)
    if (parts.some(p => p === '..')) return fail(`"${name}" points outside the zip. Zip the design folder itself and try again.`)
    if (e.unixMode !== null && (e.unixMode & S_IFMT) === S_IFLNK) {
      return fail(`"${name}" is a shortcut (symlink), not a file. Replace it with the real file and zip again.`)
    }
    if (e.dir || !parts.length || parts.some(p => p === '' || p === '.')) {
      if (e.dir || name.endsWith('/')) continue
      return fail(`"${name}" is not a usable file path. Rename it and zip again.`)
    }
    if (isJunk(parts)) continue
    kept.push({ entry: name, parts, size: Math.max(0, Number(e.size) || 0) })
  }

  if (!kept.length) return fail('The zip has no files in it.')
  if (kept.length > MAX_FILES) return fail(`The zip has ${kept.length} files. A preview can hold ${MAX_FILES}.`)

  // index.html at the top, or inside the single top-level folder.
  let strippedFolder: string | null = null
  if (!kept.some(f => f.parts.length === 1 && f.parts[0].toLowerCase() === 'index.html')) {
    const tops = new Set(kept.map(f => (f.parts.length > 1 ? f.parts[0] : '')))
    const only = tops.size === 1 ? [...tops][0] : ''
    const inside = only && kept.some(f => f.parts.length === 2 && f.parts[1].toLowerCase() === 'index.html')
    if (!inside) return fail('No index.html at the top of the zip. Put index.html at the top, or inside one folder, and zip again.')
    strippedFolder = only
    for (const f of kept) f.parts.shift()
  }

  const badNames = kept.filter(f => !f.parts.every(isSafeSegment)).map(f => f.parts.join('/'))
  if (badNames.length) {
    return fail(`Rename ${some(badNames)}: use only letters, numbers, spaces and - _ . ( ) in file and folder names, then zip again.`)
  }
  const badTypes = kept.filter(f => !contentTypeFor(f.parts.join('/'))).map(f => f.parts.join('/'))
  if (badTypes.length) {
    return fail(`Not allowed in a preview: ${some(badTypes)}. Allowed file types: ${ALLOWED_EXTENSIONS.join(', ')}.`)
  }

  const files: PlannedFile[] = []
  const seen = new Set<string>()
  for (const f of kept) {
    // The entry page is always "index.html", however the zip spelled it.
    const path = f.parts.length === 1 && f.parts[0].toLowerCase() === 'index.html' ? 'index.html' : f.parts.join('/')
    if (seen.has(path)) return fail(`"${path}" is in the zip twice. Remove one and zip again.`)
    seen.add(path)
    files.push({ entry: f.entry, path, size: f.size })
  }

  const totalBytes = files.reduce((sum, f) => sum + f.size, 0)
  if (totalBytes > MAX_UNPACKED_BYTES) {
    return fail(`Unpacked, the design is ${formatBytes(totalBytes)}. The limit is ${formatBytes(MAX_UNPACKED_BYTES)}.`)
  }
  return { ok: true, files, totalBytes, strippedFolder }
}

// ── Reading a real zip ───────────────────────────────────────────────────────

type ZipObject = JSZip.JSZipObject & {
  /** Not in the library's types: the entry as the zip's own listing describes it. */
  _data?: { uncompressedSize?: number }
  /** In the library's documentation, missing from its types. */
  internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>
}

export const NOT_A_ZIP = 'That file is not a zip the app can open. Compress the design folder and upload the .zip.'

export type OpenedZip = { ok: true; zip: JSZip; entries: ZipEntryInfo[] } | { ok: false; error: string }

/** Open a zip and list what is in it. Nothing is unpacked yet. */
export async function openZip(data: ArrayBuffer | Uint8Array | Blob): Promise<OpenedZip> {
  const bytes = data instanceof Blob ? data.size : data.byteLength
  const tooBig = zipSizeProblem(bytes)
  if (tooBig) return { ok: false, error: tooBig }
  let zip: JSZip
  try {
    const { default: JSZipLib } = await import('jszip')
    zip = await JSZipLib.loadAsync(data, { createFolders: false })
  } catch (e) {
    const encrypted = e instanceof Error && /encrypt/i.test(e.message)
    return { ok: false, error: encrypted ? 'The zip is password protected. Zip it again without a password.' : NOT_A_ZIP }
  }
  const entries: ZipEntryInfo[] = []
  zip.forEach((_relative, file) => {
    const f = file as ZipObject
    entries.push({
      name: f.unsafeOriginalName ?? f.name,
      dir: f.dir,
      size: Number(f._data?.uncompressedSize ?? 0),
      unixMode: typeof f.unixPermissions === 'number' ? f.unixPermissions : null,
    })
  })
  return { ok: true, zip, entries }
}

/** The zip object for a planned file. Looked up by the library's own (tidied) name too. */
export function entryOf(zip: JSZip, entry: string): JSZip.JSZipObject | null {
  const direct = zip.file(entry)
  if (direct) return direct
  let found: JSZip.JSZipObject | null = null
  zip.forEach((_relative, file) => {
    if (!found && file.unsafeOriginalName === entry) found = file
  })
  return found
}

/**
 * Unpack one entry, refusing to produce more than `maxBytes`. The count is of
 * the bytes that actually come out, a chunk at a time, so memory use is
 * bounded whatever the zip claims.
 */
export function inflateEntry(file: JSZip.JSZipObject, maxBytes: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let total = 0
    let done = false
    const stream = (file as ZipObject).internalStream('uint8array')
    stream
      .on('data', (chunk: Uint8Array) => {
        if (done) return
        total += chunk.byteLength
        if (total > maxBytes) {
          done = true
          stream.pause()
          reject(new Error(`"${file.name}" unpacks to more than the zip says it holds.`))
          return
        }
        chunks.push(chunk)
      })
      .on('error', (e: Error) => { if (!done) { done = true; reject(e) } })
      .on('end', () => {
        if (done) return
        done = true
        const out = new Uint8Array(total)
        let at = 0
        for (const c of chunks) { out.set(c, at); at += c.byteLength }
        resolve(out)
      })
      .resume()
  })
}
