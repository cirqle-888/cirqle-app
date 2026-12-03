import { describe, expect, it } from 'vitest'
import { LINK_CODE_ALPHABET, LINK_CODE_LENGTH, TOKEN_RE } from './rules'
import { hashPreviewToken, issuePreviewToken } from './token'

describe('issuePreviewToken', () => {
  it('names the link after the design and ends it with the random part', () => {
    const { token, hash } = issuePreviewToken('Elara Luxe Website')
    expect(token).toMatch(/^elara-luxe-website-[23456789bcdfghjkmnpqrstvwxyz]{20}$/)
    expect(TOKEN_RE.test(token)).toBe(true)
    expect(hash).toBe(hashPreviewToken(token))
    expect(hash).toMatch(/^[a-f0-9]{64}$/)
    expect(hash).not.toContain(token)
  })

  it('makes a good token for any title at all', () => {
    for (const title of ['', '   ', 'ഹോം പേജ്', '🙂', 'x'.repeat(500), '../../etc', 'A', 'Draft-Website Design- for Elara']) {
      expect(TOKEN_RE.test(issuePreviewToken(title).token), title).toBe(true)
    }
  })

  it('never makes the same link twice, even for the same title', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 2000; i++) seen.add(issuePreviewToken('Homepage').token)
    expect(seen.size).toBe(2000)
  })

  it('draws every character of the random part evenly from the whole alphabet', () => {
    const counts = new Map<string, number>()
    const draws = 4000
    for (let i = 0; i < draws; i++) {
      const code = issuePreviewToken('t').token.slice(-LINK_CODE_LENGTH)
      for (const ch of code) counts.set(ch, (counts.get(ch) ?? 0) + 1)
    }
    expect([...counts.keys()].sort().join('')).toBe([...LINK_CODE_ALPHABET].sort().join(''))
    const expected = (draws * LINK_CODE_LENGTH) / LINK_CODE_ALPHABET.length
    // 80,000 draws over 28 letters: each count is within a few percent of its share.
    for (const [ch, n] of counts) expect(Math.abs(n - expected) / expected, ch).toBeLessThan(0.1)
  })
})

describe('hashPreviewToken', () => {
  it('is SHA-256 of the whole token, words included', () => {
    expect(hashPreviewToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(hashPreviewToken('design-k7q2m9xvt4bdrzbh8pwn')).not.toBe(hashPreviewToken('other-k7q2m9xvt4bdrzbh8pwn'))
  })
})
