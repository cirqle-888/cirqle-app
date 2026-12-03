import { describe, it, expect } from 'vitest'
import { parseSwipeActions, DEFAULT_SWIPE_ACTIONS, SWIPE_ACTIONS } from './swipe-actions'

describe('swipe actions setting', () => {
  it('defaults to reply and forward', () => {
    expect(DEFAULT_SWIPE_ACTIONS).toEqual({ right: 'reply', left: 'forward' })
    expect(parseSwipeActions(null)).toEqual(DEFAULT_SWIPE_ACTIONS)
  })
  it('reads a saved choice and repairs a bad one direction at a time', () => {
    expect(parseSwipeActions('{"right":"thread","left":"info"}')).toEqual({ right: 'thread', left: 'info' })
    expect(parseSwipeActions('{"right":"nope","left":"star"}')).toEqual({ right: 'reply', left: 'star' })
    expect(parseSwipeActions('not json')).toEqual(DEFAULT_SWIPE_ACTIONS)
  })
  it('offers "nothing" so a direction can be switched off', () => {
    expect(SWIPE_ACTIONS.some(a => a.id === 'none')).toBe(true)
  })
})
