import { beforeEach, describe, expect, it, vi } from 'vitest'

const chat = vi.hoisted(() => ({
  listConversations: vi.fn(async () => ({ ok: true, data: [] })),
  getMessages: vi.fn(async () => ({ ok: true, data: { messages: [], nextCursor: null } })),
  getChangesSince: vi.fn(async () => ({ ok: true, data: { messages: [], syncAt: 'x', more: false } })),
  getChatFeed: vi.fn(async () => ({ ok: true, data: { messages: [], cursor: '1:0' } })),
  sendMessage: vi.fn(async () => ({ ok: true, data: { id: 'm' } })),
  markRead: vi.fn(async () => ({ ok: true, data: null })),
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
})
