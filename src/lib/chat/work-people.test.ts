import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { isWorkRoom, workPeopleIds } from './work-people'

/** A stand-in for the database: each table answers with fixed rows. */
function fakeAdmin(tables: Record<string, unknown>) {
  const query = (table: string) => {
    const result = { data: tables[table] ?? null, error: null }
    const q = {
      select: () => q, eq: () => q, in: () => q,
      maybeSingle: () => Promise.resolve(result),
      then: (ok: (v: typeof result) => unknown) => Promise.resolve(result).then(ok),
    }
    return q
  }
  return { from: query } as never
}

describe('isWorkRoom', () => {
  it('is a task, request or post room tied to its record', () => {
    expect(isWorkRoom({ type: 'request', request_id: 'r1' })).toBe(true)
    expect(isWorkRoom({ type: 'task', task_id: 't1' })).toBe(true)
    expect(isWorkRoom({ type: 'plan_item', plan_item_id: 'p1' })).toBe(true)
  })

  it('is not a channel, a direct chat, or a work room with no record', () => {
    expect(isWorkRoom({ type: 'channel' })).toBe(false)
    expect(isWorkRoom({ type: 'dm' })).toBe(false)
    expect(isWorkRoom({ type: 'request' })).toBe(false)
    expect(isWorkRoom(null)).toBe(false)
  })
})

describe('workPeopleIds', () => {
  it('takes the assignees and the creator of the work, once each', async () => {
    const admin = fakeAdmin({
      task_requests: { assigned_employee_id: 'e4', created_by: 'e1' },
      task_assignments: [{ employee_id: 'e4' }, { employee_id: 'e7' }],
      tasks: { created_by: 'e1' },
    })
    const ids = await workPeopleIds(admin, { type: 'request', request_id: 'r1', task_id: 't1' })
    expect(ids.sort()).toEqual(['e1', 'e4', 'e7'])
  })

  it('adds nobody for a room that is not work', async () => {
    expect(await workPeopleIds(fakeAdmin({}), { type: 'channel' })).toEqual([])
  })
})
