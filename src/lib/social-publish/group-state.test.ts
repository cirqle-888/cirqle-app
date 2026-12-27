import { describe, expect, it } from 'vitest'
import { groupIsDone } from './group-state'

describe('when a publish group is done', () => {
  it('once every delivery that was not cancelled is out', () => {
    expect(groupIsDone(['published'])).toBe(true)
    expect(groupIsDone(['published', 'published'])).toBe(true)
    expect(groupIsDone(['published', 'cancelled'])).toBe(true)
  })

  it('not while one is still waiting, being sent, failed or held for a person', () => {
    for (const other of ['scheduled', 'publishing', 'failed', 'needs_review', 'manual_required', 'draft', 'awaiting_approval']) {
      expect(groupIsDone(['published', other])).toBe(false)
    }
  })

  it('not when nothing live is left', () => {
    expect(groupIsDone([])).toBe(false)
    expect(groupIsDone(['cancelled', 'cancelled'])).toBe(false)
  })
})
