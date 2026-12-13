import { createAdminClient, fetchAll, fetchAllParallel } from '@/lib/supabase/server'
import { getCompanySettings } from '@/lib/settings/company-settings'
import { loadCurrentUser } from '@/lib/permissions/check'
import { financialVisibility, userCanSee } from '@/lib/permissions/strip'
import { PERMS } from '@/lib/permissions/keys'
import { filterTasksByVisibility } from '@/lib/tasks/visibility'
import {
  loadUnitScope, isUnitScoped, scopeRowsByUnitMember, scopeTasksByUnit, unitTaskIdsFrom,
} from '@/lib/scope/unit-scope'
import ContributionsClient from './contributions-client'
import { loadContributionEvidence } from '@/lib/contributions/evidence'
import type { ContributionEvidence } from '@/lib/contributions/suggest'
import { redirect } from 'next/navigation'
import { toISODate } from '@/lib/utils/local-date'
import { loadServiceScope } from '@/lib/scope/service-scope'
import { isOwnWorkOnly, joinedFrom, keepOwnWork } from '@/lib/scope/own-work'
import { visibleEmployeeIds, scopeEmployeeList } from '@/lib/scope/employee-scope'

export const dynamic = 'force-dynamic'

export default async function ContributionsPage() {
  // Service-role client bypasses RLS — all scoping is done at the application level below.
  const supabase = createAdminClient()

  // Best-effort load user role to apply optimizations
  const me = await loadCurrentUser().catch(() => null)
  const isAdmin    = me?.isAdmin ?? false
  const isEmployee = !isAdmin
  const vis = financialVisibility(me)

  // Access control (decided with the user):
  //  • viewAll        — see EVERY employee's contributions/scores/names. Without
  //    it, the payload below is stripped server-side to the viewer's OWN rows so
  //    other contributors never reach the browser at all (real privacy, not just
  //    a UI hide). Tasks themselves stay full — all tasks show, other contributors
  //    are simply absent.
  //  • viewUnit       — the middle rung (contributions.view_unit): the same strip,
  //    widened from "just me" to everyone in my department / team / branch /
  //    region and every unit beneath it. Resolved below, after the org graph
  //    loads; ignored when viewAll is held.
  //  • canViewActivity — see the per-task activity log + post log notes.
  const viewAll         = isAdmin || userCanSee(me, PERMS.CONTRIBUTIONS_VIEW_ALL)
  const canViewActivity = isAdmin || userCanSee(me, PERMS.CONTRIBUTIONS_VIEW_ACTIVITY)
  const myEmployeeId    = me?.employeeId ?? null

  // Reaching the page at all takes a rung on the ladder. The stripping below
  // has always been sound — rows are cut to the viewer's own, and earnings are
  // withheld at the QUERY — but nothing checked whether the viewer belonged
  // here in the first place, so `contributions.view_own` was counted in a
  // designation's "Contributions 0/6" while gating nothing. Checked here
  // rather than only in the nav or middleware: a hidden link still leaves a
  // working URL, and this page is the thing that actually loads the data.
  //
  // view_own is the LOWEST rung, not the required one — Task Manager and
  // Auditor hold view_all without it, and demanding view_own would bounce the
  // two roles that can see everyone.
  const canSeeAnyContributions = isAdmin
    || userCanSee(me, PERMS.CONTRIBUTIONS_VIEW_OWN)
    || userCanSee(me, PERMS.CONTRIBUTIONS_VIEW_UNIT)
    || viewAll
  if (!canSeeAnyContributions) redirect('/dashboard')

  // Every viewer sees the full task list and contributor graph. Pricing
  // fields (billing_amount_inr, currency, etc.) are included ONLY when the
  // viewer holds `tasks.view_pricing` — otherwise they're stripped from the
  // payload before it leaves the server.
  // quantity is a count, not a price — included in both variants (see Qty display in contributions-client.tsx).
  // client_id is required by the shared TaskEditModal: without it the Client
  // field renders empty. billing_mode/currency ride along only for
  // pricing-visible viewers, mirroring the tasks page's financial stripping.
  const taskSelectWithPricing    = 'id, task_number, title, client_id, service_id, billing_amount_inr, quantity, status, task_date, parent_task_id, billing_mode, currency, client:clients(id, name, code), service:services!service_id(id, name)'
  const taskSelectWithoutPricing = 'id, task_number, title, client_id, service_id, quantity, status, task_date, parent_task_id, client:clients(id, name, code), service:services!service_id(id, name)'
  // 24-month window bounds the otherwise unbounded task list. Contributions for
  // tasks older than 24 months should already be finalized; the editor here is
  // for active/recent work. HAR showed this query was the slowest (2060ms) when
  // unbounded — capping dropped it to <500ms for a typical workload.
  const contribWindowFrom = new Date()
  contribWindowFrom.setMonth(contribWindowFrom.getMonth() - 24)
  const contribWindowFromStr =toISODate( contribWindowFrom)
  // A factory, not a built query: fetchAllParallel builds one builder per
  // page so the pages can be requested together (see server.ts).
  const tasksQuery = () => supabase
    .from('tasks')
    .select(vis.tasksPricing ? taskSelectWithPricing : taskSelectWithoutPricing)
    .in('status', ['pending', 'in_progress', 'done', 'delivered', 'invoiced', 'paid'])
    .is('deleted_at', null)
    .gte('task_date', contribWindowFromStr)
    .order('task_date', { ascending: false })
    .order('id', { ascending: true })

  // Typed `any` because this stands in for a variety of Supabase query
  // builders whose return shapes differ — the consumer only reads `.data`.
  const noData: Promise<any> = Promise.resolve({ data: [] as any[] })

  // Wrap each query in a timer so we can spot the bottleneck in dev logs.
  // Output shows e.g. `[contrib query] tasksRes: 2840ms` so the slowest call
  // is obvious. Only runs in development — production has no overhead.
  // Accepts `PromiseLike<T>` (not `Promise<T>`) because Supabase query builders
  // are thenable but not real Promises until awaited.
  const timed = process.env.NODE_ENV === 'development'
    ? <T,>(label: string, p: PromiseLike<T>): Promise<T> => {
        const t0 = Date.now()
        return Promise.resolve(p).then(r => { console.log(`[contrib query] ${label}: ${Date.now() - t0}ms`); return r })
      }
    : <T,>(_: string, p: PromiseLike<T>): Promise<T> => Promise.resolve(p)

  const [
    tasksRes, employeesRes, groupsRes, parametersRes, toolsRes,
    paramServicesRes, toolServicesRes, groupServicesRes,
    scoresRes, clientsRes, servicesRes, assignmentsRes,
    contributorRecordsRes, taskToolRecordsRes, pricingRes,
    companySettings,
    taskGroupAssignmentsRes, taskParamAssignmentsRes, performanceHistoryRes,
    employeeServicesRes, employeeServiceCategoriesRes, serviceCategoryMapRes, unitScope,
    visibleEmpIds, departments, taskScope,
  ] = await Promise.all([
    // Tasks — same shape for both roles, employee select drops billing_amount_inr.
    timed('tasks',                  fetchAllParallel(tasksQuery)),
    // Employee roster: both roles get the full active list so the UI can
    // resolve names on contributor chips and offer the assignee filter.
    timed('employees',              supabase.from('employees').select('id, cqid, performance_rating, role').eq('is_active', true).order('cqid')),
    timed('groups',                 supabase.from('contribution_groups').select('*').eq('is_active', true).order('display_order')),
    timed('parameters',             supabase.from('parameters').select('*').eq('is_active', true).order('display_order')),
    timed('tools',                  supabase.from('tools').select('*').eq('is_active', true).order('name')),
    timed('parameter_services',     supabase.from('parameter_services').select('parameter_id, service_id')),
    timed('tool_services',          supabase.from('tool_services').select('tool_id, service_id')),
    timed('group_services',         supabase.from('group_services').select('group_id, service_id')),
    // Scores: every viewer sees the rows so contributor chips render. The
    // earnings_inr field is included only when the viewer holds
    // `contributions.view_earnings`. score_percentage is non-monetary and
    // always included.
    // Bounded to the same 24-month window as the tasks query above — scores
    // older than this can't surface in the UI anyway because the tasks list
    // doesn't include those rows. HAR showed this was the slowest call on the
    // page (2477ms unbounded); the date filter drops it dramatically.
    // The page's slowest read — ~5,600 rows is six pages, and in sequence
    // that was 2.3 s of this page's load. Paged together instead.
    timed('contribution_scores', vis.contributionEarnings
      ? fetchAllParallel(() => supabase.from('contribution_scores').select('task_id, employee_id, earnings_inr, score_percentage, calculated_at').gte('calculated_at', contribWindowFromStr).order('id', { ascending: true }))
      : fetchAllParallel(() => supabase.from('contribution_scores').select('task_id, employee_id, score_percentage, calculated_at').gte('calculated_at', contribWindowFromStr).order('id', { ascending: true }))),
    timed('clients',                supabase.from('clients').select('id, name, code').order('name')),
    // category_id is the service's DEPARTMENT (a service_categories row) —
    // the admin-only Department filter derives each task's department from it,
    // so no extra query and nothing new stored. See lib/departments/work-departments.
    timed('services',               supabase.from('services').select('id, name, category_id').order('name')),
    // Full task_assignments graph — both roles get it so contributor strips
    // and the assignee filter work the same way for everyone.
    timed('task_assignments',       fetchAll(supabase.from('task_assignments').select('task_id, employee_id').order('task_id', { ascending: true }).order('employee_id', { ascending: true }))),
    // Contributions ledger (numeric weights, not money) — visible to all.
    timed('contributions',          fetchAllParallel(() => supabase.from('contributions').select('task_id, employee_id, parameter_id, value').gt('value', 0).order('id', { ascending: true }))),
    timed('task_tools', isAdmin
      ? fetchAll(supabase.from('task_tools').select('task_id, tool_id').order('task_id', { ascending: true }).order('tool_id', { ascending: true }))
      : noData),
    // Pricing matrix carries client-by-client rates — only sent to viewers
    // who hold tasks.view_pricing. Without that perm, employees still see
    // tasks/contributions but the per-client price table is suppressed.
    timed('pricing', vis.tasksPricing
      ? supabase.from('client_service_pricing').select('client_id, service_id, commission_percentage, price, currency')
      : noData),
    // The three visibility_* rows from the shared 5-minute settings cache —
    // three fewer connections to open on every load (see tasks/page.tsx).
    timed('company_settings',       getCompanySettings()),
    timed('task_group_assigns',     fetchAll(supabase.from('task_group_assignments').select('task_id, group_id, employee_id'))),
    timed('task_param_assigns',     fetchAll(supabase.from('task_parameter_assignments').select('task_id, employee_id'))),
    timed('performance_history',    fetchAll(supabase.from('employee_performance_history').select('*').order('effective_from', { ascending: false }))),
    // Employee ↔ service assignments — drives "only employees of this task's
    // service" in the scoring UI. Missing table (pre-migration) → empty list.
    timed('employee_services',      supabase.from('employee_services').select('employee_id, service_id')),
    // ...and the CATEGORY half of the same assignment. Ticking a category in
    // the employee form is meant to grant the whole discipline — the form even
    // says "services added to it later are included automatically" — but this
    // page only ever read the direct rows, so a category-scoped employee never
    // appeared in scoring and every service had to be ticked by hand. Expanded
    // into service ids below, exactly as lib/scope/service-scope.ts does.
    timed('employee_service_categories', supabase.from('employee_service_categories').select('employee_id, category_id')),
    timed('service_categories_map', supabase.from('services').select('id, category_id')),
    // Org-unit scope (contributions.view_unit). Short-circuits to an empty
    // scope without a query for every viewer who isn't unit-scoped.
    timed('unit_scope',             loadUnitScope(supabase, me, 'contributions')),
    // Departmental isolation for the PEOPLE list: a viewer restricted to their
    // own services sees only colleagues they share services with. Two
    // dependent reads chained in one slot. These used to run after the batch,
    // one await at a time — two extra round trips on every load.
    timed('employee_scope',         loadServiceScope(supabase, me, 'contributions').then(scope => visibleEmployeeIds(supabase, scope))),
    // Departments, for the admin-only Department filter. Empty for everyone
    // else, which is what hides the dropdown.
    timed('departments', isAdmin
      ? supabase
          .from('service_categories')
          .select('id, name, display_order')
          .eq('is_active', true)
          .order('display_order')
          .order('name')
          .then(({ data }) => ((data || []) as { id: string; name: string }[]).map(d => ({ id: d.id, name: d.name })))
      : Promise.resolve([] as { id: string; name: string }[])),
    // Which tasks this viewer may see. It was read after everything above had
    // arrived, though it depends on none of it.
    timed('task_scope',             loadServiceScope(supabase, me, 'tasks')),
  ])

  // Merge all assignment types into a unique list for visibility filtering
  const allAssignments = [
    ...(assignmentsRes.data || []),
    ...(taskGroupAssignmentsRes.data || []),
    ...(taskParamAssignmentsRes.data || [])
  ]

  // De-duplicate assignments by task_id and employee_id
  const uniqueAssignmentsMap = new Map<string, { task_id: string; employee_id: string }>()
  for (const a of allAssignments) {
    if (a && a.task_id && a.employee_id) {
      uniqueAssignmentsMap.set(`${a.task_id}-${a.employee_id}`, a)
    }
  }
  const mergedAssignments = Array.from(uniqueAssignmentsMap.values())

  // ── Server-side privacy strip ──────────────────────────────────────────────
  // When the viewer lacks `contributions.view_all`, drop every row that belongs
  // to someone outside their scope BEFORE it leaves the server, and send only
  // the matching employee records. The contributor graph for everyone else then
  // simply doesn't exist client-side — nothing to leak via dev tools or the
  // network tab.
  //
  // Three rungs, widest first:
  //   viewAll  → every row
  //   viewUnit → every member of the viewer's org unit subtree (always
  //              including the viewer, even when they belong to no unit — so
  //              an unconfigured org chart degrades to exactly the own-rows
  //              behaviour the grant replaced, never to a blank page)
  //   neither  → the viewer's own rows
  const viewUnit = !viewAll && isUnitScoped(unitScope)

  const mine = <T extends { employee_id?: string }>(rows: T[]): T[] => {
    if (viewAll) return rows
    if (viewUnit) return scopeRowsByUnitMember(rows, unitScope, r => r.employee_id)
    return rows.filter(r => r.employee_id === myEmployeeId)
  }

  const outEmployeesRaw = viewAll
    ? (employeesRes.data || [])
    : viewUnit
      ? (employeesRes.data || []).filter((e: any) => unitScope.memberEmployeeIds.has(e.id))
      : (employeesRes.data || []).filter((e: any) => e.id === myEmployeeId)

  // Departmental isolation, applied AFTER the existing contribution-scope
  // narrowing so it can only ever remove people, never re-add someone the
  // view-scope already excluded (visibleEmpIds is resolved in the batch above).
  const outEmployees = scopeEmployeeList(
    outEmployeesRaw as { id: string }[],
    visibleEmpIds,
  ) as typeof outEmployeesRaw
  const outScores             = mine(scoresRes.data || [])
  const outContributorRecords = mine(contributorRecordsRes.data || [])
  const outAssignments        = mine(mergedAssignments)

  // ── Employee ↔ service assignments, direct + via category ─────────────────
  // A category assignment means "every service in this discipline, including
  // ones added later", so it is expanded at READ time rather than materialised
  // into employee_services — same contract as lib/scope/service-scope.ts.
  const servicesByCategory = new Map<string, string[]>()
  for (const r of (serviceCategoryMapRes.data || []) as { id: string; category_id: string | null }[]) {
    if (!r.category_id) continue
    const list = servicesByCategory.get(r.category_id)
    if (list) list.push(r.id)
    else servicesByCategory.set(r.category_id, [r.id])
  }
  const employeeServicesWithCategories: { employee_id: string; service_id: string }[] = [
    ...((employeeServicesRes.data || []) as { employee_id: string; service_id: string }[]),
  ]
  const seenPair = new Set(employeeServicesWithCategories.map(p => `${p.employee_id}|${p.service_id}`))
  for (const r of (employeeServiceCategoriesRes.data || []) as { employee_id: string; category_id: string }[]) {
    for (const serviceId of servicesByCategory.get(r.category_id) || []) {
      const key = `${r.employee_id}|${serviceId}`
      if (seenPair.has(key)) continue
      seenPair.add(key)
      employeeServicesWithCategories.push({ employee_id: r.employee_id, service_id: serviceId })
    }
  }

  // ── Departments, for the admin-only Department filter ─────────────────────
  // Same derivation as everywhere else: a department is a service category and
  // a task's department is its service's. Admin-only by decision — a viewer
  // already scoped to one department has nothing to narrow. An empty list is
  // what hides the dropdown, so a database without the table degrades to the
  // page exactly as it was.
  // ── Service-scoped task visibility (tasks.view_by_service) ────────────────
  // Opt-in restriction: viewers with the perm (and without tasks.view_all) see
  // only tasks of their assigned services, plus tasks they personally worked on.
  // The shared service scope: carries business-unit and brand confinement too.
  const visibilityMode = taskScope.mode
  let outTasks = tasksRes.data || []
  if (visibilityMode === 'services' && myEmployeeId) {
    const myServiceIds = [...taskScope.serviceIds]
    const ownTaskIds = new Set<string>([
      ...mergedAssignments.filter(a => a.employee_id === myEmployeeId).map(a => a.task_id),
      ...(scoresRes.data || []).filter((s: any) => s.employee_id === myEmployeeId).map((s: any) => s.task_id),
      ...(contributorRecordsRes.data || []).filter((c: any) => c.employee_id === myEmployeeId).map((c: any) => c.task_id),
    ])
    outTasks = filterTasksByVisibility(outTasks, visibilityMode, myServiceIds, ownTaskIds)
  }

  // ── Org-unit task scoping ─────────────────────────────────────────────────
  // A unit-scoped viewer scores their own team's worklist: tasks whose client
  // or service the unit owns, plus anything the viewer or a unit-mate has
  // history on. No-op when the unit maps no revenue (see scopeTasksByUnit).
  if (viewUnit) {
    const unitTaskIds = unitTaskIdsFrom(unitScope, [
      mergedAssignments,
      (scoresRes.data || []) as any[],
      (contributorRecordsRes.data || []) as any[],
    ])
    outTasks = scopeTasksByUnit(outTasks as any[], unitScope, {
      id:        (t: any) => t.id,
      clientId:  (t: any) => t.client_id,
      serviceId: (t: any) => t.service_id,
    }, unitTaskIds)
  }

  // "Own work only": just the tasks they are on, from the day they joined.
  if (isOwnWorkOnly(me) && myEmployeeId) {
    type Row = { employee_id?: string | null; task_id?: string | null }
    const mine = (rows: readonly Row[] | null | undefined) =>
      (rows ?? []).filter(r => r.employee_id === myEmployeeId).map(r => r.task_id as string)
    const ownIds = [
      ...mine(mergedAssignments as Row[]),
      ...mine(scoresRes.data as Row[] | null),
      ...mine(contributorRecordsRes.data as Row[] | null),
    ]
    const { data: meRow } = await supabase.from('employees').select('joined_date, created_at').eq('id', myEmployeeId).maybeSingle()
    outTasks = keepOwnWork(outTasks as unknown as { id: string; task_date?: string | null }[], ownIds, joinedFrom(meRow)) as unknown as typeof outTasks
  }

  // ── Suggested contributions ───────────────────────────────────────────────
  // Who planned / designed each recent task that has no contributions yet,
  // read from Requests, the Social Calendar and My Work. Suggestions only
  // pre-fill the panel — nothing is saved until someone presses Save. A viewer
  // limited to their own work only receives evidence about themselves.
  const suggestFromDate = new Date()
  suggestFromDate.setDate(suggestFromDate.getDate() - 180)
  const suggestFrom = toISODate(suggestFromDate)
  const contributedTaskIds = new Set(((contributorRecordsRes.data || []) as { task_id: string }[]).map(c => c.task_id))
  const suggestTaskIds = (outTasks as unknown as { id: string; task_date: string | null }[])
    .filter(t => !contributedTaskIds.has(t.id) && (t.task_date ?? '') >= suggestFrom)
    .map(t => t.id as string)
  let suggestionEvidence: Record<string, ContributionEvidence[]> = await loadContributionEvidence(supabase, suggestTaskIds)
  if (!viewAll && !viewUnit) {
    suggestionEvidence = Object.fromEntries(Object.entries(suggestionEvidence)
      .map(([taskId, list]) => [taskId, list.filter(e => e.employeeId === myEmployeeId)] as const)
      .filter(([, list]) => list.length > 0))
  }

  return (
    <ContributionsClient
      suggestionEvidence={suggestionEvidence}
      tasks={outTasks}
      employees={outEmployees}
      groups={groupsRes.data || []}
      parameters={parametersRes.data || []}
      tools={toolsRes.data || []}
      parameterServices={paramServicesRes.data || []}
      toolServices={toolServicesRes.data || []}
      groupServices={groupServicesRes.data || []}
      employeeServices={employeeServicesWithCategories}
      scores={outScores}
      clients={clientsRes.data || []}
      services={servicesRes.data || []}
      departments={departments}
      taskAssignments={outAssignments}
      contributorRecords={outContributorRecords}
      taskToolRecords={taskToolRecordsRes.data || []}
      pricingMatrix={pricingRes.data || []}
      performanceHistory={performanceHistoryRes.data || []}
      visibilitySettings={{
        billing:        companySettings['visibility_billing'] || 'all',
        contributions:  companySettings['visibility_contributions'] || 'all',
        employee_names: companySettings['visibility_employee_names'] || 'all',
      }}
      permissionFlags={{
        earnings:     vis.contributionEarnings,
        pricing:      vis.tasksPricing,
        // Unit viewers get the multi-employee roster UI: the payload above
        // already contains only their unit, so "all" here means "everyone in
        // what you were sent", not everyone in the company.
        viewAll:      viewAll || viewUnit,
        viewActivity: canViewActivity,
        // Sending a contribution check asks about everyone's credit, so it
        // takes the full view — not the unit rung. See check/actions.ts.
        askCheck:     viewAll,
      }}
    />
  )
}
