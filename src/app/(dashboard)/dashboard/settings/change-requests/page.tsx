import { redirect } from 'next/navigation'

/**
 * The route was reserved for profile corrections (middleware gates it on
 * employees.review_change_requests) but never built. Corrections are reviewed
 * on each person's profile; this sends reviewers to the list of people who
 * need attention, where those requests are flagged.
 */
export default function ChangeRequestsPage() {
  redirect('/dashboard/employees?view=attention')
}
