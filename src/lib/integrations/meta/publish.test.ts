/**
 * The Social composer's publisher (Social > Calendar: "Publish now", and the
 * daily job for scheduled posts), with a made-up page and a fake Meta.
 *
 * What these pin down: a post Meta may already have is never sent again on
 * its own, and a post sent with "Publish now" that fails says so instead of
 * waiting in a state no job ever looks at.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const graph = vi.hoisted(() => vi.fn())
const notices = vi.hoisted(() => ({ admins: vi.fn(async () => undefined), one: vi.fn(async () => undefined) }))

vi.mock('./client', async (original) => ({ ...(await original<typeof import('./client')>()), metaGraph: graph }))
vi.mock('@/lib/integrations/tokens', () => ({ decryptToken: (t: string | null | undefined) => t ?? null }))
vi.mock('@/lib/notifications/create', () => ({ createNotification: notices.one, notifyAdmins: notices.admins }))

import { MetaApiError } from './client'
import { UNCONFIRMED_PUBLISH, publishSocialPost } from './publish'

type Row = Record<string, unknown>

/** Just enough of the database client for publishSocialPost: rows by table, eq / in filters, update, upsert. */
function fakeDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const rows = (tables[table] ??= [])
    const filters: ((r: Row) => boolean)[] = []
    let patch: Row | null = null
    let upsert: Row | null = null
    const run = () => {
      if (upsert) { rows.push(upsert); return { data: null, error: null } }
      const hit = rows.filter(r => filters.every(f => f(r)))
      if (patch) for (const r of hit) Object.assign(r, patch)
      return { data: hit, error: null }
    }
    const q = {
      select: () => q,
      update: (p: Row) => { patch = p; return q },
      upsert: (p: Row) => { upsert = p; return q },
      eq: (col: string, val: unknown) => { filters.push(r => r[col] === val); return q },
      in: (col: string, vals: unknown[]) => { filters.push(r => vals.includes(r[col])); return q },
      maybeSingle: async () => { const r = run(); return { data: (r.data as Row[] | null)?.[0] ?? null, error: null } },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    }
    return q
  }
  return { from } as never
}

const PAGE = { id: 'acc-fb', client_id: null, platform: 'facebook_page', external_id: 'page-1', access_token: 'page-token', connection_id: null, linked_page_account_id: null, publishing_enabled: true, status: 'connected', name: 'Kite House Page', username: null }
const IG = { ...PAGE, id: 'acc-ig', platform: 'instagram', external_id: 'ig-1', access_token: null, linked_page_account_id: 'acc-fb', name: 'Kite House', username: 'kite.house' }

function world(post: Row, account: Row = PAGE) {
  const row: Row = {
    id: 'post-1', client_id: null, account_id: account.id, content_type: 'image', status: 'approved', caption: 'New kites are in.', hashtags: null,
    first_comment: null, media: [{ url: 'https://files.test/kite.jpg', type: 'image', mime: 'image/jpeg' }], share_to_feed: true,
    scheduled_at: null, publish_attempts: 0, created_by: 'emp-1', ...post,
  }
  // The embed `account:social_accounts(...)` as the real query returns it.
  row.account = account
  const tables: Record<string, Row[]> = { social_posts: [row], social_accounts: [PAGE, IG].map(a => ({ ...a })), provider_connections: [], social_media_items: [] }
  return { db: fakeDb(tables), row, tables }
}

const refused = (message: string, code: number, status = 400) => new MetaApiError(status, { error: { message, code, type: 'OAuthException' } })

/** A Meta that takes everything: containers finish at once, publishing answers with an id. */
function metaAccepts() {
  graph.mockImplementation(async (path: string, opts: { method?: string; params?: { fields?: string } } = {}) => {
    if (opts.method === 'POST') return path.endsWith('/photos') ? { id: 'photo-9', post_id: 'page-1_post-9' } : { id: path.endsWith('/media') ? 'container-7' : 'media-9' }
    if (opts.params?.fields?.includes('status_code')) return { status_code: 'FINISHED' }
    return { permalink: 'https://instagram.test/p/media-9', permalink_url: 'https://facebook.test/post-9' }
  })
}
const publicCalls = () => graph.mock.calls.filter(c => (c[1] as { method?: string } | undefined)?.method === 'POST' && /\/(photos|media_publish|feed|videos)$/.test(String(c[0])))

beforeEach(() => { graph.mockReset(); notices.admins.mockClear(); notices.one.mockClear() })

describe('a post that goes out', () => {
  it('Instagram picture: the alt text saved on the post goes with it', async () => {
    const w = world({ account_id: 'acc-ig', alt_text: 'Red 2027 poster' }, IG)
    metaAccepts()
    expect((await publishSocialPost(w.db, 'post-1')).ok).toBe(true)
    expect(graph.mock.calls[0][1]).toMatchObject({ body: { image_url: 'https://files.test/kite.jpg', alt_text: 'Red 2027 poster' } })
  })

  it('Facebook photo: recorded as published with Meta’s id and link, sent once', async () => {
    const w = world({})
    metaAccepts()
    const r = await publishSocialPost(w.db, 'post-1')
    expect(r).toEqual({ ok: true, externalMediaId: 'page-1_post-9', permalink: 'https://facebook.test/post-9' })
    expect(w.row).toMatchObject({ status: 'published', external_media_id: 'page-1_post-9', permalink: 'https://facebook.test/post-9', publish_error: null })
    expect(publicCalls()).toHaveLength(1)
    expect(publicCalls()[0][1]).toMatchObject({ retries: 0, token: 'page-token', body: { url: 'https://files.test/kite.jpg', message: 'New kites are in.' } })
  })

  it('Instagram picture: container, wait, publish once, with the linked Page’s token', async () => {
    const w = world({ account_id: 'acc-ig' }, IG)
    metaAccepts()
    const r = await publishSocialPost(w.db, 'post-1')
    expect(r.ok).toBe(true)
    expect(w.row).toMatchObject({ status: 'published', external_media_id: 'media-9' })
    expect(graph.mock.calls.map(c => `${(c[1] as { method?: string }).method ?? 'GET'} ${c[0]}`)).toEqual(['POST ig-1/media', 'GET container-7', 'POST ig-1/media_publish', 'GET media-9'])
    expect(graph.mock.calls.every(c => (c[1] as { token?: string }).token === 'page-token')).toBe(true)
    expect(publicCalls()[0][1]).toMatchObject({ retries: 0, body: { creation_id: 'container-7' } })
  })

  it('a second run for the same post does nothing', async () => {
    const w = world({})
    metaAccepts()
    await publishSocialPost(w.db, 'post-1')
    const again = await publishSocialPost(w.db, 'post-1')
    expect(again.ok).toBe(false)
    expect(publicCalls()).toHaveLength(1)
  })
})

describe('Meta gives no answer at the moment of publishing', () => {
  const cases: [string, Row, Row, () => void][] = [
    ['Facebook photo, connection dropped', {}, PAGE, () => graph.mockRejectedValue(new Error('Meta API request failed: socket hang up'))],
    ['Facebook photo, Meta answers 500', {}, PAGE, () => graph.mockRejectedValue(refused('An unknown error has occurred.', 1, 500))],
    ['Instagram picture, connection dropped at media_publish', { account_id: 'acc-ig' }, IG, () => graph.mockImplementation(async (path: string, opts: { method?: string } = {}) => {
      if (String(path).endsWith('/media_publish')) throw new Error('This operation was aborted')
      return opts.method === 'POST' ? { id: 'container-7' } : { status_code: 'FINISHED' }
    })],
  ]
  for (const [name, post, account, arrange] of cases) {
    it(`${name}: the post may be live, so it is not put back in the queue`, async () => {
      for (const scheduled_at of ['2026-12-27T06:30:00+00:00', null]) {
        const w = world({ ...post, status: 'scheduled', scheduled_at }, account)
        graph.mockReset()
        arrange()
        const r = await publishSocialPost(w.db, 'post-1')
        expect(r).toEqual({ ok: false, error: UNCONFIRMED_PUBLISH, unconfirmed: true })
        // 'scheduled' would have the daily job send it again tomorrow: a second copy on the page.
        expect(w.row).toMatchObject({ status: 'failed', publish_attempts: 1, publish_error: UNCONFIRMED_PUBLISH })
        expect(publicCalls()).toHaveLength(1)
        expect(w.tables.social_accounts.every(a => a.status === 'connected')).toBe(true)
      }
      expect(notices.admins).toHaveBeenCalledWith(expect.objectContaining({ title: 'Post not confirmed by Meta' }))
    })
  }
})

describe('Meta says no', () => {
  it('a scheduled post goes back for the daily job, and fails for good on the third try', async () => {
    const w = world({ status: 'scheduled', scheduled_at: '2026-12-27T06:30:00+00:00' })
    graph.mockRejectedValue(refused('(#324) Missing or invalid image file', 324))
    expect((await publishSocialPost(w.db, 'post-1')).ok).toBe(false)
    expect(w.row).toMatchObject({ status: 'scheduled', publish_attempts: 1, publish_error: '(#324) Missing or invalid image file' })
    expect(notices.admins).not.toHaveBeenCalled()
    await publishSocialPost(w.db, 'post-1')
    expect(w.row).toMatchObject({ status: 'scheduled', publish_attempts: 2 })
    await publishSocialPost(w.db, 'post-1')
    expect(w.row).toMatchObject({ status: 'failed', publish_attempts: 3 })
    expect(notices.admins).toHaveBeenCalledWith(expect.objectContaining({ title: 'Scheduled post failed' }))
  })

  it('a "Publish now" post has no time for the daily job to go by, so it fails at once with the reason', async () => {
    const w = world({ status: 'approved', scheduled_at: null })
    graph.mockRejectedValue(refused('(#324) Missing or invalid image file', 324))
    const r = await publishSocialPost(w.db, 'post-1')
    expect(r).toMatchObject({ ok: false, error: '(#324) Missing or invalid image file' })
    expect(r.unconfirmed).toBeUndefined()
    // Before: 'scheduled' with no time, which no job picks up and the calendar does not list.
    expect(w.row).toMatchObject({ status: 'failed', scheduled_at: null, publish_attempts: 1, publish_error: '(#324) Missing or invalid image file' })
    expect(notices.admins).toHaveBeenCalledWith(expect.objectContaining({ title: 'Post failed' }))
  })

  it('trouble before anything is public (the Instagram container) is an ordinary failure, tried again', async () => {
    const w = world({ account_id: 'acc-ig', status: 'scheduled', scheduled_at: '2026-12-27T06:30:00+00:00' }, IG)
    graph.mockRejectedValue(new Error('Meta API request failed: socket hang up'))
    const r = await publishSocialPost(w.db, 'post-1')
    expect(r.unconfirmed).toBeUndefined()
    expect(w.row).toMatchObject({ status: 'scheduled', publish_attempts: 1 })
    expect(publicCalls()).toHaveLength(0)
  })

  it('an expired sign-in fails the post and marks the account for reconnecting', async () => {
    const w = world({ status: 'scheduled', scheduled_at: '2026-12-27T06:30:00+00:00' })
    graph.mockRejectedValue(refused('Error validating access token: Session has expired', 190))
    const r = await publishSocialPost(w.db, 'post-1')
    expect(r).toMatchObject({ ok: false, authError: true })
    expect(w.row).toMatchObject({ status: 'failed' })
    expect(w.tables.social_accounts.find(a => a.id === 'acc-fb')).toMatchObject({ status: 'needs_reauth' })
  })
})
