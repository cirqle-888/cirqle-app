import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FOCUS_IDLE_MS, canHoldFocus, currentFocus, focusEndLine, focusStartLine,
  readFocus, readFocusEvent, readFocusFrom, taskNumbersIn, type FocusMessage,
} from './focus'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const T0 = Date.parse('2026-12-16T10:00:00Z')
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString()
const start = (minutes: number, threadId: string, label = '#12 Menu card'): FocusMessage =>
  ({ createdAt: at(minutes), kind: 'system', metadata: { focusEvent: 'start', focus: { threadId, label } } })
const end = (minutes: number, threadId: string): FocusMessage =>
  ({ createdAt: at(minutes), kind: 'system', metadata: { focusEvent: 'end', focus: { threadId, label: 'x' } } })
const said = (minutes: number, threadId?: string): FocusMessage =>
  ({ createdAt: at(minutes), kind: 'text', metadata: threadId ? { focus: { threadId, label: '#12 Menu card' } } : {} })

describe('reading a focus from metadata', () => {
  it('reads a tag and refuses anything that is not a work chat id', () => {
    expect(readFocus({ focus: { threadId: A, label: ' #12 Menu card ' } })).toEqual({ threadId: A, label: '#12 Menu card' })
    expect(readFocus({ focus: { threadId: 'nope', label: 'x' } })).toBeNull()
    expect(readFocus({})).toBeNull()
    expect(readFocus(null)).toBeNull()
  })
  it('reads start and end lines', () => {
    expect(readFocusEvent(start(0, A).metadata)).toEqual({ type: 'start', focus: { threadId: A, label: '#12 Menu card' } })
    expect(readFocusEvent(end(0, A).metadata)?.type).toBe('end')
    expect(readFocusEvent({ focus: { threadId: A } })).toBeNull()
  })
  it('reads where a copy came from', () => {
    expect(readFocusFrom({ focusFrom: { conversationId: 'c', messageId: 'm' } })).toEqual({ conversationId: 'c', messageId: 'm' })
    expect(readFocusFrom({})).toBeNull()
  })
})

describe('currentFocus', () => {
  it('is none in a chat that never had one', () => {
    expect(currentFocus([said(0), said(1)], T0 + 2 * 60_000)).toBeNull()
  })
  it('starts with the start line and stays while people talk', () => {
    const msgs = [start(0, A), said(5, A), said(20, A)]
    expect(currentFocus(msgs, T0 + 25 * 60_000)?.threadId).toBe(A)
  })
  it('ends on Done', () => {
    expect(currentFocus([start(0, A), said(1, A), end(2, A)], T0 + 3 * 60_000)).toBeNull()
  })
  it('moves to another piece of work', () => {
    expect(currentFocus([start(0, A), said(1, A), start(2, B), said(3, B)], T0 + 4 * 60_000)?.threadId).toBe(B)
  })
  it('ends by itself after half an hour of silence, counted from the newest message', () => {
    const msgs = [start(0, A), said(10, A)]
    expect(currentFocus(msgs, T0 + 10 * 60_000 + FOCUS_IDLE_MS)?.threadId).toBe(A)
    expect(currentFocus(msgs, T0 + 10 * 60_000 + FOCUS_IDLE_MS + 1)).toBeNull()
  })
  it('an untagged message (an older app) keeps the room awake without ending the focus', () => {
    const msgs = [start(0, A), said(25), said(50)]
    expect(currentFocus(msgs, T0 + 70 * 60_000)?.threadId).toBe(A)
  })
  it('does not depend on the order the messages are in', () => {
    expect(currentFocus([said(3, B), start(2, B), start(0, A)], T0 + 4 * 60_000)?.threadId).toBe(B)
    expect(currentFocus([end(5, A), start(0, A)], T0 + 6 * 60_000)).toBeNull()
  })
  it('ignores replies inside a thread and other system lines', () => {
    const reply: FocusMessage = { ...said(9, B), parentId: 'root' }
    const other: FocusMessage = { createdAt: at(9), kind: 'system', metadata: { workEvent: 'started' } }
    expect(currentFocus([start(0, A), reply, other], T0 + 10 * 60_000)?.threadId).toBe(A)
  })
  it('a deleted message still shows the focus was on', () => {
    expect(currentFocus([start(0, A), { ...said(5, A), deletedAt: at(6) }], T0 + 7 * 60_000)?.threadId).toBe(A)
  })
})

describe('taskNumbersIn', () => {
  it('finds task numbers written as #456', () => {
    expect(taskNumbersIn('now #456 please')).toEqual([456])
    expect(taskNumbersIn('#12, then (#13)')).toEqual([12, 13])
  })
  it('leaves colours, words and longer things alone', () => {
    expect(taskNumbersIn('colour #ff0000 and #1a2b3c')).toEqual([])
    expect(taskNumbersIn('issue#12 REQ-0012 #12-b #0')).toEqual([])
    expect(taskNumbersIn('')).toEqual([])
  })
})

describe('where a focus may be', () => {
  it('only a client chat, never a work discussion or a direct chat', () => {
    expect(canHoldFocus({ type: 'client', clientId: 'c1' })).toBe(true)
    expect(canHoldFocus({ type: 'client', clientId: null })).toBe(false)
    expect(canHoldFocus({ type: 'task', clientId: 'c1' })).toBe(false)
    expect(canHoldFocus({ type: 'request', clientId: 'c1' })).toBe(false)
    expect(canHoldFocus({ type: 'dm', clientId: 'c1' })).toBe(false)
  })
})

describe('the lines the room reads', () => {
  it('name a CQID and the work, never a person', () => {
    expect(focusStartLine('CQID003', '#12 Menu card')).toBe('CQID003 is talking about #12 Menu card')
    expect(focusEndLine('CQID003', '#12 Menu card')).toBe('CQID003 finished talking about #12 Menu card')
  })
})

describe('wiring', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  const actions = read('src/app/(dashboard)/dashboard/chat/actions.ts')
  const client = read('src/app/(dashboard)/dashboard/chat/chat-client.tsx')
  const runtime = read('src/lib/chat/outbox-runtime.ts')
  const server = read('src/lib/chat/focus-server.ts')
  it('every kind of send can carry the focus, checked on the server', () => {
    expect(actions.match(/focusThreadId\?: string \| null/g)?.length).toBe(3)
    expect(actions).toContain('focusForMessage(admin, access.conversation as FocusRoom')
    expect(actions.match(/focusForThread\(admin, access\.conversation as FocusRoom/g)?.length).toBe(2)
    expect(actions.match(/after\(\(\) => mirrorToFocus\(/g)?.length).toBe(3)
    expect(runtime.match(/focusThreadId: item\.focus\?\.threadId \?\? null/g)?.length).toBe(3)
  })
  it('a focus is only ever work of the same client, live, and a work chat', () => {
    expect(server).toContain('thread.client_id === room.client_id')
    expect(server).toContain('!thread.archived_at && !thread.deleted_at')
    expect(server).toContain('canHoldFocus({ type: room.type, clientId: room.client_id })')
  })
  it('the copy follows its message when it is deleted or edited, and only that copy', () => {
    expect(actions).toContain("syncMirror(admin, messageId, msg.metadata, { deleted: true })")
    expect(actions).toContain('syncMirror(admin, messageId, before, { body: text })')
    expect(server).toContain(".eq('metadata->focusFrom->>messageId', messageId)")
  })
  it('the band shows the work and offers Done', () => {
    expect(client).toContain('Talking about')
    expect(client).toContain('void finishFocus()')
    expect(client).toContain('currentFocus([...messages, ...waitingRows], focusNow)')
  })
})
