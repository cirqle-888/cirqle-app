import { notFound, redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { loadBrands } from '@/lib/brands/load'
import { loadBrandGrowth } from '@/lib/brands/growth-load'
import { todayISO } from '@/lib/utils/local-date'
import GrowthClient from './growth-client'

export const dynamic = 'force-dynamic'

/**
 * A Cirqle brand's growth: what it will post and when (content plan), how it
 * compares with the Instagram shops it watches (benchmarks), and its weekly
 * targets. The brand's own numbers come from the daily Meta sync.
 */
export default async function BrandGrowthPage({ params }: { params: Promise<{ slug: string }> }) {
  const me = await loadCurrentUser().catch(() => null)
  const isAdmin = me?.isAdmin ?? false
  if (!(isAdmin || hasPermission(me, PERMS.ASSETS_VIEW_CIRQLE))) redirect('/dashboard')
  const canManage = isAdmin || hasPermission(me, PERMS.SOCIAL_MANAGE) || hasPermission(me, PERMS.SETTINGS_MANAGE_COMPANY)

  const { slug } = await params
  const admin = createAdminClient()
  const brand = (await loadBrands(admin)).find(b => b.slug === slug || b.id === slug)
  if (!brand) notFound()

  const today = todayISO()
  const growth = await loadBrandGrowth(admin, brand, today)

  return (
    <GrowthClient
      brand={{ id: brand.id, name: brand.name, slug: brand.slug, color: brand.color, logo_url: brand.logo_url }}
      growth={growth}
      today={today}
      canManage={canManage}
    />
  )
}
