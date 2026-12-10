import { createBrowserClient } from '@supabase/ssr'
import { Database } from '../../types/supabase'
import { logger } from '../logger'
import { subscribeAfterAuth } from './realtime-auth'
import { previewGuardedFetch } from './preview-fetch'
import { reportingFetch } from './reference-report'

// Every client goes through subscribeAfterAuth: without it, live updates join
// as the anonymous role and deliver nothing. See ./realtime-auth.ts.
// Every client sends its requests through previewGuardedFetch, which is what
// keeps a "view as" preview read-only here. See ./preview-fetch.ts. The first
// client made is the one the library reuses, so both must pass the same options.
// A browser write to a reference table (staff, services, permissions…) is also
// reported to the server, which keeps a shared copy of those. See ./reference-report.ts.
const options = { global: { fetch: reportingFetch(previewGuardedFetch) } }

export function createClient() {
  return subscribeAfterAuth(createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    options,
  ))
}

export function createTypedClient() {
  return subscribeAfterAuth(createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    options,
  ))
}

/**
 * Safely fetches all rows for a query by paginating through Supabase's 1000-row limit.
 * WARNING: The query MUST have a stable deterministic sort (e.g., .order('id'))
 * appended before being passed to this function.
 */
export async function safeFetchAll(query: any) {
  const allData: any[] = []
  const PAGE = 1000
  // Fetch up to 100,000 rows max to prevent infinite loops
  for (let page = 0; page < 100; page++) {
    const { data, error } = await query.range(page * PAGE, (page + 1) * PAGE - 1)
    if (error) {
      logger.error('safeFetchAll error', error)
      break
    }
    if (data) allData.push(...data)
    if (!data || data.length < PAGE) break
  }
  
  if (allData.length >= 5000) {
    logger.warn(`[PERF WARNING] safeFetchAll fetched a very large dataset: ${allData.length} rows. Consider adding date filters or cursor pagination if this grows further.`)
  }
  return { data: allData }
}
