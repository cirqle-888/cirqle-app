import { beforeEach, describe, expect, it, vi } from 'vitest'

type Cb = (data: Record<string, unknown>) => void
const listeners = new Map<string, Cb>()
const calls: string[] = []
let android = true
const plugin = {
  startWatch: vi.fn(async () => { calls.push('startWatch'); return { available: true } }),
  stopWatch: vi.fn(async () => { calls.push('stopWatch') }),
  playEar: vi.fn(async (o: { positionMs: number }) => { calls.push(`playEar@${o.positionMs}`) }),
  stopEar: vi.fn(async () => { calls.push('stopEar'); return { positionMs: 9000 } }),
  addListener: (event: string, cb: Cb) => { listeners.set(event, cb); return { remove: () => { listeners.delete(event) } } },
}
vi.mock('@/lib/native', () => ({ isAndroid: () => android, capPlugin: () => plugin }))

const { watchEar, canGoToEar, earStartMs } = await import('./ear-speaker')
const flush = () => new Promise(r => setTimeout(r, 0))
const emit = (event: string, data: Record<string, unknown> = {}) => listeners.get(event)?.(data)

function session() {
  const log: string[] = []
  const s = watchEar({
    url: 'https://files.example/v.webm', rate: () => 1.5,
    onNear: () => { log.push('near'); return 5000 },
    onAway: ms => log.push(`away@${ms}`),
    onProgress: ms => log.push(`at@${ms}`),
    onEnded: () => log.push('ended'),
  })
  return { s, log }
}

describe('voice notes to the ear', () => {
  beforeEach(() => { listeners.clear(); calls.length = 0; android = true })

  it('a note kept online, or one still on the device, goes to the ear', () => {
    expect(canGoToEar('https://x/y.webm')).toBe(true)
    expect(canGoToEar('blob:https://app/123')).toBe(true)
    expect(canGoToEar('data:audio/webm;base64,AAAA')).toBe(false)
    expect(canGoToEar(null)).toBe(false)
  })

  it('goes back a moment, so nothing is missed while lifting the phone', () => {
    expect(earStartMs(5000)).toBe(3500)
    expect(earStartMs(400)).toBe(0)
  })

  it('does nothing outside the Android app', () => {
    android = false
    expect(session().s).toBeNull()
  })

  it('to the ear: the loudspeaker pauses and the earpiece carries on; away: back to the loudspeaker where it got to', async () => {
    const { s, log } = session()
    expect(s).not.toBeNull()
    await flush()
    expect(calls).toEqual(['startWatch'])
    emit('proximity', { near: true })
    await flush()
    expect(log).toEqual(['near'])
    expect(calls).toContain('playEar@3500')
    expect(plugin.playEar).toHaveBeenLastCalledWith({ url: 'https://files.example/v.webm', positionMs: 3500, rate: 1.5 })
    emit('earProgress', { positionMs: 6000, durationMs: 20000 })
    emit('proximity', { near: false })
    await flush()
    expect(log).toEqual(['near', 'at@6000', 'away@9000'])
  })

  it('a note that ends at the ear says so', async () => {
    const { log } = session()
    await flush()
    emit('proximity', { near: true })
    emit('earEnded')
    expect(log).toEqual(['near', 'ended'])
  })

  it('stopping lets go of the sensor and every listener', async () => {
    const { s } = session()
    await flush()
    s!.stop()
    await flush()
    expect(calls).toContain('stopWatch')
    expect(listeners.size).toBe(0)
  })
})
