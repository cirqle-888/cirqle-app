import { describe, it, expect, vi, beforeEach } from 'vitest'

/** What the mocked `system_jobs` table answers, and what was asked of it. */
const db = {
  due: [] as Record<string, unknown>[],
  /** Ids the claim update should find no longer due (someone else took them). */
  taken: new Set<string>(),
  calls: [] as { op: 'select' | 'update'; filters: [string, string, unknown][]; payload?: Record<string, unknown> }[],
}

vi.mock('@/lib/advertising/events', () => ({ publishAdEvent: vi.fn(async () => {}) }))

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from() {
      const call: (typeof db.calls)[number] = { op: 'select', filters: [] }
      db.calls.push(call)
      const chain: Record<string, unknown> = {}
      const filter = (name: string) => (col: string, val: unknown) => { call.filters.push([name, col, val]); return chain }
      chain.select = () => chain
      chain.update = (payload: Record<string, unknown>) => { call.op = 'update'; call.payload = payload; return chain }
      chain.eq = filter('eq')
      chain.in = filter('in')
      chain.lte = filter('lte')
      chain.order = () => chain
      chain.limit = () => chain
      chain.maybeSingle = async () => {
        const id = call.filters.find(f => f[0] === 'eq' && f[1] === 'id')?.[2] as string
        const row = db.due.find(j => j.id === id)
        return { data: row && !db.taken.has(id) ? { ...row, ...call.payload } : null, error: null }
      }
      chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: db.due, error: null })
      return chain
    },
  }),
}))

import { dequeueJobs, PICKABLE_JOB_STATUSES } from './engine'

const job = (id: string, status: string) => ({ id, status, job_type: 't', payload: {}, attempts: 1, queued_at: '2026-01-01T00:00:00Z' })

describe('dequeueJobs', () => {
  beforeEach(() => { db.due = []; db.taken.clear(); db.calls = [] })

  it("picks up 'retrying' — the status requeue_stale_jobs leaves a timed-out job in", async () => {
    expect(PICKABLE_JOB_STATUSES).toContain('retrying')
    db.due = [job('a', 'retrying')]
    const claimed = await dequeueJobs('w1')
    expect(claimed.map(j => j.id)).toEqual(['a'])
    expect(claimed[0].status).toBe('running')

    const read = db.calls.find(c => c.op === 'select')!
    expect(read.filters).toContainEqual(['in', 'status', PICKABLE_JOB_STATUSES])
    // Backoff: nothing queued for the future is read.
    expect(read.filters.some(f => f[0] === 'lte' && f[1] === 'queued_at')).toBe(true)
  })

  it('claims only a row that is still pickable and still due', async () => {
    db.due = [job('a', 'pending'), job('b', 'pending')]
    db.taken.add('a') // another worker got there first
    const claimed = await dequeueJobs('w1')
    expect(claimed.map(j => j.id)).toEqual(['b'])

    for (const claim of db.calls.filter(c => c.op === 'update')) {
      expect(claim.filters).toContainEqual(['in', 'status', PICKABLE_JOB_STATUSES])
      expect(claim.filters.some(f => f[0] === 'lte' && f[1] === 'queued_at')).toBe(true)
    }
  })
})
