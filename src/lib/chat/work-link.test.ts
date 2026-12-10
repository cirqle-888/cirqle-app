import { describe, expect, it } from 'vitest'
import { readWorkRef, requestStatusAfter, taskStatusAfter } from './work-link'

describe('taskStatusAfter', () => {
  it('a file starts new work and leaves started work alone', () => {
    expect(taskStatusAfter('started', 'pending')).toBe('in_progress')
    expect(taskStatusAfter('started', 'in_progress')).toBeNull()
    expect(taskStatusAfter('started', 'delivered')).toBeNull()
  })
  it('approve delivers; needs changes opens it again', () => {
    expect(taskStatusAfter('approved', 'in_progress')).toBe('delivered')
    expect(taskStatusAfter('approved', 'pending')).toBe('delivered')
    expect(taskStatusAfter('changes', 'delivered')).toBe('in_progress')
  })
  it('never touches finished, billed or cancelled work', () => {
    for (const from of ['done', 'invoiced', 'paid', 'cancelled']) {
      for (const event of ['started', 'approved', 'changes'] as const) expect(taskStatusAfter(event, from)).toBeNull()
    }
  })
})

describe('requestStatusAfter', () => {
  it('follows the same steps for a request with no task', () => {
    expect(requestStatusAfter('started', 'submitted')).toBe('in_progress')
    expect(requestStatusAfter('started', 'in_progress')).toBeNull()
    expect(requestStatusAfter('approved', 'in_progress')).toBe('delivered')
    expect(requestStatusAfter('changes', 'delivered')).toBe('revision_requested')
  })
  it('leaves closed requests alone', () => {
    for (const from of ['completed', 'rejected', 'archived', 'cancelled']) {
      for (const event of ['started', 'approved', 'changes'] as const) expect(requestStatusAfter(event, from)).toBeNull()
    }
  })
})

describe('readWorkRef', () => {
  it('reads a well-formed link and rejects anything else', () => {
    expect(readWorkRef({ work: { kind: 'task', id: 'a', label: '#1 Flyer' } })).toEqual({ kind: 'task', id: 'a', label: '#1 Flyer' })
    expect(readWorkRef({ work: { kind: 'invoice', id: 'a' } })).toBeNull()
    expect(readWorkRef({})).toBeNull()
    expect(readWorkRef(null)).toBeNull()
  })
})

describe('the Work panel', () => {
  it('offers Start only for work that is neither started nor a task yet', async () => {
    const { canStartWork, isOpenWork } = await import('./work-link')
    expect(canStartWork('plan', 'planned')).toBe(true)
    expect(canStartWork('request', 'submitted')).toBe(true)
    expect(canStartWork('request', 'in_progress')).toBe(false)
    expect(canStartWork('task', 'pending')).toBe(false)
    expect(isOpenWork('in_progress')).toBe(true)
    expect(isOpenWork('planned')).toBe(true)
    expect(isOpenWork('delivered')).toBe(false)
    expect(isOpenWork('done')).toBe(false)
  })
})
