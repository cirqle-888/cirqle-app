import Header from '@/components/layout/header'
import { loadUnitReport } from '@/lib/units/report-load'
import { NotInstalled } from '../_not-installed'
import { requireDepartmentSharesPage } from '../_page'
import ReportClient from './report-client'

export const dynamic = 'force-dynamic'

/**
 * Profit & Loss report: every department and brand on one plain page, made to
 * be shared. Worked out from the Cash Book, invoices and agreements each time
 * it is opened, so there is nothing to generate or keep up to date. Admin only;
 * partners and the team get the PDF or Excel file.
 */
export default async function UnitReportPage() {
  const { admin, installed } = await requireDepartmentSharesPage()
  const first = installed ? await loadUnitReport(admin, null) : null
  return (
    <>
      <Header title="Profit & Loss Report" subtitle="Each department and brand: revenue, expenses, result and partners' shares. Since 1 December 2026." crumbLabel="Profit & Loss Report" />
      <div className="mx-auto max-w-5xl px-4 py-6 md:px-6">
        {first ? <ReportClient first={first} /> : <NotInstalled />}
      </div>
    </>
  )
}
