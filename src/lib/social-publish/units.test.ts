import { describe, it, expect } from 'vitest'
import { composeCaption, normalizeHashtags, graphemeLength, checkCopy, codePointLength } from './copy'
import { zonedToUtc, suggestTimes, checkWhen, formatWhen, timezoneForClient } from './time'
import { placementOptions, suggestedPlacement, capabilityFor } from './capabilities'
import { resolveClient, defaultTargets, publishableMedia, approvalStillValid, type AccountRow } from './resolve'
import { planBatch } from './plan'
import { enforceFacts } from './caption'

describe('copy', () => {
  it('counts Malayalam conjuncts and emoji as people see them, limits on code points', () => {
    expect(graphemeLength('ക്ഷ')).toBe(1)
    expect(graphemeLength('👨‍👩‍👧')).toBe(1)
    expect(codePointLength('ക്ഷ')).toBe(3)
  })
  it('keeps hashtags in one place, once, mixed scripts included', () => {
    expect(normalizeHashtags('ഓണം #Onam #onam, #عطر عطر #Dubai')).toBe('#ഓണം #Onam #عطر #Dubai')
    expect(composeCaption('Big sale #Onam', '#onam #Kondotty')).toBe('Big sale #Onam\n\n#Kondotty')
    expect(composeCaption('عرض خاص على العود', '#عطر')).toBe('عرض خاص على العود\n\n#عطر')
  })
  it('flags placeholders and over-limit captions', () => {
    expect(checkCopy('instagram', 'Price [price] only', '').errors.length).toBe(1)
    expect(checkCopy('instagram', 'x'.repeat(2201), '').errors[0]).toMatch(/2200/)
    const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' ')
    expect(checkCopy('instagram', 'ok', tags).errors[0]).toMatch(/30 hashtags/)
  })
})

describe('time', () => {
  it('7:30 PM IST is 14:00 UTC; 7:30 PM Dubai is 15:30 UTC', () => {
    expect(zonedToUtc('2026-12-25', '19:30', 'Asia/Kolkata').toISOString()).toBe('2026-12-25T14:00:00.000Z')
    expect(zonedToUtc('2026-12-25', '19:30', 'Asia/Dubai').toISOString()).toBe('2026-12-25T15:30:00.000Z')
  })
  it('local midnight and tomorrow are in the client zone, not the server zone', () => {
    const now = new Date('2026-12-25T18:45:00Z') // 00:15 on the 26th in IST
    const t = suggestTimes({ now, tz: 'Asia/Kolkata' })
    expect(t.find(x => x.key === 'tonight')!.display).toBe('Today 7:30 PM IST')
    expect(t.find(x => x.key === 'tonight')!.at).toBe('2026-12-26T14:00:00.000Z')
    expect(t.find(x => x.key === 'tomorrow')!.at).toBe('2026-12-27T14:00:00.000Z')
  })
  it('never offers a past time or one after the offer ends; labels fallbacks Suggested', () => {
    const now = new Date('2026-12-25T15:00:00Z') // 8:30 PM IST, tonight passed
    const t = suggestTimes({ now, tz: 'Asia/Kolkata', plannedDate: '2026-12-25', plannedTime: '19:30', expiresOn: '2026-12-25' })
    expect(t).toHaveLength(0)
    const t2 = suggestTimes({ now, tz: 'Asia/Kolkata', slots: [{ weekday: 6, time: '11:00:00' }] })
    expect(t2[0]).toMatchObject({ key: 'next_slot', basis: 'Slot', at: '2026-12-26T05:30:00.000Z' })
    expect(t2.find(x => x.key === 'tomorrow')!.basis).toBe('Suggested')
    expect(checkWhen('2026-12-25T15:02:00Z', now)).toBe('too_soon')
    expect(checkWhen('2026-12-27T15:00:00Z', now, { tz: 'Asia/Kolkata', expiresOn: '2026-12-26' })).toBe('expired')
  })
  it('formats with the zone shown and picks a zone from the client', () => {
    expect(formatWhen(new Date('2026-12-27T14:00:00Z'), 'Asia/Kolkata', new Date('2026-12-25T09:00:00Z'))).toBe('Sun 27 Dec 7:30 PM IST')
    expect(timezoneForClient(null, 'UAE')).toBe('Asia/Dubai')
    expect(timezoneForClient('Asia/Dubai', 'India')).toBe('Asia/Dubai')
    expect(timezoneForClient('Not/AZone', null)).toBe('Asia/Kolkata')
  })
})

describe('capabilities', () => {
  const flags = { facebookPageStories: false }
  it('shows only valid formats, with reasons', () => {
    const img = [{ kind: 'image' as const, width: 1080, height: 1350 }]
    const opts = placementOptions('instagram', img, flags)
    expect(opts.filter(o => o.ok).map(o => o.placement)).toEqual(['feed', 'story'])
    const fbStory = placementOptions('facebook_page', img, flags).find(o => o.placement === 'story')!
    expect(fbStory).toMatchObject({ ok: true, manual: true })
    const longVideo = [{ kind: 'video' as const, width: 1080, height: 1920, durationS: 120 }]
    expect(placementOptions('facebook_page', longVideo, flags).find(o => o.placement === 'reel')!.ok).toBe(false)
    expect(suggestedPlacement(img, 'story')).toBe('story')
    expect(suggestedPlacement(longVideo)).toBe('reel')
    expect(capabilityFor('instagram', 'story_image', flags).publishes.caption).toBe(false)
  })
})

describe('resolve', () => {
  const acc = (id: string, platform: 'instagram' | 'facebook_page', over: Partial<AccountRow> = {}): AccountRow =>
    ({ id, client_id: 'c1', platform, name: id, username: id, status: 'connected', publishing_enabled: true, owner_type: 'client', ...over })
  it('uses stable links only and stops on a conflict', () => {
    expect(resolveClient([{ source: 'room_client', clientId: 'c1' }, { source: 'message_work', clientId: 'c1' }]).kind).toBe('ok')
    expect(resolveClient([{ source: 'room_client', clientId: 'c1' }, { source: 'message_work', clientId: 'c2' }]).kind).toBe('conflict')
    expect(resolveClient([{ source: 'room_client', clientId: null }]).kind).toBe('none')
  })
  it('never pre-selects every page when a client has two branches', () => {
    const r = defaultTargets([acc('ig1', 'instagram'), acc('ig2', 'instagram'), acc('fb1', 'facebook_page')], 'c1')
    expect(r).toEqual({ selected: ['fb1'], needsChoice: ['instagram'] })
    expect(defaultTargets([acc('ig1', 'instagram'), acc('ig2', 'instagram')], 'c1', { ig_account_id: 'ig2' }).selected).toEqual(['ig2'])
    expect(defaultTargets([acc('ig1', 'instagram', { owner_type: 'cirqle', client_id: null })], 'c1').selected).toEqual([])
    expect(defaultTargets([acc('ig1', 'instagram')], 'c1', { publishing_paused: true }).selected).toEqual([])
  })
  it('uses the kept original, flags a compressed-only picture and refuses design documents', () => {
    const { media, problems } = publishableMedia([
      { id: 'a', message_id: 'm', storage_path: 's.jpg', original_storage_path: 'o.jpg', file_name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 1, width: 1600, height: 1600 },
      { id: 'b', message_id: 'm', storage_path: 'b.jpg', file_name: 'b.jpg', mime_type: 'image/jpeg', size_bytes: 1, width: 1600, height: 1200 },
      { id: 'c', message_id: 'm', storage_path: 'c.pdf', file_name: 'flyer.pdf', mime_type: 'application/pdf', size_bytes: 1 },
    ])
    expect(media.map(m => [m.storagePath, m.compressed])).toEqual([['o.jpg', false], ['b.jpg', true]])
    expect(problems[0].message).toMatch(/export/)
  })
  it('an approval is valid only for the exact version', () => {
    expect(approvalStillValid({ status: 'approved', at: '2026-12-25T08:00:00Z', byId: 'x' }, '2026-12-25T08:00:00.000Z')).toBe(true)
    expect(approvalStillValid({ status: 'approved', at: '2026-12-25T09:00:00Z', byId: 'x' }, '2026-12-25T08:00:00.000Z')).toBe(false)
    expect(approvalStillValid({ status: 'changes', at: '2026-12-25T08:00:00Z', byId: 'x' }, '2026-12-25T08:00:00Z')).toBe(false)
  })
})

describe('plan', () => {
  it('labels a mixed batch accurately and supports a different time for one platform', () => {
    const now = new Date('2026-12-25T09:00:00Z')
    const plan = planBatch({
      choice: { targets: [{ accountId: 'ig', placement: 'feed' }, { accountId: 'ig', placement: 'story' }, { accountId: 'fb', placement: 'feed', at: '2026-12-26T05:30:00Z' }], at: '2026-12-25T14:00:00Z', timezone: 'Asia/Kolkata', caption: 'Hi', hashtags: '#a' },
      accounts: [{ id: 'ig', platform: 'instagram', label: '@ig' }, { id: 'fb', platform: 'facebook_page', label: 'FB' }],
      media: [{ attachmentId: 'a1', kind: 'image', width: 1080, height: 1350 }], flags: { facebookPageStories: false }, now, mode: 'schedule',
    })
    expect(plan.problems).toEqual([])
    expect(plan.actionLabel).toBe('Schedule 2 posts + 1 Story')
    expect(plan.whenLabel).toBe('2 times')
    expect(plan.deliveries.find(d => d.placement === 'story')!.copyOnly).toEqual(['caption'])
  })
})

describe('caption fact guard', () => {
  it('keeps exact verified prices and contacts, removes invented ones', () => {
    const facts = 'offer: വെളിച്ചെണ്ണ ₹189\ncontact: +91 98460 11223'
    expect(enforceFacts('വെളിച്ചെണ്ണ ₹189, call +91 98460 11223', facts).text).toBe('വെളിച്ചെണ്ണ ₹189, call +91 98460 11223')
    const r = enforceFacts('Now ₹149! Also AED 189. Visit https://other.example', facts)
    expect(r.text).not.toMatch(/149|AED|other/)
    expect(r.removed.length).toBe(3)
  })
})
