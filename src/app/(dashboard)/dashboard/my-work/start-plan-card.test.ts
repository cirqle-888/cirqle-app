/**
 * Starting a plan card from My Work makes its task and attaches it to the plan
 * item. The attach is conditional on the link as it was read, so a card whose
 * task went to the Trash can be started again, and two people starting the same
 * card cannot both attach.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Filter = { kind: 'eq' | 'is'; col: string; value: unknown }

const db = vi.hoisted(() => ({
  item: {} as Record<string, unknown>,
  tasks: [] as Record<string, unknown>[],
  deletedTaskIds: [] as string[],
  /** Runs right after the new task is inserted: where a second person slips in. */
  afterTaskInsert: null as null | (() => void),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/permissions/check', () => ({
  requirePermission: async () => ({ ok: true, employeeId: 'emp-1', isAdmin: false }),
  requireReadPermission: async () => ({ ok: true, employeeId: 'emp-1', isAdmin: false }),
  loadCurrentUser: async () => null,
}))
vi.mock('@/app/(dashboard)/dashboard/social-calendar/actions', () => ({ deleteCalendarItem: vi.fn() }))
vi.mock('@/lib/tasks/fill-billing', () => ({ fillTaskBilling: vi.fn() }))
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn() }))
vi.mock('@/lib/requests/task-sync', () => ({ syncRequestStatusFromTask: vi.fn() }))
vi.mock('@/lib/packages/auto-link', () => ({ autoLinkTaskPackage: vi.fn() }))
vi.mock('@/lib/requests/my-work-load', () => ({ loadMyWork: vi.fn() }))
vi.mock('@/lib/mcp/ops-actions', () => ({ setTaskStatus: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/lib/brands/in-house-load', () => ({ taskOwnerForClient: async () => ({ client_id: 'client-1' }) }))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      let op = 'select'
      let payload: Record<string, unknown> = {}
      const filters: Filter[] = []
      const run = () => {
        if (table === 'social_calendar_items' && op === 'select') return { data: { ...db.item }, error: null }
        if (table === 'social_calendar_items' && op === 'update') {
          // The row is changed only when every filter matches it, as in the database.
          const matches = filters.every(f => (f.kind === 'is' ? db.item[f.col] == null : db.item[f.col] === f.value))
          if (!matches) return { data: [], error: null }
          Object.assign(db.item, payload)
          return { data: [{ id: db.item.id }], error: null }
        }
        if (table === 'tasks' && op === 'select') return { data: { task_number: 'T-0100' }, error: null }
        if (table === 'tasks' && op === 'insert') {
          const row = { id: `task-${db.tasks.length + 1}`, ...payload }
          db.tasks.push(row)
          db.afterTaskInsert?.()
          return { data: { id: row.id }, error: null }
        }
        if (table === 'tasks' && op === 'delete') {
          db.deletedTaskIds.push(String(filters.find(f => f.col === 'id')?.value))
          return { data: null, error: null }
        }
        return { data: [], error: null }
      }
      const q: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, fail),
        insert: (row: Record<string, unknown>) => { op = 'insert'; payload = row; return q },
        update: (row: Record<string, unknown>) => { op = 'update'; payload = row; return q },
        delete: () => { op = 'delete'; return q },
        eq: (col: string, value: unknown) => { filters.push({ kind: 'eq', col, value }); return q },
        is: (col: string, value: unknown) => { filters.push({ kind: 'is', col, value }); return q },
      }
      for (const m of ['select', 'order', 'limit', 'single', 'maybeSingle']) q[m] = () => q
      return q
    },
  }),
}))

import { moveMyWork } from './actions'

beforeEach(() => {
  db.item = {
    id: 'plan-1', title: 'Onam poster', caption: null, notes: null, scheduled_date: '2026-12-28', status: 'planned',
    service_id: 'svc-1', assigned_employee_id: 'emp-1', request_id: null, task_id: null, task: null,
    calendar: { client_id: 'client-1' },
  }
  db.tasks = []
  db.deletedTaskIds = []
  db.afterTaskInsert = null
})

describe('starting a plan card from My Work', () => {
  it('starts a card that has no task yet', async () => {
    const res = await moveMyWork('plan-1', 'working', 'plan')
    expect(res).toMatchObject({ ok: true, data: { status: 'in_progress', taskCreated: true } })
    expect(db.item.task_id).toBe('task-1')
    expect(db.deletedTaskIds).toEqual([])
  })

  it('starts a card again after its task went to the Trash', async () => {
    db.item.task_id = 'old-task'
    db.item.task = { id: 'old-task', status: 'in_progress', deleted_at: '2026-12-20T10:00:00Z' }
    const res = await moveMyWork('plan-1', 'working', 'plan')
    // The old code looked for "no task yet", never matched, deleted the task
    // it had just made and answered "Someone else started this item".
    expect(res).toMatchObject({ ok: true, data: { status: 'in_progress', taskCreated: true } })
    expect(db.item.task_id).toBe('task-1')
    expect(db.deletedTaskIds).toEqual([])
  })

  it('gives way when someone else attached a task in between, and removes its own', async () => {
    db.afterTaskInsert = () => { db.item.task_id = 'their-task' }
    const res = await moveMyWork('plan-1', 'working', 'plan')
    expect(res).toEqual({ ok: false, error: 'Someone else started this item — reload the board.' })
    expect(db.item.task_id).toBe('their-task')
    expect(db.deletedTaskIds).toEqual(['task-1'])
  })

  it('gives way the same way when the trashed link was replaced in between', async () => {
    db.item.task_id = 'old-task'
    db.item.task = { id: 'old-task', status: 'in_progress', deleted_at: '2026-12-20T10:00:00Z' }
    db.afterTaskInsert = () => { db.item.task_id = 'their-task' }
    const res = await moveMyWork('plan-1', 'working', 'plan')
    expect(res.ok).toBe(false)
    expect(db.item.task_id).toBe('their-task')
    expect(db.deletedTaskIds).toEqual(['task-1'])
  })

  it('writes the caption into the task as plain text, not as HTML', async () => {
    db.item.caption = '<p>Offer ends <strong>Friday</strong></p><ul><li>10% off</li><li>Free delivery</li></ul>'
    await moveMyWork('plan-1', 'working', 'plan')
    const description = String(db.tasks[0].description)
    expect(description).not.toMatch(/[<>]/)
    expect(description).toContain('Offer ends Friday')
    expect(description).toContain('• 10% off')
  })
})
