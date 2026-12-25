/**
 * The request mirror: a task's status copied to the request it was made from.
 * The mirror itself is finished before the caller goes on; only the client's
 * email waits for the response to go.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requests: [] as Record<string, unknown>[],
  updateError: null as null | { message: string },
  updates: [] as Record<string, unknown>[],
  /** false = outside a request, where `after` throws. */
  inRequest: true,
  deferred: [] as (() => unknown)[],
  notify: vi.fn(async () => {}),
  log: vi.fn(async () => {}),
}))

vi.mock('next/server', () => ({
  after: (fn: () => unknown) => {
    if (!h.inRequest) throw new Error('`after` was called outside a request scope')
    h.deferred.push(fn)
  },
}))
vi.mock('@/lib/requests/notify', () => ({ notifyRequesterStatus: h.notify }))
vi.mock('@/lib/requests/core', async original => ({
  ...await original<typeof import('@/lib/requests/core')>(),
  logRequestActivity: h.log,
}))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: async () => ({ data: h.requests, error: null }) }),
      update: (row: Record<string, unknown>) => ({
        eq: async () => { h.updates.push(row); return { error: h.updateError } },
      }),
    }),
  }),
}))

import { syncRequestStatusFromTask } from './task-sync'

const request = (status: string) => ({
  id: 'req-1', ref_no: 12, title: 'Poster', status, source: 'client', track_token: 'tok',
  client_id: 'c1', agency_id: null, submitter_email: 'client@example.com',
})

beforeEach(() => {
  h.requests = [request('in_progress')]
  h.updateError = null
  h.updates = []
  h.inRequest = true
  h.deferred = []
  h.notify.mockClear()
  h.log.mockClear()
})

describe('syncRequestStatusFromTask', () => {
  it('has moved the request and written its timeline by the time it returns', async () => {
    await syncRequestStatusFromTask('task-1', 'delivered')
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0]).toMatchObject({ status: 'delivered' })
    expect(h.log).toHaveBeenCalledTimes(1)
  })

  it('hands the client email to run after the response, and does not send it before', async () => {
    await syncRequestStatusFromTask('task-1', 'delivered')
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.deferred).toHaveLength(1)
    await h.deferred[0]()
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ id: 'req-1' }), 'delivered')
  })

  it('sends the email itself where there is no response to wait for', async () => {
    h.inRequest = false
    await syncRequestStatusFromTask('task-1', 'done')
    expect(h.updates[0]).toMatchObject({ status: 'completed' })
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ id: 'req-1' }), 'completed')
  })

  it('emails nobody about a status that is not a milestone', async () => {
    h.requests = [request('submitted')]
    await syncRequestStatusFromTask('task-1', 'in_progress')
    expect(h.updates[0]).toMatchObject({ status: 'in_progress' })
    expect(h.deferred).toHaveLength(0)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('writes no timeline entry and sends no email when the status was not saved', async () => {
    h.updateError = { message: 'timeout' }
    await syncRequestStatusFromTask('task-1', 'delivered')
    expect(h.log).not.toHaveBeenCalled()
    expect(h.deferred).toHaveLength(0)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('leaves a request alone that is already there, or closed', async () => {
    h.requests = [request('delivered'), { ...request('rejected'), id: 'req-2' }]
    await syncRequestStatusFromTask('task-1', 'delivered')
    expect(h.updates).toHaveLength(0)
    expect(h.deferred).toHaveLength(0)
  })

  it('never throws, so a caller can await it', async () => {
    h.requests = null as unknown as Record<string, unknown>[]
    await expect(syncRequestStatusFromTask('task-1', 'delivered')).resolves.toBeUndefined()
  })
})
