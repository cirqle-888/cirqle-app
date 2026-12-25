/**
 * What the signed-in person may do on People → Employees, in one place, so the
 * page, the quick panel, the server actions and the nav agree.
 *
 * Each grant is independent: seeing pay does not imply editing it, editing
 * contact details does not imply assigning a designation, and so on. An absent
 * user (no identity, failed lookup) gets nothing.
 */
import type { CurrentUser } from '@/lib/permissions/check'

type Viewer = Pick<CurrentUser, 'employeeId' | 'isAdmin' | 'isArchived' | 'permissions'> & { isViewAs?: boolean }

/** Keys that open the directory. payroll.view is here because payroll already lists every employee. */
export const DIRECTORY_PERMS = [
  'employees.view', 'employees.view_full', 'employees.edit', 'employees.create',
  'employees.archive', 'employees.review_change_requests', 'employees.manage_agreements',
  'payroll.view',
] as const

/** Keys that see every employee rather than only service colleagues. */
const SEE_EVERYONE_PERMS = [
  'employees.view_full', 'employees.edit', 'employees.create', 'employees.archive',
  'employees.review_change_requests', 'employees.manage_agreements', 'payroll.view',
]

export interface DirectoryCaps {
  canBrowse: boolean
  /** false → the list is narrowed to service colleagues (lib/scope/employee-scope). */
  seesEveryone: boolean
  canSeeContacts: boolean
  canSeePersonal: boolean
  canCreate: boolean
  canEdit: boolean
  canInvite: boolean
  canArchive: boolean
  canReview: boolean
  canAssignDesignation: boolean
  canEditPay: boolean
  canSeeAnyPay: boolean
  canManageAgreements: boolean
  canPreviewAccess: boolean
  /** Admin browsing as someone else: everything is read-only. */
  readOnly: boolean
}

const NONE: DirectoryCaps = {
  canBrowse: false, seesEveryone: false, canSeeContacts: false, canSeePersonal: false,
  canCreate: false, canEdit: false, canInvite: false, canArchive: false, canReview: false,
  canAssignDesignation: false, canEditPay: false, canSeeAnyPay: false,
  canManageAgreements: false, canPreviewAccess: false, readOnly: true,
}

export function directoryCaps(user: Viewer | null | undefined): DirectoryCaps {
  if (!user || user.isArchived) return NONE
  const has = (k: string) => user.isAdmin || user.permissions.has(k)
  const ro = !!user.isViewAs
  const write = (v: boolean) => v && !ro
  return {
    canBrowse: DIRECTORY_PERMS.some(has),
    seesEveryone: user.isAdmin || SEE_EVERYONE_PERMS.some(has),
    canSeeContacts: has('employees.view_full') || has('employees.edit'),
    canSeePersonal: has('employees.view_full') || has('employees.edit'),
    canCreate: write(has('employees.create')),
    canEdit: write(has('employees.edit')),
    canInvite: write(has('employees.edit')),
    canArchive: write(has('employees.archive')),
    canReview: write(has('employees.review_change_requests')),
    // Same rule as employee-write.ts PRIVILEGE_ESCALATING_FIELDS: admin only.
    canAssignDesignation: write(user.isAdmin),
    canEditPay: write(user.isAdmin),
    canSeeAnyPay: has('payroll.view_amounts'),
    canManageAgreements: write(has('employees.manage_agreements')),
    canPreviewAccess: user.isAdmin,
    readOnly: ro,
  }
}

export interface SubjectCaps {
  canOpen: boolean
  isSelf: boolean
  canSeeContacts: boolean
  canSeePersonal: boolean
  canSeePay: boolean
  canSeeWork: boolean
  canSeeHistory: boolean
  /** Edits on an admin's record need an admin (employee-actions ADMIN_ACCOUNT_REFUSAL). */
  canEdit: boolean
  canInvite: boolean
  canArchive: boolean
  canAssignDesignation: boolean
  canEditPay: boolean
  canManageAgreements: boolean
  canReview: boolean
  canRequestCorrection: boolean
  canPreviewAccess: boolean
}

/**
 * Grants for one subject. `visible` is whether the subject is inside the
 * viewer's colleague scope (always true for seesEveryone viewers).
 */
export function subjectCaps(
  user: Viewer | null | undefined,
  subject: { id: string; isAdminDesignation: boolean },
  visible: boolean,
): SubjectCaps {
  const d = directoryCaps(user)
  const isSelf = !!user && !user.isArchived && user.employeeId === subject.id
  const canOpen = isSelf || (d.canBrowse && (d.seesEveryone || visible))
  const adminGate = (v: boolean) => v && (!subject.isAdminDesignation || !!user?.isAdmin)
  const has = (k: string) => !!user && (user.isAdmin || user.permissions.has(k))
  return {
    canOpen,
    isSelf,
    canSeeContacts: canOpen && (isSelf || d.canSeeContacts),
    canSeePersonal: canOpen && (isSelf || d.canSeePersonal),
    // Self-pay and amount visibility are separate policies (page.tsx before this change).
    canSeePay: canOpen && (isSelf || d.canSeeAnyPay),
    canSeeWork: canOpen && (isSelf || !!user?.isAdmin || has('tasks.view_all')),
    canSeeHistory: canOpen && (isSelf || d.canSeeContacts),
    canEdit: canOpen && adminGate(d.canEdit),
    canInvite: canOpen && adminGate(d.canInvite),
    canArchive: canOpen && !isSelf && adminGate(d.canArchive),
    canAssignDesignation: canOpen && !isSelf && d.canAssignDesignation,
    canEditPay: canOpen && d.canEditPay,
    canManageAgreements: canOpen && adminGate(d.canManageAgreements),
    canReview: canOpen && !isSelf && d.canReview,
    canRequestCorrection: isSelf && !d.readOnly,
    canPreviewAccess: canOpen && d.canPreviewAccess,
  }
}
