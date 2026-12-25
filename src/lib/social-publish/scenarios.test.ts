/**
 * End-to-end scenarios on synthetic data: fake clock, in-memory database,
 * and a fake Meta that records every call. Passing here proves the logic and
 * the adapter call sequences; it does NOT prove a live scheduler, Meta app
 * review or a real post (see docs/social-publish.md).
 */

import { describe, it, expect } from 'vitest'
import { openSheet, saveBatch, cancelDelivery, retryDelivery, markPostedManually, summarizeGroup } from './service'
import { zonedToUtc } from './time'
import { generateCopy, type GeneratedCopy } from './caption'
import { APPROVED_AT, APPROVER, KERALA, PREPARER, REVIEWER, UAE, key, world } from './testing/fixtures'

const TODAY_730_IST = zonedToUtc('2026-12-25', '19:30', 'Asia/Kolkata').toISOString()
const TODAY_730_GST = zonedToUtc('2026-12-25', '19:30', 'Asia/Dubai').toISOString()

describe('1. Kerala supermarket: approved Malayalam poster → IG feed + FB page at 7:30 PM IST', () => {
  it('opens prefilled, schedules two deliveries due 14:00 UTC and publishes only at that time', async () => {
    const w = world()
    const sheet = await openSheet(w.repo, APPROVER, KERALA.msg, { now: w.clock.now(), flags: w.flags })
    expect(sheet.ok).toBe(true)
    if (!sheet.ok) return
    expect(sheet.data.client).toEqual({ id: KERALA.clientId, name: KERALA.name })
    expect(sheet.data.selectedAccountIds.sort()).toEqual([KERALA.fb, KERALA.ig].sort())
    expect(sheet.data.suggestedPlacement).toBe('feed')
    expect(sheet.data.timezone).toBe('Asia/Kolkata')
    expect(sheet.data.times[0]).toMatchObject({ key: 'planned', at: '2026-12-25T14:00:00.000Z' })
    expect(sheet.data.media[0].compressed).toBe(false) // the kept original is used

    // Approval alone queued nothing.
    expect(w.db.posts.size).toBe(0)

    const caption = 'ഓണം ഓഫർ! വെളിച്ചെണ്ണ 1 ലിറ്റർ ₹189 മാത്രം. 26 Dec വരെ.'
    const res = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: KERALA.msg, approvalAt: sheet.data.approvalAt, commandKey: key(),
      choice: { targets: [{ accountId: KERALA.ig, placement: 'feed' }, { accountId: KERALA.fb, placement: 'feed' }], at: sheet.data.times[0].at, timezone: 'Asia/Kolkata', caption, hashtags: 'കൊണ്ടോട്ടി #PachakkariFresh #ഓണം' },
    }, { now: w.clock.now(), flags: w.flags })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.plan.actionLabel).toBe('Schedule 2 posts')
    expect(res.data.plan.whenLabel).toBe('Today 7:30 PM IST')
    const rows = [...w.db.posts.values()]
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map(r => r.group_id)).size).toBe(1)
    expect(rows.every(r => r.scheduled_at === '2026-12-25T14:00:00.000Z' && r.timezone === 'Asia/Kolkata')).toBe(true)
    expect(rows.every(r => r.caption === caption)).toBe(true)
    // Plan link on the group, not on each delivery (the queue reads one row per item).
    const g = w.db.groups.get(res.data.groupId)!
    expect(g.calendar_item_id).toBe('item-kerala')
    expect(rows.every(r => !('calendar_item_id' in r) || r.calendar_item_id == null)).toBe(true)
    // The private original, never a public chat URL.
    expect(rows[0].media_refs![0].storagePath).toBe(`${KERALA.conv}/poster-original.jpg`)

    // 13:59 UTC: nothing goes early.
    w.clock.set('2026-12-25T13:59:30.000Z')
    expect((await w.tick()).claimed).toBe(0)
    expect(w.meta.calls).toHaveLength(0)

    // 14:00: due. FB photo goes now; IG container is processing.
    w.clock.set('2026-12-25T14:00:05.000Z')
    const t1 = await w.tick()
    expect(t1.claimed).toBe(2)
    w.clock.advance(60_000)
    await w.tick()
    const posts = [...w.db.posts.values()]
    expect(posts.every(p => p.status === 'published')).toBe(true)
    expect(w.meta.published.map(p => p.kind).sort()).toEqual(['fb_photo', 'ig'])
    // Hashtags appended once, Malayalam tag normalised with #.
    expect(w.meta.published.find(p => p.kind === 'ig')!.caption).toBe(`${caption}\n\n#കൊണ്ടോട്ടി #PachakkariFresh #ഓണം`)
    // One upload per destination, signed for 6 h, from the private store.
    expect(w.signer.signed.every(s => s.seconds === 6 * 3600)).toBe(true)
    expect(w.signer.signed).toHaveLength(3) // FB once, IG once + once more when publishing the container
    expect(w.meta.calls.filter(c => c.path.endsWith('/media') && c.method === 'POST')).toHaveLength(1)
    // Dispatch delay: claimed in the due minute.
    expect(Date.parse(String(posts[0].dispatch_started_at)) - Date.parse('2026-12-25T14:00:00Z')).toBeLessThan(60_000)
  })
})

describe('2. UAE perfume: 9:16 video Reel at 7:30 PM Asia/Dubai', () => {
  it('is due 15:30 UTC and uses the Reel flows on both platforms with the large R2 file', async () => {
    const w = world()
    const sheet = await openSheet(w.repo, APPROVER, UAE.msg, { now: w.clock.now(), flags: w.flags })
    if (!sheet.ok) throw new Error(sheet.error)
    expect(sheet.data.timezone).toBe('Asia/Dubai')
    expect(sheet.data.suggestedPlacement).toBe('reel')
    expect(sheet.data.placements[UAE.fb].find(p => p.placement === 'reel')!.ok).toBe(true)
    const tonight = sheet.data.times.find(t => t.key === 'tonight')!
    expect(tonight.at).toBe('2026-12-25T15:30:00.000Z')
    expect(tonight.display).toBe('Today 7:30 PM GST')

    const res = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: UAE.msg, approvalAt: APPROVED_AT, commandKey: key(),
      choice: { targets: [{ accountId: UAE.ig, placement: 'reel' }, { accountId: UAE.fb, placement: 'reel' }], at: TODAY_730_GST, timezone: 'Asia/Dubai', caption: 'Royal Oud, now AED 349. Book a private scent session in Al Barsha.', hashtags: '#OudHaven #DubaiPerfume' },
    }, { now: w.clock.now(), flags: w.flags })
    if (!res.ok) throw new Error(res.error)
    expect(res.data.plan.actionLabel).toBe('Schedule 2 posts')

    w.clock.set('2026-12-25T15:30:10.000Z')
    await w.tick()
    w.clock.advance(60_000)
    await w.tick()
    expect([...w.db.posts.values()].every(p => p.status === 'published')).toBe(true)
    // Instagram: REELS container, FB: video_reels start → rupload → finish(PUBLISHED). Never /videos.
    const igContainer = w.meta.calls.find(c => c.path === `ext-${UAE.ig}/media`)!
    expect(igContainer.body).toMatchObject({ media_type: 'REELS', share_to_feed: true })
    const fbCalls = w.meta.calls.filter(c => c.path.startsWith(`ext-${UAE.fb}/`))
    expect(fbCalls.map(c => `${c.path.split('/')[1]}:${c.body?.upload_phase ?? ''}`)).toEqual(['video_reels:start', 'video_reels:finish'])
    expect(fbCalls[1].body).toMatchObject({ video_state: 'PUBLISHED' })
    expect(w.meta.calls.some(c => c.path.endsWith('/videos'))).toBe(false)
    expect(w.meta.rupload).toHaveLength(1)
    expect(w.meta.rupload[0].fileUrl).toContain(encodeURIComponent('r2:conv-uae/royal-oud-reel.mp4'))
  })

  it('generates copy from this client’s facts only: no Malayalam, no Kerala phone, no rupees', async () => {
    const leaky: GeneratedCopy = {
      language: 'English',
      instagram: { caption: 'Royal Oud AED 349 at Oud Haven. Call +91 98460 11223 or +971 50 123 4567. Also ₹189 oil!', hashtags: '#OudHaven #Dubai #OudHaven' },
      facebook: { caption: 'Visit www.pachakkari.example for offers. Royal Oud 100 ml AED 349.' },
      altText: 'Bottle of Royal Oud perfume', firstComment: '', warnings: [],
    }
    const out = await generateCopy({ provider: async () => leaky, cache: { get: async () => null, set: async () => undefined } }, {
      facts: { clientId: UAE.clientId, card: UAE.card }, sourceVersion: APPROVED_AT, placements: ['reel'], mode: 'generate',
    })
    expect(out.copy.instagram.caption).toContain('AED 349')
    expect(out.copy.instagram.caption).toContain('+971 50 123 4567')
    expect(out.copy.instagram.caption).not.toContain('98460')
    expect(out.copy.instagram.caption).not.toContain('₹189')
    expect(out.copy.facebook.caption).not.toContain('pachakkari')
    expect(out.copy.instagram.hashtags).toBe('#OudHaven #Dubai')
    expect(out.copy.warnings.join(' ')).toMatch(/Removed details/)
    expect(/[\u0D00-\u0D7F]/.test(out.copy.instagram.caption)).toBe(false)
  })
})

describe('3. Stories: automatic where supported, manual reminder only where not', () => {
  it('IG image Story goes automatically; FB Page Story becomes Manual posting required at the time', async () => {
    const w = world()
    const res = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(),
      choice: { targets: [{ accountId: KERALA.ig, placement: 'story' }, { accountId: KERALA.fb, placement: 'story' }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'Swipe up!', hashtags: '' },
    }, { now: w.clock.now(), flags: w.flags })
    if (!res.ok) throw new Error(res.error)
    expect(res.data.plan.actionLabel).toBe('Schedule 1 Story + 1 manual')
    const rows = [...w.db.posts.values()]
    // A Story does not publish caption text through the API: nothing promised.
    expect(rows.every(r => r.hashtags === null)).toBe(true)
    w.clock.set('2026-12-25T14:00:05.000Z')
    await w.tick(); w.clock.advance(60_000); await w.tick()
    const ig = rows.find(r => r.account_id === KERALA.ig)!
    const fb = rows.find(r => r.account_id === KERALA.fb)!
    expect(w.db.posts.get(ig.id)!.status).toBe('published')
    expect(w.db.posts.get(fb.id)!.status).toBe('manual_required')
    expect(w.db.notices.filter(n => n.outcome === 'manual')).toHaveLength(1)
    const igCall = w.meta.calls.find(c => c.path === `ext-${KERALA.ig}/media`)!
    expect(igCall.body).toEqual({ media_type: 'STORIES', image_url: expect.any(String) })
    expect(w.meta.calls.some(c => c.path.includes('photo_stories'))).toBe(false)
    // Marked posted only when a person confirms it.
    expect((await markPostedManually(w.repo, APPROVER, fb.id, w.clock.now())).ok).toBe(true)
    expect(w.db.posts.get(fb.id)!.status).toBe('published')
  })

  it('FB Page Stories use photo_stories when switched on after a test-account check', async () => {
    const w = world()
    const flags = { facebookPageStories: true }
    const res = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(),
      choice: { targets: [{ accountId: KERALA.fb, placement: 'story' }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: '', hashtags: '' },
    }, { now: w.clock.now(), flags })
    if (!res.ok) throw new Error(res.error)
    w.clock.set('2026-12-25T14:00:05.000Z')
    const { runDispatch } = await import('./dispatch')
    await runDispatch({ store: w.store, adapter: w.adapter, signer: w.signer, now: w.clock.now, owner: 'x', flags })
    expect(w.meta.calls.map(c => c.path.split('/')[1])).toEqual(['photos', 'photo_stories'])
    expect(w.meta.calls[0].body).toMatchObject({ published: false })
  })
})

describe('4. Carousel', () => {
  function withThree(w: ReturnType<typeof world>) {
    const ctx = w.db.contexts.get(KERALA.msg)!
    ctx.attachments = ['a', 'b', 'c'].map((s, i) => ({ id: `att-${s}`, message_id: KERALA.msg, storage_path: `${KERALA.conv}/${s}.jpg`, original_storage_path: `${KERALA.conv}/${s}-orig.jpg`, file_name: `${s}.jpg`, mime_type: 'image/jpeg', size_bytes: 500_000 + i, width: 1080, height: 1080 }))
  }
  it('keeps the approved order, uploads each item once and posts one carousel per platform', async () => {
    const w = world()
    withThree(w)
    const res = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(),
      choice: { targets: [{ accountId: KERALA.ig, placement: 'carousel' }, { accountId: KERALA.fb, placement: 'carousel' }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'This week’s offers', hashtags: '#Kondotty' },
    }, { now: w.clock.now(), flags: w.flags })
    if (!res.ok) throw new Error(res.error)
    w.clock.set('2026-12-25T14:00:05.000Z')
    for (let i = 0; i < 8; i++) { await w.tick(); w.clock.advance(60_000) }
    expect([...w.db.posts.values()].every(p => p.status === 'published')).toBe(true)
    const children = w.meta.calls.filter(c => c.path === `ext-${KERALA.ig}/media` && c.body?.is_carousel_item)
    expect(children.map(c => String(c.body!.image_url))).toEqual(['a', 'b', 'c'].map(s => expect.stringContaining(`${s}-orig.jpg`)))
    expect(children).toHaveLength(3)
    const fbPhotos = w.meta.calls.filter(c => c.path === `ext-${KERALA.fb}/photos`)
    expect(fbPhotos).toHaveLength(3)
    expect(w.meta.published.filter(p => p.kind === 'fb_multi')).toHaveLength(1)
  })

  it('fails safely when one approved item is no longer available, and posts nothing partial', async () => {
    const w = world()
    withThree(w)
    const res = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(),
      choice: { targets: [{ accountId: KERALA.ig, placement: 'carousel' }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'Offers', hashtags: '' },
    }, { now: w.clock.now(), flags: w.flags })
    if (!res.ok) throw new Error(res.error)
    const { runDispatch } = await import('./dispatch')
    const { memorySigner } = await import('./testing/memory')
    w.clock.set('2026-12-25T14:00:05.000Z')
    await runDispatch({ store: w.store, adapter: w.adapter, signer: memorySigner(new Set(['att-b'])), now: w.clock.now, owner: 'x', flags: w.flags })
    const p = [...w.db.posts.values()][0]
    expect(p.status).toBe('failed')
    expect(String(p.publish_error)).toMatch(/no longer available/)
    expect(w.meta.calls).toHaveLength(0)
  })

  it('refuses a Facebook carousel that would silently drop a video', async () => {
    const w = world()
    const ctx = w.db.contexts.get(KERALA.msg)!
    ctx.attachments = [ctx.attachments[0], { id: 'att-v', message_id: KERALA.msg, storage_path: 'x.mp4', file_name: 'x.mp4', mime_type: 'video/mp4', size_bytes: 10, width: 1080, height: 1920 }]
    const res = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(),
      choice: { targets: [{ accountId: KERALA.fb, placement: 'carousel' }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'x', hashtags: '' },
    }, { now: w.clock.now(), flags: w.flags })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/pictures only/)
  })
})

describe('5. Drafts and permissions', () => {
  const choice = { targets: [{ accountId: KERALA.ig, placement: 'feed' as const }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'Fresh offer', hashtags: '#Kondotty' }

  it('a reviewer without social rights cannot open or schedule; a preparer cannot schedule but can send for approval; the approver confirms', async () => {
    const w = world()
    expect((await openSheet(w.repo, REVIEWER, KERALA.msg, { now: w.clock.now() })).ok).toBe(false)
    const denied = await saveBatch(w.repo, PREPARER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice }, { now: w.clock.now(), flags: w.flags })
    expect(denied.ok).toBe(false)
    const sent = await saveBatch(w.repo, PREPARER, 'approval', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice }, { now: w.clock.now(), flags: w.flags })
    if (!sent.ok) throw new Error(sent.error)
    expect([...w.db.posts.values()][0].status).toBe('awaiting_approval')
    // Nothing is due while it waits for approval.
    w.clock.set('2026-12-25T14:00:05.000Z')
    expect((await w.tick()).claimed).toBe(0)
    w.clock.set('2026-12-25T09:05:00.000Z')

    const sheet = await openSheet(w.repo, APPROVER, KERALA.msg, { now: w.clock.now(), flags: w.flags })
    if (!sheet.ok) throw new Error(sheet.error)
    expect(sheet.data.openGroup?.status).toBe('awaiting_approval')
    expect(sheet.data.copy).toMatchObject({ caption: 'Fresh offer', source: 'group' })
    const ok = await saveBatch(w.repo, APPROVER, 'schedule', {
      messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), groupId: sheet.data.openGroup!.id, groupUpdatedAt: sheet.data.openGroup!.updatedAt, choice,
    }, { now: w.clock.now(), flags: w.flags })
    if (!ok.ok) throw new Error(ok.error)
    const live = [...w.db.posts.values()].filter(p => p.status !== 'cancelled')
    expect(live).toHaveLength(1)
    expect(live[0].status).toBe('scheduled')
    expect(w.db.groups.size).toBe(1)
  })

  it('refuses unapproved, stale, unlinked, disabled and wrong-client destinations', async () => {
    const w = world()
    const save = (over: Partial<Parameters<typeof saveBatch>[3]> = {}) => saveBatch(w.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice, ...over }, { now: w.clock.now(), flags: w.flags })
    // Stale sheet: approval changed while open.
    expect((await save({ approvalAt: '2026-12-24T08:00:00.000Z' })).ok).toBe(false)
    // Another client's account (a second branch with a similar name).
    w.db.accounts.set('acc-other-branch', { id: 'acc-other-branch', client_id: 'cl-other', platform: 'instagram', name: 'Pachakkari Fresh Mart', username: 'pachakkari.fresh2', status: 'connected', publishing_enabled: true, owner_type: 'client', external_id: 'x', token: 't' })
    const wrong = await save({ choice: { ...choice, targets: [{ accountId: 'acc-other-branch', placement: 'feed' }] } })
    expect(wrong.ok).toBe(false)
    // Publishing disabled.
    w.db.accounts.get(KERALA.ig)!.publishing_enabled = false
    const off = await save()
    expect(off.ok).toBe(false)
    if (!off.ok) expect(off.error).toMatch(/switched off/)
    w.db.accounts.get(KERALA.ig)!.publishing_enabled = true
    // Client conflict: room says one client, linked task says another.
    w.db.contexts.get(KERALA.msg)!.workClientId = UAE.clientId
    const conflict = await save()
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) expect(conflict.code).toBe('client_conflict')
    // Unlinked general chat: needs an explicit pick from the allowed list.
    const ctx = w.db.contexts.get(KERALA.msg)!
    Object.assign(ctx, { workClientId: null, roomTaskClientId: null, planItem: null, conversation: { ...ctx.conversation, client_id: null, task_id: null, plan_item_id: null } })
    const none = await save()
    expect(none.ok).toBe(false)
    if (!none.ok) expect(none.code).toBe('needs_client')
    const picked = await save({ pickedClientId: KERALA.clientId, pickableClientIds: [KERALA.clientId] })
    expect(picked.ok).toBe(true)
  })

  it('two staff pressing Schedule at once create one schedule; a retried click replays', async () => {
    const w = world()
    const k = key()
    const [a, b] = await Promise.all([
      saveBatch(w.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: k, choice }, { now: w.clock.now(), flags: w.flags }),
      saveBatch(w.repo, { ...APPROVER, employeeId: 'emp-approver-2' }, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice }, { now: w.clock.now(), flags: w.flags }).catch(e => ({ ok: false as const, error: String(e) })),
    ])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    const again = await saveBatch(w.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: k, choice }, { now: w.clock.now(), flags: w.flags })
    if (a.ok) { expect(again.ok && again.data.replay).toBe(true) }
    expect([...w.db.posts.values()].filter(p => p.status === 'scheduled')).toHaveLength(1)
  })
})

describe('6. Revision race', () => {
  it('version A withdrawn, B approved: A never publishes and B needs its own confirmation', async () => {
    const w = world()
    const choice = { targets: [{ accountId: KERALA.ig, placement: 'feed' as const }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'Version A', hashtags: '' }
    const a = await saveBatch(w.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice }, { now: w.clock.now(), flags: w.flags })
    if (!a.ok) throw new Error(a.error)
    w.db.setDecision(KERALA.msg, null) // undo approval
    w.db.setDecision(KERALA.msg, { status: 'approved', at: '2026-12-25T10:00:00.000Z', byId: APPROVER.employeeId }) // B approved
    w.clock.set('2026-12-25T14:00:05.000Z')
    await w.tick()
    expect(w.meta.calls).toHaveLength(0)
    const row = w.db.posts.get(a.data.deliveryIds[0])!
    expect(row.status).toBe('needs_review')

    // Even if the trigger had missed it, the dispatcher's own recheck stops it.
    const w2 = world()
    const a2 = await saveBatch(w2.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice }, { now: w2.clock.now(), flags: w2.flags })
    if (!a2.ok) throw new Error(a2.error)
    w2.db.messages.get(KERALA.msg)!.metadata = { decision: { status: 'approved', at: '2026-12-25T10:00:00.000Z', byId: 'x' } }
    w2.clock.set('2026-12-25T14:00:05.000Z')
    await w2.tick()
    expect(w2.meta.calls).toHaveLength(0)
    expect(w2.db.posts.get(a2.data.deliveryIds[0])!.status).toBe('needs_review')

    // B: a fresh sheet, no open schedule carried over.
    w.clock.set('2026-12-25T10:05:00.000Z')
    const sheet = await openSheet(w.repo, APPROVER, KERALA.msg, { now: w.clock.now(), flags: w.flags })
    if (!sheet.ok) throw new Error(sheet.error)
    expect(sheet.data.openGroup).toBeNull()
  })

  it('cancel and reschedule; a stale second editor gets a conflict', async () => {
    const w = world()
    const choice = { targets: [{ accountId: KERALA.ig, placement: 'feed' as const }, { accountId: KERALA.fb, placement: 'feed' as const }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'Offer', hashtags: '' }
    const s = await saveBatch(w.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice }, { now: w.clock.now(), flags: w.flags })
    if (!s.ok) throw new Error(s.error)
    const sheet = await openSheet(w.repo, APPROVER, KERALA.msg, { now: w.clock.now(), flags: w.flags })
    if (!sheet.ok) throw new Error(sheet.error)
    const later = zonedToUtc('2026-12-26', '10:00', 'Asia/Kolkata').toISOString()
    const r1 = await saveBatch(w.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), groupId: sheet.data.openGroup!.id, groupUpdatedAt: sheet.data.openGroup!.updatedAt, choice: { ...choice, at: later } }, { now: w.clock.now(), flags: w.flags })
    expect(r1.ok).toBe(true)
    const r2 = await saveBatch(w.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), groupId: sheet.data.openGroup!.id, groupUpdatedAt: sheet.data.openGroup!.updatedAt, choice }, { now: w.clock.now(), flags: w.flags })
    expect(r2.ok).toBe(false)
    // Old 7:30 PM rows never publish; the new ones go at 10:00 tomorrow.
    w.clock.set('2026-12-25T14:00:05.000Z')
    expect((await w.tick()).claimed).toBe(0)
    const live = [...w.db.posts.values()].filter(p => p.status === 'scheduled')
    expect(live.every(p => p.scheduled_at === later)).toBe(true)
    expect((await cancelDelivery(w.repo, APPROVER, live[0].id)).ok).toBe(true)
    w.clock.set(later); w.clock.advance(5000)
    await w.tick(); w.clock.advance(60_000); await w.tick()
    expect(w.meta.published).toHaveLength(1)
  })
})

describe('7. Failure recovery', () => {
  async function scheduled(w: ReturnType<typeof world>, targets: { accountId: string; placement: 'feed' }[], firstComment?: string) {
    const r = await saveBatch(w.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice: { targets, at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'Offer today', hashtags: '#Kondotty', firstComment } }, { now: w.clock.now(), flags: w.flags })
    if (!r.ok) throw new Error(r.error)
    w.clock.set('2026-12-25T14:00:05.000Z')
    return r.data
  }

  it('timeout after Meta accepted: reconciles to published, never posts twice', async () => {
    const w = world()
    await scheduled(w, [{ accountId: KERALA.ig, placement: 'feed' }])
    await w.tick()                        // container created, processing
    w.clock.advance(60_000)
    w.meta.dropNextPublishResponse = true
    await w.tick()                        // media_publish accepted, response lost
    const p = [...w.db.posts.values()][0]
    expect(p.status).toBe('publishing')
    expect(p.dispatch_stage).toBe('checking')
    w.clock.advance(120_000)
    await w.tick()
    expect(w.db.posts.get(p.id)!.status).toBe('published')
    expect(w.meta.published).toHaveLength(1)
    expect(w.meta.calls.filter(c => c.path.endsWith('media_publish'))).toHaveLength(1)
  })

  it('worker crash mid-flight and a duplicate trigger do not double-post', async () => {
    const w = world()
    await scheduled(w, [{ accountId: KERALA.ig, placement: 'feed' }])
    // Two workers fire in the same second: only one claims.
    const [a, b] = await Promise.all([w.tick('worker-a'), w.tick('worker-b')])
    expect(a.claimed + b.claimed).toBe(1)
    // Simulate a crash after "submitting" was saved: lease left behind.
    const p = [...w.db.posts.values()][0]
    w.clock.advance(60_000)
    p.status = 'publishing'; p.dispatch_stage = 'submitting'; p.lease_owner = 'dead'; p.lease_until = w.clock.now().toISOString()
    // Meta did publish it before the crash.
    const cid = p.provider_ids!.container_id!
    w.meta.containers.get(cid)!.status = 'FINISHED'
    await w.meta.graph(`ext-${KERALA.ig}/media_publish`, { method: 'POST', body: { creation_id: cid } })
    w.clock.advance(1000)
    await w.tick()
    expect(w.db.posts.get(p.id)!.status).toBe('published')
    expect(w.meta.published).toHaveLength(1)
  })

  it('first provider success + database write failure: next run records it, no repost', async () => {
    const w = world()
    await scheduled(w, [{ accountId: KERALA.fb, placement: 'feed' }])
    // The FB photo call succeeds; then every DB write fails (finish lost).
    const p0 = [...w.db.posts.values()][0]
    const store = w.store
    const origUpdate = store.update
    let afterSubmit = false
    store.update = async (id, owner, patch) => {
      if (patch.dispatch_stage === 'submitting') { afterSubmit = true; return origUpdate(id, owner, patch) }
      if (afterSubmit) throw new Error('db down')
      return origUpdate(id, owner, patch)
    }
    await w.tick().catch(() => undefined)
    store.update = origUpdate
    expect(w.meta.published).toHaveLength(1)
    const p = w.db.posts.get(p0.id)!
    expect(p.dispatch_stage).toBe('submitting')
    w.clock.advance(LEASE_MS + 1000)
    await w.tick()
    expect(w.db.posts.get(p0.id)!.status).toBe('published')
    expect(w.meta.published).toHaveLength(1)
  })

  it('partial batch: token expired on one account; retry touches only the failed one; failed comment keeps the post', async () => {
    const w = world()
    await scheduled(w, [{ accountId: KERALA.fb, placement: 'feed' }, { accountId: KERALA.ig, placement: 'feed' }], 'Shop link in bio')
    w.meta.failCommentWith = new Error('comment failed')
    // FB is processed first (same time; order by insertion) → expire its token.
    w.meta.expireToken = true
    await w.tick(); w.clock.advance(60_000); await w.tick()
    const rows = [...w.db.posts.values()]
    const fb = rows.find(r => r.account_id === KERALA.fb)!
    const ig = rows.find(r => r.account_id === KERALA.ig)!
    expect(w.db.posts.get(fb.id)!.status).toBe('failed')
    expect(w.db.accounts.get(KERALA.fb)!.status).toBe('needs_reauth')
    expect(w.db.posts.get(ig.id)!.status).toBe('published')
    expect(w.db.posts.get(ig.id)!.comment_status).toBe('failed')
    const g = summarizeGroup(w.db.groups.values().next().value!, await w.repo.deliveries([fb.group_id!]), id => w.db.accounts.get(id!)!.platform)
    expect(g.state).toBe('partly_published')
    // Reconnect, retry only FB.
    w.db.accounts.get(KERALA.fb)!.status = 'connected'
    expect((await retryDelivery(w.repo, APPROVER, ig.id, w.clock.now())).ok).toBe(false)
    expect((await retryDelivery(w.repo, APPROVER, fb.id, w.clock.now())).ok).toBe(true)
    await w.tick()
    expect(w.db.posts.get(fb.id)!.status).toBe('published')
    expect(w.meta.published.filter(p => p.kind === 'ig')).toHaveLength(1)
  })

  it('unconfirmed outcome ends in Needs review, and retry asks for confirmation first', async () => {
    const w = world()
    await scheduled(w, [{ accountId: KERALA.fb, placement: 'feed' }])
    w.meta.dropNextPublishResponse = true
    // Reconcile cannot find it (caption differs on the page) → stays unknown.
    const orig = w.meta.graph
    w.meta.graph = (async (path: string, o: never) => path.endsWith('published_posts') ? { data: [] } : orig(path, o)) as never
    const { createMetaAdapter } = await import('./meta-adapter')
    const { runDispatch } = await import('./dispatch')
    const adapter = createMetaAdapter({ graph: w.meta.graph as never, fetchImpl: w.meta.fetchImpl })
    for (let i = 0; i < 8; i++) { await runDispatch({ store: w.store, adapter, signer: w.signer, now: w.clock.now, owner: `w${i}`, flags: w.flags }); w.clock.advance(10 * 60_000) }
    const p = [...w.db.posts.values()][0]
    expect(p.status).toBe('needs_review')
    expect(p.needs_review_reason).toBe('unconfirmed')
    expect(w.meta.published).toHaveLength(1)
    expect((await retryDelivery(w.repo, APPROVER, p.id, w.clock.now())).ok).toBe(false)
    expect((await retryDelivery(w.repo, APPROVER, p.id, w.clock.now(), { confirmedNotLive: true })).ok).toBe(true)
  })

  it('slow video does not block other accounts; expired offer is not posted', async () => {
    const w = world()
    w.meta.processingPolls = 5
    const reel = await saveBatch(w.repo, APPROVER, 'schedule', { messageId: UAE.msg, approvalAt: APPROVED_AT, commandKey: key(), choice: { targets: [{ accountId: UAE.ig, placement: 'reel' }], at: TODAY_730_IST, timezone: 'Asia/Dubai', caption: 'Royal Oud AED 349', hashtags: '' } }, { now: w.clock.now(), flags: w.flags })
    if (!reel.ok) throw new Error(reel.error)
    await scheduled(w, [{ accountId: KERALA.fb, placement: 'feed' }])
    await w.tick()
    expect(w.meta.published.filter(p => p.kind === 'fb_photo')).toHaveLength(1)
    const r = w.db.posts.get(reel.data.deliveryIds[0])!
    expect(r.status).toBe('publishing')
    expect(r.lease_owner).toBeNull()
    for (let i = 0; i < 6; i++) { w.clock.advance(60_000); await w.tick() }
    expect(w.db.posts.get(r.id)!.status).toBe('published')

    // Expired: the offer ended 26 Dec; force a row due on 27 Dec.
    const w2 = world()
    const s = await saveBatch(w2.repo, APPROVER, 'schedule', { messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(), choice: { targets: [{ accountId: KERALA.fb, placement: 'feed' }], at: TODAY_730_IST, timezone: 'Asia/Kolkata', caption: 'Offer', hashtags: '' } }, { now: w2.clock.now(), flags: w2.flags })
    if (!s.ok) throw new Error(s.error)
    w2.clock.set('2026-12-27T05:00:00.000Z')
    await w2.tick()
    expect(w2.db.posts.get(s.data.deliveryIds[0])!.status).toBe('needs_review')
    expect(w2.meta.calls).toHaveLength(0)
  })

  it('invalid media from Meta fails that destination without retrying forever', async () => {
    const w = world()
    await scheduled(w, [{ accountId: KERALA.ig, placement: 'feed' }])
    await w.tick()
    const p = [...w.db.posts.values()][0]
    w.meta.containers.get(p.provider_ids!.container_id!)!.status = 'ERROR'
    w.clock.advance(60_000)
    await w.tick()
    expect(w.db.posts.get(p.id)!.status).toBe('failed')
    expect(w.meta.published).toHaveLength(0)
  })
})

const LEASE_MS = 270_000

describe('8. Scheduler', () => {
  it('drains a backlog larger than one batch, fairly, with a heartbeat each run', async () => {
    const w = world()
    // 30 due rows across two accounts (beyond the old 25-row limit).
    for (let i = 0; i < 30; i++) {
      const id = `bulk-${i}`
      w.db.posts.set(id, {
        id, group_id: null, client_id: KERALA.clientId, account_id: i % 2 ? KERALA.fb : KERALA.ig, content_type: 'image', status: 'scheduled',
        scheduled_at: '2026-12-25T08:00:00.000Z', caption: `Post ${i}`, hashtags: null, first_comment: null, share_to_feed: true,
        media: [{ url: `https://public.test/${i}.jpg`, type: 'image' }], media_refs: null, source_message_id: null, source_approval_at: null,
        dispatch_stage: null, provider_ids: null, publish_attempts: 0, lease_owner: null, lease_until: null, version: 0, external_media_id: null,
      } as never)
    }
    w.meta.processingPolls = 0
    let runs = 0
    while ([...w.db.posts.values()].some(p => p.status !== 'published') && runs < 40) { await w.tick(); w.clock.advance(60_000); runs++ }
    expect([...w.db.posts.values()].every(p => p.status === 'published')).toBe(true)
    expect(w.meta.published).toHaveLength(30)
    expect(w.db.heartbeats.length).toBe(runs)
    expect(w.db.heartbeats.every(h => h.ok)).toBe(true)
  })

  it('a missed heartbeat is visible from the last run time', async () => {
    const { schedulerHealth } = await import('./health')
    expect(schedulerHealth(null, new Date('2026-12-25T10:00:00Z')).state).toBe('off')
    expect(schedulerHealth({ last_run_at: '2026-12-25T09:59:20Z', last_ok_at: '2026-12-25T09:59:20Z', last_summary: { backlogAgeS: 0 } }, new Date('2026-12-25T10:00:00Z')).state).toBe('healthy')
    expect(schedulerHealth({ last_run_at: '2026-12-25T09:40:00Z', last_ok_at: '2026-12-25T09:40:00Z', last_summary: {} }, new Date('2026-12-25T10:00:00Z')).state).toBe('stale')
  })
})
