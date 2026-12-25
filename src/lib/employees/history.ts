/**
 * Plain labels for an employee's activity rows. Only the action (and, for one
 * case, a marker in the detail) is read: raw values in older detail payloads
 * are never shown.
 */
const LABELS: Record<string, string> = {
  employee_created: 'Added',
  employee_archived: 'Archived',
  designation_changed: 'Designation changed',
  edited: 'Details updated',
  services_assigned: 'Departments or services changed',
  invite_created: 'Invitation prepared',
  invite_revoked: 'Invitation revoked',
  registered: 'Registered',
  correction_requested: 'Correction requested',
  correction_approved: 'Correction approved',
  correction_declined: 'Correction declined',
  correction_cancelled: 'Correction cancelled',
  password_reset: 'Temporary password issued',
  pay_changed: 'Pay details changed',
  restored: 'Restored from archive',
}

export function historyLabel(action: string | null | undefined, detail: unknown): string {
  const d = (detail && typeof detail === 'object' && !Array.isArray(detail)) ? detail as Record<string, unknown> : {}
  if (action === 'employee_created' && d.event === 'restored_from_archive') return 'Restored from archive'
  if (action === 'edited' && typeof d.section === 'string') return SECTION_LABEL[d.section] ?? 'Details updated'
  return (action && LABELS[action]) || 'Updated'
}

const SECTION_LABEL: Record<string, string> = {
  contact: 'Contact details updated',
  personal: 'Personal details updated',
  work: 'Work details updated',
  role: 'Designation changed',
  pay: 'Pay details changed',
}
