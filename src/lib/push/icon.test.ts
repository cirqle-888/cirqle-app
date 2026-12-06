import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { personIconSpec, pushIconPath, readPushIcon, roomIconSpec, signPushIcon } from './icon'

const STORAGE = 'https://proj.supabase.co'
const EMP = '0b9f1c1e-1111-4222-8333-444455556666'
const PHOTO = `${STORAGE}/storage/v1/object/public/company-branding/avatars/${EMP}/pic.webp`

beforeEach(() => {
  vi.stubEnv('PUSH_ICON_SECRET', 'test-secret')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', STORAGE)
})

describe('push icon token', () => {
  it('reads back exactly what was signed', () => {
    const spec = { a: PHOTO, l: '07', c: 3 }
    expect(readPushIcon(signPushIcon(spec))).toEqual(spec)
  })

  it('refuses a token whose contents were changed', () => {
    const token = signPushIcon({ a: null, l: '07', c: 3 })!
    const [, sig] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ a: 'https://evil.example/x.png', l: '07', c: 3 })).toString('base64url')
    expect(readPushIcon(`${forged}.${sig}`)).toBeNull()
  })

  it('refuses a token signed with another key, and rubbish', () => {
    const token = signPushIcon({ a: null, l: '07', c: 3 })!
    vi.stubEnv('PUSH_ICON_SECRET', 'another-secret')
    expect(readPushIcon(token)).toBeNull()
    expect(readPushIcon('')).toBeNull()
    expect(readPushIcon('abc')).toBeNull()
    expect(readPushIcon(`${'x'.repeat(800)}.sig`)).toBeNull()
  })

  it('gives no address when there is no key to sign with', () => {
    vi.stubEnv('PUSH_ICON_SECRET', '')
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '')
    expect(pushIconPath({ a: null, l: '07', c: 3 })).toBeNull()
  })

  it('the address ends in .png and stays small enough for a push', () => {
    const path = pushIconPath(personIconSpec('CQID007', PHOTO))!
    expect(path.startsWith('/api/push-icon/')).toBe(true)
    expect(path.endsWith('.png')).toBe(true)
    expect(path.length).toBeLessThan(500)
  })
})

describe('personIconSpec', () => {
  it('shows the end of the CQID, never a name', () => {
    expect(personIconSpec('CQID007', null)).toEqual({ a: null, l: '07', c: 7 })
    expect(personIconSpec('CQID123', 'preset:4')).toEqual({ a: 'preset:4', l: '23', c: 123 % 8 })
  })

  it('keeps an uploaded photo from our own storage and drops any other address', () => {
    expect(personIconSpec('CQID007', PHOTO).a).toBe(PHOTO)
    expect(personIconSpec('CQID007', 'https://evil.example/a.png').a).toBeNull()
    expect(personIconSpec('CQID007', PHOTO.replace(STORAGE, 'https://other.supabase.co')).a).toBeNull()
  })

  it('copes with a missing CQID', () => {
    expect(personIconSpec(null, null)).toEqual({ a: null, l: '?', c: 0 })
  })
})

describe('roomIconSpec', () => {
  it('a channel shows #, another room its first character', () => {
    expect(roomIconSpec('c1', 'channel', 'general').l).toBe('#')
    expect(roomIconSpec('c1', 'group', 'design team').l).toBe('D')
    expect(roomIconSpec('c1', 'group', 'കൂട്ടം').l).toBe('ക')
    expect(roomIconSpec('c1', 'group', null).l).toBe('#')
  })

  it('a room keeps its colour', () => {
    expect(roomIconSpec('abc', 'group', 'x').c).toBe(roomIconSpec('abc', 'group', 'y').c)
    expect(roomIconSpec('abc', 'group', 'x').c).toBeLessThan(8)
  })
})
