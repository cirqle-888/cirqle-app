'use client'

/**
 * The top of a person's profile: identity, status and the one useful next
 * step. The full profile page and the directory's quick panel both render
 * this, so the two never disagree.
 */

import Link from 'next/link'
import { MessageCircle } from 'lucide-react'
import { EmployeeAvatar } from '@/components/ui/employee-avatar'
import { nameFor } from '@/lib/utils/employee-display'
import type { ProfileData } from '@/lib/employees/load'
import {
  AccessPill, CopyCqid, EmploymentPill, birthdayLabel, dateLabel, expiryLabel, tenureLabel, btn,
} from './bits'

export function ProfileHeader({ p, compact = false, actions }: { p: ProfileData; compact?: boolean; actions?: React.ReactNode }) {
  const shown = nameFor(p.cqid)
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <EmployeeAvatar avatarUrl={p.avatarUrl} cqid={p.cqid} size={compact ? 48 : 60} rounded="xl" />
        <div className="min-w-0">
          <h2 className={`flex items-center gap-1 truncate font-semibold tracking-tight ${compact ? 'text-base' : 'text-lg'}`}>{shown}{shown === p.cqid && <CopyCqid cqid={p.cqid} iconOnly />}</h2>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            {shown !== p.cqid && <CopyCqid cqid={p.cqid} />}
            <span className="truncate">{p.designation?.name ?? 'No designation'}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <EmploymentPill value={p.employment} />
            <AccessPill value={p.access} title={p.warnings.join(' ')} />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {p.dmConversationId && (
          <Link href={`/dashboard/chat?c=${p.dmConversationId}`} className={btn.secondary}>
            <MessageCircle className="h-4 w-4" aria-hidden /> Message
          </Link>
        )}
        {actions}
      </div>
    </div>
  )
}

/** One plain sentence on what needs doing next, or nothing. */
export function nextStepText(p: ProfileData): string | null {
  if (p.employment === 'archived') return p.caps.canArchive ? 'Archived. Restore to bring them back with the same CQID.' : 'Archived.'
  const pending = p.corrections?.find(c => c.status === 'pending')
  if (pending && p.caps.canReview) return 'They asked to correct their details. Review the request.'
  if (p.warnings.length && (p.caps.canInvite || p.caps.canArchive)) return p.warnings[0]
  if (p.access === 'invite_expired' && p.caps.canInvite) return 'Their invitation expired. Make a new link.'
  if (p.access === 'invite_pending' && p.caps.canInvite) return `Invitation sent. ${expiryLabel(p.inviteExpiresAt) ?? ''}`.trim()
  if (!p.designation && p.caps.canAssignDesignation) return 'Give them a designation so their access is clear.'
  if (!p.isAdminDesignation && !p.assignments.categories.length && !p.assignments.direct.length && p.caps.canEdit) {
    return 'No department or service yet, so they see only their own work.'
  }
  return null
}

export function OverviewFacts({ p }: { p: ProfileData }) {
  const rows: [string, React.ReactNode][] = [
    ['Designation', p.designation?.name ?? null],
    ['Joined', p.joinedDate ? `${dateLabel(p.joinedDate)} · ${tenureLabel(p.joinedDate)}` : null],
    ['Department', p.assignments.categories.map(c => c.name).join(', ') || null],
  ]
  if (p.contact) {
    rows.push(['Work email', p.contact.email])
    rows.push(['Phone', p.contact.phone])
  }
  if (p.personal) {
    // The year is part of the record; it shows to people who may see personal details.
    rows.push(['Birthday', p.caps.isSelf || p.caps.canSeePersonal ? dateLabel(p.personal.dateOfBirth) : birthdayLabel(p.personal.dateOfBirth)])
  }
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className={`truncate ${v ? '' : 'text-muted-foreground'}`}>{v || 'Not added'}</dd>
        </div>
      ))}
    </dl>
  )
}
