/**
 * Design previews — the link's token.
 *
 * The same scheme as the shared report links (lib/reporting/public-view): the
 * token is shown to staff once, and only its SHA-256 is stored. A copy of the
 * database therefore opens no client's preview.
 *
 * What a token looks like, and why, is in rules.ts ("The link").
 */
import { createHash, randomBytes } from 'node:crypto'
import { LINK_CODE_ALPHABET, LINK_CODE_LENGTH, linkSlug } from './rules'

export function hashPreviewToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * The random part of a token. A byte is used only when it falls inside a whole
 * number of alphabets, so every character is exactly as likely as any other.
 */
function linkCode(): string {
  const letters = LINK_CODE_ALPHABET.length
  const usable = 256 - (256 % letters)
  let code = ''
  while (code.length < LINK_CODE_LENGTH) {
    for (const byte of randomBytes(LINK_CODE_LENGTH * 2)) {
      if (byte >= usable) continue
      code += LINK_CODE_ALPHABET[byte % letters]
      if (code.length === LINK_CODE_LENGTH) break
    }
  }
  return code
}

/** A new token for a design called `title`, and the hash to store for it. */
export function issuePreviewToken(title: string): { token: string; hash: string } {
  const token = `${linkSlug(title)}-${linkCode()}`
  return { token, hash: hashPreviewToken(token) }
}
