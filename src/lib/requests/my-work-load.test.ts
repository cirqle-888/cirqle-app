import { beforeEach, describe, expect, it, vi } from 'vitest'

// A board that could not be read is not an empty board. These tests script
// what the two reads answer and watch what the loader makes of it.

type Answer = { data?: unknown; error?: unknown }

const state = vi.hoisted(() => ({
  /** table -> one answer, or a list answered one call after another (the last repeats). */
  answers: {} as Record<string, unknown>,
  /** The columns each read asked for, in order. */
  selects: [] as { table: string; cols: string }[],
}))

vi.mock('@/lib/supabase/server', () => ({ columnExists: async () => true }))

import type { SupabaseClient } from '@supabase/supabase-js'
import { loadMyWork } from './my-work-load'

function answerFor(table: string): Answer {
  const a = state.answers[table] as Answer | Answer[] | undefined
  if (!a) return { data: [], error: null }
  if (!Array.isArray(a)) return a
  return a.length > 1 ? a.shift()! : a[0]
}

const admin = {
  from(table: string) {
    const chain: Record<string, unknown> = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === 'then') {
          return (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
            Promise.resolve(answerFor(table)).then(ok, fail)
        }
        if (prop === 'select') return (cols: string) => { state.selects.push({ table, cols }); return chain }
        return () => chain
      },
    })
    return chain
  },
} as unknown as SupabaseClient

const TIMEOUT = { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
const REQUEST = {
  id: 'r1', ref_no: 12, title: 'Poster', description: null, status: 'assigned', due_date: '2026-12-28',
  priority: 'normal', created_at: '2026-12-20T00:00:00Z', kind: null,
  client: { name: 'Corner Shop' }, service: { name: 'Design' }, promoted_task: null,
}
const PLAN = {
  id: 'p1', title: 'New year post', caption: null, notes: null, scheduled_date: '2026-12-30',
  created_at: '2026-12-21T00:00:00Z', status: 'planned', request_id: null,
  service: { name: 'Social' }, calendar: { client_id: 'c1', status: 'active', client: { name: 'Corner Shop' } },
  task_id: 't1', task: { task_number: 77, status: 'in_progress', deleted_at: null },
}

beforeEach(() => {
  state.answers = {}
  state.selects.length = 0
})

describe('My Work loader', () => {
  it('lists requests and planned posts together, soonest first', async () => {
    state.answers = {
      task_requests: { data: [REQUEST], error: null },
      social_calendar_items: { data: [PLAN], error: null },
    }
    const rows = await loadMyWork(admin, 'e1')
    expect(rows.map(r => [r.source, r.id, r.due_date])).toEqual([
      ['request', 'r1', '2026-12-28'],
      ['plan', 'p1', '2026-12-30'],
    ])
    expect(rows[1]).toMatchObject({ status: 'in_progress', task_number: 77 })
  })

  it('does not show an empty board when the requests could not be read', async () => {
    state.answers = { task_requests: TIMEOUT, social_calendar_items: { data: [PLAN], error: null } }
    // The old code dropped the error and showed only the planned posts.
    await expect(loadMyWork(admin, 'e1')).rejects.toThrow(/^My Work could not be loaded \(requests: canceling statement/)
  })

  it('does not show half a board when the planned posts could not be read', async () => {
    state.answers = { task_requests: { data: [REQUEST], error: null }, social_calendar_items: TIMEOUT }
    await expect(loadMyWork(admin, 'e1')).rejects.toThrow(/^My Work could not be loaded \(planned posts: canceling statement/)
    // A timeout is not retried without the task columns: that answer has no task on any card.
    expect(state.selects.filter(s => s.table === 'social_calendar_items')).toHaveLength(1)
  })

  it('still lists planned posts on a database without the task columns', async () => {
    // The same planned post, as an older database returns it: no task columns.
    const plain: Record<string, unknown> = { ...PLAN }
    delete plain.task_id
    delete plain.task
    state.answers = {
      task_requests: { data: [], error: null },
      social_calendar_items: [
        { data: null, error: { code: '42703', message: 'column social_calendar_items.task_id does not exist' } },
        { data: [plain], error: null },
      ],
    }
    const rows = await loadMyWork(admin, 'e1')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ source: 'plan', status: '', task_number: null, removable: false })
    const asked = state.selects.filter(s => s.table === 'social_calendar_items').map(s => s.cols.includes('task_id'))
    expect(asked).toEqual([true, false])
  })

  it('reads a database without the request tables as no requests', async () => {
    state.answers = {
      task_requests: { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.task_requests' in the schema cache" } },
      social_calendar_items: { data: [PLAN], error: null },
    }
    const rows = await loadMyWork(admin, 'e1')
    expect(rows.map(r => r.id)).toEqual(['p1'])
  })

  it('throws when the database could not be reached at all', async () => {
    // No code: the request never got an answer (network down, gateway error page).
    state.answers = {
      task_requests: { data: null, error: { message: 'TypeError: fetch failed' } },
      social_calendar_items: { data: [PLAN], error: null },
    }
    await expect(loadMyWork(admin, 'e1')).rejects.toThrow(/^My Work could not be loaded \(requests: TypeError: fetch failed/)
  })

  it.each([
    ['no connection left in the pool', 'PGRST003'],
    ['too many connections', '53300'],
    ['the connection dropped', '08006'],
    ['a deadlock', '40P01'],
  ])('throws on a failure that may pass when asked again: %s', async (_what, code) => {
    state.answers = {
      task_requests: { data: [REQUEST], error: null },
      social_calendar_items: { data: null, error: { code, message: 'busy' } },
    }
    await expect(loadMyWork(admin, 'e1')).rejects.toThrow(/planned posts: busy/)
    expect(state.selects.filter(s => s.table === 'social_calendar_items')).toHaveLength(1)
  })

  it('keeps the board open when the database refuses a question the same way every time', async () => {
    // Not a failure a retry can cure, and not one this loader knows by name.
    // It does what it always did (asks the older question) instead of turning
    // a board that lacks a feature into a board that never opens.
    const plain: Record<string, unknown> = { ...PLAN }
    delete plain.task_id
    delete plain.task
    state.answers = {
      task_requests: { data: [REQUEST], error: null },
      social_calendar_items: [
        { data: null, error: { code: 'PGRST201', message: "Could not embed because more than one relationship was found for 'social_calendar_items' and 'tasks'" } },
        { data: [plain], error: null },
      ],
    }
    const rows = await loadMyWork(admin, 'e1')
    expect(rows.map(r => r.id)).toEqual(['r1', 'p1'])
  })
})
