import { notFound, redirect } from 'next/navigation'
import { createTypedAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser } from '@/lib/permissions/check'
import { loadProfile } from '@/lib/employees/load'
import { createAdminClient } from '@/lib/supabase/admin'
import { creditCaps, readEmployeeCredit } from '@/lib/employees/credit'
import { summarizeEmployeeCredit } from '@/lib/finance/employee-credit'
import type { EmployeeCreditView } from '@/components/employees/credit-panel'
import ProfileClient from './profile-client'

export const dynamic = 'force-dynamic'

/**
 * One employee's profile: a shareable internal link (activity, payroll, tasks
 * and chat link here).
 *
 * Read with the service role, so every check is in lib/employees/load: the
 * viewer is resolved first, the subject must be inside the viewer's scope, and
 * each section's columns are selected only for viewers allowed to see them.
 * No viewer (signed out, or a failed identity lookup) sees nothing: it used to
 * count as allowed here. A profile the viewer may not open answers 404, the
 * same as a missing one, so a link reveals nothing.
 *
 * The real name is not read here any more: the header shows the name only
 * through the viewer's visible-names mapping, like everywhere else.
 */
export default async function EmployeeProfilePage({ params, searchParams }: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ edit?: string }>
}) {
  const [{ id }, { edit }] = await Promise.all([params, searchParams])
  const user = await loadCurrentUser().catch(() => null)
  if (!user) redirect('/login')

  const result = await loadProfile(user, id)
  if (result.status !== 'ok') notFound()
  const p = result.data

  let agreements: unknown[] = []
  let clients: unknown[] = []
  let services: unknown[] = []
  if (p.caps.canManageAgreements) {
    const supabase = createTypedAdminClient()
    const [a, c, s] = await Promise.all([
      supabase.from('employee_commission_agreements').select('*').eq('employee_id', id).order('created_at', { ascending: false }),
      supabase.from('clients').select('id, name, is_active').order('name'),
      supabase.from('services').select('id, name, is_active').order('name'),
    ])
    agreements = a.data ?? []
    clients = c.data ?? []
    services = s.data ?? []
  }

  // Credit both ways. The person sees their own, without the office's notes;
  // payroll staff who may see amounts open anyone's.
  const cc = creditCaps(user)
  let credit: EmployeeCreditView | null = null
  if (p.caps.isSelf || cc.seesEveryone) {
    const read = await readEmployeeCredit(createAdminClient(), id, { withNotes: cc.seesEveryone }).catch(() => null)
    credit = {
      summary: read ? summarizeEmployeeCredit(read.lines)[0] : undefined,
      canAdd: cc.canAdd,
      gaveNotSetUp: read?.gaveNotSetUp ?? false,
      error: read ? read.error : 'Credit could not be read.',
    }
  }

  return (
    <ProfileClient
      credit={credit}
      p={p}
      initialEdit={edit === 'contact' || edit === 'work' || edit === 'personal' ? edit : null}
      agreements={agreements}
      clients={clients}
      services={services}
    />
  )
}
