import { describe, expect, it } from 'vitest'
import { handleSet, roomSlug, splitMentions } from './mention-render'

const known = handleSet(['CQID004', 'everyone', 'social-media'], ['social-media-cirqle', 'financial-updates'])

describe('splitMentions', () => {
  it('leaves text without mentions alone', () => {
    expect(splitMentions('hello there', known)).toEqual([{ type: 'text', text: 'hello there' }])
  })
  it('finds a CQID mention, case-insensitively, and keeps the text around it', () => {
    expect(splitMentions('Hi @cqid004, see this', known)).toEqual([
      { type: 'text', text: 'Hi ' },
      { type: 'mention', text: '@cqid004', handle: 'cqid004', sigil: '@' },
      { type: 'text', text: ', see this' },
    ])
  })
  it('finds group mentions and department slugs', () => {
    const parts = splitMentions('@everyone and @social-media: go', known)
    expect(parts.filter(p => p.type === 'mention').map(p => p.text)).toEqual(['@everyone', '@social-media'])
    expect(parts.at(-1)).toEqual({ type: 'text', text: ': go' })
  })
  it('does not treat trailing punctuation as part of the handle', () => {
    expect(splitMentions('@CQID004.', known)).toEqual([
      { type: 'mention', text: '@CQID004', handle: 'CQID004', sigil: '@' },
      { type: 'text', text: '.' },
    ])
  })
  it('skips unknown handles and e-mail addresses', () => {
    expect(splitMentions('mail me@example.com or @nobody', known)).toEqual([{ type: 'text', text: 'mail me@example.com or @nobody' }])
  })
  it('works at the start of lines', () => {
    const parts = splitMentions('one\n@CQID004 two', known)
    expect(parts[1]).toEqual({ type: 'mention', text: '@CQID004', handle: 'CQID004', sigil: '@' })
  })
  it('finds room mentions and leaves plain hashtags alone', () => {
    const parts = splitMentions('see #financial-updates and #social-media-cirqle, not #diwali', known)
    expect(parts.filter(p => p.type === 'mention').map(p => p.text)).toEqual(['#financial-updates', '#social-media-cirqle'])
    expect(parts.at(-1)).toEqual({ type: 'text', text: ', not #diwali' })
  })
  it('does not mix the sigils up', () => {
    expect(splitMentions('#CQID004 @financial-updates', known)).toEqual([{ type: 'text', text: '#CQID004 @financial-updates' }])
  })
})

describe('roomSlug', () => {
  it('writes a room the way a mention does', () => {
    expect(roomSlug('Social Media Cirqle')).toBe('social-media-cirqle')
    expect(roomSlug('  Financial-Updates ')).toBe('financial-updates')
  })
})
