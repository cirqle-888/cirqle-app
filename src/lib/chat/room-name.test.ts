import { describe, expect, it } from 'vitest'
import { roomTitle, standardRoomName } from './room-name'
import { roomSlug } from './mention-render'

describe('roomTitle', () => {
  it('turns dashed lowercase names into words with capitals', () => {
    expect(roomTitle('design-team')).toBe('Design Team')
    expect(roomTitle('social_media--cirqle')).toBe('Social Media Cirqle')
    expect(roomTitle('#general')).toBe('General')
    expect(roomTitle('q4-2026-plan')).toBe('Q4 2026 Plan')
  })
  it('writes short forms in capitals and keeps joining words small', () => {
    expect(roomTitle('seo-and-smm-updates')).toBe('SEO and SMM Updates')
    expect(roomTitle('the-hr-desk')).toBe('The HR Desk')
  })
  it('keeps words someone typed with capitals', () => {
    expect(roomTitle('iOS-app')).toBe('iOS App')
    expect(roomTitle("McDonald's launch")).toBe("McDonald's Launch")
    expect(roomTitle('Pulari Restaurant & Bakes')).toBe('Pulari Restaurant & Bakes')
  })
  it('handles nothing', () => {
    expect(roomTitle(null)).toBe('')
    expect(roomTitle('  - ')).toBe('')
  })
  it('keeps #mentions of older rooms working', () => {
    for (const old of ['design-team', 'seo_updates', 'pulari-restaurant-bakes']) {
      expect(roomSlug(roomTitle(old))).toBe(roomSlug(old))
    }
  })
})

describe('standardRoomName', () => {
  it('saves the shown form, trimmed to 60 characters', () => {
    expect(standardRoomName('  financial-planning ')).toBe('Financial Planning')
    expect(standardRoomName('x'.repeat(80))).toHaveLength(60)
  })
})
