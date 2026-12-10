import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { KEY_MISSING, VaultError, boundTo, open, parseVaultKey, seal } from './cipher'
import { decryptSecret, encryptSecret, vaultProblem } from './crypto'

// Random keys made for this run. Never a real one.
const newKey = () => randomBytes(32).toString('base64')
const LOGIN = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

const saved = { ...process.env }
beforeEach(() => { process.env.CLIENT_VAULT_KEY = newKey(); delete process.env.CLIENT_VAULT_KEY_PREVIOUS })
afterEach(() => { process.env = { ...saved } })

describe('the logins vault', () => {
  it('opens what it sealed', () => {
    const sealed = encryptSecret('correct horse ✓ battery', LOGIN, 'password')
    expect(decryptSecret(sealed, LOGIN, 'password')).toBe('correct horse ✓ battery')
  })

  it('writes vault:v1:<keyId>:<iv>:<ciphertext>:<tag> and never the plain text', () => {
    const sealed = encryptSecret('hunter2-plain', LOGIN, 'password')
    const parts = sealed.split(':')
    expect(parts.slice(0, 3)).toEqual(['vault', 'v1', 'k1'])
    expect(parts).toHaveLength(6)
    expect(Buffer.from(parts[3], 'base64')).toHaveLength(12)
    expect(Buffer.from(parts[5], 'base64')).toHaveLength(16)
    expect(sealed).not.toContain('hunter2-plain')
    expect(Buffer.from(parts[4], 'base64').toString('utf8')).not.toContain('hunter2')
  })

  it('uses a fresh IV every time, so the same password never looks the same twice', () => {
    expect(encryptSecret('same', LOGIN, 'password')).not.toBe(encryptSecret('same', LOGIN, 'password'))
  })

  it('does not open with the wrong key', () => {
    const sealed = encryptSecret('secret', LOGIN, 'password')
    process.env.CLIENT_VAULT_KEY = newKey()
    expect(() => decryptSecret(sealed, LOGIN, 'password')).toThrow(VaultError)
  })

  it('does not open a value that was changed (GCM tag)', () => {
    const parts = encryptSecret('secret', LOGIN, 'password').split(':')
    const flip = (b64: string) => { const b = Buffer.from(b64, 'base64'); b[0] ^= 1; return b.toString('base64') }
    for (const i of [3, 4, 5]) {
      const tampered = parts.map((p, n) => (n === i ? flip(p) : p)).join(':')
      expect(() => decryptSecret(tampered, LOGIN, 'password'), `part ${i}`).toThrow(VaultError)
    }
    expect(() => decryptSecret('vault:v1:k1:only-three', LOGIN, 'password')).toThrow(VaultError)
    expect(() => decryptSecret('not sealed', LOGIN, 'password')).toThrow(VaultError)
  })

  it('does not open in another login or another field', () => {
    const sealed = encryptSecret('secret', LOGIN, 'password')
    expect(() => decryptSecret(sealed, OTHER, 'password')).toThrow(VaultError)
    expect(() => decryptSecret(sealed, LOGIN, 'notes')).toThrow(VaultError)
  })

  it('fails with a clear message when the key is missing, and never falls back to another secret', () => {
    delete process.env.CLIENT_VAULT_KEY
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'a-service-role-key-that-must-not-be-used'
    expect(() => encryptSecret('x', LOGIN, 'password')).toThrow(KEY_MISSING)
    expect(() => decryptSecret('vault:v1:k1:a:b:c', LOGIN, 'password')).toThrow(KEY_MISSING)
    expect(vaultProblem()).toBe('Logins vault key is not set')
  })

  it('refuses a key that is not 32 bytes', () => {
    process.env.CLIENT_VAULT_KEY = randomBytes(16).toString('base64')
    expect(() => encryptSecret('x', LOGIN, 'password')).toThrow(/Logins vault key is not set/)
    process.env.CLIENT_VAULT_KEY = 'short'
    expect(vaultProblem()).toMatch(/Logins vault key is not set/)
  })

  it('the error never carries the value or the key', () => {
    const key = process.env.CLIENT_VAULT_KEY!
    const sealed = encryptSecret('do-not-leak', LOGIN, 'password')
    process.env.CLIENT_VAULT_KEY = newKey()
    try { decryptSecret(sealed, LOGIN, 'password'); expect.unreachable() } catch (e) {
      const text = `${(e as Error).message} ${(e as Error).stack}`
      expect(text).not.toContain('do-not-leak')
      expect(text).not.toContain(key)
    }
  })
})

describe('rotation', () => {
  it('opens old values with the previous key and seals new ones with the current key', () => {
    const oldKey = process.env.CLIENT_VAULT_KEY!
    const old = encryptSecret('from before', LOGIN, 'password')
    process.env.CLIENT_VAULT_KEY = newKey()
    expect(() => decryptSecret(old, LOGIN, 'password')).toThrow(VaultError)

    process.env.CLIENT_VAULT_KEY_PREVIOUS = oldKey
    expect(decryptSecret(old, LOGIN, 'password')).toBe('from before')

    // New values do not need the previous key.
    const fresh = encryptSecret('from now', LOGIN, 'password')
    delete process.env.CLIENT_VAULT_KEY_PREVIOUS
    expect(decryptSecret(fresh, LOGIN, 'password')).toBe('from now')
  })

  it('re-sealing with the current key (what the rotation script does) frees the value from the old key', () => {
    const oldKey = parseVaultKey('k0', newKey())
    const current = parseVaultKey('k1', newKey())
    const bound = boundTo(LOGIN, 'notes')
    // Sealed while the old key was current, so it carries the id "k1".
    const before = seal({ id: 'k1', key: oldKey.key }, 'recovery email', bound)

    const opened = open([current, oldKey], before, bound)
    expect(opened).toEqual({ plain: 'recovery email', keyIndex: 1 })
    const after = seal(current, opened.plain, bound)
    expect(open([current], after, bound)).toEqual({ plain: 'recovery email', keyIndex: 0 })
    expect(() => open([oldKey], after, bound)).toThrow(VaultError)
  })

  it('a bad previous key is ignored, not used', () => {
    const sealed = encryptSecret('x', LOGIN, 'password')
    process.env.CLIENT_VAULT_KEY_PREVIOUS = 'not-a-key'
    expect(decryptSecret(sealed, LOGIN, 'password')).toBe('x')
  })
})
