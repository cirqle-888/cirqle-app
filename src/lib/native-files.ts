/**
 * Files in the phone app (the Capacitor shell, Android and iOS).
 *
 * The app is the live site inside a WebView, and a WebView has no downloads,
 * no print dialog and no Web Share. So every way the site hands over a file
 * did nothing there:
 *   · <a download> / <a href="blob:…"> clicks: CSV exports, receipts, images;
 *   · jsPDF's save(): invoice, quotation, receipt and statement PDFs. It
 *     dispatches a click on a detached <a download>;
 *   · XLSX.writeFile: Excel exports, which click an <a download>;
 *   · window.open() of a blob:/data: URL, or of a blank tab that a file URL or
 *     a print document is written into;
 *   · navigator.share({ files }): "Share PDF", "Share receipt".
 *
 * installNativeFiles() catches all of them in one place, on native only, and
 * hands the file to the phone: written to the app's cache and offered in the
 * share sheet (save to Files or Drive, open in a PDF viewer, send on
 * WhatsApp). Print documents become PDFs (see native-print.ts). Web and
 * desktop never run any of this.
 *
 * A link that only SHOWS a stored file (a chat attachment, a reference
 * picture, a résumé) is a different case: the WebView sent it to the phone's
 * browser, so opening a picture meant leaving the app. Those open in the
 * app's own viewer instead (components/mobile/file-viewer.tsx).
 *
 * Pure helpers (safeFileName, dataUrlToBlob, planForLink, fileNameFromUrl,
 * fileNameFromDisposition) are exported for tests.
 */
import { capPlugin, isNative } from '@/lib/native'
import { fileLinkFor, viewFile } from '@/lib/mobile/file-links'

// ── Pure helpers ─────────────────────────────────────────────────────────────

const MIME_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'text/csv': 'csv',
  'text/html': 'html',
  'text/plain': 'txt',
  'application/json': 'json',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-excel': 'xls',
  'application/zip': 'zip',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
}

/** A name safe on any file system, ending in an extension that matches the type when it has none. */
export function safeFileName(name: string | null | undefined, mime: string): string {
  const last = (name ?? '').split(/[\\/]/).pop() ?? ''
  const base = last.replace(/[\u0000-\u001f<>:"|?*]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'download'
  if (/\.[a-z0-9]{2,5}$/i.test(base)) return base
  const ext = MIME_EXT[mime.split(';')[0].trim().toLowerCase()]
  return ext ? `${base}.${ext}` : base
}

/** The last path segment of a URL, decoded; '' when there is none. */
export function fileNameFromUrl(url: string): string {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() ?? ''
    return decodeURIComponent(seg)
  } catch { return '' }
}

/** The filename a Content-Disposition header names, or ''. */
export function fileNameFromDisposition(header: string | null): string {
  if (!header) return ''
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header)
  if (star) { try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')) } catch { /* fall through */ } }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header)
  return plain ? (plain[2] ?? plain[1]).trim() : ''
}

/** Decode a data: URL into a Blob; null when it is not one. */
export function dataUrlToBlob(url: string): Blob | null {
  const m = /^data:([^,]*?)(;base64)?,([\s\S]*)$/.exec(url)
  if (!m) return null
  const type = m[1] || 'text/plain'
  if (m[2]) {
    const bin = atob(m[3])
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new Blob([bytes], { type })
  }
  return new Blob([decodeURIComponent(m[3])], { type })
}

/** How the app reads the file behind a link, or null when the link is not a file to hand over. */
export type LinkPlan =
  | { kind: 'blob'; url: string }
  | { kind: 'data'; url: string }
  | { kind: 'fetch'; url: string; sameOrigin: boolean }
  | null

/**
 * Which links the app must handle itself. blob: and data: links always (the
 * WebView can open neither). A web address only when it is marked as a
 * download, or is one of the site's own /api/ routes opened in a new tab
 * (they answer with a file or a bare HTML document, not an app page).
 */
export function planForLink(href: string, o: { download: boolean; newTab: boolean; origin: string }): LinkPlan {
  if (!href) return null
  if (href.startsWith('blob:')) return { kind: 'blob', url: href }
  if (href.startsWith('data:')) return { kind: 'data', url: href }
  let u: URL
  try { u = new URL(href, o.origin) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const sameOrigin = u.origin === o.origin
  if (o.download || (sameOrigin && o.newTab && u.pathname.startsWith('/api/'))) return { kind: 'fetch', url: u.href, sameOrigin }
  return null
}

// ── Handing a file to the phone ─────────────────────────────────────────────

interface FilesystemPlugin {
  writeFile: (o: { path: string; data: string; directory?: string; recursive?: boolean }) => Promise<{ uri: string }>
}
interface SharePlugin {
  share: (o: { title?: string; text?: string; url?: string; files?: string[]; dialogTitle?: string }) => Promise<unknown>
}

const isCancel = (e: unknown) => /cancel/i.test(e instanceof Error ? e.message : String(e))

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
    r.onerror = () => reject(r.error ?? new Error('Could not read the file.'))
    r.readAsDataURL(blob)
  })
}

/** A short message at the bottom of the screen. The app's own toasts live inside React trees this code cannot reach. */
export function nativeNotice(text: string, ms = 3500): void {
  if (typeof document === 'undefined') return
  const el = document.createElement('div')
  el.setAttribute('role', 'status')
  el.textContent = text
  el.style.cssText = 'position:fixed;left:50%;bottom:calc(24px + env(safe-area-inset-bottom));transform:translateX(-50%);'
    + 'max-width:calc(100vw - 32px);padding:10px 14px;border-radius:12px;background:rgba(17,24,39,.94);color:#fff;'
    + 'font:500 13px/1.4 system-ui,sans-serif;z-index:2147483647;box-shadow:0 6px 24px rgba(0,0,0,.25);text-align:center'
  document.body.appendChild(el)
  setTimeout(() => el.remove(), ms)
}

const NO_FILES = 'This version of the app cannot save files. Update the Cirqle app, or open Cirqle in your browser.'

/** Write files to the app's cache and return their URIs; null when the app has no file access. */
async function writeToCache(files: { blob: Blob; name: string }[]): Promise<string[] | null> {
  const Filesystem = capPlugin<FilesystemPlugin>('Filesystem')
  if (!Filesystem?.writeFile) return null
  const uris: string[] = []
  for (const f of files) {
    const { uri } = await Filesystem.writeFile({
      path: `downloads/${f.name}`, data: await blobToBase64(f.blob), directory: 'CACHE', recursive: true,
    })
    uris.push(uri)
  }
  return uris
}

/**
 * Give the person a file on the phone: saved to the app's cache, then the
 * share sheet. An HTML document becomes a PDF first: a phone can open, print
 * or send a PDF, but not an .html file.
 */
export async function deliverFile(blob: Blob, name: string): Promise<boolean> {
  let file = blob
  let fileName = safeFileName(name, blob.type)
  if (/\.html?$/i.test(fileName)) {
    try {
      const { htmlToPdfBlob } = await import('./native-print')
      nativeNotice('Preparing PDF…', 2500)
      file = await htmlToPdfBlob(await blob.text())
      fileName = fileName.replace(/\.html?$/i, '.pdf')
    } catch { /* hand over the HTML as it is */ }
  }
  const Share = capPlugin<SharePlugin>('Share')
  try {
    const uris = Share?.share ? await writeToCache([{ blob: file, name: fileName }]) : null
    if (!uris || !Share?.share) { nativeNotice(NO_FILES, 5000); return false }
    try {
      await Share.share({ title: fileName, files: uris, dialogTitle: `Save or share ${fileName}` })
    } catch (e) { if (!isCancel(e)) throw e }
    return true
  } catch (e) {
    console.error('Could not hand the file to the phone', e)
    nativeNotice(`Could not save ${fileName}. Please try again.`, 5000)
    return false
  }
}

// ── Straight into the gallery ───────────────────────────────────────────────

interface GallerySaverPlugin {
  save: (o: { path: string; name: string; mimeType: string }) => Promise<{ uri: string }>
}

/** True for what a phone's gallery shows: pictures and videos. */
export function isGalleryType(mime: string | null | undefined): boolean {
  return /^(image|video)\//i.test(mime ?? '')
}

/**
 * Put a picture or video in the phone's gallery (the "Cirqle" album), the
 * file unchanged. False when this copy of the app cannot (an older build,
 * or the iPhone app): the caller then offers the share sheet as before.
 * Throws when the phone refused, with a message to show.
 */
export async function saveToGallery(blob: Blob, name: string): Promise<boolean> {
  const Gallery = capPlugin<GallerySaverPlugin>('GallerySaver')
  if (!Gallery?.save || !isGalleryType(blob.type)) return false
  const fileName = safeFileName(name, blob.type)
  const uris = await writeToCache([{ blob, name: fileName }])
  if (!uris) return false
  await Gallery.save({ path: uris[0], name: fileName, mimeType: blob.type })
  return true
}

// ── Intercepting the web's ways of handing over a file ──────────────────────

/** Blobs behind blob: URLs, kept so a file can be read after the page revokes its URL. */
const blobs = new Map<string, Blob>()
const KEEP_BLOBS = 40
const REVOKE_DELAY_MS = 60_000

async function readLink(plan: NonNullable<LinkPlan>): Promise<{ blob: Blob; name: string }> {
  if (plan.kind === 'blob') {
    const kept = blobs.get(plan.url)
    return { blob: kept ?? await (await fetch(plan.url)).blob(), name: '' }
  }
  if (plan.kind === 'data') {
    const blob = dataUrlToBlob(plan.url)
    if (!blob) throw new Error('Unreadable data link')
    return { blob, name: '' }
  }
  // 'same-origin': the session cookie goes to Cirqle's own routes but not on
  // to a storage host they redirect to, which would then refuse the read.
  const res = await fetch(plan.url, { credentials: 'same-origin' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const blob = await res.blob()
  // After a redirect, res.url is the stored file ("report.pdf"), not the route ("download").
  return { blob, name: fileNameFromDisposition(res.headers.get('content-disposition')) || fileNameFromUrl(res.url || plan.url) }
}

/**
 * Read the file behind a link and hand it over. A web address that cannot be
 * read here is opened the way it always was (a storage link goes to the
 * phone's browser), so nothing that worked before stops working.
 */
async function deliverLink(plan: NonNullable<LinkPlan>, suggested: string, openFallback: (url: string) => void): Promise<void> {
  try {
    const { blob, name } = await readLink(plan)
    await deliverFile(blob, suggested || name || 'download')
  } catch (e) {
    if (plan.kind === 'fetch') { openFallback(plan.url); return }
    console.error('Could not open the file', e)
    nativeNotice('Could not open this file. Please try again.', 5000)
  }
}

function anchorPlan(a: HTMLAnchorElement): LinkPlan {
  return planForLink(a.getAttribute('href') ? a.href : '', {
    download: a.hasAttribute('download'),
    newTab: (a.getAttribute('target') ?? '') === '_blank',
    origin: location.origin,
  })
}

/**
 * A stand-in for the window window.open('') returns on a desktop browser. The
 * site uses that window in two ways: it writes a print document into it, or
 * it sets location.href to a file it has just signed. Either is caught here.
 */
function blankWindow(o: { onHtml: (html: string) => void; onUrl: (url: string) => void }): Window {
  let html = ''
  let done = false
  const finish = () => {
    if (done) return
    done = true
    if (html.trim()) o.onHtml(html)
  }
  const location = {
    get href() { return 'about:blank' },
    set href(url: string) { if (!done) { done = true; o.onUrl(url) } },
    assign(url: string) { this.href = url },
    replace(url: string) { this.href = url },
  }
  const doc = {
    write: (...parts: string[]) => { html += parts.join('') },
    writeln: (...parts: string[]) => { html += `${parts.join('')}\n` },
    open: () => { html = '' },
    close: () => { setTimeout(finish, 0) },
    title: '',
    readyState: 'complete',
  }
  const win = {
    document: doc,
    location,
    closed: false,
    opener: null as unknown,
    focus() {}, blur() {}, moveTo() {}, resizeTo() {},
    print: () => finish(),
    close() { win.closed = true },
    addEventListener() {}, removeEventListener() {},
  }
  return win as unknown as Window
}

let installed = false
/** The WebView's own window.open, kept from before it is replaced below. */
let browserOpen: ((url: string) => void) | null = null

/**
 * Open an address in the phone's browser, on purpose. The one way out of the
 * app's own viewer, for a file it could not read.
 */
export function openInBrowser(url: string): void {
  if (browserOpen) browserOpen(url)
  else window.open(url, '_blank', 'noopener')
}

/** Show the stored file behind a link in the app's viewer. False when it is not one. */
function viewLink(href: string, a?: HTMLAnchorElement): boolean {
  const link = fileLinkFor(href, {
    origin: location.origin,
    name: a?.dataset.fileName || a?.getAttribute('download'),
    mime: a?.dataset.fileType,
  })
  return !!link && viewFile(link)
}

/** Install once, native only. Safe to call more than once. */
export function installNativeFiles(): void {
  if (installed || typeof window === 'undefined' || !isNative()) return
  installed = true

  // Keep each blob so its file can still be read after the page revokes the URL.
  const createUrl = URL.createObjectURL.bind(URL)
  const revokeUrl = URL.revokeObjectURL.bind(URL)
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    const url = createUrl(obj)
    if (obj instanceof Blob) {
      blobs.set(url, obj)
      if (blobs.size > KEEP_BLOBS) blobs.delete(blobs.keys().next().value as string)
    }
    return url
  }
  URL.revokeObjectURL = (url: string) => {
    setTimeout(() => { blobs.delete(url); revokeUrl(url) }, REVOKE_DELAY_MS)
  }

  const nativeOpen = window.open.bind(window)
  const openOutside = (url: string) => { nativeOpen(url, '_blank') }
  browserOpen = openOutside

  const handleAnchor = (a: HTMLAnchorElement): boolean => {
    const plan = anchorPlan(a)
    if (!plan) return false
    void deliverLink(plan, a.getAttribute('download') ?? '', openOutside)
    return true
  }

  // a.click(): XLSX.writeFile and the app's own CSV / receipt / image exports.
  const proto = HTMLAnchorElement.prototype
  const click = proto.click
  proto.click = function (this: HTMLAnchorElement) {
    if (!handleAnchor(this)) click.call(this)
  }
  // a.dispatchEvent(new MouseEvent('click')): jsPDF's save().
  const dispatch = EventTarget.prototype.dispatchEvent
  proto.dispatchEvent = function (this: HTMLAnchorElement, ev: Event) {
    if (ev.type === 'click' && handleAnchor(this)) return false
    return dispatch.call(this, ev)
  }
  // A tap on a real link. Bubble phase, so a handler that already took the
  // click (and prevented its default) keeps it.
  document.addEventListener('click', ev => {
    if (ev.defaultPrevented || ev.button !== 0) return
    const a = (ev.target as Element | null)?.closest?.('a')
    if (!(a instanceof HTMLAnchorElement)) return
    if (handleAnchor(a)) { ev.preventDefault(); return }
    // A link that shows a stored file: the app's viewer, not the phone's browser.
    if (a.getAttribute('href') && !a.hasAttribute('data-open-outside') && viewLink(a.href, a)) ev.preventDefault()
  })

  // window.open: a blob:/data: URL is a file; a blank tab is a print document or a file URL to come.
  window.open = ((url?: string | URL, target?: string, features?: string) => {
    const href = url == null ? '' : String(url)
    if (href.startsWith('blob:') || href.startsWith('data:')) {
      const plan = planForLink(href, { download: true, newTab: true, origin: location.origin })
      if (plan) void deliverLink(plan, '', openOutside)
      return null
    }
    if (href === '' || href === 'about:blank') {
      return blankWindow({
        onHtml: html => { void import('./native-print').then(m => m.printHtml(html)) },
        onUrl: next => {
          const plan = planForLink(next, { download: true, newTab: true, origin: location.origin })
          if (plan) void deliverLink(plan, '', openOutside)
          else if (!viewLink(next)) openOutside(next)
        },
      })
    }
    if (viewLink(href)) return null
    return nativeOpen(url, target, features)
  }) as typeof window.open

  // navigator.share: the WebView has none, so "Share PDF" and "Share receipt" failed.
  const nav = navigator as Navigator & {
    share?: (d: ShareData) => Promise<void>
    canShare?: (d?: ShareData) => boolean
  }
  nav.canShare = () => !!capPlugin<SharePlugin>('Share')?.share
  nav.share = async (d: ShareData) => {
    const Share = capPlugin<SharePlugin>('Share')
    if (!Share?.share) throw new DOMException('Sharing is not available in this version of the app.', 'NotAllowedError')
    const files = d.files?.length
      ? await writeToCache(d.files.map(f => ({ blob: f, name: safeFileName(f.name, f.type) })))
      : undefined
    if (d.files?.length && !files) throw new DOMException(NO_FILES, 'NotAllowedError')
    try {
      await Share.share({ title: d.title, text: d.text, url: d.url, files: files ?? undefined, dialogTitle: d.title || 'Share' })
    } catch (e) {
      throw isCancel(e) ? new DOMException('Share canceled', 'AbortError') : e
    }
  }

  // window.print: the WebView has no print dialog; the page becomes a PDF instead.
  window.print = () => { void import('./native-print').then(m => m.printCurrentPage()) }
}
