import { isNetworkError } from '@/lib/errors/network'

/**
 * Send again, quietly, when the request never reached the server.
 *
 * A phone coming back from the pocket, or moving from Wi-Fi to mobile data,
 * fails the first request it makes; a second one a moment later goes through.
 * Only safe for a call the server treats as "the same message" when it sees it
 * twice — a chat send that carries its own id (see sendMessage's clientId).
 *
 * An answer from the server, good or bad, is returned as it is: only a
 * request that failed to arrive is tried again.
 */
export async function sendWithRetry<T>(
  call: () => Promise<T>,
  opts: { waits?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const waits = opts.waits ?? RETRY_WAITS_MS
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  for (let attempt = 0; ; attempt++) {
    try {
      return await call()
    } catch (error) {
      if (!isNetworkError(error) || attempt >= waits.length) throw error
      await sleep(waits[attempt])
    }
  }
}

/** Two more tries: after a short pause, then a longer one. */
export const RETRY_WAITS_MS: readonly number[] = [700, 2200]
