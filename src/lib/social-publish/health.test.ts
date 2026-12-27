import { describe, expect, it } from 'vitest'
import { canSchedule, scheduleBlockedNote, schedulerHealth, type SchedulerState } from './health'

const NOW = new Date('2026-12-27T10:00:00Z')
const beat = (runAgoS: number, okAgoS: number | null, backlogAgeS: number | null = 0) => ({
  last_run_at: new Date(NOW.getTime() - runAgoS * 1000).toISOString(),
  last_ok_at: okAgoS === null ? null : new Date(NOW.getTime() - okAgoS * 1000).toISOString(),
  last_summary: { backlogAgeS },
})

describe('the scheduler’s state, from its heartbeat', () => {
  it('never run: off', () => {
    expect(schedulerHealth(null, NOW).state).toBe('off')
    expect(schedulerHealth({ last_run_at: null, last_ok_at: null }, NOW).state).toBe('off')
  })

  it('ran within three minutes and well: healthy; with a backlog over five minutes: behind', () => {
    expect(schedulerHealth(beat(40, 40), NOW).state).toBe('healthy')
    expect(schedulerHealth(beat(180, 180), NOW).state).toBe('healthy')
    expect(schedulerHealth(beat(40, 40, 301), NOW).state).toBe('behind')
  })

  it('no run for more than three minutes: stale, whatever the last run said', () => {
    expect(schedulerHealth(beat(181, 181), NOW).state).toBe('stale')
    expect(schedulerHealth(beat(1200, 4000), NOW).state).toBe('stale')
  })

  it('running, and the last run did not go well: failing', () => {
    expect(schedulerHealth(beat(40, 400), NOW).state).toBe('failing')
    expect(schedulerHealth(beat(40, null), NOW).state).toBe('failing')
  })
})

describe('the Schedule button and the line under it', () => {
  const states: SchedulerState[] = ['healthy', 'behind', 'stale', 'failing', 'off']

  it('scheduling is offered when the scheduler works, catching up included', () => {
    expect(states.filter(canSchedule)).toEqual(['healthy', 'behind'])
  })

  it('says nothing when scheduling works, and something whenever it does not', () => {
    for (const s of states) expect(scheduleBlockedNote(s) === null).toBe(canSchedule(s))
  })

  it('a scheduler that went quiet or reports errors is not called "not switched on"', () => {
    expect(scheduleBlockedNote('off')).toMatch(/switched on/)
    expect(scheduleBlockedNote('stale')).toMatch(/has not run for a few minutes/)
    expect(scheduleBlockedNote('failing')).toMatch(/reporting errors/)
    for (const s of ['stale', 'failing'] as const) expect(scheduleBlockedNote(s)).not.toMatch(/switched on/)
  })

  it('the line and the banner speak of the same thing in each state', () => {
    const banner = (s: SchedulerState) => schedulerHealth(s === 'off' ? null : s === 'stale' ? beat(600, 600) : beat(40, 400), NOW).message
    expect(banner('off')).toMatch(/not switched on/)
    expect(banner('stale')).toMatch(/has not run for a few minutes/)
    expect(banner('failing')).toMatch(/reporting errors/)
  })

  it('always leaves the person something to do', () => {
    for (const s of ['off', 'stale', 'failing'] as const) expect(scheduleBlockedNote(s)).toMatch(/Save a draft for now, or publish now\.$/)
  })
})
