import { afterEach, describe, expect, it } from 'vitest'
import { displayEmployee, employeeTooltip, nameFor, setVisibleNames } from './employee-display'

afterEach(() => setVisibleNames({}))

describe('displayEmployee', () => {
  it('shows the CQID when nothing is mapped, whatever the row carries', () => {
    expect(displayEmployee({ cqid: 'CQID007', name: 'Real Name' })).toBe('CQID007')
    expect(displayEmployee({ cqid: 'CQID007' }, { revealNames: true, canReveal: true })).toBe('CQID007')
    expect(displayEmployee(null)).toBe('—')
  })
  it('shows the name only for a CQID the viewer was granted', () => {
    setVisibleNames({ CQID007: 'Asha' })
    expect(displayEmployee({ cqid: 'CQID007', name: 'Something else' })).toBe('Asha')
    expect(displayEmployee({ cqid: 'CQID008', name: 'Not granted' })).toBe('CQID008')
    expect(nameFor('CQID007')).toBe('Asha')
    expect(nameFor('CQID008')).toBe('CQID008')
  })
  it('offers the CQID as a tooltip only when a name is shown', () => {
    expect(employeeTooltip({ cqid: 'CQID007' })).toBe('')
    setVisibleNames({ CQID007: 'Asha' })
    expect(employeeTooltip({ cqid: 'CQID007' })).toBe('CQID007')
  })
  it('clears when the mapping is withdrawn', () => {
    setVisibleNames({ CQID007: 'Asha' })
    setVisibleNames(null)
    expect(nameFor('CQID007')).toBe('CQID007')
  })
})
