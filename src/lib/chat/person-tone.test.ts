import { describe, expect, it } from 'vitest'
import { PERSON_TONES, chatAvatar, personBadge, personTone, personToneIndex } from './person-tone'

describe('personTone', () => {
  it('gives a person the same colour every time', () => {
    expect(personTone('CQID004')).toBe(personTone('CQID004'))
    expect(personTone('CQID004', 'a')).toBe(personTone('CQID004', 'b'))
  })

  it('gives neighbouring CQIDs different colours', () => {
    const seen = new Set<number>()
    for (let n = 1; n <= PERSON_TONES.length; n++) seen.add(personToneIndex(`CQID${String(n).padStart(3, '0')}`))
    expect(seen.size).toBe(PERSON_TONES.length)
  })

  it('falls back to the id when there is no CQID number', () => {
    const index = personToneIndex(null, '7b1f2c7e-0000-4000-8000-000000000001')
    expect(index).toBe(personToneIndex(null, '7b1f2c7e-0000-4000-8000-000000000001'))
    expect(index).toBeGreaterThanOrEqual(0)
    expect(index).toBeLessThan(PERSON_TONES.length)
    expect(personToneIndex(null, null)).toBe(0)
  })
})

describe('personBadge', () => {
  it('shows the last two digits of the CQID', () => {
    expect(personBadge('CQID004')).toBe('04')
    expect(personBadge('CQID123')).toBe('23')
    expect(personBadge('CQID7')).toBe('07')
    expect(personBadge(null)).toBe('?')
  })
})

describe('chatAvatar', () => {
  it('keeps a built-in illustration and drops anything else', () => {
    expect(chatAvatar('preset:3')).toBe('preset:3')
    expect(chatAvatar('https://example.com/me.jpg')).toBeNull()
    expect(chatAvatar('')).toBeNull()
    expect(chatAvatar(null)).toBeNull()
  })
})
