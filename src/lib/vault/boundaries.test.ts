import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import path from 'path'

/**
 * Where client logins may be touched, and where they must never appear.
 *
 * 1. The logins table and its ciphertext columns are named in exactly two
 *    places: lib/vault and the logins actions. Any other file that names them
 *    is a new way to reach client passwords, and fails here.
 * 2. Nothing that sends client information OUT of the staff app (the MCP
 *    server, "Copy for AI" and Prompt Studio, Client Cards, the client and
 *    request portals, the public feed, exports, search, AI chat) may import
 *    the vault or the logins actions.
 */

const ROOT = process.cwd()
const SRC = path.join(ROOT, 'src')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(full)
  }
  return out
}
const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/')
const FILES = walk(SRC).map(file => ({ file: rel(file), text: readFileSync(file, 'utf8') }))

const ALLOWED = (file: string) =>
  file.startsWith('src/lib/vault/') || file.startsWith('src/app/(dashboard)/dashboard/clients/[id]/logins/')

describe('client logins stay inside the vault', () => {
  it('only lib/vault and the logins actions name the logins table or its ciphertext columns', () => {
    const named = /client_logins|password_enc|notes_enc/
    const offenders = FILES.filter(f => !ALLOWED(f.file) && named.test(f.text)).map(f => f.file)
    expect(offenders).toEqual([])
  })

  it('only the logins actions use the vault', () => {
    const importsVault = /from\s+['"](@\/lib\/vault|[./]+\/vault)\//
    const offenders = FILES.filter(f => !ALLOWED(f.file) && importsVault.test(f.text)).map(f => f.file)
    expect(offenders).toEqual([])
  })

  it('only the Logins card calls the logins actions', () => {
    const importsActions = /clients\/\[id\]\/logins\/actions/
    const offenders = FILES
      .filter(f => !ALLOWED(f.file) && f.file !== 'src/components/client-logins/logins-panel.tsx' && importsActions.test(f.text))
      .map(f => f.file)
    expect(offenders).toEqual([])
  })

  it('nothing that sends client information out of the app can reach logins', () => {
    const OUTWARD = [
      // MCP server, AI chat, "Copy for AI" and Prompt Studio, Client Cards
      'src/lib/mcp/', 'src/app/api/mcp/', 'src/lib/ai/', 'src/app/api/chat/', 'src/lib/cards/',
      'src/lib/prompt-studio/', 'src/components/prompt-studio/', 'src/app/(dashboard)/dashboard/prompt-studio/',
      // Client portal, request portal and intake, public feed, shared previews and reports
      'src/app/portal/', 'src/app/intake/', 'src/app/i/', 'src/app/feed/', 'src/app/preview/', 'src/app/reports/', 'src/lib/requests/',
      // Exports, reports, search
      'src/lib/reports/', 'src/lib/reporting/', 'src/lib/statements/', 'src/lib/google-sheets/', 'src/lib/search/', 'src/lib/bulk/',
    ]
    const reaches = /lib\/vault|client-logins|logins\/actions|client_login/
    const outward = FILES.filter(f => OUTWARD.some(prefix => f.file.startsWith(prefix)))
    // The list above has to keep pointing at real code, or this test checks nothing.
    expect(outward.length).toBeGreaterThan(20)
    expect(outward.filter(f => reaches.test(f.text)).map(f => f.file)).toEqual([])
  })

  it('the vault is server-only and takes its key from CLIENT_VAULT_KEY alone', () => {
    const crypto = readFileSync(path.join(SRC, 'lib/vault/crypto.ts'), 'utf8')
    expect(crypto).toMatch(/^import 'server-only'/)
    const code = [crypto, readFileSync(path.join(SRC, 'lib/vault/cipher.ts'), 'utf8')].join('\n')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(code.match(/process\.env\.(\w+)/g)?.every(name => /CLIENT_VAULT_KEY(_PREVIOUS)?$/.test(name))).toBe(true)
    expect(code).not.toMatch(/SERVICE_ROLE|console\.|logger\./)
  })
})
