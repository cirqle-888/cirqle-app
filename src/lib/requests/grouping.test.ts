import { describe, expect, it } from 'vitest'
import { DUE_BUCKET_ORDER, daysBetween, dueBucket, dueSummary, dueText, groupRows } from './grouping'

const TODAY = '2026-11-29'

describe('due-date buckets', () => {
  it('counts calendar days, not instants', () => {
    expect(daysBetween('2026-11-29', '2026-12-01')).toBe(2)
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1)
    expect(daysBetween('2026-11-29', '2026-11-28')).toBe(-1)
  })

  it('puts a request in the group its date asks for', () => {
    expect(dueBucket('2026-11-28', TODAY)).toBe('overdue')
    expect(dueBucket('2026-11-29', TODAY)).toBe('today')
    expect(dueBucket('2026-11-30', TODAY)).toBe('tomorrow')
    expect(dueBucket('2026-12-06', TODAY)).toBe('week')
    expect(dueBucket('2026-12-07', TODAY)).toBe('later')
    expect(dueBucket(null, TODAY)).toBe('none')
    expect(dueBucket('2026-11-28T00:00:00+05:30', TODAY)).toBe('overdue')
  })

  it('never calls finished work late', () => {
    expect(dueBucket('2026-11-01', TODAY, 'completed')).toBe('closed')
    expect(dueBucket(null, TODAY, 'cancelled')).toBe('closed')
    expect(dueBucket('2026-11-01', TODAY, 'delivered')).toBe('overdue')
  })

  it('orders the groups from most urgent to settled', () => {
    expect(DUE_BUCKET_ORDER).toEqual(['overdue', 'today', 'tomorrow', 'week', 'later', 'none', 'closed'])
  })
})

describe('what a row says about its date', () => {
  it('says how late, or when', () => {
    expect(dueText('2026-11-28', TODAY)).toEqual({ text: '1 day late', tone: 'late' })
    expect(dueText('2026-11-20', TODAY)).toEqual({ text: '9 days late', tone: 'late' })
    expect(dueText('2026-11-29', TODAY)).toEqual({ text: 'Due today', tone: 'today' })
    expect(dueText('2026-11-30', TODAY)).toEqual({ text: 'Due tomorrow', tone: 'soon' })
    expect(dueText('2026-12-03', TODAY)).toEqual({ text: 'Due Thu 3 Dec', tone: 'soon' })
    expect(dueText('2026-12-20', TODAY)).toEqual({ text: 'Due Sun 20 Dec', tone: 'plain' })
    expect(dueText('2027-01-05', TODAY)).toEqual({ text: 'Due Tue 5 Jan 2027', tone: 'plain' })
    expect(dueText(null, TODAY)).toBeNull()
  })

  it('shows finished work its plain date, not "late"', () => {
    expect(dueText('2026-11-20', TODAY, 'completed')).toEqual({ text: 'Due Fri 20 Nov', tone: 'plain' })
  })
})

const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, status: 'submitted', ...extra })

describe('grouping rows', () => {
  const rows = [
    row('a', { due_date: '2026-12-01' }),
    row('b', { due_date: '2026-11-28' }),
    row('c', { due_date: '2026-11-29', client: { id: 'c1', name: 'Zed Foods' } }),
    row('d', { due_date: null, client: { id: 'c2', name: 'Acme' } }),
    row('e', { due_date: '2026-11-20', status: 'completed' }),
    row('f', { due_date: '2026-11-29', assigned_employee_id: 'e1', assigned_employee: { cqid: 'CQID004' } }),
  ]

  it('by due date: urgent groups first, rows keep their order inside a group', () => {
    const g = groupRows(rows, 'due', TODAY)
    expect(g.map(x => [x.label, x.rows.map(r => r.id)])).toEqual([
      ['Overdue', ['b']],
      ['Today', ['c', 'f']],
      ['This week', ['a']],
      ['No due date', ['d']],
      ['Completed & closed', ['e']],
    ])
    expect(g[0].tone).toContain('red')
  })

  it('by client: alphabetical, guests last', () => {
    expect(groupRows(rows, 'client', TODAY).map(x => x.label)).toEqual(['Acme', 'Zed Foods', 'Guests'])
  })

  it('by assignee: the unassigned pile first, then CQIDs', () => {
    expect(groupRows(rows, 'assignee', TODAY).map(x => [x.label, x.rows.length])).toEqual([['Unassigned', 5], ['CQID004', 1]])
  })

  it('no grouping: one group with everything, in the order given', () => {
    const g = groupRows(rows, 'none', TODAY)
    expect(g).toHaveLength(1)
    expect(g[0].rows.map(r => r.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })

  it('counts what is late and what is for today', () => {
    expect(dueSummary(rows, TODAY)).toEqual({ overdue: 1, today: 2 })
  })
})
