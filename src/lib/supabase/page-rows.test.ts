import { describe, expect, it } from 'vitest'
import { pageRows, pageRowsIn } from './page-rows'

/** A stand-in query: `.range(from, to)` answers with that slice of `all`. */
const queryOver = (all: number[], failAt?: number) => ({
  calls: 0,
  range(from: number, to: number) {
    const call = this.calls++
    if (failAt === call) return Promise.resolve({ data: null, error: { message: 'boom' } })
    return Promise.resolve({ data: all.slice(from, to + 1), error: null })
  },
})

describe('pageRows', () => {
  it('reads past the 1,000-row cap', async () => {
    const all = Array.from({ length: 2500 }, (_, i) => i)
    const q = queryOver(all)
    const res = await pageRows(q)
    expect(res.data).toHaveLength(2500)
    expect(res.error).toBeUndefined()
    expect(q.calls).toBe(3)
  })

  it('stops after a short page', async () => {
    const q = queryOver([1, 2, 3])
    expect((await pageRows(q)).data).toEqual([1, 2, 3])
    expect(q.calls).toBe(1)
  })

  it('reports a failed page and keeps what came before it', async () => {
    const all = Array.from({ length: 1500 }, (_, i) => i)
    const res = await pageRows(queryOver(all, 1))
    expect(res.data).toHaveLength(1000)
    expect(res.error).toEqual({ message: 'boom' })
  })
})

describe('pageRowsIn', () => {
  it('reads every chunk of ids, each id once', async () => {
    const seen: string[][] = []
    const res = await pageRowsIn(chunk => { seen.push(chunk); return queryOver(chunk.map(Number)) }, ['1', '2', '2', '3'], 2)
    expect(seen).toEqual([['1', '2'], ['3']])
    expect(res.data).toEqual([1, 2, 3])
  })

  it('stops at the first failed chunk', async () => {
    const res = await pageRowsIn(() => queryOver([1], 0), ['a', 'b'], 1)
    expect(res.error).toBeTruthy()
  })
})
