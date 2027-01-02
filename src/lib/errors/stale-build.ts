/**
 * "This tab is running an older build than the server."
 *
 * Cirqle deploys several times a day and the desktop app keeps tabs open for
 * hours. After a deploy, an old tab still holds the previous build's server
 * action ids and lazy-chunk file names. Its next background call (presence
 * heartbeat, chat polling) or lazy load (a chart) then fails, and with no
 * error boundary Next showed its bare "This page couldn't load" screen.
 *
 * These errors mean "reload to pick up the new build", not "something is
 * broken" — the error boundary reloads once instead of showing an error.
 */
const STALE_PATTERNS: RegExp[] = [
  /Server Action .* was not found on the server/i, // UnrecognizedActionError
  /failed-to-find-server-action/i,
  /ChunkLoadError/i,
  /Loading (CSS )?chunk [\w-]+ failed/i,            // webpack
  /Failed to load chunk/i,                           // Turbopack
  /Failed to fetch dynamically imported module/i,    // Chrome / Electron
  /Importing a module script failed/i,               // Safari
  /error loading dynamically imported module/i,      // Firefox
]

export function isStaleBuildError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { name?: unknown; message?: unknown }
  const text = `${typeof e.name === 'string' ? e.name : ''} ${typeof e.message === 'string' ? e.message : ''}`
  return STALE_PATTERNS.some(re => re.test(text))
}

/**
 * What to tell someone when a server call was rejected outright (it never came
 * back with an answer): this tab is from before an update, or the network
 * dropped. Either way nothing was saved and what they typed is still there.
 */
export function unreachableMessage(error: unknown): string {
  return isStaleBuildError(error)
    ? 'This page was updated while it was open. Copy your text, reload the page and send it again.'
    : 'Could not reach Cirqle. Check your connection and try again. Your text is still here.'
}

/** sessionStorage key: when this tab last auto-reloaded for a stale build. */
export const STALE_RELOAD_KEY = 'cirqle:stale-build-reload'

/**
 * Reload at most once a minute, so a genuinely broken deploy (where reloading
 * cannot help) shows the error screen instead of reloading forever.
 */
export function shouldAutoReload(lastReloadAt: number | null, now: number): boolean {
  return lastReloadAt == null || now - lastReloadAt > 60_000
}

/**
 * Reload this tab to pick up the new build, unless it already did so within
 * the last minute. True when a reload is on its way.
 *
 * For work that is kept on the device (the chat outbox): it waits there,
 * and the reloaded page sends it with the new build. A short pause first
 * lets the device finish writing it down.
 */
export function reloadForNewBuild(delayMs = 600): boolean {
  if (typeof window === 'undefined') return false
  let last: number | null = null
  try { const v = sessionStorage.getItem(STALE_RELOAD_KEY); last = v ? Number(v) : null } catch { /* treat as never */ }
  if (!shouldAutoReload(last, Date.now())) return false
  try { sessionStorage.setItem(STALE_RELOAD_KEY, String(Date.now())) } catch { /* reload anyway */ }
  setTimeout(() => window.location.reload(), delayMs)
  return true
}
