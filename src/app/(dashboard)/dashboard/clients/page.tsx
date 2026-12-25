import { redirect } from 'next/navigation'
import { collectedAmount, isRevenueInvoice, outstandingAmount, recognisedRevenue } from '@/lib/finance/invoice-revenue'
import { createAdminClient, fetchAll, fetchAllParallel, columnExists } from '@/lib/supabase/server'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { financialVisibility } from '@/lib/permissions/strip'
import { PERMS } from '@/lib/permissions/keys'
import {
  loadServiceScope, markUnconfiguredClients, isServiceRestricted,
  scopeClientList, scopeServiceList, scopeRowsByService,
} from '@/lib/scope/service-scope'
import ClientsClient from './clients-client'
import { resolveBrandLens } from '@/lib/brands/lens'
import { withoutInHouse } from '@/lib/brands/in-house'
import { loadInHouseIndex } from '@/lib/brands/in-house-load'
import { categoriesOfBrand, clientBrandMap, servicesOfBrand } from '@/lib/brands/scope'
import { getVisibilityRules } from '@/lib/visibility/load'
import { filterVisible } from '@/lib/visibility/rules'

export const dynamic = 'force-dynamic'

/**
 * Clients module — first-class client management (list + per-client dashboard),
 * following the Business Partners module pattern. Gated by `clients.view`
 * (admins bypass pre-migration, so the page works before the permission row
 * is applied).
 */
export default async function ClientsPage() {
  const me = await loadCurrentUser().catch(() => null)
  const isAdmin = me?.isAdmin ?? false
  const canView = isAdmin || me?.permissions.has(PERMS.CLIENTS_VIEW)
  if (!me || !canView) redirect('/dashboard')

  const vis = financialVisibility(me)
  // Outstanding/billed figures are money — same gate the invoices module uses.
  const showAmounts = isAdmin || vis.billingAmounts

  const supabase = createAdminClient()

  // Department scoping (C-1) — resolved ONCE per request via the shared engine.
  // 'all' for admins / scope.view_all, 'services' for department-restricted
  // designations, 'legacy' (identical to today) for everyone else.
  const scope = await loadServiceScope(supabase, me, 'global')

  // The department override needs 20261011120000_client_department. Probed
  // (and cached) rather than guessed, because the two selects below already
  // use a try/fallback pair for the draft columns, and folding a second
  // optional column into it would make a database missing EITHER one lose
  // BOTH features.
  const hasDeptOverride = await columnExists(supabase, 'clients', 'department_id')

  // In-house brand clients (Memoura, Deal Studio …) are not customers: kept
  // out of this list and its counts. Each one opens from Brands → Manage.
  const inHouseP = loadInHouseIndex(supabase)
  const [clientsRes, invoicesRes, tasksRes, pricingRes, servicesRes, departmentsRes] = await Promise.all([
    // Draft (trial) columns need 20261003100000_draft_clients; without them
    // the list loads as before and nothing shows as a draft.
    (async () => {
      const base = 'id, name, code, contact_name, email, phone, country, default_currency, is_active, pricing_pending, business_partner_id, created_at'
        + (hasDeptOverride ? ', department_id' : '')
      const res = await fetchAll(supabase.from('clients')
        .select(`${base}, is_draft, draft_note, draft_created_at, draft_creator:employees!clients_draft_created_by_fkey(name:cqid)`)
        .order('name'))
      if (!res.error) return res
      return fetchAll(supabase.from('clients').select(base).order('name'))
    })(),
    // Minimal columns — only what the outstanding rollup needs.
    showAmounts
      ? fetchAll(supabase.from('invoices').select('client_id, total_amount, paid_amount, total_amount_inr, paid_amount_inr, status'))
      : Promise.resolve({ data: [] as any[] }),
    // service_id so the task rollups can be filtered to the viewer's
    // departments — otherwise the counts leak cross-department volume.
    //
    // Every task ever, so past 1,000 rows: the pages are requested together
    // (they were fetched one after another), and ordered by id — paging an
    // unordered read can repeat or skip rows at a page boundary, which here
    // would have miscounted a client's tasks without any error.
    fetchAllParallel(() => supabase.from('tasks').select('client_id, service_id, status').is('deleted_at', null).order('id'), 4),
    // Canonical commitment predicate — without is_active the "services" stat
    // counts services the client no longer buys.
    fetchAll(supabase.from('client_service_pricing').select('client_id, service_id').eq('is_active', true)),
    supabase.from('services').select('id, name, category_id').eq('is_active', true),
    // Departments for the "group by department" view. Graceful pre-migration.
    // In the batch: it waits on nothing above, and used to add a round trip
    // of its own after everything else had landed.
    supabase
      .from('service_categories')
      .select('id, name, color, display_order')
      .eq('is_active', true)
      .order('display_order'),
  ])

  const departments: any[] = departmentsRes.data || []
  const clientRows = withoutInHouse((clientsRes.data || []) as any[], await inHouseP)

  // Clients with no pricing rows are "not configured yet", not "buys nothing" —
  // they stay visible to everyone so they can be found and configured.
  markUnconfiguredClients(scope, clientRows.map(c => c.id))
  const visibleClients = scopeClientList(clientRows, scope)

  // Rollup inputs filtered per-department for restricted viewers, so a Social
  // Media exec's task counts reflect social work only. Tasks with no service
  // stay counted (unclassified work is visible everywhere in the app).
  const scopedTasks = scopeRowsByService((tasksRes.data || []) as any[], scope, t => t.service_id)
  const scopedPricing = isServiceRestricted(scope)
    ? ((pricingRes.data || []) as any[]).filter(p => scope.serviceIds.has(p.service_id))
    : ((pricingRes.data || []) as any[])

  // Per-client rollups computed server-side so the client component stays lean.
  const stats: Record<string, { billed: number; paid: number; outstanding: number; invoices: number; tasks: number; activeTasks: number; services: number }> = {}
  const ensure = (id: string) => (stats[id] ||= { billed: 0, paid: 0, outstanding: 0, invoices: 0, tasks: 0, activeTasks: 0, services: 0 })
  // INR, by the same rules as the dashboard: billed is recognised revenue,
  // outstanding is open invoices only. billed − paid used to report written-off
  // and cancelled invoices as owed (12 clients, audit 2026-10-23) and added
  // AED/QAR amounts as rupees.
  for (const inv of (invoicesRes.data || []) as any[]) {
    if (!inv.client_id || !isRevenueInvoice(inv)) continue
    const s = ensure(inv.client_id)
    s.billed += recognisedRevenue(inv)
    s.paid += collectedAmount(inv)
    s.outstanding += outstandingAmount(inv)
    s.invoices += 1
  }
  for (const t of scopedTasks) {
    if (!t.client_id) continue
    const s = ensure(t.client_id)
    s.tasks += 1
    if (['pending', 'in_progress'].includes(t.status)) s.activeTasks += 1
  }
  for (const p of scopedPricing) {
    if (p.client_id) ensure(p.client_id).services += 1
  }

  // Client → departments, DERIVED from what the client buys (never stored —
  // the frozen architecture rule). Built from scopedPricing, so a restricted
  // viewer's grouping shows only their own departments' membership.
  const serviceDept = new Map<string, string | null>(
    ((servicesRes.data || []) as any[]).map(s => [s.id, s.category_id ?? null]),
  )
  const clientDepartments: Record<string, string[]> = {}
  for (const p of scopedPricing) {
    if (!p.client_id) continue
    const dept = serviceDept.get(p.service_id)
    if (!dept) continue
    const list = (clientDepartments[p.client_id] ||= [])
    if (!list.includes(dept)) list.push(dept)
  }

  // Brand lens (sidebar "Brand: Cirqle Flyers"): only that brand's clients —
  // filed under one of its departments, or buying / having work on one of its
  // services. Runs after the visibility rules, so it can only narrow.
  const lens = await resolveBrandLens(supabase)
  let lensClients = visibleClients
  let lensServices = scopeServiceList((servicesRes.data || []) as any[], scope)
  let lensDepartments = departments
  if (lens) {
    const brandsOf = clientBrandMap(lens.graph, {
      clients: clientRows,
      pricing: (pricingRes.data || []) as any[],
      tasks: (tasksRes.data || []) as any[],
    })
    // Units → Visibility can add (Show) or remove (Hide / only ticked) clients
    // and services here — only from what this person may already see.
    const rules = await getVisibilityRules()
    const place = { brandId: lens.brand.id, departmentId: lens.departmentId }
    const autoClients = new Set(visibleClients.filter((c: any) => brandsOf.get(c.id)?.has(lens.brand.id)).map((c: any) => c.id as string))
    lensClients = filterVisible(rules, 'client', place, visibleClients, (c: any) => c.id, autoClients)
    const svc = servicesOfBrand(lens.graph, lens.brand.id)
    lensServices = filterVisible(rules, 'service', place, lensServices, (x: any) => x.id, svc)
    const depts = categoriesOfBrand(lens.graph, lens.brand.id)
    lensDepartments = departments.filter((d: any) => depts.has(d.id))
  }

  return (
    <ClientsClient
      clients={lensClients}
      stats={stats}
      services={lensServices}
      departments={lensDepartments}
      brandName={lens?.label ?? null}
      clientDepartments={clientDepartments}
      canSetDepartment={hasDeptOverride}
      showAmounts={showAmounts}
      canCreate={isAdmin || hasPermission(me, PERMS.CLIENTS_CREATE) || hasPermission(me, PERMS.SETTINGS_ACCESS)}
      canEdit={isAdmin || hasPermission(me, PERMS.CLIENTS_EDIT) || hasPermission(me, PERMS.SETTINGS_ACCESS)}
      canPricingMatrix={isAdmin || hasPermission(me, PERMS.SETTINGS_ACCESS)}
      canApproveDraft={isAdmin || hasPermission(me, PERMS.CLIENTS_CREATE) || hasPermission(me, PERMS.SETTINGS_ACCESS)}
    />
  )
}
