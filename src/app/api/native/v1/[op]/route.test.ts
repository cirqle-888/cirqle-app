import { beforeEach, describe, expect, it, vi } from 'vitest'

const chat = vi.hoisted(() => ({
  listConversations: vi.fn(async () => ({ ok: true, data: [] })),
  getMessages: vi.fn(async () => ({ ok: true, data: { messages: [], nextCursor: null } })),
  getChangesSince: vi.fn(async () => ({ ok: true, data: { messages: [], syncAt: 'x', more: false } })),
  getChatFeed: vi.fn(async () => ({ ok: true, data: { messages: [], cursor: '1:0' } })),
  sendMessage: vi.fn(async () => ({ ok: true, data: { id: 'm' } })),
  markRead: vi.fn(async () => ({ ok: true, data: null })),
  createAttachmentUploadUrl: vi.fn(async () => ({ ok: true, data: { store: 'supabase', signedUrl: 'u', token: 't', storagePath: 'p' } })),
  sendVoiceMessage: vi.fn(async () => ({ ok: true, data: { id: 'v' } })),
  sendFileMessage: vi.fn(async () => ({ ok: true, data: { id: 'f' } })),
  toggleReaction: vi.fn(async () => ({ ok: true, data: null })),
  markVoicePlayed: vi.fn(async () => ({ ok: true, data: null })),
  markDelivered: vi.fn(async () => ({ ok: true, data: null })),
  deleteMessage: vi.fn(async () => ({ ok: true, data: null })),
  editMessage: vi.fn(async () => ({ ok: true, data: null })),
  getMessage: vi.fn(async () => ({ ok: true, data: { id: 'm' } })),
  getAttachmentUrl: vi.fn(async () => ({ ok: true, data: { url: 'https://files.test/a', hd: false } })),
}))
const push = vi.hoisted(() => ({ saveNativePushToken: vi.fn(async () => ({ ok: true })) }))
const who = vi.hoisted(() => ({ loadCurrentUser: vi.fn(async (): Promise<unknown> => ({ employeeId: 'e1', cqid: 'CQID01', email: 'private@example.com' })) }))
vi.mock('@/app/(dashboard)/dashboard/chat/actions', () => chat)
vi.mock('@/lib/push/native-actions', () => push)
vi.mock('@/lib/permissions/check', () => who)

import { GET, POST } from './route'

const C = '11111111-2222-4333-8444-555555555555'
const M = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const ctx = (op: string) => ({ params: Promise.resolve({ op }) })
const get = (op: string, query = '', headers: Record<string, string> = { 'x-cirqle-native': '1' }) =>
  GET(new Request(`https://app.test/api/native/v1/${op}${query}`, { headers }), ctx(op))
const post = (op: string, body: unknown, headers: Record<string, string> = { 'x-cirqle-native': '1' }) =>
  POST(new Request(`https://app.test/api/native/v1/${op}`, { method: 'POST', headers, body: JSON.stringify(body) }), ctx(op))

beforeEach(() => { vi.clearAllMocks() })

describe('native app API', () => {
  it('refuses any call without the app header, before running anything', async () => {
    expect((await get('conversations', '', {})).status).toBe(400)
    expect((await post('send', { conversationId: C, body: 'hi' }, {})).status).toBe(400)
    expect(chat.listConversations).not.toHaveBeenCalled()
    expect(chat.sendMessage).not.toHaveBeenCalled()
  })

  it('me: only the id and CQID, and 401 when signed out', async () => {
    const res = await get('me')
    expect(await res.json()).toEqual({ ok: true, data: { employeeId: 'e1', cqid: 'CQID01' } })
    who.loadCurrentUser.mockResolvedValueOnce(null)
    expect((await get('me')).status).toBe(401)
    who.loadCurrentUser.mockRejectedValueOnce(new Error('database away'))
    expect((await get('me')).status).toBe(503)
  })

  it('messages: newest page, older page, and changes since a position', async () => {
    await get('messages', `?c=${C}&opening=1`)
    expect(chat.getMessages).toHaveBeenLastCalledWith(C, null, { opening: true })
    await get('messages', `?c=${C}&before=2026-12-01T00:00:00.000Z`)
    expect(chat.getMessages).toHaveBeenLastCalledWith(C, '2026-12-01T00:00:00.000Z', { opening: false })
    await get('messages', `?c=${C}&since=2026-12-01T00:00:00.000Z`)
    expect(chat.getChangesSince).toHaveBeenCalledWith(C, '2026-12-01T00:00:00.000Z')
  })

  it('messages: a bad chat id or timestamp never reaches the chat code', async () => {
    expect((await get('messages', '?c=nope')).status).toBe(400)
    expect((await get('messages', `?c=${C}&before=yesterday-ish`)).status).toBe(400)
    expect((await get('messages', `?c=${C}&since=`)).status).toBe(400)
    expect(chat.getMessages).not.toHaveBeenCalled()
    expect(chat.getChangesSince).not.toHaveBeenCalled()
  })

  it('sync: from the start or from a position, and never from anything else', async () => {
    await get('sync')
    expect(chat.getChatFeed).toHaveBeenLastCalledWith(null)
    await get('sync', '?after=812:44')
    expect(chat.getChatFeed).toHaveBeenLastCalledWith('812:44')
    expect((await get('sync', '?after=yesterday')).status).toBe(400)
    expect(chat.getChatFeed).toHaveBeenCalledTimes(2)
  })

  it('send: passes the phone\'s own message id so a retry is stored once', async () => {
    await post('send', { conversationId: C, body: 'hello', clientId: M })
    expect(chat.sendMessage).toHaveBeenCalledWith(C, 'hello', { clientId: M, replyToId: null, parentId: null })
    await post('send', { conversationId: C, body: 'hello', clientId: 'not-an-id' })
    expect(chat.sendMessage).toHaveBeenLastCalledWith(C, 'hello', { clientId: null, replyToId: null, parentId: null })
  })

  it('send: nothing empty, nothing without a chat', async () => {
    expect((await post('send', { conversationId: C, body: '   ' })).status).toBe(400)
    expect((await post('send', { conversationId: 'x', body: 'hi' })).status).toBe(400)
    expect((await post('send', 'not an object')).status).toBe(400)
    expect(chat.sendMessage).not.toHaveBeenCalled()
  })

  it('read and push-token run the same functions the website runs', async () => {
    await post('read', { conversationId: C })
    expect(chat.markRead).toHaveBeenCalledWith(C)
    await post('push-token', { token: 't', platform: 'android' })
    expect(push.saveNativePushToken).toHaveBeenCalledWith({ token: 't', platform: 'android', userAgent: undefined })
    expect((await post('push-token', { token: 't', platform: 'windows' })).status).toBe(400)
  })

  it('an unknown name is not found', async () => {
    expect((await get('everything')).status).toBe(404)
    expect((await post('everything', {})).status).toBe(404)
  })

  it('voice note: asks where to upload, then makes the message from what the phone measured', async () => {
    await post('upload-url', { conversationId: C, fileName: 'voice.m4a', sizeBytes: 4200 })
    expect(chat.createAttachmentUploadUrl).toHaveBeenCalledWith({ conversationId: C, fileName: 'voice.m4a', sizeBytes: 4200 })
    await post('send-voice', {
      conversationId: C, storagePath: `${C}/x/voice.m4a`, durationMs: 3200, peaks: [0.1, 'x', 0.9], sizeBytes: 4200,
      mimeType: 'audio/mp4', clientId: M, replyToId: 'nope',
    })
    expect(chat.sendVoiceMessage).toHaveBeenCalledWith({
      conversationId: C, storagePath: `${C}/x/voice.m4a`, durationMs: 3200, peaks: [0.1, 0, 0.9], sizeBytes: 4200,
      mimeType: 'audio/mp4', clientId: M, replyToId: null,
    })
  })

  it('upload and send: nothing empty, no web address or ".." as a stored path', async () => {
    expect((await post('upload-url', { conversationId: C, fileName: 'a', sizeBytes: 0 })).status).toBe(400)
    expect((await post('upload-url', { conversationId: 'x', fileName: 'a', sizeBytes: 5 })).status).toBe(400)
    expect((await post('send-voice', { conversationId: C, storagePath: 'https://evil.test/a', durationMs: 1 })).status).toBe(400)
    expect((await post('send-voice', { conversationId: C, storagePath: `${C}/../other/a`, durationMs: 1 })).status).toBe(400)
    expect((await post('send-file', { conversationId: C, storagePath: `${C}/a`, sizeBytes: 'big' })).status).toBe(400)
    expect(chat.createAttachmentUploadUrl).not.toHaveBeenCalled()
    expect(chat.sendVoiceMessage).not.toHaveBeenCalled()
    expect(chat.sendFileMessage).not.toHaveBeenCalled()
  })

  it('send-file: a picture with its size and caption', async () => {
    await post('send-file', {
      conversationId: C, storagePath: `${C}/x/a.jpg`, sizeBytes: 9000, fileName: 'a.jpg', mimeType: 'image/jpeg',
      caption: 'look', width: 1200, height: -4, clientId: M,
    })
    expect(chat.sendFileMessage).toHaveBeenCalledWith({
      conversationId: C, storagePath: `${C}/x/a.jpg`, sizeBytes: 9000, fileName: 'a.jpg', mimeType: 'image/jpeg',
      caption: 'look', width: 1200, height: null, clientId: M,
    })
  })

  it('react, played, delivered, delete, edit: each needs a real id', async () => {
    await post('react', { messageId: M, emoji: '👍' })
    expect(chat.toggleReaction).toHaveBeenCalledWith(M, '👍')
    expect((await post('react', { messageId: M, emoji: '' })).status).toBe(400)
    expect((await post('react', { messageId: 'x', emoji: '👍' })).status).toBe(400)
    await post('played', { messageId: M })
    expect(chat.markVoicePlayed).toHaveBeenCalledWith(M)
    await post('delivered', {})
    expect(chat.markDelivered).toHaveBeenLastCalledWith(undefined)
    await post('delivered', { conversationId: C })
    expect(chat.markDelivered).toHaveBeenLastCalledWith(C)
    expect((await post('delivered', { conversationId: 'x' })).status).toBe(400)
    await post('delete', { messageId: M })
    expect(chat.deleteMessage).toHaveBeenCalledWith(M)
    await post('edit', { messageId: M, body: 'new words' })
    expect(chat.editMessage).toHaveBeenCalledWith(M, 'new words')
    expect((await post('edit', { messageId: M, body: '  ' })).status).toBe(400)
    expect((await post('delete', { messageId: 'x' })).status).toBe(400)
  })

  it('one message again, and a fresh link to a file', async () => {
    await get('message', `?id=${M}`)
    expect(chat.getMessage).toHaveBeenCalledWith(M)
    await get('attachment-url', `?id=${M}&download=1`)
    expect(chat.getAttachmentUrl).toHaveBeenCalledWith(M, { download: true })
    expect((await get('message', '?id=x')).status).toBe(400)
    expect((await get('attachment-url', '')).status).toBe(400)
  })
})
