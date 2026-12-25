import { redirect } from 'next/navigation'
import { loadCurrentUser } from '@/lib/permissions/check'
import { directoryCaps } from '@/lib/employees/viewer'
import { loadDirectory, type DirectoryData } from '@/lib/employees/load'
import DirectoryClient from './directory-client'

export const dynamic = 'force-dynamic'

/**
 * People → Employees. Open to people who manage or look after staff
 * (lib/employees/viewer DIRECTORY_PERMS), not to everyone. Anyone else is sent
 * to My Profile, which every signed-in person keeps.
 */
export default async function EmployeesPage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')
  if (!directoryCaps(me).canBrowse) redirect('/dashboard/profile')

  let data: DirectoryData | null = null
  try {
    data = await loadDirectory(me)
  } catch {
    data = null
  }
  return <DirectoryClient data={data} />
}
