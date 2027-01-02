import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { REFERENCE_REPORT_PATH, reportingFetch } from './reference-report'
import { REFERENCE_TTL } from './reference-rules'

/**
 * The promise "every write to a cached table empties the cache" is kept by
 * construction: the Supabase clients themselves do it, so no action can
 * forget. That only holds while EVERY client is built with the wrapped fetch —
 * which is what this file pins, by reading the source (the pattern this repo
 * uses for wiring: see analytics/wiring.test.ts).
 */
const root = join(__dirname, '../../..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`
    if (statSync(join(root, rel)).isDirectory()) sourceFiles(rel, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(rel)
  }
  return out
}

describe('every Supabase client goes through the reference cache wrapper', () => {
  it('clients are only ever built in the files this test knows', () => {
    const builders = sourceFiles('src').filter(f => {
      const src = read(f)
      return /from '@supabase\/(supabase-js|ssr)'/.test(src) && !/^import type [^\n]*from '@supabase\/(supabase-js|ssr)'\s*$/m.test(src.split('\n').filter(l => /@supabase\/(supabase-js|ssr)'/.test(l)).join('\n'))
    }).sort()
    expect(builders).toEqual([
      'src/app/api/figma/login/route.ts',   // sign-in check only: talks to auth, never to a table
      'src/lib/supabase/admin.ts',
      'src/lib/supabase/client.ts',
      'src/lib/supabase/middleware.ts',     // reads only (see below)
      'src/lib/supabase/server.ts',
      'src/lib/supabase/website-admin.ts',  // a different Supabase project (the website's)
    ])
  })

  it('both service-role files read through the cache and empty it on writes', () => {
    for (const file of ['src/lib/supabase/admin.ts', 'src/lib/supabase/server.ts']) {
      const src = read(file)
      expect(src, file).toMatch(/const adminFetch = referenceFetch\(\{ cacheReads: true \}\)/)
      const serviceClients = src.split('SUPABASE_SERVICE_ROLE_KEY').length - 1
      const wrapped = (src.match(/global: \{ fetch: adminFetch \}/g) ?? []).length
      expect(wrapped, `${file}: every service-role client passes adminFetch`).toBe(2)
      // admin.ts also has createQuietAdminClient: the same cache, the shared
      // invalidation deferred to after() (see invalidateReferenceAfterResponse).
      const quiet = (src.match(/global: \{ fetch: quietAdminFetch \}/g) ?? []).length
      expect(quiet, file).toBe(file.endsWith('admin.ts') ? 1 : 0)
      if (quiet) expect(src).toMatch(/const quietAdminFetch = referenceFetch\(\{ cacheReads: true, invalidateAfterResponse: true \}\)/)
      expect(serviceClients).toBeGreaterThanOrEqual(2)
    }
  })

  it('a signed-in person\'s server client never reads from the cache, and its writes empty it', () => {
    const src = read('src/lib/supabase/server.ts')
    expect(src).toMatch(/const sessionFetch = referenceFetch\(\{ cacheReads: false \}\)/)
    expect((src.match(/createServerClient(<Database>)?\(/g) ?? []).length).toBe(2)
    expect((src.match(/global: \{ fetch: sessionFetch \}/g) ?? []).length).toBe(2)
  })

  it('the browser client reports its writes to the server', () => {
    const src = read('src/lib/supabase/client.ts')
    expect(src).toMatch(/const options = \{ global: \{ fetch: reportingFetch\(previewGuardedFetch\) \} \}/)
    expect((src.match(/createBrowserClient(<Database>)?\(/g) ?? []).length).toBe(2)
    expect((src.match(/^\s+options,$/gm) ?? []).length).toBe(2)
  })

  it('the middleware client writes to no table (it could not empty the cache from there)', () => {
    const src = read('src/lib/supabase/middleware.ts')
    const tableCalls = [...src.matchAll(/\.from\('[a-z_]+'\)\s*\.(\w+)\(/g)].map(m => m[1])
    expect(tableCalls.length).toBeGreaterThan(0)
    expect(tableCalls.every(method => method === 'select')).toBe(true)
  })

  it('the sign-in check builds a client only to ask the auth server', () => {
    const src = read('src/app/api/figma/login/route.ts')
    const start = src.indexOf('const auth = createClient(')
    expect(start).toBeGreaterThan(-1)
    expect(src).not.toMatch(/\bauth\.from\(/)
  })

  it('no database function called by the app writes a reference table behind the wrapper\'s back', () => {
    // The wrapper sees table writes, not what an RPC does inside the database.
    // If a new RPC changes a reference table, call invalidateReference() after
    // it and add it to `known` here.
    const known = new Set([
      'recalc_invoice_totals', 'my_unit_route_level', 'profit_share_record_capital', 'my_unit_route_lock',
      'generate_receipt_number', 'finish_report_delivery', 'system_status', 'retry_ad_report', 'requeue_stale_jobs',
      'record_report_delivery_event', 'reconcile_report_delivery_events', 'reconcile_cashbook_ad_wallet',
      'queue_ad_report', 'profit_share_settle', 'profit_share_confirm_run', 'increment_invoice_paid',
      'generate_hr_reference_number', 'find_or_create_client_month_draft', 'do_something', 'credit_ad_wallet',
      'claim_report_delivery', 'chat_unread_badge', 'chat_sidebar_summary', 'chat_tick_due',
      // the phone app's list of chat changes: reads it, and removes its old rows
      'chat_feed', 'chat_changes_prune',
      // writes contributions + task_tools only (not reference tables)
      'replace_task_contributions',
      // social publishing: claims due social_posts rows / counts the backlog (no reference tables)
      'claim_due_social_posts', 'social_dispatch_backlog',
      // the daily tick: writes the minute jobs' two Vault entries, and no table of the app
      'sync_cron_caller',
      // Memoura's box and ribbon counts: shop_stock, shop_stock_moves and the order's stock_taken_at only
      'shop_order_take_stock', 'shop_order_return_stock', 'shop_stock_change',
    ])
    const called = new Set<string>()
    for (const f of sourceFiles('src')) for (const m of read(f).matchAll(/\.rpc\(\s*'([a-z_0-9]+)'/g)) called.add(m[1])
    expect([...called].filter(fn => !known.has(fn)).sort()).toEqual([])
  })
})

describe('the browser reporting its own writes', () => {
  const ok = () => new Response(null, { status: 204 })
  const url = (table: string) => `https://x.supabase.co/rest/v1/${table}?id=eq.1`

  it.each(Object.keys(REFERENCE_TTL))('tells the server after writing %s, before the write is reported as done', async table => {
    const order: string[] = []
    const base = vi.fn(async () => { order.push('write'); return ok() }) as unknown as typeof fetch
    const report = vi.fn(async () => { order.push('report'); return ok() }) as unknown as typeof fetch
    await reportingFetch(base, report)(url(table), { method: 'PATCH', body: '{}' })
    order.push('returned')
    expect(order).toEqual(['write', 'report', 'returned'])
    expect(report).toHaveBeenCalledWith(REFERENCE_REPORT_PATH, expect.objectContaining({ method: 'POST', body: JSON.stringify({ table }) }))
  })

  it('says nothing for reads, for other tables, or for a write that was refused', async () => {
    const report = vi.fn(async () => ok()) as unknown as typeof fetch
    await reportingFetch((async () => ok()) as unknown as typeof fetch, report)(url('services'), { method: 'GET' })
    await reportingFetch((async () => ok()) as unknown as typeof fetch, report)(url('tasks'), { method: 'PATCH', body: '{}' })
    await reportingFetch((async () => new Response('{}', { status: 403 })) as unknown as typeof fetch, report)(url('services'), { method: 'PATCH', body: '{}' })
    expect(report).not.toHaveBeenCalled()
  })

  it('never lets a failed report break the write it follows', async () => {
    const report = (async () => { throw new Error('offline') }) as unknown as typeof fetch
    const res = await reportingFetch((async () => ok()) as unknown as typeof fetch, report)(url('services'), { method: 'PATCH', body: '{}' })
    expect(res.status).toBe(204)
  })

  it('the route it reports to accepts only a signed-in person and only a reference table', () => {
    const src = read('src/app/api/reference-cache/route.ts')
    expect(src).toMatch(/getClaims\(\)/)
    expect(src).toMatch(/status: 401/)
    expect(src).toMatch(/isReferenceTable\(table\)/)
    expect(src).toMatch(/invalidateReference\(table\)/)
  })
})
