import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * iPad behaviour: the AudioContext starts suspended, resume() resolves a
 * moment later, and Silent mode is lifted through navigator.audioSession.
 */
class FakeParam { value = 0; setValueAtTime() {} exponentialRampToValueAtTime() {} linearRampToValueAtTime() {} cancelScheduledValues() {} }
let started = 0
class FakeCtx {
  state: AudioContextState = 'suspended'
  currentTime = 0
  destination = {}
  resume = vi.fn(async () => { this.state = 'running' })
  createGain() { return { gain: new FakeParam(), connect() {}, disconnect() {} } }
  createOscillator() { return { type: 'sine', frequency: new FakeParam(), connect() {}, start: () => { started++ }, stop() {} } }
  createBuffer() { return {} }
  createBufferSource() { return { buffer: null, connect() {}, start() {} } }
}

const session = { type: 'auto' }
const store = new Map<string, string>()

beforeEach(() => {
  vi.resetModules()
  started = 0
  session.type = 'auto'
  store.clear()
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} })
  vi.stubGlobal('AudioContext', FakeCtx)
  vi.stubGlobal('navigator', { audioSession: session })
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const flush = () => new Promise(r => setTimeout(r, 0))

describe('chime on a locked (iPad) audio context', () => {
  it('plays the first tapped preview once audio wakes up, instead of dropping it', async () => {
    const { playAlert } = await import('./chime')
    playAlert('mention', { force: true })
    expect(started).toBe(0)
    await flush()
    expect(started).toBeGreaterThan(0)
  })

  it('plays a tapped preview through Silent mode, then hands the session back', async () => {
    vi.useFakeTimers()
    const { playAlert } = await import('./chime')
    playAlert('alert', { force: true })
    expect(session.type).toBe('playback')
    await vi.advanceTimersByTimeAsync(3000)
    expect(session.type).toBe('auto')
  })

  it('leaves an ordinary message chime to respect Silent mode', async () => {
    const { playChime } = await import('./chime')
    playChime()
    expect(session.type).toBe('auto')
  })

  it('does not start a ring that was stopped before audio woke up', async () => {
    const { startRinging, stopRinging, isRinging } = await import('./chime')
    startRinging(5000)
    stopRinging()
    await flush()
    expect(started).toBe(0)
    expect(isRinging()).toBe(false)
  })
})
