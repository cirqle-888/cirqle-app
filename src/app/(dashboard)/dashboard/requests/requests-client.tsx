'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import Header from '@/components/layout/header'
import {
  DndContext, DragOverlay, closestCenter, pointerWithin, MouseSensor, TouchSensor, useSensor, useSensors,
  useDraggable, useDroppable, type DragEndEvent,
} from '@dnd-kit/core'
import { planBoardMove, type BoardColumn, type BoardTaskStatus } from '@/lib/requests/board-move'
import {
  SortableContext, verticalListSortingStrategy,
  useSortable, arrayMove,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { OverflowMenu } from '@/components/ui/overflow-menu'
import { ActiveFilterChips } from '@/components/ui/active-filter-chips'
import { TokenizedSearch, type SearchFacet } from '@/components/ui/tokenized-search'
import { recordMatchesFacets, type FacetFieldDef } from '@/lib/search/match-facets'
import { useToast, ToastContainer } from '@/components/ui/toast'
import { usePrivacy } from '@/contexts/privacy-context'
import { OFFER_STUDIO_URL, isExternalHref } from '@/lib/offers/studio'
import { usePermissions } from '@/contexts/permission-context'
import Combobox from '@/components/ui/combobox'
import dynamic from 'next/dynamic'
import { clientPickerSub } from '@/lib/clients/draft'
import ContentBriefFields from '@/components/content-brief/content-brief-fields'
import ContentBriefView from '@/components/content-brief/content-brief-view'
import { EMPTY_BRIEF_DRAFT, asContentBrief, type ContentBriefDraft } from '@/lib/content-brief'
import { predictTask } from '@/lib/requests/predict-task'
import { useFormDraft } from '@/lib/drafts/use-form-draft'
import { DraftRecoveryBanner, DraftSavedHint } from '@/components/ui/draft-recovery'
const QuickCreateClientModal = dynamic(() => import('@/components/tasks/quick-create-modals').then(m => m.QuickCreateClientModal), { ssr: false })
import {
  Inbox, AlertTriangle, ChevronRight, Clock, Link2, Loader2, Play,
  CalendarDays, Save, CheckCircle2, X, Flag,
  Search, Plus, UserRound, List, LayoutGrid, Link as LinkIcon, ExternalLink, GripVertical, Share2, RefreshCw, Sparkles,
  BadgePercent, Megaphone, ChevronDown, ListChecks, Building2, Tag,
  FolderOpen, MoreHorizontal, Send, Pencil, MessageCircle, Trash2,
} from 'lucide-react'
import { TitleAutocomplete } from '@/components/tasks/title-autocomplete'
import {
  CLIENT_STATUS_LABEL, STATUS_CHIP, PRIORITY_CHIP, NEW_REQUEST_STATUSES, refLabel, type RequestStatus,
} from '@/lib/requests/core'
import {
  setRequestStatusAction, markRequestViewed, getRequestTimeline,
  postExternalUpdate, updateInternalNotes, markRevisionAddressed, postRequestNote,
  assignRequestEmployee, createManualRequest, searchTasksForLink, linkRequestToTask,
  reorderStaffPriority, bulkSetRequestStatus, bulkAssignRequestEmployee,
  updateRequestTitle, moveRequestTaskOnBoard, deleteRequests,
} from './actions'
import { DiscussButton } from '@/components/chat/discuss-button'
import { CampaignCard } from '@/components/campaigns/campaign-card'
import { useBatchSelection } from '@/lib/hooks/use-batch-selection'
import { BatchActionBar, type BatchAction } from '@/components/ui/batch-action-bar'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { requestDeleteBlocker, deleteRequestsWarning, DELETE_LIMIT, type LinkedTaskFacts } from '@/lib/requests/delete-rules'
import { BulkOutcomeBar } from '@/components/ui/bulk-outcome-bar'
import { describeBulkPlan, summariseBulkOutcome, type BulkReport } from '@/lib/bulk/outcome'
import { listTemplates, previewTemplateRun, runTemplate } from '@/lib/templates/actions'
import { templatesFor, BUILTIN_PREFIX, type TaskTemplate, type TemplatePlan } from '@/lib/templates/model'

/** The built-in that this panel used to be hard-coded to. */
const BRAND_ONBOARDING_TEMPLATE_ID = `${BUILTIN_PREFIX}brand-onboarding`
import { formatDate } from '@/lib/utils/format-date'
import {
  CHECKLIST_HINT, CHECKLIST_LABEL,
  REQUEST_KIND_CHECKLIST, REQUEST_KIND_REQUEST, isChecklistRequest,
} from '@/lib/requests/kind'
import { todayISO } from '@/lib/utils/local-date'
import Select from '@/components/ui/select'
import {
  DUE_TEXT_TONE, GROUP_BY_OPTIONS, dueSummary, dueText, groupRows, type GroupBy,
} from '@/lib/requests/grouping'
import { useStoredChoice } from '@/lib/hooks/use-stored-choice'

// Task-driven 5-stage flow. Request status mirrors the linked task (see
// requestStatusFromTask): New → On Going → Under Review → Completed → Cancelled.
// under_review/approved are legacy pre-start states folded into "New".
const TABS: { key: string; label: string; statuses: string[] }[] = [
  { key: 'all',       label: 'All',                  statuses: ['submitted', 'under_review', 'approved', 'started', 'in_progress', 'waiting_for_content', 'revision_requested', 'delivered', 'completed', 'rejected', 'cancelled'] },
  { key: 'new',       label: 'New',                  statuses: NEW_REQUEST_STATUSES },
  { key: 'ongoing',   label: 'On Going',             statuses: ['started', 'in_progress', 'waiting_for_content', 'revision_requested'] },
  { key: 'review',    label: 'Under Review',         statuses: ['delivered'] },
  { key: 'completed', label: 'Completed',            statuses: ['completed'] },
  { key: 'rejected',  label: 'Rejected / Cancelled', statuses: ['rejected', 'cancelled'] },
  { key: 'archived',  label: 'Archived',             statuses: ['archived'] },
]

const SORTABLE_TABS = new Set(['new', 'ongoing'])

// Reject / Cancel tucked into the request popup's ⋯ menu, so the visible
// buttons only ever move work forward.
const DESTRUCTIVE = new Set<string>(['rejected', 'cancelled'])
// Where someone expects to find Delete: a closed request that has to be kept
// still shows it, greyed out, with the reason.
const CLOSED = new Set<string>(['rejected', 'cancelled', 'archived'])
const SECTION_LABEL = 'text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70 mb-1.5'

// Filter dropdowns share one look; a filter that's narrowing the list gets a
// tinted border so it's obvious why rows are missing.
const FILTER_SELECT = 'h-9 flex-1 min-w-[130px] max-w-[220px] bg-card border border-border rounded-lg px-3 text-[13px] text-foreground focus:outline-none focus:border-violet-500/50 focus:ring-2 focus:ring-violet-500/15 transition-colors'
const FILTER_SELECT_ON = 'border-violet-500/50 bg-violet-500/5'

/**
 * The "New Request" button is the single front door for creating ANY kind of
 * request. Each entry either opens the inline design-request form ('form') or
 * routes to that module's own creation flow. To add an upcoming request type,
 * append an entry here (use `soon: true` until its module ships).
 */
const NEW_REQUEST_TYPES: {
  key: string
  label: string
  description: string
  icon: typeof Inbox
  action: { kind: 'form' } | { kind: 'href'; href: string } | { kind: 'onboarding' }
  soon?: boolean
}[] = [
  { key: 'design',      label: 'Design Request',       description: 'A poster, post or creative for a client', icon: Inbox,        action: { kind: 'form' } },
  { key: 'onboarding',  label: 'New Brand Setup',      description: 'Facebook, Instagram and Meta setup checklist', icon: ListChecks, action: { kind: 'onboarding' } },
  // Offer lists are prepared in Offer Studio, a separate app — opens in a new tab.
  { key: 'offer',       label: 'Offer Flyer',          description: 'Opens Offer Studio to prepare the offer list', icon: BadgePercent, action: { kind: 'href', href: OFFER_STUDIO_URL } },
  { key: 'advertising', label: 'Advertising Campaign', description: 'Paid ads brief and budget',                icon: Megaphone,    action: { kind: 'href', href: '/dashboard/advertising/new' } },
  { key: 'calendar',    label: 'Calendar Plan',        description: 'Plan a month of social posts', icon: CalendarDays, action: { kind: 'href', href: '/dashboard/social-calendar' } },
]

/** Stage ordering for the "All" tab — active work on top, Completed/closed at
 *  the bottom. Within the same stage, priority_rank still decides order. */
const STATUS_SORT_RANK: Record<string, number> = {
  submitted: 0, under_review: 0, approved: 0,
  started: 1, in_progress: 1, waiting_for_content: 1, revision_requested: 1,
  delivered: 2,
  completed: 3,
  rejected: 4, cancelled: 4,
  archived: 5,
}

const STATUS_LABEL: Record<string, string> = {
  ...CLIENT_STATUS_LABEL,
  rejected: 'Rejected', archived: 'Archived',
}

/**
 * Manual override transitions. Status is normally TASK-DRIVEN — these are only
 * surfaced when a request has NO linked task (pre-start Reject/Cancel, or the
 * rare exception that's tracked outside the Tasks page). Once a task is linked
 * the menu is hidden and the request mirrors the task automatically.
 */
const TRANSITIONS: Record<string, { to: RequestStatus; label: string }[]> = {
  submitted:           [{ to: 'rejected', label: 'Reject' }, { to: 'cancelled', label: 'Cancel' }],
  under_review:        [{ to: 'rejected', label: 'Reject' }, { to: 'cancelled', label: 'Cancel' }],
  approved:            [{ to: 'rejected', label: 'Reject' }, { to: 'cancelled', label: 'Cancel' }],
  started:             [{ to: 'delivered', label: 'Mark Under Review' }, { to: 'completed', label: 'Mark Completed' }, { to: 'cancelled', label: 'Cancel' }],
  in_progress:         [{ to: 'delivered', label: 'Mark Under Review' }, { to: 'completed', label: 'Mark Completed' }, { to: 'cancelled', label: 'Cancel' }],
  waiting_for_content: [{ to: 'delivered', label: 'Mark Under Review' }, { to: 'completed', label: 'Mark Completed' }, { to: 'cancelled', label: 'Cancel' }],
  revision_requested:  [{ to: 'delivered', label: 'Mark Under Review' }, { to: 'completed', label: 'Mark Completed' }, { to: 'cancelled', label: 'Cancel' }],
  delivered:           [{ to: 'completed', label: 'Mark Completed' }, { to: 'cancelled', label: 'Cancel' }],
  completed:           [{ to: 'in_progress', label: 'Reopen' }],
  rejected:            [],
  archived:            [{ to: 'submitted', label: 'Unarchive' }],
  cancelled:           [],
}

const fmtDate = formatDate
const fmtDT = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const ago = (d: string) => {
  const h = Math.floor((Date.now() - new Date(d).getTime()) / 3600000)
  if (h < 1) return 'just now'
  if (h < 24) return `${h}h ago`
  const days = Math.floor(h / 24)
  return `${days}d ago`
}

const VIS_CHIP: Record<string, string> = {
  internal: 'bg-secondary text-muted-foreground border-border',
  client:   'bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/25',
  agency:   'bg-blue-500/12 text-blue-400 border-blue-500/25',
}

function activityText(a: any): string {
  const d = a.detail || {}
  switch (a.action) {
    case 'submitted':             return `Submitted “${d.title || ''}”`
    case 'status_changed':        return `Status: ${STATUS_LABEL[d.to] || d.to}${d.from ? ` (was ${STATUS_LABEL[d.from] || d.from})` : ''}`
    case 'link_added':            return `Added link — ${d.label || d.url || ''}`
    case 'field_changed':         return `Changed ${d.field || 'a field'}${d.field === 'remarks' ? '' : ` (${d.from ?? '—'} → ${d.to ?? '—'})`}`
    case 'revision_requested':    return `Revision requested${d.message ? ` — “${d.message}”` : ''}`
    case 'note':                  return d.message || 'Update posted'
    case 'promoted':              return `Promoted → Task #${d.task_number ?? ''}`
    case 'internal_note_updated': return 'Internal notes updated'
    // Older rows stored a real name here. Only a CQID is ever shown.
    case 'assigned':              return `Assigned to ${/^CQID\d+$/i.test(String(d.employee_name || '')) ? d.employee_name : 'an employee'}`
    case 'board_moved':           return `Moved on the board — Task #${d.task_number ?? ''} → ${TASK_STATUS_WORD[d.to] || d.to}`
    case 'unassigned':            return 'Assignment cleared'
    default:                      return String(a.action).replace(/_/g, ' ')
  }
}

const hasNewExternal = (r: any) =>
  r.last_external_activity_at && (!r.last_staff_viewed_at || r.last_external_activity_at > r.last_staff_viewed_at)

const EMPTY_NEW = {
  clientId: '', title: '', isPlanned: false, serviceId: '',
  priority: 'normal', dueDate: '', assignedEmployeeId: '', estimatedValue: '',
  // The shared Content Brief (caption, images, notes, links) — the same block
  // the Social Calendar's "Plan an item" uses. See lib/content-brief.
  brief: { ...EMPTY_BRIEF_DRAFT } as ContentBriefDraft,
  // Complimentary / setup work: assigned and tracked, never a task, never
  // billed, never shown to the client. See lib/requests/kind.
  isChecklist: false,
}

type NewRequestForm = typeof EMPTY_NEW

/**
 * A fresh blank form.
 *
 * `EMPTY_NEW` is a module constant, so assigning it directly handed every
 * reset the *same* nested brief object. A factory also gives the draft layer
 * something to compare an in-progress form against.
 */
const emptyNewRequest = (): NewRequestForm => ({ ...EMPTY_NEW, brief: { ...EMPTY_BRIEF_DRAFT } })

/**
 * Has the user actually started a request?
 *
 * The form opens with a default priority and an empty brief, so a structural
 * "any field filled?" test would call an untouched form a draft and offer it
 * back on every visit.
 */
function newRequestStarted(f: NewRequestForm): boolean {
  if (f.clientId || f.title.trim() || f.serviceId) return true
  if (f.dueDate || f.assignedEmployeeId || f.estimatedValue) return true
  if (f.priority !== EMPTY_NEW.priority || f.isPlanned || f.isChecklist) return true
  const b = f.brief
  return !!(b.contentType || b.caption.trim() || b.notes.trim()
    || b.captionCanvas || b.referenceImages.length || b.links.length)
}

const inrFmt = (n: number) =>
  '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 0 })

/**
 * Statuses that still represent work somebody has to do. What "carrying five
 * jobs" means — finished work is not a load.
 */
const OPEN_LOAD_STATUSES = [
  'submitted', 'under_review', 'approved',
  'started', 'in_progress', 'waiting_for_content', 'revision_requested', 'delivered',
]

/** Status buckets for the by-client board summary (new / active / done). */
const PENDING_STATUSES: string[] = NEW_REQUEST_STATUSES
const ACTIVE_STATUSES  = ['started', 'in_progress', 'waiting_for_content', 'revision_requested', 'delivered']
const DONE_STATUSES    = ['completed']

const URL_LINE = /^https?:\/\/\S+$/i
const IMAGE_URL = /\.(jpe?g|png|webp|gif|avif)(\?\S*)?$/i

/**
 * A request brief as written, except that bare URLs on their own line become
 * something usable: image links render as thumbnails (the Social Calendar
 * pushes "Reference images:" as a list of storage URLs), other links as
 * clickable links — instead of a wall of raw https://… text.
 */
function BriefText({ text }: { text: string }) {
  const lines = text.split('\n')
  const images: string[] = []
  const out: React.ReactNode[] = []
  let buf: string[] = []
  const flush = (k: number) => {
    const t = buf.join('\n').replace(/\n+$/, '')
    if (t.trim()) out.push(<p key={`t${k}`} className="whitespace-pre-wrap text-sm text-foreground/90 leading-relaxed">{t}</p>)
    buf = []
  }
  lines.forEach((raw, i) => {
    const line = raw.trim()
    if (URL_LINE.test(line)) {
      flush(i)
      if (IMAGE_URL.test(line)) { images.push(line); return }
      out.push(
        <a key={`u${i}`} href={line} target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 max-w-full text-sm text-blue-600 dark:text-blue-400 hover:underline">
          <Link2 className="w-3.5 h-3.5 shrink-0" /><span className="truncate">{line.replace(/^https?:\/\//, '')}</span>
        </a>,
      )
      return
    }
    // "Reference images:" label lines right before the thumbnails are dropped
    // — the thumbnails speak for themselves.
    if (/^reference images:?$/i.test(line) && lines.slice(i + 1).some(l => IMAGE_URL.test(l.trim()))) return
    buf.push(raw)
  })
  flush(lines.length)
  return (
    <div className="space-y-2">
      {out}
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {images.map((src, i) => (
            <a key={i} href={src} target="_blank" rel="noreferrer" title="Open reference image"
              className="block w-24 h-24 rounded-lg overflow-hidden border border-border bg-secondary hover:ring-2 hover:ring-violet-500/40 transition">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={`Reference ${i + 1}`} loading="lazy" className="w-full h-full object-cover" />
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

/** Small amber pill flagging an unread client/agency update on a row. */
function UpdatePill({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-700 border border-amber-500/25 dark:text-amber-300 shrink-0 whitespace-nowrap">
      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />{label}
    </span>
  )
}

const TASK_STATUS_WORD: Record<string, string> = {
  in_progress: 'On Going', delivered: 'Under Review', done: 'Completed', cancelled: 'Cancelled',
}

/** A status column on the board that a card can be dropped into. */
function BoardDropZone({ id, enabled, className, title, children }: {
  id: string; enabled: boolean; className: string; title?: string; children: React.ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled: !enabled })
  return (
    <div ref={setNodeRef} title={title}
      className={`${className}${isOver ? ' ring-2 ring-violet-500/50 bg-violet-500/5' : ''}`}>
      {children}
    </div>
  )
}

/** A card a manager can drag to another status column. Taps still open it. */
function BoardDragCard({ id, enabled, children }: { id: string; enabled: boolean; children: React.ReactNode }) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id, disabled: !enabled })
  return (
    <div ref={setNodeRef} {...(enabled ? listeners : {})}
      className={enabled ? 'touch-manipulation' : undefined}
      style={{ opacity: isDragging ? 0.35 : undefined }}>
      {children}
    </div>
  )
}

function SortableListItem({ id, disabled, children }: {
  id: string
  disabled?: boolean
  children: (handle: React.ReactNode) => React.ReactNode
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.55 : undefined,
        zIndex: isDragging ? 10 : undefined,
        position: isDragging ? 'relative' : undefined,
      }}
    >
      {children(
        disabled ? null : (
          <div
            {...attributes} {...listeners}
            className="cursor-grab active:cursor-grabbing p-1.5 text-muted-foreground/30 hover:text-muted-foreground/60 transition-colors touch-none select-none"
            title="Drag to reorder"
          >
            <GripVertical className="w-4 h-4" />
          </div>
        )
      )}
    </div>
  )
}

function getShareStatusStyle(status: string): React.CSSProperties {
  const map: Record<string, React.CSSProperties> = {
    submitted:           { color: '#60a5fa', borderColor: 'rgba(96,165,250,0.4)',  background: 'rgba(59,130,246,0.12)' },
    under_review:        { color: '#fbbf24', borderColor: 'rgba(251,191,36,0.4)',  background: 'rgba(245,158,11,0.12)' },
    approved:            { color: '#a78bfa', borderColor: 'rgba(167,139,250,0.4)', background: 'rgba(124,58,237,0.12)' },
    started:             { color: '#4ade80', borderColor: 'rgba(74,222,128,0.4)',  background: 'rgba(34,197,94,0.12)' },
    in_progress:         { color: '#4ade80', borderColor: 'rgba(74,222,128,0.4)',  background: 'rgba(34,197,94,0.12)' },
    waiting_for_content: { color: '#fb923c', borderColor: 'rgba(251,146,60,0.4)',  background: 'rgba(234,88,12,0.12)' },
    revision_requested:  { color: '#f472b6', borderColor: 'rgba(244,114,182,0.4)', background: 'rgba(219,39,119,0.12)' },
    completed:           { color: '#34d399', borderColor: 'rgba(52,211,153,0.4)',  background: 'rgba(16,185,129,0.12)' },
    delivered:           { color: '#c4b5fd', borderColor: 'rgba(167,139,250,0.4)', background: 'rgba(124,58,237,0.12)' },
  }
  return map[status] || { color: '#9ca3af', borderColor: 'rgba(156,163,175,0.4)', background: 'rgba(107,114,128,0.12)' }
}

export default function RequestsClient({
  migrated, initialRequests, perms, clients: clientsProp = [], employees = [], services = [],
  servicePricing = [], offerCampaigns = [], initialFocusId = null, canOpenWhatsApp = false,
}: {
  migrated: boolean
  initialRequests: any[]
  /** value = may see money (billing.view_amounts): pipeline value, estimated values. */
  perms: { review: boolean; start: boolean; manage: boolean; activity: boolean; value?: boolean; delete?: boolean }
  clients?: { id: string; name: string; code?: string | null; drive_folder_link?: string | null; is_draft?: boolean | null }[]
  employees?: { id: string; cqid?: string | null }[]
  services?: { id: string; name: string }[]
  servicePricing?: { client_id: string; service_id: string; price: number | null }[]
  /** Offer-campaign submissions — shown in the same inbox as a different request type. */
  offerCampaigns?: any[]
  initialFocusId?: string | null
  /** May open WhatsApp chats — an admin, or someone a chat is shared with (same rule as whatsapp/page.tsx). */
  canOpenWhatsApp?: boolean
}) {
  const router = useRouter()
  // Assigned-employee names respect the global privacy lock — name only when unlocked, else CQID.
  const { dn } = usePrivacy()
  const { can } = usePermissions()

  // Inline "Add client" in the New Request form — including DRAFT (trial)
  // clients for prospects who asked for trial creatives. clients.create_draft
  // alone ⇒ every add is a draft; real clients need clients.create.
  const canAddRealClient = can('clients.create') || can('settings.access')
  const canAddClient = canAddRealClient || can('clients.create_draft')
  const canManageRequests = can('requests.manage')
  const [addedClients, setAddedClients] = useState<NonNullable<typeof clientsProp>>([])
  const [quickClient, setQuickClient] = useState<string | null>(null)
  const clients = useMemo(() => [...addedClients, ...clientsProp], [addedClients, clientsProp])
  const { toasts, dismiss, success, error: toastError } = useToast()
  const [requests, setRequests] = useState(initialRequests)
  const [tab, setTab] = useState('new')
  const [open, setOpen] = useState<any | null>(null)
  // Inline title editing in the detail drawer: null = not editing.
  const [titleDraft, setTitleDraft] = useState<string | null>(null)
  const [savingTitle, setSavingTitle] = useState(false)
  // Titles already on the page: instant suggestions and "Did you mean" for the
  // title box, even for staff without the task permissions its server lookup needs.
  const requestTitles = useMemo(
    () => [...new Set(requests.map((r: any) => (r.title || '').trim()).filter(Boolean))] as string[],
    [requests])
  const [timeline, setTimeline] = useState<any[]>([])
  const [revisions, setRevisions] = useState<any[]>([])
  const [tlLoading, setTlLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [updateMsg, setUpdateMsg] = useState('')
  const [notes, setNotes] = useState('')
  const [noteMsg, setNoteMsg] = useState('')
  const [composeMode, setComposeMode] = useState<'reply' | 'note'>('reply')
  const [moreOpen, setMoreOpen] = useState(false)

  // Filters + staff-created request modal
  const [searchFacets, setSearchFacets] = useState<SearchFacet[]>([])
  const [searchDraft, setSearchDraft] = useState('')
  const activeFacets = useMemo<SearchFacet[]>(
    () => searchDraft.trim() ? [...searchFacets, { field: 'any', op: 'contains' as const, text: searchDraft.trim() }] : searchFacets,
    [searchFacets, searchDraft],
  )
  const REQUEST_FIELDS: Record<string, FacetFieldDef> = useMemo(() => ({
    title:  { type: 'text', get: (r: any) => r.title },
    client: { type: 'text', get: (r: any) => r.client?.name },
    agency: { type: 'text', get: (r: any) => r.agency?.name },
    ref:    { type: 'text', get: (r: any) => refLabel(r.ref_no) },
    assignee: { type: 'text', get: (r: any) => r.assigned_employee?.cqid },
  }), [])
  const requestGeneric = (r: any) =>
    `${refLabel(r.ref_no)} ${r.title || ''} ${r.client?.name || ''} ${r.agency?.name || ''} ${r.submitter_name || ''} ${r.assigned_employee?.cqid || ''}`
  const [clientFilter, setClientFilter] = useState('')
  // Inbox type filter: design requests vs offer-campaign submissions.
  const [typeFilter, setTypeFilter] = useState<'all' | 'request' | 'offer' | 'checklist'>('all')
  /**
   * Who is carrying this work. '' = everyone, 'unassigned' = the pile nobody
   * has picked up — which is the one a manager actually needs to find, because
   * an unassigned item is the only kind that cannot progress by itself.
   */
  const [assigneeFilter, setAssigneeFilter] = useState<string>('')
  const [showOnboard, setShowOnboard] = useState(false)
  const [onboarding, setOnboarding] = useState(false)
  const [onboardForm, setOnboardForm] = useState({
    clientId: '', assignedEmployeeId: '', templateId: BRAND_ONBOARDING_TEMPLATE_ID, startDate: '',
  })
  /** Every template this viewer may run — built-ins plus the stored ones. */
  const [templates, setTemplates] = useState<TaskTemplate[]>([])
  /**
   * What the chosen template would create here, recomputed server-side.
   *
   * Stamped with the inputs it was computed for, and judged stale during
   * render rather than cleared from an effect — so a preview for last
   * client's selection can never be the one the Create button acts on.
   */
  const [templatePreview, setTemplatePreview] = useState<
    { key: string; value: { templateName: string; plan: TemplatePlan } | null } | null
  >(null)
  const [showNew, setShowNew] = useState(false)
  const [showNewMenu, setShowNewMenu] = useState(false)
  const [newForm, setNewForm] = useState<NewRequestForm>(emptyNewRequest)

  // Unsent request drafts survive a refresh or an interrupted session. The
  // create path is unchanged — a restored draft still goes through
  // createManualRequest and its server-side validation.
  const draft = useFormDraft<NewRequestForm>('request.new', newForm, {
    enabled: showNew,
    isMeaningful: newRequestStarted,
  })

  // ── Smart Task default ────────────────────────────────────────────────────
  // The Task (service) pre-fills from the title and the client's history
  // (lib/requests/predict-task) until the user picks one themselves; after
  // that it's theirs and is never overwritten.
  const [taskTouched, setTaskTouched] = useState(false)
  const taskHistory = useMemo(() => requests.map((r: any) => ({
    title: r.title, service_id: r.service?.id ?? r.service_id ?? null,
    client_id: r.client?.id ?? r.client_id ?? null, created_at: r.created_at,
  })), [requests])
  const taskPrediction = useMemo(() => showNew ? predictTask({
    title: newForm.title,
    clientId: newForm.clientId || null,
    clientName: clients.find(c => c.id === newForm.clientId)?.name ?? null,
    services,
    history: taskHistory,
    commitments: servicePricing,
  }) : null, [showNew, newForm.title, newForm.clientId, clients, services, taskHistory, servicePricing])
  // Tasks this client has used or is committed to — listed first in the picker.
  const clientTaskIds = useMemo(() => {
    if (!newForm.clientId) return [] as string[]
    const ids = new Set<string>()
    for (const h of taskHistory) if (h.client_id === newForm.clientId && h.service_id) ids.add(h.service_id)
    for (const c of servicePricing) if (c.client_id === newForm.clientId) ids.add(c.service_id)
    return [...ids]
  }, [newForm.clientId, taskHistory, servicePricing])
  useEffect(() => { if (showNew) setTaskTouched(false) }, [showNew])
  useEffect(() => {
    if (!showNew || taskTouched) return
    const next = taskPrediction?.serviceId ?? ''
    setNewForm(f => (f.serviceId === next ? f : { ...f, serviceId: next }))
  }, [showNew, taskTouched, taskPrediction?.serviceId])
  const [creating, setCreating] = useState(false)

  // View mode: flat list (tabbed) or kanban board (all statuses at once)
  const [view, setView] = useState<'list' | 'board'>('list')
  // How the list is grouped, remembered per browser: the way someone reads
  // their pile is a habit, not a per-visit choice. Due date by default, so
  // Overdue and Today sit at the top.
  const [groupBy, setGroupBy] = useStoredChoice<GroupBy>('requests.groupBy', 'due', GROUP_BY_OPTIONS.map(o => o.value))
  const [boardBy, setBoardBy] = useState<'status' | 'client' | 'assignee'>('status')

  // Batch selection (design requests only — offer campaigns excluded, same
  // as drag-reorder above). Mutually exclusive with drag mode: you're either
  // reordering or bulk-selecting, not both at once.
  const batchSel = useBatchSelection()
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkAssignOpen, setBulkAssignOpen] = useState(false)
  const [bulkAssignEmpId, setBulkAssignEmpId] = useState<string>('')
  /** Confirmation shown BEFORE a bulk action writes anything. */
  const [bulkConfirm, setBulkConfirm] = useState<{ verb: string; run: () => void } | null>(null)
  /** A permanent delete waiting to be confirmed. */
  const [deleteAsk, setDeleteAsk] = useState<{ ids: string[]; title: string | null; keeping: number } | null>(null)
  // Board drag-and-drop (managers, status board only).
  const [boardDragId, setBoardDragId] = useState<string | null>(null)
  const [boardConfirm, setBoardConfirm] = useState<{ message: string; run: () => void } | null>(null)
  /** Result of the last bulk run — kept so a partial failure can be retried. */
  const [bulkReport, setBulkReport] = useState<BulkReport | null>(null)
  /** The action to re-run against the failed ids only. */
  const bulkRetryRef = useRef<((ids: string[]) => Promise<void>) | null>(null)

  // Priority drag + manual rank override
  const [editRank, setEditRank] = useState<{ id: string; val: string } | null>(null)

  // Share modal
  const [showShare, setShowShare] = useState(false)
  const [shareClientId, setShareClientId] = useState('')
  const [shareIncludeCompleted, setShareIncludeCompleted] = useState(false)
  const [shareGenerating, setShareGenerating] = useState(false)
  const shareCardRef = useRef<HTMLDivElement>(null)

  // DnD sensors — require 8px move (pointer) or 200ms hold (touch) before drag activates,
  // so normal taps still open the drawer.
  const dndSensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  )

  // Link-an-existing-task picker (inside the drawer)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkQ, setLinkQ] = useState('')
  const [linkResults, setLinkResults] = useState<any[] | null>(null)
  const [linkSearching, setLinkSearching] = useState(false)

  // Deep link (?focus=<id>) — e.g. arriving from a task's request brief.
  useEffect(() => {
    if (!initialFocusId) return
    const r = initialRequests.find(x => x.id === initialFocusId)
    if (r) {
      void openRequest(r)
      const t = TABS.find(x => x.statuses.includes(r.status))
      if (t) setTab(t.key)
    }
    window.history.replaceState(null, '', '/dashboard/requests')
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Offer-campaign submissions normalized into request-like rows so they flow
  // through the same tabs/filters. Offer status maps into the request buckets:
  // active → New (submitted), finalised → Completed.
  const offerItems = useMemo(() => (offerCampaigns || []).map((c: any) => ({
    kind: 'offer' as const,
    id: c.id,
    ref_no: null,
    title: `Offer List — ${c.client?.name || 'Unknown Client'}`,
    status: c.status === 'finalised' ? 'completed' : 'submitted',
    priority: 'normal',
    source: 'client',
    client: c.client || null,
    service: { name: 'Offer Intake' },
    created_at: c.created_at,
    updated_at: c.updated_at,
    _unacked: (c.logs || []).filter((l: any) => !l.acknowledged).length,
    campaign: c,
  })), [offerCampaigns])

  /**
   * Does this request match the type lens?
   *
   * Complimentary work sits alongside client requests in the inbox — it is real
   * work somebody owes — but "Design Requests" means the billable kind, so the
   * two lenses are mutually exclusive and "All types" shows both.
   */
  /** Assignment lens: everyone, one person, or the unassigned pile. */
  const matchesAssignee = useCallback((r: { assigned_employee_id?: string | null }) => {
    if (!assigneeFilter) return true
    if (assigneeFilter === 'unassigned') return !r.assigned_employee_id
    return r.assigned_employee_id === assigneeFilter
  }, [assigneeFilter])

  const matchesTypeFilter = useCallback((r: { kind?: string | null }) => {
    if (typeFilter === 'checklist') return isChecklistRequest(r)
    if (typeFilter === 'request') return !isChecklistRequest(r)
    return true
  }, [typeFilter])

  /**
   * Open work per person, and the unassigned pile — the numbers behind the
   * assignee filter. Only OPEN statuses count: a designer with forty completed
   * requests is not carrying forty jobs, and counting those would make the
   * person who has finished the most look like the busiest.
   */
  const openLoad = useMemo(() => {
    const byEmployee = new Map<string, number>()
    let unassigned = 0
    for (const r of requests) {
      if (!OPEN_LOAD_STATUSES.includes(r.status)) continue
      if (!matchesTypeFilter(r)) continue
      if (clientFilter && r.client?.id !== clientFilter) continue
      if (r.assigned_employee_id) {
        byEmployee.set(r.assigned_employee_id, (byEmployee.get(r.assigned_employee_id) ?? 0) + 1)
      } else unassigned++
    }
    return { byEmployee, unassigned }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests, typeFilter, clientFilter])

  const counts = useMemo(() => {
    const m: Record<string, number> = {}
    const inclReq = typeFilter !== 'offer'
    const inclOff = typeFilter === 'all' || typeFilter === 'offer'
    for (const t of TABS) {
      m[t.key] =
        (inclReq ? requests.filter(r => t.statuses.includes(r.status) && matchesTypeFilter(r) && matchesAssignee(r)).length : 0) +
        (inclOff && !assigneeFilter ? offerItems.filter(o => t.statuses.includes(o.status)).length : 0)
    }
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests, offerItems, typeFilter, assigneeFilter])

  // Only offer clients that actually have requests in the filter dropdown.
  const filterClients = useMemo(() => {
    const seen = new Map<string, string>()
    for (const r of requests) if (r.client?.id && !seen.has(r.client.id)) seen.set(r.client.id, r.client.name)
    for (const o of offerItems) if (o.client?.id && !seen.has(o.client.id)) seen.set(o.client.id, o.client.name)
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [requests, offerItems])

  // Per-client Drive folder (configured on Settings → Intake Links).
  const driveLinkOf = (clientId?: string | null) =>
    (clientId && clients.find(c => c.id === clientId)?.drive_folder_link) || null

  // Pipeline value (admin) — open requests only. Staff-entered estimated_value
  // wins; otherwise fall back to the client+service price from the Pricing Matrix.
  const requestValue = (r: any): number => {
    if (r.estimated_value != null) return Number(r.estimated_value) || 0
    if (r.client?.id && r.service?.id) {
      const p = servicePricing.find(x => x.client_id === r.client.id && x.service_id === r.service.id)
      if (p?.price) return Number(p.price) || 0
    }
    return 0
  }
  const pipeline = useMemo(() => {
    const open = requests.filter(r => [...PENDING_STATUSES, ...ACTIVE_STATUSES].includes(r.status))
    return {
      count: open.length,
      value: open.reduce((s, r) => s + requestValue(r), 0),
      pendingValue: open.filter(r => PENDING_STATUSES.includes(r.status)).reduce((s, r) => s + requestValue(r), 0),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests, servicePricing])

  // The business calendar's today, for the due-date groups and labels.
  const today = todayISO()

  const rows = useMemo(() => {
    const t = TABS.find(x => x.key === tab)!
    const reqRows = typeFilter === 'offer' ? [] : requests.filter(r => {
      if (!t.statuses.includes(r.status)) return false
      if (!matchesTypeFilter(r)) return false
      if (!matchesAssignee(r)) return false
      if (clientFilter && r.client?.id !== clientFilter) return false
      if (activeFacets.length && !recordMatchesFacets(activeFacets, r, REQUEST_FIELDS, requestGeneric)) return false
      return true
      // `kind` here is the ROW TYPE (request vs offer) and shadows the column of
      // the same name, so the database's answer is read first and carried as
      // `checklist`. Renaming either would touch every row renderer below.
    }).map((r: any) => ({ ...r, checklist: isChecklistRequest(r), kind: 'request' as const }))
    // Offer campaigns carry no assignee, so any assignment lens excludes them
    // rather than showing rows the filter cannot speak about.
    const offRows = (typeFilter === 'request' || typeFilter === 'checklist' || assigneeFilter) ? [] : offerItems.filter(o => {
      if (!t.statuses.includes(o.status)) return false
      if (clientFilter && o.client?.id !== clientFilter) return false
      // Facet/text search is request-oriented — keep offers out of search results.
      if (activeFacets.length) return false
      return true
    })
    const merged: any[] = [...reqRows, ...offRows]
    // On the "All" tab, group by stage (active first, Completed/closed last);
    // otherwise plain priority order. Priority_rank breaks ties; offers (no
    // rank) fall back to most-recently-updated.
    const sorted = merged.sort((a, b) => {
      if (tab === 'all') {
        const sr = (STATUS_SORT_RANK[a.status] ?? 9) - (STATUS_SORT_RANK[b.status] ?? 9)
        if (sr !== 0) return sr
      }
      const ar = a.priority_rank ?? 9999, br = b.priority_rank ?? 9999
      if (ar !== br) return ar - br
      return (b.updated_at || '').localeCompare(a.updated_at || '')
    })
    // Then the chosen grouping, with that order kept inside each group: the
    // list reads top to bottom exactly as the headings show it, and a drag
    // renumbers the ranks in the order on screen.
    return groupBy === 'none' ? sorted : groupRows(sorted, groupBy, today).flatMap(g => g.rows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests, offerItems, tab, activeFacets, clientFilter, typeFilter, assigneeFilter, matchesTypeFilter, matchesAssignee, groupBy, today])

  const groups = useMemo(() => groupRows(rows, groupBy, today), [rows, groupBy, today])
  // Headings earn their place when they split the list, or when the one group
  // says something about time ("Today"); a lone "No due date" is only noise.
  const showGroups = groups.length > 1 || (groupBy === 'due' && groups.length === 1 && !['due:none', 'due:closed'].includes(groups[0].key))
  const groupKeyOf = useMemo(() => new Map(groups.flatMap(g => g.rows.map(r => [r.id as string, g.key] as const))), [groups])
  const dueCounts = useMemo(() => dueSummary(rows, today), [rows, today])
  // Where every row has the same status, the pill repeats the tab's name; it
  // earns its place only where statuses mix (All, On Going, Rejected / Cancelled).
  const uniformStatus = useMemo(() => tab !== 'all' && new Set(rows.map(r => STATUS_LABEL[r.status] || r.status)).size <= 1, [rows, tab])

  async function openRequest(r: any) {
    setMoreOpen(false)
    setOpen(r); setNotes(r.internal_notes || ''); setUpdateMsg(''); setTitleDraft(null)
    setLinkOpen(false); setLinkQ(''); setLinkResults(null)
    setTimeline([]); setRevisions([]); setTlLoading(true)
    // Clear the "new external activity" indicator.
    if (hasNewExternal(r)) {
      void markRequestViewed(r.id)
      setRequests(prev => prev.map(x => x.id === r.id ? { ...x, last_staff_viewed_at: new Date().toISOString() } : x))
    }
    // A failed call must still end the spinner — otherwise "Loading…" is all
    // the panel ever shows, with nothing to say the timeline didn't load.
    if (perms.activity) {
      try {
        const res = await getRequestTimeline(r.id)
        if (res.ok && res.data) { setTimeline(res.data.rows); setRevisions(res.data.revisions) }
        else toastError("Couldn't load the activity", res.error)
      } catch {
        toastError("Couldn't load the activity", 'Close and reopen the request to try again.')
      }
    }
    setTlLoading(false)
  }

  async function doStatus(r: any, to: RequestStatus) {
    setBusy(true)
    const res = await setRequestStatusAction(r.id, to)
    setBusy(false)
    if (res.ok) {
      setRequests(prev => prev.map(x => x.id === r.id ? { ...x, status: to } : x))
      setOpen((o: any) => o && o.id === r.id ? { ...o, status: to } : o)
      success(to === 'submitted' ? 'Unarchived — back in the New tab' : `Status → ${STATUS_LABEL[to] || to}`)
      router.refresh()
    } else {
      toastError('Could not update status',
        to === 'cancelled'
          ? 'If this keeps failing, run supabase/migrations/20260612120000_request_cancelled_value.sql first.'
          : res.error)
    }
  }

  async function doPostUpdate() {
    if (!open || !updateMsg.trim()) return
    setBusy(true)
    const res = await postExternalUpdate(open.id, updateMsg)
    setBusy(false)
    if (res.ok) {
      setUpdateMsg('')
      success('Update posted', 'Visible to the requester on their tracking page')
      const tl = await getRequestTimeline(open.id)
      if (tl.ok && tl.data) setTimeline(tl.data.rows)
    } else toastError('Could not post update', res.error)
  }

  async function doSaveTitle() {
    if (!open || titleDraft === null) return
    setSavingTitle(true)
    const res = await updateRequestTitle(open.id, titleDraft)
    setSavingTitle(false)
    if (!res.ok || !res.data) { toastError('Could not rename request', res.error); return }
    const title = res.data.title
    setRequests(prev => prev.map(x => x.id === open.id ? { ...x, title } : x))
    setOpen((o: any) => o && o.id === open.id ? { ...o, title } : o)
    setTitleDraft(null)
    if (title !== open.title) {
      success('Title updated')
      const tl = await getRequestTimeline(open.id)
      if (tl.ok && tl.data) setTimeline(tl.data.rows)
    }
  }

  async function doSaveNotes() {
    if (!open) return
    setBusy(true)
    const res = await updateInternalNotes(open.id, notes)
    setBusy(false)
    if (res.ok) {
      setRequests(prev => prev.map(x => x.id === open.id ? { ...x, internal_notes: notes } : x))
      success('Internal notes saved')
    } else toastError('Could not save notes', res.error)
  }

  async function doPostNote() {
    if (!open || !noteMsg.trim()) return
    setBusy(true)
    const res = await postRequestNote(open.id, noteMsg.trim())
    setBusy(false)
    if (res.ok) {
      setNoteMsg('')
      success('Note added', 'Internal — not visible to the requester')
      const tl = await getRequestTimeline(open.id)
      if (tl.ok && tl.data) setTimeline(tl.data.rows)
    } else toastError('Could not add note', res.error)
  }

  async function doAssign(r: any, employeeId: string) {
    const emp = employees.find(e => e.id === employeeId) || null
    setBusy(true)
    // Persist the CQID (not the real name) — activity logs are permanent audit
    // records and must never store a name that could later render unmasked.
    const res = await assignRequestEmployee(r.id, employeeId || null, emp?.cqid || null)
    setBusy(false)
    if (res.ok) {
      const patch = { assigned_employee_id: employeeId || null, assigned_employee: emp ? { id: emp.id, cqid: emp.cqid } : null }
      setRequests(prev => prev.map(x => x.id === r.id ? { ...x, ...patch } : x))
      setOpen((o: any) => o && o.id === r.id ? { ...o, ...patch } : o)
      success(emp ? `Assigned to ${dn(emp)}` : 'Assignment cleared',
        emp ? 'They get the task assignment when this request is started' : undefined)
    } else toastError('Could not assign', res.error)
  }

  // ── Batch actions ──────────────────────────────────────────────────────
  //
  // Each one goes through the same three steps the improvement plan asks for:
  // confirm the affected count before writing, report a partial failure
  // honestly, and leave exactly the refused rows selected so Retry re-runs
  // only those. The server actions already return `{ succeeded, failed }`
  // per row; this is the UI finally reading it.
  //
  // Deliberately no Undo: none of these tables carries a version or an
  // updated-at precondition, so "undo" would blind-write the previous value
  // and could discard a colleague's edit made in between. See lib/bulk/outcome.

  /** Apply the outcome of a bulk run: report it, then narrow the selection. */
  function finishBulk(report: BulkReport, cleanUp?: () => void) {
    setBulkReport(report.tone === 'success' ? null : report)
    if (report.tone === 'success') {
      success(report.title)
      batchSel.clear()
      cleanUp?.()
      return
    }
    if (report.tone === 'failure') toastError(report.title, report.body)
    // Keep only what still needs doing. Clearing everything would hide which
    // rows were refused; keeping everything would re-apply to rows that took.
    batchSel.clear()
    batchSel.setMode(true)
    for (const id of report.retryable) batchSel.toggle(id)
  }

  async function runBulkStatus(ids: string[], status: RequestStatus) {
    if (!ids.length) return
    setBulkBusy(true)
    const res = await bulkSetRequestStatus(ids, status)
    setBulkBusy(false)
    if (res.data) {
      const succeededSet = new Set(res.data.succeeded)
      setRequests(prev => prev.map(x => succeededSet.has(x.id) ? { ...x, status } : x))
    }
    finishBulk(summariseBulkOutcome(res.data, ids, 'request'))
  }

  function doBulkStatus(status: RequestStatus, verb: string) {
    const ids = [...batchSel.selected]
    bulkRetryRef.current = retryIds => runBulkStatus(retryIds, status)
    setBulkConfirm({ verb, run: () => void runBulkStatus(ids, status) })
  }

  /** Why a row must be kept, as far as this screen knows; the server decides. */
  function deleteBlockerFor(r: {
    status: string; promoted_task_id?: string | null; promoted_task?: LinkedTaskFacts | null
  }): string | null {
    // A task linked a moment ago has an id but no details yet: it counts.
    return requestDeleteBlocker({ status: r.status, task: r.promoted_task_id ? (r.promoted_task ?? {}) : null })
  }

  function askDelete(ids: string[]) {
    const picked = requests.filter(r => ids.includes(r.id))
    const going = picked.filter(r => !deleteBlockerFor(r))
    if (!going.length) {
      const why = picked[0] ? deleteBlockerFor(picked[0]) : null
      toastError('Nothing to delete', why ? `Kept because ${why}.` : undefined)
      return
    }
    if (going.length > DELETE_LIMIT) {
      toastError('Too many at once', `Delete up to ${DELETE_LIMIT} at a time.`)
      return
    }
    setDeleteAsk({
      ids: going.map(r => r.id),
      title: going.length === 1 ? going[0].title : null,
      keeping: picked.length - going.length,
    })
  }

  async function runDelete(ids: string[]) {
    setBusy(true); setBulkBusy(true)
    const res = await deleteRequests(ids)
    setBusy(false); setBulkBusy(false)
    if (!res.ok || !res.data) { toastError('Could not delete', res.error); return }
    const { deleted, kept, warning } = res.data
    const gone = new Set(deleted)
    setRequests(prev => prev.filter(x => !gone.has(x.id)))
    setOpen((o: typeof open) => (o && gone.has(o.id) ? null : o))
    batchSel.clear()
    if (gone.size) success(`Deleted ${gone.size} request${gone.size === 1 ? '' : 's'}`)
    if (kept.length) toastError(`${kept.length} kept`, kept.slice(0, 3).map(k => `${k.label}: ${k.reason}`).join(' · '))
    if (warning) toastError('Check the social calendar', warning)
    router.refresh()
  }

  async function runBulkAssign(ids: string[], employeeId: string) {
    if (!ids.length) return
    const emp = employees.find(e => e.id === employeeId) || null
    setBulkBusy(true)
    const res = await bulkAssignRequestEmployee(ids, employeeId || null, emp?.cqid || null)
    setBulkBusy(false)
    if (res.data) {
      const succeededSet = new Set(res.data.succeeded)
      const patch = { assigned_employee_id: employeeId || null, assigned_employee: emp ? { id: emp.id, cqid: emp.cqid } : null }
      setRequests(prev => prev.map(x => succeededSet.has(x.id) ? { ...x, ...patch } : x))
    }
    finishBulk(summariseBulkOutcome(res.data, ids, 'request'), () => {
      setBulkAssignOpen(false)
      setBulkAssignEmpId('')
    })
  }

  function doBulkAssign() {
    const ids = [...batchSel.selected]
    const empId = bulkAssignEmpId
    bulkRetryRef.current = retryIds => runBulkAssign(retryIds, empId)
    // The assign modal already states the count and the target, so this one
    // confirms through the modal's own Apply rather than a second dialog.
    setBulkAssignOpen(false)
    void runBulkAssign(ids, empId)
  }

  async function doCreate() {
    if (creating) return
    setCreating(true)
    const res = await createManualRequest({
      clientId: newForm.clientId,
      title: newForm.title,
      contentBrief: newForm.brief,
      isPlanned: newForm.isPlanned,
      serviceId: newForm.serviceId || null,
      priority: newForm.priority,
      dueDate: newForm.dueDate || null,
      assignedEmployeeId: newForm.assignedEmployeeId || null,
      estimatedValue: perms.value && newForm.estimatedValue ? parseFloat(newForm.estimatedValue) : null,
      kind: newForm.isChecklist ? REQUEST_KIND_CHECKLIST : REQUEST_KIND_REQUEST,
    })
    setCreating(false)
    if (res.ok && res.data) {
      setRequests(prev => [res.data, ...prev])
      setShowNew(false)
      setNewForm(emptyNewRequest())
      draft.clear() // the request exists now; the draft would only confuse
      setTab('new')
      success(
        `${refLabel(res.data.ref_no)} created`,
        newForm.isChecklist
          ? 'Complimentary — assigned and tracked, never billed, never shown to the client'
          : 'Visible on the client’s intake portal — press Start when work begins',
      )
    } else toastError('Could not create the request', res.error)
  }

  // ── Templates ────────────────────────────────────────────────────────────
  // The brand-onboarding checklist generalised: a named list of steps with
  // relative due dates, run against a client. Brand onboarding is itself now
  // one of these (a built-in), so this panel's original job is unchanged and
  // every other repeatable job gets the same preview and the same
  // skip-what-already-exists rule. See lib/templates.

  // Loaded when the panel opens rather than on mount: most visits to this page
  // never run a template.
  useEffect(() => {
    if (!showOnboard || templates.length > 0) return
    let cancelled = false
    void listTemplates().then(res => {
      if (!cancelled && res.ok && res.data) setTemplates(res.data)
    })
    return () => { cancelled = true }
  }, [showOnboard, templates.length])

  const previewKey = showOnboard && onboardForm.clientId
    ? [onboardForm.templateId, onboardForm.clientId, onboardForm.assignedEmployeeId, onboardForm.startDate].join('|')
    : ''

  const previewFresh = !!templatePreview && templatePreview.key === previewKey
  /** Fresh preview, or null while one is in flight or the inputs are incomplete. */
  const preview = previewFresh ? templatePreview.value : null
  const previewing = !!previewKey && !previewFresh

  // The preview is computed on the server, by the same function the run uses,
  // so what the user approves is what gets written.
  useEffect(() => {
    if (!previewKey) return
    let cancelled = false
    void previewTemplateRun({
      templateId: onboardForm.templateId,
      clientId: onboardForm.clientId,
      assignedEmployeeId: onboardForm.assignedEmployeeId || null,
      startDate: onboardForm.startDate || undefined,
    }).then(res => {
      if (cancelled) return
      setTemplatePreview({ key: previewKey, value: res.ok && res.data ? res.data : null })
    })
    return () => { cancelled = true }
    // previewKey carries every input; listing them again would re-fire on
    // every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey])

  async function doStartOnboarding() {
    if (onboarding || !onboardForm.clientId) return
    setOnboarding(true)
    const res = await runTemplate({
      templateId: onboardForm.templateId,
      clientId: onboardForm.clientId,
      assignedEmployeeId: onboardForm.assignedEmployeeId || null,
      startDate: onboardForm.startDate || undefined,
    })
    setOnboarding(false)
    if (!res.ok) { toastError('Could not run the template', res.error); return }

    setShowOnboard(false)
    setTemplatePreview(null)
    const { created, skipped } = res.data!
    if (created === 0) {
      success('Nothing to add', 'This client already has every step of it.')
    } else {
      success(
        `${created} ${created === 1 ? 'item' : 'items'} added`,
        skipped > 0 ? `${skipped} already existed and were left alone` : undefined,
      )
      router.refresh()
    }
  }

  async function doLinkSearch() {
    if (!open || !linkQ.trim()) return
    setLinkSearching(true)
    const res = await searchTasksForLink(linkQ, open.client?.id || null)
    setLinkSearching(false)
    if (res.ok) setLinkResults(res.data || [])
    else toastError('Search failed', res.error)
  }

  async function doLinkTask(task: any) {
    if (!open) return
    setBusy(true)
    const res = await linkRequestToTask(open.id, task.id)
    setBusy(false)
    if (res.ok) {
      const patch = {
        promoted_task_id: task.id,
        promoted_task: { id: task.id, task_number: task.task_number, title: task.title, status: task.status },
        status: 'started',
      }
      setRequests(prev => prev.map(x => x.id === open.id ? { ...x, ...patch } : x))
      setOpen((o: any) => o ? { ...o, ...patch } : o)
      setLinkOpen(false); setLinkQ(''); setLinkResults(null)
      success(`Linked to Task #${task.task_number ?? ''}`, 'Requester notified — status now mirrors the task')
      router.refresh()
    } else toastError('Could not link the task', res.error)
  }

  const isDraggableTab = view === 'list' && SORTABLE_TABS.has(tab) && perms.manage && !activeFacets.length && !searchDraft.trim() && !batchSel.mode

  /** Save a new order. The list shows it already, so a save that failed must say so. */
  async function saveOrder(ids: string[]) {
    const res = await reorderStaffPriority(ids)
      .catch(() => ({ ok: false as const, error: 'The server could not be reached. Reload the page to see the saved order.' }))
    if (!res.ok) toastError('The new order was not saved', res.error)
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = rows.findIndex(r => r.id === active.id)
    const newIndex = rows.findIndex(r => r.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return
    // A row stays under its heading: dropping it in another group would claim
    // a different due date, client or assignee, which a drag must not do.
    if (groupKeyOf.get(String(active.id)) !== groupKeyOf.get(String(over.id))) return
    const newOrder = arrayMove(rows, oldIndex, newIndex)
    const rankMap = new Map(newOrder.map((r, i) => [r.id, i + 1]))
    setRequests(prev => prev.map(r => rankMap.has(r.id) ? { ...r, priority_rank: rankMap.get(r.id) } : r))
    void saveOrder(newOrder.map(r => r.id))
  }

  // ── Board drag-and-drop ────────────────────────────────────────────────
  // The rules live in lib/requests/board-move (tested); this only carries
  // out the move it returns, through the same actions the panel buttons use.
  const canBoardDrag = view === 'board' && boardBy === 'status' && perms.manage && !busy

  async function doBoardTaskMove(r: (typeof requests)[number], to: BoardTaskStatus) {
    setBusy(true)
    const res = await moveRequestTaskOnBoard(r.id, to)
    setBusy(false)
    if (!res.ok) { toastError('Could not move it', res.error); return }
    const reqStatus = res.data?.requestStatus
    setRequests(prev => prev.map(x => x.id !== r.id ? x : {
      ...x,
      ...(reqStatus ? { status: reqStatus } : {}),
      promoted_task: x.promoted_task ? { ...x.promoted_task, status: to } : x.promoted_task,
    }))
    success(`Task #${r.promoted_task?.task_number ?? ''} → ${TASK_STATUS_WORD[to] || to}`)
    router.refresh()
  }

  function handleBoardDrop(event: DragEndEvent) {
    setBoardDragId(null)
    const target = event.over?.id as BoardColumn | undefined
    if (!target) return
    const r = requests.find(x => x.id === event.active.id)
    if (!r) return
    const move = planBoardMove(
      { status: r.status, hasTask: !!r.promoted_task_id, hasAssignee: !!r.assigned_employee_id },
      target,
    )
    switch (move.kind) {
      case 'none': return
      case 'blocked': toastError("Can't move it there", move.reason); return
      case 'start-task':
        if (!perms.start) { toastError("Can't start it", 'You do not have permission to start tasks.'); return }
        router.push(`/dashboard/tasks?fromRequest=${r.id}`)
        return
      case 'request-status': {
        const run = () => { void doStatus(r, move.to) }
        if (move.confirm) setBoardConfirm({ message: move.confirm, run }); else run()
        return
      }
      case 'task-status': {
        const run = () => { void doBoardTaskMove(r, move.to) }
        if (move.confirm) setBoardConfirm({ message: move.confirm, run }); else run()
        return
      }
    }
  }

  function applyManualRank(id: string, targetPos: number) {
    const currentIndex = rows.findIndex(r => r.id === id)
    if (currentIndex < 0) return
    // The typed number counts down the list as shown, and a row keeps to its
    // group: the nearest position under its own heading is the one it gets.
    const key = groupKeyOf.get(id)
    const first = rows.findIndex(r => groupKeyOf.get(r.id) === key)
    const last = rows.length - 1 - [...rows].reverse().findIndex(r => groupKeyOf.get(r.id) === key)
    const n = Math.max(first + 1, Math.min(last + 1, Math.round(targetPos)))
    const newOrder = arrayMove(rows, currentIndex, n - 1)
    const rankMap = new Map(newOrder.map((r, i) => [r.id, i + 1]))
    setRequests(prev => prev.map(r => rankMap.has(r.id) ? { ...r, priority_rank: rankMap.get(r.id) } : r))
    void saveOrder(newOrder.map(r => r.id))
    setEditRank(null)
  }

  const shareClientName = useMemo(
    () => filterClients.find(([id]) => id === shareClientId)?.[1] || clients.find(c => c.id === shareClientId)?.name || '',
     
    [shareClientId, filterClients, clients],
  )

  const shareRequests = useMemo(() => {
    if (!shareClientId) return []
    const SHARE_ACTIVE = ['submitted', 'under_review', 'approved', 'started', 'in_progress', 'waiting_for_content', 'revision_requested', 'delivered']
    const SHARE_DONE   = ['completed']
    return requests
      .filter(r => r.client?.id === shareClientId && (SHARE_ACTIVE.includes(r.status) || (shareIncludeCompleted && SHARE_DONE.includes(r.status))))
      .sort((a, b) => (a.priority_rank ?? 999) - (b.priority_rank ?? 999))
  }, [requests, shareClientId, shareIncludeCompleted])

  const downloadShareImage = useCallback(async () => {
    if (!shareCardRef.current) return
    setShareGenerating(true)
    try {
      const { default: html2canvas } = await import('html2canvas')
      const canvas = await html2canvas(shareCardRef.current, { backgroundColor: '#111827', scale: 2, useCORS: true, logging: false })
      const url = canvas.toDataURL('image/png')
      const a = document.createElement('a')
      a.href = url
      a.download = `cirqle-${(shareClientName || 'requests').toLowerCase().replace(/\s+/g, '-')}-${todayISO()}.png`
      a.click()
    } catch { /* silent */ }
    setShareGenerating(false)
  }, [shareClientName])

  // Board columns (board ignores tabs; search + client filters still apply)
  const boardRows = useMemo(() => {
    return requests.filter(r => {
      if (clientFilter && r.client?.id !== clientFilter) return false
      if (activeFacets.length && !recordMatchesFacets(activeFacets, r, REQUEST_FIELDS, requestGeneric)) return false
      if (!matchesTypeFilter(r)) return false
      if (!matchesAssignee(r)) return false
      return true
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests, activeFacets, clientFilter, typeFilter, assigneeFilter])

  const boardCols = useMemo(() => {
    if (boardBy === 'status') {
      return TABS.map(t => ({
        key: t.key, label: t.label,
        rows: boardRows.filter(r => t.statuses.includes(r.status)),
      })).filter(c => c.key !== 'all' && (c.key !== 'archived' || c.rows.length > 0))
    }
    // By assignee: one column per person, so a manager can see who is carrying
    // what — and, in the first column, what nobody has picked up. Unassigned
    // leads deliberately: it is the only column that cannot move on its own.
    if (boardBy === 'assignee') {
      const groups = new Map<string, { label: string; rows: any[] }>()
      for (const r of boardRows) {
        const key = r.assigned_employee_id || 'unassigned'
        const label = r.assigned_employee ? dn(r.assigned_employee) : 'Unassigned'
        if (!groups.has(key)) groups.set(key, { label, rows: [] })
        groups.get(key)!.rows.push(r)
      }
      return [...groups.entries()]
        .sort((a, b) => {
          if (a[0] === 'unassigned') return -1
          if (b[0] === 'unassigned') return 1
          return b[1].rows.length - a[1].rows.length
        })
        .map(([key, g]) => ({ key, label: g.label, rows: g.rows }))
    }
    // By client: one column per requester, with pending/active/done summary.
    const groups = new Map<string, { label: string; rows: any[] }>()
    for (const r of boardRows) {
      const key = r.client?.id || r.agency?.id || 'other'
      const label = r.client?.name || (r.agency?.name ? `Agency: ${r.agency.name}` : 'Other / Guest')
      if (!groups.has(key)) groups.set(key, { label, rows: [] })
      groups.get(key)!.rows.push(r)
    }
    return [...groups.entries()]
      .sort((a, b) => b[1].rows.length - a[1].rows.length)
      .map(([key, g]) => ({ key, label: g.label, rows: g.rows }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardRows, boardBy])

  const requesterOf = (r: any) =>
    r.client?.name ? `${r.client.name}${r.client.code ? ' · ' + r.client.code : ''}`
    : r.agency?.name ? `Agency: ${r.agency.name}`
    : r.submitter_name ? `${r.submitter_name} (guest)` : 'Guest'

  return (
    <>
      {/* The counts sit where a sentence of description used to be — the page
          says what is open instead of what the page is — and the links used a
          few times a week live behind the "…". AI Capture is the top bar's own
          button. Each chip is its own child so the bar can wrap them on a phone. */}
      <Header
        title="Requests"
        actions={migrated ? (
          <>
            {/* At-a-glance: what's open, what it's worth, and the pile nobody owns.
                "Unassigned" is a shortcut straight into that filter. */}
            {pipeline.count > 0 && (
              <span className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[11px] font-medium bg-secondary/70 border border-border/60 text-foreground/80">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />{pipeline.count} open
              </span>
            )}
            {perms.value && pipeline.count > 0 && (
              <span title={`Estimated value of open requests (staff estimate, else Pricing Matrix price)${pipeline.pendingValue > 0 ? ` · ${inrFmt(pipeline.pendingValue)} not started` : ''}`}
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[11px] font-medium bg-violet-500/8 border border-violet-500/20 text-violet-700 dark:text-violet-300">
                <b className="font-semibold">{inrFmt(pipeline.value)}</b>
              </span>
            )}
            {openLoad.unassigned > 0 && (
              <button onClick={() => setAssigneeFilter(assigneeFilter === 'unassigned' ? '' : 'unassigned')}
                title="Show only open requests nobody is assigned to"
                className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[11px] font-medium border transition-colors ${
                  assigneeFilter === 'unassigned'
                    ? 'bg-amber-500 text-white border-amber-500'
                    : 'bg-amber-500/10 border-amber-500/25 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15'}`}>
                <UserRound className="w-3 h-3" />{openLoad.unassigned} unassigned
              </button>
            )}
            {perms.manage && (
              <button onClick={() => setShowNewMenu(true)}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold gradient-bg text-white shadow-sm hover:opacity-90 transition-opacity">
                <Plus className="w-4 h-4" /> New Request <ChevronDown className="w-3 h-3 opacity-80" />
              </button>
            )}
            <OverflowMenu
              label="More"
              items={[
                { label: 'Pending by client', icon: Inbox, onClick: () => router.push('/dashboard/requests/pending') },
                // Only for people the chats page lets in — it sends everyone
                // else back to the dashboard.
                ...(canOpenWhatsApp ? [{
                  label: 'WhatsApp chats', icon: MessageCircle, onClick: () => router.push('/dashboard/requests/whatsapp'),
                }] : []),
                ...(perms.manage ? [{
                  label: 'Share status as image', icon: Share2,
                  onClick: () => { setShowShare(true); setShareClientId(clientFilter || ''); setShareIncludeCompleted(false) },
                }] : []),
              ]}
            />
          </>
        ) : undefined}
      />
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pb-6">

      {!migrated && (
        <div className="mt-4 flex items-start gap-2.5 bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3">
          <AlertTriangle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
          <p className="text-sm text-amber-700 dark:text-amber-300">
            Run <code className="font-mono text-xs">supabase/migrations/20260610120000_request_portal.sql</code> in the Supabase SQL editor to activate the Request Portal.
          </p>
        </div>
      )}

      {/* ── Status tabs (list) / group-by (board) ────────────────────────────
          Underline tabs with count badges; scrolls sideways only if it must. */}
      {view === 'list' ? (
        <div className="mt-5 mb-4 border-b border-border/70 overflow-x-auto hide-scrollbar [mask-image:linear-gradient(to_right,black_calc(100%-28px),transparent)]">
          {/* The right-edge fade hints there are more tabs when they overflow. */}
          <div className="flex items-center gap-1 min-w-max pr-6">
            {TABS.map(t => {
              const active = tab === t.key
              return (
                <button key={t.key} onClick={() => setTab(t.key)}
                  className={`relative inline-flex items-center gap-1.5 px-2.5 pt-2 pb-2.5 text-[13px] whitespace-nowrap transition-colors ${
                    active ? 'text-foreground font-semibold' : 'text-muted-foreground hover:text-foreground font-medium'}`}>
                  {t.label}
                  {counts[t.key] ? (
                    <span className={`min-w-[20px] h-[18px] px-1.5 rounded-full text-[10px] font-semibold inline-flex items-center justify-center tabular-nums ${
                      active ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'}`}>
                      {counts[t.key]}
                    </span>
                  ) : null}
                  {active && <span className="absolute left-2 right-2 -bottom-px h-0.5 rounded-full bg-primary" />}
                </button>
              )
            })}
          </div>
        </div>
      ) : (
        <div className="mt-5 mb-4 flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Group by</span>
          <div className="inline-flex p-0.5 rounded-lg bg-secondary border border-border/60">
            {(['status', 'client', 'assignee'] as const).map(g => (
              <button key={g} onClick={() => setBoardBy(g)}
                className={`px-3 py-1 rounded-md text-xs font-medium capitalize transition ${
                  boardBy === g ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                {g}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── Run a template ──────────────────────────────────────────────────
          Was "New Brand Setup", which ran one hard-coded nine-step checklist.
          Brand onboarding is now a built-in template, so this panel runs it
          exactly as before AND runs any other template the agency saves —
          with the same preview and the same skip-what-exists rule. */}
      {showOnboard && (
        <ModalOverlay onClose={() => setShowOnboard(false)} sheetOnMobile>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[90dvh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-border shrink-0">
              <h2 className="font-bold text-base flex items-center gap-2">
                <ListChecks className="w-4 h-4 text-emerald-500" /> Run a template
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                A saved list of steps written into a client&rsquo;s requests. Nothing is billed —
                a request becomes a task only when somebody presses Start.
              </p>
            </div>
            <div className="p-5 space-y-3 overflow-y-auto flex-1">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">Template *</label>
                <Select value={onboardForm.templateId}
                  onChange={e => setOnboardForm(f => ({ ...f, templateId: e.target.value }))}
                  className="w-full bg-secondary border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50">
                  {templates.length === 0 && (
                    <option value={BRAND_ONBOARDING_TEMPLATE_ID}>Brand onboarding</option>
                  )}
                  {templatesFor(templates, { clientId: onboardForm.clientId || null }).map(t => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">Client *</label>
                <Select value={onboardForm.clientId}
                  onChange={e => setOnboardForm(f => ({ ...f, clientId: e.target.value }))}
                  className="w-full bg-secondary border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50">
                  <option value="">Select a client…</option>
                  {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Assign every step to</label>
                  <Select value={onboardForm.assignedEmployeeId}
                    onChange={e => setOnboardForm(f => ({ ...f, assignedEmployeeId: e.target.value }))}
                    className="w-full bg-secondary border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50">
                    <option value="">Nobody yet — assign them later</option>
                    {employees.map(e => <option key={e.id} value={e.id}>{dn(e)}</option>)}
                  </Select>
                </div>
                <div>
                  {/* Day 0 for the template's relative offsets: "three days
                      after the run", not a fixed calendar date. */}
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">Starting</label>
                  <input type="date" value={onboardForm.startDate}
                    onChange={e => setOnboardForm(f => ({ ...f, startDate: e.target.value }))}
                    className="w-full bg-secondary border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50" />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Assigned steps appear on that person&rsquo;s My Work board straight away.
                Due dates follow the template, counted from the starting date.
              </p>

              {/* The preview. Computed on the server by the same function the
                  run uses, so this list IS what gets written. */}
              {!onboardForm.clientId ? (
                <p className="text-[11px] text-muted-foreground/70 rounded-xl border border-border bg-secondary/40 px-3 py-2.5">
                  Pick a client to see exactly what would be created.
                </p>
              ) : previewing ? (
                <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 px-3 py-2.5">
                  <Loader2 className="w-3 h-3 animate-spin" /> Working out what this would create…
                </p>
              ) : preview ? (
                <div className="rounded-xl border border-border bg-secondary/40 px-3 py-2.5 space-y-2">
                  <p className="text-xs font-semibold">
                    {preview.plan.create.length === 0
                      ? 'Nothing to add — this client already has every step'
                      : `Will create ${preview.plan.create.length} item${preview.plan.create.length === 1 ? '' : 's'}`}
                    {preview.plan.skip.length > 0 && (
                      <span className="font-normal text-muted-foreground">
                        {' '}· {preview.plan.skip.length} already {preview.plan.skip.length === 1 ? 'exists' : 'exist'}
                      </span>
                    )}
                  </p>
                  <ul className="space-y-1">
                    {preview.plan.create.map(step => (
                      <li key={step.title} className="text-[11px] text-muted-foreground flex gap-1.5">
                        <span className="text-emerald-500 shrink-0">•</span>
                        <span>
                          <strong className="text-foreground/80">{step.title}</strong>
                          {step.dueDate && <span className="text-muted-foreground/70"> — due {step.dueDate}</span>}
                          {step.complimentary && <span className="text-muted-foreground/70"> · complimentary</span>}
                        </span>
                      </li>
                    ))}
                    {preview.plan.skip.map(step => (
                      <li key={`skip-${step.title}`} className="text-[11px] text-muted-foreground/50 flex gap-1.5 line-through">
                        <span className="shrink-0">•</span>
                        <span>{step.title}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-[11px] text-destructive px-3 py-2.5">
                  Could not work out what this template would create. Try another one.
                </p>
              )}
            </div>
            <div className="px-5 py-4 border-t border-border flex justify-end gap-2 shrink-0">
              <button onClick={() => setShowOnboard(false)}
                className="px-4 py-2 text-sm rounded-xl bg-secondary border border-border hover:bg-secondary/70 transition-colors">Cancel</button>
              <button
                onClick={doStartOnboarding}
                disabled={onboarding || !onboardForm.clientId || !preview || preview.plan.create.length === 0}
                className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-xl gradient-bg text-white hover:opacity-90 disabled:opacity-50 transition-opacity">
                {onboarding ? <Loader2 className="w-4 h-4 animate-spin" /> : <ListChecks className="w-4 h-4" />}
                {preview && preview.plan.create.length > 0
                  ? `Create ${preview.plan.create.length}`
                  : 'Create'}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      {/* ── New Request type chooser — one front door for every request kind ── */}
      {showNewMenu && (
        <ModalOverlay onClose={() => setShowNewMenu(false)} sheetOnMobile>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-md overflow-hidden">
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-border">
              <div>
                <h2 className="font-bold text-base">What are you creating?</h2>
                <p className="text-xs text-muted-foreground mt-0.5">Pick a type to get started.</p>
              </div>
              <button onClick={() => setShowNewMenu(false)} aria-label="Close" className="p-1.5 rounded-lg hover:bg-secondary text-muted-foreground"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-2">
              {NEW_REQUEST_TYPES.map(t => (
                <button
                  key={t.key}
                  disabled={t.soon}
                  onClick={() => {
                    setShowNewMenu(false)
                    if (t.action.kind === 'form') setShowNew(true)
                    else if (t.action.kind === 'onboarding') {
                      // Keeps this entry point's original meaning: it opens
                      // the panel already set to the brand-onboarding template.
                      setOnboardForm({
                        clientId: clientFilter || '',
                        assignedEmployeeId: '',
                        templateId: BRAND_ONBOARDING_TEMPLATE_ID,
                        startDate: '',
                      })
                      setShowOnboard(true)
                    }
                    else if (isExternalHref(t.action.href)) window.open(t.action.href, '_blank', 'noopener')
                    else router.push(t.action.href)
                  }}
                  className="group w-full text-left px-3 py-2.5 rounded-xl flex items-center gap-3 hover:bg-secondary/70 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <span className="w-9 h-9 rounded-xl bg-violet-500/10 border border-violet-500/20 flex items-center justify-center shrink-0">
                    <t.icon className="w-4 h-4 text-violet-500" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-foreground">
                      {t.label}
                      {t.soon && <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded-full bg-secondary text-muted-foreground border border-border align-middle">Coming soon</span>}
                    </span>
                    <span className="block text-xs text-muted-foreground">{t.description}</span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-muted-foreground/30 group-hover:text-muted-foreground group-hover:translate-x-0.5 transition ml-auto shrink-0" />
                </button>
              ))}
            </div>
          </div>
        </ModalOverlay>
      )}

      {/* ── Search + filters ────────────────────────────────────────────────
          Filters wrap onto a second line instead of scrolling sideways, so
          none of them is ever clipped. View toggle + Select sit at the end. */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-2 mb-3">
        <TokenizedSearch
          className="w-full lg:flex-1 lg:min-w-0"
          facets={searchFacets}
          onFacetsChange={setSearchFacets}
          draft={searchDraft}
          onDraftChange={setSearchDraft}
          placeholder="Search title, client, REQ number…"
          resultCount={rows.length}
          resultNoun="request"
          fields={[
            { key: 'title', label: 'Title', type: 'text' },
            { key: 'client', label: 'Client', type: 'text' },
            { key: 'agency', label: 'Agency', type: 'text' },
            { key: 'ref', label: 'REQ #', type: 'text' },
          ]}
        />
        <div className="flex items-center gap-2 flex-wrap lg:flex-nowrap lg:shrink-0">
          <Select value={clientFilter} onChange={e => setClientFilter(e.target.value)}
            title="Filter by client"
            className={`${FILTER_SELECT} ${clientFilter ? FILTER_SELECT_ON : ''}`}>
          <option value="">All clients</option>
          {filterClients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select>
          {/* Who is carrying it. "Unassigned" comes first and carries a count,
              because that is the pile which never moves on its own. */}
          <Select value={assigneeFilter} onChange={e => setAssigneeFilter(e.target.value)}
            title="Filter by who it is assigned to"
            className={`${FILTER_SELECT} ${assigneeFilter ? FILTER_SELECT_ON : ''}`}>
          <option value="">Anyone</option>
          <option value="unassigned">
            {openLoad.unassigned > 0 ? `Unassigned (${openLoad.unassigned})` : 'Unassigned (0)'}
          </option>
          {employees
            .filter(e => (openLoad.byEmployee.get(e.id) ?? 0) > 0 || e.id === assigneeFilter)
            .sort((a, b) => (openLoad.byEmployee.get(b.id) ?? 0) - (openLoad.byEmployee.get(a.id) ?? 0))
            .map(e => (
              <option key={e.id} value={e.id}>
                {dn(e)} ({openLoad.byEmployee.get(e.id) ?? 0} open)
              </option>
            ))}
          </Select>
          <Select value={typeFilter} onChange={e => setTypeFilter(e.target.value as any)}
            title="Filter by submission type"
            className={`${FILTER_SELECT} ${typeFilter !== 'all' ? FILTER_SELECT_ON : ''}`}>
          <option value="all">All types</option>
          <option value="request">Design Requests</option>
          {offerItems.length > 0 && <option value="offer">Offer Campaigns</option>}
          <option value="checklist">Complimentary &amp; setup</option>
          </Select>
          <div className="flex items-center gap-2 ml-auto shrink-0">
            <div className="inline-flex p-0.5 rounded-lg bg-secondary border border-border/60">
              <button onClick={() => setView('list')} title="List view" aria-pressed={view === 'list'}
                className={`p-1.5 rounded-md transition ${view === 'list' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                <List className="w-4 h-4" />
              </button>
              <button onClick={() => setView('board')} title="Board view" aria-pressed={view === 'board'}
                className={`p-1.5 rounded-md transition ${view === 'board' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                <LayoutGrid className="w-4 h-4" />
              </button>
            </div>
            {view === 'list' && perms.manage && (
              <button onClick={() => { if (batchSel.mode) batchSel.clear(); else batchSel.setMode(true) }}
                className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-medium border transition-colors ${batchSel.mode ? 'gradient-bg text-white border-transparent' : 'bg-card border-border text-muted-foreground hover:text-foreground hover:bg-secondary'}`}>
                <ListChecks className="w-3.5 h-3.5" />{batchSel.mode ? 'Done' : 'Select'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* What the last bulk run actually did, and a retry for the part it didn't. */}
      <BulkOutcomeBar
        className="mb-3"
        report={bulkReport}
        busy={bulkBusy}
        onRetry={() => { const run = bulkRetryRef.current; if (run && bulkReport) void run(bulkReport.retryable) }}
        onDismiss={() => setBulkReport(null)}
      />

      {/* Tokenized active filters (client dropdown chip; search shows in the bar) */}
      <ActiveFilterChips
        className="mb-3"
        chips={[
          ...(clientFilter ? [{ key: 'client', label: 'Client', value: filterClients.find(([id]) => id === clientFilter)?.[1] || 'Selected', onRemove: () => setClientFilter('') }] : []),
          ...(assigneeFilter ? [{
            key: 'assignee', label: 'Assigned to',
            value: assigneeFilter === 'unassigned'
              ? 'Nobody'
              : (() => { const e = employees.find(x => x.id === assigneeFilter); return e ? dn(e) : 'Selected' })(),
            onRemove: () => setAssigneeFilter(''),
          }] : []),
          ...(typeFilter !== 'all' ? [{
            key: 'type', label: 'Type',
            value: typeFilter === 'checklist' ? 'Complimentary & setup'
              : typeFilter === 'offer' ? 'Offer Campaigns' : 'Design Requests',
            onRemove: () => setTypeFilter('all'),
          }] : []),
        ]}
        onClearAll={() => { setClientFilter(''); setAssigneeFilter(''); setTypeFilter('all') }}
      />

      {/* ── Board view ── */}
      {view === 'board' && (
        <DndContext sensors={dndSensors} collisionDetection={pointerWithin}
          onDragStart={e => setBoardDragId(String(e.active.id))}
          onDragCancel={() => setBoardDragId(null)}
          onDragEnd={handleBoardDrop}>
        <div className="flex gap-3 overflow-x-auto pb-4 items-start">
          {boardCols.map(col => {
            const pending = col.rows.filter(r => PENDING_STATUSES.includes(r.status)).length
            const active  = col.rows.filter(r => ACTIVE_STATUSES.includes(r.status)).length
            const done    = col.rows.filter(r => DONE_STATUSES.includes(r.status)).length
            // Empty columns collapse into slim rails so the board is dominated
            // by real work, not placeholder boxes — the stage stays visible
            // (the pipeline still reads left-to-right) without costing 16rem
            // of width to say "Empty".
            if (col.rows.length === 0) return (
              <BoardDropZone key={col.key} id={col.key} enabled={canBoardDrag}
                title={`${col.label} — no requests`}
                className="w-11 shrink-0 self-stretch min-h-[140px] bg-secondary/25 border border-border/50 rounded-2xl py-3 flex flex-col items-center gap-2">
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-secondary border border-border text-muted-foreground/70">0</span>
                <p className="text-[10px] font-bold text-muted-foreground/60 tracking-wide [writing-mode:vertical-rl]">{col.label}</p>
              </BoardDropZone>
            )
            return (
              <BoardDropZone key={col.key} id={col.key} enabled={canBoardDrag}
                // Stretch to the tallest column while dragging is on, so a drop
                // in the empty space under a short column still lands in it.
                className={`w-64 shrink-0 bg-secondary/40 border border-border rounded-2xl${canBoardDrag ? ' self-stretch' : ''}`}>
                <div className="px-3 py-2.5 border-b border-border/60">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold truncate">{col.label}</p>
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-secondary border border-border text-muted-foreground shrink-0">{col.rows.length}</span>
                  </div>
                  {/* Per-column workload. Grouped by person this is the answer
                      to "what is on their plate right now?" — a column of nine
                      is not a busy designer if eight of them are done. */}
                  {boardBy !== 'status' && col.rows.length > 0 && (
                    <p className="text-[10px] text-muted-foreground mt-1">
                      {pending > 0 && <span className="text-blue-400">{pending} pending</span>}
                      {pending > 0 && (active > 0 || done > 0) && ' · '}
                      {active > 0 && <span className="text-green-400">{active} started</span>}
                      {active > 0 && done > 0 && ' · '}
                      {done > 0 && <span className="text-emerald-700 dark:text-emerald-300">{done} done</span>}
                    </p>
                  )}
                </div>
                <div className="p-2 space-y-2 max-h-[60dvh] overflow-y-auto">
                  {col.rows.length === 0 && <p className="text-[11px] text-muted-foreground/50 text-center py-4">Empty</p>}
                  {col.rows.map(r => (
                    <BoardDragCard key={r.id} id={r.id} enabled={canBoardDrag}>
                    <button onClick={() => openRequest(r)}
                      className="w-full text-left bg-card border border-border rounded-xl p-2.5 hover:border-violet-500/40 transition-colors">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-mono text-muted-foreground shrink-0">{refLabel(r.ref_no)}</span>
                        {hasNewExternal(r) && <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" />}
                        {r.priority !== 'normal' && <Flag className={`w-3 h-3 shrink-0 ${PRIORITY_CHIP[r.priority]}`} />}
                      </div>
                      <p className="text-xs font-semibold leading-snug mt-0.5 line-clamp-2">{r.title}</p>
                      <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                        {boardBy === 'status'
                          ? <span className="text-[10px] text-muted-foreground truncate max-w-[140px]">{requesterOf(r)}</span>
                          : <span className={`text-[9px] px-1.5 py-0.5 rounded-full border ${STATUS_CHIP[r.status] || ''}`}>{STATUS_LABEL[r.status] || r.status}</span>}
                        {r.assigned_employee?.cqid && (
                          <span className="flex items-center gap-0.5 text-[10px] text-violet-700 dark:text-violet-300/80"><UserRound className="w-2.5 h-2.5" />{dn(r.assigned_employee).split(' ')[0]}</span>
                        )}
                        {r.promoted_task?.task_number != null && (
                          <span className="text-[10px] font-mono text-green-400/80">#{r.promoted_task.task_number}</span>
                        )}
                        {r.due_date && <span className="text-[10px] text-muted-foreground">due {fmtDate(r.due_date)}</span>}
                      </div>
                    </button>
                    </BoardDragCard>
                  ))}
                </div>
              </BoardDropZone>
            )
          })}
        </div>
        <DragOverlay>
          {boardDragId && (() => {
            const r = requests.find(x => x.id === boardDragId)
            if (!r) return null
            return (
              <div className="w-60 bg-card border border-violet-500/50 rounded-xl p-2.5 shadow-2xl cursor-grabbing">
                <span className="text-[10px] font-mono text-muted-foreground">{refLabel(r.ref_no)}</span>
                <p className="text-xs font-semibold leading-snug mt-0.5 line-clamp-2">{r.title}</p>
              </div>
            )
          })()}
        </DragOverlay>
        </DndContext>
      )}

      {boardConfirm && (
        <ConfirmDialog
          title={boardConfirm.message}
          body="This changes the status for everyone, including what the client sees."
          confirmLabel="Yes, move it"
          danger
          onConfirm={() => { const run = boardConfirm.run; setBoardConfirm(null); run() }}
          onCancel={() => setBoardConfirm(null)}
        />
      )}

      {/* ── List view ── */}
      {view === 'list' && (
      <div className="space-y-2">
        {rows.length === 0 && (
          <div className="bg-card border border-dashed border-border rounded-2xl px-6 py-14 text-center">
            <Inbox className="w-8 h-8 mx-auto text-muted-foreground/30" />
            <p className="text-sm font-medium mt-3">No requests here</p>
            <p className="text-xs text-muted-foreground mt-1">
              {searchDraft.trim() || activeFacets.length || clientFilter || assigneeFilter || typeFilter !== 'all'
                ? 'Nothing matches these filters — try clearing one.'
                : 'New client and agency submissions will appear here.'}
            </p>
          </div>
        )}
        {rows.length > 0 && (
          <div className="flex items-center justify-between gap-3 px-1 pb-0.5 text-[11px] text-muted-foreground">
            {/* The count, then what the day asks for: late work and today's. */}
            <span className="flex items-center gap-x-2 gap-y-0.5 flex-wrap min-w-0">
              <span>{rows.length} request{rows.length === 1 ? '' : 's'}</span>
              {dueCounts.overdue > 0 && <span className="font-semibold text-red-600 dark:text-red-400">· {dueCounts.overdue} overdue</span>}
              {dueCounts.today > 0 && <span className="font-semibold text-amber-600 dark:text-amber-400">· {dueCounts.today} due today</span>}
            </span>
            <span className="flex items-center gap-2 shrink-0">
              {isDraggableTab && rows.length > 1 && (
                <span className="hidden sm:flex items-center gap-1 text-muted-foreground/70" title="Drag a row within its group to set its priority, or tap its #N to type one">
                  <GripVertical className="w-3.5 h-3.5" /> Priority order
                </span>
              )}
              <Select aria-label="Group the list" value={groupBy} onChange={e => setGroupBy(e.target.value as GroupBy)}
                className="h-7 rounded-md border border-border/70 bg-card px-2 text-[11px] text-foreground/80 hover:border-violet-500/40 transition-colors">
                {GROUP_BY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            </span>
          </div>
        )}
        <DndContext id="requests-dnd" sensors={dndSensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={rows.filter(r => r.kind !== 'offer').map(r => r.id)} strategy={verticalListSortingStrategy}>
            {(() => { let ri = -1; return groups.map(g => (
              <Fragment key={g.key}>
                {showGroups && (
                  <div className="flex items-center gap-2 px-1 pt-2">
                    <span className={`text-[11px] font-semibold uppercase tracking-wider ${g.tone}`}>{g.label}</span>
                    <span className="min-w-[18px] h-4 px-1.5 rounded-full bg-secondary text-[10px] font-semibold text-muted-foreground inline-flex items-center justify-center tabular-nums">{g.rows.length}</span>
                    <span className="h-px flex-1 bg-border/50" />
                  </div>
                )}
                {g.rows.map((r) => {
              if (r.kind === 'offer') {
                ri += 1
                const idx = ri
                return (
                <SortableListItem key={r.id} id={r.id} disabled={!isDraggableTab}>
                  {(handle) => (
                    <div className="group flex items-stretch bg-card border border-border/70 rounded-xl hover:border-violet-500/40 hover:shadow-sm transition">
                      {isDraggableTab && (
                        <div className="flex flex-col items-center justify-center shrink-0 w-10 gap-0.5 border-r border-border/40" onClick={e => e.stopPropagation()}>
                          {handle}
                          <button
                            className="text-[10px] font-bold text-violet-400/50 hover:text-violet-400 transition-colors leading-none"
                            title="Cannot reorder offer items manually"
                          >#{idx + 1}</button>
                        </div>
                      )}
                      <button className="flex-1 min-w-0 text-left px-4 py-3 flex items-center gap-3" onClick={() => openRequest(r)}>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-x-2 gap-y-1 min-w-0 flex-wrap">
                            <p className="text-sm font-semibold truncate max-w-full">{r.title}</p>
                            <span className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold bg-amber-500/10 text-amber-700 border border-amber-500/20 dark:text-amber-400 shrink-0">Offer campaign</span>
                            {r._unacked > 0 && <UpdatePill label={`${r._unacked} new update${r._unacked > 1 ? 's' : ''}`} />}
                          </div>
                          <div className="flex items-center gap-x-3 gap-y-0.5 mt-1 text-[11px] text-muted-foreground flex-wrap">
                            <span className="inline-flex items-center gap-1 min-w-0 text-foreground/75"><Building2 className="w-3 h-3 shrink-0 text-muted-foreground/60" /><span className="truncate max-w-[220px]">{r.client?.name || 'Unknown Client'}</span></span>
                            {r.service?.name && <span className="inline-flex items-center gap-1 text-cyan-700 dark:text-cyan-400/80"><Tag className="w-3 h-3 shrink-0 opacity-70" />{r.service.name}</span>}
                            <span className="inline-flex items-center gap-1"><Clock className="w-3 h-3 shrink-0 opacity-60" />{ago(r.created_at)}</span>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-muted-foreground/30 group-hover:text-muted-foreground shrink-0" />
                      </button>
                    </div>
                  )}
                </SortableListItem>
                )
              }
              ri += 1
              const idx = ri
              const due = dueText(r.due_date, today, r.status)
              return (
              <SortableListItem key={r.id} id={r.id} disabled={!isDraggableTab}>
                {(handle) => (
                  <div className={`group flex items-stretch bg-card border rounded-xl transition ${batchSel.mode && batchSel.isSelected(r.id) ? 'border-violet-500/60 bg-violet-500/[0.04] ring-1 ring-violet-500/20' : 'border-border/70 hover:border-violet-500/40 hover:shadow-sm'}`}>
                    {batchSel.mode && (
                      <label className="flex items-center justify-center shrink-0 w-10 self-stretch cursor-pointer" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" className="accent-violet-500 w-3.5 h-3.5" checked={batchSel.isSelected(r.id)} onChange={() => batchSel.toggle(r.id)} />
                      </label>
                    )}
                    {isDraggableTab && (
                      <div className="flex flex-col items-center justify-center shrink-0 w-10 gap-0.5 border-r border-border/40" onClick={e => e.stopPropagation()}>
                        {handle}
                        {editRank !== null && editRank.id === r.id ? (
                          <input
                            type="number" min={1} max={rows.length}
                            value={editRank.val}
                            onChange={e => setEditRank({ id: r.id, val: e.target.value })}
                            onBlur={() => { const n = parseInt(editRank!.val, 10); if (!isNaN(n)) applyManualRank(r.id, n); else setEditRank(null) }}
                            onKeyDown={e => {
                              if (e.key === 'Enter') { const n = parseInt(editRank!.val, 10); if (!isNaN(n)) applyManualRank(r.id, n); else setEditRank(null) }
                              else if (e.key === 'Escape') setEditRank(null)
                            }}
                            autoFocus
                            className="w-8 text-center text-[10px] font-bold text-violet-400 bg-transparent border-b border-violet-400/60 focus:outline-none"
                          />
                        ) : (
                          <button
                            onClick={() => setEditRank({ id: r.id, val: String(idx + 1) })}
                            className="text-[10px] font-bold text-violet-400/50 hover:text-violet-400 transition-colors leading-none"
                            title="Tap to set rank manually"
                          >#{idx + 1}</button>
                        )}
                      </div>
                    )}
                    <button className="flex-1 min-w-0 text-left px-4 py-3 flex items-center gap-3" onClick={() => openRequest(r)}>
                      <div className="flex-1 min-w-0">
                        {/* Line 1 — what it is, plus anything that needs attention */}
                        <div className="flex items-center gap-x-2 gap-y-1 min-w-0 flex-wrap">
                          <p className="text-sm font-semibold truncate max-w-full">{r.title}</p>
                          {r.priority !== 'normal' && (
                            <span className={`inline-flex items-center gap-0.5 text-[10px] font-semibold capitalize shrink-0 ${PRIORITY_CHIP[r.priority]}`}>
                              <Flag className="w-3 h-3" />{r.priority}
                            </span>
                          )}
                          {hasNewExternal(r) && <UpdatePill label={`New ${r.source === 'agency' ? 'agency' : 'client'} update`} />}
                        </div>
                        {/* Line 2 — when it is due comes first, then who, what kind and
                            who's on it. "Planned" and the checklist kind describe the
                            request rather than ask for attention, so they sit here as
                            plain words instead of badges on the title. */}
                        <div className="flex items-center gap-x-3 gap-y-0.5 mt-1 text-[11px] text-muted-foreground flex-wrap">
                          <span className="font-mono text-muted-foreground/80">{refLabel(r.ref_no)}</span>
                          {due && (
                            <span className={`inline-flex items-center gap-1 ${DUE_TEXT_TONE[due.tone]}`}><CalendarDays className="w-3 h-3" />{due.text}</span>
                          )}
                          <span className="inline-flex items-center gap-1 min-w-0 text-foreground/75"><Building2 className="w-3 h-3 shrink-0 text-muted-foreground/60" /><span className="truncate max-w-[200px]">{requesterOf(r)}</span></span>
                          {r.service?.name && <span className="inline-flex items-center gap-1 text-cyan-700 dark:text-cyan-400/80"><Tag className="w-3 h-3 shrink-0 opacity-70" />{r.service.name}</span>}
                          {r.assigned_employee?.cqid ? (
                            <><span className="inline-flex items-center gap-1 text-violet-700 dark:text-violet-300/90"><UserRound className="w-3 h-3" />{dn(r.assigned_employee)}</span></>
                          ) : OPEN_LOAD_STATUSES.includes(r.status) && (
                            <><span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400/90"><UserRound className="w-3 h-3" />Unassigned</span></>
                          )}
                          {r.is_planned && <span className="text-blue-700/80 dark:text-blue-400/80">Planned</span>}
                          {isChecklistRequest(r) && <span title={CHECKLIST_HINT} className="text-emerald-700/80 dark:text-emerald-300/80">{CHECKLIST_LABEL}</span>}
                          {r.promoted_task?.task_number != null && (
                            <><span className="font-mono text-green-700 dark:text-green-400/80" title={`Linked task: ${r.promoted_task.title}`}>Task #{r.promoted_task.task_number}</span></>
                          )}
                          {!isDraggableTab && r.priority_rank != null && !['completed', 'delivered', 'rejected', 'archived'].includes(r.status) && (
                            <><span className="font-semibold text-violet-700 dark:text-violet-400" title="Requester's priority order">P#{r.priority_rank}</span></>
                          )}
                          <span className="inline-flex items-center gap-1" title={`${r.source === 'manual' ? 'Added by your team' : r.source === 'agency' ? 'Submitted by an agency' : 'Submitted by the client'} · ${new Date(r.created_at).toLocaleString('en-IN')}`}><Clock className="w-3 h-3 shrink-0 opacity-60" />{ago(r.created_at)}</span>
                        </div>
                      </div>
                      {!uniformStatus && (
                        <span className={`text-[11px] font-medium px-2.5 py-1 rounded-full border shrink-0 whitespace-nowrap ${STATUS_CHIP[r.status] || STATUS_CHIP.submitted}`}>
                          {STATUS_LABEL[r.status] || r.status}
                        </span>
                      )}
                    </button>
                    <span className="shrink-0 flex items-center pr-2 gap-0.5">
                      <DiscussButton entityType="request" entityId={r.id} variant="icon"
                        label="Discuss this request" panelTitle={r.title} />
                      <ChevronRight className="w-4 h-4 text-muted-foreground/30 group-hover:text-muted-foreground transition-colors hidden sm:block" />
                    </span>
                  </div>
                )}
              </SortableListItem>
              )
                })}
              </Fragment>
            )) })()}
          </SortableContext>
        </DndContext>
      </div>
      )}

      {/* ── Detail drawer ── */}
      {open && (
        <ModalOverlay onClose={() => setOpen(null)}>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full max-w-3xl shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden">
            {open.kind === 'offer' ? (
              <>
                {/* Offer Campaign Header */}
                <div className="flex items-start justify-between px-5 py-4 border-b border-border shrink-0 gap-3 bg-secondary/30">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="text-[11px] px-1.5 py-0.5 rounded font-semibold bg-amber-500/10 text-amber-600 border border-amber-500/20 dark:text-amber-400">Offer Campaign</span>
                      <span className={`text-[11px] px-2 py-0.5 rounded-full border ${STATUS_CHIP[open.status] || ''}`}>{STATUS_LABEL[open.status] || open.status}</span>
                    </div>
                    <h2 className="font-bold text-base leading-snug">{open.client?.name || 'Unknown Client'}</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {open.campaign?.products?.length || 0} Products · Last updated {fmtDate(open.updated_at)}
                    </p>
                  </div>
                  <button onClick={() => setOpen(null)} className="p-1.5 rounded-lg hover:bg-secondary text-muted-foreground shrink-0"><X className="w-4 h-4" /></button>
                </div>
                {/* App-Owned Operational Component */}
                <div className="overflow-y-auto flex-1 p-5 bg-background">
                  <CampaignCard
                    campaign={open.campaign}
                    onRefresh={() => router.refresh()}
                    defaultExpanded={true}
                    // The drawer is rendered FROM this campaign, so it has to
                    // close before the list refreshes — otherwise it sits open
                    // around a row that no longer exists.
                    onDeleted={() => setOpen(null)}
                  />
                </div>
              </>
            ) : (
              <>
                {/* ── Header: identity + quick tools ───────────────────────────
                    Discuss / Drive / More live up here as icons, so the body
                    starts with the one thing to do next. */}
                <div className="flex items-start justify-between px-5 pt-4 pb-3 border-b border-border shrink-0 gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-mono text-muted-foreground">{refLabel(open.ref_no)}</span>
                      <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${STATUS_CHIP[open.status] || ''}`}>{STATUS_LABEL[open.status] || open.status}</span>
                      {open.priority !== 'normal' && (
                        <span className={`inline-flex items-center gap-0.5 text-[11px] font-semibold capitalize ${PRIORITY_CHIP[open.priority]}`}><Flag className="w-3 h-3" />{open.priority}</span>
                      )}
                    </div>
                    {titleDraft !== null ? (
                      <div className="mt-1 flex items-center gap-1.5">
                        <div className="flex-1 min-w-0">
                          <TitleAutocomplete
                            value={titleDraft}
                            onChange={setTitleDraft}
                            autoFocus
                            disabled={savingTitle}
                            localTitles={requestTitles}
                            onKeyDown={e => {
                              if (e.key === 'Enter') { e.preventDefault(); void doSaveTitle() }
                              if (e.key === 'Escape') { e.stopPropagation(); setTitleDraft(null) }
                            }}
                            className="w-full bg-secondary border border-border rounded-lg px-2.5 py-1.5 text-base font-bold focus:outline-none focus:ring-2 focus:ring-primary/40"
                          />
                        </div>
                        <button onClick={() => void doSaveTitle()} disabled={savingTitle || !titleDraft.trim()}
                          className="p-2 rounded-lg text-green-600 dark:text-green-400 hover:bg-green-500/10 disabled:opacity-40" title="Save title (Enter)" aria-label="Save title">
                          {savingTitle ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                        </button>
                        <button onClick={() => setTitleDraft(null)} disabled={savingTitle}
                          className="p-2 rounded-lg text-muted-foreground hover:bg-secondary" title="Cancel (Esc)" aria-label="Cancel title edit">
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <div className="group/title flex items-start gap-1.5 mt-1">
                        <h2 className="font-bold text-lg leading-snug">{open.title}</h2>
                        {canManageRequests && (
                          <button onClick={() => setTitleDraft(open.title || '')}
                            className="mt-0.5 p-1 rounded-md text-muted-foreground/70 hover:text-foreground hover:bg-secondary sm:opacity-0 sm:group-hover/title:opacity-100 focus:opacity-100 transition-opacity"
                            title="Edit title" aria-label="Edit title">
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-x-3 gap-y-0.5 mt-1 text-xs text-muted-foreground flex-wrap">
                      <span className="inline-flex items-center gap-1"><Building2 className="w-3.5 h-3.5" />{requesterOf(open)}</span>
                      {open.service?.name && <span className="inline-flex items-center gap-1 text-cyan-700 dark:text-cyan-400/80"><Tag className="w-3.5 h-3.5" />{open.service.name}</span>}
                      <span className="inline-flex items-center gap-1"><Clock className="w-3.5 h-3.5" />Submitted {fmtDate(open.created_at)}</span>
                      {open.due_date && <span className="inline-flex items-center gap-1 font-medium text-foreground/80"><CalendarDays className="w-3.5 h-3.5" />Due {fmtDate(open.due_date)}</span>}
                    </div>
                  </div>
                  {/* Hidden while the title is being edited, so the editor gets the
                      full width (Esc or ✕ brings them back). */}
                  <div className={`flex items-center gap-1 shrink-0 ${titleDraft !== null ? 'hidden' : ''}`}>
                    <DiscussButton entityType="request" entityId={open.id} variant="icon" label="Discuss this request" panelTitle={open.title} />
                    {(driveLinkOf(open.client?.id) || open.drive_folder_link) && (
                      <a href={driveLinkOf(open.client?.id) || open.drive_folder_link} target="_blank" rel="noreferrer"
                        className="p-2 rounded-lg text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 transition-colors"
                        title="Open the client's Drive folder">
                        <FolderOpen className="w-4 h-4" />
                      </a>
                    )}
                    {(() => {
                      const menu = [
                        ...(!open.promoted_task_id ? (TRANSITIONS[open.status] || []).filter(t => DESTRUCTIVE.has(t.to) && (t.to === 'rejected' ? perms.review : perms.manage)) : []),
                        ...(perms.manage && open.status !== 'archived' ? [{ to: 'archived' as RequestStatus, label: 'Archive' }] : []),
                      ]
                      const keptBecause = perms.delete ? deleteBlockerFor(open) : null
                      const offerDelete = !!perms.delete && (!keptBecause || CLOSED.has(open.status))
                      if (!menu.length && !offerDelete) return null
                      return (
                        <div className="relative">
                          <button onClick={() => setMoreOpen(v => !v)} title="More actions" aria-label="More actions"
                            className={`p-2 rounded-lg transition-colors ${moreOpen ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}>
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                          {moreOpen && (
                            <>
                              <div className="fixed inset-0 z-10" onClick={() => setMoreOpen(false)} />
                              <div className={`absolute right-0 top-full mt-1 z-20 ${offerDelete ? 'w-56' : 'w-44'} bg-card border border-border rounded-xl shadow-xl p-1`}>
                                {menu.map(t => (
                                  <button key={t.to} disabled={busy}
                                    onClick={() => { setMoreOpen(false); doStatus(open, t.to) }}
                                    className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors disabled:opacity-50 ${
                                      t.to === 'archived' ? 'hover:bg-secondary text-foreground' : 'hover:bg-red-500/10 text-red-600 dark:text-red-400'}`}>
                                    {t.label === 'Cancel' ? 'Cancel request' : t.label === 'Reject' ? 'Reject request' : t.label}
                                  </button>
                                ))}
                                {offerDelete && (
                                  <div className={menu.length ? 'mt-1 border-t border-border pt-1' : ''}>
                                    <button disabled={busy || !!keptBecause}
                                      onClick={() => { setMoreOpen(false); askDelete([open.id]) }}
                                      className="flex w-full items-center gap-2 px-3 py-2 rounded-lg text-left text-sm text-red-600 dark:text-red-400 transition-colors hover:bg-red-500/10 disabled:opacity-50 disabled:hover:bg-transparent">
                                      <Trash2 className="w-3.5 h-3.5 shrink-0" /> Delete permanently
                                    </button>
                                    {keptBecause && (
                                      <p className="px-3 pb-1.5 text-[11px] leading-snug text-muted-foreground">Kept because {keptBecause}.</p>
                                    )}
                                  </div>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      )
                    })()}
                    <button onClick={() => setOpen(null)} aria-label="Close" className="p-2 rounded-lg hover:bg-secondary text-muted-foreground"><X className="w-4 h-4" /></button>
                  </div>
                </div>

                {/* ── Next step: the main action + who's on it ─────────────── */}
                <div className="px-5 py-3 border-b border-border bg-secondary/30 shrink-0 flex items-center gap-2 flex-wrap">
                  {perms.start && !open.promoted_task_id && ['submitted', 'under_review', 'approved'].includes(open.status) && (
                    <>
                      <Link href={`/dashboard/tasks?fromRequest=${open.id}`}
                        className="inline-flex items-center gap-1.5 h-9 px-4 text-sm font-semibold rounded-lg gradient-bg text-white shadow-sm hover:opacity-90 transition-opacity">
                        <Play className="w-4 h-4" /> Start task
                      </Link>
                      <button onClick={() => setLinkOpen(v => !v)}
                        className={`inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border transition-colors ${linkOpen ? 'bg-violet-500/10 border-violet-500/30 text-violet-700 dark:text-violet-300' : 'bg-card border-border hover:bg-secondary'}`}>
                        <LinkIcon className="w-3.5 h-3.5" /> Link existing task
                      </button>
                    </>
                  )}
                  {open.promoted_task_id && (
                    <Link href={`/dashboard/tasks?q=${encodeURIComponent('#' + (open.promoted_task?.task_number ?? ''))}`}
                      className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg bg-green-500/10 text-green-700 dark:text-green-400 border border-green-500/25 hover:bg-green-500/15 transition-colors"
                      title={open.promoted_task?.title || 'Open the linked task'}>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      View task{open.promoted_task?.task_number != null ? ` #${open.promoted_task.task_number}` : ''}
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  )}
                  {open.promoted_task_id && !['completed', 'rejected', 'cancelled', 'archived'].includes(open.status) && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <RefreshCw className="w-3 h-3" /> Status follows the task
                    </span>
                  )}
                  {/* Forward-moving manual steps stay visible; Reject / Cancel live in the ⋯ menu. */}
                  {!open.promoted_task_id && (TRANSITIONS[open.status] || []).filter(t => !DESTRUCTIVE.has(t.to)).map(t => (
                    perms.manage && (
                      <button key={t.to} disabled={busy} onClick={() => doStatus(open, t.to)}
                        className="inline-flex items-center h-9 px-3 text-xs font-medium rounded-lg bg-card border border-border hover:bg-secondary transition-colors disabled:opacity-50">
                        {t.label}
                      </button>
                    )
                  ))}
                  {open.promoted_task_id && open.status === 'archived' && perms.manage && (
                    <button disabled={busy} onClick={() => doStatus(open, 'submitted')}
                      className="inline-flex items-center h-9 px-3 text-xs font-medium rounded-lg bg-card border border-border hover:bg-secondary transition-colors disabled:opacity-50">
                      Unarchive
                    </button>
                  )}
                  {perms.manage && (
                    <label className="ml-auto inline-flex items-center gap-2 text-xs text-muted-foreground"
                      title={!open.promoted_task_id ? 'Becomes the task assignee when you press Start' : undefined}>
                      <UserRound className="w-3.5 h-3.5 shrink-0" />
                      <Select value={open.assigned_employee_id || ''} disabled={busy}
                        onChange={e => doAssign(open, e.target.value)}
                        className={`h-9 bg-card border rounded-lg px-2.5 text-xs text-foreground focus:outline-none focus:border-violet-500/50 disabled:opacity-50 ${open.assigned_employee_id ? 'border-border' : 'border-amber-500/40'}`}>
                        <option value="">Unassigned</option>
                        {employees.map(e => <option key={e.id} value={e.id}>{dn(e)}</option>)}
                      </Select>
                    </label>
                  )}
                </div>

                <div className="overflow-y-auto flex-1 p-5 space-y-5">
              {/* Link an existing task (work already created on the Tasks page) */}
              {linkOpen && !open.promoted_task_id && (
                <div className="bg-secondary/40 border border-border rounded-xl p-3.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60 mb-2">
                    Link an existing task{open.client?.name ? ` — searching ${open.client.name}'s tasks` : ''}
                  </p>
                  <div className="flex gap-2">
                    <input value={linkQ} onChange={e => setLinkQ(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') doLinkSearch() }}
                      placeholder="Search by title or #task number…"
                      className="flex-1 bg-secondary border border-foreground/15 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50" />
                    <button onClick={doLinkSearch} disabled={linkSearching || !linkQ.trim()} aria-label="Search tasks"
                      className="px-3 rounded-xl bg-secondary border border-border hover:bg-secondary/70 disabled:opacity-50 transition-colors shrink-0">
                      {linkSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                    </button>
                  </div>
                  {linkResults !== null && (
                    <div className="mt-2 space-y-1.5">
                      {linkResults.length === 0 && <p className="text-xs text-muted-foreground/60">No unlinked tasks found.</p>}
                      {linkResults.map(t => (
                        <button key={t.id} disabled={busy} onClick={() => doLinkTask(t)}
                          className="w-full text-left flex items-center gap-2 bg-card border border-border rounded-lg px-3 py-2 hover:border-violet-500/40 transition-colors disabled:opacity-50">
                          <span className="text-[10px] font-mono text-muted-foreground shrink-0">#{t.task_number ?? '—'}</span>
                          <span className="text-xs font-medium truncate flex-1">{t.title}</span>
                          <span className="text-[10px] text-muted-foreground shrink-0">{t.client?.name ? `${t.client.name} · ` : ''}{t.status} · {fmtDate(t.task_date)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* ── The brief ──
                  New requests carry the shared Content Brief (formatted
                  caption, images, notes, links) — identical to the Calendar.
                  Older requests keep their original fields, read-only. */}
              {asContentBrief(open.content_brief) ? (
                <ContentBriefView
                  brief={asContentBrief(open.content_brief)!}
                  title={open.title}
                  clientId={open.client?.id ?? open.client_id ?? null}
                  platforms={open.social_meta?.platforms}
                  scheduledDate={open.social_meta?.scheduled_date}
                />
              ) : (open.description || open.design_plan || open.remarks) ? (
                <div className="space-y-4">
                  <p className="text-[10px] text-muted-foreground/70">Earlier brief format · read-only</p>
                  {open.description && (
                    <div>
                      <p className={SECTION_LABEL}>Brief</p>
                      <BriefText text={open.description} />
                    </div>
                  )}
                  {open.design_plan && (
                    <div>
                      <p className={SECTION_LABEL}>Design plan</p>
                      <BriefText text={open.design_plan} />
                    </div>
                  )}
                  {open.remarks && (
                    <div>
                      <p className={SECTION_LABEL}>Requester remarks</p>
                      <BriefText text={open.remarks} />
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground/70 italic">No brief added.</p>
              )}

              {/* Links as compact chips */}
              {(open.content_link || open.reference_link || open.deliverables_link || open.drive_folder_link || (!open.content_brief && (open.extra_links || []).length > 0)) && (
                <div>
                  <p className={SECTION_LABEL}>Links</p>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      open.drive_folder_link && { href: open.drive_folder_link, label: 'Drive folder', tone: 'blue' },
                      open.content_link && { href: open.content_link, label: 'Content', tone: 'blue' },
                      open.reference_link && { href: open.reference_link, label: 'Reference', tone: 'blue' },
                      open.deliverables_link && { href: open.deliverables_link, label: 'Deliverables', tone: 'green' },
                      // A brief's links are shown in the brief itself (extra_links mirrors them).
                      ...(open.content_brief ? [] : (open.extra_links || []).map((l: any) => ({ href: l.url, label: l.label || l.url, tone: 'blue' }))),
                    ].filter(Boolean).map((l: any, i: number) => (
                      <a key={i} href={l.href} target="_blank" rel="noreferrer"
                        className={`inline-flex items-center gap-1 max-w-[260px] px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                          l.tone === 'green'
                            ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15'
                            : 'bg-blue-500/8 border-blue-500/20 text-blue-700 dark:text-blue-300 hover:bg-blue-500/12'}`}>
                        <Link2 className="w-3 h-3 shrink-0" /><span className="truncate">{l.label}</span>
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {/* Open revisions */}
              {revisions.filter(v => v.status === 'open').length > 0 && (
                <div className="bg-pink-500/5 border border-pink-500/25 rounded-xl p-3.5">
                  <p className="text-xs font-semibold text-pink-400 mb-2">Open revisions</p>
                  <div className="space-y-2">
                    {revisions.filter(v => v.status === 'open').map(v => (
                      <div key={v.id} className="flex items-start justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <p className="text-foreground/90">{v.note}</p>
                          {v.link && <a href={v.link} target="_blank" rel="noreferrer" className="text-blue-400 hover:underline">{v.link}</a>}
                          <p className="text-[10px] text-muted-foreground/60 mt-0.5">{fmtDT(v.created_at)} · {v.requested_by_type}</p>
                        </div>
                        {perms.manage && (
                          <button onClick={async () => { const res = await markRevisionAddressed(v.id); if (res.ok) setRevisions(prev => prev.map(x => x.id === v.id ? { ...x, status: 'addressed' } : x)); else toastError('Could not mark it addressed', res.error) }}
                            className="text-[11px] px-2 py-1 rounded-md bg-secondary hover:bg-secondary/70 shrink-0 transition-colors">Addressed</button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* ── One composer: reply to the requester, or an internal note ── */}
              {perms.manage && (
                <div className="rounded-xl border border-border bg-card">
                  <div className="flex items-center gap-1 px-2 pt-2">
                    {([['reply', 'Reply to requester'], ['note', 'Internal note']] as const).map(([k, label]) => (
                      <button key={k} onClick={() => setComposeMode(k)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                          composeMode === k
                            ? k === 'reply' ? 'bg-violet-500/10 text-violet-700 dark:text-violet-300' : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            : 'text-muted-foreground hover:text-foreground'}`}>
                        {label}
                      </button>
                    ))}
                    <span className="ml-auto pr-1 text-[10px] text-muted-foreground/70">
                      {composeMode === 'reply' ? 'Visible to the client / agency' : 'Only your team sees this'}
                    </span>
                  </div>
                  <div className="flex items-end gap-2 p-2">
                    {composeMode === 'reply' ? (
                      <input value={updateMsg} onChange={e => setUpdateMsg(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && updateMsg.trim()) { e.preventDefault(); doPostUpdate() } }}
                        className="flex-1 bg-secondary/60 border border-transparent rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-violet-500/40"
                        placeholder='e.g. "Please upload your content to the Drive folder"' />
                    ) : (
                      <input value={noteMsg} onChange={e => setNoteMsg(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && noteMsg.trim()) { e.preventDefault(); doPostNote() } }}
                        className="flex-1 bg-amber-500/[0.06] border border-transparent rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-amber-500/40"
                        placeholder='e.g. "Called client, awaiting brand assets"' />
                    )}
                    <button
                      onClick={composeMode === 'reply' ? doPostUpdate : doPostNote}
                      disabled={busy || !(composeMode === 'reply' ? updateMsg : noteMsg).trim()}
                      className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold transition-opacity disabled:opacity-40 shrink-0 ${
                        composeMode === 'reply' ? 'gradient-bg text-white' : 'bg-amber-500 text-white'}`}>
                      <Send className="w-3.5 h-3.5" />{composeMode === 'reply' ? 'Send' : 'Add note'}
                    </button>
                  </div>
                  {/* The request's pinned notes field — kept, but folded away. */}
                  <details className="group border-t border-border/60" open={!!notes}>
                    <summary className="flex items-center gap-1.5 px-3 py-2 text-[11px] font-medium text-muted-foreground cursor-pointer select-none list-none hover:text-foreground">
                      <ChevronRight className="w-3 h-3 transition-transform group-open:rotate-90" />
                      Pinned internal notes {notes ? '' : '(none)'}
                    </summary>
                    <div className="flex items-end gap-2 px-2 pb-2">
                      <textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)}
                        placeholder="Anything the team should always see on this request…"
                        className="flex-1 bg-secondary/60 border border-transparent rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:border-violet-500/40" />
                      <button onClick={doSaveNotes} disabled={busy} aria-label="Save notes" title="Save notes"
                        className="h-9 px-3 rounded-lg bg-secondary border border-border hover:bg-secondary/70 disabled:opacity-50 transition-colors shrink-0">
                        <Save className="w-4 h-4" />
                      </button>
                    </div>
                  </details>
                </div>
              )}

              {/* Timeline */}
              {perms.activity && (
                <div>
                  <p className={SECTION_LABEL}>Activity</p>
                  {tlLoading ? (
                    <p className="text-xs text-muted-foreground flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…</p>
                  ) : (
                    <div className="space-y-2.5">
                      {timeline.length === 0 && <p className="text-xs text-muted-foreground/50">No activity yet.</p>}
                      {timeline.map(a => (
                        <div key={a.id} className="flex items-start gap-2.5">
                          <Clock className="w-3 h-3 text-muted-foreground/50 mt-1 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-xs text-foreground/90">{activityText(a)}</p>
                              <span className={`text-[9px] px-1.5 py-0.5 rounded-full border ${VIS_CHIP[a.visibility] || VIS_CHIP.internal}`}>{a.visibility}</span>
                            </div>
                            <p className="text-[10px] text-muted-foreground/60 mt-0.5">{fmtDT(a.created_at)} · {a.actor_label || a.actor_type}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
              </>
            )}
          </div>
        </ModalOverlay>
      )}

      {/* ── New Request (staff-created opportunity) ──────────────────────────
          Client, then the shared Content Brief block (same as the Social
          Calendar's "Plan an item"), with this page's workflow fields —
          service, due date, assignee, priority — inside it. Value and the
          planned / complimentary flags fold under "More options". */}
      {showNew && (() => {
        const field = 'w-full h-10 bg-background border border-border rounded-lg px-3 text-sm focus:outline-none focus:border-violet-500/50 focus:ring-2 focus:ring-violet-500/15 transition-colors'
        const label = 'block text-xs font-medium text-foreground/80 mb-1.5'
        const hasMore = !!((perms.value && newForm.estimatedValue) || newForm.isPlanned || newForm.isChecklist)
        return (
        <ModalOverlay onClose={() => setShowNew(false)}>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full max-w-2xl shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden">
            <div className="flex items-start justify-between px-5 py-4 border-b border-border shrink-0 gap-3">
              <div>
                <h2 className="font-bold text-base">New design request</h2>
                <p className="text-xs text-muted-foreground mt-0.5">Goes to the inbox as New — it becomes a task when you press Start.</p>
              </div>
              <button onClick={() => setShowNew(false)} aria-label="Close" className="p-1.5 rounded-lg hover:bg-secondary text-muted-foreground"><X className="w-4 h-4" /></button>
            </div>
            <div className="overflow-y-auto flex-1 px-5 py-4 space-y-4">
              <DraftRecoveryBanner draft={draft} onRestore={setNewForm} label="Unsent request" />

              {/* Client + Service: who it's for and what it is. Service is the
                  only "type" question — the brief's content type is filled in
                  from it on save, so nobody picks the same thing twice. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                <label className={label}>Client <span className="text-red-500">*</span></label>
                  <Combobox
                    options={clients.map(c => ({ id: c.id, label: c.name, sub: clientPickerSub(c) }))}
                    value={newForm.clientId}
                    onChange={id => setNewForm(f => ({ ...f, clientId: id }))}
                    placeholder="Search client…"
                    sortKey="clients"
                    onAddNew={canAddClient ? (q => setQuickClient(q)) : undefined}
                    addNewLabel={canAddRealClient ? 'Add client' : 'Add draft client'}
                  />
                {driveLinkOf(newForm.clientId) && (
                  <a href={driveLinkOf(newForm.clientId)!} target="_blank" rel="noreferrer"
                    className="mt-1.5 inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline">
                    <FolderOpen className="w-3.5 h-3.5" /> Client&rsquo;s Drive folder
                  </a>
                )}
              </div>
                <div>
                  <label className={label}>Task</label>
                  <Select value={newForm.serviceId}
                    onChange={e => { setTaskTouched(true); setNewForm(f => ({ ...f, serviceId: e.target.value })) }}
                    className={`${field} ${newForm.serviceId ? '' : 'text-muted-foreground'}`}>
                    <option value="">Select task…</option>
                    {/* This client's usual tasks first, then everything else. */}
                    {clientTaskIds.length > 0 ? (
                      <>
                        <optgroup label="Usual for this client">
                          {services.filter(sv => clientTaskIds.includes(sv.id)).map(sv => <option key={sv.id} value={sv.id}>{sv.name}</option>)}
                        </optgroup>
                        <optgroup label="All tasks">
                          {services.filter(sv => !clientTaskIds.includes(sv.id)).map(sv => <option key={sv.id} value={sv.id}>{sv.name}</option>)}
                        </optgroup>
                      </>
                    ) : services.map(sv => <option key={sv.id} value={sv.id}>{sv.name}</option>)}
                  </Select>
                  {/* Why it was pre-filled, plus one-tap alternatives. */}
                  {!taskTouched && taskPrediction?.serviceId && newForm.serviceId === taskPrediction.serviceId && (
                    <p className="mt-1.5 flex items-center gap-1 text-[11px] text-violet-700 dark:text-violet-300">
                      <Sparkles className="w-3 h-3 shrink-0" /><span className="truncate">Suggested — {taskPrediction.reason}</span>
                    </p>
                  )}
                  {(() => {
                    const chips = (taskPrediction?.ranked ?? []).filter(r => r.serviceId !== newForm.serviceId)
                    if (!chips.length) return null
                    return (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {chips.map(r => (
                          <button key={r.serviceId} type="button" title={r.reason}
                            onClick={() => { setTaskTouched(true); setNewForm(f => ({ ...f, serviceId: r.serviceId })) }}
                            className="px-2 py-0.5 rounded-full text-[11px] border border-border bg-secondary/60 text-muted-foreground hover:text-foreground hover:border-violet-500/40 transition-colors">
                            {services.find(sv => sv.id === r.serviceId)?.name}
                          </button>
                        ))}
                      </div>
                    )
                  })()}
                </div>
              </div>

              <ContentBriefFields
                title={newForm.title}
                onTitleChange={title => setNewForm(f => ({ ...f, title }))}
                value={newForm.brief}
                onChange={brief => setNewForm(f => ({ ...f, brief }))}
                titlePlaceholder="e.g. Onam campaign poster set"
                clientId={newForm.clientId || null}
                smartTitle
                titleSuggestions={requestTitles}
                onError={(t, d) => toastError(t, d)}
                showContentType={false}
              >
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className={label}>Due date</label>
                    <input type="date" value={newForm.dueDate} onChange={e => setNewForm(f => ({ ...f, dueDate: e.target.value }))} className={field} />
                  </div>
                  <div>
                    <label className={label}>Assign to</label>
                    <Select value={newForm.assignedEmployeeId} onChange={e => setNewForm(f => ({ ...f, assignedEmployeeId: e.target.value }))} className={field}>
                      <option value="">Unassigned</option>
                      {employees.map(e => <option key={e.id} value={e.id}>{dn(e)}</option>)}
                    </Select>
                  </div>
                  <div>
                    <label className={label}>Priority</label>
                    <Select value={newForm.priority} onChange={e => setNewForm(f => ({ ...f, priority: e.target.value }))} className={field}>
                      <option value="low">Low</option>
                      <option value="normal">Normal</option>
                      <option value="high">High</option>
                      <option value="urgent">Urgent</option>
                    </Select>
                  </div>
                </div>
              </ContentBriefFields>

              <details className="group rounded-xl border border-border/70" open={hasMore}>
                <summary className="flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium text-muted-foreground cursor-pointer select-none list-none hover:text-foreground">
                  <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" />
                  More options
                  <span className="font-normal text-muted-foreground/70">· {perms.value ? 'value, planned, complimentary' : 'planned, complimentary'}</span>
                </summary>
                <div className="px-3 pb-3 space-y-3.5">
                  {perms.value && (
                  <div>
                    <label className={label}>Estimated value (₹)</label>
                    <input type="number" min="0" value={newForm.estimatedValue}
                      onChange={e => setNewForm(f => ({ ...f, estimatedValue: e.target.value }))}
                      placeholder="Uses the Pricing Matrix price if blank" className={field} />
                  </div>
                  )}
                  <label className="flex items-start gap-2 text-xs cursor-pointer select-none">
                    <input type="checkbox" checked={newForm.isPlanned}
                      onChange={e => setNewForm(f => ({ ...f, isPlanned: e.target.checked }))}
                      className="w-3.5 h-3.5 rounded accent-violet-500 mt-0.5" />
                    <span><span className="font-medium">Planned / future campaign</span><span className="block text-muted-foreground">Shows a &ldquo;Planned&rdquo; tag in the inbox.</span></span>
                  </label>
                  {/* Complimentary work — highlight icons thrown in with a package,
                      the setup a new brand needs. Assigned and tracked like anything
                      else; it just never becomes a task and never reaches a bill. */}
                  <label className="flex items-start gap-2 text-xs cursor-pointer select-none">
                    <input type="checkbox" checked={newForm.isChecklist}
                      onChange={e => setNewForm(f => ({ ...f, isChecklist: e.target.checked }))}
                      className="w-3.5 h-3.5 rounded accent-emerald-500 mt-0.5" />
                    <span><span className="font-medium text-emerald-700 dark:text-emerald-300">Complimentary / setup work</span><span className="block text-muted-foreground">Never a task, never billed, never shown to the client.</span></span>
                  </label>
                </div>
              </details>
            </div>
            <div className="px-5 py-3.5 border-t border-border flex items-center justify-end gap-2 shrink-0">
              <DraftSavedHint draft={draft} className="mr-auto" />
              <button onClick={() => setShowNew(false)}
                className="h-10 px-4 text-sm rounded-lg border border-border hover:bg-secondary transition-colors">Cancel</button>
              <button onClick={doCreate} disabled={creating || !newForm.clientId || !newForm.title.trim()}
                className="inline-flex items-center gap-1.5 h-10 px-4 text-sm font-semibold rounded-lg gradient-bg text-white shadow-sm hover:opacity-90 disabled:opacity-50 transition-opacity">
                {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Create request
              </button>
            </div>
          </div>
        </ModalOverlay>
        )
      })()}

      {/* ── Share modal ── */}
      {showShare && (
        <ModalOverlay onClose={() => setShowShare(false)}>
          <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full max-w-xl shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border shrink-0">
              <div>
                <h2 className="font-bold text-base flex items-center gap-2"><Share2 className="w-4 h-4 text-violet-400" /> Share Status</h2>
                <p className="text-xs text-muted-foreground mt-0.5">Download a PNG of a client&rsquo;s pending &amp; ongoing works.</p>
              </div>
              <button onClick={() => setShowShare(false)} className="p-1.5 rounded-lg hover:bg-secondary text-muted-foreground"><X className="w-4 h-4" /></button>
            </div>
            <div className="overflow-y-auto flex-1 p-5 space-y-4">
              <div className="flex flex-wrap gap-3 items-end">
                <div className="flex-1 min-w-40">
                  <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60">Client</label>
                  <Select value={shareClientId} onChange={e => setShareClientId(e.target.value)}
                    className="mt-1 w-full bg-secondary border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-violet-500/50">
                    <option value="">Select client…</option>
                    {filterClients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                  </Select>
                </div>
                <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none pb-2">
                  <input type="checkbox" checked={shareIncludeCompleted}
                    onChange={e => setShareIncludeCompleted(e.target.checked)}
                    className="w-3.5 h-3.5 rounded accent-violet-500" />
                  Include completed
                </label>
              </div>

              {shareClientId && shareRequests.length === 0 && (
                <p className="text-xs text-muted-foreground/60 text-center py-4">No pending or ongoing requests for this client.</p>
              )}

              {shareClientId && shareRequests.length > 0 && (
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60 mb-2">Preview</p>
                  <div
                    ref={shareCardRef}
                    style={{ background: '#111827', padding: '24px', borderRadius: '16px', fontFamily: 'system-ui, -apple-system, sans-serif', color: '#f9fafb' }}
                  >
                    <div style={{ marginBottom: '16px', paddingBottom: '12px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                      <div style={{ fontSize: '15px', fontWeight: 700, letterSpacing: '-0.01em' }}>Cirqle Works</div>
                      <div style={{ fontSize: '12px', color: '#9ca3af', marginTop: '3px' }}>Works in Progress — {shareClientName}</div>
                      <div style={{ fontSize: '10px', color: '#6b7280', marginTop: '3px' }}>
                        {new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
                      </div>
                    </div>
                    {shareRequests.map((r, i) => (
                      <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px', padding: '10px 12px', background: '#1f2937', borderRadius: '10px' }}>
                        <span style={{ fontSize: '10px', fontWeight: 700, color: '#8b5cf6', minWidth: '18px', textAlign: 'right' }}>#{i + 1}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '13px', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title}</div>
                          {r.due_date && <div style={{ fontSize: '10px', color: '#9ca3af', marginTop: '2px' }}>due {fmtDate(r.due_date)}</div>}
                        </div>
                        <span style={{ fontSize: '10px', padding: '3px 8px', borderRadius: '20px', border: '1px solid', whiteSpace: 'nowrap', flexShrink: 0, ...getShareStatusStyle(r.status) }}>
                          {CLIENT_STATUS_LABEL[r.client_status] || STATUS_LABEL[r.status] || r.status}
                        </span>
                      </div>
                    ))}
                    <div style={{ marginTop: '14px', fontSize: '10px', color: '#4b5563', textAlign: 'center', letterSpacing: '0.05em' }}>
                      CIRQLE DESIGN · cirqle.work
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="px-5 py-4 border-t border-border flex justify-end gap-2 shrink-0">
              <button onClick={() => setShowShare(false)}
                className="px-4 py-2 text-sm rounded-xl bg-secondary border border-border hover:bg-secondary/70 transition-colors">Cancel</button>
              <button
                onClick={downloadShareImage}
                disabled={!shareClientId || shareRequests.length === 0 || shareGenerating}
                className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-xl gradient-bg text-white hover:opacity-90 disabled:opacity-50 transition-opacity">
                {shareGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Share2 className="w-4 h-4" />}
                Download PNG
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      {/* ── Bulk action toolbar ── */}
      {batchSel.mode && (
        <BatchActionBar
          count={batchSel.count}
          onClear={batchSel.clear}
          busy={bulkBusy}
          actions={[
            { key: 'in_progress', label: 'On Going', icon: <Clock className="w-3.5 h-3.5" />, tint: 'blue', onClick: () => doBulkStatus('in_progress', 'mark on going') },
            { key: 'completed', label: 'Completed', icon: <CheckCircle2 className="w-3.5 h-3.5" />, tint: 'emerald', onClick: () => doBulkStatus('completed', 'mark completed') },
            { key: 'archived', label: 'Archive', icon: <Inbox className="w-3.5 h-3.5" />, tint: 'amber', onClick: () => doBulkStatus('archived', 'archive') },
            { key: 'cancelled', label: 'Cancel', icon: <X className="w-3.5 h-3.5" />, tint: 'red', onClick: () => doBulkStatus('cancelled', 'cancel') },
            { key: 'assign', label: 'Assign', icon: <UserRound className="w-3.5 h-3.5" />, tint: 'cyan', onClick: () => setBulkAssignOpen(true) },
            // Clearing out is done from the two closed tabs, where nothing is under way.
            ...(perms.delete && (tab === 'rejected' || tab === 'archived')
              ? [{ key: 'delete', label: 'Delete', icon: <Trash2 className="w-3.5 h-3.5" />, tint: 'red', onClick: () => askDelete([...batchSel.selected]) }]
              : []),
          ] as BatchAction[]}
        />
      )}

      {/* The affected count, before anything is written. */}
      {bulkConfirm && (
        <ConfirmDialog
          title={`${bulkConfirm.verb[0].toUpperCase()}${bulkConfirm.verb.slice(1)} ${batchSel.count} request${batchSel.count !== 1 ? 's' : ''}?`}
          body={describeBulkPlan(batchSel.count, bulkConfirm.verb, 'request')}
          confirmLabel="Apply"
          onConfirm={() => { const run = bulkConfirm.run; setBulkConfirm(null); run() }}
          onCancel={() => setBulkConfirm(null)}
        />
      )}

      {deleteAsk && (
        <ConfirmDialog
          danger
          title={deleteAsk.ids.length === 1 ? 'Delete this request for good?' : `Delete ${deleteAsk.ids.length} requests for good?`}
          body={deleteRequestsWarning({ count: deleteAsk.ids.length, title: deleteAsk.title, keeping: deleteAsk.keeping })}
          confirmLabel="Delete"
          requireTypedText={deleteAsk.ids.length > 1 ? 'delete' : undefined}
          onConfirm={() => { const { ids } = deleteAsk; setDeleteAsk(null); void runDelete(ids) }}
          onCancel={() => setDeleteAsk(null)}
        />
      )}

      {/* ── Bulk Assign modal ── */}
      {bulkAssignOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-card border border-border rounded-2xl w-full max-w-sm shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Assign {batchSel.count} request{batchSel.count !== 1 ? 's' : ''}</h3>
              <button onClick={() => setBulkAssignOpen(false)} className="p-1 rounded text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
            <Select value={bulkAssignEmpId} onChange={e => setBulkAssignEmpId(e.target.value)}
              className="w-full bg-secondary border border-foreground/15 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-violet-500/50">
              <option value="">Unassign</option>
              {employees.map(e => <option key={e.id} value={e.id}>{dn(e)}</option>)}
            </Select>
            <div className="flex gap-2">
              <button onClick={() => setBulkAssignOpen(false)} className="flex-1 px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-secondary">Cancel</button>
              <button onClick={doBulkAssign} disabled={bulkBusy}
                className="flex-1 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-500 disabled:opacity-50">
                {bulkBusy ? 'Saving…' : 'Apply'}
              </button>
            </div>
          </div>
        </div>
      )}

      {quickClient !== null && (
        <QuickCreateClientModal
          initialName={quickClient}
          canSeePricing={false}
          canAddReal={canAddRealClient}
          defaultDraft
          onClose={() => setQuickClient(null)}
          onCreated={client => {
            setAddedClients(prev => [{ id: client.id, name: client.name, code: client.code, is_draft: client.is_draft }, ...prev])
            setNewForm(f => ({ ...f, clientId: client.id }))
            setQuickClient(null)
            success(client.is_draft ? `Draft client "${client.name}" added` : `Client "${client.name}" added`,
              client.is_draft ? 'Raise the trial request now — approve them later on the Clients page' : undefined)
          }}
        />
      )}
      <ToastContainer toasts={toasts} onDismiss={dismiss} />
      </div>
    </>
  )
}
