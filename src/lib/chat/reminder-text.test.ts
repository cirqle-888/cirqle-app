import { describe, expect, it } from 'vitest'
import { postReminder, reminderBody, reminderPresets, reminderPush, validateReminder } from './reminder-text'

const NOW = new Date('2026-12-03T10:00:00').getTime()

describe('reminderBody / reminderPush', () => {
  it('leads with the bell and keeps the note on its own line', () => {
    expect(reminderBody(' Call the client ')).toBe('⏰ Reminder: Call the client')
    expect(reminderBody('Call', 'about the invoice')).toBe('⏰ Reminder: Call\nabout the invoice')
  })
  it('names the room in the push', () => {
    expect(reminderPush('Call', 'memoura')).toEqual({ title: '⏰ Reminder · memoura', body: 'Call' })
    expect(reminderPush('Call', null).title).toBe('⏰ Reminder')
  })
})

describe('validateReminder', () => {
  it('needs a title', () => {
    expect(validateReminder({ title: '  ', remindAt: null }, NOW)).toEqual({ ok: false, error: 'Say what the reminder is for.' })
  })
  it('null time means now', () => {
    expect(validateReminder({ title: 'x', remindAt: null }, NOW)).toEqual({ ok: true, title: 'x', note: null, at: null })
  })
  it('refuses a past time and a time over a year away', () => {
    expect(validateReminder({ title: 'x', remindAt: new Date(NOW - 3_600_000).toISOString() }, NOW).ok).toBe(false)
    expect(validateReminder({ title: 'x', remindAt: new Date(NOW + 400 * 86_400_000).toISOString() }, NOW).ok).toBe(false)
    expect(validateReminder({ title: 'x', remindAt: 'garbage' }, NOW).ok).toBe(false)
  })
  it('accepts a time later today', () => {
    const r = validateReminder({ title: 'x', note: ' n ', remindAt: new Date(NOW + 3_600_000).toISOString() }, NOW)
    expect(r).toEqual({ ok: true, title: 'x', note: 'n', at: NOW + 3_600_000 })
  })
})

describe('reminderPresets', () => {
  it('offers 6 pm only while it is still well ahead', () => {
    expect(reminderPresets(new Date('2026-12-03T10:00:00')).map(p => p[0])).toEqual(['In 1 hour', 'Today 6:00 pm', 'Tomorrow 9:00 am'])
    expect(reminderPresets(new Date('2026-12-03T17:50:00')).map(p => p[0])).toEqual(['In 1 hour', 'Tomorrow 9:00 am'])
  })
})

describe('postReminder', () => {
  it('names the platforms and rings at 9 on the day', () => {
    const r = postReminder({ title: 'Diwali reel', platforms: ['instagram', 'facebook'], scheduledDate: '2026-12-10' })
    expect(r.title).toBe('Post on Instagram, Facebook: Diwali reel')
    expect(r.remindAt.getHours()).toBe(9)
    expect(r.remindAt.getDate()).toBe(10)
  })
  it('copes with no platforms or title', () => {
    expect(postReminder({ title: null, platforms: null, scheduledDate: '2026-12-10' }).title).toBe('Post today: planned post')
  })
})

it('names who a targeted reminder is for, as mentions', () => {
  expect(reminderBody('Approve the reel', null, ['CQID004', 'CQID005'])).toBe('⏰ Reminder: Approve the reel\nFor @CQID004 @CQID005')
  expect(reminderBody('Approve the reel', 'By noon', [])).toBe('⏰ Reminder: Approve the reel\nBy noon')
})
