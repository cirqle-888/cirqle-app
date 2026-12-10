import 'server-only'

/**
 * The logins vault: encrypts client passwords and secret notes before they are
 * stored, and opens them again for someone allowed to reveal them.
 *
 * The key is CLIENT_VAULT_KEY (32 bytes, base64) and nothing else. There is
 * deliberately NO fallback to the service-role key or any other secret: a
 * vault that quietly used another key would keep "working" until that key
 * changed, and then every password would be gone. With no key, saving or
 * revealing fails with a plain message, and usernames keep working.
 *
 * Rotation: put the old key in CLIENT_VAULT_KEY_PREVIOUS and the new one in
 * CLIENT_VAULT_KEY. New values are sealed with the new key; old values still
 * open, and scripts/rotate-client-vault-key.ts re-seals them. The previous key
 * is only ever used to open.
 *
 * Nothing here logs, and no error carries the value or the key.
 */
import { VaultError, boundTo, open, parseVaultKey, seal, type VaultKey } from './cipher'

export { VaultError, KEY_MISSING } from './cipher'
export type SecretField = 'password' | 'notes'

function currentKey(): VaultKey {
  return parseVaultKey('k1', process.env.CLIENT_VAULT_KEY)
}

function previousKey(): VaultKey | null {
  const text = process.env.CLIENT_VAULT_KEY_PREVIOUS?.trim()
  if (!text) return null
  try { return parseVaultKey('k0', text) } catch { return null }
}

/** Seal one field of one login. Throws a VaultError when the key is not set. */
export function encryptSecret(plain: string, loginId: string, field: SecretField): string {
  return seal(currentKey(), plain, boundTo(loginId, field))
}

/** Open one field of one login. Throws a VaultError when the key is not set or does not fit. */
export function decryptSecret(sealed: string, loginId: string, field: SecretField): string {
  const previous = previousKey()
  return open(previous ? [currentKey(), previous] : [currentKey()], sealed, boundTo(loginId, field)).plain
}

/** Null when the vault can be used, otherwise the message to show. */
export function vaultProblem(): string | null {
  try { currentKey(); return null } catch (e) { return e instanceof VaultError ? e.message : 'Logins vault key is not set' }
}
