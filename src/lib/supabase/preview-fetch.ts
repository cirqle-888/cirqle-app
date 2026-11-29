/**
 * "View as" is read-only in the browser too.
 *
 * Many screens change data straight from the browser, with the signed-in
 * ADMIN's own session, so no server guard ever sees those writes. Every browser
 * client sends its requests through here (see client.ts), and during a preview a
 * change to a table or a stored file is refused before it leaves the page.
 * Reads, signing in and out, and live updates are left alone.
 */
import { PREVIEW_READ_ONLY } from '@/lib/permissions/preview'

/** Sent on window for each refused write. The view-as banner shows the message,
 *  because many screens do not look at the error a write comes back with. */
export const PREVIEW_REFUSED_EVENT = 'cirqle:preview-write-refused'

let previewing = false

/** PermissionProvider passes on the server's answer to "is this a preview?". */
export function setBrowserPreview(on: boolean) {
  // Browser only: on the server this module is shared between requests.
  if (typeof window !== 'undefined') previewing = on
}

/** Storage requests that only read, although they are sent as POST. */
const STORAGE_READS = /\/storage\/v1\/object\/(sign|list|list-v2)\//

/** Every database function counts as a write: the browser calls none today.
 *  One that only reads would need to be let through here. */
function changesData(input: RequestInfo | URL, init?: RequestInit): boolean {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false
  const { pathname } = new URL(input instanceof Request ? input.url : String(input))
  if (pathname.includes('/rest/v1/')) return true
  return pathname.includes('/storage/v1/') && !STORAGE_READS.test(pathname)
}

export const previewGuardedFetch: typeof fetch = (input, init) => {
  if (!previewing || !changesData(input, init)) return fetch(input, init)
  window.dispatchEvent(new Event(PREVIEW_REFUSED_EVENT))
  // Shaped like a database or storage error, so the client libraries hand the
  // message to the screen as error.message.
  return Promise.resolve(new Response(
    JSON.stringify({ code: 'view_as_read_only', message: PREVIEW_READ_ONLY, details: null, hint: null }),
    { status: 403, headers: { 'Content-Type': 'application/json' } },
  ))
}
