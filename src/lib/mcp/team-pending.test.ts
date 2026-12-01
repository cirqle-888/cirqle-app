import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn(async () => {}) }))

import type { ShareableRow } from '@/lib/requests/my-work-share'
import { summarisePending, type LastReminder, type TeamMember } from '@/lib/reminders/pending'
import { pickPeople, personView, planReminders, resolveSender, runSummary, teamSummaryText } from './team-pending'

const TODAY = '2026-12-01'
const member = (id: string, cqid: string, isAdmin = false): TeamMember => ({ id, cqid, designationId: null, isAdmin })
const TEAM = [member('e1', 'CQ001', true), member('e2', 'CQ002'), member('e4', 'CQ004'), member('e9', 'CQ009', true)]

const row = (o: Partial<ShareableRow>): ShareableRow => ({
  source: 'request', ref_no: 45, title: 'Poster', status: 'submitted', due_date: null,
  client_name: 'Sea Star', service_name: 'Social Media Poster', ...o,
})
const pendingOf = (m: TeamMember, rows: ShareableRow[]) => summarisePending({ employeeId: m.id, cqid: m.cqid, today: TODAY, rows })

describe('pickPeople', () => {
  it('is everyone when no CQIDs are given', () => {
    expect(pickPeople(TEAM).people).toHaveLength(4)
  })

  it('matches CQIDs whatever their case and spacing, and names the ones that are not on the team', () => {
    const r = pickPeople(TEAM, [' cq002', 'CQ004', 'CQ777'])
    expect(r.people.map(m => m.cqid)).toEqual(['CQ002', 'CQ004'])
    expect(r.unknown).toEqual(['CQ777'])
  })
})

describe('resolveSender', () => {
  it('uses the admin Claude is connected as', () => {
    const r = resolveSender(TEAM, { callerId: 'e1' })
    expect(r.ok && r.sender.cqid).toBe('CQ001')
  })

  it('will not let a connected admin send as another admin', () => {
    const r = resolveSender(TEAM, { callerId: 'e1', fromCqid: 'CQ009' })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toMatch(/connected as CQ001/)
  })

  it('accepts from_cqid naming the connected admin', () => {
    expect(resolveSender(TEAM, { callerId: 'e1', fromCqid: 'cq001' }).ok).toBe(true)
  })

  it('needs from_cqid on the shared token, which has no person', () => {
    const r = resolveSender(TEAM, { callerId: null })
    expect(!r.ok && r.error).toMatch(/from_cqid/)
    const named = resolveSender(TEAM, { callerId: null, fromCqid: 'CQ009' })
    expect(named.ok && named.sender.id).toBe('e9')
  })

  it('refuses anyone who is not an admin, or not active', () => {
    expect(resolveSender(TEAM, { callerId: null, fromCqid: 'CQ002' }).ok).toBe(false)
    expect(resolveSender(TEAM, { callerId: 'gone' }).ok).toBe(false)
    expect(resolveSender(TEAM, { callerId: null, fromCqid: 'CQ777' }).ok).toBe(false)
  })
})

describe('planReminders', () => {
  const busy2 = pendingOf(TEAM[1], [row({ due_date: '2026-11-28' })])
  const busy4 = pendingOf(TEAM[2], [row({ due_date: TODAY })])
  const idle1 = pendingOf(TEAM[0], [])
  const busy1 = pendingOf(TEAM[0], [row({})])
  const remindedE4 = new Map<string, LastReminder>([['e4', { at: '2026-12-01T03:30:00Z', channel: 'notify' }]])

  it('sends to everyone with pending work and says why the rest are left out', () => {
    const plan = planReminders({ people: [idle1, busy2, busy4], unknown: ['CQ777'], reminded: remindedE4, senderId: null, resend: false })
    expect(plan.send.map(p => p.cqid)).toEqual(['CQ002'])
    expect(plan.skipped).toEqual([
      { cqid: 'CQ777', reason: 'not an active employee' },
      { cqid: 'CQ001', reason: 'nothing pending' },
      { cqid: 'CQ004', reason: 'already reminded today' },
    ])
  })

  it('sends again to someone already reminded only when asked to', () => {
    const plan = planReminders({ people: [busy4], reminded: remindedE4, senderId: null, resend: true })
    expect(plan.send.map(p => p.cqid)).toEqual(['CQ004'])
  })

  it('does not send the chat sender their own list', () => {
    const plan = planReminders({ people: [busy1, busy2], reminded: new Map(), senderId: 'e1', resend: false })
    expect(plan.send.map(p => p.cqid)).toEqual(['CQ002'])
    expect(plan.skipped).toEqual([{ cqid: 'CQ001', reason: 'the sender' }])
  })

  it('never messages someone with nothing pending, even with resend', () => {
    const plan = planReminders({ people: [idle1], reminded: new Map(), senderId: null, resend: true })
    expect(plan.send).toEqual([])
  })
})

describe('teamSummaryText', () => {
  it('puts the most overdue first, names overdue and today work, then unassigned requests', () => {
    const a = pendingOf(TEAM[1], [row({ title: 'Banner', due_date: TODAY })])
    const b = pendingOf(TEAM[2], [row({ title: 'Reel', ref_no: 141, due_date: '2026-11-25' }), row({ title: 'Story', due_date: '2026-12-09' })])
    const text = teamSummaryText(TODAY, [a, pendingOf(TEAM[0], []), b], [
      { ref: 'REQ-0150', title: 'Logo', client: 'Moon Cafe', due: '2026-12-03', status: 'submitted' },
    ])
    const lines = text.split('\n')
    expect(lines[0]).toBe('Team pending · 1 Dec')
    expect(text.indexOf('CQ004')).toBeLessThan(text.indexOf('CQ002'))
    expect(text).not.toContain('CQ001')
    expect(text).toContain('🔴 REQ-0141 Reel · Sea Star')
    expect(text).not.toContain('Story')
    expect(text).toContain('Not assigned to anyone (1):')
    expect(text).toContain('• REQ-0150 Logo · Moon Cafe · due 3 Dec')
  })

  it('says so when nobody has anything', () => {
    expect(teamSummaryText(TODAY, [pendingOf(TEAM[0], [])], [])).toBe('Team pending · 1 Dec\nNobody has pending work.')
  })

  it('never carries anything but CQIDs for people', () => {
    const text = teamSummaryText(TODAY, [pendingOf(TEAM[1], [row({ due_date: TODAY })])], [])
    expect(text).toMatch(/^CQ002: /m)
  })
})

describe('personView', () => {
  it('carries the reminder message the app would send, with the My Work link', () => {
    const p = pendingOf(TEAM[1], [row({ title: 'Banner', due_date: TODAY })])
    const v = personView(p, { at: '2026-12-01T03:30:00Z', channel: 'chat' })
    expect(v.headline).toBe('1 due today · 1 open in all')
    expect(v.reminded_today).toEqual({ at: '2026-12-01T03:30:00Z', channel: 'chat' })
    expect(v.message).toContain('Pending work for CQ002')
    expect(v.message).toMatch(/Open My Work: https?:\/\/\S+\/dashboard\/my-work$/)
  })
})

describe('runSummary', () => {
  it('reads as one line: who got it, who did not and why', () => {
    expect(runSummary({
      channel: 'chat', sender: 'CQ001',
      sent: [{ cqid: 'CQ002', headline: '1 overdue · 3 open in all' }],
      skipped: [{ cqid: 'CQ004', reason: 'already reminded today' }],
      failed: [{ cqid: 'CQ009', error: 'This chat is in your Archive manager. Restore it there to continue.' }],
    })).toBe('Sent 1 chat message from CQ001: CQ002 (1 overdue · 3 open in all). Skipped: CQ004 (already reminded today). Failed: CQ009 (This chat is in your Archive manager. Restore it there to continue.).')
    expect(runSummary({ channel: 'notify', sender: null, sent: [], skipped: [], failed: [] })).toBe('Sent 0 notifications.')
  })
})
