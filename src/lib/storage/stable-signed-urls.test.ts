import { describe, it, expect, vi, beforeEach } from 'vitest'

// Next's data cache: shared between server instances.
const next = vi.hoisted(() => ({ store: new Map<string, unknown>() }))
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, keyParts: string[]) => async () => {
    const key = JSON.stringify(keyParts)
    if (next.store.has(key)) return next.store.get(key)
    const value = await fn()
    next.store.set(key, value)
    return value
  },
}))

import { REUSED_FOR_SECONDS, SIGNED_FOR_SECONDS, resetStableSignedUrls, stableSignedUrls } from './stable-signed-urls'

/** Supabase storage: every signing gives a NEW token, as the real one does. */
function bucket(opts: { refuse?: string[] } = {}) {
  let n = 0
  const calls: { paths: string[]; expiresIn: number }[] = []
  return {
    calls,
    createSignedUrls: async (paths: string[], expiresIn: number) => {
      calls.push({ paths, expiresIn })
      return {
        data: paths.map(path => opts.refuse?.includes(path)
          ? { path, signedUrl: null, error: 'Object not found' }
          : { path, signedUrl: `https://x.supabase.co/storage/v1/object/sign/chat-attachments/${path}?token=t${++n}`, error: null }),
        error: null,
      }
    },
  }
}

const T = Date.parse('2026-12-10T01:00:00Z')     // an hour into a 12-hour window
const HOUR = 3600_000

beforeEach(() => { next.store.clear(); resetStableSignedUrls() })

describe('stable signed links', () => {
  it('hands out the SAME link every time the chat is opened', async () => {
    const b = bucket()
    const first = await stableSignedUrls('chat-attachments', b, ['a.jpg', 'voice.webm'], T)
    const again = await stableSignedUrls('chat-attachments', b, ['a.jpg', 'voice.webm'], T + 5 * 60_000)
    const later = await stableSignedUrls('chat-attachments', b, ['voice.webm'], T + 6 * HOUR)
    expect(again.get('a.jpg')).toBe(first.get('a.jpg'))
    expect(later.get('voice.webm')).toBe(first.get('voice.webm'))
    expect(b.calls).toHaveLength(1)                               // signed once, not on every render
  })

  it('signs everything that is new in ONE request, and only what is new', async () => {
    const b = bucket()
    await stableSignedUrls('chat-attachments', b, ['a.jpg', 'b.jpg'], T)
    await stableSignedUrls('chat-attachments', b, ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'], T + 1000)
    expect(b.calls).toHaveLength(2)
    expect(b.calls[1].paths.sort()).toEqual(['c.jpg', 'd.jpg'])
  })

  it('another server instance hands out the same link (it is shared, not per instance)', async () => {
    const b = bucket()
    const here = await stableSignedUrls('chat-attachments', b, ['a.jpg'], T)
    resetStableSignedUrls()                                       // a different instance: empty memory, same shared cache
    const there = await stableSignedUrls('chat-attachments', b, ['a.jpg'], T + 1000)
    expect(there.get('a.jpg')).toBe(here.get('a.jpg'))
    expect(b.calls).toHaveLength(1)
  })

  it('a link in someone\'s hands always has at least 12 hours left', async () => {
    const b = bucket()
    await stableSignedUrls('chat-attachments', b, ['a.jpg'], T)
    expect(b.calls[0].expiresIn).toBe(SIGNED_FOR_SECONDS)
    // Handed out only inside the 12-hour window it was made in…
    expect(SIGNED_FOR_SECONDS - REUSED_FOR_SECONDS).toBeGreaterThanOrEqual(12 * 3600)
    // …and a new one is signed once that window has closed.
    const next12 = await stableSignedUrls('chat-attachments', b, ['a.jpg'], T + 12 * HOUR)
    expect(b.calls).toHaveLength(2)
    expect(next12.get('a.jpg')).toBeDefined()
  })

  it('keeps buckets and files apart', async () => {
    const b = bucket()
    const one = await stableSignedUrls('chat-attachments', b, ['a.jpg'], T)
    const two = await stableSignedUrls('client-assets', b, ['a.jpg'], T)
    expect(two.get('a.jpg')).not.toBe(one.get('a.jpg'))
  })

  it('a file that cannot be signed is left out, and is tried again next time', async () => {
    const refusing = bucket({ refuse: ['gone.jpg'] })
    const res = await stableSignedUrls('chat-attachments', refusing, ['a.jpg', 'gone.jpg'], T)
    expect(res.has('gone.jpg')).toBe(false)
    expect(res.get('a.jpg')).toBeDefined()
    const working = bucket()
    const retry = await stableSignedUrls('chat-attachments', working, ['gone.jpg'], T + 1000)
    expect(retry.get('gone.jpg')).toBeDefined()
  })

  it('asks for nothing when there is nothing to sign', async () => {
    const b = bucket()
    expect((await stableSignedUrls('chat-attachments', b, [], T)).size).toBe(0)
    expect(b.calls).toHaveLength(0)
  })
})
