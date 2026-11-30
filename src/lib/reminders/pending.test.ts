import { describe, it, expect } from 'vitest'
import type { ShareableRow } from '@/lib/requests/my-work-share'
import {
  NOTE_LIMIT, SECTION_LIMIT, approvalRecipients, chatRecipients, cleanNote, hasPending, indiaDayStart, isSunday,
  latestReminders, needsAttentionToday, pendingHeadline, reminderNotification, reminderText, summarisePending,
  type PendingApprovalRow, type TeamMember,
} from './pending'

const TODAY = '2026-11-30'
const row = (o: Partial<ShareableRow>): ShareableRow => ({
  source: 'request', ref_no: 45, title: 'Poster', status: 'submitted', due_date: null,
  client_name: 'Sea Star', service_name: 'Social Media Poster', ...o,
})
const person = (rows: ShareableRow[], extra: Partial<Parameters<typeof summarisePending>[0]> = {}) =>
  summarisePending({ employeeId: 'e4', cqid: 'CQID004', today: TODAY, rows, ...extra })

describe('summarisePending', () => {
  it('groups work into overdue, due today and later, and counts each', () => {
    const p = person([
      row({ title: 'Late', due_date: '2026-11-25' }),
      row({ title: 'Older', due_date: '2026-11-20', status: 'in_progress' }),
      row({ title: 'Today', due_date: TODAY }),
      row({ title: 'Next week', due_date: '2026-12-05' }),
      row({ title: 'Undated' }),
    ])
    expect(p.overdue.map(i => i.title)).toEqual(['Older', 'Late'])
    expect(p.dueToday.map(i => i.title)).toEqual(['Today'])
    expect(p.later.map(i => i.title)).toEqual(['Next week', 'Undated'])
    expect(p.counts).toEqual({ overdue: 2, dueToday: 1, open: 5, approvals: 0, chats: 0, total: 5 })
  })

  it('leaves out work that is with the client, done, or planned and finished', () => {
    const p = person([
      row({ title: 'With client', status: 'delivered', due_date: '2026-11-01' }),
      row({ title: 'Done', status: 'completed', due_date: '2026-11-01' }),
      row({ title: 'Plan done', source: 'plan', ref_no: null, status: 'done', due_date: '2026-11-01' }),
      row({ title: 'Plan open', source: 'plan', ref_no: null, status: '', due_date: '2026-11-29' }),
    ])
    expect(p.overdue.map(i => i.title)).toEqual(['Plan open'])
    expect(p.counts.open).toBe(1)
    expect(p.counts.total).toBe(1)
  })

  it('adds approvals and client chat items to the total, oldest first', () => {
    const p = person([row({ title: 'Later', due_date: '2026-12-09' })], {
      approvals: [{ id: 'a2', title: 'Quote', since: '2026-11-29' }, { id: 'a1', title: 'Leave', since: '2026-11-20' }],
      chats: [{ id: 'c1', chat: 'Sea Star', text: 'Send the logo', days: 1 }, { id: 'c2', chat: 'Elara', text: 'Share the price list', days: 4 }],
    })
    expect(p.approvals.map(a => a.title)).toEqual(['Leave', 'Quote'])
    expect(p.chats.map(c => c.chat)).toEqual(['Elara', 'Sea Star'])
    expect(p.counts).toMatchObject({ open: 1, approvals: 2, chats: 2, total: 5 })
  })

  it('knows when there is nothing, and when nothing needs doing today', () => {
    const none = person([])
    expect(hasPending(none)).toBe(false)
    expect(needsAttentionToday(none)).toBe(false)
    const later = person([row({ due_date: '2026-12-09' })])
    expect(hasPending(later)).toBe(true)
    expect(needsAttentionToday(later)).toBe(false)
    expect(needsAttentionToday(person([row({ due_date: TODAY })]))).toBe(true)
    expect(needsAttentionToday(person([], { approvals: [{ id: 'a', title: 'Quote', since: TODAY }] }))).toBe(true)
  })
})

describe('pendingHeadline', () => {
  it('says what is late first and the total last', () => {
    const p = person([row({ due_date: '2026-11-25' }), row({ due_date: TODAY }), row({})], {
      approvals: [{ id: 'a', title: 'Quote', since: TODAY }],
      chats: [{ id: 'c', chat: 'Sea Star', text: 'x', days: 0 }, { id: 'd', chat: 'Elara', text: 'y', days: 0 }],
    })
    expect(pendingHeadline(p.counts)).toBe('1 overdue · 1 due today · 3 open in all · 1 approval · 2 client chat items')
  })

  it('is plain when nothing is late, and when there is nothing', () => {
    expect(pendingHeadline(person([row({ due_date: '2026-12-09' }), row({})]).counts)).toBe('2 open')
    expect(pendingHeadline(person([]).counts)).toBe('Nothing pending')
  })
})

describe('who an approval or a chat item is waiting on', () => {
  const team: TeamMember[] = [
    { id: 'admin', cqid: 'CQID001', designationId: 'd-admin', isAdmin: true },
    { id: 'lead', cqid: 'CQID002', designationId: 'd-lead', isAdmin: false },
    { id: 'lead2', cqid: 'CQID003', designationId: 'd-lead', isAdmin: false },
    { id: 'designer', cqid: 'CQID004', designationId: 'd-design', isAdmin: false },
  ]
  const approval = (o: Partial<PendingApprovalRow>): PendingApprovalRow => ({
    id: 'a', title: 'Quote', requested_by: 'designer', approver_employee_id: null, approver_designation_id: null,
    created_at: '2026-11-28T05:00:00Z', ...o,
  })

  it('sends a named approval to that person only', () => {
    expect(approvalRecipients(approval({ approver_employee_id: 'lead' }), team)).toEqual(['lead'])
  })

  it('sends a designation approval to everyone with it, never to the asker', () => {
    expect(approvalRecipients(approval({ approver_designation_id: 'd-lead' }), team)).toEqual(['lead', 'lead2'])
    expect(approvalRecipients(approval({ approver_designation_id: 'd-lead', requested_by: 'lead' }), team)).toEqual(['lead2'])
  })

  it('sends an approval with nobody named to the admins', () => {
    expect(approvalRecipients(approval({}), team)).toEqual(['admin'])
  })

  it('drops an approval named for someone who has left', () => {
    expect(approvalRecipients(approval({ approver_employee_id: 'gone' }), team)).toEqual([])
  })

  it('gives a chat item to whoever the listener would alert, else the admins', () => {
    expect(chatRecipients(['designer'], team)).toEqual(['designer'])
    expect(chatRecipients(['lead', 'gone'], team)).toEqual(['lead'])
    expect(chatRecipients([], team)).toEqual(['admin'])
    expect(chatRecipients(['gone'], team)).toEqual(['admin'])
  })
})

describe('reminderText', () => {
  const p = person([
    row({ title: 'Onam flyer', due_date: '2026-11-25', ref_no: 45 }),
    row({ title: 'Price post', due_date: TODAY, ref_no: 46, client_name: 'Elara' }),
    row({ title: 'Reel cover', source: 'plan', ref_no: null, status: '', due_date: '2026-12-03' }),
  ], {
    approvals: [{ id: 'a', title: 'Quotation for Sea Star', since: '2026-11-28' }],
    chats: [{ id: 'c', chat: 'Sea Star', text: 'Client asked for the logo file', days: 2 }],
  })

  it('names the person by CQID, gives the counts, then each list', () => {
    const text = reminderText(p, { link: 'https://app.cirqle.work/dashboard/my-work' })
    expect(text.split('\n')[0]).toBe('Pending work for CQID004 (30 Nov)')
    expect(text).toContain('1 overdue · 1 due today · 3 open in all · 1 approval · 1 client chat item')
    expect(text).toContain('Overdue (1)\n🔴 Onam flyer — Sea Star · overdue since 25 Nov · REQ-0045')
    expect(text).toContain('Due today (1)\n• Price post — Elara · due today · REQ-0046')
    expect(text).toContain('Coming up (1)\n• Reel cover — Sea Star · due 3 Dec')
    expect(text).toContain('Approvals waiting for your answer (1)\n• Quotation for Sea Star — asked 28 Nov')
    expect(text).toContain('Client WhatsApp chats waiting on Cirqle (1)\n• Sea Star: Client asked for the logo file — 2 days waiting')
    expect(text.endsWith('Open My Work: https://app.cirqle.work/dashboard/my-work')).toBe(true)
  })

  it('marks headings bold only for WhatsApp', () => {
    expect(reminderText(p, { style: 'whatsapp' })).toContain('*Overdue (1)*')
    expect(reminderText(p, { style: 'whatsapp' }).split('\n')[0]).toBe('*Pending work for CQID004* (30 Nov)')
    expect(reminderText(p)).not.toContain('*')
  })

  it('puts the sender\'s note under the counts, trimmed to one line', () => {
    const lines = reminderText(p, { note: '  Please finish these\n before lunch  ' }).split('\n')
    expect(lines[2]).toBe('')
    expect(lines[3]).toBe('Please finish these before lunch')
    expect(cleanNote('x'.repeat(NOTE_LIMIT + 50))).toHaveLength(NOTE_LIMIT)
  })

  it('cuts a long list and says how many more', () => {
    const many = person(Array.from({ length: SECTION_LIMIT + 3 }, (_, i) => row({ title: `Job ${i}`, due_date: '2026-11-20', ref_no: i + 1 })))
    const text = reminderText(many)
    expect(text).toContain(`Overdue (${SECTION_LIMIT + 3})`)
    expect(text.split('\n').filter(l => l.startsWith('🔴'))).toHaveLength(SECTION_LIMIT)
    expect(text).toContain('+ 3 more')
  })

  it('says so when there is nothing pending', () => {
    expect(reminderText(person([]))).toBe('Pending work for CQID004 (30 Nov)\n\nNothing pending. All caught up. ✅')
  })
})

describe('reminderNotification', () => {
  it('puts the counts in the title and the most urgent lines in the body', () => {
    const p = person([
      row({ title: 'Later', due_date: '2026-12-09' }),
      row({ title: 'Late', due_date: '2026-11-25' }),
      row({ title: 'Today', due_date: TODAY }),
      row({ title: 'Undated' }),
    ], { approvals: [{ id: 'a', title: 'Quote', since: TODAY }] })
    const n = reminderNotification(p, 'Before lunch please')
    expect(n.title).toBe('Pending work: 1 overdue · 1 due today · 4 open in all · 1 approval')
    const lines = n.message.split('\n')
    expect(lines[0]).toBe('Before lunch please')
    expect(lines[1]).toContain('Late')
    expect(lines[2]).toContain('Today')
    expect(lines[3]).toBe('• Approval: Quote')
    expect(lines[4]).toBe('+ 2 more in My Work')
  })

  it('cuts a long line to fit and still says how many more there are', () => {
    const p = person(Array.from({ length: 5 }, (_, i) => row({ title: `${'Very long title '.repeat(12)}${i}`, due_date: '2026-11-20' })))
    const lines = reminderNotification(p).message.split('\n')
    expect(lines).toHaveLength(4)
    for (const l of lines.slice(0, 3)) {
      expect(l.length).toBeLessThanOrEqual(90)
      expect(l.endsWith('…')).toBe(true)
    }
    expect(lines[3]).toBe('+ 2 more in My Work')
  })
})

describe('who has been reminded', () => {
  it('keeps the latest send per person', () => {
    const last = latestReminders([
      { employeeId: 'a', at: '2026-11-30T04:00:00Z', channel: 'notify' },
      { employeeId: 'a', at: '2026-11-30T06:00:00Z', channel: 'chat' },
      { employeeId: 'b', at: '2026-11-30T05:00:00Z', channel: 'notify' },
    ])
    expect(last.get('a')).toEqual({ at: '2026-11-30T06:00:00Z', channel: 'chat' })
    expect(last.get('b')?.channel).toBe('notify')
    expect(last.has('c')).toBe(false)
  })

  it('starts the India day at 18:30 UTC the evening before', () => {
    expect(indiaDayStart('2026-11-30')).toBe('2026-11-29T18:30:00.000Z')
  })

  it('knows a Sunday', () => {
    expect(isSunday('2026-11-29')).toBe(true)
    expect(isSunday('2026-11-30')).toBe(false)
  })
})
