/**
 * Design previews — the link's token.
 *
 * The same scheme as the shared report links (lib/reporting/public-view): 32
 * random bytes as hex, shown to staff once, and only its SHA-256 is stored. A
 * copy of the database therefore opens no client's preview.
 */
import { createHash, randomBytes } from 'node:crypto'

export function hashPreviewToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function issuePreviewToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('hex')
  return { token, hash: hashPreviewToken(token) }
}
