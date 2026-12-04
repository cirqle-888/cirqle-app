import { describe, expect, it, vi } from 'vitest'
import { guarded, isNetworkError, OFFLINE_ACTION_EVENT } from './network'

describe('isNetworkError', () => {
  it('knows each browser’s wording', () => {
    for (const m of ['Load failed', 'Failed to fetch', 'NetworkError when attempting to fetch resource.',
      'The network connection was lost.', 'The Internet connection appears to be offline.', 'fetch failed']) {
      expect(isNetworkError(new TypeError(m))).toBe(true)
    }
  })
  it('does not mistake real errors for it', () => {
    expect(isNetworkError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false)
    expect(isNetworkError(new Error('Image load failed for avatar'))).toBe(false)
    expect(isNetworkError(new Error('Server Action "abc" was not found on the server'))).toBe(false)
    expect(isNetworkError(null)).toBe(false)
    expect(isNetworkError('Load failed')).toBe(false)
  })
})

describe('guarded', () => {
  it('swallows a network failure and announces it', async () => {
    const seen = vi.fn()
    const target = new EventTarget()
    vi.stubGlobal('window', target)
    target.addEventListener(OFFLINE_ACTION_EVENT, seen)
    await expect(guarded(async () => { throw new TypeError('Load failed') })()).resolves.toBeUndefined()
    expect(seen).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
  it('passes any other error on', async () => {
    await expect(guarded(async () => { throw new Error('boom') })()).rejects.toThrow('boom')
  })
  it('runs the body normally', async () => {
    let ran = false
    await guarded(async () => { ran = true })()
    expect(ran).toBe(true)
  })
})
