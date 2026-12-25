/**
 * The employee portal's save replaces that person's contributions on one task.
 * It must never say "saved" when the rows are not there.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = { task_id: string; employee_id: string; parameter_id: string; value: number }

const db = vi.hoisted(() => ({
  employee: { id: 'emp-1' } as { id: string } | null,
  assignment: { task_id: 'task-1' } as { task_id: string } | null,
  rows: [] as Row[],
  /** Which calls fail: 'read', 'delete', 'insert' (first insert), 'restore' (second insert). */
  fail: new Set<string>(),
  inserts: 0,
}))

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      let op = 'select'
      let payload: Row[] = []
      const run = () => {
        if (table === 'employees') return { data: db.employee, error: null }
        if (table === 'task_assignments') return { data: db.assignment, error: null }
        if (op === 'select') return db.fail.has('read') ? { data: null, error: { message: 'timeout' } } : { data: db.rows.map(r => ({ parameter_id: r.parameter_id, value: r.value })), error: null }
        if (op === 'delete') {
          if (db.fail.has('delete')) return { data: null, error: { message: 'timeout' } }
          db.rows = []
          return { data: null, error: null }
        }
        // insert
        db.inserts += 1
        if (db.fail.has(db.inserts === 1 ? 'insert' : 'restore')) return { data: null, error: { message: 'timeout' } }
        db.rows.push(...payload)
        return { data: null, error: null }
      }
      const q: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, fail),
        insert: (rows: Row[]) => { op = 'insert'; payload = rows; return q },
        delete: () => { op = 'delete'; return q },
      }
      for (const m of ['select', 'eq', 'single']) q[m] = () => q
      return q
    },
  }),
}))

import { submitContributions } from './actions'

const OLD: Row = { task_id: 'task-1', employee_id: 'emp-1', parameter_id: 'design', value: 60 }
const values = () => db.rows.map(r => [r.parameter_id, r.value])

beforeEach(() => {
  db.employee = { id: 'emp-1' }
  db.assignment = { task_id: 'task-1' }
  db.rows = [{ ...OLD }]
  db.fail = new Set()
  db.inserts = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('submitContributions (employee portal)', () => {
  it('replaces the old entry with the new one, leaving out zero values', async () => {
    const res = await submitContributions('tok', 'task-1', [
      { parameter_id: 'design', value: 70 }, { parameter_id: 'content', value: 30 }, { parameter_id: 'video', value: 0 },
    ])
    expect(res).toEqual({ success: true })
    expect(values()).toEqual([['design', 70], ['content', 30]])
  })

  it('refuses a link that is not valid, and a task the person is not on', async () => {
    db.employee = null
    expect(await submitContributions('bad', 'task-1', [])).toEqual({ success: false, error: 'This portal link is not valid.' })
    db.employee = { id: 'emp-1' }
    db.assignment = null
    expect(await submitContributions('tok', 'task-1', [])).toEqual({ success: false, error: 'You are not assigned to this task.' })
    expect(values()).toEqual([['design', 60]])
  })

  it('changes nothing and says so when the current entry cannot be read', async () => {
    db.fail.add('read')
    const res = await submitContributions('tok', 'task-1', [{ parameter_id: 'design', value: 70 }])
    expect(res.success).toBe(false)
    expect(db.rows).toEqual([OLD])
  })

  it('says so when the old entry could not be removed', async () => {
    db.fail.add('delete')
    const res = await submitContributions('tok', 'task-1', [{ parameter_id: 'design', value: 70 }])
    expect(res.success).toBe(false)
    expect(values()).toEqual([['design', 60]])
  })

  it('puts the old entry back and does not say "saved" when the new one fails', async () => {
    db.fail.add('insert')
    const res = await submitContributions('tok', 'task-1', [{ parameter_id: 'design', value: 70 }])
    // The old code ignored this failure: the old entry was gone, the new one
    // was not there, and it answered { success: true }.
    expect(res).toEqual({ success: false, error: 'Could not save your contributions. Please try again.' })
    expect(values()).toEqual([['design', 60]])
  })

  it('tells the person to enter it again when the old entry could not be put back either', async () => {
    db.fail.add('insert'); db.fail.add('restore')
    const res = await submitContributions('tok', 'task-1', [{ parameter_id: 'design', value: 70 }])
    expect(res.success).toBe(false)
    expect(res).toMatchObject({ error: expect.stringMatching(/earlier entry for this task was lost/) })
    expect(db.rows).toEqual([])
  })
})
