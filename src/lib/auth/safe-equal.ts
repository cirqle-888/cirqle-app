import { timingSafeEqual } from 'crypto'

/**
 * Compare a presented secret with the expected one without telling the caller,
 * through response time, how much of it was right. `===` stops at the first
 * wrong character.
 *
 * False for an empty or missing value on either side, so an unset secret can
 * never match an empty header. A different length is refused before the
 * comparison (timingSafeEqual throws on one); the length of a random token is
 * not the secret.
 */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
