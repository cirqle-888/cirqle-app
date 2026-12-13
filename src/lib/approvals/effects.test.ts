import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  task: null as null | { id: string; task_number: number; status: string },
  setTaskStatus: vi.fn(async () => ({ ok: true })),
  deletedFilter: false,
}))

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    const q = {
      select: () => q,
      eq: () => q,
      is: (col: string) => { if (col === 'deleted_at') mocks.deletedFilter = true; return q },
      maybeSingle: async () => ({ data: mocks.task }),
    }
    return { from: () => q }
  },
}))
vi.mock('@/lib/mcp/ops-actions', () => ({ setTaskStatus: mocks.setTaskStatus }))

import { approvalEffects } from './effects'

describe('task_completion approval effect', () => {
  beforeEach(() => { mocks.setTaskStatus.mockClear(); mocks.deletedFilter = false })

  it('closes the task through the shared status path, so billing and the request follow', async () => {
    mocks.task = { id: 't1', task_number: 512, status: 'delivered' }
    await approvalEffects.task_completion({ entityId: 't1', decision: 'approved', decidedBy: 'e1' })
    expect(mocks.setTaskStatus).toHaveBeenCalledWith(expect.anything(), 512, 'done', { actorId: 'e1', via: 'Approval' })
    expect(mocks.deletedFilter).toBe(true)
  })

  it('leaves a task that already moved on, or is already at the target status, alone', async () => {
    mocks.task = { id: 't1', task_number: 512, status: 'invoiced' }
    await approvalEffects.task_completion({ entityId: 't1', decision: 'approved', decidedBy: 'e1' })
    mocks.task = { id: 't1', task_number: 512, status: 'in_progress' }
    await approvalEffects.task_completion({ entityId: 't1', decision: 'rejected', decidedBy: 'e1' })
    expect(mocks.setTaskStatus).not.toHaveBeenCalled()
  })

  it('does nothing for a deleted (not found) task', async () => {
    mocks.task = null
    await approvalEffects.task_completion({ entityId: 't1', decision: 'approved', decidedBy: 'e1' })
    expect(mocks.setTaskStatus).not.toHaveBeenCalled()
  })
})
