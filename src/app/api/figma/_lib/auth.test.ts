import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({}) }))

import { figmaTokenFor, figmaTokenSubject } from './auth'

describe('Cirqle Studio plugin tokens', () => {
  const secret = 'workspace-secret'
  const id = '7b1f8a52-1111-4222-8333-944445555666'

  it('round-trips the employee id', () => {
    const t = figmaTokenFor(id, secret)!
    expect(t.startsWith('cs1.')).toBe(true)
    expect(figmaTokenSubject(t, secret)).toBe(id)
  })

  it('refuses the raw workspace secret, a tampered id and a rotated secret', () => {
    const t = figmaTokenFor(id, secret)!
    expect(figmaTokenSubject(secret, secret)).toBeNull()
    expect(figmaTokenSubject(t.replace(id, '00000000-0000-4000-8000-000000000000'), secret)).toBeNull()
    expect(figmaTokenSubject(t, 'rotated-secret')).toBeNull()
  })

  it('fails closed when the secret is unset', () => {
    expect(figmaTokenFor(id, '')).toBeNull()
    expect(figmaTokenSubject(figmaTokenFor(id, secret)!, '')).toBeNull()
  })
})
