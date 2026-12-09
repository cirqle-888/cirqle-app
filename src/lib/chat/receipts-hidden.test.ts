import { describe, expect, it } from 'vitest'
import { hiddenReaders } from './receipts-hidden'

const office = new Set(['admin1', 'office1'])
const base = { viewerIsAdmin: false, officeSide: office }

describe('hiddenReaders', () => {
  it('hides nothing without rules', () => {
    expect([...hiddenReaders({ ...base, rules: [], viewerId: 'd1', viewerDepartments: new Set(['social']) })]).toEqual([])
  })
  it('a department rule hides the office side from its people', () => {
    const rules = [{ subjectType: 'department' as const, subjectId: 'social' }]
    expect([...hiddenReaders({ ...base, rules, viewerId: 'd1', viewerDepartments: new Set(['social']) })].sort()).toEqual(['admin1', 'office1'])
    expect([...hiddenReaders({ ...base, rules, viewerId: 'd2', viewerDepartments: new Set(['flyers']) })]).toEqual([])
  })
  it('a person rule applies to that person only', () => {
    const rules = [{ subjectType: 'employee' as const, subjectId: 'd2' }]
    expect(hiddenReaders({ ...base, rules, viewerId: 'd2', viewerDepartments: new Set() }).size).toBe(2)
    expect(hiddenReaders({ ...base, rules, viewerId: 'd1', viewerDepartments: new Set() }).size).toBe(0)
  })
  it('the office side and admins always see', () => {
    const rules = [{ subjectType: 'department' as const, subjectId: 'social' }]
    expect(hiddenReaders({ ...base, rules, viewerId: 'office1', viewerDepartments: new Set(['social']) }).size).toBe(0)
    expect(hiddenReaders({ ...base, rules, viewerId: 'x', viewerIsAdmin: true, viewerDepartments: new Set(['social']) }).size).toBe(0)
  })
})
