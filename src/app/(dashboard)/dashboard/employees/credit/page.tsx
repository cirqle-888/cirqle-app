import { redirect } from 'next/navigation'
import { loadCurrentUser } from '@/lib/permissions/check'
import { createAdminClient } from '@/lib/supabase/admin'
import { creditCaps, readEmployeeCredit } from '@/lib/employees/credit'
import { summarizeEmployeeCredit } from '@/lib/finance/employee-credit'
import CreditClient from './credit-client'

export const dynamic = 'force-dynamic'

/**
 * People → Employee credit: for every employee, what they took from the
 * company, what they gave it, and who owes whom. Needs payroll.view and
 * payroll.view_amounts; anyone else is sent to their own profile.
 */
export default async function EmployeeCreditPage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')
  const caps = creditCaps(me)
  if (!caps.seesEveryone) redirect(me.employeeId ? `/dashboard/employees/${me.employeeId}#credit` : '/dashboard/profile')

  const admin = createAdminClient()
  const [read, emps] = await Promise.all([
    readEmployeeCredit(admin, null),
    admin.from('employees').select('id, cqid, is_archived').order('cqid'),
  ])
  const people = ((emps.data ?? []) as { id: string; cqid: string | null; is_archived: boolean | null }[])
    .filter(e => e.cqid)
    .map(e => ({ id: e.id, cqid: e.cqid as string, archived: !!e.is_archived }))

  return (
    <CreditClient
      summaries={summarizeEmployeeCredit(read.lines)}
      people={people}
      canAdd={caps.canAdd}
      unattributedInr={read.unattributedInr}
      gaveNotSetUp={read.gaveNotSetUp}
      error={read.error ?? (emps.error ? 'The employee list could not be read.' : null)}
    />
  )
}
