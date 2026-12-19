import { describe, expect, it } from 'vitest'
import { quietListenerAlarm } from './rules'

// 2026-12-15 10:30 IST = 05:00 UTC
const NOW = Date.parse('2026-12-15T05:00:00Z')
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString()
const on = { whatsapp_listener_enabled: 'on', whatsapp_listener_groups: '120363413267924813@g.us = Al Nahda Hypermarket' }

describe('quiet listener alarm', () => {
  it('stays silent when off, unlinked or recently heard', () => {
    expect(quietListenerAlarm({}, NOW)).toBeNull()
    expect(quietListenerAlarm({ ...on }, NOW)).toBeNull()
    expect(quietListenerAlarm({ ...on, whatsapp_listener_last_heard: ago(1) }, NOW)).toBeNull()
  })

  it('rings after three quiet hours in the working day', () => {
    expect(quietListenerAlarm({ ...on, whatsapp_listener_last_heard: ago(4) }, NOW)).toEqual({ hours: 4, lastHeard: ago(4) })
    expect(quietListenerAlarm({ ...on, whatsapp_listener_last_heard: ago(30) }, NOW)?.hours).toBe(30)
  })

  it('does not ring at night in India', () => {
    const night = Date.parse('2026-12-15T19:00:00Z') // 00:30 IST
    expect(quietListenerAlarm({ ...on, whatsapp_listener_last_heard: new Date(night - 5 * 3_600_000).toISOString() }, night)).toBeNull()
  })
})
