import { describe, expect, it } from 'vitest'
import { historyAction, paneFromSearch, paneUrl } from './pane-history'

describe('paneFromSearch', () => {
  it('reads the open chat out of the address', () => {
    expect(paneFromSearch('?c=abc')).toBe('abc')
    expect(paneFromSearch('?x=1&c=abc&y=2')).toBe('abc')
    expect(paneFromSearch('?c=client%3A42')).toBe('client:42')
  })

  it('says nothing is open when the address does not name one', () => {
    expect(paneFromSearch('')).toBeNull()
    expect(paneFromSearch('?x=1')).toBeNull()
    expect(paneFromSearch('?c=')).toBeNull()
  })
})

describe('historyAction', () => {
  it('adds a step when a chat is opened from the list, so Back returns to it', () => {
    expect(historyAction(null)).toBe('push')
  })

  it('stands in for the step when moving between chats, so Back still means the list', () => {
    expect(historyAction('abc')).toBe('replace')
    expect(historyAction('abc')).toBe('replace')
  })
})

describe('paneUrl', () => {
  it('names the open chat', () => {
    expect(paneUrl('/dashboard/chat', 'abc')).toBe('/dashboard/chat?c=abc')
    expect(paneUrl('/dashboard/chat', 'client:42')).toBe('/dashboard/chat?c=client%3A42')
  })

  it('is the bare page when nothing is open', () => {
    expect(paneUrl('/dashboard/chat', null)).toBe('/dashboard/chat')
    expect(paneUrl('/dashboard/chat', null, '?c=abc')).toBe('/dashboard/chat')
  })

  it('leaves anything else in the address alone', () => {
    expect(paneUrl('/dashboard/chat', 'abc', '?from=alert')).toBe('/dashboard/chat?from=alert&c=abc')
    expect(paneUrl('/dashboard/chat', null, '?from=alert&c=abc')).toBe('/dashboard/chat?from=alert')
  })
})
