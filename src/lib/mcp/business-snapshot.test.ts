/* eslint-disable @typescript-eslint/no-explicit-any -- a hand-made stand-in for the Supabase query builder. */
import { describe, expect, it, vi } from 'vitest'

// The paging itself is tested against the real client in src/lib/supabase/fetch-all.test.ts.
vi.mock('@/lib/supabase/server', () => ({
  fetchAll: vi.fn(async (q: any) => { const { data, error } = await q; return error ? { data: data ?? [], error } : { data: data ?? [] } }),
}))
vi.mock('@/lib/sync/integrity', () => ({ syncDraftInvoices: vi.fn() }))
vi.mock('@/lib/tasks/derived-billing-sync', () => ({ resyncDerivedForSource: vi.fn() }))
vi.mock('@/lib/analytics/invalidate', () => ({ invalidateAnalyticsForDates: vi.fn() }))
vi.mock('@/lib/requests/task-sync', () => ({ syncRequestStatusFromTask: vi.fn() }))
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn() }))

import { businessSnapshot, snapshotGaps } from './ops-actions'

/**
 * "How are we today" is one line that a person, or an assistant writing the
 * morning brief, reads out. When one of the five reads behind it failed, the
 * figures from that read were short and the line did not say so: the errors
 * were only in the data beside it.
 */
type Answer = { data?: unknown[]; error?: { message: string } }

function adminWith(answers: Record<string, Answer>) {
  return {
    from(table: string) {
      const chain: any = new Proxy({}, {
        get(_target, prop) {
          if (prop === 'then') {
            const a = answers[table] ?? {}
            return (resolve: (v: unknown) => unknown) =>
              Promise.resolve({ data: a.data ?? [], error: a.error ?? null }).then(resolve)
          }
          return () => chain
        },
      })
      return chain
    },
  } as any
}

const TODAY = '2026-12-25'
const CASH = [
  { type: 'inflow', amount_inr: 5000 },
  { type: 'outflow', amount_inr: 1200 },
]

describe('business snapshot when a read fails', () => {
  it('names nothing as incomplete when every read came back', async () => {
    const s = await businessSnapshot(adminWith({ cashbook_entries: { data: CASH } }), TODAY)
    expect(s.cash_this_month.net_inr).toBe(3800)
    expect(s.incomplete).toEqual([])
    expect(snapshotGaps(s.incomplete, s.errors[0])).toBe('')
  })

  it('names the part whose read failed, and the summary says its figure is too low', async () => {
    // The first page arrived, the second timed out: the totals are short.
    const s = await businessSnapshot(adminWith({
      cashbook_entries: { data: CASH, error: { message: 'canceling statement due to statement timeout' } },
    }), TODAY)
    expect(s.incomplete).toEqual(['cash_this_month'])
    const line = snapshotGaps(s.incomplete, s.errors[0])
    expect(line).toContain('NOT COMPLETE')
    expect(line).toContain('cash this month')
    expect(line).toContain('statement timeout')
    expect(line).toContain('that figure is too low')
  })

  it('names every part that failed', async () => {
    const boom = { message: 'TypeError: fetch failed' }
    const s = await businessSnapshot(adminWith({ task_requests: { error: boom }, invoices: { error: boom } }), TODAY)
    expect(s.incomplete).toEqual(['requests', 'invoices'])
    expect(snapshotGaps(s.incomplete, s.errors[0])).toContain('requests, invoices could not be read in full')
    expect(snapshotGaps(s.incomplete, s.errors[0])).toContain('those figures are too low')
  })
})
