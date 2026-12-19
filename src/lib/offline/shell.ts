/**
 * Opening with no connection: the page's side.
 *
 * The service worker (public/push-sw.js, "Opening with no connection") keeps
 * the app's own files and the last Chat page on the device, so the installed
 * apps and the browser can open Chat with no connection. This module puts the
 * worker in place, tells it which files the page is using, and has it forget
 * the kept page when it must not be shown again (sign out, an admin viewing
 * as someone else).
 *
 * Every function is safe to call anywhere and never throws. Where there is no
 * service worker (the server, an iPhone app's webview, a private window) they
 * do nothing.
 */

export const SHELL_PATH = '/dashboard/chat'
const WORKER = '/push-sw.js'

/** The app's own files among these addresses: same site, under /_next/static/. No repeats. */
export function appFilesAmong(addresses: readonly (string | null | undefined)[], origin: string): string[] {
  const out = new Set<string>()
  for (const raw of addresses) {
    if (!raw) continue
    try {
      const u = new URL(raw, origin)
      if (u.origin === origin && u.pathname.startsWith('/_next/static/')) out.add(u.origin + u.pathname + u.search)
    } catch { /* not an address */ }
  }
  return [...out]
}

/** Every app file this page has loaded: what the document names, and what it fetched since. */
function filesInUse(): string[] {
  const named: (string | null)[] = []
  try {
    document.querySelectorAll('script[src]').forEach(el => named.push(el.getAttribute('src')))
    document.querySelectorAll('link[href]').forEach(el => {
      const rel = (el.getAttribute('rel') ?? '').toLowerCase()
      if (rel === 'stylesheet' || rel === 'preload' || rel === 'modulepreload') named.push(el.getAttribute('href'))
    })
    for (const entry of performance.getEntriesByType('resource')) named.push(entry.name)
  } catch { /* an old webview: what was found so far is enough */ }
  return appFilesAmong(named, window.location.origin)
}

function supported(): boolean {
  return typeof window !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator
    // A development server's files change under the same names.
    && process.env.NODE_ENV === 'production'
}

async function worker(): Promise<ServiceWorker | null> {
  await navigator.serviceWorker.register(WORKER)
  const reg = await navigator.serviceWorker.ready
  return reg.active
}

/**
 * Keep this page's files (and, on Chat, the page) for opening offline.
 * `keep: false` removes the kept page instead: what is on screen is not this
 * person's own (an admin's "View as").
 */
export async function keepOfflineShell(opts: { keep: boolean }): Promise<void> {
  if (!supported()) return
  try {
    const sw = await worker()
    if (!sw) return
    if (!opts.keep) { sw.postMessage({ type: 'cirqle:shell-clear' }); return }
    void askPersistentStorage()
    sw.postMessage({
      type: 'cirqle:shell-warm',
      urls: filesInUse(),
      onChat: window.location.pathname === SHELL_PATH,
    })
  } catch { /* blocked or unsupported: the app works as before, online only */ }
}

/** Where chat files are served from (push-sw.js keeps a copy of each under this path). */
const MEDIA_PATH = '/storage/v1/object/sign/chat-attachments/'
/** The most files one warm-up asks for. */
export const MEDIA_WARM_MAX = 30

/**
 * The chat files among these addresses that the worker would keep: signed
 * links to the chat bucket, never a "save" link. No repeats, at most MEDIA_WARM_MAX.
 */
export function chatMediaAmong(addresses: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>()
  for (const raw of addresses) {
    if (!raw || out.size >= MEDIA_WARM_MAX) continue
    try {
      const u = new URL(raw)
      if (u.protocol !== 'https:' || !u.hostname.endsWith('.supabase.co')) continue
      if (!u.pathname.startsWith(MEDIA_PATH) || u.searchParams.has('download')) continue
      out.add(u.href)
    } catch { /* not an address */ }
  }
  return [...out]
}

/**
 * Keep these chat files (voice notes not played yet) on the device ahead of
 * time, so they play with no connection. The worker skips any already kept,
 * too large, or not a sound or picture.
 */
export async function keepChatMedia(addresses: readonly (string | null | undefined)[]): Promise<void> {
  if (!supported()) return
  const urls = chatMediaAmong(addresses)
  if (!urls.length) return
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
  if (saveData) return
  try {
    const sw = await worker()
    sw?.postMessage({ type: 'cirqle:media-warm', urls })
  } catch { /* the file is fetched when it is played, as before */ }
}

/**
 * Ask the browser to keep this site's storage (the chats, the outbox, the
 * kept files) even when the disk runs low. Once is enough; a refusal changes
 * nothing.
 */
export async function askPersistentStorage(): Promise<void> {
  try {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined
    if (!storage?.persist || !storage.persisted) return
    if (await storage.persisted()) return
    await storage.persist()
  } catch { /* not offered here */ }
}

/** Sign out: the next person on this device must not be shown the last one's Chat page, pictures or voice notes. */
export async function forgetOfflineShell(): Promise<void> {
  if (typeof caches === 'undefined') return
  try { await caches.delete('cirqle-shell-page-v1') } catch { /* nothing kept */ }
  // The chat pictures and voice notes kept for offline (push-sw.js) go too.
  try { await caches.delete('cirqle-chat-media-v1') } catch { /* nothing kept */ }
}
