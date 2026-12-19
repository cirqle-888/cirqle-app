import { describe, expect, it } from 'vitest'
import { FETCH_LINK_MINUTES, makeFetchQuery, readFetchQuery } from './fetch-link'

const key = Buffer.from('k'.repeat(32))
const E = '11111111-1111-4111-8111-111111111111'
const C = '22222222-2222-4222-8222-222222222222'
const NOW = Date.parse('2026-12-20T10:00:00Z')

describe('push fetch link', () => {
  it('reads back who and which chat it is for', () => {
    const q = new URLSearchParams(makeFetchQuery(key, E, C, NOW))
    expect(readFetchQuery(key, q, NOW + 60_000)).toEqual({ employeeId: E, conversationId: C })
  })
  it('stops working after its time', () => {
    const q = new URLSearchParams(makeFetchQuery(key, E, C, NOW))
    expect(readFetchQuery(key, q, NOW + (FETCH_LINK_MINUTES + 1) * 60_000)).toBeNull()
  })
  it('refuses a link changed in any part, or signed with another key', () => {
    const q = new URLSearchParams(makeFetchQuery(key, E, C, NOW))
    const other = new URLSearchParams(q); other.set('c', E)
    expect(readFetchQuery(key, other, NOW)).toBeNull()
    const later = new URLSearchParams(q); later.set('x', String(Number(q.get('x')) + 60))
    expect(readFetchQuery(key, later, NOW)).toBeNull()
    expect(readFetchQuery(Buffer.from('z'.repeat(32)), q, NOW)).toBeNull()
  })
  it('refuses a link that claims to last far longer than any we make', () => {
    const x = String(Math.floor(NOW / 1000) + 24 * 3600)
    const q = new URLSearchParams({ e: E, c: C, x, s: 'whatever' })
    expect(readFetchQuery(key, q, NOW)).toBeNull()
  })
  it('refuses rubbish', () => {
    expect(readFetchQuery(key, new URLSearchParams('e=1&c=2&x=3&s=4'), NOW)).toBeNull()
    expect(readFetchQuery(key, new URLSearchParams(''), NOW)).toBeNull()
  })
})
