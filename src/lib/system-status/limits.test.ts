import { describe, expect, it } from 'vitest'
import { formatBytes, formatCount, pressureOf, shareOf, usageLabel } from './limits'

const MB = 1024 ** 2
const GB = 1024 ** 3

describe('formatBytes', () => {
  it('says bytes the way a person would', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.50 KB')
    expect(formatBytes(62_367_655)).toBe('59.5 MB')
    expect(formatBytes(1.25 * GB)).toBe('1.25 GB')
    expect(formatBytes(300 * MB)).toBe('300 MB')
  })

  it('has something to say about nothing', () => {
    expect(formatBytes(null)).toBe('—')
    expect(formatBytes(undefined)).toBe('—')
    expect(formatBytes(Number.NaN)).toBe('—')
    expect(formatBytes(-1)).toBe('—')
  })
})

describe('formatCount', () => {
  it('groups the digits', () => {
    expect(formatCount(5539)).toBe('5,539')
    expect(formatCount(0)).toBe('0')
    expect(formatCount(null)).toBe('—')
  })
})

describe('pressureOf', () => {
  it('is calm with room to spare', () => {
    expect(pressureOf(57 * MB, 500 * MB)).toBe('fine')
    expect(pressureOf(0, 500 * MB)).toBe('fine')
  })

  it('says to watch from three-quarters full', () => {
    expect(pressureOf(375 * MB, 500 * MB)).toBe('watch')
    expect(pressureOf(440 * MB, 500 * MB)).toBe('watch')
  })

  it('says it is tight from nine-tenths', () => {
    expect(pressureOf(450 * MB, 500 * MB)).toBe('tight')
    expect(pressureOf(600 * MB, 500 * MB)).toBe('tight')
  })

  it('does not panic when there is no stated allowance', () => {
    expect(pressureOf(10, 0)).toBe('fine')
  })
})

describe('shareOf', () => {
  it('is a fraction of the allowance', () => {
    expect(shareOf(250 * MB, 500 * MB)).toBeCloseTo(0.5)
    expect(shareOf(0, 500 * MB)).toBe(0)
  })

  it('never runs past the end of the bar', () => {
    expect(shareOf(2 * GB, GB)).toBe(1)
  })
})

describe('usageLabel', () => {
  it('reads as a sentence under the bar', () => {
    expect(usageLabel(150 * MB, GB)).toBe('15% of 1.00 GB')
    expect(usageLabel(0, GB)).toBe('0% of 1.00 GB')
  })
})
