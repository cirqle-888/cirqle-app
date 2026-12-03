import { redirect } from 'next/navigation'
import { loadCurrentUser } from '@/lib/permissions/check'
import { getNameVisibilitySettings } from './actions'
import NameVisibilityClient from './name-visibility-client'

export const dynamic = 'force-dynamic'

/** Settings → Name visibility: who may see whose real name. Admins only. */
export default async function NameVisibilityPage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')
  if (!me.isAdmin) redirect('/dashboard')
  const res = await getNameVisibilitySettings()
  return <NameVisibilityClient settings={res.ok ? res.data : null} error={res.ok ? null : res.error} />
}
