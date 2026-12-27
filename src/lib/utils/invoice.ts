// Invoice numbers: see lib/invoices/numbering (generateInvoiceNumber).
// Quotation numbers: see lib/quotations (allocateQuotationNumber). The old
// generateQuotationNumber here returned QUO-YYMM-ClientCode with no suffix,
// which collided on the UNIQUE quotation_number for a client's second
// quotation in a month.

/**
 * Check if invoice is overdue
 */
export function isOverdue(dueDate: string, status: string, issueDate?: string): boolean {
  if (status === 'paid' || status === 'cancelled' || status === 'bad_debt') return false
  // Not sent yet, so nothing is owed: a late draft belongs to "To send", not
  // Overdue (it was being counted in both — audit 2026-10-23).
  if (status === 'draft' || status === 'reviewed') return false
  const today = new Date(); today.setHours(0, 0, 0, 0)
  if (dueDate) {
    const due = new Date(dueDate)
    if (!isNaN(due.getTime())) return due < today
  }
  // No due_date set — treat as net-30 from issue date
  if (issueDate) {
    const iss = new Date(issueDate)
    if (!isNaN(iss.getTime())) {
      iss.setDate(iss.getDate() + 30)
      return iss < today
    }
  }
  return false
}

/**
 * Get status color for UI
 */
export function getStatusColor(status: string): string {
  // Light mode uses darker -700 text for contrast on the tinted background;
  // dark mode keeps the lighter -300/-400 text via the `dark:` variant.
  const colors: Record<string, string> = {
    draft:       'bg-gray-500/20 text-gray-700 border border-gray-500/30 dark:text-gray-400',
    reviewed:    'bg-violet-500/20 text-violet-700 border border-violet-500/30 dark:text-violet-400',
    finalized:   'bg-indigo-500/20 text-indigo-700 border border-indigo-500/30 dark:text-indigo-400',
    sent:        'bg-blue-500/20 text-blue-700 border border-blue-500/30 dark:text-blue-400',
    partial:     'bg-orange-500/20 text-orange-700 border border-orange-500/30 dark:text-orange-400',
    paid:        'bg-green-500/20 text-green-700 border border-green-500/30 dark:text-green-400',
    overdue:     'bg-red-500/20 text-red-700 border border-red-500/30 dark:text-red-400',
    cancelled:   'bg-gray-500/20 text-gray-600 border border-gray-500/20 dark:text-gray-500',
    bad_debt:    'bg-red-900/30 text-red-700 border border-red-900/40 dark:text-red-500',
    approved:    'bg-green-500/20 text-green-700 border border-green-500/30 dark:text-green-400',
    rejected:    'bg-red-500/20 text-red-700 border border-red-500/30 dark:text-red-400',
    converted:   'bg-purple-500/20 text-purple-700 border border-purple-500/30 dark:text-purple-400',
    pending:     'bg-yellow-500/20 text-yellow-700 border border-yellow-500/30 dark:text-yellow-400',
    in_progress: 'bg-blue-500/20 text-blue-700 border border-blue-500/30 dark:text-blue-300',
    delivered:   'bg-violet-500/20 text-violet-700 border border-violet-500/30 dark:text-violet-300',
    done:        'bg-green-500/20 text-green-700 border border-green-500/30 dark:text-green-400',
    invoiced:    'bg-blue-500/20 text-blue-700 border border-blue-500/30 dark:text-blue-400',
  }
  return colors[status] || 'bg-gray-500/20 text-gray-700 border border-gray-500/30 dark:text-gray-400'
}

export function getStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    draft:       'Draft',
    reviewed:    'Reviewed',
    finalized:   'Finalized',
    sent:        'Sent',
    partial:     'Partial',
    paid:        'Paid',
    overdue:     'Overdue',
    // Not a stored status — a list filter (see isDueToSend). Named here so the
    // active-filter chip reads "To send" instead of the raw key.
    to_send:     'To send',
    // Also a list filter: every draft not sent yet, including ones not due
    // (next month's drafts still collecting work). The dashboard's
    // "Drafts not sent" figure opens it, so the list matches the number.
    unsent:      'Not sent yet',
    cancelled:   'Cancelled',
    bad_debt:    'Bad Debt',
    approved:    'Approved',
    rejected:    'Rejected',
    converted:   'Converted',
    pending:     'New',
    in_progress: 'In Progress',
    delivered:   'Delivered',
    done:        'Done',
    invoiced:    'Invoiced',
  }
  return labels[status] || status
}

/** Next logical action for an invoice status */
export function getNextAction(status: string): { label: string; next: string } | null {
  const map: Record<string, { label: string; next: string }> = {
    draft:     { label: 'Mark Reviewed', next: 'reviewed' },
    reviewed:  { label: 'Mark Sent',     next: 'sent' },
    // NOT "Record Payment" — this only flips the status, it records no amount
    // and creates no cashbook entry. It sat next to the real green Record
    // Payment button wearing the same label, which is how an invoice ends up
    // reading "Partial" with paid_amount still 0.
    sent:      { label: 'Mark Partial',  next: 'partial' },
    partial:   { label: 'Mark Paid',     next: 'paid' },
  }
  return map[status] || null
}

/**
 * The next step to OFFER on an invoice: getNextAction, minus the steps the
 * server would refuse. "Mark Partial" needs a part payment on the invoice and
 * "Mark Paid" needs nothing left to pay; recording a payment sets both on its
 * own, so without this the first button on every sent invoice could only ever
 * answer "only part-paid invoices can be partial".
 */
export function nextActionFor(inv: {
  status: string
  total_amount?: number | null
  paid_amount?: number | null
}): { label: string; next: string } | null {
  const act = getNextAction(inv.status)
  if (!act) return null
  const total = Number(inv.total_amount || 0)
  const paid = Number(inv.paid_amount || 0)
  if (act.next === 'partial' && !(paid > 0.005 && paid < total - 0.005)) return null
  if (act.next === 'paid' && total - paid > 0.005) return null
  return act
}

/**
 * Line-item order: by the task's date, oldest first. Manual lines (no task, so
 * no date) sink to the bottom, and ties fall back to display_order so the order
 * is stable. Shared by the detail panel and the PDF/print renderer so what you
 * see on screen is the order the client receives.
 */
export function compareInvoiceItems(a: any, b: any): number {
  const dateA = a?.task?.task_date || ''
  const dateB = b?.task?.task_date || ''
  if (dateA && dateB) {
    if (dateA !== dateB) return dateA.localeCompare(dateB)
  } else if (dateA && !dateB) {
    return -1
  } else if (!dateA && dateB) {
    return 1
  }
  return (a?.display_order ?? 0) - (b?.display_order ?? 0)
}

/** Whether an invoice is editable (items can be changed) */
export function isEditable(status: string): boolean {
  return status === 'draft' || status === 'reviewed'
}

/** Format a billing period label */
export function formatBillingPeriod(start?: string, end?: string): string {
  if (!start) return '—'
  const d = new Date(start + 'T00:00:00')
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
}

/**
 * Statuses an invoice can be in before it has gone to the client.
 * `sent`, `partial`, `paid` and the closed states are all past this point.
 */
const NOT_YET_SENT = ['draft', 'reviewed'] as const

/**
 * Is this invoice waiting to be sent NOW?
 *
 * The list mixes two billing cycles for most of a month. On the 4th of
 * September the drafts on screen are next month's — auto-collecting September's
 * work, issue date 1 October — sitting alongside the one August invoice that
 * actually needs to go out today. Filtering by "draft" shows the wrong five;
 * filtering by "reviewed" only helps if someone already reviewed it.
 *
 * The invoice's own `issue_date` is what separates them: it is the day the
 * invoice is meant to be raised. Not yet sent, and that day has arrived, means
 * it is late or due — and that is the whole answer to "what do I send today".
 *
 * An invoice with no issue date is treated as due, on the grounds that it has
 * nothing scheduling it for later and should not hide from the one view whose
 * job is to catch stragglers.
 */
export function isDueToSend(
  inv: { status?: string | null; issue_date?: string | null },
  todayIso: string,
): boolean {
  if (!NOT_YET_SENT.includes((inv.status ?? '') as typeof NOT_YET_SENT[number])) return false
  const issue = (inv.issue_date ?? '').slice(0, 10)
  if (!issue) return true
  return issue <= todayIso
}
