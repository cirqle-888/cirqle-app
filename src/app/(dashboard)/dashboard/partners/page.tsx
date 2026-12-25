import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { listPartners, listPartnerSummaries } from '@/lib/partners/queries'
import { getBrandFilter } from '@/lib/brands/filter'
import { getVisibilityRules } from '@/lib/visibility/load'
import { filterVisible, partnersOfClients } from '@/lib/visibility/rules'
import PartnersClient from './partners-client'

export const dynamic = 'force-dynamic'

export default async function PartnersPage() {
  // Route is permission-gated by middleware (`finance.partner.view`).
  const me = await loadCurrentUser().catch(() => null)
  // Fail closed here too: when the user cannot be loaded, no partner data.
  if (!hasPermission(me, PERMS.PARTNERS_VIEW)) redirect('/dashboard')
  const supabase = createAdminClient()

  const [partners, unlinkedClientsRes, summaries] = await Promise.all([
    listPartners(),
    supabase.from('clients').select('id, name, code, business_partner_id').eq('is_active', true).order('name'),
    listPartnerSummaries(),
  ])

  // Brand lens (sidebar "Brand: Memoura"): only that brand's partners — those
  // with a client in the brand, plus/minus what Units → Visibility says.
  const filter = await getBrandFilter()
  const allClients = (unlinkedClientsRes.data || []) as { id: string; business_partner_id: string | null }[]
  const shownPartners = filter
    ? filterVisible(await getVisibilityRules(), 'partner',
        { brandId: filter.brand.id, departmentId: filter.departmentId },
        partners, p => p.id, partnersOfClients(allClients, filter.clientIds))
    : partners

  return (
    <PartnersClient
      initialPartners={shownPartners}
      allClients={unlinkedClientsRes.data || []}
      summaries={summaries}
      canCreate={hasPermission(me, PERMS.PARTNERS_CREATE)}
      canEdit={hasPermission(me, PERMS.PARTNERS_EDIT)}
    />
  )
}
