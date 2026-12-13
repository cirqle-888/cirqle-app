import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { accountSpendDaysInr, duplicateCampaignProjectIds } from './ad-spend-invoicing'

const row = (spend: number, currency: string | null) =>
  ({ external_campaign_id: 'c1', spend_date: '2026-11-01', spend, currency })

describe('account-level spend currency', () => {
  it('uses INR rows (or rows with no currency) as INR', () => {
    expect(accountSpendDaysInr([row(100, 'INR'), row(50, null)]))
      .toEqual([{ date: '2026-11-01', spendExGst: 100 }, { date: '2026-11-01', spendExGst: 50 }])
  })
  it('refuses rows in another currency so they are never billed as rupees', () => {
    expect(accountSpendDaysInr([row(100, 'USD')])).toBeNull()
    expect(accountSpendDaysInr([row(100, 'INR'), row(100, 'aed')])).toBeNull()
  })
})

describe('duplicateCampaignProjectIds', () => {
  const tables: Record<string, unknown[]> = {
    ad_campaigns: [{ project_id: null, ad_account_id: 'acc', external_campaign_id: '99' }],
    ad_project_tasks: [],
    tasks: [],
  }
  const builder = (rows: unknown[]) => {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'in', 'is', 'eq']) b[m] = () => b
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok)
    return b
  }
  const admin = { from: (t: string) => builder(tables[t] ?? []) } as unknown as SupabaseClient

  it('keeps one project per campaign (the oldest) and leaves single projects alone', async () => {
    const dupes = await duplicateCampaignProjectIds(admin, [
      { id: 'old', created_at: '2026-01-01', ad_account_id: 'acc', provider_metadata: { campaign_id: '99' } },
      { id: 'new', created_at: '2026-02-01', ad_account_id: 'acc', provider_metadata: { campaign_id: '99' } },
      { id: 'solo', created_at: '2026-01-01', ad_account_id: 'acc', provider_metadata: { campaign_id: '7' } },
    ])
    expect([...dupes]).toEqual(['new'])
  })
})
