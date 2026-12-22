import { beforeEach, describe, expect, it } from 'vitest'
import { createSessionStore, PIECE } from '../src/session-store'

const KEY = 'sb-project-auth-token'
let safe: Map<string, string>
let plain: Map<string, string>
let failAfter = Infinity
const make = () => createSessionStore({
  getItemAsync: async k => safe.get(k) ?? null,
  setItemAsync: async (k, v) => {
    if (failAfter-- <= 0) throw new Error('the app was closed')
    if (!/^[\w.-]+$/.test(k)) throw new Error(`bad key ${k}`)
    if (Buffer.byteLength(v) > 2048) throw new Error('too large')
    safe.set(k, v)
  },
  deleteItemAsync: async k => { safe.delete(k) },
}, { getItem: async k => plain.get(k) ?? null, removeItem: async k => { plain.delete(k) } })

beforeEach(() => { safe = new Map(); plain = new Map(); failAfter = Infinity })

describe('the sign-in on the phone', () => {
  it('keeps a session far larger than one value may be, with any letters in it', async () => {
    const session = JSON.stringify({ access_token: 'x'.repeat(PIECE * 3), name: 'മലയാളം 🎉' })
    await make().setItem(KEY, session)
    expect(JSON.parse((await make().getItem(KEY))!)).toEqual(JSON.parse(session))
  })

  it('leaves no piece of an older session behind', async () => {
    const s = make()
    await s.setItem(KEY, 'a'.repeat(PIECE * 5))
    await s.setItem(KEY, 'short')
    expect(await s.getItem(KEY)).toBe('short')
    expect(safe.size).toBe(2)
    await s.removeItem(KEY)
    expect(safe.size).toBe(0)
    expect(await s.getItem(KEY)).toBeNull()
  })

  it('closed half way through saving, the old session is still whole', async () => {
    const s = make()
    await s.setItem(KEY, 'old'.repeat(1000))
    for (let step = 0; step < 4; step++) {
      failAfter = step
      await expect(s.setItem(KEY, 'n'.repeat(PIECE * 3))).rejects.toThrow()
      failAfter = Infinity
      expect(await make().getItem(KEY)).toBe('old'.repeat(1000))
    }
  })

  it('moves the plain-file session of app 0.1 into the safe, once', async () => {
    plain.set(KEY, 'from 0.1')
    expect(await make().getItem(KEY)).toBe('from 0.1')
    expect(plain.size).toBe(0)
    expect(await make().getItem(KEY)).toBe('from 0.1')
  })
})
