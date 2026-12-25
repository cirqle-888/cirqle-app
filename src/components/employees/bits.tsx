'use client'

/**
 * Small shared pieces for People → Employees: status pills, the identity line,
 * section cards and stable date labels. The directory, the quick panel, the
 * full profile and My Profile all draw people with these, so a status or a
 * name rule is decided once.
 */

import { useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import { EmployeeAvatar } from '@/components/ui/employee-avatar'
import { nameFor } from '@/lib/utils/employee-display'
import {
  ACCESS_LABEL, ACCESS_TONE, EMPLOYMENT_LABEL, EMPLOYMENT_TONE,
  type AppAccess, type Employment, type Tone,
} from '@/lib/employees/status'

const TONE_CLS: Record<Tone, string> = {
  good: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-500/20',
  neutral: 'bg-muted text-muted-foreground ring-border',
  warn: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-500/25',
  bad: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 ring-rose-500/25',
}
const DOT_CLS: Record<Tone, string> = {
  good: 'bg-emerald-500', neutral: 'bg-muted-foreground/50', warn: 'bg-amber-500', bad: 'bg-rose-500',
}

/** A small text-backed status: colour is never the only signal. */
export function StatusPill({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${TONE_CLS[tone]}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${DOT_CLS[tone]}`} />
      {children}
    </span>
  )
}

export function EmploymentPill({ value }: { value: Employment }) {
  return <StatusPill tone={EMPLOYMENT_TONE[value]}>{EMPLOYMENT_LABEL[value]}</StatusPill>
}

export function AccessPill({ value, title }: { value: AppAccess; title?: string }) {
  return <StatusPill tone={ACCESS_TONE[value]} title={title}>{ACCESS_LABEL[value]}</StatusPill>
}

/**
 * Avatar, the name this viewer may see (else the CQID) and the CQID. The
 * avatar never gets a name for initials or alt text, only the CQID.
 */
export function EmployeeIdentity({ cqid, avatarUrl, size = 36, sub }: { cqid: string; avatarUrl: string | null; size?: number; sub?: ReactNode }) {
  const shown = nameFor(cqid)
  return (
    <span className="flex min-w-0 items-center gap-3">
      <EmployeeAvatar avatarUrl={avatarUrl} cqid={cqid} size={size} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium text-foreground">{shown}</span>
        <span className="block truncate text-xs text-muted-foreground">{shown !== cqid ? cqid : sub ?? null}{shown !== cqid && sub ? <> · {sub}</> : null}</span>
      </span>
    </span>
  )
}

/** Copy a CQID. `iconOnly` when the CQID is already the visible label beside it. */
export function CopyCqid({ cqid, iconOnly = false }: { cqid: string; iconOnly?: boolean }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={() => { void navigator.clipboard?.writeText(cqid).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }) }}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      aria-label={`Copy ${cqid}`}
    >
      {!iconOnly && cqid}
      {done ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
      <span className="sr-only" aria-live="polite">{done ? 'Copied' : ''}</span>
    </button>
  )
}

export function SectionCard({ id, title, action, children, hint }: { id?: string; title: string; action?: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  )
}

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-border">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-4 py-2 text-sm">
          <dt className="shrink-0 text-muted-foreground">{label}</dt>
          <dd className={`min-w-0 text-right ${value == null || value === '' ? 'text-muted-foreground' : 'text-foreground'}`}>
            {value == null || value === '' ? 'Not added' : value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2 Mar 2024" from a stored YYYY-MM-DD, read as a calendar date (no timezone shift). */
export function dateLabel(iso: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  if (!m) return null
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`
}

/** Birthday without the year, for viewers who should not see the birth year. */
export function birthdayLabel(iso: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : null
}

/** "1 year 4 months" since a stored YYYY-MM-DD. */
export function tenureLabel(iso: string | null | undefined, today = new Date()): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  if (!m) return null
  let months = (today.getFullYear() - Number(m[1])) * 12 + (today.getMonth() + 1 - Number(m[2]))
  if (today.getDate() < Number(m[3])) months -= 1
  if (months < 0) return 'Starts later'
  if (months === 0) return 'Less than a month'
  const y = Math.floor(months / 12), mo = months % 12
  return [y ? `${y} year${y > 1 ? 's' : ''}` : '', mo ? `${mo} month${mo > 1 ? 's' : ''}` : ''].filter(Boolean).join(' ')
}

/** "Expires in 3 days" / "Expired 2 days ago" for invitations. */
export function expiryLabel(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  const days = Math.round((t - now) / 86_400_000)
  if (t > now) return days <= 0 ? 'Expires today' : `Expires in ${days} day${days > 1 ? 's' : ''}`
  return days === 0 ? 'Expired today' : `Expired ${-days} day${-days > 1 ? 's' : ''} ago`
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24); if (d < 30) return `${d} day${d > 1 ? 's' : ''} ago`
  const dt = new Date(iso)
  return `${dt.getDate()} ${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`
}

export const btn = {
  primary: 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
  secondary: 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
  ghost: 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
  danger: 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-500/10 dark:text-rose-300 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/40',
}

export const inputCls = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-primary/30 aria-[invalid=true]:border-rose-500'
