import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser } from '@/lib/permissions/check'
import { shownAvatar } from '@/lib/avatars/rules'
import ProfileClient, { type MyProfile } from './profile-client'

export const dynamic = 'force-dynamic'

/**
 * My profile — a person's own details, and the one place to change their own
 * picture. Open to everyone signed in: it only ever reads the viewer's own row.
 * Read-only apart from the picture; the record itself is kept by an admin.
 */
export default async function ProfilePage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')

  const admin = createAdminClient()
  const { data } = await admin
    .from('employees')
    .select('avatar_url, phone, joined_date, emergency_contact_phone')
    .eq('id', me.employeeId)
    .maybeSingle()

  const profile: MyProfile = {
    employeeId: me.employeeId,
    cqid: me.cqid,
    email: me.email,
    designation: me.designationName,
    avatarUrl: shownAvatar(data?.avatar_url, process.env.NEXT_PUBLIC_SUPABASE_URL),
    phone: data?.phone ?? null,
    joinedDate: data?.joined_date ?? null,
    dateOfBirth: me.dateOfBirth,
    emergencyPhone: data?.emergency_contact_phone ?? null,
  }

  return <ProfileClient profile={profile} readOnly={!!me.isViewAs} />
}
