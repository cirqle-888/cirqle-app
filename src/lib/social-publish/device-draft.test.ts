import { describe, expect, it } from 'vitest'
import { restoreDraft, type DeviceDraft } from './device-draft'

// What the server offers when the sheet opens for a client with two accounts.
const server = (over: Partial<DeviceDraft> = {}): DeviceDraft => ({
  forId: 'client-a', selected: ['a-ig', 'a-fb'], placement: 'feed', alsoStory: false,
  caption: '', hashtags: '', fbOwn: false, fbCaption: '', altText: '', firstComment: '',
  timeKey: 'tonight', customLocal: '2026-12-27T19:30', expiresOn: '',
  ...over,
})
const offered = { accountIds: ['a-ig', 'a-fb'], timeKeys: ['tonight', 'tomorrow'] }

describe('the Schedule sheet’s draft kept on the device', () => {
  it('opens on the server’s choices when nothing was kept', () => {
    expect(restoreDraft(server(), null, offered)).toEqual(server())
    expect(restoreDraft(server(), undefined, offered)).toEqual(server())
  })

  it('ignores anything in storage that is not a draft', () => {
    for (const junk of ['text', 42, true, [], ['a-ig']]) expect(restoreDraft(server(), junk, offered)).toEqual(server())
  })

  it('brings back everything for the same client', () => {
    const kept = { forId: 'client-a', selected: ['a-fb'], placement: 'story', alsoStory: true, caption: 'Weekend offer', hashtags: '#fresh', fbOwn: true, fbCaption: 'On Facebook', altText: 'A poster', firstComment: 'Link in bio', timeKey: 'tomorrow', customLocal: '', expiresOn: '2026-12-31' }
    expect(restoreDraft(server(), kept, offered)).toEqual({
      forId: 'client-a', selected: ['a-fb'], placement: 'story', alsoStory: true, caption: 'Weekend offer', hashtags: '#fresh', fbOwn: true, fbCaption: 'On Facebook', altText: 'A poster', firstComment: 'Link in bio',
      timeKey: 'tomorrow', customLocal: '2026-12-27T19:30', expiresOn: '2026-12-31',
    })
  })

  it('keeps a typed date and time for the same client', () => {
    const out = restoreDraft(server(), { forId: 'client-a', timeKey: 'custom', customLocal: '2026-12-28T10:15' }, offered)
    expect([out.timeKey, out.customLocal]).toEqual(['custom', '2026-12-28T10:15'])
  })

  // The sheet of a room linked to nobody writes this while it asks "Who is
  // this for?": no account, no time. Exactly what the sheet stored before a
  // draft recorded who it was for.
  const beforeAnyPick = { selected: [], placement: 'feed', alsoStory: false, caption: '', hashtags: '', fbOwn: false, fbCaption: '', altText: '', firstComment: '', timeKey: 'custom', customLocal: '', expiresOn: '' }

  it('a draft written before anyone was picked does not empty the accounts or the time', () => {
    const out = restoreDraft(server(), beforeAnyPick, offered)
    expect(out.selected).toEqual(['a-ig', 'a-fb'])
    expect([out.timeKey, out.customLocal]).toEqual(['tonight', '2026-12-27T19:30'])
    const marked = restoreDraft(server(), { ...beforeAnyPick, forId: null }, offered)
    expect(marked.selected).toEqual(['a-ig', 'a-fb'])
    expect(marked.timeKey).toBe('tonight')
  })

  it('a draft made for another client does not bring that client’s accounts or time', () => {
    const forB = { forId: 'client-b', selected: ['b-ig', 'b-fb'], placement: 'story', alsoStory: true, caption: 'Typed before changing who it is for', hashtags: '#kept', timeKey: 'custom', customLocal: '2026-12-29T09:00', expiresOn: '2026-12-30' }
    const out = restoreDraft(server(), forB, offered)
    expect(out.selected).toEqual(['a-ig', 'a-fb'])
    expect(out.placement).toBe('feed')
    expect(out.alsoStory).toBe(false)
    expect([out.timeKey, out.customLocal]).toEqual(['tonight', '2026-12-27T19:30'])
    // The words are the person's, whoever the post is for.
    expect([out.caption, out.hashtags, out.expiresOn]).toEqual(['Typed before changing who it is for', '#kept', '2026-12-30'])
    expect(out.forId).toBe('client-a')
  })

  it('never carries an account that is not offered, even for the same client', () => {
    const out = restoreDraft(server(), { forId: 'client-a', selected: ['a-ig', 'gone', 'a-ig'] }, offered)
    expect(out.selected).toEqual(['a-ig'])
  })

  it('starts from the defaults when every saved account has gone', () => {
    expect(restoreDraft(server(), { forId: 'client-a', selected: ['gone-1', 'gone-2'] }, offered).selected).toEqual(['a-ig', 'a-fb'])
  })

  it('keeps a deliberate "no account" for the same client', () => {
    expect(restoreDraft(server(), { forId: 'client-a', selected: [] }, offered).selected).toEqual([])
  })

  it('falls back to the offered time when the saved one is no longer offered or is empty', () => {
    expect(restoreDraft(server(), { forId: 'client-a', timeKey: 'slot-3' }, offered).timeKey).toBe('tonight')
    const empty = restoreDraft(server(), { forId: 'client-a', timeKey: 'custom', customLocal: '' }, offered)
    expect([empty.timeKey, empty.customLocal]).toEqual(['tonight', '2026-12-27T19:30'])
  })

  it('takes the server’s value for any field of the wrong kind', () => {
    const out = restoreDraft(server({ caption: 'From the plan' }), { forId: 'client-a', caption: 7, hashtags: null, fbOwn: 'yes', selected: 'a-ig', placement: 'billboard', alsoStory: 1, timeKey: 5 }, offered)
    expect(out).toEqual(server({ caption: 'From the plan' }))
  })

  it('while nobody is picked there is nothing to restore but the words', () => {
    const nobody = server({ forId: null, selected: [], timeKey: 'custom', customLocal: '' })
    const out = restoreDraft(nobody, { forId: null, selected: ['a-ig'], caption: 'Typed early', timeKey: 'tonight' }, { accountIds: [], timeKeys: [] })
    expect(out).toEqual({ ...nobody, caption: 'Typed early' })
  })
})
