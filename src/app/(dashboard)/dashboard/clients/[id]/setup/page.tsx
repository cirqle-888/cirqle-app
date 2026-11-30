import { redirect, notFound } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { clientOutOfScope, readClientAssets, readSetupProfile } from '@/lib/clients/setup-load'
import { loadClientCard } from '../../../prompt-studio/actions'
import ClientSetupClient from './setup-client'

export const dynamic = 'force-dynamic'

/**
 * Client setup — everything gathered once, when a client signs: the business,
 * the agreement, the people, the brand, the files and links, past work, and
 * the market. It writes to where each thing already lives (the client's own
 * row, the Client Card) and keeps the rest in client_setup / client_assets.
 */
export default async function ClientSetupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')
  if (!me.isAdmin && !me.permissions.has(PERMS.CLIENTS_VIEW)) redirect('/dashboard')
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()

  const admin = createAdminClient()
  const can = (key: string) => me.isAdmin || me.permissions.has(key)
  const canSeeCard = can(PERMS.PROMPT_STUDIO_VIEW)

  // Everything the page needs leaves together.
  const [clientRes, hidden, setup, assets, cardGate, cardRow] = await Promise.all([
    admin.from('clients').select('*').eq('id', id).maybeSingle(),
    clientOutOfScope(admin, me, id),
    readSetupProfile(admin, id),
    readClientAssets(admin, id),
    // Prompt Studio's own rule (permission and department) decides whether the card is shown.
    canSeeCard ? loadClientCard(id).catch(() => null) : Promise.resolve(null),
    canSeeCard
      ? admin.from('prompt_client_cards').select('card, updated_at').eq('client_id', id).maybeSingle().then(r => r.data, () => null)
      : Promise.resolve(null),
  ])
  const client = clientRes.data
  // notFound rather than a redirect, so the answer does not confirm the client exists.
  if (!client || hidden) notFound()

  const cardVisible = !!cardGate?.ok
  const card = cardVisible ? (cardRow as { card: Record<string, string> | null; updated_at: string } | null) : null

  return (
    <ClientSetupClient
      client={{
        id: client.id, code: client.code ?? '', name: client.name ?? '',
        contact_name: client.contact_name ?? '', phone: client.phone ?? '', email: client.email ?? '',
        address: client.address ?? '', country: client.country ?? '', gstin: client.gstin ?? '',
        partner_since: client.partner_since ?? '', drive_folder_link: client.drive_folder_link ?? '',
      }}
      card={cardVisible ? { values: card?.card ?? {}, updatedAt: card?.updated_at ?? null } : null}
      profile={setup.profile}
      assets={assets.assets}
      installed={setup.installed && assets.installed}
      canEdit={!me.isViewAs && (can(PERMS.CLIENTS_EDIT) || can(PERMS.SETTINGS_ACCESS))}
      canEditCard={!me.isViewAs && cardVisible && can(PERMS.PROMPT_STUDIO_MANAGE)}
      canOpenStudio={canSeeCard}
    />
  )
}
