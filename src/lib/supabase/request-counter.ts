/**
 * Development-only tally of the requests this server sends to Supabase.
 *
 * Why it exists: the Supabase Usage page says how many requests a day the
 * project makes, not which page made them. With SUPABASE_REQUEST_COUNT=1 every
 * server-side client in this folder reports each request here, and one line is
 * printed when the server goes quiet:
 *
 *   [supabase-count] {"sent":14,"fromCache":9,"by":{"GET employees":2,...}}
 *
 * One person clicking one thing at a time makes each line one page load or one
 * server action.
 *
 * It records the HTTP method and the table / RPC / storage area — never a
 * query string, a body or a row. It is OFF unless the flag is set, and it
 * cannot be turned on in production at all.
 */

type Tally = { sent: number; fromCache: number; by: Record<string, number> }

const QUIET_MS = 400

const state = globalThis as unknown as {
  __supabaseTally?: Tally
  __supabaseTallyTimer?: ReturnType<typeof setTimeout>
}

export function countingEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.SUPABASE_REQUEST_COUNT !== '1') return false
  // Vercel sets VERCEL_ENV=production on the live site only; a preview or a
  // laptop is allowed. The flag alone can never switch this on for staff.
  return env.VERCEL_ENV !== 'production'
}

/** "GET employees", "POST rpc/chat_sidebar_summary", "POST storage/sign", "GET auth/user". */
export function labelFor(method: string, url: string): string {
  let path = ''
  try { path = new URL(url).pathname } catch { return `${method} ?` }
  const rest = path.match(/^\/rest\/v1\/(rpc\/)?([^/?]+)/)
  if (rest) return `${method} ${rest[1] ?? ''}${rest[2]}`
  const storage = path.match(/^\/storage\/v1\/object\/(sign|public|upload|list|info|authenticated)?/)
  if (storage) return `${method} storage/${storage[1] ?? 'object'}`
  const auth = path.match(/^\/auth\/v1\/([^/?]+)/)
  if (auth) return `${method} auth/${auth[1]}`
  return `${method} ${path.split('/').slice(1, 3).join('/')}`
}

function flush() {
  const t = state.__supabaseTally
  state.__supabaseTally = undefined
  if (!t || (!t.sent && !t.fromCache)) return
  const by = Object.fromEntries(Object.entries(t.by).sort((a, b) => b[1] - a[1]))
  console.log(`[supabase-count] ${JSON.stringify({ sent: t.sent, fromCache: t.fromCache, by })}`)
}

/** One request. `fromCache` = answered by the reference cache, nothing sent. */
export function countRequest(method: string, url: string, fromCache = false): void {
  if (!countingEnabled()) return
  const t = (state.__supabaseTally ??= { sent: 0, fromCache: 0, by: {} })
  if (fromCache) t.fromCache++
  else {
    t.sent++
    const label = labelFor(method, url)
    t.by[label] = (t.by[label] ?? 0) + 1
  }
  clearTimeout(state.__supabaseTallyTimer)
  state.__supabaseTallyTimer = setTimeout(flush, QUIET_MS)
  // Never keep a script or a test run alive just to print a tally.
  ;(state.__supabaseTallyTimer as { unref?: () => void }).unref?.()
}

type FetchLike = typeof fetch

const urlOf = (input: Parameters<FetchLike>[0]) =>
  typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
const methodOf = (input: Parameters<FetchLike>[0], init?: RequestInit) =>
  (init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET')).toUpperCase()

/** A fetch that reports each request it really sends. A plain pass-through when counting is off. */
export function countingFetch(base: FetchLike = fetch): FetchLike {
  return (input, init) => {
    countRequest(methodOf(input, init), urlOf(input))
    return base(input, init)
  }
}
