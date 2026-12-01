import { describe, it, expect } from 'vitest'
import { CATEGORY_IDS } from './types'
import { TEMPLATES } from './templates'
import {
  GROUPS_BY_DEPARTMENT, GROUPS_BY_TEAM, OPEN_SCOPE, STRICT_GROUPS, canSeeSaved, canUseClient, canUseGroup, groupsFor, shortList,
  type StudioScope,
} from './departments'

/** The departments the service_categories migrations create (their slugs never change on a rename). */
const SEEDED = [
  'offer-flyers', 'social-media', 'print-collateral', 'branding-identity', 'paid-advertising',
  'digital-setup', 'video', 'general-design', 'personalised-gifts',
]

describe('template groups by department', () => {
  it('covers every department the app starts with, using real groups only', () => {
    expect(Object.keys(GROUPS_BY_DEPARTMENT).sort()).toEqual([...SEEDED].sort())
    for (const groups of Object.values(GROUPS_BY_DEPARTMENT))
      for (const g of groups) expect(CATEGORY_IDS).toContain(g)
  })

  it('gives each department its own work, plus Fix & Reuse for everyone, in the usual order', () => {
    expect(groupsFor(['social-media'])).toEqual(['social', 'ad', 'agency', 'fix'])
    expect(groupsFor(['offer-flyers'])).toEqual(['flyer', 'fix'])
    expect(groupsFor(['video'])).toEqual(['ad', 'film', 'product', 'agency', 'fix'])
    expect(groupsFor(['digital-setup'])).toEqual(['website', 'fix'])
    expect(groupsFor(['branding-identity'])).toEqual(['agency', 'brand', 'fix'])
  })

  it('joins the groups of every department a person is in', () => {
    expect(groupsFor(['offer-flyers', 'video'])).toEqual(['flyer', 'ad', 'film', 'product', 'agency', 'fix'])
  })

  it('is strict: a department this list does not know adds nothing, and never opens every group', () => {
    expect(groupsFor(['social-media', 'a-department-added-later'])).toEqual(['social', 'ad', 'agency', 'fix'])
    // No department on the list at all: no answer, so the caller falls back to STRICT_GROUPS.
    expect(groupsFor(null)).toBeNull()
    expect(groupsFor([])).toBeNull()
    expect(groupsFor(['a-department-added-later'])).toBeNull()
    expect(STRICT_GROUPS).toEqual(['fix'])
  })

  it('keeps the groups no department owns for admins and people who see every client', () => {
    const owned = new Set([...Object.values(GROUPS_BY_DEPARTMENT), ...Object.values(GROUPS_BY_TEAM)].flat())
    for (const g of ['sales', 'accounts', 'ops'] as const) expect(owned.has(g), g).toBe(false)
  })

  it('every department still has templates to pick from', () => {
    for (const slug of SEEDED)
      expect(TEMPLATES.some(t => groupsFor([slug])!.includes(t.category)), slug).toBe(true)
  })
})

describe('template groups by team (Departments & Brands)', () => {
  it('uses real groups, and every team still has templates', () => {
    for (const [slug, groups] of Object.entries(GROUPS_BY_TEAM)) {
      for (const g of groups) expect(CATEGORY_IDS).toContain(g)
      expect(TEMPLATES.some(t => groupsFor([slug], GROUPS_BY_TEAM)!.includes(t.category)), slug).toBe(true)
    }
  })

  it('gives each team its own work', () => {
    expect(groupsFor(['social-media-creative'], GROUPS_BY_TEAM)).toEqual(['social', 'ad', 'product', 'agency', 'fix'])
    expect(groupsFor(['cirqle-flyers'], GROUPS_BY_TEAM)).toEqual(['flyer', 'fix'])
    expect(groupsFor(['memoura'], GROUPS_BY_TEAM)).toEqual(['social', 'product', 'fix'])
  })

  it('a team not on the list adds nothing; with no listed team at all, the departments decide', () => {
    expect(groupsFor(['cirqle-flyers', 'a-team-added-later'], GROUPS_BY_TEAM)).toEqual(['flyer', 'fix'])
    expect(groupsFor(['a-team-added-later'], GROUPS_BY_TEAM)).toBeNull()
  })
})

describe('shortList', () => {
  it('keeps a long list of departments to one line', () => {
    expect(shortList(['A'])).toBe('A')
    expect(shortList(['A', 'B', 'C'])).toBe('A, B, C')
    expect(shortList(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C and 2 more')
  })
})

describe('what a narrowed person can use', () => {
  const scope: StudioScope = { clientIds: new Set(['mine']), groups: ['social', 'fix'], departments: ['Social Media'] }

  it('only their clients, and always "no client"', () => {
    expect(canUseClient(scope, 'mine')).toBe(true)
    expect(canUseClient(scope, 'theirs')).toBe(false)
    expect(canUseClient(scope, null)).toBe(true)
    expect(canUseClient(OPEN_SCOPE, 'theirs')).toBe(true)
  })

  it('only their groups', () => {
    expect(canUseGroup(scope, 'social')).toBe(true)
    expect(canUseGroup(scope, 'flyer')).toBe(false)
    expect(canUseGroup(OPEN_SCOPE, 'flyer')).toBe(true)
  })

  it('a saved prompt needs both: their client and a template of their groups', () => {
    const known = [{ key: 'post', category: 'social' }, { key: 'flyer', category: 'flyer' }]
    expect(canSeeSaved(scope, { client_id: 'mine', template_key: 'post' }, known)).toBe(true)
    expect(canSeeSaved(scope, { client_id: null, template_key: 'post' }, known)).toBe(true)
    expect(canSeeSaved(scope, { client_id: 'theirs', template_key: 'post' }, known)).toBe(false)
    expect(canSeeSaved(scope, { client_id: 'mine', template_key: 'flyer' }, known)).toBe(false)
    // A template deleted since: the client decides.
    expect(canSeeSaved(scope, { client_id: 'mine', template_key: 'gone' }, known)).toBe(true)
    expect(canSeeSaved(scope, { client_id: 'theirs', template_key: 'gone' }, known)).toBe(false)
  })
})
