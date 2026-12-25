import { describe, it, expect } from 'vitest'
import { checkSectionPatch } from './sections'
import { checkCorrection, staleFields } from './corrections'
import { historyLabel } from './history'

const ctx = { hasAccount: false, currentSalaryType: 'fixed', salaryDaySupported: false }

describe('section patches', () => {
  it('a phone edit writes only the phone', () => {
    expect(checkSectionPatch('contact', { phone: '+971 50 123 4567' }, ctx)).toEqual({ ok: true, patch: { phone: '+971 501234567' } })
  })
  it('refuses a field from another section instead of dropping it', () => {
    const r = checkSectionPatch('contact', { phone: '+91 9876543210', base_salary: 1 }, ctx)
    expect(r.ok).toBe(false)
  })
  it('null clears, absent leaves alone', () => {
    expect(checkSectionPatch('personal', { emergency_contact_phone: null }, ctx)).toEqual({ ok: true, patch: { emergency_contact_phone: null } })
    expect(checkSectionPatch('personal', {}, ctx).ok).toBe(false)
  })
  it('a phone without a country code is refused', () => {
    expect(checkSectionPatch('contact', { phone: '9876543210' }, ctx).ok).toBe(false)
  })
  it('the sign-in email of a registered person is not edited here', () => {
    expect(checkSectionPatch('contact', { email: 'new@example.test' }, { ...ctx, hasAccount: true }).ok).toBe(false)
    expect(checkSectionPatch('contact', { email: ' New@Example.test ' }, ctx)).toEqual({ ok: true, patch: { email: 'new@example.test' } })
  })
  it('zero pay is kept, negatives refused, legacy type kept only unchanged', () => {
    expect(checkSectionPatch('pay', { base_salary: 0 }, ctx)).toEqual({ ok: true, patch: { base_salary: 0 } })
    expect(checkSectionPatch('pay', { base_salary: -1 }, ctx).ok).toBe(false)
    expect(checkSectionPatch('pay', { salary_type: 'fixed_percentage' }, ctx).ok).toBe(false)
    expect(checkSectionPatch('pay', { salary_type: 'fixed_percentage' }, { ...ctx, currentSalaryType: 'fixed_percentage' }).ok).toBe(true)
  })
  it('pay day only when the column exists, 1 to 31', () => {
    expect(checkSectionPatch('pay', { salary_day: 5 }, ctx).ok).toBe(false)
    const on = { ...ctx, salaryDaySupported: true }
    expect(checkSectionPatch('pay', { salary_day: 5 }, on)).toEqual({ ok: true, patch: { salary_day: 5 } })
    expect(checkSectionPatch('pay', { salary_day: 32 }, on).ok).toBe(false)
  })
})

describe('corrections', () => {
  const current = { phone: '+91 9876543210', date_of_birth: '1995-04-02', emergency_contact_name: null, emergency_contact_phone: null }
  it('stores from and to for changed fields only', () => {
    const r = checkCorrection({ phone: '+91 98765 43211', date_of_birth: '1995-04-02' }, current)
    expect(r).toEqual({ ok: true, fields: { phone: { from: '+91 9876543210', to: '+91 9876543211' } } })
  })
  it('refuses fields outside the allowed list', () => {
    expect(checkCorrection({ base_salary: '9' }, current).ok).toBe(false)
    expect(checkCorrection({ designation_id: 'x' }, current).ok).toBe(false)
  })
  it('refuses a request that changes nothing', () => {
    expect(checkCorrection({ phone: '+91 9876543210' }, current).ok).toBe(false)
  })
  it('detects a stale request', () => {
    const fields = { phone: { from: '+91 9876543210', to: '+91 9876543211' } }
    expect(staleFields(fields, current)).toEqual([])
    expect(staleFields(fields, { ...current, phone: '+91 9000000000' })).toEqual(['phone'])
  })
})

describe('history labels', () => {
  it('tells a restore from a new record and never echoes values', () => {
    expect(historyLabel('employee_created', { event: 'restored_from_archive' })).toBe('Restored from archive')
    expect(historyLabel('employee_created', { name: 'x', base_salary: 1 })).toBe('Added')
    expect(historyLabel('edited', { section: 'contact' })).toBe('Contact details updated')
    expect(historyLabel('something_new', null)).toBe('Updated')
  })
})
