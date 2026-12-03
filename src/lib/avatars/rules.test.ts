import { describe, expect, it } from 'vitest'
import { avatarStoragePath, isAllowedAvatar, shownAvatar, uploadedAvatarOwner } from './rules'

const ORIGIN = 'https://abc.supabase.co'
const ME = '7b1f2c7e-0000-4000-8000-000000000001'
const OTHER = '7b1f2c7e-0000-4000-8000-000000000002'
const urlOf = (id: string) => `${ORIGIN}/storage/v1/object/public/company-branding/${avatarStoragePath(id, 'f1')}`

describe('avatar rules', () => {
  it('accepts no picture, an illustration, and my own upload', () => {
    expect(isAllowedAvatar(null, ME, ORIGIN)).toBe(true)
    expect(isAllowedAvatar('preset:3', ME, ORIGIN)).toBe(true)
    expect(isAllowedAvatar(urlOf(ME), ME, ORIGIN)).toBe(true)
  })

  it("refuses someone else's upload, another site, and anything odd", () => {
    expect(isAllowedAvatar(urlOf(OTHER), ME, ORIGIN)).toBe(false)
    expect(isAllowedAvatar('https://example.com/me.jpg', ME, ORIGIN)).toBe(false)
    expect(isAllowedAvatar(urlOf(ME).replace(ORIGIN, 'https://evil.example'), ME, ORIGIN)).toBe(false)
    expect(isAllowedAvatar(`${urlOf(ME)}?x=1`, ME, ORIGIN)).toBe(false)
    expect(isAllowedAvatar(urlOf(ME).replace('https://', 'http://'), ME, ORIGIN)).toBe(false)
    expect(isAllowedAvatar('preset:9', ME, ORIGIN)).toBe(false)
    expect(isAllowedAvatar(`${ORIGIN}/storage/v1/object/public/company-branding/logo/x.png`, ME, ORIGIN)).toBe(false)
  })

  it('knows whose upload an address is', () => {
    expect(uploadedAvatarOwner(urlOf(OTHER), ORIGIN)).toBe(OTHER)
    expect(uploadedAvatarOwner('preset:1', ORIGIN)).toBeNull()
  })

  it('shows only what it accepts', () => {
    expect(shownAvatar('preset:2', ORIGIN)).toBe('preset:2')
    expect(shownAvatar(urlOf(ME), ORIGIN)).toBe(urlOf(ME))
    expect(shownAvatar('https://example.com/me.jpg', ORIGIN)).toBeNull()
    expect(shownAvatar(null, ORIGIN)).toBeNull()
  })
})
