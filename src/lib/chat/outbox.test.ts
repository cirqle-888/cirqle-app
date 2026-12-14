import { describe, expect, it, vi } from 'vitest'
import { createOutbox, outboxBackoff, outboxFor, type OutboxDeps, type OutboxItem, type OutboxStore, type SendOutcome } from './outbox'

type Saved = { id: string }
const offlineError = () => new TypeError('Failed to fetch')
const isTransportError = (e: unknown) => e instanceof TypeError

function memoryStore(seed: OutboxItem[] = []) {
  const rows = new Map(seed.map(r => [r.id, r]))
  const store: OutboxStore = {
    load: async owner => [...rows.values()].filter(r => r.owner === owner),
    put: async item => { rows.set(item.id, item) },
    remove: async id => { rows.delete(id) },
  }
  return { store, rows }
}

const text = (id: string, at: number, extra: Partial<OutboxItem> = {}) => ({
  id, owner: 'me', conversationId: 'c1', kind: 'text' as const,
  createdAt: new Date(at).toISOString(), body: `message ${id}`, replyToId: null, ...extra,
})

function setup(over: Partial<OutboxDeps<Saved>> & { seed?: OutboxItem[]; online?: boolean } = {}) {
  const { store, rows } = memoryStore(over.seed)
  const net = { online: over.online ?? true }
  const timers: { fn: () => void; ms: number }[] = []
  const sent: string[] = []
  const send = over.send ?? vi.fn(async (item: OutboxItem): Promise<SendOutcome<Saved>> => ({ ok: true, message: { id: item.id } }))
  const outbox = createOutbox<Saved>({
    store, send, isTransportError,
    isOnline: () => net.online,
    onSent: item => { sent.push(item.id) },
    schedule: (fn, ms) => { timers.push({ fn, ms }) },
    ...over,
  })
  return { outbox, rows, net, timers, sent, send }
}

/** Let every started send and store write finish. */
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

describe('chat outbox', () => {
  it('sends a message at once when there is a connection, and forgets it', async () => {
    const { outbox, rows, sent } = setup()
    outbox.enqueue(text('a', 1))
    expect(outbox.items().map(i => i.id)).toEqual(['a'])
    await settle()
    expect(sent).toEqual(['a'])
    expect(outbox.items()).toEqual([])
    expect(rows.size).toBe(0)
  })

  it('keeps messages written with no connection, and sends them in order when it returns', async () => {
    const { outbox, rows, net, sent, send } = setup({ online: false })
    outbox.enqueue(text('a', 1))
    outbox.enqueue(text('b', 2, { kind: 'voice' }))
    outbox.enqueue(text('c', 3))
    await settle()
    expect(send).not.toHaveBeenCalled()
    expect(outbox.items().map(i => i.state)).toEqual(['queued', 'queued', 'queued'])
    expect([...rows.keys()]).toEqual(['a', 'b', 'c'])

    net.online = true
    await outbox.flush()
    expect(sent).toEqual(['a', 'b', 'c'])
    expect(outbox.items()).toEqual([])
    expect(rows.size).toBe(0)
  })

  it('sends one at a time: the second waits for the first to be answered', async () => {
    let release!: (o: SendOutcome<Saved>) => void
    const send = vi.fn<(item: OutboxItem) => Promise<SendOutcome<Saved>>>()
      .mockImplementationOnce(() => new Promise<SendOutcome<Saved>>(r => { release = r }))
      .mockImplementation(async item => ({ ok: true, message: { id: item.id } }))
    const { outbox, sent } = setup({ send })
    outbox.enqueue(text('a', 1))
    outbox.enqueue(text('b', 2))
    await settle()
    expect(send).toHaveBeenCalledTimes(1)
    expect(outbox.items().map(i => i.state)).toEqual(['sending', 'queued'])
    release({ ok: true, message: { id: 'a' } })
    await settle()
    expect(sent).toEqual(['a', 'b'])
  })

  it('a request that never arrived keeps its place and is tried again, waiting longer each time', async () => {
    const send = vi.fn<(item: OutboxItem) => Promise<SendOutcome<Saved>>>()
      .mockRejectedValueOnce(offlineError())
      .mockRejectedValueOnce(offlineError())
      .mockImplementation(async item => ({ ok: true, message: { id: item.id } }))
    const { outbox, timers, sent } = setup({ send })
    outbox.enqueue(text('a', 1))
    outbox.enqueue(text('b', 2))
    await settle()
    // Still first in line, still with its clock; the one behind did not jump ahead.
    expect(outbox.items().map(i => [i.id, i.state, i.attempts])).toEqual([['a', 'queued', 1], ['b', 'queued', 0]])
    expect(send).toHaveBeenCalledTimes(1)
    expect(timers.map(t => t.ms)).toEqual([outboxBackoff(1)])

    timers.shift()!.fn()
    await settle()
    expect(outbox.items()[0].attempts).toBe(2)
    expect(timers.map(t => t.ms)).toEqual([outboxBackoff(2)])
    expect(outboxBackoff(2)).toBeGreaterThan(outboxBackoff(1))

    timers.shift()!.fn()
    await settle()
    expect(sent).toEqual(['a', 'b'])
    expect(outbox.items()).toEqual([])
  })

  it('waits at most a minute between tries', () => {
    expect(outboxBackoff(50)).toBe(60_000)
  })

  it('an answer of "no" marks the message not sent, and the ones behind it still go', async () => {
    const send = vi.fn(async (item: OutboxItem): Promise<SendOutcome<Saved>> =>
      item.id === 'a' ? { ok: false, error: 'You are no longer in this chat.' } : { ok: true, message: { id: item.id } })
    const { outbox, rows, sent } = setup({ send })
    outbox.enqueue(text('a', 1))
    outbox.enqueue(text('b', 2))
    await settle()
    expect(sent).toEqual(['b'])
    expect(outbox.items().map(i => [i.id, i.state, i.error])).toEqual([['a', 'failed', 'You are no longer in this chat.']])
    // Kept on the device, so it is still there after a restart.
    expect(rows.get('a')?.state).toBe('failed')
    // And it is not tried again by itself.
    await outbox.flush()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('a not-sent message goes again with a tap', async () => {
    const send = vi.fn<(item: OutboxItem) => Promise<SendOutcome<Saved>>>()
      .mockResolvedValueOnce({ ok: false, error: 'Signed out.' })
      .mockImplementation(async item => ({ ok: true, message: { id: item.id } }))
    const { outbox, sent } = setup({ send })
    outbox.enqueue(text('a', 1))
    await settle()
    expect(outbox.items()[0].state).toBe('failed')
    outbox.retry('a')
    expect(outbox.items()[0]).toMatchObject({ state: 'queued', error: null })
    await settle()
    expect(sent).toEqual(['a'])
  })

  it('an unexpected error is "not sent", not an endless retry', async () => {
    const send = vi.fn(async (): Promise<SendOutcome<Saved>> => { throw new Error('boom') })
    const { outbox, timers } = setup({ send })
    outbox.enqueue(text('a', 1))
    await settle()
    expect(outbox.items()[0]).toMatchObject({ state: 'failed', error: 'boom' })
    expect(timers).toEqual([])
  })

  it('a waiting or not-sent message can be deleted; one on its way cannot', async () => {
    const { outbox, rows, net } = setup({ online: false })
    outbox.enqueue(text('a', 1))
    await settle()
    outbox.discard('a')
    await settle()
    expect(outbox.items()).toEqual([])
    expect(rows.size).toBe(0)

    net.online = true
    let release!: (o: SendOutcome<Saved>) => void
    const busy = setup({ send: () => new Promise<SendOutcome<Saved>>(r => { release = r }) })
    busy.outbox.enqueue(text('b', 2))
    await settle()
    busy.outbox.discard('b')
    expect(busy.outbox.items().map(i => i.id)).toEqual(['b'])
    release({ ok: true, message: { id: 'b' } })
    await settle()
    expect(busy.sent).toEqual(['b'])
  })

  it('brings back what was left unsent on the device, and sends it', async () => {
    const seed: OutboxItem[] = [
      { ...text('b', 2), state: 'queued', attempts: 0 },
      // The app was closed mid-send: whether it arrived is unknown, so it goes again (the server keeps one).
      { ...text('a', 1), state: 'sending', attempts: 0 },
      { ...text('x', 0, { owner: 'someone-else' }), state: 'queued', attempts: 0 },
    ]
    const { outbox, sent, net } = setup({ seed, online: false })
    await outbox.load('me')
    expect(outbox.items().map(i => [i.id, i.state])).toEqual([['a', 'queued'], ['b', 'queued']])
    net.online = true
    await outbox.flush()
    expect(sent).toEqual(['a', 'b'])
  })

  it('keeps what a send learned for the next try (a voice note already uploaded)', async () => {
    const paths: (string | null | undefined)[] = []
    const send = vi.fn<OutboxDeps<Saved>['send']>()
      .mockImplementationOnce(async (item, keep) => {
        paths.push(item.voice?.storagePath)
        keep({ voice: { ...item.voice!, storagePath: 'c1/voice.webm' } })
        throw offlineError()
      })
      .mockImplementation(async item => { paths.push(item.voice?.storagePath); return { ok: true, message: { id: item.id } } })
    const { outbox, timers, rows } = setup({ send })
    const blob = new Blob(['sound'], { type: 'audio/webm' })
    outbox.enqueue(text('v', 1, { kind: 'voice', body: '', voice: { blob, mimeType: 'audio/webm', durationMs: 2000, peaks: [0.5] } }))
    await settle()
    expect(rows.get('v')?.voice?.storagePath).toBe('c1/voice.webm')
    timers.shift()!.fn()
    await settle()
    expect(paths).toEqual([undefined, 'c1/voice.webm'])
  })

  it('lets go quietly of a message another tab has already sent', async () => {
    const send = vi.fn(async (): Promise<SendOutcome<Saved>> => ({ ok: false, gone: true }))
    const { outbox, sent } = setup({ send })
    outbox.enqueue(text('a', 1))
    await settle()
    expect(outbox.items()).toEqual([])
    expect(sent).toEqual([])
  })

  it('follows the device when another tab changed it', async () => {
    const { outbox, rows, net } = setup({ online: false })
    outbox.enqueue(text('a', 1))
    outbox.enqueue(text('b', 2))
    await settle()
    rows.delete('a') // sent by the other tab
    rows.set('c', { ...text('c', 3), state: 'queued', attempts: 0 })
    await outbox.sync('me')
    expect(outbox.items().map(i => i.id)).toEqual(['b', 'c'])
    expect(net.online).toBe(false)
  })

  it('tells its listeners on every change, and gives a new list each time', async () => {
    const { outbox } = setup({ online: false })
    const seen: (readonly OutboxItem[])[] = []
    const off = outbox.subscribe(() => seen.push(outbox.items()))
    outbox.enqueue(text('a', 1))
    outbox.discard('a')
    off()
    outbox.enqueue(text('b', 2))
    expect(seen.map(l => l.length)).toEqual([1, 0])
    expect(seen[0]).not.toBe(seen[1])
  })

  it('shows each chat only its own waiting messages', () => {
    const items = [
      { ...text('a', 1), state: 'queued' as const, attempts: 0 },
      { ...text('b', 2, { conversationId: 'c2' }), state: 'queued' as const, attempts: 0 },
    ]
    expect(outboxFor(items, 'c2').map(i => i.id)).toEqual(['b'])
    expect(outboxFor(items, null)).toEqual([])
  })

  it('keeps a thread\'s waiting replies in the thread, out of the chat itself', () => {
    const items = [
      { ...text('a', 1), state: 'queued' as const, attempts: 0 },
      { ...text('r', 2, { parentId: 'root-1' }), state: 'queued' as const, attempts: 0 },
      { ...text('s', 3, { parentId: 'root-2' }), state: 'queued' as const, attempts: 0 },
    ]
    expect(outboxFor(items, 'c1').map(i => i.id)).toEqual(['a'])
    expect(outboxFor(items, 'c1', 'root-1').map(i => i.id)).toEqual(['r'])
  })

  it('a picture already stored is not sent again on the next try', async () => {
    const seen: (string | undefined)[] = []
    const up = { storagePath: 'c1/p.webp', fileName: 'p.webp', mimeType: 'image/webp', sizeBytes: 3, originalStoragePath: null, originalSizeBytes: null, width: 10, height: 10 }
    const send = vi.fn<OutboxDeps<Saved>['send']>()
      .mockImplementationOnce(async (item, keep) => { seen.push(item.file?.uploaded?.storagePath); keep({ file: { ...item.file!, uploaded: up } }); throw offlineError() })
      .mockImplementation(async item => { seen.push(item.file?.uploaded?.storagePath); return { ok: true, message: { id: item.id } } })
    const { outbox, timers, sent } = setup({ send })
    outbox.enqueue(text('f', 1, { kind: 'file', body: 'caption', file: { blob: new Blob(['abc']), name: 'p.png', mimeType: 'image/png' } }))
    await settle()
    timers.shift()!.fn()
    await settle()
    expect(seen).toEqual([undefined, 'c1/p.webp'])
    expect(sent).toEqual(['f'])
  })
})
