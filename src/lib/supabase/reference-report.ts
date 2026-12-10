/**
 * Browser side of the reference cache (./reference-cache.ts).
 *
 * Some screens (Settings, Import) change reference tables straight from the
 * browser, so the server never sees the write and would keep handing out its
 * cached copy until it expired — "I saved it and nothing changed". After such
 * a write this tells the server which table changed, and waits for the answer
 * before the write is reported as done, so the screen's own re-read that
 * follows is already fresh.
 */
import { writtenReferenceTable } from './reference-rules'

export const REFERENCE_REPORT_PATH = '/api/reference-cache'

type FetchLike = typeof fetch

export function reportingFetch(base: FetchLike, report: FetchLike = (...a) => fetch(...a)): FetchLike {
  return async (input, init) => {
    const res = await base(input, init)
    try {
      const url = input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
      const table = writtenReferenceTable(method, url)
      // 403 = refused before it left the page (view-as) or by the database: nothing changed.
      if (table && res.status !== 403 && res.status !== 401) {
        await report(REFERENCE_REPORT_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ table }),
          keepalive: true,
        })
      }
    } catch {
      // Could not tell the server: its copy expires by itself within minutes.
    }
    return res
  }
}
