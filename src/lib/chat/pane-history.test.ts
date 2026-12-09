import { describe, expect, it } from 'vitest'
import { heldByHand, historyAction, linkStillCurrent, ownPaneState, paneFromSearch, paneUrl, stepAddedHere } from './pane-history'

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

describe('ownPaneState', () => {
  it('never passes Next.js bookkeeping on, so Next tells its router about the new address', () => {
    const nextEntry = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['x'], cirqlePane: true }
    expect(ownPaneState(nextEntry)).toEqual({ cirqlePane: true })
    expect(ownPaneState({ __NA: true })).toEqual({})
    expect(Object.keys(ownPaneState(nextEntry))).not.toContain('__NA')
  })

  it('keeps our own marker only where we set it', () => {
    expect(ownPaneState(null)).toEqual({})
    expect(ownPaneState(undefined)).toEqual({})
    expect(ownPaneState({ cirqlePane: false })).toEqual({})
  })
})

describe('linkStillCurrent', () => {
  it('acts on a link only while the address bar still names that chat', () => {
    expect(linkStillCurrent('a', '?c=a')).toBe(true)
    expect(linkStillCurrent('a', '?c=b')).toBe(false)
    expect(linkStillCurrent('a', '')).toBe(false)
    expect(linkStillCurrent('a', '?x=1&c=a')).toBe(true)
  })
})

describe('stepAddedHere', () => {
  it('is true only for a chat step this page load added', () => {
    expect(stepAddedHere({ cirqlePane: true, cirqlePage: 'p1' }, 'p1')).toBe(true)
  })

  it('is false for a step left by an earlier load (a reload, or a tab Safari restored)', () => {
    expect(stepAddedHere({ cirqlePane: true, cirqlePage: 'old' }, 'p1')).toBe(false)
    expect(stepAddedHere({ cirqlePane: true }, 'p1')).toBe(false)
  })

  it('is false when there is no chat step (opened from a link or a notification)', () => {
    expect(stepAddedHere(null, 'p1')).toBe(false)
    expect(stepAddedHere({ __NA: true }, 'p1')).toBe(false)
  })
})

describe('ownPaneState keeps which load added the step', () => {
  it('carries the page id when moving between chats', () => {
    expect(ownPaneState({ __NA: true, cirqlePane: true, cirqlePage: 'p1' })).toEqual({ cirqlePane: true, cirqlePage: 'p1' })
  })
})

describe('heldByHand', () => {
  it('holds the open chat just after a keystroke or a hand-opened chat', () => {
    expect(heldByHand(10_000, 9_500, 0)).toBe(true)
    expect(heldByHand(10_000, 0, 9_000)).toBe(true)
  })
  it('lets the address switch chats once the person has been idle', () => {
    expect(heldByHand(10_000, 8_000, 7_000)).toBe(false)
    expect(heldByHand(10_000, 0, 0)).toBe(false)
  })
})
