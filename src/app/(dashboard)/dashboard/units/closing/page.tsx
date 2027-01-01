import Header from '@/components/layout/header'
import { defaultClosingMonth, loadClosing } from '@/lib/units/closing-load'
import { NotInstalled } from '../_not-installed'
import { requireDepartmentSharesPage } from '../_page'
import ClosingClient from './closing-client'

export const dynamic = 'force-dynamic'

/**
 * Closing Report: one month settled by the work done in it, whether or not the
 * client has paid. Worked out from tasks, contributions, invoices and role pay
 * each time it is opened, so it follows contributions as they are added. Admin
 * only; partners get the PDF or Excel file.
 */
export default async function ClosingReportPage() {
  const { admin, installed } = await requireDepartmentSharesPage()
  const first = installed ? await loadClosing(admin, defaultClosingMonth()) : null
  return (
    <>
      <Header title="Closing Report" subtitle="A month settled by the work done in it, paid for or not: income, everyone's pay, and partners' shares." crumbLabel="Closing Report" />
      <div className="mx-auto max-w-5xl px-4 py-6 md:px-6">
        {first ? <ClosingClient first={first} /> : <NotInstalled />}
      </div>
    </>
  )
}
