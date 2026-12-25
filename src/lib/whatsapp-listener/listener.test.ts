import { createHmac } from 'crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  addSeen, appendedDescription, appendStamp, decide, isAcknowledgement, isCapturableType, listenerEnabled, parseEnvelope,
  parseGroupList, parseGroupNames, parseNumberList, parseNumberRows, parseSeen, phoneMatchKey, serializeGroupList, serializeNumberList, verifySignature, MAX_SEEN, type ListenerMessage,
  aiFilterOn, isBadSessionStatus, listenerHealth, parseSessionStatus, shouldWriteHeard, LISTENER_SERVER_KEYS, SILENT_AFTER_HOURS,
} from './rules'
import { isStaleStatus } from './rules'
import { handleListenerMessage, type ListenerDeps } from './handle'

const GROUP = '120363021234567890@g.us'

function envelope(data: Record<string, unknown> = {}, event = 'message.received') {
  return {
    event, timestamp: '2026-11-10T09:00:00.000Z', sessionId: 'desk', idempotencyKey: 'msg_desk_X_1', deliveryId: 'dlv_1',
    data: {
      id: 'MSG1', from: GROUP, to: '919000000001@c.us', chatId: GROUP, body: 'Need Friday offer flyer, 20 products',
      type: 'text', timestamp: 1794300000, isGroup: true, fromMe: false, kind: 'group',
      author: '919876543210@c.us', contact: { pushName: 'Rahul' }, ...data,
    },
  }
}
const msg = (data: Record<string, unknown> = {}, event?: string): ListenerMessage => parseEnvelope(envelope(data, event)) as ListenerMessage

describe('signature', () => {
  const body = JSON.stringify(envelope())
  const sign = (secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

  it('accepts only the exact HMAC of the raw body', () => {
    expect(verifySignature(body, sign('correct-secret-000'), 'correct-secret-000')).toBe(true)
    expect(verifySignature(body, sign('another-secret-000'), 'correct-secret-000')).toBe(false)
    expect(verifySignature(body + ' ', sign('correct-secret-000'), 'correct-secret-000')).toBe(false)
    expect(verifySignature(body, 'sha256=short', 'correct-secret-000')).toBe(false)
    expect(verifySignature(body, null, 'correct-secret-000')).toBe(false)
    expect(verifySignature(body, sign(''), '')).toBe(false)
  })
})

describe('reading a delivery', () => {
  it('reads a group text message', () => {
    expect(msg()).toMatchObject({
      event: 'message.received', sessionId: 'desk', id: 'MSG1', chatId: GROUP, isGroup: true, fromMe: false, type: 'text',
      body: 'Need Friday offer flyer, 20 products', senderId: '919876543210@c.us', senderPhone: '9876543210', senderName: 'Rahul', media: null,
    })
  })

  it('reads media, and knows when the bytes were left out', () => {
    expect(msg({ type: 'voice', body: '', media: { mimetype: 'audio/ogg; codecs=opus', data: 'AAAA' } }).media)
      .toEqual({ mimetype: 'audio/ogg; codecs=opus', filename: '', dataBase64: 'AAAA', omitted: false })
    expect(msg({ type: 'image', media: { mimetype: 'image/jpeg', omitted: true, sizeBytes: 9_000_000 } }).media)
      .toMatchObject({ dataBase64: null, omitted: true })
  })

  it('uses senderPhone for hidden-number senders and gives no phone when there is none', () => {
    expect(msg({ author: '12345678901234@lid', senderPhone: '919811122233' }).senderPhone).toBe('9811122233')
    expect(msg({ author: '12345678901234@lid' }).senderPhone).toBe('')
  })

  it('reads a direct chat and rejects junk', () => {
    const direct = msg({ chatId: '919876543210@c.us', from: '919876543210@c.us', isGroup: false, kind: 'individual', author: undefined })
    expect(direct).toMatchObject({ isGroup: false, senderId: '919876543210@c.us' })
    expect(parseEnvelope(null)).toBeNull()
    expect(parseEnvelope({ event: 'test' })).toBeNull()
    expect(parseEnvelope('message')).toBeNull()
  })
})

describe('settings', () => {
  it('is off unless switched on', () => {
    expect(listenerEnabled({})).toBe(false)
    expect(listenerEnabled({ whatsapp_listener_enabled: 'On' })).toBe(true)
    expect(listenerEnabled({ whatsapp_listener_enabled: 'off' })).toBe(false)
  })

  it('parses the allow-list and ignores anything that is not a chat id', () => {
    const map = parseGroupList(`# client groups\n${GROUP} = Sea Star Supermarket\n\n919876543210@c.us=Goodwill\n120363099@g.us\nnot a chat = Nobody\nhttps://chat.whatsapp.com/abc = X`)
    expect([...map.entries()]).toEqual([[GROUP, 'Sea Star Supermarket'], ['919876543210@c.us', 'Goodwill'], ['120363099@g.us', '']])
    expect(parseGroupList(null).size).toBe(0)
  })

  it('matches phone numbers on their last 9 digits, whatever the format', () => {
    expect(phoneMatchKey('+91 98765 43210')).toBe('876543210')
    expect(phoneMatchKey('919876543210@c.us')).toBe(phoneMatchKey('98765-43210'))
    // A UAE number saved locally matches the international form WhatsApp sends.
    expect(phoneMatchKey('050 123 4567')).toBe(phoneMatchKey('971501234567'))
    expect(phoneMatchKey('12345')).toBe('')
    expect(phoneMatchKey(null)).toBe('')
  })

  it('parses the Cirqle numbers list, labels optional, and counts lines it cannot use', () => {
    const { numbers, invalid } = parseNumberList(
      '# shared lines\n+91 98765 43210 = Cirqle Design line (shared)\n\n+971 50 123 4567=Safoora (personal)\n9000011111\nAjid = no number here\n123 = too short',
    )
    expect([...numbers.entries()]).toEqual([
      ['876543210', 'Cirqle Design line (shared)'],
      ['501234567', 'Safoora (personal)'],
      ['000011111', ''],
    ])
    expect(invalid).toBe(2)
    expect(parseNumberList(undefined)).toEqual({ numbers: new Map(), invalid: 0 })
  })

  it('writes the Settings tables back as the text the listener reads', () => {
    const groups = serializeGroupList([
      { id: GROUP, client: 'Sea Star Supermarket' },
      { id: '120363099@g.us', client: '' },
      { id: 'not a chat', client: 'Nobody' },
      { id: ` ${GROUP.replace('7890', '0000')} `, client: 'Two\nlines' },
    ])
    expect(groups).toBe(`${GROUP} = Sea Star Supermarket\n120363099@g.us\n${GROUP.replace('7890', '0000')} = Two lines`)
    expect([...parseGroupList(groups).values()]).toEqual(['Sea Star Supermarket', '', 'Two lines'])

    const rows = [
      { number: '+91 98765 43210', who: 'Design line (shared)' },
      { number: '9000011111', who: '' },
      { number: '', who: '' },
      { number: '98=76', who: 'x' },
    ]
    const text = serializeNumberList(rows)
    expect(text).toBe('+91 98765 43210 = Design line (shared)\n9000011111\n9876 = x')
    expect(parseNumberRows(text)).toEqual([rows[0], rows[1], { number: '9876', who: 'x' }])
    expect(parseNumberRows('# note\n\n')).toEqual([])
  })

  it('reads group display names, ignoring anything malformed', () => {
    expect(parseGroupNames(JSON.stringify({ [GROUP]: 'Sea Star@Cirqle', bad: 5 }))).toEqual({ [GROUP]: 'Sea Star@Cirqle' })
    expect(parseGroupNames('not json')).toEqual({})
    expect(parseGroupNames('[1]')).toEqual({})
  })

  it('keeps a short list of unlisted chats, newest first, with no content', () => {
    let seen = parseSeen('not json')
    expect(seen).toEqual({})
    for (let i = 0; i < MAX_SEEN + 5; i++) seen = addSeen(seen, `g${i}@g.us`, 'Someone With A Very Long Display Name That Goes On', `2026-11-10T09:${String(i).padStart(2, '0')}:00Z`)
    expect(Object.keys(seen)).toHaveLength(MAX_SEEN)
    expect(seen['g0@g.us']).toBeUndefined()
    expect(seen[`g${MAX_SEEN + 4}@g.us`].by).toHaveLength(40)
  })
})

describe('acknowledgements and types', () => {
  it('recognises replies that carry no request', () => {
    for (const t of ['ok', 'OK!', 'Thanks 🙏', '👍', '👍👍', 'thank you', 'ശരി', 'Okay.', '', '...']) expect(isAcknowledgement(t), t).toBe(true)
    for (const t of ['ok change the price to 45', 'need flyer', '45', 'ഓണം ഓഫർ flyer വേണം', 'done the payment, send invoice']) expect(isAcknowledgement(t), t).toBe(false)
  })

  it('only captures text, voice and photos', () => {
    for (const t of ['text', 'image', 'voice', 'audio']) expect(isCapturableType(t)).toBe(true)
    for (const t of ['sticker', 'video', 'document', 'revoked', 'poll', 'call', 'location', 'unknown']) expect(isCapturableType(t)).toBe(false)
  })
})

describe('decision', () => {
  const base = { enabled: true, message: msg(), listed: true, fromStaff: false, duplicate: false, hasRecentRequest: false, looksLikeRequest: true as boolean | null }

  it('ignores for each reason, in order', () => {
    expect(decide({ ...base, enabled: false })).toEqual({ action: 'ignore', reason: 'disabled' })
    expect(decide({ ...base, message: msg({}, 'message.sent') })).toEqual({ action: 'ignore', reason: 'not-a-message' })
    expect(decide({ ...base, message: msg({ fromMe: true }) })).toEqual({ action: 'ignore', reason: 'from-us' })
    expect(decide({ ...base, listed: false })).toEqual({ action: 'ignore', reason: 'not-listed' })
    expect(decide({ ...base, message: msg({ type: 'sticker' }) })).toEqual({ action: 'ignore', reason: 'type' })
    expect(decide({ ...base, fromStaff: true })).toEqual({ action: 'ignore', reason: 'staff' })
    expect(decide({ ...base, duplicate: true })).toEqual({ action: 'ignore', reason: 'duplicate' })
    expect(decide({ ...base, message: msg({ body: 'ok thanks' }) })).toEqual({ action: 'ignore', reason: 'acknowledgement' })
    expect(decide({ ...base, looksLikeRequest: false })).toEqual({ action: 'ignore', reason: 'not-a-request' })
  })

  it('files when it looks like a request or the AI could not tell', () => {
    expect(decide(base)).toEqual({ action: 'file' })
    expect(decide({ ...base, looksLikeRequest: null })).toEqual({ action: 'file' })
  })

  it('always captures voice notes and photos, and appends follow-ups', () => {
    expect(decide({ ...base, message: msg({ type: 'voice', body: '' }), looksLikeRequest: false })).toEqual({ action: 'file' })
    expect(decide({ ...base, hasRecentRequest: true, looksLikeRequest: false })).toEqual({ action: 'append' })
    // An "ok" never joins a request, even right after one.
    expect(decide({ ...base, hasRecentRequest: true, message: msg({ body: 'ok' }) })).toEqual({ action: 'ignore', reason: 'acknowledgement' })
  })

  it('marks appended text as later', () => {
    expect(appendedDescription('From WhatsApp\n\nFirst', 'Second')).toBe('From WhatsApp\n\nFirst\n\n— later —\nSecond')
    expect(appendedDescription('First', '  ')).toBe('First')
  })

  it('stamps an added message with a time later than the one the request was read at', () => {
    const now = Date.parse('2026-11-10T09:00:05.000Z')
    expect(appendStamp('2026-11-10T09:00:00.123456+00:00', now)).toBe('2026-11-10T09:00:05.000Z')
    // This server's clock is behind the one that wrote last, or on the same millisecond.
    expect(appendStamp('2026-11-10T09:00:05.250000+00:00', now)).toBe('2026-11-10T09:00:05.251Z')
    expect(appendStamp('2026-11-10T09:00:05.000400+00:00', now)).toBe('2026-11-10T09:00:05.001Z')
    // Nothing to compare with: the clock as it is.
    expect(appendStamp(null, now)).toBe('2026-11-10T09:00:05.000Z')
    expect(appendStamp('not a date', now)).toBe('2026-11-10T09:00:05.000Z')
  })
})

describe('handling a message', () => {
  function deps(over: Partial<ListenerDeps> = {}) {
    const d = {
      enabled: true,
      groups: new Map([[GROUP, 'Sea Star Supermarket']]),
      isStaffPhone: vi.fn(async () => false),
      isDuplicate: vi.fn(async () => false),
      recentRequest: vi.fn(async () => null),
      looksLikeRequest: vi.fn(async () => true as boolean | null),
      transcribe: vi.fn(async () => 'Weekend offer list, 12 items'),
      readImage: vi.fn(async () => null),
      store: vi.fn(async () => 'https://store.example/original'),
      parse: vi.fn(async () => ({ title: 'Friday offer flyer', client: 'Wrong Guess', service: 'Offer Flyer' })),
      file: vi.fn(async (r: { title: string; client?: string }) => ({ ok: true, id: 'req-1', ref: 'REQ-0080', title: r.title, client: r.client ?? null })),
      append: vi.fn(async (): Promise<'saved' | 'changed' | 'failed'> => 'saved'),
      logMessage: vi.fn(async () => {}),
      recordSeen: vi.fn(async () => {}),
      notify: vi.fn(async () => {}),
      ...over,
    }
    return d as typeof d & ListenerDeps
  }

  it('files a request from a listed group, with the client from the allow-list', async () => {
    const d = deps()
    expect(await handleListenerMessage(msg(), d)).toEqual({ result: 'filed', ref: 'REQ-0080' })
    const filed = d.file.mock.calls[0][0] as { client: string; notes: string; title: string }
    expect(filed.client).toBe('Sea Star Supermarket')
    expect(filed.title).toBe('Friday offer flyer')
    expect(filed.notes.split('\n')[0]).toBe('From WhatsApp · Sea Star Supermarket group · sent by Rahul')
    expect(d.logMessage).toHaveBeenCalledWith('req-1', expect.objectContaining({ id: 'MSG1' }), 'Need Friday offer flyer, 20 products')
    expect(d.notify).toHaveBeenCalledTimes(1)
  })

  it('does nothing and looks nothing up when switched off', async () => {
    const d = deps({ enabled: false })
    expect(await handleListenerMessage(msg(), d)).toEqual({ result: 'ignored', reason: 'disabled' })
    expect(d.isDuplicate).not.toHaveBeenCalled()
    expect(d.recordSeen).not.toHaveBeenCalled()
  })

  it('never reads an unlisted chat: it only notes that the chat exists', async () => {
    const d = deps({ groups: new Map() })
    expect(await handleListenerMessage(msg(), d)).toEqual({ result: 'ignored', reason: 'not-listed' })
    expect(d.recordSeen).toHaveBeenCalledWith(GROUP, 'Rahul')
    for (const f of [d.looksLikeRequest, d.parse, d.store, d.transcribe, d.file, d.isStaffPhone]) expect(f).not.toHaveBeenCalled()
  })

  it('skips staff, duplicates, chatter and our own messages', async () => {
    expect(await handleListenerMessage(msg(), deps({ isStaffPhone: vi.fn(async () => true) }))).toEqual({ result: 'ignored', reason: 'staff' })
    expect(await handleListenerMessage(msg(), deps({ isDuplicate: vi.fn(async () => true) }))).toEqual({ result: 'ignored', reason: 'duplicate' })
    expect(await handleListenerMessage(msg(), deps({ looksLikeRequest: vi.fn(async () => false) }))).toEqual({ result: 'ignored', reason: 'not-a-request' })
    expect(await handleListenerMessage(msg({ fromMe: true }), deps())).toEqual({ result: 'ignored', reason: 'from-us' })
    const d = deps()
    expect(await handleListenerMessage(msg({ body: '👍' }), d)).toEqual({ result: 'ignored', reason: 'acknowledgement' })
    expect(d.looksLikeRequest).not.toHaveBeenCalled()
  })

  it('transcribes a voice note without asking whether it is a request', async () => {
    const d = deps()
    const voice = msg({ id: 'V1', type: 'voice', body: '', media: { mimetype: 'audio/ogg; codecs=opus', data: Buffer.from('fake-ogg-bytes').toString('base64') } })
    expect(await handleListenerMessage(voice, d)).toEqual({ result: 'filed', ref: 'REQ-0080' })
    expect(d.looksLikeRequest).not.toHaveBeenCalled()
    expect(d.transcribe).toHaveBeenCalledWith(expect.anything(), 'voice-note.ogg')
    const filed = d.file.mock.calls[0][0] as { notes: string; extraLinks: unknown[] }
    expect(filed.notes).toContain('Voice note (transcribed by AI, check against the recording):\nWeekend offer list, 12 items')
    expect(filed.extraLinks).toEqual([{ label: 'WhatsApp voice note 1', url: 'https://store.example/original' }])
  })

  it('says so when the gateway did not pass the media on', async () => {
    const d = deps({ parse: vi.fn(async () => ({})) })
    await handleListenerMessage(msg({ type: 'image', body: '', media: { mimetype: 'image/jpeg', omitted: true } }), d)
    const filed = d.file.mock.calls[0][0] as { notes: string; title: string }
    expect(filed.notes).toContain('A photo was sent but the gateway did not pass it on. Open the WhatsApp chat to see it.')
    expect(d.store).not.toHaveBeenCalled()
  })

  it('adds a follow-up to the same person\'s recent request instead of filing another', async () => {
    const recent = { id: 'req-1', ref: 'REQ-0080', description: 'From WhatsApp · Sea Star Supermarket group · sent by Rahul\n\nNeed Friday offer flyer', extraLinks: [{ label: 'WhatsApp photo 1', url: 'u1' }], updatedAt: '2026-11-10T09:00:00.123456+00:00' }
    const d = deps({ recentRequest: vi.fn(async () => recent) })
    const photo = msg({ id: 'P2', type: 'image', body: 'price list', media: { mimetype: 'image/jpeg', data: Buffer.from('jpg').toString('base64') } })
    expect(await handleListenerMessage(photo, d)).toEqual({ result: 'appended', ref: 'REQ-0080' })
    expect(d.file).not.toHaveBeenCalled()
    expect(d.notify).not.toHaveBeenCalled()
    const change = d.append.mock.calls[0][1] as { description: string; extraLinks: { label: string }[] }
    expect(change.description).toContain('Need Friday offer flyer\n\n— later —\n')
    expect(change.description).toContain('price list')
    expect(change.description.match(/From WhatsApp/g)).toHaveLength(1)
    expect(change.extraLinks.map(l => l.label)).toEqual(['WhatsApp photo 1', 'WhatsApp photo 2'])
    // Saved only onto the request as it was read.
    expect(d.append.mock.calls[0][2]).toBe('2026-11-10T09:00:00.123456+00:00')
    expect(d.logMessage).toHaveBeenCalledWith('req-1', expect.objectContaining({ id: 'P2' }), expect.any(String))
  })

  it('joins the request a sibling message filed while this one was being read', async () => {
    const filedMeanwhile = { id: 'req-1', ref: 'REQ-0080', description: 'From WhatsApp · group · sent by Rahul\n\nNeed Friday offer flyer', extraLinks: [], updatedAt: 'v1' }
    // Nothing when the message arrives; a request by the time it is ready to file.
    const recentRequest = vi.fn<ListenerDeps['recentRequest']>().mockResolvedValueOnce(null).mockResolvedValue(filedMeanwhile)
    const d = deps({ recentRequest })
    expect(await handleListenerMessage(msg({ id: 'M2', body: 'Also add the rice offer, 5 kg bags' }), d)).toEqual({ result: 'appended', ref: 'REQ-0080' })
    expect(d.file).not.toHaveBeenCalled()
    expect(d.notify).not.toHaveBeenCalled()
    expect((d.append.mock.calls[0][1] as { description: string }).description).toContain('Also add the rice offer')
    expect(d.logMessage).toHaveBeenCalledWith('req-1', expect.objectContaining({ id: 'M2' }), expect.any(String))
  })

  /**
   * One request shared by several calls, as the database holds it: a read hands
   * out a copy with its stamp, and a save lands only on the stamp it was read at.
   */
  function sharedRequest(start: { description: string } | null) {
    type Links = { label: string; url: string }[]
    const state = {
      request: start ? { id: 'req-1', ref: 'REQ-0080', description: start.description, extraLinks: [] as Links, updatedAt: 'v1' } : null,
      saves: 0,
      refused: 0,
    }
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
    const file = vi.fn(async (r: { title: string; client?: string; notes: string; extraLinks: Links }) => {
      state.request = { id: 'req-1', ref: 'REQ-0080', description: r.notes, extraLinks: r.extraLinks, updatedAt: 'v1' }
      return { ok: true, id: 'req-1', ref: 'REQ-0080', title: r.title, client: r.client ?? null }
    })
    let found = !!start
    const forCall = (readMs: number, n: number) => deps({
      recentRequest: vi.fn(async () => (found && state.request ? { ...state.request, extraLinks: [...state.request.extraLinks] } : null)),
      // Each message takes a different time to read, as a photo and a line of text do.
      store: vi.fn(async () => { await wait(readMs); return `https://store.example/photo-${n}` }),
      parse: vi.fn(async () => { await wait(readMs); return { title: 'Friday offer flyer' } }),
      file,
      append: vi.fn(async (_id: string, change: { description: string; extraLinks: Links }, readAt: string | null): Promise<'saved' | 'changed' | 'failed'> => {
        await wait(1)
        if (!state.request || readAt !== state.request.updatedAt) { state.refused++; return 'changed' }
        state.saves++
        state.request = { ...state.request, ...change, updatedAt: `v${state.saves + 1}` }
        return 'saved'
      }),
      // A request can be found once its first message is logged against it.
      logMessage: vi.fn(async () => { found = true }),
    })
    return { state, file, forCall }
  }
  const photo = (id: string) => msg({ id, type: 'image', body: '', media: { mimetype: 'image/jpeg', data: Buffer.from(`jpg-${id}`).toString('base64') } })

  it('files one request for a burst of messages that arrive together', async () => {
    const shared = sharedRequest(null)
    const results = await Promise.all([
      handleListenerMessage(msg({ id: 'B1', body: 'Need Friday offer flyer, 20 products' }), shared.forCall(5, 1)),
      handleListenerMessage(msg({ id: 'B2', body: 'Use the red theme from last week' }), shared.forCall(40, 2)),
      handleListenerMessage(msg({ id: 'B3', body: 'Add the rice offer too, 5 kg bags' }), shared.forCall(80, 3)),
    ])
    // Three requests before, one for each message.
    expect(shared.file).toHaveBeenCalledTimes(1)
    expect(results.map(r => r.result).sort()).toEqual(['appended', 'appended', 'filed'])
    for (const said of ['20 products', 'red theme', 'rice offer']) expect(shared.state.request?.description).toContain(said)
  })

  it('keeps every photo when several are added to a request at the same moment', async () => {
    const shared = sharedRequest({ description: 'From WhatsApp · group · sent by Rahul\n\nNeed Friday offer flyer' })
    // All four read the request before any of them saves.
    const results = await Promise.all(['P1', 'P2', 'P3', 'P4'].map((id, i) => handleListenerMessage(photo(id), shared.forCall(20, i + 1))))
    expect(results).toEqual(Array(4).fill({ result: 'appended', ref: 'REQ-0080' }))
    expect(shared.file).not.toHaveBeenCalled()
    // The last to save used to wipe out the others: one link on the request, three photos gone.
    expect(shared.state.request?.extraLinks.map(l => l.url).sort()).toEqual([1, 2, 3, 4].map(n => `https://store.example/photo-${n}`))
    expect(shared.state.request?.extraLinks.map(l => l.label)).toEqual([1, 2, 3, 4].map(n => `WhatsApp photo ${n}`))
    expect(shared.state.request?.description.match(/— later —/g)).toHaveLength(4)
    expect(shared.state.saves).toBe(4)
    expect(shared.state.refused).toBeGreaterThan(0)
  })

  it('starts a new request when the one it was adding to has been picked up meanwhile', async () => {
    const recent = { id: 'req-1', ref: 'REQ-0080', description: 'Need Friday offer flyer', extraLinks: [], updatedAt: 'v1' }
    // There when the message arrived; staff have started it by the time the message is ready.
    const recentRequest = vi.fn<ListenerDeps['recentRequest']>().mockResolvedValueOnce(recent).mockResolvedValue(null)
    const d = deps({ recentRequest, append: vi.fn(async (): Promise<'saved' | 'changed' | 'failed'> => 'changed') })
    expect(await handleListenerMessage(msg({ id: 'M3', body: 'Also a banner for the shop front' }), d)).toEqual({ result: 'filed', ref: 'REQ-0080' })
    expect(d.append).toHaveBeenCalledTimes(1)
    expect(d.file).toHaveBeenCalledTimes(1)
  })

  it('gives up and says so when a request keeps changing under it', async () => {
    const recent = { id: 'req-1', ref: 'REQ-0080', description: 'x', extraLinks: [], updatedAt: 'v1' }
    const d = deps({ recentRequest: vi.fn(async () => recent), append: vi.fn(async (): Promise<'saved' | 'changed' | 'failed'> => 'changed') })
    expect(await handleListenerMessage(msg(), d)).toEqual({ result: 'failed', error: 'Could not add the message to REQ-0080.' })
    expect(d.append).toHaveBeenCalledTimes(12)
    expect(d.file).not.toHaveBeenCalled()
    expect(d.logMessage).not.toHaveBeenCalled()
  })

  it('reports a failure instead of pretending', async () => {
    expect(await handleListenerMessage(msg(), deps({ file: vi.fn(async () => ({ ok: false, error: 'db down' })) }))).toEqual({ result: 'failed', error: 'db down' })
    const recent = { id: 'req-1', ref: 'REQ-0080', description: 'x', extraLinks: [], updatedAt: 'v1' }
    const d = deps({ recentRequest: vi.fn(async () => recent), append: vi.fn(async (): Promise<'saved' | 'changed' | 'failed'> => 'failed') })
    expect(await handleListenerMessage(msg(), d)).toEqual({ result: 'failed', error: 'Could not add the message to REQ-0080.' })
    // A failed save is not tried again and again.
    expect(d.append).toHaveBeenCalledTimes(1)
  })

  it('still files when lookups or AI steps throw', async () => {
    const d = deps({
      isStaffPhone: vi.fn(async () => { throw new Error('x') }),
      isDuplicate: vi.fn(async () => { throw new Error('x') }),
      recentRequest: vi.fn(async () => { throw new Error('x') }),
      looksLikeRequest: vi.fn(async () => { throw new Error('x') }),
      parse: vi.fn(async () => { throw new Error('x') }),
    })
    expect(await handleListenerMessage(msg(), d)).toEqual({ result: 'filed', ref: 'REQ-0080' })
    expect((d.file.mock.calls[0][0] as { title: string }).title).toBe('Need Friday offer flyer, 20 products')
  })
})


describe('listener health', () => {
  const NOW = Date.parse('2026-11-10T09:00:00Z')
  const on = { whatsapp_listener_enabled: 'on', whatsapp_listener_groups: `${GROUP} = Sea Star Supermarket` }
  const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()

  it('says nothing while it is off or has no chats', () => {
    expect(listenerHealth({}, NOW)).toEqual({ state: 'off' })
    expect(listenerHealth({ whatsapp_listener_enabled: 'on' }, NOW)).toEqual({ state: 'no-chats' })
  })

  it('reports never-heard, healthy and silent', () => {
    expect(listenerHealth(on, NOW)).toEqual({ state: 'never' })
    expect(listenerHealth({ ...on, whatsapp_listener_last_heard: 'garbage' }, NOW)).toEqual({ state: 'never' })
    expect(listenerHealth({ ...on, whatsapp_listener_last_heard: hoursAgo(3) }, NOW)).toEqual({ state: 'ok', hours: 3 })
    expect(listenerHealth({ ...on, whatsapp_listener_last_heard: hoursAgo(SILENT_AFTER_HOURS - 1) }, NOW).state).toBe('ok')
    expect(listenerHealth({ ...on, whatsapp_listener_last_heard: hoursAgo(SILENT_AFTER_HOURS) }, NOW)).toEqual({ state: 'silent', hours: 24 })
    expect(listenerHealth({ ...on, whatsapp_listener_last_heard: hoursAgo(50) }, NOW)).toEqual({ state: 'silent', hours: 50 })
  })

  it('rewrites the last-heard time at most every ten minutes', () => {
    expect(shouldWriteHeard({}, NOW)).toBe(true)
    expect(shouldWriteHeard({ whatsapp_listener_last_heard: new Date(NOW - 5 * 60_000).toISOString() }, NOW)).toBe(false)
    expect(shouldWriteHeard({ whatsapp_listener_last_heard: new Date(NOW - 11 * 60_000).toISOString() }, NOW)).toBe(true)
  })

  it('reads session events and knows which ones mean it stopped listening', () => {
    expect(parseSessionStatus({ event: 'session.status', data: { status: 'CONNECTED' } })).toBe('connected')
    expect(parseSessionStatus({ event: 'session.disconnected', data: {} })).toBe('disconnected')
    expect(parseSessionStatus({ event: 'message.received', data: { status: 'x' } })).toBeNull()
    expect(parseSessionStatus(null)).toBeNull()
    for (const s of ['disconnected', 'logged_out', 'LOGOUT', 'banned', 'restriction', 'failed', 'reconnect_loop']) expect(isBadSessionStatus(s), s).toBe(true)
    for (const s of ['connected', 'ready', 'authenticated', 'qr', 'starting']) expect(isBadSessionStatus(s), s).toBe(false)
  })

  it('keeps the AI filter on unless switched off, and marks which rows the server owns', () => {
    expect(aiFilterOn({})).toBe(true)
    expect(aiFilterOn({ whatsapp_listener_ai_filter: 'on' })).toBe(true)
    expect(aiFilterOn({ whatsapp_listener_ai_filter: 'Off' })).toBe(false)
    expect([...LISTENER_SERVER_KEYS].sort()).toEqual(['whatsapp_listener_last_heard', 'whatsapp_listener_seen', 'whatsapp_listener_session'])
  })
})

describe('a status event that arrives late', () => {
  const now = Date.parse('2026-11-14T11:08:00Z')
  it('is old news when its own time is minutes behind', () => {
    expect(isStaleStatus({ event: 'session.status', timestamp: '2026-11-14T06:29:31Z', data: { status: 'disconnected' } }, now)).toBe(true)
    expect(isStaleStatus({ event: 'session.status', timestamp: Date.parse('2026-11-14T06:29:31Z'), data: {} }, now)).toBe(true)
  })
  it('is current when fresh or when it carries no time', () => {
    expect(isStaleStatus({ event: 'session.status', timestamp: '2026-11-14T11:07:02Z', data: { status: 'ready' } }, now)).toBe(false)
    expect(isStaleStatus({ event: 'session.status', data: { status: 'ready' } }, now)).toBe(false)
  })
})
