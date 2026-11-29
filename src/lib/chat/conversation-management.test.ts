import { describe, expect, it } from 'vitest'
import { canManageConversation, conversationState, validateConversationName } from './conversation-management'

const member = { type: 'channel', isMember: true, role: 'member', isCreator: false, canModerate: false }

describe('conversation management authority', () => {
  it('lets each DM participant organize only their own chat, never a non-member moderator', () => {
    expect(canManageConversation({ ...member, type: 'dm' })).toBe(true)
    expect(canManageConversation({ ...member, type: 'dm', isMember: false, canModerate: true })).toBe(false)
  })

  it('requires shared room authority instead of membership alone', () => {
    expect(canManageConversation(member)).toBe(false)
    expect(canManageConversation({ ...member, role: 'owner' })).toBe(true)
    expect(canManageConversation({ ...member, role: 'moderator' })).toBe(true)
    expect(canManageConversation({ ...member, canModerate: true })).toBe(true)
    expect(canManageConversation({ ...member, isCreator: true })).toBe(true)
  })

  it('does not give the first person to click Discuss authority over a client or work history', () => {
    for (const type of ['client', 'task', 'project', 'request', 'plan', 'plan_item']) {
      expect(canManageConversation({ ...member, type, isCreator: true })).toBe(false)
      expect(canManageConversation({ ...member, type, role: 'owner' })).toBe(true)
    }
  })

  it('does not let a departed channel creator manage the conversation', () => {
    expect(canManageConversation({ ...member, isMember: false, isCreator: true })).toBe(false)
  })
})

describe('conversation lifecycle', () => {
  it('keeps deleted rooms out of the archive view even though both markers are set', () => {
    expect(conversationState('2026-11-01', '2026-11-29')).toBe('deleted')
    expect(conversationState('2026-11-01', null)).toBe('archived')
    expect(conversationState(null, '2026-11-29')).toBe('deleted')
    expect(conversationState(null, null)).toBe('active')
  })
})

describe('conversation display names', () => {
  it('accepts human-readable client names without forcing channel slugs', () => {
    expect(validateConversationName('  Sea Star   Catering & Hotel  ')).toEqual({ ok: true, name: 'Sea Star Catering & Hotel' })
    expect(validateConversationName('Design • നിർമ്മാണം')).toEqual({ ok: true, name: 'Design • നിർമ്മാണം' })
  })

  it('rejects empty, oversize, non-string and control-character names', () => {
    for (const value of ['', '   ', 'a'.repeat(81), null, 3, 'test\u0000name']) {
      expect(validateConversationName(value).ok).toBe(false)
    }
    expect(validateConversationName('a'.repeat(80)).ok).toBe(true)
  })
})
