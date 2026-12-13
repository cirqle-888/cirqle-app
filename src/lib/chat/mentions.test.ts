import { describe, it, expect } from 'vitest'
import { departmentSlug, mentionsHandle } from './mentions'

it('writes a department as a mention', () => {
  expect(departmentSlug('Social Media')).toBe('social-media')
  expect(departmentSlug('  Print & Offer Flyers ')).toBe('print-offer-flyers')
})

describe('mentionsHandle', () => {
  it('matches a whole @handle only', () => {
    expect(mentionsHandle('hi @design.', 'design')).toBe(true)
    expect(mentionsHandle('(@ab12) look', 'AB12')).toBe(true)
    expect(mentionsHandle('send it to studio@design.in', 'design')).toBe(false)
    expect(mentionsHandle('@design-ops please', 'design')).toBe(false)
    expect(mentionsHandle('@ab123', 'ab12')).toBe(false)
    expect(mentionsHandle('@everyone', '')).toBe(false)
  })
})
