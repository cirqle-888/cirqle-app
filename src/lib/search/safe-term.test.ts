import { describe, it, expect } from 'vitest'
import { safeSearchTerm } from './safe-term'

describe('safeSearchTerm', () => {
  it('leaves ordinary search text alone', () => {
    expect(safeSearchTerm('acme poster')).toBe('acme poster')
    expect(safeSearchTerm('INV-2026-0042')).toBe('INV-2026-0042')
    expect(safeSearchTerm('someone@example.com')).toBe('someone@example.com')
    expect(safeSearchTerm('+91 98765 43210')).toBe('+91 98765 43210')
    expect(safeSearchTerm('ഓണം ഓഫർ')).toBe('ഓണം ഓഫർ')
  })

  it('cannot add a condition to an or() filter', () => {
    const out = safeSearchTerm('zz%,base_salary.gte.50000,cqid.ilike.%zz')
    expect(out).not.toMatch(/[,()"\\%*]/)
    expect(out).toBe('zz_ base_salary.gte.50000 cqid.ilike._zz')
  })

  it('cannot open a group or a quoted value', () => {
    expect(safeSearchTerm('a),or(name.ilike.b')).toBe('a or name.ilike.b')
    expect(safeSearchTerm('a"b\\c')).toBe('a b c')
  })

  it('turns the any-length wildcards into the one-character one', () => {
    expect(safeSearchTerm('50% off')).toBe('50_ off')
    expect(safeSearchTerm('a*b')).toBe('a_b')
    expect(safeSearchTerm('first_last@example.com')).toBe('first_last@example.com')
  })

  it('drops control characters and collapses spaces', () => {
    expect(safeSearchTerm('  a\u0000b\n\tc   d  ')).toBe('a b c d')
  })

  it('caps the length and does not end on a space', () => {
    expect(safeSearchTerm('x'.repeat(200))).toHaveLength(80)
    expect(safeSearchTerm('abcd efgh', 5)).toBe('abcd')
  })

  it('answers empty for nothing searchable or a non-string', () => {
    expect(safeSearchTerm(' ,() ')).toBe('')
    expect(safeSearchTerm(undefined)).toBe('')
    expect(safeSearchTerm(['a'])).toBe('')
  })
})
