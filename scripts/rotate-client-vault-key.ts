/**
 * Re-encrypt every saved client login with the current vault key.
 *
 * When to run it: after changing CLIENT_VAULT_KEY. Put the OLD key in
 * CLIENT_VAULT_KEY_PREVIOUS and the NEW key in CLIENT_VAULT_KEY (in .env.local
 * here, and on Vercel), then:
 *
 *   npx tsx scripts/rotate-client-vault-key.ts            dry run: counts only, writes nothing
 *   npx tsx scripts/rotate-client-vault-key.ts --write    re-encrypts
 *
 * When it reports nothing left under the old key, remove
 * CLIENT_VAULT_KEY_PREVIOUS. Safe to run again: values already under the
 * current key are left alone.
 *
 * It prints counts and row ids. It never prints a password, a note or a key.
 */
import { loadEnvConfig } from '@next/env'
import { createClient } from '@supabase/supabase-js'
import { boundTo, open, parseVaultKey, seal, type VaultKey } from '../src/lib/vault/cipher'

loadEnvConfig(process.cwd())

const write = process.argv.includes('--write')
const FIELDS = [['password_enc', 'password'], ['notes_enc', 'notes']] as const

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.')
  const current = parseVaultKey('k1', process.env.CLIENT_VAULT_KEY)
  const keys: VaultKey[] = [current]
  if (process.env.CLIENT_VAULT_KEY_PREVIOUS?.trim()) keys.push(parseVaultKey('k0', process.env.CLIENT_VAULT_KEY_PREVIOUS))

  console.log(write ? 'Re-encrypting…' : 'Dry run: nothing will be written. Add --write to re-encrypt.')
  const db = createClient(url, serviceKey, { auth: { persistSession: false } })
  const count = { current: 0, old: 0, rewritten: 0, unreadable: 0 }

  for (let from = 0; ; from += 500) {
    const { data, error } = await db.from('client_logins').select('id, password_enc, notes_enc').order('id').range(from, from + 499)
    if (error) throw new Error(`Could not read the logins: ${error.message}`)
    for (const row of data ?? []) {
      const change: Record<string, string> = {}
      for (const [column, field] of FIELDS) {
        const sealed = row[column] as string | null
        if (!sealed) continue
        try {
          const opened = open(keys, sealed, boundTo(row.id, field))
          if (opened.keyIndex === 0) { count.current++; continue }
          count.old++
          change[column] = seal(current, opened.plain, boundTo(row.id, field))
        } catch {
          count.unreadable++
          console.log(`  cannot open ${field} of login ${row.id} with either key`)
        }
      }
      if (write && Object.keys(change).length) {
        const { error: failed } = await db.from('client_logins').update(change).eq('id', row.id)
        if (failed) throw new Error(`Could not update login ${row.id}: ${failed.message}`)
        count.rewritten += Object.keys(change).length
      }
    }
    if (!data || data.length < 500) break
  }

  console.log(`Already under the current key: ${count.current}`)
  console.log(`Under the old key:             ${count.old}${write ? ` (re-encrypted ${count.rewritten})` : ''}`)
  console.log(`Unreadable with either key:    ${count.unreadable}`)
  if (count.unreadable) process.exitCode = 1
  else if (write || count.old === 0) console.log('Done. CLIENT_VAULT_KEY_PREVIOUS can be removed once this shows nothing under the old key.')
}

main().catch(e => { console.error(e instanceof Error ? e.message : 'Rotation failed.'); process.exit(1) })
