/**
 * Is automatic scheduling working right now? Read from the one-row heartbeat
 * the dispatcher writes each run. Pure, so the sheet and the Social page can
 * show the same answer.
 */

export interface HeartbeatRow {
  last_run_at: string | null
  last_ok_at: string | null
  last_error?: string | null
  last_summary?: { backlogAgeS?: number | null; dueCount?: number | null } | null
}

export type SchedulerState = 'healthy' | 'behind' | 'stale' | 'failing' | 'off'

export interface SchedulerHealth {
  state: SchedulerState
  /** Plain words for the sheet. */
  message: string
  lastRunAt: string | null
  backlogAgeS: number | null
}

/** Whether a new post can be scheduled now: the scheduler ran lately and its last run went well. */
export function canSchedule(state: SchedulerState): boolean {
  return state === 'healthy' || state === 'behind'
}

/**
 * Why the Schedule button is off, said under the button. It follows the
 * state, as the banner above does: a scheduler that was working and has gone
 * quiet is not one that was never switched on. Null when scheduling works.
 */
export function scheduleBlockedNote(state: SchedulerState): string | null {
  if (canSchedule(state)) return null
  if (state === 'off') return 'Scheduling is unavailable until automatic posting is switched on. Save a draft for now, or publish now.'
  if (state === 'stale') return 'Scheduling is paused: the scheduler has not run for a few minutes. Save a draft for now, or publish now.'
  return 'Scheduling is paused: the scheduler is reporting errors. Save a draft for now, or publish now.'
}

/** A run is expected every minute; three missed minutes is stale. */
export function schedulerHealth(row: HeartbeatRow | null, now: Date): SchedulerHealth {
  if (!row || !row.last_run_at) {
    return { state: 'off', lastRunAt: null, backlogAgeS: null,
      message: 'Automatic scheduling is not switched on yet. You can save a draft; posts will not go out by themselves.' }
  }
  const age = (now.getTime() - Date.parse(row.last_run_at)) / 1000
  const backlog = row.last_summary?.backlogAgeS ?? null
  if (age > 180) {
    return { state: 'stale', lastRunAt: row.last_run_at, backlogAgeS: backlog,
      message: 'The scheduler has not run for a few minutes. Posts may go out late.' }
  }
  if (!row.last_ok_at || Date.parse(row.last_ok_at) < Date.parse(row.last_run_at)) {
    return { state: 'failing', lastRunAt: row.last_run_at, backlogAgeS: backlog, message: 'The scheduler is running but reporting errors.' }
  }
  if (backlog !== null && backlog > 300) {
    return { state: 'behind', lastRunAt: row.last_run_at, backlogAgeS: backlog, message: 'The scheduler is catching up on a backlog.' }
  }
  return { state: 'healthy', lastRunAt: row.last_run_at, backlogAgeS: backlog, message: 'Automatic scheduling is on.' }
}
