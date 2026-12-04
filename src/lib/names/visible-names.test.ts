import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

/** A tiny stand-in for the two tables: who may see whom, and the people. */
const grants = [
  { viewer_id: 'boss', visible_id: 'noora' },
  { viewer_id: 'boss', visible_id: 'ajid' },
]
const people = [
  { id: 'noora', cqid: 'CQID005', name: ' Noora ' },
  { id: 'ajid', cqid: 'CQID004', name: 'Ajid Cholakkal' },
]
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const filters: [string, 'eq' | 'in', unknown][] = []
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push([c, 'eq', v]); return q },
        in: (c: string, v: unknown) => { filters.push([c, 'in', v]); return q },
        then: (resolve: (r: { data: unknown[]; error: null }) => void) => {
          const rows = (table === 'employees' ? people : grants) as Record<string, unknown>[]
          resolve({
            data: rows.filter(r => filters.every(([c, op, v]) => op === 'eq' ? r[c] === v : (v as unknown[]).includes(r[c]))),
            error: null,
          })
        },
      }
      return q
    },
  }),
}))

describe('nameSeenBy', () => {
  it('gives the name only to the viewers granted it', async () => {
    const { nameSeenBy } = await import('./visible-names')
    const named = await nameSeenBy(['boss', 'intern'], 'noora')
    expect(named.get('boss')).toBe('Noora')
    expect(named.has('intern')).toBe(false)
  })
  it('gives nothing when nobody was granted it', async () => {
    const { nameSeenBy } = await import('./visible-names')
    expect((await nameSeenBy(['intern'], 'noora')).size).toBe(0)
    expect((await nameSeenBy([], 'noora')).size).toBe(0)
  })
})

describe('loadVisibleNames', () => {
  it('maps the granted CQIDs to names', async () => {
    const { loadVisibleNames } = await import('./visible-names')
    expect(await loadVisibleNames('boss')).toEqual({ CQID005: 'Noora', CQID004: 'Ajid Cholakkal' })
    expect(await loadVisibleNames('intern')).toEqual({})
  })
})
