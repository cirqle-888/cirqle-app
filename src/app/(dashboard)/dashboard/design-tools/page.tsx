import { redirect } from 'next/navigation'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import DesignToolsClient from './design-tools-client'

export const dynamic = 'force-dynamic'

/**
 * Design Tools — the small jobs designers otherwise open five websites for:
 * a QR code for a flyer, the colours of a client's logo, a picture resized for
 * every platform, a background removed, a caption checked before posting.
 * Everything runs in the browser: no upload, no table, no cost.
 */
export default async function DesignToolsPage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me || !hasPermission(me, 'prompt_studio.view')) redirect('/dashboard')
  return <DesignToolsClient />
}
