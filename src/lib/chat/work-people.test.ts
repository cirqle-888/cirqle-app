import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { cqidsWhoLeft, departmentPeopleIds, isWorkRoom, workDepartmentIds, workPeopleIds } from './work-people'

/** A stand-in for the database: each table answers with fixed rows. */
function fakeAdmin(tables: Record<string, unknown>) {
  const query = (table: string) => {
    const result = { data: tables[table] ?? null, error: null }
    const q = {
      select: () => q, eq: () => q, in: () => q, or: () => q,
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

const A = '11111111-1111-1111-1111-111111111111'
const B = '22222222-2222-2222-2222-222222222222'

describe('workDepartmentIds', () => {
  it('reads the department from the service of the work', async () => {
    const admin = fakeAdmin({ tasks: { service_id: A }, services: [{ category_id: 'dept-design' }] })
    expect(await workDepartmentIds(admin, { type: 'task', task_id: 't1' })).toEqual(['dept-design'])
  })

  it('takes a month plan from the services of its posts', async () => {
    const admin = fakeAdmin({ social_calendar_items: [{ service_id: A }, { service_id: B }], services: [{ category_id: 'dept-social' }, { category_id: 'dept-social' }] })
    expect(await workDepartmentIds(admin, { type: 'plan', plan_id: 'c1' })).toEqual(['dept-social'])
  })

  it('has none when the work names no service', async () => {
    const admin = fakeAdmin({ tasks: { service_id: null } })
    expect(await workDepartmentIds(admin, { type: 'task', task_id: 't1' })).toEqual([])
  })
})

describe('departmentPeopleIds', () => {
  it('takes people given the department and people given one of its services, once each', async () => {
    const admin = fakeAdmin({
      services: [{ id: A }],
      employee_service_categories: [{ employee_id: 'e1' }, { employee_id: 'e2' }],
      employee_services: [{ employee_id: 'e2' }, { employee_id: 'e3' }],
    })
    expect((await departmentPeopleIds(admin, [B])).sort()).toEqual(['e1', 'e2', 'e3'])
  })

  it('has nobody for no department', async () => {
    expect(await departmentPeopleIds(fakeAdmin({}), [])).toEqual([])
  })
})

describe('cqidsWhoLeft', () => {
  it('reads who left and who was taken out', () => {
    expect([...cqidsWhoLeft([
      'CQID004 left the conversation.',
      'CQID001 removed cqid009 from this conversation.',
      'CQID002 added CQID005.',
    ])].sort()).toEqual(['CQID004', 'CQID009'])
  })
})
