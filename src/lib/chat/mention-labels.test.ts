import { describe, expect, it } from 'vitest'
import { hasMention, toWireMentions } from './mention-labels'

const people = [
  { label: 'Ajid Cholakkal', cqid: 'CQID004' },
  { label: 'Ajid', cqid: 'CQID009' },
  { label: 'Noora', cqid: 'CQID005' },
  { label: 'CQID002', cqid: 'CQID002' },
]

describe('toWireMentions', () => {
  it('turns a shown name back into the CQID', () => {
    expect(toWireMentions('@Ajid Cholakkal please check', people)).toBe('@CQID004 please check')
  })
  it('prefers the longest name, so a shorter one inside it does not win', () => {
    expect(toWireMentions('@Ajid Cholakkal and @Ajid', people)).toBe('@CQID004 and @CQID009')
  })
  it('keeps punctuation after a name', () => {
    expect(toWireMentions('Hi @Noora, done?', people)).toBe('Hi @CQID005, done?')
  })
  it('does not touch a name that is only the start of a longer word', () => {
    expect(toWireMentions('@Nooraa', people)).toBe('@Nooraa')
  })
  it('leaves emails, CQIDs and text without @ alone', () => {
    expect(toWireMentions('mail noora@x.com', people)).toBe('mail noora@x.com')
    expect(toWireMentions('@CQID002 ok', people)).toBe('@CQID002 ok')
    expect(toWireMentions('Noora said hi', people)).toBe('Noora said hi')
  })
  it('handles names with regex characters', () => {
    expect(toWireMentions('@A.B (QA) hi', [{ label: 'A.B (QA)', cqid: 'CQID010' }])).toBe('@CQID010 hi')
  })
})

describe('hasMention', () => {
  it('sees a person, a group or a shown name', () => {
    expect(hasMention('@CQID004 see this')).toBe(true)
    expect(hasMention('ok @everyone')).toBe(true)
    expect(hasMention('hi (@Noora)')).toBe(true)
  })
  it('ignores emails, a lone @ and plain text', () => {
    expect(hasMention('mail noora@x.com')).toBe(false)
    expect(hasMention('@')).toBe(false)
    expect(hasMention('meet at 5')).toBe(false)
  })
})
