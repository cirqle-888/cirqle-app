import { describe, it, expect } from 'vitest'
import { derivePresence, keepUnchangedPresence, lastSeenLabel, samePresenceOnScreen, type EffectivePresence, type PresenceRow } from './status'

/**
 * A heartbeat is one row changing once a minute per person. These pin that a
 * heartbeat which changes nothing on screen hands the app the SAME objects as
 * before (so nothing re-renders), and that everything a dot or a label shows
 * still gets through at once.
 */
const NOW = Date.parse('2026-12-10T10:00:00Z')
const row = (id: string, secondsAgo: number, extra: Partial<PresenceRow> = {}): PresenceRow => ({
  employee_id: id, manual_status: null, status_emoji: null, status_text: null, status_expires_at: null,
  last_seen_at: new Date(NOW - secondsAgo * 1000).toISOString(), device: 'web', ...extra,
})
const derive = (rows: PresenceRow[], now = NOW) =>
  new Map<string, EffectivePresence>(rows.map(r => [r.employee_id, derivePresence(r, now, r.employee_id)]))

describe('a heartbeat that changes nothing on screen', () => {
  it('hands back the very same map and objects', () => {
    const before = derive([row('a', 50), row('b', 20)])
    const after = derive([row('a', 2), row('b', 20)])           // a's heartbeat arrived
    expect(before.get('a')!.status).toBe(after.get('a')!.status)
    expect(samePresenceOnScreen(before.get('a')!, after.get('a')!)).toBe(true)
    expect(keepUnchangedPresence(before, after)).toBe(before)
  })

  it('draws the same line under the name either way', () => {
    const before = derive([row('a', 50)]).get('a')!
    const after = derive([row('a', 2)]).get('a')!
    expect(lastSeenLabel(before, NOW)).toBe(lastSeenLabel(after, NOW))
  })
})

describe('everything a dot or a label shows still gets through', () => {
  it('someone coming online', () => {
    const before = derive([row('a', 3600), row('b', 10)])
    const after = derive([row('a', 1), row('b', 10)])
    const kept = keepUnchangedPresence(before, after)
    expect(kept).not.toBe(before)
    expect(kept.get('a')).toBe(after.get('a'))
    expect(kept.get('b')).toBe(before.get('b'))                  // untouched people keep their object
  })

  it('someone going quiet (the clock moving, no new row)', () => {
    const rows = [row('a', 10)]
    const before = derive(rows)
    const later = derive(rows, NOW + 3600_000)
    expect(before.get('a')!.status).not.toBe(later.get('a')!.status)
    expect(keepUnchangedPresence(before, later)).not.toBe(before)
  })

  it('a status, an emoji, a note or a device changing', () => {
    const before = derive([row('a', 5)])
    for (const extra of [{ manual_status: 'busy' as const }, { status_emoji: '🎧' }, { status_text: 'In a meeting' }, { device: 'mobile' }]) {
      expect(keepUnchangedPresence(before, derive([row('a', 5, extra)]))).not.toBe(before)
    }
  })

  it('"last seen" moving for someone who is NOT online', () => {
    const before = derive([row('a', 7200)])
    const after = derive([row('a', 7000)])
    expect(before.get('a')!.status).toBe(after.get('a')!.status)
    expect(samePresenceOnScreen(before.get('a')!, after.get('a')!)).toBe(false)
    expect(keepUnchangedPresence(before, after)).not.toBe(before)
  })

  it('someone appearing or disappearing', () => {
    const before = derive([row('a', 5)])
    expect(keepUnchangedPresence(before, derive([row('a', 5), row('b', 5)]))).not.toBe(before)
    expect(keepUnchangedPresence(derive([row('a', 5), row('b', 5)]), before).size).toBe(1)
  })
})
