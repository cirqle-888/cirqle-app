'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Header from '@/components/layout/header'
import { AvatarPicker, EmployeeAvatar } from '@/components/ui/employee-avatar'
import { uploadMyAvatar } from '@/lib/avatars/upload'
import { updateEmployeeAvatar } from '../settings/employee-actions'
import { CorrectionsSection } from '@/components/employees/corrections-section'
import type { CorrectionView } from '@/lib/employees/load'

export interface MyProfile {
  employeeId: string
  cqid: string
  email: string
  designation: string | null
  avatarUrl: string | null
  phone: string | null
  joinedDate: string | null
  dateOfBirth: string | null
  emergencyPhone: string | null
  emergencyName: string | null
  corrections: CorrectionView[]
}

function dateLabel(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
}

export default function ProfileClient({ profile, readOnly }: { profile: MyProfile; readOnly: boolean }) {
  const router = useRouter()
  const [saved, setSaved] = useState<string | null>(profile.avatarUrl)
  const [value, setValue] = useState<string | null>(profile.avatarUrl)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const res = await updateEmployeeAvatar(profile.employeeId, value)
      if (!res.ok) { setError(res.error ?? 'Could not save your picture. Try again.'); return }
      setSaved(value)
      setEditing(false)
      router.refresh()
    } catch { setError('Could not save your picture. Try again.') }
    finally { setSaving(false) }
  }

  const rows: [string, string | null][] = [
    ['CQID', profile.cqid],
    ['Designation', profile.designation],
    ['Email', profile.email],
    ['Phone', profile.phone],
    ['Joined', dateLabel(profile.joinedDate)],
    ['Date of birth', dateLabel(profile.dateOfBirth)],
    ['Emergency contact', profile.emergencyName],
    ['Emergency phone', profile.emergencyPhone],
  ]

  return (
    <>
      <Header title="My profile" />
      <div className="mx-auto w-full max-w-2xl space-y-4 p-4 md:p-6">
        <section className="rounded-2xl border border-border bg-card p-5">
          <div className="flex items-center gap-4">
            <EmployeeAvatar avatarUrl={saved} cqid={profile.cqid} size={72} />
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold tracking-tight">{profile.cqid}</p>
              {profile.designation && <p className="truncate text-sm text-muted-foreground">{profile.designation}</p>}
            </div>
            {!readOnly && !editing && (
              <button onClick={() => { setValue(saved); setEditing(true) }}
                className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted">
                Change picture
              </button>
            )}
          </div>

          {editing && (
            <div className="mt-5 border-t border-border pt-5">
              <AvatarPicker value={value} onChange={setValue} cqid={profile.cqid} onUpload={uploadMyAvatar} />
              <p className="mt-3 text-xs text-muted-foreground">
                Optional. Your picture shows beside your messages in chat. A photo is cropped to a square and made small on this device before it is uploaded.
              </p>
              {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
              <div className="mt-4 flex justify-end gap-2">
                <button onClick={() => { setEditing(false); setError(null) }} className="rounded-lg px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground">Cancel</button>
                <button onClick={() => void save()} disabled={saving || value === saved}
                  className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
              </div>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="text-sm font-semibold">My details</h2>
          <dl className="mt-3 divide-y divide-border">
            {rows.map(([label, text]) => (
              <div key={label} className="flex items-baseline justify-between gap-4 py-2.5 text-sm">
                <dt className="shrink-0 text-muted-foreground">{label}</dt>
                <dd className={`min-w-0 truncate text-right ${text ? '' : 'text-muted-foreground'}`}>{text ?? 'Not added'}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">These are kept by your admin. If something is wrong, request a correction below.</p>
        </section>

        <CorrectionsSection
          mode="self"
          corrections={profile.corrections}
          readOnly={readOnly}
          current={{ phone: profile.phone, dateOfBirth: profile.dateOfBirth, emergencyName: profile.emergencyName, emergencyPhone: profile.emergencyPhone }}
        />
      </div>
    </>
  )
}
