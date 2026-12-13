import { describe, expect, it } from 'vitest'
import { manualStatusProblem } from './status'

describe('manualStatusProblem', () => {
  it('allows ordinary moves', () => {
    expect(manualStatusProblem('pending', 'done')).toBeNull()
    expect(manualStatusProblem('done', 'pending')).toBeNull()
    expect(manualStatusProblem('invoiced', 'invoiced')).toBeNull()
  })

  it('never moves an invoiced task by hand (it would be billed again)', () => {
    expect(manualStatusProblem('invoiced', 'done')).toMatch(/invoiced/)
    expect(manualStatusProblem('invoiced', 'pending')).toMatch(/invoiced/)
    expect(manualStatusProblem('invoiced', 'cancelled')).toMatch(/invoiced/)
  })

  it('never sets invoiced by hand', () => {
    expect(manualStatusProblem('done', 'invoiced')).toMatch(/invoice/)
  })
})
