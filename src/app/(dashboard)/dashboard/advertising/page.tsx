import { getBrandFilter, inBrand } from '@/lib/brands/filter'
import { redirect } from 'next/navigation'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import AdvertisingClient from './advertising-client'
import { loadAdvertisingData } from './_data'

export const dynamic = 'force-dynamic'

/**
 * Advertising overview — every client. Data loading (and its permission
 * gating) lives in _data.ts, shared with the client workspace.
 */
export default async function AdvertisingPage() {
  // Asked for now, used further down: the brand lens does not depend on
  // anything this page loads, and used to wait for all of it. getBrandFilter
  // is cached per request, so the later await is this same read.
  void getBrandFilter().catch(() => undefined)
  const me = await loadCurrentUser().catch(() => null)
  const isAdmin = me?.isAdmin ?? false
  const canView = isAdmin || hasPermission(me, PERMS.ADVERTISING_VIEW)
  if (me && !canView) redirect('/dashboard')

  // Two confidentiality layers (migration 027). Campaign ALLOCATIONS are
  // behind neither — they are the campaign's working budget and every viewer
  // sees them. manage_budget implies both (you cannot manage what you cannot
  // see).
  //   viewFinancials — wallet balances, credited top-ups, history, Add Funds
  //   viewBilling    — service charges, billing amounts, invoices, rate cards
  const viewFinancials = isAdmin
    || hasPermission(me, PERMS.ADVERTISING_VIEW_FINANCIALS)
    || hasPermission(me, PERMS.ADVERTISING_MANAGE_BUDGET)
  const viewBilling = isAdmin
    || hasPermission(me, PERMS.ADVERTISING_VIEW_BILLING)
    || hasPermission(me, PERMS.ADVERTISING_MANAGE_BUDGET)

  const data = await loadAdvertisingData({ viewFinancials, viewBilling })

  const perms = {
    create:         isAdmin || hasPermission(me, PERMS.ADVERTISING_CREATE),
    edit:           isAdmin || hasPermission(me, PERMS.ADVERTISING_EDIT),
    manageBudget:   isAdmin || hasPermission(me, PERMS.ADVERTISING_MANAGE_BUDGET),
    viewFinancials,
    viewBilling,
  }

  // Brand workspace / switcher: the brand's clients' campaigns and Cirqle's
  // own campaigns for the brand.
  const brandFilter = await getBrandFilter()
  const projects = brandFilter
    ? data.projects.filter((p: any) => inBrand(brandFilter, { clientId: p.client_id, brandId: p.brand?.id ?? p.brand_id ?? null }))
    : data.projects

  return (
    <AdvertisingClient
      migrated={data.migrated}
      initialProjects={projects}
      metricsByProject={data.metricsByProject}
      benchmarksByProject={data.benchmarksByProject}
      attention={data.attention}
      pendingRequests={data.pendingRequests}
      clients={brandFilter ? data.clients.filter(c => brandFilter.clientIds.has(c.id)) : data.clients}
      walletSupported={data.walletSupported}
      ledger={data.ledger}
      fundCandidates={data.fundCandidates}
      perms={perms}
    />
  )
}
