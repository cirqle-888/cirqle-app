import { createClient } from '@supabase/supabase-js'
import { Database } from '../../types/supabase'
import { referenceFetch } from './reference-cache'

// Service-role reads of reference data (staff list, services, permissions…)
// are shared between requests, and every write empties what it changed.
// See ./reference-cache.ts.
const adminFetch = referenceFetch({ cacheReads: true })
const quietAdminFetch = referenceFetch({ cacheReads: true, invalidateAfterResponse: true })

export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Missing Supabase admin credentials. Add SUPABASE_SERVICE_ROLE_KEY to .env.local')
  return createClient<any, "public", any>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: adminFetch },
  })
}

/**
 * The same client for a Server Action whose screen already shows its own
 * change: writes to reference tables (services…) do not make Next re-render
 * the whole page into the action's answer. Use only where the caller updates
 * its own list from the returned row. See invalidateReferenceAfterResponse.
 */
export function createQuietAdminClient(): ReturnType<typeof createAdminClient> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Missing Supabase admin credentials. Add SUPABASE_SERVICE_ROLE_KEY to .env.local')
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: quietAdminFetch },
  })
}

export function createTypedAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Missing Supabase admin credentials. Add SUPABASE_SERVICE_ROLE_KEY to .env.local')
  return createClient<Database>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: adminFetch },
  })
}
