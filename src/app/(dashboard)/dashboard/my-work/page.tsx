import { redirect } from 'next/navigation'
import { unitLockFor, unitTeamIds } from '@/lib/units/membership'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { loadMyWork } from '@/lib/requests/my-work-load'
import { loadPostQueue } from '@/lib/social-hub/post-queue-load'
import { toISODate } from '@/lib/utils/local-date'
import MyWorkClient from './my-work-client'
import { stageOf, stageOfPlan, isPending } from '@/lib/requests/my-work'
import PostQueueClient from '../social/queue/post-queue-client'

export const dynamic = 'force-dynamic'

/** The board stage of a loaded row — same rule the client uses. */
const rowStageOf = (r: { source?: string; status: string }) => r.source === 'plan' ? stageOfPlan(r.status) : stageOf(r.status)

/**
 * My Work — one person's own queue.
 *
 * Gated on requests.work_own, NOT requests.view: the whole point is that a
 * designer reaches this without the inbox being opened to them. Admins pass
 * via hasPermission's is_admin short-circuit and simply see their own assigned
 * rows (usually none), which is correct — this page is never a management view.
 */
export default async function MyWorkPage({ searchParams }: { searchParams: Promise<{ for?: string }> }) {
  const me = await loadCurrentUser()
  if (!me) redirect('/login')
  // Whoever runs the work (requests.manage — admin, content planner, task
  // manager) can open a team member's board and move cards for them.
  const canManageTeam = hasPermission(me, PERMS.REQUESTS_MANAGE)
  if (!hasPermission(me, PERMS.REQUESTS_WORK_OWN) && !canManageTeam) redirect('/dashboard')

  const admin = createAdminClient()
  const today = toISODate(new Date())
  const { for: forId } = await searchParams
  const canPost = hasPermission(me, PERMS.SOCIAL_PUBLISH)

  // One person's board is read once, however many places ask for it: the team
  // strip and the board itself used to read the viewer's own work twice.
  const boards = new Map<string, ReturnType<typeof loadMyWork>>()
  const boardOf = (employeeId: string) => {
    let board = boards.get(employeeId)
    if (!board) {
      board = loadMyWork(admin, employeeId)
      board.catch(() => undefined) // reported where it is awaited
      boards.set(employeeId, board)
    }
    return board
  }

  // What does not depend on anything else leaves together: the unit team, the
  // unit lock, the people, the posting queue and (unless someone else's board
  // was asked for) the viewer's own board. These were five waits in a row.
  // A business-unit team (lib/units) manages only its own people: a lead in
  // Social Media never sees Cirqle Flyers' boards. null = not in a unit.
  const unitTeamReady = unitTeamIds(admin, me)
  // Unit STAFF see their own board only, whatever their role allows.
  const lockReady = unitLockFor(admin, me)
  const empsReady = canManageTeam
    ? admin.from('employees').select('id, cqid').eq('is_active', true).order('cqid')
    : null
  // The posting half, for whoever also runs the accounts. Someone who only
  // designs never holds social.publish, so this section simply is not there
  // for them — no empty board, no explaining why it is empty.
  //
  // Not filtered by assignee: unlike design work, publishing has no per-person
  // assignment on a calendar item. Anyone trusted to post is trusted with the
  // whole queue, which is also what makes cover during leave possible.
  const queueReady = canPost ? loadPostQueue(admin, today) : null
  queueReady?.catch(() => undefined)
  unitTeamReady.catch(() => undefined)
  lockReady.catch(() => undefined)
  if (!forId || forId === me.employeeId) boardOf(me.employeeId)

  const unitTeam = await unitTeamReady
  const staffOnly = (await lockReady) === 'staff'

  // Team: everyone active with work on their board, busiest-late first.
  let team: { employeeId: string; cqid: string; open: number; overdue: number }[] = []
  if (canManageTeam && !staffOnly) {
    const { data: emps } = (await empsReady) ?? { data: null }
    const people = ((emps ?? []) as { id: string; cqid: string }[]).filter(e => !unitTeam || unitTeam.has(e.id))
    const loads = await Promise.all(people.map(async e => {
      const work = await boardOf(e.id).catch(() => [])
      const open = work.filter(r => isPending(rowStageOf(r))).length
      const overdue = work.filter(r => isPending(rowStageOf(r)) && r.due_date && r.due_date < today).length
      return { employeeId: e.id, cqid: e.cqid, open, overdue }
    }))
    team = loads.filter(t => t.open > 0 || t.employeeId === me.employeeId)
      .sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.cqid.localeCompare(b.cqid))
  }

  const viewing = canManageTeam && !staffOnly && forId && forId !== me.employeeId && (!unitTeam || unitTeam.has(forId)) ? team.find(t => t.employeeId === forId)
    ?? await admin.from('employees').select('id, cqid').eq('id', forId).maybeSingle()
      .then(({ data }) => data ? { employeeId: data.id as string, cqid: data.cqid as string, open: 0, overdue: 0 } : null)
    : null
  const rows = await boardOf(viewing ? viewing.employeeId : me.employeeId)

  const queue = queueReady
    ? (await queueReady).filter(
        r => r.stage === 'to_prepare' || r.stage === 'ready',
      )
    : []

  return (
    <>
      <MyWorkClient
        // A new board per person — the card state must not carry across.
        key={viewing?.employeeId ?? 'me'}
        initialRows={rows}
        team={canManageTeam ? team : []}
        viewing={viewing ? { employeeId: viewing.employeeId, cqid: viewing.cqid } : null}
        myEmployeeId={me.employeeId}
        myCqid={me.cqid}
        // Deleting is permanent, so admins only (both delete actions enforce it).
        canDelete={me.isAdmin}
      />
      {!viewing && canPost && queue.length > 0 && (
        <div className="px-4 sm:px-6 pb-6">
          <div className="border-t border-border pt-5">
            <PostQueueClient
              initialRows={queue}
              targets={{}}
              canPublishApi={hasPermission(me, PERMS.SOCIAL_APPROVE)}
              variant="compact"
            />
          </div>
        </div>
      )}
    </>
  )
}
