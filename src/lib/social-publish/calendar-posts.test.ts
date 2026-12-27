import { describe, expect, it } from 'vitest'
import { KERALA, world } from './testing/fixtures'
import type { DeliveryRow } from './types'

/**
 * Posts scheduled on the Social calendar (not from chat) are plain
 * social_posts rows: no group, no chat message, public file links. Once the
 * dispatcher's database function exists, the daily job hands these to the
 * dispatcher too, so every kind the calendar can schedule has to go out the
 * way it did before.
 */

const OWN_FB = 'acc-own-fb'
const OWN_IG = 'acc-own-ig'

function calendarWorld() {
  const w = world()
  // One of the agency's own pages: no client.
  w.db.accounts.set(OWN_FB, { id: OWN_FB, client_id: null, platform: 'facebook_page', name: 'Kite House Studio', username: null, status: 'connected', publishing_enabled: true, owner_type: 'cirqle', external_id: `ext-${OWN_FB}`, token: 'test-token' } as never)
  w.db.accounts.set(OWN_IG, { id: OWN_IG, client_id: null, platform: 'instagram', name: 'Kite House Studio', username: 'kitehouse.studio', status: 'connected', publishing_enabled: true, owner_type: 'cirqle', external_id: `ext-${OWN_IG}`, token: 'test-token' } as never)
  w.meta.processingPolls = 0
  let n = 0
  const add = (over: Partial<DeliveryRow>): DeliveryRow => {
    const row = {
      id: `cal-${++n}`, group_id: null, client_id: KERALA.clientId, account_id: KERALA.fb, content_type: 'image', status: 'scheduled',
      scheduled_at: '2026-12-25T08:00:00.000Z', caption: 'Fresh stock today', hashtags: null, first_comment: null, share_to_feed: true,
      link_url: null, media: [], media_refs: null, source_message_id: null, source_approval_at: null,
      dispatch_stage: null, provider_ids: null, publish_attempts: 0, lease_owner: null, lease_until: null, version: 0, external_media_id: null,
      ...over,
    } as DeliveryRow
    w.db.posts.set(row.id, row as never)
    return row
  }
  const settle = async () => { for (let i = 0; i < 8; i++) { await w.tick(); w.clock.advance(60_000) } }
  const post = (id: string) => w.db.posts.get(id)!
  const sent = (edge: string) => w.meta.calls.filter(c => c.method === 'POST' && c.path.endsWith(`/${edge}`))
  return { ...w, add, settle, post, sent }
}

describe('posts scheduled on the Social calendar, once the dispatcher sends them', () => {
  it('a Facebook text post goes out as text', async () => {
    const w = calendarWorld()
    const p = w.add({ content_type: 'text', caption: 'We are closed this Friday.', hashtags: '#holiday' })
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.post(p.id).publish_error ?? null).toBeNull()
    const feed = w.sent('feed')
    expect(feed).toHaveLength(1)
    expect(feed[0].body).toEqual({ message: 'We are closed this Friday.\n\n#holiday' })
    expect(w.meta.published).toHaveLength(1)
    expect(w.post(p.id).external_media_id).toBe(w.meta.published[0].id)
  })

  it('the hashtag field goes out as it was typed: nothing in it is dropped or rewritten', async () => {
    const w = calendarWorld()
    // The calendar's field is free text. Not one of these is a clean tag to
    // the chat sheet's tidier: a mention, a tag with a hyphen, a repeat, words.
    const typed = 'Follow @kitehouse.studio · #onam-sale #Onam #onam, more at the shop'
    const p = w.add({ content_type: 'text', caption: 'Onam offers are on.', hashtags: typed })
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.sent('feed')[0].body).toEqual({ message: `Onam offers are on.\n\n${typed}` })
  })

  it('its text goes out in normal form C, so a lost answer can be matched to the post on the page', async () => {
    const w = calendarWorld()
    const typed = 'Cafe\u0301 opens at 9'      // e + combining acute, as some keyboards and pastes give it
    const p = w.add({ content_type: 'text', caption: typed, hashtags: '#cafe\u0301' })
    w.meta.dropNextPublishResponse = true
    await w.settle()
    expect(w.sent('feed')).toHaveLength(1)
    expect((w.sent('feed')[0].body as { message: string }).message).toBe('Caf\u00e9 opens at 9\n\n#caf\u00e9')
    // Found on the page by that text, recorded once, not sent again.
    expect(w.post(p.id).status).toBe('published')
    expect(w.meta.published).toHaveLength(1)
  })

  it('a post made from chat keeps the tidied hashtag line of its sheet', async () => {
    const w = calendarWorld()
    const p = w.add({ group_id: 'group-1', caption: 'Onam offers are on. #Onam', hashtags: 'onam, kites #kites', media: [{ url: 'https://public.test/card.jpg', type: 'image' }] })
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.sent('photos')[0].body).toEqual({ url: 'https://public.test/card.jpg', message: 'Onam offers are on. #Onam\n\n#kites' })
  })

  it('a Facebook link post keeps its link', async () => {
    const w = calendarWorld()
    const p = w.add({ content_type: 'link', caption: 'This week’s offers', link_url: 'https://pachakkari.example/offers' })
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.sent('feed')[0].body).toEqual({ message: 'This week’s offers', link: 'https://pachakkari.example/offers' })
  })

  it('a Facebook video goes up as a Page video, not as a Reel', async () => {
    const w = calendarWorld()
    const p = w.add({ content_type: 'video', caption: 'Store walk-through', media: [{ url: 'https://public.test/walk.mp4', type: 'video' }] })
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.sent('video_reels')).toHaveLength(0)
    expect(w.meta.rupload).toHaveLength(0)
    const videos = w.sent('videos')
    expect(videos).toHaveLength(1)
    expect(videos[0].body).toEqual({ file_url: 'https://public.test/walk.mp4', description: 'Store walk-through' })
    expect(w.meta.published.map(x => x.kind)).toEqual(['fb_video'])
  })

  it('a Facebook Reel still goes through the Reels upload', async () => {
    const w = calendarWorld()
    const p = w.add({ content_type: 'reel', caption: 'Onam rush', media: [{ url: 'https://public.test/reel.mp4', type: 'video' }] })
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.sent('videos')).toHaveLength(0)
    expect(w.meta.published.map(x => x.kind)).toEqual(['fb_reel'])
  })

  it('an Instagram video goes up as a Reel, as before', async () => {
    const w = calendarWorld()
    const p = w.add({ account_id: KERALA.ig, content_type: 'video', caption: 'Store walk-through', media: [{ url: 'https://public.test/walk.mp4', type: 'video' }] })
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    const container = w.sent('media')[0].body as Record<string, unknown>
    expect(container.media_type).toBe('REELS')
    expect(container.video_url).toBe('https://public.test/walk.mp4')
  })

  it('a picture for one of our own pages, with no client, is posted', async () => {
    const w = calendarWorld()
    const fb = w.add({ client_id: null, account_id: OWN_FB, media: [{ url: 'https://public.test/card.jpg', type: 'image' }] })
    const ig = w.add({ client_id: null, account_id: OWN_IG, media: [{ url: 'https://public.test/card.jpg', type: 'image' }] })
    await w.settle()
    expect(w.post(fb.id).status).toBe('published')
    expect(w.post(ig.id).status).toBe('published')
    expect(w.sent('photos')[0].body).toEqual({ url: 'https://public.test/card.jpg', message: 'Fresh stock today' })
    expect((w.sent('media')[0].body as Record<string, unknown>).image_url).toBe('https://public.test/card.jpg')
  })

  it('a text post Meta never answered is looked for, and found, not posted again', async () => {
    const w = calendarWorld()
    const p = w.add({ content_type: 'text', caption: 'We are closed this Friday.' })
    w.meta.dropNextPublishResponse = true
    await w.tick()
    expect(w.post(p.id).status).toBe('publishing')
    expect(w.post(p.id).dispatch_stage).toBe('checking')
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.sent('feed')).toHaveLength(1)
    expect(w.meta.published).toHaveLength(1)
  })

  it('a video Meta never answered is not uploaded a second time', async () => {
    const w = calendarWorld()
    const p = w.add({ content_type: 'video', caption: 'Store walk-through', media: [{ url: 'https://public.test/walk.mp4', type: 'video' }] })
    w.meta.serverErrorAfterNextPublish = true
    await w.settle()
    expect(w.sent('videos')).toHaveLength(1)
    expect(w.meta.published).toHaveLength(1)
    expect(w.post(p.id).status).toBe('published')
  })

  it('a text post with nothing to say fails with words, and nothing is sent', async () => {
    const w = calendarWorld()
    const p = w.add({ content_type: 'text', caption: '   ', hashtags: null })
    await w.settle()
    expect(w.post(p.id).status).toBe('failed')
    expect(w.post(p.id).publish_error).toMatch(/nothing to post/i)
    expect(w.sent('feed')).toHaveLength(0)
  })

  it('Instagram is not asked for a text post', async () => {
    const w = calendarWorld()
    const p = w.add({ account_id: KERALA.ig, content_type: 'text', caption: 'We are closed this Friday.' })
    await w.settle()
    expect(w.post(p.id).status).toBe('failed')
    expect(w.post(p.id).publish_error).toMatch(/Instagram/)
    expect(w.meta.calls.filter(c => c.method === 'POST')).toHaveLength(0)
  })
})

/**
 * The Feed grid shows "planned" from social_posts and "published" from the
 * account's media list. The calendar's own publisher adds a post to that list
 * the moment it goes out, so the dispatcher has to as well: otherwise a post
 * leaves "planned" and is on no screen until the next insights sync.
 */
describe('a post the dispatcher sent is listed for the Feed grid at once', () => {
  it('lists the post under its account, with its Meta id, link and text', async () => {
    const w = calendarWorld()
    const p = w.add({ account_id: OWN_FB, client_id: null, content_type: 'text', caption: 'We are closed this Friday.' })
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.db.mediaList).toEqual([{
      postId: p.id, accountId: OWN_FB, contentType: 'text',
      mediaId: w.post(p.id).external_media_id, permalink: w.post(p.id).permalink ?? null, text: 'We are closed this Friday.',
    }])
  })

  it('lists it once, however many runs look at the post', async () => {
    const w = calendarWorld()
    w.add({ content_type: 'link', caption: 'This week’s offers', link_url: 'https://pachakkari.example/offers' })
    w.add({ content_type: 'text', caption: 'Second post' })
    await w.settle()
    await w.settle()
    expect(w.db.mediaList.map(m => m.contentType).sort()).toEqual(['link', 'text'])
  })

  it('a post that failed is not listed', async () => {
    const w = calendarWorld()
    w.add({ account_id: KERALA.ig, content_type: 'text', caption: 'We are closed this Friday.' })
    await w.settle()
    expect(w.db.mediaList).toEqual([])
  })

  it('a failure to list it does not fail the post, and nothing is sent again', async () => {
    const w = calendarWorld()
    const p = w.add({ content_type: 'text', caption: 'We are closed this Friday.' })
    w.db.failMediaList = 5
    await w.settle()
    expect(w.post(p.id).status).toBe('published')
    expect(w.post(p.id).publish_error ?? null).toBeNull()
    expect(w.sent('feed')).toHaveLength(1)
    expect(w.meta.published).toHaveLength(1)
    expect(w.db.mediaList).toEqual([])
  })
})
