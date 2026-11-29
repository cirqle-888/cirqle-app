import { describe, expect, it } from 'vitest'
import { cleanLinks, linkFilter, missingLinks, otherLinksFilter, pickThread, type ThreadRow } from './work-thread'

const T = '11111111-1111-4111-8111-111111111111'
const R = '22222222-2222-4222-8222-222222222222'
const P = '33333333-3333-4333-8333-333333333333'

describe('links of a piece of work', () => {
  it('keeps only well-formed ids, so nothing can smuggle filter syntax', () => {
    expect(cleanLinks({ task_id: T.toUpperCase(), request_id: 'x,or(id.neq.0)', plan_item_id: null })).toEqual({ task_id: T })
  })

  it('matches a thread on any of the links', () => {
    expect(linkFilter({ task_id: T, request_id: R })).toBe(`request_id.eq.${R},task_id.eq.${T}`)
    expect(linkFilter({})).toBeNull()
  })

  it('names the links a kept thread still lacks', () => {
    expect(missingLinks({ request_id: R }, { request_id: R, task_id: T, plan_item_id: P })).toEqual({ task_id: T, plan_item_id: P })
    expect(missingLinks({ request_id: R, task_id: T }, { request_id: R, task_id: T })).toEqual({})
  })

  it('keeps a thread alive under its other records when one is deleted', () => {
    expect(otherLinksFilter('request_id')).toBe('plan_item_id.not.is.null,task_id.not.is.null')
  })
})

const thread = (id: string, created_at: string, archived_at: string | null = null): ThreadRow =>
  ({ id, type: 'request', archived_at, created_at })

describe('choosing the thread the work keeps', () => {
  it('is nothing when there is none', () => {
    expect(pickThread([])).toBeNull()
  })

  it('keeps the oldest live thread and folds the other live ones into it', () => {
    const got = pickThread([thread('b', '2026-11-02'), thread('a', '2026-11-01'), thread('c', '2026-11-03')])
    expect(got?.keep.id).toBe('a')
    expect(got?.extras.map(t => t.id)).toEqual(['b', 'c'])
  })

  it('prefers a live thread to an older archived one, and leaves archived ones alone', () => {
    const got = pickThread([thread('old', '2026-10-01', '2026-10-20'), thread('live', '2026-11-01')])
    expect(got?.keep.id).toBe('live')
    expect(got?.extras).toEqual([])
  })

  it('revives the oldest when every thread is archived, folding nothing', () => {
    const got = pickThread([thread('b', '2026-11-02', '2026-11-10'), thread('a', '2026-11-01', '2026-11-09')])
    expect(got?.keep.id).toBe('a')
    expect(got?.extras).toEqual([])
  })
})
