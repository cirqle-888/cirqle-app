/**
 * Who may have a task priced, and that server code still prices one.
 *
 * serverFillTaskBilling is a server action: anyone signed in can send it a
 * request with any arguments. fillTaskBilling is not one. My Work and the
 * WhatsApp flyer job call it, the job with nobody signed in. The real guards,
 * action, pricing and callers run here. The session and the database are faked,
 * and what follows a saved price (earnings, invoices, derived tasks, payroll,
 * cache) is only watched.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, unknown>

const world = vi.hoisted(() => ({
  signedIn: null as string | null,
  tables: {} as Record<string, Record<string, unknown>[]>,
  writes: [] as { table: string; op: string }[],
}))

const after = vi.hoisted(() => ({
  recalcTaskCommissions: vi.fn(async () => ({})),
  syncDraftInvoices: vi.fn(async () => ({})),
  recomputeDerivedTask: vi.fn(async () => ({ ok: true })),
  resyncDerivedForSource: vi.fn(async () => ({ recomputed: 0 })),
  recalculatePayrollForMonth: vi.fn(async () => ({ ok: true })),
  invalidateAnalyticsForDates: vi.fn(async () => []),
}))

/** Enough of a Supabase query for the code under test, over `world.tables`. */
function table(name: string) {
  const filters: ((row: Row) => boolean)[] = []
  let write: { op: 'insert' | 'update' | 'delete'; values?: Row } | null = null
  let max = Infinity
  const run = (): Row[] => {
    const rows = (world.tables[name] ??= [])
    if (write) world.writes.push({ table: name, op: write.op })
    if (write?.op === 'insert') {
      const added = { id: `${name}-new-${rows.length + 1}`, ...write.values }
      rows.push(added)
      return [added]
    }
    const matched = rows.filter(row => filters.every(f => f(row))).slice(0, max)
    if (write?.op === 'update') matched.forEach(row => Object.assign(row, write!.values))
    if (write?.op === 'delete') world.tables[name] = rows.filter(row => !matched.includes(row))
    return matched
  }
  const one = async () => ({ data: run()[0] ?? null, error: null })
  const query = {
    select: () => query,
    order: () => query,
    limit: (count: number) => { max = count; return query },
    eq: (column: string, value: unknown) => { filters.push(row => row[column] === value); return query },
    is: (column: string, value: unknown) => { filters.push(row => (row[column] ?? null) === value); return query },
    ilike: (column: string, pattern: string) => {
      const part = pattern.replaceAll('%', '').toLowerCase()
      filters.push(row => String(row[column] ?? '').toLowerCase().includes(part))
      return query
    },
    insert: (values: Row) => { write = { op: 'insert', values }; return query },
    update: (values: Row) => { write = { op: 'update', values }; return query },
    delete: () => { write = { op: 'delete' }; return query },
    maybeSingle: one,
    single: one,
    then: (ok: (value: { data: Row[]; error: null }) => unknown, no?: (reason: unknown) => unknown) =>
      Promise.resolve({ data: run(), error: null }).then(ok, no),
  }
  return query
}

function database() {
  return { from: table }
}

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), cache: <T,>(fn: T) => fn }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: <T,>(fn: T) => fn }))
vi.mock('@/lib/permissions/dev-bypass', () => ({ devPermissionBypass: () => false }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getClaims: async () => ({ data: world.signedIn ? { claims: { sub: world.signedIn } } : null }) },
  }),
  createAdminClient: () => database(),
  createTypedAdminClient: () => database(),
}))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => database(), createTypedAdminClient: () => database() }))
vi.mock('@/lib/sync/integrity', () => ({
  recalcTaskCommissions: after.recalcTaskCommissions,
  syncDraftInvoices: after.syncDraftInvoices,
}))
vi.mock('@/lib/tasks/derived-billing-sync', () => ({
  recomputeDerivedTask: after.recomputeDerivedTask,
  resyncDerivedForSource: after.resyncDerivedForSource,
  resyncDerivedForMovedTask: vi.fn(),
}))
vi.mock('@/app/(dashboard)/dashboard/payroll/actions', () => ({ recalculatePayrollForMonth: after.recalculatePayrollForMonth }))
vi.mock('@/lib/analytics/invalidate', () => ({ invalidateAnalyticsForDates: after.invalidateAnalyticsForDates }))
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn() }))
vi.mock('@/lib/packages/auto-link', () => ({ autoLinkTaskPackage: vi.fn() }))
vi.mock('@/lib/requests/task-sync', () => ({ syncRequestStatusFromTask: vi.fn(async () => {}), syncRequestStatusFromTasks: vi.fn() }))
vi.mock('@/lib/requests/my-work-load', () => ({ loadMyWork: vi.fn() }))
vi.mock('@/app/(dashboard)/dashboard/social-calendar/actions', () => ({ deleteCalendarItem: vi.fn() }))
vi.mock('@/app/api/figma/_lib/flyer-department', () => ({ resolveFlyerService: async () => ({ serviceId: 'svc-flyer' }) }))

import type { SupabaseClient } from '@supabase/supabase-js'
import { invalidateUserCache } from '@/lib/permissions/check'
import { serverFillTaskBilling } from '@/app/(dashboard)/dashboard/tasks/actions'
import { moveMyWork } from '@/app/(dashboard)/dashboard/my-work/actions'
import { ensureFlyerTask, setFlyerTaskPages } from '@/lib/whatsapp-listener/flyer-task'

const person = (id: string, designation: string | null, archived = false) => ({
  id, auth_id: `auth-${id}`, cqid: `CQID-${id}`, email: '', is_archived: archived, date_of_birth: null,
  designation: designation ? { id: designation, name: designation, is_admin: false } : null,
})
const grants = (designation: string, keys: string[]) =>
  keys.map(key => ({ designation_id: designation, allowed: true, permission: { key } }))

const signIn = (who: string | null) => { world.signedIn = who && `auth-${who}` }
const taskRow = (id: string) => world.tables.tasks.find(row => row.id === id)!
const price = (id: string) => {
  const row = taskRow(id)
  return [row.billing_amount, row.billing_amount_inr, row.currency]
}
const admin = () => database() as unknown as SupabaseClient

beforeEach(() => {
  vi.clearAllMocks()
  invalidateUserCache()
  world.signedIn = null
  world.writes = []
  world.tables = {
    employees: [
      person('creator', 'des-create'),
      person('editor', 'des-edit'),
      person('viewer', 'des-view'),
      person('designer', 'des-designer'),
      person('former', 'des-create', true),
      person('unassigned', null),
    ],
    designation_permissions: [
      ...grants('des-create', ['tasks.create']),
      ...grants('des-edit', ['tasks.edit']),
      // Every task and money key around the two that count.
      ...grants('des-view', [
        'tasks.view_all', 'tasks.view_pricing', 'tasks.assign', 'tasks.delete', 'tasks.trash',
        'contributions.edit', 'billing.edit', 'payroll.edit', 'requests.manage',
      ]),
      ...grants('des-designer', ['requests.work_own']),
    ],
    services: [
      { id: 'svc-poster', default_price: 50, default_currency: 'INR', pricing_type: 'fixed_per_creative' },
      { id: 'svc-flyer', default_price: 200, default_currency: 'INR', pricing_type: 'fixed_per_creative' },
      { id: 'svc-video', default_price: 9000, default_currency: 'INR', pricing_type: 'fixed_per_creative' },
    ],
    client_service_pricing: [
      { client_id: 'client-a', service_id: 'svc-poster', price: 40, currency: 'AED' },
      { client_id: 'client-b', service_id: 'svc-video', price: 7000, currency: 'INR' },
    ],
    exchange_rates: [{ currency: 'AED', rate_to_inr: 22.5 }],
    tasks: [{
      id: 'task-1', client_id: 'client-a', service_id: 'svc-poster', quantity: 3, task_date: '2026-11-20',
      billing_mode: null, billing_amount: 0, billing_amount_inr: 0, currency: 'INR',
    }],
  }
})

describe('serverFillTaskBilling, which any browser can call', () => {
  it.each([
    ['a request with nobody signed in', null, 'Not signed in.'],
    ['someone without tasks.create or tasks.edit', 'viewer', 'Permission denied.'],
    ['someone with no designation', 'unassigned', 'No designation assigned.'],
    ['an archived account that could create tasks', 'former', 'Your account is archived.'],
  ])('refuses %s', async (_case, who, error) => {
    signIn(who)
    expect(await serverFillTaskBilling('task-1')).toEqual({ ok: false, error })
    expect(world.writes).toEqual([])
    expect(after.recalcTaskCommissions).not.toHaveBeenCalled()
    expect(after.recomputeDerivedTask).not.toHaveBeenCalled()
  })

  it.each(['creator', 'editor'])('prices a new task for the %s and carries the price through', async who => {
    signIn(who)
    expect(await serverFillTaskBilling('task-1')).toEqual({ ok: true })
    // The client's own rate (AED 40) for each of the three on the task.
    expect(price('task-1')).toEqual([120, 2700, 'AED'])
    expect(after.recalcTaskCommissions).toHaveBeenCalledWith('task-1')
    expect(after.syncDraftInvoices).toHaveBeenCalledWith('task-1')
    expect(after.recalculatePayrollForMonth).toHaveBeenCalledWith({ month: 11, year: 2026, source: 'task_edit' })
    expect(after.invalidateAnalyticsForDates).toHaveBeenCalledWith(['2026-11-20'])
  })

  it('takes client, service and quantity from the task, whatever else is sent', async () => {
    signIn('creator')
    const anyArguments = serverFillTaskBilling as unknown as (...args: unknown[]) => Promise<unknown>
    await anyArguments('task-1', 'client-b', 'svc-video', 99)
    expect(price('task-1')).toEqual([120, 2700, 'AED'])
  })

  it.each([
    ['an agreed amount', { billing_amount: 90, billing_amount_inr: 90 }],
    ['an amount held only in rupees', { billing_amount: 0, billing_amount_inr: 500 }],
  ])('never replaces %s, even for someone who may edit tasks', async (_case, stored) => {
    signIn('editor')
    Object.assign(taskRow('task-1'), stored)
    expect(await serverFillTaskBilling('task-1')).toEqual({ ok: true })
    expect(world.writes).toEqual([])
    expect(after.recalcTaskCommissions).not.toHaveBeenCalled()
  })

  it.each([0, 750])('has a derived task (now ₹%i) worked out from its rule', async amount => {
    signIn('creator')
    Object.assign(taskRow('task-1'), { billing_mode: 'percent_of_services', billing_amount: amount, billing_amount_inr: amount })
    expect(await serverFillTaskBilling('task-1')).toEqual({ ok: true })
    expect(after.recomputeDerivedTask).toHaveBeenCalledWith(expect.anything(), 'task-1', 'rule saved')
    // The rule's own recompute is the only writer: no list price goes on top.
    expect(world.writes).toEqual([])
  })

  it('says so when there is no such task', async () => {
    signIn('creator')
    expect(await serverFillTaskBilling('task-9')).toEqual({ ok: false, error: 'Task not found.' })
    expect(world.writes).toEqual([])
  })
})

describe('server code still prices tasks', () => {
  it('the WhatsApp flyer job, with nobody signed in: one flyer, then by its pages', async () => {
    world.tables.social_calendar_items = [{ id: 'item-1', status: 'planned', task_id: null, request_id: null }]

    const taskId = await ensureFlyerTask(admin(), {
      itemId: 'item-1', clientId: 'client-a', title: 'Offer flyer', workDate: '2026-11-20',
      products: 6, offer: { start: '2026-11-21', end: null },
    })
    expect(price(taskId!)).toEqual([200, 200, 'INR'])

    const billed = await setFlyerTaskPages(admin(), taskId!, 3)
    expect(billed).toEqual({ changed: true, quantity: 3, amount: 600, currency: 'INR' })
    expect(price(taskId!)).toEqual([600, 600, 'INR'])
    expect(after.syncDraftInvoices).toHaveBeenLastCalledWith(taskId)
  })

  it('My Work, for a designer who may not ask the action themselves', async () => {
    world.tables.task_requests = [{
      id: 'req-1', ref_no: 7, title: 'Poster', description: null, status: 'approved', kind: null,
      assigned_employee_id: 'designer', promoted_task_id: null, client_id: 'client-a', service_id: 'svc-poster', due_date: '2026-11-21',
    }]
    signIn('designer')

    expect(await moveMyWork('req-1', 'working')).toMatchObject({ ok: true, data: { taskCreated: true, warning: undefined } })
    const made = world.tables.task_requests[0].promoted_task_id as string
    expect(price(made)).toEqual([40, 900, 'AED'])

    Object.assign(taskRow(made), { billing_amount: 0, billing_amount_inr: 0 })
    expect(await serverFillTaskBilling(made)).toEqual({ ok: false, error: 'Permission denied.' })
    expect(price(made)).toEqual([0, 0, 'AED'])
  })

  it('My Work, starting a calendar plan card', async () => {
    world.tables.social_calendar_items = [{
      id: 'item-2', title: 'Reel', caption: null, notes: null, scheduled_date: '2026-11-22', status: 'planned',
      service_id: 'svc-poster', assigned_employee_id: 'designer', request_id: null, task_id: null, task: null,
      calendar: { client_id: 'client-a' },
    }]
    signIn('designer')

    expect(await moveMyWork('item-2', 'working', 'plan')).toMatchObject({ ok: true, data: { taskCreated: true, warning: undefined } })
    expect(price(world.tables.social_calendar_items[0].task_id as string)).toEqual([40, 900, 'AED'])
  })
})
