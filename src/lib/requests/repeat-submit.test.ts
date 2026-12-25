import { describe, expect, it } from 'vitest'
import { REPEAT_WINDOW_MS, isSameSubmission } from './repeat-submit'

const sending = {
  link_id: 'link-1', source: 'client', client_id: 'client-1', agency_id: null,
  submitter_name: 'Rahul', submitter_email: null, submitter_phone: null,
  title: 'Friday Offer Flyer', description: '20 products, red theme', remarks: null, design_plan: null,
  priority: 'normal', priority_rank: 4, due_date: '2026-12-30', is_planned: false,
  content_link: null, reference_link: 'https://example.com/ref',
  extra_links: [{ label: 'Price list', url: 'https://example.com/prices' }, { label: 'Logo', url: 'https://example.com/logo' }],
  service_id: null,
}
/** The same request as the database hands it back: its own columns added, link keys in its own order. */
const saved = {
  ...sending, id: 'req-1', ref_no: 80, track_token: 't', status: 'submitted', priority_rank: 3,
  extra_links: [{ url: 'https://example.com/prices', label: 'Price list' }, { url: 'https://example.com/logo', label: 'Logo' }],
}

describe('isSameSubmission', () => {
  it('knows a request that is sent again exactly as it was', () => {
    expect(isSameSubmission(saved, sending)).toBe(true)
  })

  it('does not care where the request sits in the queue (that is counted, not typed)', () => {
    expect(isSameSubmission({ ...saved, priority_rank: 9 }, sending)).toBe(true)
  })

  it('treats an empty field the same whether it was saved as nothing or never set', () => {
    const withoutRemarks: Record<string, unknown> = { ...saved }
    delete withoutRemarks.remarks
    expect(isSameSubmission(withoutRemarks, sending)).toBe(true)
    expect(isSameSubmission({ ...saved, extra_links: [] }, { ...sending, extra_links: undefined })).toBe(true)
  })

  it.each([
    ['title', 'Saturday Offer Flyer'],
    ['description', '25 products, red theme'],
    ['remarks', 'Urgent'],
    ['design_plan', 'Use last week\'s layout'],
    ['priority', 'urgent'],
    ['due_date', '2026-12-31'],
    ['is_planned', true],
    ['content_link', 'https://example.com/content'],
    ['reference_link', null],
    ['service_id', 'service-2'],
    ['submitter_name', 'Anil'],
    ['submitter_email', 'a@example.com'],
    ['submitter_phone', '900'],
  ])('a changed %s makes it a new request', (field, value) => {
    expect(isSameSubmission(saved, { ...sending, [field]: value })).toBe(false)
  })

  it('a changed, added, removed or reordered link makes it a new request', () => {
    const [first, second] = sending.extra_links
    expect(isSameSubmission(saved, { ...sending, extra_links: [first, { ...second, url: 'https://example.com/other' }] })).toBe(false)
    expect(isSameSubmission(saved, { ...sending, extra_links: [first, { ...second, label: 'Brand logo' }] })).toBe(false)
    expect(isSameSubmission(saved, { ...sending, extra_links: [first] })).toBe(false)
    expect(isSameSubmission(saved, { ...sending, extra_links: [first, second, { label: 'More', url: 'https://example.com/more' }] })).toBe(false)
    expect(isSameSubmission(saved, { ...sending, extra_links: [second, first] })).toBe(false)
  })

  it('counts as a repeat for two minutes', () => {
    expect(REPEAT_WINDOW_MS).toBe(120_000)
  })
})
