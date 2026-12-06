import { describe, expect, it } from 'vitest'
import { insertMentionAt, mentionTokenAt } from './mention-picker'

describe('mentionTokenAt', () => {
  it('finds the word typed after an @ up to the caret', () => {
    expect(mentionTokenAt('hi @CQ', 6)).toBe('CQ')
    expect(mentionTokenAt('@', 1)).toBe('')
    expect(mentionTokenAt('see @Aj and', 7)).toBe('Aj')
  })

  it('ignores an @ inside a word, after a new line, or long past', () => {
    expect(mentionTokenAt('me@site.com', 11)).toBeNull()
    expect(mentionTokenAt('@CQ\nnext', 8)).toBeNull()
    expect(mentionTokenAt(`@${'x'.repeat(30)}`, 31)).toBeNull()
    expect(mentionTokenAt('no mention', 10)).toBeNull()
  })
})

describe('insertMentionAt', () => {
  it('puts the name in place of the typed word and the caret after it', () => {
    expect(insertMentionAt('hi @CQ', 6, 'CQID007')).toEqual({ text: 'hi @CQID007 ', caret: 12 })
  })

  it('keeps the text after the caret, without a double space', () => {
    expect(insertMentionAt('hi @CQ please', 6, 'CQID007')).toEqual({ text: 'hi @CQID007 please', caret: 12 })
    expect(insertMentionAt('hi @CQplease', 6, 'CQID007')).toEqual({ text: 'hi @CQID007 please', caret: 12 })
  })
})
