import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import Header from '@/components/layout/header'
import { loadVisibilityMatrix } from '@/lib/visibility/matrix-load'
import { ROOT, requireDepartmentSharesPage } from '../_page'
import { VisibilityManager } from './visibility-client'

export const dynamic = 'force-dynamic'

/**
 * Visibility Manager — one table for what shows in each brand and department:
 * clients, business partners, services, and who works where. Admin only.
 */
export default async function VisibilityPage() {
  const { admin } = await requireDepartmentSharesPage()
  const matrix = await loadVisibilityMatrix(admin)
  return (
    <>
      <Header
        title="Visibility Manager"
        subtitle="Choose which clients, business partners, services and people show in each brand and department."
        crumbLabel="Visibility Manager"
      />
      <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 md:px-6">
        <Link href={ROOT} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" /> Departments &amp; Brands</Link>
        <VisibilityManager {...matrix} />
      </div>
    </>
  )
}
