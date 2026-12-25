import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { classifyInvoice, daysOverdue, isInvoiceOverdue, startOfToday, type FollowupRow } from './grouping'

/**
 * Date columns are calendar days. Read as UTC midnight they are 05:30 in India,
 * so against a local "today" every date rule on the Follow-ups page was a day
 * late. The zone is pinned to India for this file: at UTC (CI, Vercel) local
 * midnight and UTC midnight are the same instant and the bug cannot show.
 */
const original = process.env.TZ
beforeAll(() => { process.env.TZ = 'Asia/Kolkata' })
afterAll(() => { if (original === undefined) delete process.env.TZ; else process.env.TZ = original })

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const dayFromToday = (n: number) => { const d = startOfToday(); d.setDate(d.getDate() + n); return ymd(d) }
const followup = (over: Partial<FollowupRow>): FollowupRow => ({
  id: 'f1', invoice_id: 'i1', note: null, outcome: null, promised_date: null,
  next_followup_date: null, created_by: null, created_at: '2026-12-01T00:00:00Z', ...over,
})
// Issued today, so net-30 has not passed and only the follow-up dates decide.
const sent = () => ({ id: 'i1', status: 'sent', issue_date: dayFromToday(0), due_date: null })

describe('follow-up dates are calendar days', () => {
  it('a chase scheduled for today is urgent today, not tomorrow', () => {
    expect(classifyInvoice(sent(), followup({ next_followup_date: dayFromToday(0) }))).toBe('urgent')
  })

  it('a payment promised for today is urgent today', () => {
    expect(classifyInvoice(sent(), followup({ promised_date: dayFromToday(0) }))).toBe('urgent')
  })

  it('a chase scheduled for tomorrow waits', () => {
    expect(classifyInvoice(sent(), followup({ next_followup_date: dayFromToday(1) }))).toBe('regular')
  })

  it('an invoice due yesterday is one day overdue', () => {
    const inv = { id: 'i2', status: 'sent', issue_date: null, due_date: dayFromToday(-1) }
    expect(daysOverdue(inv)).toBe(1)
    expect(isInvoiceOverdue(inv)).toBe(true)
  })

  it('an invoice due today is not overdue yet', () => {
    const inv = { id: 'i3', status: 'sent', issue_date: null, due_date: dayFromToday(0) }
    expect(daysOverdue(inv)).toBe(0)
    expect(isInvoiceOverdue(inv)).toBe(false)
  })

  it('still reads a full timestamp as the instant it is', () => {
    const inv = { id: 'i4', status: 'sent', issue_date: null, due_date: '2020-01-01T00:00:00Z' }
    expect(isInvoiceOverdue(inv)).toBe(true)
  })
})
