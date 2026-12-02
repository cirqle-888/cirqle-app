import { beforeEach, expect, it, vi } from 'vitest'
import type { CurrentUser } from '@/lib/permissions/check'
import type { MyUnit } from '@/lib/units/membership'

const mocks = vi.hoisted(() => ({ dept: vi.fn(), teams: vi.fn(), own: vi.fn() }))
vi.mock('@/lib/scope/department-clients', () => ({ loadDepartmentClientScope: mocks.dept }))
vi.mock('@/lib/units/membership', () => ({ unitsOfEmployee: mocks.teams }))
vi.mock('@/lib/units/work-filter', () => ({ ownTaskClientIds: mocks.own }))
import { loadStudioScope } from './scope'
import { OPEN_SCOPE } from './departments'

/** A database with one table to read: the service categories. */
function fakeDb(rows: unknown[] | null, error: unknown = null) {
  const reads: string[] = []
  const client = {
    from(table: string) {
      reads.push(table)
      const q = { select: () => q, in: () => Promise.resolve({ data: rows, error }) }
      return q
    },
  }
  return { reads, client: client as never }
}
const me = { employeeId: 'emp-1', isAdmin: false } as CurrentUser
const narrowed = (clients: string[], departments: string[]) =>
  ({ restricted: true, clientIds: new Set(clients), departmentIds: new Set(departments) })
const team = (slug: string, name: string, role: MyUnit['role'] = 'member') =>
  ({ id: `u-${slug}`, slug, name, role, categoryIds: [], teamSeesResults: false }) as MyUnit

beforeEach(() => {
  vi.resetAllMocks()
  mocks.teams.mockResolvedValue([])
  mocks.own.mockResolvedValue(new Set())
})

it('admins and people who see every client get everything, without reading teams or departments', async () => {
  mocks.dept.mockResolvedValue({ restricted: false, clientIds: new Set(), departmentIds: new Set() })
  const db = fakeDb([])
  expect(await loadStudioScope(db.client, { ...me, isAdmin: true }, { groups: true })).toBe(OPEN_SCOPE)
  expect(mocks.teams).not.toHaveBeenCalled()
  expect(db.reads).toEqual([])
})

it('a team on the list decides the template groups, named as their department', async () => {
  mocks.dept.mockResolvedValue(narrowed(['c1'], ['d-social', 'd-video', 'd-print']))
  mocks.teams.mockResolvedValue([team('social-media-creative', 'Social Media & Creative')])
  const db = fakeDb([])
  expect(await loadStudioScope(db.client, me, { groups: true })).toEqual({
    clientIds: new Set(['c1']),
    groups: ['social', 'ad', 'product', 'agency', 'fix'],
    departments: ['Social Media & Creative'],
  })
  expect(db.reads).toEqual([])
})

it('without a team, their service categories decide, read only when the groups are asked for', async () => {
  mocks.dept.mockResolvedValue(narrowed(['c1'], ['d-social']))
  const db = fakeDb([{ slug: 'social-media', name: 'Social Media' }])
  expect(await loadStudioScope(db.client, me)).toEqual({ clientIds: new Set(['c1']), groups: null, departments: [] })
  expect(db.reads).toEqual([])
  expect(await loadStudioScope(db.client, me, { groups: true })).toEqual({
    clientIds: new Set(['c1']), groups: ['social', 'ad', 'agency', 'fix'], departments: ['Social Media'],
  })
})

it('a team not on the list falls back to its categories, still named by the team', async () => {
  mocks.dept.mockResolvedValue(narrowed(['c1'], ['d-flyers']))
  mocks.teams.mockResolvedValue([team('a-team-added-later', 'Night Shift')])
  const scope = await loadStudioScope(fakeDb([{ slug: 'offer-flyers', name: 'Offer Flyers' }]).client, me, { groups: true })
  expect(scope.groups).toEqual(['flyer', 'fix'])
  expect(scope.departments).toEqual(['Night Shift'])
})

it('unit staff also get the clients of the tasks given to them', async () => {
  mocks.dept.mockResolvedValue(narrowed([], []))
  mocks.teams.mockResolvedValue([team('cirqle-flyers', 'Cirqle Flyers', 'staff')])
  mocks.own.mockResolvedValue(new Set(['task-client']))
  const scope = await loadStudioScope(fakeDb([]).client, me, { groups: true })
  expect([...scope.clientIds!]).toEqual(['task-client'])
  expect(scope.groups).toEqual(['flyer', 'fix'])
  expect(mocks.own).toHaveBeenCalledWith(expect.anything(), 'emp-1')
})

it('a failed read of the categories shows Fix & Reuse only, and keeps the clients narrowed', async () => {
  mocks.dept.mockResolvedValue(narrowed(['c1'], ['d-social']))
  const scope = await loadStudioScope(fakeDb(null, { message: 'timeout' }).client, me, { groups: true })
  expect(scope.groups).toEqual(['fix'])
  expect([...scope.clientIds!]).toEqual(['c1'])
})

it('is strict: a narrowed person with no department, or one the list does not know, sees Fix & Reuse only', async () => {
  mocks.dept.mockResolvedValue(narrowed(['c1'], []))
  expect((await loadStudioScope(fakeDb([]).client, me, { groups: true })).groups).toEqual(['fix'])
  mocks.dept.mockResolvedValue(narrowed(['c1'], ['d-new']))
  const scope = await loadStudioScope(fakeDb([{ slug: 'a-department-added-later', name: 'New' }]).client, me, { groups: true })
  expect(scope.groups).toEqual(['fix'])
  expect(scope.departments).toEqual(['New'])
})
