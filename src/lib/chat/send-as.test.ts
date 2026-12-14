import { describe, expect, it } from 'vitest'
import { isSameSendAs, onBehalfNote, sendAsChoices, sendAsRefusal } from './send-as'

const ok = { ownerId: 'o', delegateId: 'd', granted: true, ownerActive: true, ownerIsMember: true }

describe('sendAsRefusal', () => {
  it('lets a delegate send when the owner allowed it and both are in the chat', () => {
    expect(sendAsRefusal(ok)).toBeNull()
  })
  it('refuses without the owner\'s yes', () => {
    expect(sendAsRefusal({ ...ok, granted: false })).toMatch(/not allowed/)
  })
  it('refuses in a chat the owner is not in', () => {
    expect(sendAsRefusal({ ...ok, ownerIsMember: false })).toMatch(/not in this chat/)
  })
  it('refuses for someone who has left', () => {
    expect(sendAsRefusal({ ...ok, ownerActive: false })).toMatch(/no longer active/)
  })
  it('refuses urgent, and sending as oneself', () => {
    expect(sendAsRefusal({ ...ok, urgent: true })).toMatch(/urgent/i)
    expect(sendAsRefusal({ ...ok, ownerId: 'd' })).toMatch(/someone else/)
  })
})

describe('sendAsChoices', () => {
  it('offers only owners who are in this chat', () => {
    const owners = [{ employeeId: 'o1', cqid: 'CQID001' }, { employeeId: 'o2', cqid: 'CQID003' }]
    expect(sendAsChoices(owners, ['me', 'o1', 'x'], 'me')).toEqual([owners[0]])
    expect(sendAsChoices(owners, ['me'], 'me')).toEqual([])
  })
})

describe('onBehalfNote', () => {
  const name = (c: string | null) => c ?? 'someone'
  const mark = { byId: 'd', byCqid: 'CQID002' }
  it('tells the owner who sent it', () => {
    expect(onBehalfNote(mark, 'o', 'CQID001', 'o', name)).toBe('Sent by CQID002 on your behalf')
  })
  it('tells the delegate whom it was sent for', () => {
    expect(onBehalfNote(mark, 'o', 'CQID001', 'd', name)).toBe('Sent by you on behalf of CQID001')
  })
  it('says nothing to anyone else, or on an ordinary message', () => {
    expect(onBehalfNote(mark, 'o', 'CQID001', 'x', name)).toBeNull()
    expect(onBehalfNote(null, 'o', 'CQID001', 'o', name)).toBeNull()
  })
})

describe('isSameSendAs', () => {
  it('accepts a second try of the same send', () => {
    expect(isSameSendAs({ markWasThere: true, messageCreatedAt: '2026-01-01T00:00:00Z', markCreatedAt: null })).toBe(true)
    expect(isSameSendAs({ markWasThere: false, messageCreatedAt: '2026-01-01T00:00:02Z', markCreatedAt: '2026-01-01T00:00:01Z' })).toBe(true)
  })
  it('never marks a message the owner wrote earlier', () => {
    expect(isSameSendAs({ markWasThere: false, messageCreatedAt: '2026-01-01T00:00:00Z', markCreatedAt: '2026-01-01T00:00:05Z' })).toBe(false)
    expect(isSameSendAs({ markWasThere: false, messageCreatedAt: '2026-01-01T00:00:00Z', markCreatedAt: null })).toBe(false)
  })
})
