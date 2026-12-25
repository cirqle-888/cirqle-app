'use client'

/**
 * What an approved design bubble shows about social publishing: a compact
 * Schedule action, or once saved, the confirmed schedule with destination
 * icons and Manage. Shown only to people with social access; a reviewer or
 * a client sees the plain Approved badge and nothing else.
 */

import { useEffect } from 'react'
import { CalendarClock, AlertTriangle, CheckCircle2, Loader2, Hand } from 'lucide-react'
import { InstagramIcon, FacebookIcon } from '@/components/social-hub/platform-icon'
import { formatWhen } from '@/lib/social-publish/time'
import type { BubbleStatus } from '@/lib/social-publish/service'
import { openSheetFor, usePublishState, want } from './status-store'

const TONE: Record<BubbleStatus['state'], string> = {
  draft: 'bg-muted text-muted-foreground',
  needs_approval: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  scheduled: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  processing: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  checking: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  published: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  partly_published: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  needs_attention: 'bg-red-500/15 text-red-700 dark:text-red-300',
  needs_review: 'bg-red-500/15 text-red-700 dark:text-red-300',
  manual: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
}

export function PublishChip({ messageId }: { messageId: string }) {
  const { statuses, perms } = usePublishState()
  useEffect(() => { want(messageId) }, [messageId])
  const status = statuses[messageId]
  if (!perms || (!perms.prepare && !perms.view)) return null
  if (status === undefined) return null

  if (!status) {
    if (!perms.prepare) return null
    return (
      <button type="button" onClick={e => openSheetFor(messageId, e.currentTarget)}
        className="mt-1.5 ml-1 inline-flex min-h-8 items-center gap-1 rounded-full border border-violet-400/50 bg-background/70 px-2.5 py-0.5 text-[11px] font-semibold text-violet-700 hover:bg-violet-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:text-violet-300">
        <CalendarClock className="h-3.5 w-3.5" aria-hidden /> Schedule
      </button>
    )
  }

  const Icon = status.state === 'published' ? CheckCircle2
    : status.state === 'processing' || status.state === 'checking' ? Loader2
      : status.state === 'manual' ? Hand
        : ['needs_attention', 'needs_review', 'partly_published'].includes(status.state) ? AlertTriangle : CalendarClock
  const when = status.at && ['scheduled', 'needs_approval', 'draft'].includes(status.state)
    ? ` · ${formatWhen(new Date(status.at), status.timezone, new Date())}` : ''
  return (
    <span className="mt-1.5 inline-flex flex-wrap items-center gap-1.5" role="status">
      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${TONE[status.state]}`}>
        <Icon className={`h-3.5 w-3.5 ${status.state === 'processing' || status.state === 'checking' ? 'animate-spin' : ''}`} aria-hidden />
        {status.label}{when}
        <span className="ml-0.5 inline-flex items-center gap-0.5" aria-label={status.platforms.map(p => (p === 'instagram' ? 'Instagram' : 'Facebook')).join(' and ')}>
          {status.platforms.includes('instagram') && <InstagramIcon className="h-3 w-3" />}
          {status.platforms.includes('facebook_page') && <FacebookIcon className="h-3 w-3" />}
        </span>
      </span>
      <button type="button" onClick={e => openSheetFor(messageId, e.currentTarget)}
        className="min-h-8 rounded-full px-2 text-[11px] font-semibold underline underline-offset-2 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500">
        Manage
      </button>
    </span>
  )
}
