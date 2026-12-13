import { getBrandFilter, inBrand } from '@/lib/brands/filter'
import { inUnitWork, unitWorkFilter } from '@/lib/units/work-filter'
import { redirect } from 'next/navigation'
import { withDraftFlag } from '@/lib/clients/draft'
import { createAdminClient } from '@/lib/supabase/server'
import { selectWithOptionalColumns } from '@/lib/offer-columns'
import { loadCurrentUser } from '@/lib/permissions/check'
import { financialVisibility } from '@/lib/permissions/strip'
import { loadChatViewer } from '@/lib/whatsapp-listener/insights-run'
import RequestsClient from './requests-client'

export const dynamic = 'force-dynamic'

export default async function RequestsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  // Asked for now, used further down: the brand lens does not depend on
  // anything this page loads, and used to wait for all of it. getBrandFilter
  // is cached per request, so the later await is this same read.
  void getBrandFilter().catch(() => undefined)
  const sp = searchParams ? await searchParams : undefined
  const focusId = typeof sp?.focus === 'string' ? sp.focus : null
  const me = await loadCurrentUser().catch(() => null)
  const isAdmin = me?.isAdmin ?? false
  const canView = isAdmin || !!me?.permissions?.has('requests.view')
  if (!me || !canView) redirect('/dashboard')

  const admin = createAdminClient()

  // "WhatsApp chats" in the More menu is offered on the chats page's own rule
  // (whatsapp/page.tsx sends anyone else to the dashboard): an admin, or a
  // person with at least one chat shared with them. Started now, read at the end.
  const whatsAppOpen = loadChatViewer(admin)
    .then(cv => !!cv.me && (cv.me.isAdmin || cv.visible.size > 0))
    .catch(() => false)

  // The requests, the pickers, the offer campaigns and the unit filter do not
  // depend on each other. They used to be read one after another — six waits
  // in a row; each is started here and collected below in the same order.
  //
  // Defensive: portal tables may not exist until the migration runs.
  const requestsReady = (async () => {
    try {
      const { data, error } = await admin
        .from('task_requests')
        .select('*, client:clients(id, name, code), agency:agencies(id, name), service:services(id, name), assigned_employee:employees!task_requests_assigned_employee_id_fkey(id, cqid), promoted_task:tasks!task_requests_promoted_task_id_fkey(id, task_number, title, status, deleted_at)')
        .order('created_at', { ascending: false })
        .limit(500)
      return { rows: (data || []) as any[], migrated: !error }
    } catch { return { rows: [] as any[], migrated: false } }
  })()

  // Pickers for the New Request form + employee assignment.
  // drive_folder_link needs the v1.1 patch migration — fall back without it.
  // is_draft (draft-clients migration) labels trial clients "Draft" in the
  // picker; withDraftFlag drops it again if that migration isn't applied.
  const clientsReady = (async () => {
    let res = await withDraftFlag(x => admin.from('clients').select(`id, name, code, drive_folder_link${x}`).order('name')) as any
    if (res.error && /drive_folder_link/i.test(res.error.message || '')) {
      res = await withDraftFlag(x => admin.from('clients').select(`id, name, code${x}`).order('name')) as any
    }
    return res
  })()
  clientsReady.catch(() => undefined) // reported where it is awaited
  const pickersReady = Promise.all([
    admin.from('employees').select('id, cqid').eq('is_active', true).order('cqid'),
    admin.from('services').select('id, name').eq('is_active', true).order('display_order').order('name'),
    // Pipeline-value fallback: client+service price when a request has no
    // staff-entered estimated_value.
    admin.from('client_service_pricing').select('client_id, service_id, price').not('price', 'is', null),
  ])
  pickersReady.catch(() => undefined)
  // A unit team (Social Media, Cirqle Flyers, Memoura…) sees only its own
  // unit's requests, clients and prices — never another unit's. Read now,
  // applied below; a failure is thrown there, never ignored.
  const unitReady = unitWorkFilter(admin, me)
  unitReady.catch(() => undefined)

  // Offer-campaign submissions surface in this same inbox (service-based intake
  // routing — Offer Flyer clients submit via the Offer Intake app). Defensive:
  // offer tables may not exist until that migration runs.
  const offersReady = (async (): Promise<any[]> => {
  try {
    // `source` only exists after the offer-groups migration; asking for it
    // before that would fail the whole query and empty the inbox, so it is
    // requested optionally.
    const data = await selectWithOptionalColumns<any[]>(
      `id, title, status, date_type, offer_date, offer_date_from, offer_date_to,
       sheet_last_synced_at, sheet_sync_error, created_at, updated_at,
       client:clients(id, name),
       products:offer_products(id, name, offer_type, price, mrp, offer_text, image_url, page, badges:offer_product_badges(badge_id, custom_label, color, badge:offer_badges(label))),
       logs:offer_change_logs(id, log_type, product_name, field, old_value, new_value, note, acknowledged, acknowledged_by, acknowledged_at, created_at)`,
      ['source'],
      cols => admin
        .from('offer_campaigns')
        .select(cols)
        .not('status', 'eq', 'archived')
        .order('updated_at', { ascending: false })
        .limit(200),
    )
    return data || []
  } catch { return [] /* offer intake not set up yet */ }
  })()

  const requested = await requestsReady
  let requests = requested.rows
  const migrated = requested.migrated
  const clientsRes = await clientsReady
  const [employeesRes, servicesRes, pricingRes] = await pickersReady
  let offerCampaigns = await offersReady

  // Money on this page (pipeline value, estimated values, client prices) is
  // for people who can see billing amounts — managing requests isn't enough.
  // Stripped HERE, not just hidden, so it never reaches the browser.
  const canSeeValue = isAdmin || financialVisibility(me).billingAmounts
  if (!canSeeValue) {
    requests = requests.map(({ estimated_value: _ev, ...r }: any) => r)
  }
  const pricingRows = ((pricingRes.data || []) as { client_id: string; service_id: string; price: number | null }[])
    // Without the money permission only the client↔task pairing survives —
    // the Task suggestion uses it; the price is dropped.
    .map(r => (canSeeValue ? r : { client_id: r.client_id, service_id: r.service_id, price: null }))

  const perms = {
    value:    canSeeValue,
    review:   isAdmin || !!me?.permissions?.has('requests.review'),
    start:    isAdmin || !!me?.permissions?.has('requests.start'),
    manage:   isAdmin || !!me?.permissions?.has('requests.manage'),
    activity: isAdmin || !!me?.permissions?.has('requests.activity.view'),
    // Permanent, so admins only (deleteRequests enforces it).
    delete: isAdmin,
  }

  // Brand workspace / switcher: requests on the brand's services, or from its clients.
  const brandFilter = await getBrandFilter()
  if (brandFilter) {
    requests = requests.filter(r => r.service_id
      ? inBrand(brandFilter, { serviceId: r.service_id })
      : inBrand(brandFilter, { clientId: r.client_id }))
  }

  const unit = await unitReady
  let clientRows = brandFilter ? (clientsRes.data || []).filter((c: any) => brandFilter.clientIds.has(c.id)) : (clientsRes.data || [])
  let unitPricing = pricingRows
  if (unit) {
    // …plus anything assigned to them by name — all a unit STAFF member gets.
    requests = requests.filter(r => inUnitWork(unit, { serviceId: r.service_id, clientId: r.client_id })
      || (!!me?.employeeId && r.assigned_employee_id === me.employeeId))
    clientRows = clientRows.filter((c: { id: string }) => unit.clientIds.has(c.id))
    unitPricing = pricingRows.filter(r => unit.clientIds.has(r.client_id) && unit.serviceIds.has(r.service_id))
    offerCampaigns = unit.coversOfferFlyers
      ? offerCampaigns.filter((c: { client?: { id?: string } | { id?: string }[] | null }) => {
          const client = Array.isArray(c.client) ? c.client[0] : c.client
          return !!client?.id && unit.clientIds.has(client.id)
        })
      : []
  }

  return (
    <RequestsClient
      migrated={migrated}
      initialRequests={requests}
      perms={perms}
      clients={clientRows}
      employees={employeesRes.data || []}
      services={unit ? (servicesRes.data || []).filter(s => unit.serviceIds.has(s.id as string)) : (servicesRes.data || [])}
      servicePricing={unitPricing}
      offerCampaigns={offerCampaigns}
      initialFocusId={focusId}
      canOpenWhatsApp={await whatsAppOpen}
    />
  )
}
