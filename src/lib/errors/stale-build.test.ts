import { afterEach, describe, expect, it, vi } from 'vitest'
import { isStaleBuildError, reloadForNewBuild, shouldAutoReload, STALE_RELOAD_KEY, unreachableMessage } from './stale-build'

describe('isStaleBuildError', () => {
  it('recognises a server action from an older build', () => {
    expect(isStaleBuildError(new Error('Server Action "7f3a9c" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action'))).toBe(true)
  })
  it('recognises missing lazy chunks across bundlers and browsers', () => {
    const chunk = Object.assign(new Error('Loading chunk 482 failed.'), { name: 'ChunkLoadError' })
    expect(isStaleBuildError(chunk)).toBe(true)
    expect(isStaleBuildError(new Error('Failed to load chunk /_next/static/chunks/abc123.js from module 991'))).toBe(true)
    expect(isStaleBuildError(new TypeError('Failed to fetch dynamically imported module: https://app.cirqle.work/_next/x.js'))).toBe(true)
    expect(isStaleBuildError(new TypeError('Importing a module script failed.'))).toBe(true)
  })
  it('leaves ordinary bugs alone', () => {
    expect(isStaleBuildError(new TypeError("Cannot read properties of undefined (reading 'name')"))).toBe(false)
    expect(isStaleBuildError(new Error('An unexpected response was received from the server.'))).toBe(false)
    expect(isStaleBuildError(null)).toBe(false)
    expect(isStaleBuildError('Loading chunk 1 failed')).toBe(false)
  })
})

describe('shouldAutoReload', () => {
  it('reloads the first time and again only after a minute', () => {
    expect(shouldAutoReload(null, 1_000_000)).toBe(true)
    expect(shouldAutoReload(1_000_000, 1_030_000)).toBe(false)
    expect(shouldAutoReload(1_000_000, 1_061_000)).toBe(true)
  })
})

describe('unreachableMessage', () => {
  it('asks for a reload when the page is from before an update', () => {
    expect(unreachableMessage(new Error('Server Action "abc" was not found on the server.'))).toMatch(/reload/i)
  })

  it('blames the connection otherwise, and says the text is kept', () => {
    const msg = unreachableMessage(new TypeError('Failed to fetch'))
    expect(msg).toMatch(/connection/i)
    expect(msg).toMatch(/still here/i)
  })
})

describe('reloadForNewBuild', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  function fakeTab(saved: Record<string, string> = {}) {
    const reload = vi.fn()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => saved[k] ?? null,
      setItem: (k: string, v: string) => { saved[k] = v },
    })
    vi.stubGlobal('window', { location: { reload } })
    return { reload, saved }
  }

  it('reloads the tab once, after a short pause, and notes when', () => {
    vi.useFakeTimers()
    const { reload, saved } = fakeTab()
    expect(reloadForNewBuild(500)).toBe(true)
    expect(reload).not.toHaveBeenCalled()
    vi.advanceTimersByTime(500)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(Number(saved[STALE_RELOAD_KEY])).toBeGreaterThan(0)
  })

  it('does not reload again within a minute (a reload that did not help)', () => {
    vi.useFakeTimers()
    const { reload } = fakeTab({ [STALE_RELOAD_KEY]: String(Date.now() - 10_000) })
    expect(reloadForNewBuild()).toBe(false)
    vi.advanceTimersByTime(5000)
    expect(reload).not.toHaveBeenCalled()
  })

  it('does nothing on the server', () => {
    expect(reloadForNewBuild()).toBe(false)
  })
})
