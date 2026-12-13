import { describe, it, expect } from 'vitest'
import { sanitizeClientForm, changedClientFields } from './form'

describe('sanitizeClientForm', () => {
  // The row the Clients list loads, as the edit form receives it.
  const listRow = {
    id: 'c1', name: 'Sample Store', code: '065', contact_name: null, email: null,
    phone: '9000000000', country: 'India', default_currency: 'INR', address: 'Main Road',
    gstin: null, is_active: true, pricing_pending: false, business_partner_id: null,
    partner_since: null, department_id: 'd1', integrations: { meta: { page: '1' } },
    created_at: '2026-10-01T00:00:00Z',
    is_draft: false, draft_note: null, draft_created_at: null,
    draft_creator: { name: 'Someone' },
    service_pricings: [{ service_id: 's1', price: 200 }],
  }

  it('drops embedded relations — they are not columns and PostgREST rejects them', () => {
    const out = sanitizeClientForm(listRow)
    expect(out).not.toHaveProperty('draft_creator')
    expect(out).not.toHaveProperty('service_pricings')
  })

  it('keeps every field the form edits', () => {
    const out = sanitizeClientForm(listRow)
    for (const k of ['name', 'code', 'contact_name', 'email', 'phone', 'country', 'default_currency', 'address', 'gstin', 'department_id']) {
      expect(out).toHaveProperty(k)
    }
    expect(out.name).toBe('Sample Store')
  })

  it('never writes identity, draft state, partner attribution, archive state or integrations', () => {
    const out = sanitizeClientForm({ ...listRow, updated_at: 'old', draft_created_by: 'e1', is_draft: true, business_partner_id: 'p1', partner_since: '2020-01-01' })
    for (const k of ['id', 'created_at', 'updated_at', 'is_draft', 'draft_note', 'draft_created_at', 'draft_created_by',
      'business_partner_id', 'partner_since', 'is_active', 'integrations', 'pricing_pending']) {
      expect(out).not.toHaveProperty(k)
    }
  })

  it('lets a new client start active', () => {
    expect(sanitizeClientForm({ name: 'New', is_active: true }, { creating: true })).toEqual({ name: 'New', is_active: true })
  })

  it('does not mutate its input', () => {
    const input = { ...listRow }
    sanitizeClientForm(input)
    expect(input).toHaveProperty('draft_creator')
  })
})

describe('changedClientFields', () => {
  it('sends only what changed since the form opened', () => {
    const original = { name: 'A', phone: '1', department_id: 'd1', email: null }
    expect(changedClientFields({ ...original, phone: '2' }, original)).toEqual({ phone: '2' })
  })

  it('treats null and missing as the same', () => {
    expect(changedClientFields({ email: undefined }, { email: null })).toEqual({})
  })
})
