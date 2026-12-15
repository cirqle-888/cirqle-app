import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { safeEqual } from '@/lib/auth/safe-equal'
import { financeStatus, relinkTypedCosts, removeFinanceItem, upsertFinanceItem, type SyncResult } from '@/lib/finance-sync/apply'
import type { FinanceItem } from '@/lib/finance-sync/plan'

/**
 * Entries from Farooq's personal finance app that are Cirqle's money.
 * See src/lib/finance-sync/plan.ts for what each kind becomes.
 *
 * Auth: `Authorization: Bearer <FINANCE_SYNC_TOKEN>`. No Supabase session —
 * the service-role client does the writing, so the token IS the gate.
 *
 *   POST /api/finance-sync
 *   { "action": "upsert",  "items": [FinanceItem, …], "dryRun"?: true }
 *   { "action": "remove",  "ids": ["…"] }
 *   { "action": "status",  "ids": ["…"] }
 *
 * Every response is { ok: true, results } or { ok: false, error }. One bad
 * item never fails the batch: it comes back with action "error" and a note.
 */

const json = (body: unknown, status = 200) => NextResponse.json(body, { status })
const MAX_ITEMS = 100

function authorized(req: NextRequest): boolean {
  const token = process.env.FINANCE_SYNC_TOKEN
  const got = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
  return safeEqual(got, token)
}

export async function POST(req: NextRequest) {
  if (!process.env.FINANCE_SYNC_TOKEN) {
    return json({ ok: false, error: 'Finance sync is off (FINANCE_SYNC_TOKEN not set).' }, 503)
  }
  if (!authorized(req)) return json({ ok: false, error: 'Unauthorized.' }, 401)

  let body: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try { body = await req.json() } catch { return json({ ok: false, error: 'Invalid JSON body.' }, 400) }
  const action = String(body?.action || '')
  const admin = createAdminClient()

  try {
    if (action === 'status') {
      const ids = Array.isArray(body?.ids) ? body.ids.map(String) : []
      return json({ ok: true, results: await financeStatus(admin, ids) })
    }
    if (action === 'remove') {
      const ids: string[] = (Array.isArray(body?.ids) ? body.ids.map(String) : []).slice(0, MAX_ITEMS)
      const results: SyncResult[] = []
      for (const id of ids) results.push(await removeFinanceItem(admin, id))
      return json({ ok: true, results })
    }
    if (action === 'upsert') {
      const items: FinanceItem[] = Array.isArray(body?.items) ? body.items : []
      if (items.length > MAX_ITEMS) return json({ ok: false, error: `At most ${MAX_ITEMS} items per call.` }, 400)
      const dryRun = body?.dryRun === true
      // One at a time and in date order: an earlier entry claims a cash book
      // match before a later one of the same amount can.
      const sorted = [...items].sort((a, b) => String(a?.date).localeCompare(String(b?.date)))
      // Costs typed into the cash book since the last sync take over from the
      // sync's own copy first, so nothing below matches against a duplicate.
      const relinked = dryRun ? 0 : await relinkTypedCosts(admin).catch(() => 0)
      const results: SyncResult[] = []
      for (const item of sorted) results.push(await upsertFinanceItem(admin, item, { dryRun }))
      return json({ ok: true, results, relinked })
    }
    return json({ ok: false, error: `Unknown action "${action}". Use: upsert | remove | status.` }, 400)
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    return json({ ok: false, error: e?.message || 'Server error.' }, 500)
  }
}
