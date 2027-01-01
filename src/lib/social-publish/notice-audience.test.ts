/**
 * Who is told what happened to a post the dispatcher handled: the rule, and
 * the real store's use of it with a made-up database.
 *
 * What these pin down: a failure is never told to no one, and the admins go on
 * hearing of a failed Social calendar post once the dispatcher sends those.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const notices = vi.hoisted(() => ({ admins: vi.fn(async () => undefined), one: vi.fn(async () => undefined) }))

vi.mock('@/lib/notifications/create', () => ({ createNotification: notices.one, notifyAdmins: notices.admins }))
vi.mock('@/lib/integrations/tokens', () => ({ decryptToken: (t: string | null | undefined) => t ?? null }))

import { noticeAudience, type NoticeOutcome } from './notice-audience'
import { createSupabaseDispatchStore } from './supabase-store'
import type { DeliveryRow } from './types'

const OUTCOMES: NoticeOutcome[] = ['published', 'failed', 'needs_review', 'manual', 'checking']

describe('the rule', () => {
  it('a post from chat with its person recorded tells that person, and only that person', () => {
    for (const outcome of OUTCOMES) {
      expect(noticeAudience({ outcome, fromChat: true, person: 'emp-1' })).toEqual({ person: 'emp-1', admins: false })
    }
  })

  it('a Social calendar post that needs someone tells its maker and the admins', () => {
    for (const outcome of ['failed', 'needs_review', 'manual'] as const) {
      expect(noticeAudience({ outcome, fromChat: false, person: 'emp-1' })).toEqual({ person: 'emp-1', admins: true })
    }
  })

  it('good news about a Social calendar post goes to its maker alone', () => {
    for (const outcome of ['published', 'checking'] as const) {
      expect(noticeAudience({ outcome, fromChat: false, person: 'emp-1' })).toEqual({ person: 'emp-1', admins: false })
    }
  })

  it('with nobody recorded, what needs someone goes to the admins, from chat or not', () => {
    for (const fromChat of [true, false]) {
      for (const outcome of ['failed', 'needs_review', 'manual'] as const) {
        expect(noticeAudience({ outcome, fromChat, person: null })).toEqual({ person: null, admins: true })
      }
      for (const outcome of ['published', 'checking'] as const) {
        expect(noticeAudience({ outcome, fromChat, person: undefined })).toEqual({ person: null, admins: false })
      }
    }
  })
})

type Row = Record<string, unknown>

/** Just enough of the database client for the store's notify: rows by table, eq / neq filters, update. */
function fakeDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const rows = (tables[table] ??= [])
    const filters: ((r: Row) => boolean)[] = []
    let patch: Row | null = null
    const run = () => {
      const hit = rows.filter(r => filters.every(f => f(r)))
      if (patch) for (const r of hit) Object.assign(r, patch)
      return { data: hit, error: null }
    }
    const q = {
      select: () => q,
      update: (p: Row) => { patch = p; return q },
      eq: (col: string, val: unknown) => { filters.push(r => r[col] === val); return q },
      neq: (col: string, val: unknown) => { filters.push(r => r[col] !== val); return q },
      is: (col: string, val: unknown) => { filters.push(r => (r[col] ?? null) === val); return q },
      maybeSingle: async () => { const r = run(); return { data: (r.data as Row[])[0] ?? null, error: null } },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    }
    return q
  }
  return { from } as never
}

const delivery = (over: Partial<DeliveryRow>): DeliveryRow => ({
  id: 'post-1', group_id: null, client_id: null, account_id: 'acc-fb', content_type: 'image', status: 'failed',
  created_by: 'emp-maker', ...over,
} as DeliveryRow)

const tables = () => ({
  social_accounts: [{ id: 'acc-fb', name: 'Kite House Page', username: null }, { id: 'acc-ig', name: null, username: 'kite.house' }],
  social_publish_groups: [
    { id: 'group-1', confirmed_by: 'emp-confirmer', created_by: 'emp-maker', conversation_id: 'conv-1', message_id: 'msg-1', status: 'active' },
    { id: 'group-nobody', confirmed_by: null, created_by: null, conversation_id: 'conv-2', message_id: null, status: 'active' },
  ],
  social_posts: [] as Row[],
})

describe('the store', () => {
  beforeEach(() => { notices.one.mockClear(); notices.admins.mockClear() })

  it('a failed Social calendar post: its maker and the admins, under one key so an admin who made it is told once', async () => {
    const store = createSupabaseDispatchStore(fakeDb(tables()))
    await store.notify(delivery({}), 'failed', 'Reconnect this account to publish.')
    expect(notices.one).toHaveBeenCalledTimes(1)
    expect(notices.admins).toHaveBeenCalledTimes(1)
    const mine = notices.one.mock.calls[0][0] as Record<string, unknown>
    const theirs = notices.admins.mock.calls[0][0] as Record<string, unknown>
    expect(mine).toMatchObject({ employeeId: 'emp-maker', type: 'social_failed', title: 'Scheduled post failed', message: 'Reconnect this account to publish.', link: '/dashboard/social/calendar', sourceKey: 'social_group:post-1:failed' })
    // The unique key on notifications is (type, source_key, employee_id).
    expect([theirs.type, theirs.sourceKey]).toEqual([mine.type, mine.sourceKey])
    expect(theirs).toMatchObject({ title: 'Scheduled post failed', message: 'Kite House Page · Reconnect this account to publish.', link: '/dashboard/social/calendar' })
  })

  it('a Social calendar post with no maker recorded: the admins hear, where no one did', async () => {
    const store = createSupabaseDispatchStore(fakeDb(tables()))
    await store.notify(delivery({ created_by: null, account_id: 'acc-ig' }), 'failed', 'Account missing')
    expect(notices.one).not.toHaveBeenCalled()
    expect(notices.admins).toHaveBeenCalledTimes(1)
    expect(notices.admins.mock.calls[0][0]).toMatchObject({ type: 'social_failed', message: 'kite.house · Account missing', sourceKey: 'social_group:post-1:failed' })
  })

  it('a Social calendar post that went out: its maker alone, as before', async () => {
    const store = createSupabaseDispatchStore(fakeDb(tables()))
    await store.notify(delivery({ status: 'published' }), 'published', 'https://facebook.test/p/1')
    expect(notices.one).toHaveBeenCalledTimes(1)
    expect(notices.one.mock.calls[0][0]).toMatchObject({ employeeId: 'emp-maker', type: 'social_published', title: 'Posted' })
    expect(notices.admins).not.toHaveBeenCalled()
  })

  it('a Social calendar post that went out with no maker recorded: nobody, as before', async () => {
    const store = createSupabaseDispatchStore(fakeDb(tables()))
    await store.notify(delivery({ status: 'published', created_by: null }), 'published', '')
    expect(notices.one).not.toHaveBeenCalled()
    expect(notices.admins).not.toHaveBeenCalled()
  })

  it('a failed post from chat: the person who confirmed it, with the link to its message, and not the admins', async () => {
    const store = createSupabaseDispatchStore(fakeDb(tables()))
    await store.notify(delivery({ group_id: 'group-1' }), 'failed', 'Picture shape not accepted by Instagram')
    expect(notices.one).toHaveBeenCalledTimes(1)
    expect(notices.one.mock.calls[0][0]).toMatchObject({ employeeId: 'emp-confirmer', type: 'social_failed', link: '/dashboard/chat?c=conv-1&m=msg-1', sourceKey: 'social_group:group-1:failed' })
    expect(notices.admins).not.toHaveBeenCalled()
  })

  it('a post from chat with nobody recorded on its group or on itself: the admins, with the link to its room', async () => {
    const store = createSupabaseDispatchStore(fakeDb(tables()))
    await store.notify(delivery({ group_id: 'group-nobody', created_by: null }), 'needs_review', 'Approval changed before the scheduled time')
    expect(notices.one).not.toHaveBeenCalled()
    expect(notices.admins).toHaveBeenCalledTimes(1)
    expect(notices.admins.mock.calls[0][0]).toMatchObject({ type: 'social_needs_review', title: 'Scheduled post needs review', message: 'Kite House Page · Approval changed before the scheduled time', link: '/dashboard/chat?c=conv-2', sourceKey: 'social_group:group-nobody:needs_review' })
  })
})
