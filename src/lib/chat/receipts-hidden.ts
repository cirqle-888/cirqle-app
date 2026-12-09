/**
 * Whose "Seen" marks a person may not see.
 *
 * An admin can hide the office side's marks (admins and the office team)
 * from chosen departments or people — e.g. Social Media does not see when
 * the office has read their messages. Pure; the loading is in
 * receipts-hidden-load.ts.
 */

export interface ReceiptRule { subjectType: 'department' | 'employee'; subjectId: string }

export function hiddenReaders(input: {
  rules: readonly ReceiptRule[]
  viewerId: string
  viewerIsAdmin: boolean
  viewerDepartments: ReadonlySet<string>
  /** Admins and the office team: the people whose marks are hidden. */
  officeSide: ReadonlySet<string>
}): Set<string> {
  const { rules, viewerId, viewerIsAdmin, viewerDepartments, officeSide } = input
  // The office side always sees each other; an empty rule list hides nothing.
  if (!rules.length || viewerIsAdmin || officeSide.has(viewerId)) return new Set()
  const applies = rules.some(r => (r.subjectType === 'employee' ? r.subjectId === viewerId : viewerDepartments.has(r.subjectId)))
  if (!applies) return new Set()
  return new Set([...officeSide].filter(id => id !== viewerId))
}
