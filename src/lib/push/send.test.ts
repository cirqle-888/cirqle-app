import { describe, it, expect, vi } from 'vitest'

vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))
vi.mock('./native-send', () => ({ sendNativePush: vi.fn() }))

import { buildBrowserPushBody, clipPushText, PUSH_BODY_MAX, PUSH_TITLE_MAX, sendWebPush } from './send'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendNativePush } from './native-send'

describe('clipPushText', () => {
  it('leaves text within the limit untouched', () => {
    expect(clipPushText('hello', 10)).toBe('hello')
    expect(clipPushText('x'.repeat(10), 10)).toBe('x'.repeat(10))
  })

  it('cuts to the limit and marks the cut', () => {
    const out = clipPushText('x'.repeat(50), 10)
    expect(Array.from(out)).toHaveLength(10)
    expect(out.endsWith('…')).toBe(true)
  })

  it('counts characters, not UTF-16 units, so an emoji is never split', () => {
    const out = clipPushText('😀'.repeat(20), 5)
    expect(out).toBe(`${'😀'.repeat(4)}…`)
  })
})

describe('buildBrowserPushBody', () => {
  it('clips a long title and body so the payload stays under the 4 KB push limit', () => {
    // Malayalam is 3 bytes a character in UTF-8 — the worst realistic case.
    const json = buildBrowserPushBody({ title: 'ക'.repeat(1000), body: 'മ'.repeat(20_000), conversationId: 'c1' })
    const sent = JSON.parse(json)
    expect(Array.from(sent.title as string)).toHaveLength(PUSH_TITLE_MAX)
    expect(Array.from(sent.body as string)).toHaveLength(PUSH_BODY_MAX)
    expect(new TextEncoder().encode(json).length).toBeLessThan(4000)
  })

  it('keeps a short payload exactly as given, with the defaults filled in', () => {
    expect(JSON.parse(buildBrowserPushBody({ title: 'Hi', body: 'There' }))).toEqual({
      title: 'Hi', body: 'There', url: '/dashboard', kind: 'message', urgent: false, conversationId: null,
    })
  })
})

describe('sendWebPush', () => {
  function employeeRow(row: { is_active: boolean; is_archived: boolean } | null) {
    const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row }) }
    vi.mocked(createAdminClient).mockReturnValue({ from: () => chain } as unknown as ReturnType<typeof createAdminClient>)
  }

  it('sends nothing to an archived employee', async () => {
    vi.mocked(sendNativePush).mockClear()
    employeeRow({ is_active: false, is_archived: true })
    await sendWebPush('e1', { title: 'Hi', kind: 'alert' })
    expect(sendNativePush).not.toHaveBeenCalled()
  })

  it('sends to an active employee', async () => {
    vi.mocked(sendNativePush).mockClear()
    employeeRow({ is_active: true, is_archived: false })
    await sendWebPush('e1', { title: 'Hi', kind: 'alert' })
    expect(sendNativePush).toHaveBeenCalledOnce()
  })
})
