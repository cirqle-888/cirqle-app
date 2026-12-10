/**
 * The vault's cipher, with the keys passed in.
 *
 * AES-256-GCM, a fresh random 12-byte IV for every value. A sealed value is
 *
 *   vault:v1:<keyId>:<iv>:<ciphertext>:<tag>      (the last three in base64)
 *
 * `bound` ties a value to the place it is stored (the login's id and the
 * field), so ciphertext copied into another row, or from the notes column to
 * the password column, does not open there.
 *
 * This file reads no environment variable and holds no key: lib/vault/crypto.ts
 * does that for the app, and scripts/rotate-client-vault-key.ts for a rotation.
 * Nothing else should import it.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export const VAULT_PREFIX = 'vault:v1:'
export const KEY_MISSING = 'Logins vault key is not set'
export const KEY_WRONG_SIZE = 'Logins vault key is not set correctly: it must be 32 bytes, base64 (openssl rand -base64 32)'
export const CANNOT_OPEN = 'This saved value could not be opened with the current vault key.'

export class VaultError extends Error {
  constructor(message: string) { super(message); this.name = 'VaultError' }
}

export interface VaultKey { id: string; key: Buffer }

/** A key from its base64 text. Throws a VaultError when it is absent or not 32 bytes. */
export function parseVaultKey(id: string, base64: string | undefined | null): VaultKey {
  const text = (base64 ?? '').trim()
  if (!text) throw new VaultError(KEY_MISSING)
  const key = Buffer.from(text, 'base64')
  if (key.length !== 32) throw new VaultError(KEY_WRONG_SIZE)
  return { id, key }
}

export const isSealed = (value: unknown): value is string => typeof value === 'string' && value.startsWith(VAULT_PREFIX)

export function seal(key: VaultKey, plain: string, bound: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key.key, iv)
  cipher.setAAD(Buffer.from(bound, 'utf8'))
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `${VAULT_PREFIX}${key.id}:${iv.toString('base64')}:${body.toString('base64')}:${cipher.getAuthTag().toString('base64')}`
}

function openWith(key: VaultKey, iv: Buffer, body: Buffer, tag: Buffer, bound: string): string | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key.key, iv)
    decipher.setAAD(Buffer.from(bound, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

/**
 * Open a sealed value with the first key that fits. The key named in the value
 * is tried first, then the others: after a rotation the old key is supplied as
 * "previous" while rows sealed under it still carry the id it had when it was
 * current, so the id is a hint and the GCM tag is the proof.
 *
 * Throws a VaultError when no key opens it (wrong key, or the value was changed).
 */
export function open(keys: readonly VaultKey[], sealed: string, bound: string): { plain: string; keyIndex: number } {
  const parts = isSealed(sealed) ? sealed.slice(VAULT_PREFIX.length).split(':') : []
  if (parts.length !== 4) throw new VaultError(CANNOT_OPEN)
  const [keyId, iv, body, tag] = [parts[0], ...parts.slice(1).map(p => Buffer.from(p, 'base64'))] as [string, Buffer, Buffer, Buffer]
  if (iv.length !== 12 || tag.length !== 16) throw new VaultError(CANNOT_OPEN)
  const order = keys.map((_, i) => i).sort((a, b) => Number(keys[b].id === keyId) - Number(keys[a].id === keyId))
  for (const i of order) {
    const plain = openWith(keys[i], iv, body, tag, bound)
    if (plain !== null) return { plain, keyIndex: i }
  }
  throw new VaultError(CANNOT_OPEN)
}

/** What a value is bound to: one field of one login. */
export const boundTo = (loginId: string, field: 'password' | 'notes') => `client-login:${loginId}:${field}`
