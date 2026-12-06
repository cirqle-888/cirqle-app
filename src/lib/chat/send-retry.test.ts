import { describe, expect, it, vi } from 'vitest'
import { sendWithRetry } from './send-retry'

const offline = () => new TypeError('Failed to fetch')
const noWait = { sleep: async () => undefined }

describe('sendWithRetry', () => {
  it('returns the first answer without trying again', async () => {
    const call = vi.fn(async () => ({ ok: true }))
    await expect(sendWithRetry(call, noWait)).resolves.toEqual({ ok: true })
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('does not retry an answer that says no', async () => {
    const call = vi.fn(async () => ({ ok: false, error: 'Not allowed' }))
    await expect(sendWithRetry(call, noWait)).resolves.toEqual({ ok: false, error: 'Not allowed' })
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('tries again when the request never arrived, then succeeds', async () => {
    const call = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce('sent')
    await expect(sendWithRetry(call, noWait)).resolves.toBe('sent')
    expect(call).toHaveBeenCalledTimes(2)
  })

  it('gives up after the waits run out', async () => {
    const call = vi.fn(async () => { throw offline() })
    await expect(sendWithRetry(call, { ...noWait, waits: [1, 1] })).rejects.toThrow('Failed to fetch')
    expect(call).toHaveBeenCalledTimes(3)
  })

  it('throws a real error at once', async () => {
    const call = vi.fn(async () => { throw new Error('boom') })
    await expect(sendWithRetry(call, noWait)).rejects.toThrow('boom')
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('waits the given time between tries', async () => {
    const slept: number[] = []
    const call = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(offline())
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce('sent')
    await sendWithRetry(call, { waits: [10, 20], sleep: async ms => { slept.push(ms) } })
    expect(slept).toEqual([10, 20])
  })
})
