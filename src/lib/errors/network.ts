/**
 * "The request never reached the server": the phone dropped its connection,
 * switched between Wi-Fi and mobile data, or the app came back from the
 * background before the network was up. Each browser words it differently.
 *
 * In React 19 an error thrown inside an async transition goes to the error
 * boundary, so one failed server call (marking a chat read as the app wakes)
 * replaced the whole page with "Something went wrong". These are not bugs:
 * `guarded` lets them pass quietly with a small notice, and the error screen
 * reconnects instead of alarming anyone.
 */
const NETWORK_PATTERNS: RegExp[] = [
  /^Load failed$/i,                                   // Safari / iOS
  /Failed to fetch/i,                                 // Chrome, Electron
  /NetworkError when attempting to fetch resource/i,  // Firefox
  /network connection was lost/i,                     // Safari
  /Internet connection appears to be offline/i,       // Safari
  /^fetch failed$/i,                                  // Node / undici
  /^Network request failed$/i,
  /ERR_NETWORK|ERR_INTERNET_DISCONNECTED/i,
]

export function isNetworkError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { name?: unknown; message?: unknown }
  const message = typeof e.message === 'string' ? e.message.trim() : ''
  if (!message) return false
  return NETWORK_PATTERNS.some(re => re.test(message))
}

/** Fired (on window) when a guarded action failed for lack of a connection. */
export const OFFLINE_ACTION_EVENT = 'cirqle:offline-action'

/**
 * Wrap the async body of a startTransition: a network failure is swallowed
 * and announced with OFFLINE_ACTION_EVENT; anything else is thrown on as
 * before (a real bug still reaches the error screen and its report).
 */
export function guarded(fn: () => Promise<void>): () => Promise<void> {
  return async () => {
    try {
      await fn()
    } catch (error) {
      if (!isNetworkError(error)) throw error
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(OFFLINE_ACTION_EVENT))
    }
  }
}
