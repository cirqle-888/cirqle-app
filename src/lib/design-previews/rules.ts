/**
 * Design previews — the rules, with no database and no server-only import, so
 * the dashboard, the public viewer, the file route and the tests share one copy.
 *
 * A design preview is a zip of static files a client opens through a no-login
 * link. The files are UNTRUSTED (anyone on staff can upload any HTML and
 * JavaScript) and are served from the app's own address, so two things here
 * are security rules, not conveniences:
 *
 *   SITE_HEADERS   go on every response of /preview/<token>/site/…, errors
 *                  included. `sandbox` without allow-same-origin gives the
 *                  design an opaque origin: it cannot read the app's cookies,
 *                  storage or pages, however it is opened.
 *   sitePath()     turns a URL into a path inside one version, or null. It is
 *                  the only way a request reaches a storage key.
 */

import { commentLayerSource } from './frame-script'

export const PREVIEW_BUCKET = 'design-previews'

export const PREVIEW_KINDS = ['website', 'app'] as const
export type PreviewKind = (typeof PREVIEW_KINDS)[number]

export const PREVIEW_DEVICES = ['desktop', 'tablet', 'mobile'] as const
export type PreviewDevice = (typeof PREVIEW_DEVICES)[number]

export const PREVIEW_STATUSES = ['draft', 'shared', 'approved', 'changes_requested'] as const
export type PreviewStatus = (typeof PREVIEW_STATUSES)[number]

export const PREVIEW_DECISIONS = ['approved', 'changes_requested'] as const
export type PreviewDecision = (typeof PREVIEW_DECISIONS)[number]

export const STATUS_LABEL: Record<PreviewStatus, string> = {
  draft: 'Draft',
  shared: 'Waiting for client',
  approved: 'Approved',
  changes_requested: 'Changes requested',
}

export const DECISION_LABEL: Record<PreviewDecision, string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
}

/** Width of the frame the viewer draws for each device. Desktop fills the window. */
export const DEVICE_WIDTH: Record<PreviewDevice, number | null> = { desktop: null, tablet: 820, mobile: 390 }

/** An app is looked at on a phone first; a website on a desktop. */
export const defaultDeviceFor = (kind: PreviewKind): PreviewDevice => (kind === 'app' ? 'mobile' : 'desktop')

// ── Upload limits ────────────────────────────────────────────────────────────

export const MAX_ZIP_BYTES = 30 * 1024 * 1024
export const MAX_UNPACKED_BYTES = 80 * 1024 * 1024
export const MAX_FILES = 400
export const TITLE_MAX = 160

/** Everything a static design is made of. Anything else in a zip is refused. */
export const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp4: 'video/mp4',
  webm: 'video/webm',
}
export const ALLOWED_EXTENSIONS = Object.keys(CONTENT_TYPES)

/** Lower-case extension of a path's last segment, or '' when it has none. */
export function extensionOf(path: string): string {
  const leaf = path.slice(path.lastIndexOf('/') + 1)
  const dot = leaf.lastIndexOf('.')
  return dot > 0 ? leaf.slice(dot + 1).toLowerCase() : ''
}

export const contentTypeFor = (path: string): string | null => CONTENT_TYPES[extensionOf(path)] ?? null

/**
 * One folder or file name the app will store and serve. Letters, digits and a
 * few marks that are safe in a storage key and in a URL. No slash, backslash,
 * percent sign or control character can pass, and neither can "." or "..".
 */
const SAFE_SEGMENT = /^[A-Za-z0-9_ .\-()@+,=&'!]+$/
export const isSafeSegment = (segment: string): boolean =>
  segment.length <= 180 && SAFE_SEGMENT.test(segment) && segment !== '.' && segment !== '..'

const MAX_PATH = 512

// ── What a client may type ───────────────────────────────────────────────────

export const NAME_MAX = 120
export const NOTE_MAX = 2000
/** Shortest note that says anything. Also a constraint on the table. */
export const NOTE_MIN = 3

// ── The link ─────────────────────────────────────────────────────────────────

/**
 * A link's token is the last part of its address, and the only credential a
 * client has. Two shapes are good:
 *
 *   elara-website-design-4kq7m2x9vtpd8hbnw3zr   words from the design's title, then
 *                                               20 random characters (96 bits)
 *   64 hex characters                           links made before the readable shape
 *
 * The words are there for the person who receives the link: an address that
 * names their own design reads as something meant for them, where sixty-four
 * random characters read as something to be wary of. The words are not a
 * secret (they are the title) and add nothing to the security of the link;
 * the random part alone is what cannot be guessed.
 *
 * The random part is drawn from digits and consonants only, with nothing that
 * looks like something else (no 0, 1 or l), so it cannot spell a word by
 * accident and can be read out over a phone call.
 */
export const LINK_CODE_ALPHABET = '23456789bcdfghjkmnpqrstvwxyz'
export const LINK_CODE_LENGTH = 20
/** The longest the words may be. */
export const LINK_SLUG_MAX = 36
const LINK_SLUG_FALLBACK = 'design'

/**
 * The words of a link, from the design's title: lower-case letters and digits,
 * joined with single hyphens, at most LINK_SLUG_MAX long and cut between words
 * where it can be. A title with nothing to keep (one written in Malayalam or
 * Arabic, say) gives "design".
 */
export function linkSlug(title: string): string {
  const words = String(title ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean)
  let slug = ''
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word
    if (next.length > LINK_SLUG_MAX) break
    slug = next
  }
  // The first word alone was too long: keep its start.
  if (!slug && words.length) slug = words[0].slice(0, LINK_SLUG_MAX)
  return slug || LINK_SLUG_FALLBACK
}

const TOKEN_SHAPES = '[a-f0-9]{64}'
  + `|(?=[a-z0-9-]{${LINK_CODE_LENGTH + 2},${LINK_SLUG_MAX + 1 + LINK_CODE_LENGTH}}(?:/|$))`
  + `[a-z0-9]+(?:-[a-z0-9]+)*-[${LINK_CODE_ALPHABET}]{${LINK_CODE_LENGTH}}`

/** Whether a string can be a link token at all. Checked before any database read. */
export const TOKEN_RE = new RegExp(`^(?:${TOKEN_SHAPES})$`)

/** A request for one of a design's own files: /preview/<token>/site/… */
export const PREVIEW_FILE_PATH_RE = new RegExp(`^/preview/(?:${TOKEN_SHAPES})/site(?:/|$)`)

export type LinkState = 'live' | 'revoked' | 'expired'

/** Whether a preview's link may be used at `now`. No expiry date means it does not expire. */
export function linkState(link: { revoked_at: string | null; expires_at: string | null }, now: number = Date.now()): LinkState {
  if (link.revoked_at) return 'revoked'
  if (link.expires_at) {
    const at = Date.parse(link.expires_at)
    // A date that cannot be read is treated as passed: the link fails closed.
    if (!Number.isFinite(at) || at <= now) return 'expired'
  }
  return 'live'
}

/** "2026-12-31" (a day in India) → the last instant of that day, for expires_at. Null when not a real day. */
export function expiryFromDay(day: string | null | undefined): string | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const at = Date.parse(`${day}T23:59:59.999+05:30`)
  return Number.isFinite(at) ? new Date(at).toISOString() : null
}

export const viewerPath = (token: string) => `/preview/${token}`
/** Where a version's files are served. Relative URLs inside the design resolve against this. */
export const siteBase = (token: string) => `/preview/${token}/site/`
export const siteEntry = (token: string) => `${siteBase(token)}index.html`

/** Where version `n` of a preview lives in the bucket. */
export const versionPrefix = (previewId: string, version: number) => `${previewId}/v${version}`

// ── Which store holds a version ──────────────────────────────────────────────

/**
 * A version's files are kept in one of two places, and its row says which in
 * storage_prefix:
 *
 *   "<preview id>/v<n>"                              Supabase storage, the private bucket
 *   "r2:design-previews/<preview id>/v<n>-<random>"  Cloudflare R2
 *
 * R2 is used once it has been set up (lib/r2), because Supabase's free plan
 * shares 1 GB between everything the app stores and one design can be 80 MB.
 * The "r2:" mark is the same one chat attachments use. Versions stored before
 * R2 was set up stay where they are and keep working.
 *
 * In R2 every upload attempt gets a folder of its own (the random part). This
 * app cannot list an R2 folder to empty it, so a folder is never reused: what
 * a failed attempt left behind can then never be served as part of a later one.
 */
export type PreviewStore = 'supabase' | 'r2'

export interface SiteLocation {
  store: PreviewStore
  /** The folder, inside that store, that holds the version's files. */
  prefix: string
}

const R2_MARK = 'r2:'
/** Everything this feature keeps in R2 is under this folder. The bucket is shared with chat files, whose keys start with a conversation's id. */
export const R2_PREVIEW_FOLDER = 'design-previews'
const ATTEMPT_RE = /^[a-f0-9]{16}$/

/** The random part of an R2 folder's name. */
export const newAttemptId = (): string => crypto.randomUUID().replace(/-/g, '').slice(0, 16)

/** Where a new version's files will go. `attempt` (newAttemptId) only matters for R2. */
export function siteLocation(store: PreviewStore, previewId: string, version: number, attempt: string): SiteLocation {
  return store === 'r2'
    ? { store, prefix: `${R2_PREVIEW_FOLDER}/${versionPrefix(previewId, version)}-${attempt}` }
    : { store, prefix: versionPrefix(previewId, version) }
}

/** What to write in the version's storage_prefix. */
export const storagePrefixOf = (at: SiteLocation): string => (at.store === 'r2' ? `${R2_MARK}${at.prefix}` : at.prefix)

/**
 * Read a version's storage_prefix back. Null unless it is exactly one of the
 * two shapes above, for this preview and this version: the value picks which
 * store to read and nothing else, so a row that says anything unexpected
 * serves nothing.
 */
export function parseStoragePrefix(value: unknown, previewId: string, version: number): SiteLocation | null {
  if (typeof value !== 'string') return null
  if (value === versionPrefix(previewId, version)) return { store: 'supabase', prefix: value }
  const start = `${R2_MARK}${R2_PREVIEW_FOLDER}/${versionPrefix(previewId, version)}-`
  if (value.startsWith(start) && ATTEMPT_RE.test(value.slice(start.length))) {
    return { store: 'r2', prefix: value.slice(R2_MARK.length) }
  }
  return null
}

// ── From a URL to a file ─────────────────────────────────────────────────────

export type SitePath =
  /** A file a version can hold. */
  | { kind: 'file'; path: string }
  /** No file can have this name (no allowed extension): perhaps a folder, served by its index.html. */
  | { kind: 'folder'; path: string }

/**
 * The path inside a version that a request's segments name, or null when they
 * can name nothing: an unsafe segment, a "." or "..", an encoding that does not
 * decode, or a path too long to be real.
 *
 * Segments are decoded here as well as by the router. A stored name never
 * holds "%", so decoding twice changes nothing honest and turns a doubly
 * encoded "%252e%252e" into the ".." it was hiding.
 */
export function sitePath(segments: readonly string[]): SitePath | null {
  if (!segments.length) return null
  const parts: string[] = []
  for (const raw of segments) {
    let segment = raw
    for (let i = 0; i < 2; i++) {
      try { segment = decodeURIComponent(segment) } catch { return null }
    }
    if (!isSafeSegment(segment)) return null
    parts.push(segment)
  }
  const path = parts.join('/')
  if (path.length > MAX_PATH) return null
  return contentTypeFor(path) ? { kind: 'file', path } : { kind: 'folder', path }
}

// ── What every response of the file route carries ────────────────────────────

/**
 * `sandbox` with no allow-same-origin: the document gets an opaque origin, so
 * its scripts cannot read the app's cookies or storage, call the app's API as
 * the signed-in person, or reach into a page that frames it. This holds when
 * the file is opened directly in a tab too, which an <iframe sandbox>
 * attribute alone would not cover.
 *
 * frame-ancestors 'self': only the app's own viewer may frame a design.
 */
export const SITE_CSP = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'"

/** The same list the viewer's <iframe sandbox> uses. */
export const SITE_SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox'

export const SITE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': SITE_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  // The address holds the link's token; nothing the design links to may learn it.
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'private, no-store',
  // A sandboxed document is a different origin from its own files, and a
  // browser asks for fonts, module scripts and fetch() with CORS. Without this
  // they are refused. Nothing is exposed by it: the route never reads a cookie,
  // and whoever holds the address can already read the file.
  'Access-Control-Allow-Origin': '*',
}

// ── The script added to each HTML page ───────────────────────────────────────

/**
 * Runs first in every page of a design. Two jobs:
 *
 * 1. Links. A link to another site (wa.me, instagram.com, a mailto:) opens in
 *    a new tab instead of trying to load inside the frame, where most sites
 *    refuse to appear. In-page "#" links and links between the design's own
 *    pages are left exactly as written. A link to "/about" (written for a site
 *    at the top of its domain) is pointed back inside the design, so it cannot
 *    load one of the app's own pages in the frame.
 *
 * 2. Storage. In a sandboxed document, touching localStorage, sessionStorage
 *    or document.cookie throws, and a design that remembers a theme or a cart
 *    would stop at its first line. They are replaced with in-memory stand-ins
 *    that last for the page.
 */
export function previewScript(base: string): string {
  return `<script data-cirqle-preview>(function(){var B=${JSON.stringify(base)};`
    + `function M(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}`
    + `['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:M(),configurable:true})}catch(x){}}});`
    + `try{document.cookie}catch(e){try{Object.defineProperty(document,'cookie',{get:function(){return''},set:function(){},configurable:true})}catch(x){}}`
    + `addEventListener('click',function(e){var t=e.target,a=t&&t.closest?t.closest('a'):null;if(!a)return;`
    + `var h=a.getAttribute('href')||a.getAttribute('xlink:href');if(!h||h.charAt(0)==='#')return;`
    + `var u;try{u=new URL(h,document.baseURI)}catch(x){return}`
    + `if(u.protocol==='javascript:')return;`
    + `if((u.protocol==='http:'||u.protocol==='https:')&&u.host===location.host){`
    + `if(u.pathname.indexOf(B)!==0)a.setAttribute('href',B+u.pathname.replace(/^\\/+/,'')+u.search+u.hash);return}`
    + `a.setAttribute('target','_blank');a.setAttribute('rel','noopener noreferrer')},true)})()</script>`
}

/**
 * The comment layer (frame-script.ts): lets the viewer place and draw comment
 * pins on the design. A script element of its own, so a fault in one of the
 * two cannot take the other with it, and placed FIRST: while a comment is
 * being placed its click handler has to run before the link handler above.
 */
export const commentScript = (base: string): string => `<script data-cirqle-comments>${commentLayerSource(base)}</script>`

/** Everything added to a page of a design, in the order it must run. */
export const pageScripts = (base: string): string => commentScript(base) + previewScript(base)

/**
 * Put the preview scripts at the very start of <head>, so they are in place
 * before any script of the design runs. A page with no <head> gets it at the
 * top (after a doctype / <html>, so the page still parses in standards mode).
 */
export function injectPreviewScript(html: string, base: string): string {
  const script = pageScripts(base)
  const head = /<head(?:\s[^>]*)?>/i.exec(html)
  if (head) {
    const at = head.index + head[0].length
    return html.slice(0, at) + script + html.slice(at)
  }
  const closing = /<\/head\s*>/i.exec(html)
  if (closing) return html.slice(0, closing.index) + script + html.slice(closing.index)
  const start = /^\s*(?:<!doctype[^>]*>\s*)?(?:<html(?:\s[^>]*)?>)?/i.exec(html)
  const at = start ? start[0].length : 0
  return html.slice(0, at) + script + html.slice(at)
}

// ── Small things the screens share ───────────────────────────────────────────

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

/** The only place an uploaded zip may wait before it is unpacked. */
export const uploadFolder = (previewId: string) => `_uploads/${previewId}`
/** "_uploads/<preview id>/<uuid>.zip", or null for any other shape. */
export function parseUploadPath(path: unknown, previewId: string): { folder: string; name: string } | null {
  if (typeof path !== 'string') return null
  const parts = path.split('/')
  if (parts.length !== 3 || parts[0] !== '_uploads' || parts[1] !== previewId) return null
  const m = /^([0-9a-f-]{36})\.zip$/i.exec(parts[2])
  if (!m || !isUuid(m[1])) return null
  return { folder: `${parts[0]}/${parts[1]}`, name: parts[2] }
}
