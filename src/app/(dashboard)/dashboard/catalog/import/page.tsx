import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { redirect } from 'next/navigation'
import ImportClient from './import-client'

export const dynamic = 'force-dynamic'

export default async function CatalogImportPage() {
  // The same gate as the catalog's own actions (offer.prepare). Fails closed
  // when the user cannot be loaded.
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')
  if (!hasPermission(me, PERMS.OFFER_PREPARE)) redirect('/dashboard')

  return <ImportClient />
}
