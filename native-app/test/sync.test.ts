import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Conversation, Message } from '../src/types'

/**
 * A stand-in server with the real one's rules: a list of changes with
 * positions, pages of three messages, one copy per client id.
 */
const at = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString().replace('Z', '000+00:00')
const msg = (n: number, chat = 'a', over: Partial<Message> = {}): Message => ({
  id: `${chat}${n}`, conversationId: chat, senderId: 'other', senderCqid: 'CQID02', body: `m${n}`, kind: 'text', createdAt: at(n),
  editedAt: null, deletedAt: null, attachments: [], readerIds: [], deliveredIds: [], ...over,
})
class Server {
  messages = new Map<string, Message>()
  log: { m?: string; c?: string; k: 'message' | 'chat' | 'reset' }[] = []
  chats = ['a', 'b']
  calls: string[] = []
  state: 'up' | 'down' | 'signed-out' = 'up'
  feed = true
  waiting = false
  resetNext = false
  refuse: string | null = null
  pageSize = 100
  hold: Promise<void> | null = null
  /** What the phone sent, as the server received it. */
  sent: Record<string, string>[] = []
  /** Paths the store holds: an upload that got through. */
  stored = new Set<string>()

  say(m: Message) { this.messages.set(m.id, m); this.log.push({ m: m.id, k: 'message' }) }
  drop(id: string) { this.messages.delete(id); this.log.push({ m: id, k: 'message' }) }
  of(chat: string) { return [...this.messages.values()].filter(m => m.conversationId === chat).sort((x, y) => (x.createdAt < y.createdAt ? -1 : 1)) }

  async answer(path: string, body?: Record<string, string>): Promise<unknown> {
    this.calls.push(path)
    if (this.hold) await this.hold
    if (this.state === 'down') throw new Offline('down')
    if (this.state === 'signed-out') throw new SignedOut()
    const url = new URL(path, 'https://x')
    const q = url.searchParams
    if (url.pathname === '/sync') {
      if (!this.feed) return { ok: false, error: 'sync-unavailable' }
      const after = q.get('after')
      if (after === null || this.resetNext) {
        this.resetNext = false
        return { ok: true, data: { messages: [], gone: [], resetChats: [], listChanged: false, cursor: `1:${this.log.length}`, more: false, reset: true, waiting: false } }
      }
      const from = Number(after.split(':')[1])
      const rows = this.log.slice(from, from + this.pageSize)
      const ids = [...new Set(rows.filter(r => r.m).map(r => r.m!))]
      return { ok: true, data: {
        messages: ids.flatMap(id => this.messages.get(id) ?? []), gone: ids.filter(id => !this.messages.has(id)),
        resetChats: rows.filter(r => r.k === 'reset').map(r => r.c), listChanged: rows.some(r => r.k !== 'message'),
        cursor: `1:${from + rows.length}`, more: from + rows.length < this.log.length, reset: false, waiting: this.waiting,
      } }
    }
    if (url.pathname === '/conversations') return { ok: true, data: this.chats.map(id => {
      const last = this.of(id).at(-1)
      return { id, type: 'group', name: id, unread: 0, pinned: false, canPost: true, blocked: false,
        lastMessage: last ? { body: last.body, senderCqid: last.senderCqid, createdAt: last.createdAt } : null } satisfies Conversation
    }) }
    if (url.pathname === '/messages') {
      const before = q.get('before')
      const all = this.of(q.get('c')!).filter(m => !before || m.createdAt < before)
      const page = all.slice(-3)
      return { ok: true, data: { messages: page, nextCursor: all.length > 3 ? page[0].createdAt : null } }
    }
    if (url.pathname === '/send') {
      if (this.refuse) return { ok: false, error: this.refuse }
      const saved = this.messages.get(body!.clientId) ?? msg(5000 + this.messages.size, body!.conversationId, { id: body!.clientId, body: body!.body, senderId: 'me' })
      if (!this.messages.has(saved.id)) this.say(saved)
      this.sent.push(body!)
      return { ok: true, data: saved }
    }
    if (url.pathname === '/upload-url') {
      if (this.refuse) return { ok: false, error: this.refuse }
      return { ok: true, data: { store: 'supabase', signedUrl: 'https://store.test/up', token: 't', storagePath: `${body!.conversationId}/${this.calls.length}/${body!.fileName}` } }
    }
    if (url.pathname === '/send-voice' || url.pathname === '/send-file') {
      if (!this.stored.has(body!.storagePath)) return { ok: false, error: 'Upload not found — try again.' }
      const voice = url.pathname === '/send-voice'
      const saved = this.messages.get(body!.clientId) ?? msg(5000 + this.messages.size, body!.conversationId, {
        id: body!.clientId, body: voice ? '' : body!.caption, senderId: 'me', kind: voice ? 'voice' : 'file',
        attachments: [{ id: `att-${body!.clientId}`, fileName: voice ? 'voice-note.m4a' : body!.fileName, mimeType: body!.mimeType, url: 'https://store.test/get' }],
      })
      if (!this.messages.has(saved.id)) this.say(saved)
      this.sent.push(body!)
      return { ok: true, data: saved }
    }
    if (url.pathname === '/react') {
      if (this.refuse) return { ok: false, error: this.refuse }
      return { ok: true, data: null }
    }
    if (url.pathname === '/message') {
      const m = this.messages.get(q.get('id')!)
      return m ? { ok: true, data: m } : { ok: false, error: 'Message not found.' }
    }
    return { ok: true, data: null }
  }
}
class Offline extends Error {}
class SignedOut extends Error {}
class UploadRefused extends Error {}
class UploadLost extends Error {}

/** The phone's files and the store, stood in for: which files exist, and whether the store can be reached. */
const phone = { files: new Set<string>(), store: 'up' as 'up' | 'down', uploads: 0, adopted: [] as string[], forgotten: 0 }
const filesStub = {
  UploadRefused, UploadLost,
  exists: (uri: string) => phone.files.has(uri),
  sizeOf: (uri: string) => (phone.files.has(uri) ? 4200 : 0),
  remove: (uri: string) => { phone.files.delete(uri) },
  upload: async (target: { storagePath: string }, uri: string, _mime: string, onProgress?: (f: number) => void) => {
    if (!phone.files.has(uri)) throw new UploadRefused('The file is no longer on this phone.')
    if (phone.store === 'down') throw new UploadLost('no connection')
    phone.uploads++; onProgress?.(1); server.stored.add(target.storagePath)
  },
  adopt: (uri: string) => { phone.adopted.push(uri) },
  forgetAll: () => { phone.forgotten++ },
}

let server: Server
let sync: typeof import('../src/sync')
let db: typeof import('../src/db')
let account: typeof import('../src/account')
const ME = { employeeId: 'me', cqid: 'CQID01' }

/** A phone starting the app: every module fresh, over a new or a given database. */
async function start(disk?: DatabaseSync) {
  vi.resetModules()
  vi.doMock('../src/api', () => ({
    Offline, SignedOut,
    api: { get: (p: string) => server.answer(p), post: (p: string, b: Record<string, string>) => server.answer(p, b) },
  }))
  vi.doMock('../src/files', () => filesStub)
  if (disk) (await import('./expo-sqlite')).useDatabase(disk)
  sync = await import('../src/sync'); db = await import('../src/db'); account = await import('../src/account')
  account.isNow(ME)
}
const texts = (chat = 'a', limit = 100) => db.readMessages(chat, limit).map(m => m.body)
/** Let what was just started run to its end (not the timers set for later tries). */
const settle = () => vi.advanceTimersByTimeAsync(1)
const count = (path: string) => server.calls.filter(c => c.startsWith(path)).length

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22) })
  server = new Server()
  Object.assign(phone, { files: new Set<string>(), store: 'up', uploads: 0, adopted: [], forgotten: 0 })
  for (let i = 1; i <= 8; i++) server.say(msg(i))
  server.say(msg(1, 'b'))
  await start()
})
afterEach(() => { sync.stop(); vi.useRealTimers() })

describe('catching up', () => {
  it('the first time: the list, a position, and then only what changed', async () => {
    await sync.pull()
    expect(db.readConversations().map(c => c.id)).toEqual(['a', 'b'])
    await sync.openChatNow('a')
    expect(texts()).toEqual(['m6', 'm7', 'm8'])
    server.say(msg(9)); server.say({ ...msg(7), body: 'm7 edited', editedAt: at(20) })
    server.drop('a6')
    server.calls = []
    await sync.pull()
    expect(texts()).toEqual(['m7 edited', 'm8', 'm9'])
    // One question for what changed, and a word to the sender that it reached this phone.
    expect(server.calls).toEqual([expect.stringMatching(/^sync\?after=/), 'delivered'])
  })

  it('reads every page of a long absence, and nothing is missing', async () => {
    await sync.pull(); await sync.openChatNow('a')
    for (let i = 9; i < 60; i++) server.say(msg(i))
    server.pageSize = 7
    await sync.pull()
    expect(texts()).toEqual(Array.from({ length: 54 }, (_, i) => `m${i + 6}`))
  })

  it('cut off half way, it goes on from the last page it kept', async () => {
    await sync.pull(); await sync.openChatNow('a')
    for (let i = 9; i < 40; i++) server.say(msg(i))
    server.pageSize = 10
    const real = server.answer.bind(server)
    let n = 0
    server.answer = async (p, b) => { if (p.startsWith('sync') && ++n === 3) throw new Offline(); return real(p, b) }
    await sync.pull()
    expect(texts()).toHaveLength(3 + 20)
    await vi.advanceTimersByTimeAsync(1_000) // asks again by itself
    expect(texts()).toHaveLength(3 + 31)
  })

  it('looks again by itself when something newer cannot be read yet', async () => {
    await sync.pull(); await sync.openChatNow('a')
    server.waiting = true
    await sync.pull()
    server.say(msg(9)); server.waiting = false
    await vi.advanceTimersByTimeAsync(1_000)
    expect(texts().at(-1)).toBe('m9')
    const before = count('sync')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(count('sync')).toBe(before)
  })

  it('an edit to something older than this phone holds makes no hole', async () => {
    await sync.pull(); await sync.openChatNow('a')
    server.say({ ...msg(2), body: 'old, edited', editedAt: at(30) })
    await sync.pull()
    expect(texts()).toEqual(['m6', 'm7', 'm8'])
    expect(await sync.loadOlder('a')).toBe(true)
    expect(await sync.loadOlder('a')).toBe(true)
    expect(texts()).toEqual(['m1', 'old, edited', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'])
    expect(await sync.loadOlder('a')).toBe(false)
  })

  it('away too long: what was kept still shows, and opening the chat replaces it whole', async () => {
    await sync.pull(); await sync.openChatNow('a')
    for (let i = 9; i < 30; i++) server.say(msg(i))
    server.resetNext = true
    await sync.pull()
    expect(texts()).toEqual(['m6', 'm7', 'm8'])
    await sync.openChatNow('a')
    expect(texts()).toEqual(['m27', 'm28', 'm29'])
  })

  it('a cleared or joined chat starts again, on screen too', async () => {
    await sync.pull(); sync.setOpenChat('a'); await sync.openChatNow('a'); await sync.openChatNow('b')
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']) server.messages.delete(id)
    server.log.push({ c: 'a', k: 'reset' })
    await sync.pull()
    expect(texts('a')).toEqual(['m8'])
    expect(texts('b')).toEqual(['m1'])
  })

  it('a server without the list of changes still works', async () => {
    server.feed = false
    await sync.pull(); sync.setOpenChat('a'); await sync.openChatNow('a')
    server.say(msg(9))
    await sync.pull()
    expect(texts()).toEqual(['m6', 'm7', 'm8', 'm9'])
  })

  it('an empty chat is asked for once, not on every change', async () => {
    server.chats.push('c')
    await sync.pull(); sync.setOpenChat('c'); await sync.openChatNow('c')
    server.calls = []
    server.say(msg(9)); await sync.pull()
    expect(count('messages')).toBe(0)
    server.say(msg(1, 'c')); await sync.pull()
    expect(texts('c')).toEqual(['m1'])
  })
})

describe('the chat list', () => {
  it('moves with each message without being asked for again', async () => {
    await sync.pull()
    server.calls = []
    server.say(msg(9)); server.say(msg(10)); server.say(msg(11, 'a', { senderId: 'me' }))
    await sync.pull(); await vi.advanceTimersByTimeAsync(60_000)
    expect(db.readConversation('a')).toMatchObject({ unread: 2, lastMessage: { body: 'm11' } })
    expect(count('conversations')).toBe(0)
  })

  it('counts nothing twice, and nothing in the chat on screen', async () => {
    await sync.pull(); sync.setOpenChat('b'); await sync.openChatNow('b')
    server.say(msg(9)); await sync.pull()
    server.log.push({ m: 'a9', k: 'message' }); await sync.pull()
    server.say(msg(2, 'b')); await sync.pull()
    expect(db.readConversation('a')?.unread).toBe(1)
    expect(db.readConversation('b')?.unread).toBe(0)
    expect(count('read')).toBe(1)
  })

  it('a run of list changes is one more reading of the list, not one each', async () => {
    await sync.pull()
    server.calls = []
    for (let i = 0; i < 8; i++) { server.log.push({ c: 'a', k: 'chat' }); await sync.pull(); await vi.advanceTimersByTimeAsync(500) }
    expect(count('conversations')).toBe(1)
    await vi.advanceTimersByTimeAsync(sync.LIST_GAP_MS)
    expect(count('conversations')).toBe(2)
  })
})

describe('the outbox', () => {
  it('keeps everything with no connection and sends it in order when it can, by itself', async () => {
    await sync.pull(); await sync.openChatNow('a')
    server.state = 'down'
    for (const t of ['one', 'two', 'three']) sync.send('a', t)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(texts().slice(-3)).toEqual(['one', 'two', 'three'])
    expect(count('send')).toBeLessThan(8)
    server.state = 'up'
    await vi.advanceTimersByTimeAsync(300_000)
    expect(server.of('a').slice(-3).map(m => m.body)).toEqual(['one', 'two', 'three'])
    expect(db.readOutbox()).toEqual([])
    await sync.pull()
    expect(texts().slice(-3)).toEqual(['one', 'two', 'three'])
  })

  it('an answer lost on the way does not send it twice', async () => {
    await sync.pull(); await sync.openChatNow('a')
    const real = server.answer.bind(server)
    let lost = false
    server.answer = async (p, b) => { const out = await real(p, b); if (p === 'send' && !lost) { lost = true; throw new Offline() } return out }
    sync.send('a', 'once')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.of('a').filter(m => m.body === 'once')).toHaveLength(1)
    expect(texts().filter(t => t === 'once')).toHaveLength(1)
  })

  it('refused three times it shows as not sent; other chats go on, and "Try again" works', async () => {
    await sync.pull(); await sync.openChatNow('a'); await sync.openChatNow('b')
    const real = server.answer.bind(server)
    let closed = true
    server.answer = async (p, b) => (p === 'send' && b!.conversationId === 'a' && closed ? { ok: false, error: 'Closed.' } : real(p, b))
    sync.send('a', 'first'); sync.send('a', 'second'); sync.send('b', 'elsewhere')
    await vi.advanceTimersByTimeAsync(100)
    expect(server.of('b').at(-1)?.body).toBe('elsewhere')
    expect(db.readOutbox('a').map(o => o.failed)).toEqual([null, null])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(db.readOutbox('a').map(o => o.failed)).toEqual(['Closed.', 'Closed.'])
    closed = false
    sync.retry(db.readOutbox('a')[0].clientId, 'a')
    await vi.advanceTimersByTimeAsync(100)
    expect(server.of('a').at(-1)?.body).toBe('first')
  })

  it('a message that has to wait holds back the ones written after it', async () => {
    await sync.pull(); await sync.openChatNow('a')
    const real = server.answer.bind(server)
    let no = 1
    server.answer = async (p, b) => (p === 'send' && b!.body === 'first' && no-- > 0 ? { ok: false, error: 'Busy.' } : real(p, b))
    for (const t of ['first', 'second']) db.addToOutbox(t, 'a', t, ME)
    void sync.flushOutbox()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.of('a').slice(-2).map(m => m.body)).toEqual(['first', 'second'])
  })

  it('never sends one person\'s message as another', async () => {
    db.addToOutbox('x1', 'a', 'not mine', { employeeId: 'someone', cqid: 'CQID09' })
    await sync.flushOutbox()
    expect(count('send')).toBe(0)
  })

  it('a refused sign-in keeps unsent messages for the same person, and only for them', async () => {
    await sync.pull(); await sync.openChatNow('a')
    server.state = 'signed-out'
    sync.send('a', 'waiting')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(db.readOutbox()[0].failed).toBeNull()
    account.refused()
    expect(account.remembered()).toBeNull()
    expect(db.readConversations()).toEqual([])
    expect(db.countMessages('a')).toBe(0)
    server.state = 'up'
    account.isNow(ME); await sync.flushOutbox()
    expect(server.of('a').at(-1)?.body).toBe('waiting')

    server.state = 'signed-out'
    sync.send('a', 'private'); await vi.advanceTimersByTimeAsync(1_000); account.refused()
    server.state = 'up'
    account.isNow({ employeeId: 'someone', cqid: 'CQID09' }); await sync.flushOutbox()
    expect([...server.messages.values()].some(m => m.body === 'private')).toBe(false)
    expect(db.readOutbox()).toEqual([])
  })

  it('an answer that comes after signing out is not written to the phone', async () => {
    let go = () => {}
    server.hold = new Promise(r => { go = r })
    const late = sync.pull()
    await vi.advanceTimersByTimeAsync(0)
    account.leave(); go(); await late
    expect(db.readConversations()).toEqual([])
    expect(db.kvGet('feed')).toBeNull()
  })
})

describe('voice notes, pictures and files', () => {
  const REC = { uri: 'file:///rec1.m4a', durationMs: 3200.4, peaks: [0.2, 0.8], mimeType: 'audio/mp4' }

  it('a voice note is in the chat at once, uploads, and becomes the stored message', async () => {
    phone.files.add(REC.uri)
    await sync.pull(); await sync.openChatNow('a')
    sync.sendVoice('a', REC)
    const waiting = db.readMessages('a', 100).at(-1)!
    expect(waiting).toMatchObject({ kind: 'voice', local: 'sending', metadata: { durationMs: 3200, peaks: [0.2, 0.8] } })
    expect(waiting.attachments[0].localUri).toBe(REC.uri)
    await settle()
    expect(db.readOutbox()).toEqual([])
    expect(server.sent.at(-1)).toMatchObject({ clientId: waiting.id, durationMs: 3200, peaks: [0.2, 0.8], sizeBytes: 4200, mimeType: 'audio/mp4' })
    const kept = db.readMessages('a', 100).at(-1)!
    expect(kept).toMatchObject({ id: waiting.id, kind: 'voice' })
    expect(kept.local).toBeUndefined()
    // The recording is now the kept copy of the stored one, and the list says what was sent.
    expect(phone.adopted).toEqual([REC.uri])
    expect(db.readConversation('a')?.lastMessage?.body).toBe('🎤 Voice message')
  })

  it('recorded with no connection, it waits and goes by itself, uploaded once', async () => {
    phone.files.add(REC.uri)
    server.state = 'down'
    sync.sendVoice('a', REC)
    await settle()
    expect(db.readOutbox()).toHaveLength(1)
    server.state = 'up'
    await vi.advanceTimersByTimeAsync(sync.backoff(0))
    expect(db.readOutbox()).toEqual([])
    expect(phone.uploads).toBe(1)
  })

  it('uploaded but the message did not get through: the next try sends only the message', async () => {
    phone.files.add(REC.uri)
    sync.sendVoice('a', REC)
    const realAnswer = server.answer.bind(server)
    let cut = true
    server.answer = async (path, body) => {
      if (cut && path === 'send-voice') { cut = false; throw new Offline('cut') }
      return realAnswer(path, body)
    }
    await settle()
    expect(db.readOutbox()[0].extra.storagePath).toBeTruthy()
    await vi.advanceTimersByTimeAsync(sync.backoff(0))
    expect(db.readOutbox()).toEqual([])
    expect(phone.uploads).toBe(1)
    expect(count('upload-url')).toBe(1)
  })

  it('the store cannot be reached: nothing is lost, and it is tried again', async () => {
    phone.files.add(REC.uri)
    phone.store = 'down'
    sync.sendVoice('a', REC)
    await settle()
    expect(db.readOutbox()[0]).toMatchObject({ failed: null, attempts: 0 })
    phone.store = 'up'
    await vi.advanceTimersByTimeAsync(sync.backoff(0))
    expect(db.readOutbox()).toEqual([])
  })

  it('a recording that is gone from the phone shows as not sent straight away', async () => {
    sync.sendVoice('a', REC)
    await settle()
    expect(db.readOutbox()[0].failed).toBe('The file is no longer on this phone.')
    expect(db.readMessages('a', 100).at(-1)?.local).toBe('failed')
    expect(count('upload-url')).toBe(0)
  })

  it('pictures go one message each, in order, the words with the first', async () => {
    phone.files.add('file:///1.jpg'); phone.files.add('file:///2.jpg')
    await sync.pull()
    sync.sendFiles('a', [
      { uri: 'file:///1.jpg', fileName: '1.jpg', mimeType: 'image/jpeg', width: 800, height: 600 },
      { uri: 'file:///2.jpg', fileName: '2.jpg', mimeType: 'image/jpeg' },
    ], ' look ')
    await settle()
    expect(server.sent.map(b => [b.fileName, b.caption, b.width])).toEqual([['1.jpg', 'look', 800], ['2.jpg', '', null]])
    expect(db.readConversation('a')?.lastMessage?.body).toBe('📷 Photo')
  })
})

describe('replies and reactions', () => {
  it('a reply shows what it answers at once, and tells the server which message', async () => {
    await sync.openChatNow('a')
    const first = db.readMessages('a', 100)[0]
    sync.send('a', 'yes', first)
    expect(db.readMessages('a', 100).at(-1)?.metadata?.replyTo).toMatchObject({ messageId: first.id, senderCqid: 'CQID02', preview: first.body })
    await settle()
    expect(server.sent.at(-1)).toMatchObject({ body: 'yes', replyToId: first.id })
  })

  it('a reaction shows at once and is taken back if the server says no', async () => {
    await sync.openChatNow('a')
    const m = db.readMessages('a', 100)[0]
    expect(await sync.react(m, '👍')).toBeNull()
    expect(db.readMessage(m.id)?.reactions).toEqual({ '👍': ['me'] })
    // The same again takes it off.
    expect(await sync.react(m, '👍')).toBeNull()
    expect(db.readMessage(m.id)?.reactions).toEqual({})
    server.refuse = 'This chat is closed.'
    expect(await sync.react(m, '❤️')).toBe('This chat is closed.')
    expect(db.readMessage(m.id)?.reactions).toEqual({})
    server.refuse = null; server.state = 'down'
    expect(await sync.react(m, '❤️')).toBe('No connection. Try again.')
    expect(db.readMessage(m.id)?.reactions).toEqual({})
  })

  it('someone else reacted: the message is read again, only if this phone has it', async () => {
    await sync.openChatNow('a')
    const m = db.readMessages('a', 100)[0]
    server.messages.set(m.id, { ...m, reactions: { '🙏': ['other'] } })
    await sync.refreshMessage(m.id)
    expect(db.readMessage(m.id)?.reactions).toEqual({ '🙏': ['other'] })
    await sync.refreshMessage('not-here')
    expect(count('message?')).toBe(1)
  })

  it('a voice note listened to is remembered, and the sender told once', async () => {
    server.say(msg(9, 'a', { kind: 'voice' }))
    await sync.openChatNow('a')
    const v = db.readMessages('a', 100).at(-1)!
    sync.played(v); sync.played(v)
    expect(db.wasPlayed(v.id)).toBe(true)
    expect(count('played')).toBe(1)
  })

  it('signing out takes the kept files off the phone too', () => {
    account.leave()
    expect(phone.forgotten).toBe(1)
  })
})

describe('the phone\'s database', () => {
  it('app 0.1\'s database is brought up to date with its unsent messages', async () => {
    const disk = new DatabaseSync(':memory:')
    disk.exec(`
      CREATE TABLE conversations (id TEXT PRIMARY KEY NOT NULL, sort TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE messages (id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL, created_at TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE outbox (client_id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, failed TEXT);
      CREATE TABLE kv (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);
      INSERT INTO kv VALUES ('me', '${JSON.stringify(ME)}'), ('sync:a', '2026-12-01');
      INSERT INTO outbox VALUES ('c1', 'a', 'from 0.1', '2026-12-20T00:00:00Z', NULL);`)
    await start(disk)
    expect(db.kvGet('sync:a')).toBeNull()
    await sync.flushOutbox()
    expect(server.of('a').at(-1)?.body).toBe('from 0.1')
    await start(disk) // the next start changes nothing
    expect(disk.prepare('PRAGMA user_version').get()).toEqual({ user_version: 3 })
  })
})
