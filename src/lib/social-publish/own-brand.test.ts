/**
 * Cirqle's own pages from the chat Schedule sheet.
 *
 * A design for one of our own brands has no customer: its chat hangs off the
 * brand's in-house client (clients.own_brand_id), or off internal work for
 * the brand (a task with a brand and no client), or off nothing at all. The
 * sheet used to need a customer and read accounts by client_id, and own
 * accounts have none, so no own page could ever be picked.
 *
 * Synthetic data: a made-up brand ("Kite House") beside the two made-up
 * clients of the other scenarios.
 */

import { describe, expect, it } from 'vitest'
import { openSheet, saveBatch, scopeFor } from './service'
import {
  accountState, accountStateIn, brandIdFromPick, brandPickId, defaultTargets, deliveryClientId, resolveScope,
  type AccountRow, type PublishScope,
} from './resolve'
import { APPROVED_AT, APPROVER, KERALA, PREPARER, UAE, key, world } from './testing/fixtures'

const BRAND = { id: 'brand-kite', name: 'Kite House', ig: 'acc-kite-ig', fb: 'acc-kite-fb', client: 'cl-kite-inhouse' }
const OTHER = { id: 'brand-lamp', name: 'Lamp Works', ig: 'acc-lamp-ig' }
const MSG = { inHouse: 'msg-kite-client-chat', task: 'msg-kite-task', loose: 'msg-loose' }

function ownWorld() {
  const w = world()
  const own = (id: string, brand: string, platform: 'instagram' | 'facebook_page', name: string, username: string | null) =>
    w.db.accounts.set(id, { id, client_id: null, platform, name, username, status: 'connected', publishing_enabled: true, owner_type: 'cirqle', brand_id: brand, external_id: `ext-${id}`, token: 'test-token' })
  w.db.brands.set(BRAND.id, BRAND.name)
  w.db.brands.set(OTHER.id, OTHER.name)
  own(BRAND.ig, BRAND.id, 'instagram', 'Kite House', 'kite.house')
  own(BRAND.fb, BRAND.id, 'facebook_page', 'Kite House Page', null)
  own(OTHER.ig, OTHER.id, 'instagram', 'Lamp Works', 'lamp.works')

  const decision = { status: 'approved', at: APPROVED_AT, byId: APPROVER.employeeId, byCqid: 'CQ-APPR' }
  const poster = (msg: string) => [{ id: `att-${msg}`, message_id: msg, storage_path: `${msg}/poster.jpg`, original_storage_path: null, file_name: 'kite-poster.jpg', mime_type: 'image/jpeg', size_bytes: 400_000, width: 1080, height: 1350 }]
  const add = (msg: string, conv: string, ctx: Record<string, unknown>) => {
    w.db.messages.set(msg, { id: msg, conversation_id: conv, sender_id: 'emp-designer', metadata: { decision }, deleted_at: null })
    w.db.contexts.set(msg, {
      conversation: { id: conv, type: 'group', client_id: null, task_id: null, request_id: null, plan_item_id: null },
      attachments: poster(msg), workClientId: null, roomTaskClientId: null, roomRequestClientId: null, planItem: null, ...ctx,
    } as never)
    for (const e of [APPROVER, PREPARER]) w.db.members.add(`${conv}:${e.employeeId}`)
  }
  return { ...w, add }
}

/** The brand's in-house client exists and its chat holds the design. */
function withInHouseClient(w: ReturnType<typeof ownWorld>) {
  w.db.clients.set(BRAND.client, { name: 'Kite House (in-house)', country: 'India' })
  w.db.ownBrandOf.set(BRAND.client, BRAND.id)
  w.add(MSG.inHouse, 'conv-kite-client', { conversation: { id: 'conv-kite-client', type: 'client', client_id: BRAND.client, task_id: null, request_id: null, plan_item_id: null } })
}

const choice = (targets: { accountId: string; placement: 'feed' | 'story' }[], at: string | null = null) =>
  ({ targets, at, timezone: 'Asia/Kolkata', caption: 'New kites are in.', hashtags: '#kites' })

describe('who a design is for', () => {
  const ok = (clientId: string) => ({ kind: 'ok' as const, clientId, sources: ['room_client' as const] })

  it('a customer is the customer; an in-house client means its brand', () => {
    expect(resolveScope({ client: ok('c1') })).toEqual({ kind: 'ok', via: 'client', scope: { kind: 'client', clientId: 'c1' } })
    expect(resolveScope({ client: ok('c1'), clientOwnBrandId: 'b1' }))
      .toEqual({ kind: 'ok', via: 'in_house_client', scope: { kind: 'brand', brandId: 'b1', clientId: 'c1' } })
  })

  it('with no client, internal work for exactly one brand decides', () => {
    expect(resolveScope({ client: { kind: 'none' }, workBrandIds: ['b1', null, 'b1'], inHouseClientOf: b => (b === 'b1' ? 'c9' : null) }))
      .toEqual({ kind: 'ok', via: 'brand_work', scope: { kind: 'brand', brandId: 'b1', clientId: 'c9' } })
    // Work for two brands is never guessed between.
    expect(resolveScope({ client: { kind: 'none' }, workBrandIds: ['b1', 'b2'] })).toEqual({ kind: 'pick' })
  })

  it('a pick counts only when it was on the list offered', () => {
    expect(resolveScope({ client: { kind: 'none' }, pickedId: 'c1', pickableIds: ['c1'] }))
      .toEqual({ kind: 'ok', via: 'picked', scope: { kind: 'client', clientId: 'c1' } })
    expect(resolveScope({ client: { kind: 'none' }, pickedId: brandPickId('b1'), pickableIds: [brandPickId('b1')] }))
      .toEqual({ kind: 'ok', via: 'picked', scope: { kind: 'brand', brandId: 'b1', clientId: null } })
    expect(resolveScope({ client: { kind: 'none' }, pickedId: brandPickId('b1'), pickableIds: ['c1'] })).toEqual({ kind: 'pick' })
    expect(resolveScope({ client: { kind: 'none' }, pickedId: 'c1' })).toEqual({ kind: 'pick' })
  })

  it('two linked clients stay a conflict whatever was picked', () => {
    expect(resolveScope({ client: { kind: 'conflict', clientIds: ['c1', 'c2'], sources: [] }, pickedId: 'c1', pickableIds: ['c1'] }))
      .toEqual({ kind: 'conflict', clientIds: ['c1', 'c2'] })
  })

  it('a brand pick id is told from a client id', () => {
    expect(brandIdFromPick(brandPickId('b1'))).toBe('b1')
    expect(brandIdFromPick('b1')).toBeNull()
    expect(brandIdFromPick('brand:')).toBeNull()
    expect(brandIdFromPick(null)).toBeNull()
  })
})

describe('which accounts a scope may use', () => {
  const acc = (over: Partial<AccountRow>): AccountRow => ({ id: 'a', client_id: null, platform: 'instagram', name: 'A', username: 'a', status: 'connected', publishing_enabled: true, owner_type: 'client', ...over })
  const client: PublishScope = { kind: 'client', clientId: 'c1' }
  const brand: PublishScope = { kind: 'brand', brandId: 'b1', clientId: 'c-inhouse' }

  it('a customer gets only its own accounts, never one of ours', () => {
    expect(accountStateIn(acc({ client_id: 'c1' }), client)).toBe('ready')
    expect(accountStateIn(acc({ client_id: 'c2' }), client)).toBe('wrong_client')
    expect(accountStateIn(acc({ owner_type: 'cirqle', brand_id: 'b1' }), client)).toBe('wrong_client')
    // An own account that carries a client id by mistake is still ours.
    expect(accountStateIn(acc({ owner_type: 'cirqle', brand_id: 'b1', client_id: 'c1' }), client)).toBe('wrong_client')
  })

  it('a brand gets only its own pages: not a customer’s, not another brand’s, not an unbranded one', () => {
    expect(accountStateIn(acc({ owner_type: 'cirqle', brand_id: 'b1' }), brand)).toBe('ready')
    expect(accountStateIn(acc({ owner_type: 'cirqle', brand_id: 'b2' }), brand)).toBe('wrong_client')
    expect(accountStateIn(acc({ owner_type: 'cirqle', brand_id: null }), brand)).toBe('wrong_client')
    expect(accountStateIn(acc({ client_id: 'c-inhouse' }), brand)).toBe('wrong_client')
  })

  it('health is reported the same way in either scope', () => {
    expect(accountStateIn(acc({ owner_type: 'cirqle', brand_id: 'b1', status: 'needs_reauth' }), brand)).toBe('reconnect')
    expect(accountStateIn(acc({ owner_type: 'cirqle', brand_id: 'b1', publishing_enabled: false }), brand)).toBe('disabled')
    expect(accountStateIn(acc({ client_id: 'c1', status: 'error' }), client)).toBe('reconnect')
  })

  it('a delivery to an own page is stored with no client, which is what the publisher checks', () => {
    expect(deliveryClientId(brand)).toBeNull()
    expect(deliveryClientId(client)).toBe('c1')
    expect(accountState(acc({ owner_type: 'cirqle', brand_id: 'b1' }), deliveryClientId(brand))).toBe('ready')
    expect(accountState(acc({ client_id: 'c1' }), deliveryClientId(brand))).toBe('wrong_client')
  })

  it('pre-selects the one ready page per platform of the brand', () => {
    const rows = [
      acc({ id: 'ig', owner_type: 'cirqle', brand_id: 'b1' }),
      acc({ id: 'fb', owner_type: 'cirqle', brand_id: 'b1', platform: 'facebook_page' }),
      acc({ id: 'other', owner_type: 'cirqle', brand_id: 'b2' }),
    ]
    expect(defaultTargets(rows, brand)).toEqual({ selected: ['ig', 'fb'], needsChoice: [] })
    // The old call with a bare client id still means that client.
    expect(defaultTargets([acc({ id: 'x', client_id: 'c1' })], 'c1')).toEqual({ selected: ['x'], needsChoice: [] })
  })
})

describe('own pages from the chat Schedule sheet', () => {
  it('a design in the in-house client’s chat opens with the brand’s own pages and posts to them', async () => {
    const w = ownWorld()
    withInHouseClient(w)

    const sheet = await openSheet(w.repo, APPROVER, MSG.inHouse, { now: w.clock.now() })
    expect(sheet.ok).toBe(true)
    if (!sheet.ok) return
    expect(sheet.data.clientResolution).toBe('linked')
    expect(sheet.data.ownPages).toBe(true)
    expect(sheet.data.client).toEqual({ id: BRAND.client, name: 'Kite House (in-house)' })
    expect(sheet.data.accounts.map(a => a.id).sort()).toEqual([BRAND.fb, BRAND.ig])
    expect(sheet.data.accounts.every(a => a.state === 'ready')).toBe(true)
    expect(sheet.data.selectedAccountIds.sort()).toEqual([BRAND.fb, BRAND.ig])

    const saved = await saveBatch(w.repo, APPROVER, 'publish_now', {
      messageId: MSG.inHouse, approvalAt: APPROVED_AT, commandKey: key(),
      choice: choice([{ accountId: BRAND.ig, placement: 'feed' }, { accountId: BRAND.fb, placement: 'feed' }]),
    }, { now: w.clock.now() })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    // The group remembers the in-house client; each delivery is stored like any post to an own account.
    expect(w.db.groups.get(saved.data.groupId)!.client_id).toBe(BRAND.client)
    const rows = [...w.db.posts.values()].filter(p => p.group_id === saved.data.groupId)
    expect(rows).toHaveLength(2)
    expect(rows.every(p => p.client_id === null)).toBe(true)

    for (let i = 0; i < 6; i++) { await w.tick(); w.clock.advance(30_000) }
    expect(rows.map(p => w.db.posts.get(p.id)!.status)).toEqual(['published', 'published'])
    expect(w.meta.published.map(p => p.account).sort()).toEqual([`ext-${BRAND.fb}`, `ext-${BRAND.ig}`])
  })

  it('once a design has gone out, the sheet lists where and when: "Already posted"', async () => {
    const w = ownWorld()
    withInHouseClient(w)
    const send = (targets: { accountId: string; placement: 'feed' | 'story' }[], extra: Record<string, unknown> = {}) =>
      saveBatch(w.repo, APPROVER, 'publish_now', { messageId: MSG.inHouse, approvalAt: APPROVED_AT, commandKey: key(), choice: choice(targets), ...extra }, { now: w.clock.now() })
    const settle = async () => { for (let i = 0; i < 6; i++) { await w.tick(); w.clock.advance(30_000) } }

    // Nothing has gone out yet: an empty list, not a missing one.
    const before = await openSheet(w.repo, APPROVER, MSG.inHouse, { now: w.clock.now() })
    expect(before.ok && before.data.posted).toEqual([])
    expect(before.ok && before.data.publishedBefore).toBe(false)

    expect((await send([{ accountId: BRAND.ig, placement: 'feed' }])).ok).toBe(true)
    await settle()
    w.clock.advance(3_600_000)
    // Posted again on purpose, to the Page this time, and then once more to
    // the Page after its sign-in has lapsed: that one fails.
    // Without saying so, a second post of the same design is refused.
    const unasked = await send([{ accountId: BRAND.fb, placement: 'feed' }])
    expect(unasked.ok ? null : unasked.code).toBe('duplicate')
    expect((await send([{ accountId: BRAND.fb, placement: 'feed' }], { allowRepost: true })).ok).toBe(true)
    await settle()
    w.clock.advance(3_600_000)
    expect((await send([{ accountId: BRAND.fb, placement: 'feed' }], { allowRepost: true })).ok).toBe(true)
    Object.assign(w.db.accounts.get(BRAND.fb)!, { status: 'needs_reauth' })
    await settle()

    const after = await openSheet(w.repo, APPROVER, MSG.inHouse, { now: w.clock.now() })
    expect(after.ok).toBe(true)
    if (!after.ok) return
    expect(after.data.publishedBefore).toBe(true)
    expect([...w.db.posts.values()].map(p => [p.account_id, p.status])).toEqual([[BRAND.ig, 'published'], [BRAND.fb, 'published'], [BRAND.fb, 'failed']])
    // Newest first, each with its account, where it went, when, and its link. The failed one is not on it.
    expect(after.data.posted.map(p => [p.accountLabel, p.platform, p.status])).toEqual([
      ['Kite House Page', 'facebook_page', 'published'],
      ['@kite.house', 'instagram', 'published'],
    ])
    expect(after.data.posted.map(p => p.permalink)).toEqual(['https://facebook.test/1004', 'https://instagram.test/p/1002'])
    expect(after.data.posted.every(p => !!p.published_at)).toBe(true)
    expect(after.data.posted[0].published_at! > after.data.posted[1].published_at!).toBe(true)
  })

  it('internal work for a brand with no in-house client still reaches that brand’s pages, with the caption typed', async () => {
    const w = ownWorld()
    w.add(MSG.task, 'conv-kite-task', { conversation: { id: 'conv-kite-task', type: 'task', client_id: null, task_id: 'task-kite', request_id: null, plan_item_id: null }, roomTaskBrandId: BRAND.id })

    const sheet = await openSheet(w.repo, APPROVER, MSG.task, { now: w.clock.now() })
    expect(sheet.ok).toBe(true)
    if (!sheet.ok) return
    expect(sheet.data.clientResolution).toBe('linked')
    expect(sheet.data.ownPages).toBe(true)
    expect(sheet.data.client).toEqual({ id: brandPickId(BRAND.id), name: BRAND.name })
    expect(sheet.data.aiCaptions).toBe(false)
    expect(sheet.data.timezone).toBe('Asia/Kolkata')
    expect(sheet.data.accounts.map(a => a.id).sort()).toEqual([BRAND.fb, BRAND.ig])

    const saved = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: MSG.task, approvalAt: APPROVED_AT, commandKey: key(),
      choice: choice([{ accountId: BRAND.ig, placement: 'feed' }], new Date(w.clock.now().getTime() + 3_600_000).toISOString()),
    }, { now: w.clock.now() })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect(w.db.groups.get(saved.data.groupId)!.client_id).toBeNull()
    expect([...w.db.posts.values()].filter(p => p.group_id === saved.data.groupId).map(p => [p.client_id, p.account_id, p.status]))
      .toEqual([[null, BRAND.ig, 'scheduled']])
  })

  it('a chat with nothing linked asks who it is for, and a brand can be picked from the list offered', async () => {
    const w = ownWorld()
    w.add(MSG.loose, 'conv-loose', {})
    const offered = [KERALA.clientId, brandPickId(BRAND.id)]

    const first = await openSheet(w.repo, APPROVER, MSG.loose, { now: w.clock.now() })
    expect(first.ok && first.data.clientResolution).toBe('pick')
    expect(first.ok && first.data.client).toBeNull()
    expect(first.ok && first.data.accounts).toEqual([])

    const picked = await openSheet(w.repo, APPROVER, MSG.loose, { now: w.clock.now(), pickedClientId: brandPickId(BRAND.id), pickableClientIds: offered })
    expect(picked.ok).toBe(true)
    if (!picked.ok) return
    // Still a pick, so the list stays on screen and the choice can be changed.
    expect(picked.data.clientResolution).toBe('pick')
    expect(picked.data.ownPages).toBe(true)
    expect(picked.data.client?.name).toBe(BRAND.name)
    expect(picked.data.accounts.map(a => a.id).sort()).toEqual([BRAND.fb, BRAND.ig])

    const input = { messageId: MSG.loose, approvalAt: APPROVED_AT, choice: choice([{ accountId: BRAND.fb, placement: 'feed' as const }]) }
    const unpicked = await saveBatch(w.repo, APPROVER, 'publish_now', { ...input, commandKey: key() }, { now: w.clock.now() })
    expect(unpicked.ok).toBe(false)
    if (!unpicked.ok) expect(unpicked.code).toBe('needs_client')
    // A brand that was not on the offered list is refused, however the id is written.
    const forged = await saveBatch(w.repo, APPROVER, 'publish_now', { ...input, commandKey: key(), pickedClientId: brandPickId(OTHER.id), pickableClientIds: offered }, { now: w.clock.now() })
    expect(forged.ok).toBe(false)
    const good = await saveBatch(w.repo, APPROVER, 'publish_now', { ...input, commandKey: key(), pickedClientId: brandPickId(BRAND.id), pickableClientIds: offered }, { now: w.clock.now() })
    expect(good.ok).toBe(true)
  })

  it('own pages are never a destination for a customer’s design, nor a customer’s page for ours', async () => {
    const w = ownWorld()
    withInHouseClient(w)
    const at = new Date(w.clock.now().getTime() + 3_600_000).toISOString()

    const customer = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice: choice([{ accountId: BRAND.ig, placement: 'feed' }], at),
    }, { now: w.clock.now() })
    expect(customer.ok).toBe(false)
    if (!customer.ok) expect(customer.error).toBe('An account picked is not connected for this client.')

    for (const wrong of [KERALA.ig, UAE.fb, OTHER.ig]) {
      const ours = await saveBatch(w.repo, APPROVER, 'schedule', {
        messageId: MSG.inHouse, approvalAt: APPROVED_AT, commandKey: key(), choice: choice([{ accountId: wrong, placement: 'feed' }], at),
      }, { now: w.clock.now() })
      expect(ours.ok, wrong).toBe(false)
      if (!ours.ok) expect(ours.error).toBe('An account picked is not one of this brand’s own pages.')
    }
    expect([...w.db.posts.values()]).toHaveLength(0)

    // The customer's sheet never lists our pages either.
    const sheet = await openSheet(w.repo, APPROVER, KERALA.msg, { now: w.clock.now() })
    expect(sheet.ok && sheet.data.ownPages).toBe(false)
    expect(sheet.ok && sheet.data.accounts.map(a => a.id).sort()).toEqual([KERALA.fb, KERALA.ig])
  })

  it('a page handed to a customer after scheduling is not posted to', async () => {
    const w = ownWorld()
    withInHouseClient(w)
    const at = new Date(w.clock.now().getTime() + 3_600_000).toISOString()
    const saved = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: MSG.inHouse, approvalAt: APPROVED_AT, commandKey: key(), choice: choice([{ accountId: BRAND.ig, placement: 'feed' }], at),
    }, { now: w.clock.now() })
    expect(saved.ok).toBe(true)
    Object.assign(w.db.accounts.get(BRAND.ig)!, { owner_type: 'client', client_id: UAE.clientId, brand_id: null })
    w.clock.advance(3_660_000)
    for (let i = 0; i < 4; i++) { await w.tick(); w.clock.advance(30_000) }
    const row = [...w.db.posts.values()][0]
    expect(row.status).toBe('failed')
    expect(w.meta.published).toHaveLength(0)
  })

  it('reads the scope from the same links when saving as when opening', async () => {
    const w = ownWorld()
    withInHouseClient(w)
    const ctx = (await w.repo.messageContext(MSG.inHouse))!
    expect(await scopeFor(w.repo, ctx)).toEqual({ kind: 'ok', via: 'in_house_client', scope: { kind: 'brand', brandId: BRAND.id, clientId: BRAND.client } })
    const kerala = (await w.repo.messageContext(KERALA.msg))!
    expect(await scopeFor(w.repo, kerala)).toEqual({ kind: 'ok', via: 'client', scope: { kind: 'client', clientId: KERALA.clientId } })
  })
})
