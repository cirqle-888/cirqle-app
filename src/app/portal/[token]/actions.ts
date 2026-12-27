'use server'
import { createAdminClient } from '@/lib/supabase/admin'

type SubmitResult = { success: true } | { success: false; error: string }

const TRY_AGAIN = 'Could not save your contributions. Please try again.'

/**
 * Replace one employee's contributions on one task from their portal link.
 *
 * The old rows are deleted and the new ones inserted, as the Contributions
 * page does where its database function is not installed. Every step is
 * checked now: this used to ignore a failed insert, so the old entry was gone,
 * the new one was not there, and the screen still said "saved". If the new rows
 * cannot be inserted, the old ones are put back.
 *
 * Failures come back as `{ success: false, error }` rather than a throw: a
 * thrown message is replaced by a generic one in a production build.
 */
export async function submitContributions(
  token: string,
  taskId: string,
  contributions: { parameter_id: string; value: number }[]
): Promise<SubmitResult> {
  const supabase = createAdminClient()

  // Validate token
  const { data: employee } = await supabase
    .from('employees')
    .select('id')
    .eq('portal_token', token)
    .single()

  if (!employee) return { success: false, error: 'This portal link is not valid.' }

  // Validate assignment
  const { data: assignment } = await supabase
    .from('task_assignments')
    .select('task_id')
    .eq('task_id', taskId)
    .eq('employee_id', employee.id)
    .single()

  if (!assignment) return { success: false, error: 'You are not assigned to this task.' }

  // What is there now, so it can be put back if the new rows do not save.
  const { data: before, error: readErr } = await supabase
    .from('contributions')
    .select('parameter_id, value')
    .eq('task_id', taskId)
    .eq('employee_id', employee.id)
  if (readErr) return { success: false, error: TRY_AGAIN }

  const rowsFor = (list: { parameter_id: string; value: number }[]) => list
    .filter(c => c.value > 0)
    .map(c => ({
      task_id: taskId,
      employee_id: employee.id,
      parameter_id: c.parameter_id,
      value: c.value,
    }))

  const { error: delErr } = await supabase.from('contributions')
    .delete()
    .eq('task_id', taskId)
    .eq('employee_id', employee.id)
  // A delete that failed removed nothing, so there is nothing to put back.
  if (delErr) return { success: false, error: TRY_AGAIN }

  const inserts = rowsFor(contributions)
  if (inserts.length > 0) {
    const { error: insErr } = await supabase.from('contributions').insert(inserts)
    if (insErr) {
      const previous = rowsFor((before ?? []) as { parameter_id: string; value: number }[])
      const { error: restoreErr } = previous.length
        ? await supabase.from('contributions').insert(previous)
        : { error: null }
      console.error('[portal] contributions insert failed:', insErr, restoreErr ? `restore failed: ${restoreErr.message}` : 'previous entry restored')
      return {
        success: false,
        error: restoreErr
          ? 'Could not save your contributions, and your earlier entry for this task was lost. Please enter it again.'
          : TRY_AGAIN,
      }
    }
  }

  return { success: true }
}
