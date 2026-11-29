/**
 * "View as" is read-only for the staff actions that check sign-in by hand.
 *
 * The previewed person is given every permission here (and one preview is of an
 * admin), so nothing but the preview itself can refuse these. The real guards,
 * actions and route handlers run. Only the request and the database are faked;
 * the fake notes every write that reaches it, and anything sent off the server
 * (network, push) is noted too.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const PREVIEW_REFUSAL = 'Preview is read-only. Exit preview to make changes.'

const REAL_ADMIN = '00000000-0000-4000-8000-00000000000a'
const OTHER_ADMIN = '00000000-0000-4000-8000-00000000000b'
const DESIGNER = '00000000-0000-4000-8000-00000000000c'
const ID = '00000000-0000-4000-8000-0000000000ff'

const person = (id: string, authId: string, isAdmin: boolean) => ({
  id, auth_id: authId, cqid: `CQID-${id.slice(-1)}`, email: '', is_archived: false, date_of_birth: null,
  designation: { id: isAdmin ? 'des-admin' : 'des-designer', name: isAdmin ? 'Admin' : 'Designer', is_admin: isAdmin },
})
const PEOPLE = [
  person(REAL_ADMIN, 'auth-admin', true),
  person(OTHER_ADMIN, 'auth-other-admin', true),
  person(DESIGNER, 'auth-designer', false),
]
const EVERY_PERMISSION = [
  'advertising.edit', 'advertising.view_reports', 'approvals.request', 'chat.access', 'chat.moderate',
  'employees.edit', 'employees.manage_agreements', 'payroll.edit', 'recruitment.admin', 'recruitment.delete',
  'recruitment.edit', 'recruitment.view', 'settings.access', 'settings_write', 'tasks.create', 'tasks.edit',
  'tasks.view', 'workspaces.manage',
]

const world = vi.hoisted(() => ({
  signedIn: 'auth-admin' as string | null,
  viewing: null as string | null,
  writes: [] as string[],
  sent: [] as string[],
  rows: {} as Record<string, unknown>,
  deletedCookies: [] as string[],
  after: [] as unknown[],
}))

function table(name: string) {
  const eq: Record<string, unknown> = {}
  let inserted = false
  const one = () => {
    // What an insert hands back to .select().single().
    if (inserted) return { id: ID }
    if (name === 'employees') return PEOPLE.find(p => (eq.auth_id ? p.auth_id === eq.auth_id : p.id === eq.id)) ?? null
    return world.rows[name] ?? null
  }
  const many = () => name === 'designation_permissions'
    ? EVERY_PERMISSION.map(key => ({ allowed: true, permission: { key } }))
    : []
  const builder: Record<string, unknown> = new Proxy({}, {
    get(_target, method: string) {
      if (method === 'then') {
        return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
          Promise.resolve({ data: many(), error: null, count: 0 }).then(ok, no)
      }
      if (method === 'maybeSingle' || method === 'single') return () => Promise.resolve({ data: one(), error: null })
      return (...args: unknown[]) => {
        if (['insert', 'update', 'upsert', 'delete'].includes(method)) world.writes.push(`${name}.${method}`)
        if (method === 'insert' || method === 'upsert') inserted = true
        if (method === 'eq') eq[args[0] as string] = args[1]
        return builder
      }
    },
  })
  return builder
}

function database() {
  return {
    from: table,
    rpc: (fn: string) => {
      if (fn !== 'chat_sidebar_summary') world.writes.push(`rpc.${fn}`)
      return table(fn)
    },
    storage: {
      from: (bucket: string) => new Proxy({}, {
        get: (_target, method: string) => async () => {
          world.writes.push(`storage.${bucket}.${method}`)
          return { data: {}, error: null }
        },
      }),
    },
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: null }, error: null }),
        updateUserById: async () => { world.writes.push('auth.updateUserById'); return { error: null } },
      },
    },
  }
}

const sessionClient = async () => ({
  auth: {
    getClaims: async () => ({ data: world.signedIn ? { claims: { sub: world.signedIn } } : null }),
    getUser: async () => ({ data: { user: world.signedIn ? { id: world.signedIn } : null } }),
  },
  from: table,
})

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), cache: <T,>(fn: T) => fn }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (cookie: string) => (cookie === 'cirqle_view_as' && world.viewing ? { value: world.viewing } : undefined),
    set: () => {},
    delete: (cookie: string) => { world.deletedCookies.push(cookie) },
  }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: <T,>(fn: T) => fn }))
vi.mock('next/server', async () => ({
  ...(await vi.importActual<object>('next/server')),
  after: (task: unknown) => { world.after.push(task) },
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw Object.assign(new Error('redirect'), { url }) },
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => sessionClient(),
  createAdminClient: () => database(),
  createTypedAdminClient: () => database(),
  fetchAll: async () => ({ data: [] }),
  fetchAllIn: async () => ({ data: [] }),
  fetchAllParallel: async () => ({ data: [] }),
  columnExists: async () => true,
  safeQuery: async () => ({ data: [], error: null }),
}))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => database(), createTypedAdminClient: () => database() }))
vi.mock('@/lib/push/send', () => ({ sendWebPush: async () => { world.sent.push('push') } }))
vi.mock('@/lib/mcp/oauth', () => ({
  checkAuthorize: () => ({ ok: true, client: { n: 'Test app' } }),
  issueCode: () => { world.sent.push('ai-app-code'); return 'code' },
}))
vi.mock('@/lib/oauth/state', () => ({ verifyOAuthState: () => ({ clientId: ID, employeeId: ID }) }))
vi.mock('@/lib/reporting/delivery-engine', async () => ({
  ...(await vi.importActual<object>('@/lib/reporting/delivery-engine')),
  storageKeyFromStoredUrl: () => `reports/${ID}/report.pdf`,
  signDownloadUrl: async () => 'https://files.example.test/report.pdf',
}))

import { NextRequest } from 'next/server'
import { invalidateUserCache } from '@/lib/permissions/check'
import { stopViewAs } from '@/lib/permissions/view-as-actions'
import * as chat from '@/app/(dashboard)/dashboard/chat/actions'
import * as chatPlus from '@/app/(dashboard)/dashboard/chat/actions-plus'
import * as approvals from '@/lib/approvals/actions'
import * as recruitment from '@/lib/recruitment/actions'
import * as workspaces from '@/lib/workspaces/actions'
import * as items from '@/app/(dashboard)/dashboard/workspace/actions'
import * as favorites from '@/lib/favorites/actions'
import * as push from '@/lib/push/actions'
import * as nativePush from '@/lib/push/native-actions'
import * as notifications from '@/app/api/notifications/actions'
import * as quickActions from '@/lib/quick-actions/actions'
import * as campaigns from '@/app/(dashboard)/dashboard/campaigns/actions'
import * as employee from '@/app/(dashboard)/dashboard/employees/[id]/actions'
import * as followUps from '@/app/(dashboard)/dashboard/invoices/follow-ups/actions'
import * as partners from '@/app/(dashboard)/dashboard/partners/actions'
import * as whatIf from '@/app/(dashboard)/dashboard/reports/what-if/apply-actions'
import * as settings from '@/app/(dashboard)/dashboard/settings/actions'
import * as employeeAccounts from '@/app/(dashboard)/dashboard/settings/employee-actions'
import * as tasks from '@/app/(dashboard)/dashboard/tasks/actions'
import * as whatsapp from '@/app/(dashboard)/dashboard/requests/whatsapp/actions'
import * as presence from '@/lib/presence/actions'
import * as connectApp from '@/app/oauth/authorize/actions'
import * as report from '@/app/api/advertising/reports/[id]/route'
import * as reportDownload from '@/app/api/advertising/reports/[id]/download/route'
import * as recalc from '@/app/api/recalc-commissions/route'
import * as metaCallback from '@/app/api/advertising/oauth/meta/callback/route'
import * as googleCallback from '@/app/api/auth/google/callback/route'

const network = vi.fn(async (input: unknown) => {
  world.sent.push(`fetch ${String(input)}`)
  throw new Error('No network in tests.')
})

beforeEach(() => {
  world.signedIn = 'auth-admin'
  world.viewing = null
  world.writes = []
  world.sent = []
  world.rows = {}
  world.deletedCookies = []
  world.after = []
  vi.stubGlobal('fetch', network)
  vi.stubEnv('META_APP_ID', 'test')
  vi.stubEnv('META_APP_SECRET', 'test')
  vi.stubEnv('GOOGLE_ADS_CLIENT_ID', 'test')
  vi.stubEnv('GOOGLE_ADS_CLIENT_SECRET', 'test')
  invalidateUserCache()
})

const routeParams = { params: Promise.resolve({ id: ID }) }
const request = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`https://app.example.test${url}`, init)
const file = { conversationId: ID, storagePath: `${ID}/a.png`, fileName: 'a.png', mimeType: 'image/png', sizeBytes: 10 }

/** Every staff action that changes something and answers with an error. */
const CHANGES: [string, () => Promise<unknown>][] = [
  ['chat.createChannel', () => chat.createChannel({ name: 'general' })],
  ['chat.getOrCreateDm', () => chat.getOrCreateDm(ID)],
  ['chat.joinChannel', () => chat.joinChannel(ID)],
  ['chat.sendMessage', () => chat.sendMessage(ID, 'hello')],
  ['chat.toggleReaction', () => chat.toggleReaction(ID, '👍')],
  ['chat.createAttachmentUploadUrl', () => chat.createAttachmentUploadUrl({ conversationId: ID, fileName: 'a.png', sizeBytes: 10 })],
  ['chat.sendFileMessage', () => chat.sendFileMessage(file)],
  ['chat.deleteMessage', () => chat.deleteMessage(ID)],
  ['chat.editMessage', () => chat.editMessage(ID, 'changed')],
  ['chat.markVoicePlayed', () => chat.markVoicePlayed(ID)],
  ['chat.markRead', () => chat.markRead(ID)],
  ['chat.sendVoiceMessage', () => chat.sendVoiceMessage({ conversationId: ID, storagePath: `${ID}/a.webm`, durationMs: 1000, peaks: [], sizeBytes: 10 })],
  ['chat.getOrCreateEntityConversation', () => chat.getOrCreateEntityConversation('task', ID)],
  ['chat.archiveConversation', () => chat.archiveConversation(ID)],
  ['chat.addMembersToConversation', () => chat.addMembersToConversation(ID, [DESIGNER])],
  ['chat.removeMemberFromConversation', () => chat.removeMemberFromConversation(ID, DESIGNER)],
  ['chat.setConversationPinned', () => chatPlus.setConversationPinned(ID, true)],
  ['chat.setConversationNotify', () => chatPlus.setConversationNotify(ID, 'none')],
  ['chat.toggleStar', () => chatPlus.toggleStar(ID)],
  ['chat.togglePinMessage', () => chatPlus.togglePinMessage(ID)],
  ['chat.forwardMessages', () => chatPlus.forwardMessages([ID], [ID])],
  ['chat.createPoll', () => chatPlus.createPoll(ID, 'Lunch?', ['Yes', 'No'], false)],
  ['chat.votePoll', () => chatPlus.votePoll(ID, ['a'])],
  ['chat.scheduleMessage', () => chatPlus.scheduleMessage(ID, 'later', '2030-01-01T00:00:00Z')],
  ['chat.cancelScheduled', () => chatPlus.cancelScheduled(ID)],
  ['chat.getOrCreateMyNotes', () => chatPlus.getOrCreateMyNotes()],
  ['chat.saveChatAccessRule', () => chatPlus.saveChatAccessRule({} as Parameters<typeof chatPlus.saveChatAccessRule>[0])],
  ['chat.removeChatAccessRule', () => chatPlus.removeChatAccessRule('employee', DESIGNER)],
  ['approvals.requestApproval', () => approvals.requestApproval({ entityType: 'task', title: 'Check', approver: { employeeId: ID } })],
  ['approvals.decideApproval', () => approvals.decideApproval({ approvalId: ID, decision: 'approved' })],
  ['approvals.cancelApproval', () => approvals.cancelApproval(ID)],
  ['approvals.commentOnApproval', () => approvals.commentOnApproval(ID, 'ok')],
  ['recruitment.createPosition', () => recruitment.createPosition({ title: 'Designer' })],
  ['recruitment.updatePosition', () => recruitment.updatePosition(ID, { title: 'Designer' })],
  ['recruitment.deletePosition', () => recruitment.deletePosition(ID)],
  ['recruitment.moveApplicationStage', () => recruitment.moveApplicationStage(ID, 'selected')],
  ['recruitment.assignApplication', () => recruitment.assignApplication(ID, DESIGNER)],
  ['recruitment.deleteApplication', () => recruitment.deleteApplication(ID)],
  ['recruitment.addNote', () => recruitment.addNote(ID, 'note')],
  ['recruitment.scheduleInterview', () => recruitment.scheduleInterview({ applicationId: ID, scheduledAt: '2030-01-01T00:00:00Z' })],
  ['recruitment.updateInterview', () => recruitment.updateInterview(ID, { outcomeNotes: 'ok' })],
  ['recruitment.createOffer', () => recruitment.createOffer({ applicationId: ID })],
  ['recruitment.updateOfferStatus', () => recruitment.updateOfferStatus(ID, 'accepted' as Parameters<typeof recruitment.updateOfferStatus>[1])],
  ['workspaces.createWorkspace', () => workspaces.createWorkspace({ name: 'Mine', icon: 'x', color: 'x', sidebarModuleHrefs: null, dashboardWidgetKeys: null, defaultLandingHref: '/dashboard', memberIds: [] })],
  ['workspaces.updateWorkspace', () => workspaces.updateWorkspace(ID, { name: 'Mine' })],
  ['workspaces.deleteWorkspace', () => workspaces.deleteWorkspace(ID)],
  ['workspaces.switchWorkspace', () => workspaces.switchWorkspace(null)],
  ['workspaceItems.add', () => items.addWorkspaceItem({ title: 'x' })],
  ['workspaceItems.update', () => items.updateWorkspaceItem(ID, { isDone: true })],
  ['workspaceItems.delete', () => items.deleteWorkspaceItem(ID)],
  ['favorites.addFavorite', () => favorites.addFavorite({ entityType: 'page', href: '/dashboard', label: 'Home', iconKey: 'Home' } as Parameters<typeof favorites.addFavorite>[0])],
  ['favorites.removeFavorite', () => favorites.removeFavorite('page', null)],
  ['favorites.reorderFavorites', () => favorites.reorderFavorites([ID])],
  ['push.savePushSubscription', () => push.savePushSubscription({ endpoint: 'https://push.example.test/x', p256dh: 'k', auth: 'a' })],
  ['push.removePushSubscription', () => push.removePushSubscription('https://push.example.test/x')],
  ['push.saveNativePushToken', () => nativePush.saveNativePushToken({ token: 't', platform: 'ios' })],
  ['push.removeNativePushToken', () => nativePush.removeNativePushToken('t')],
  ['notifications.markNotificationRead', () => notifications.markNotificationRead(ID)],
  ['notifications.markAllNotificationsRead', () => notifications.markAllNotificationsRead()],
  ['campaigns.acknowledgeLogs', () => campaigns.acknowledgeLogs(ID, [ID])],
  ['campaigns.restoreCampaignRevision', () => campaigns.restoreCampaignRevision(ID, ID)],
  ['invoices.setClientGreeting', () => followUps.setClientGreeting(ID, 'Hi')],
  ['partners.setPartnerGreeting', () => partners.setPartnerGreeting(ID, 'Hi')],
  ['reports.applyWhatIfScenario', () => whatIf.applyWhatIfScenario({ scenarioName: 's', notes: null, scenarioJson: {}, changes: [{ kind: 'rating', employeeId: DESIGNER, employeeName: 'CQID-c', from: 1, to: 2 }] })],
  ['settings.syncExchangeRatesIfStale', () => settings.syncExchangeRatesIfStale()],
  // The signed-in admin's own record is the path that asks for no permission.
  ['settings.updateEmployeeAvatar', () => employeeAccounts.updateEmployeeAvatar(REAL_ADMIN, null)],
  ['whatsapp.markPendingDone', () => whatsapp.markPendingDone(ID, ID)],
  ['whatsapp.refreshWhatsAppReports', () => whatsapp.refreshWhatsAppReports()],
  ['presence.setMyStatus', () => presence.setMyStatus({ text: 'busy' })],
  ['tasks.serverFillTaskBilling', () => tasks.serverFillTaskBilling(ID)],
]

describe.each([
  ['another admin', OTHER_ADMIN],
  ['someone who holds every permission', DESIGNER],
])('while an admin previews %s', (_who, previewed) => {
  beforeEach(() => { world.viewing = previewed })

  it.each(CHANGES)('%s is refused and nothing happens', async (_name, run) => {
    expect(await run()).toMatchObject({ ok: false, error: PREVIEW_REFUSAL })
    expect(world.writes).toEqual([])
    expect(world.sent).toEqual([])
  })

  it('saving a commission agreement answers with the refusal', async () => {
    expect(await employee.saveCommissionAgreement({ employee_id: DESIGNER })).toEqual({ success: false, error: PREVIEW_REFUSAL })
    expect(world.writes).toEqual([])
  })

  it('actions that answer nothing change nothing', async () => {
    await quickActions.recordUsage({ itemKey: 'k', itemType: 'page', label: 'x', href: '/dashboard' })
    expect(world.writes).toEqual([])
  })

  it('deleting a report and recalculating commissions are refused', async () => {
    for (const response of [
      await report.DELETE(request(`/api/advertising/reports/${ID}`, { method: 'DELETE' }), routeParams),
      await recalc.POST(request('/api/recalc-commissions', { method: 'POST', body: JSON.stringify({ dateFrom: '2026-01-01', dateTo: '2026-01-31' }) })),
    ]) {
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: PREVIEW_REFUSAL })
    }
    expect(world.writes).toEqual([])
  })

  it('an ad account cannot be connected', async () => {
    for (const [route, url] of [
      [metaCallback, '/api/advertising/oauth/meta/callback?code=c&state=s'],
      [googleCallback, '/api/auth/google/callback?code=c&state=s'],
    ] as const) {
      const response = await route.GET(request(url))
      expect(response.headers.get('location')).toBe('https://app.example.test/dashboard/connections?error=preview_read_only')
    }
    expect(world.writes).toEqual([])
    expect(world.sent).toEqual([])
  })

  it('an AI app cannot be connected in the previewed person’s name', async () => {
    const form = new FormData()
    form.set('redirect_uri', 'https://ai.example.test/callback')
    form.set('state', 's')
    const to = await connectApp.approveConnection(form).then(() => '', (e: { url: string }) => e.url)
    expect(new URL(to).searchParams.get('error')).toBe('access_denied')
    expect(new URL(to).searchParams.get('error_description')).toBe(PREVIEW_REFUSAL)
    expect(new URL(to).searchParams.get('code')).toBeNull()
    expect(world.writes).toEqual([])
    expect(world.sent).toEqual([])
  })
})

describe('reading still works in a preview', () => {
  beforeEach(() => { world.viewing = DESIGNER })

  it('the chat list loads without sending scheduled messages', async () => {
    expect(await chat.listConversations()).toMatchObject({ ok: true })
    expect(world.after).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('a report opens and downloads without counting a view or a download', async () => {
    world.rows.ad_reports = { id: ID, status: 'ready', pdf_url: 'https://files.example.test/old.pdf', export_results: [] }
    const opened = await report.GET(request(`/api/advertising/reports/${ID}`), routeParams)
    const downloaded = await reportDownload.GET(request(`/api/advertising/reports/${ID}/download?format=pdf`), routeParams)
    expect([opened.status, downloaded.status]).toEqual([200, 200])
    expect(await downloaded.json()).toMatchObject({ url: 'https://files.example.test/report.pdf' })
    expect(world.writes).toEqual([])
  })

  it('lists that share a file with the refused actions still answer', async () => {
    const answers = [
      await approvals.getApprovals({}),
      await workspaces.listWorkspaces(),
      await items.listWorkspaceItems(),
      await recruitment.listPositions(),
      await chat.listChatEmployees(),
    ]
    expect(answers.map(a => (a.ok ? 'ok' : a.error))).toEqual(answers.map(() => 'ok'))
    await presence.syncPresence('web', true)
    expect(world.writes).toEqual([])
  })

  it('the preview can be left', async () => {
    expect(await stopViewAs()).toEqual({ ok: true })
    expect(world.deletedCookies).toEqual(['cirqle_view_as'])
    expect(world.writes).toEqual([])
  })
})

describe('without a preview', () => {
  // The control for everything above: if these writes could not be seen here,
  // "nothing happens" would prove nothing.
  it.each([
    ['employee_favorites.upsert', () => favorites.addFavorite({ entityType: 'page', href: '/dashboard', label: 'Home', iconKey: 'Home' } as Parameters<typeof favorites.addFavorite>[0])],
    ['notifications.update', () => notifications.markNotificationRead(ID)],
    ['job_positions.insert', () => recruitment.createPosition({ title: 'Designer' })],
    ['item_usage.upsert', () => quickActions.recordUsage({ itemKey: 'k', itemType: 'page', label: 'x', href: '/dashboard' })],
    ['employee_presence.upsert', () => presence.setMyStatus({ text: 'busy' })],
    ['push_subscriptions.upsert', () => push.savePushSubscription({ endpoint: 'https://push.example.test/x', p256dh: 'k', auth: 'a' })],
    ['employees.update', () => employeeAccounts.updateEmployeeAvatar(REAL_ADMIN, null)],
  ])('writes %s', async (expected, run) => {
    await run()
    expect(world.writes).toContain(expected)
  })

  it('chat reads are marked and scheduled messages go out', async () => {
    world.rows.conversation_members = { role: 'member' }
    expect(await chat.markRead(ID)).toMatchObject({ ok: true })
    expect(world.writes).toContain('conversation_members.update')
    await chat.listConversations()
    expect(world.after.length).toBe(1)
  })

  it('a download is counted', async () => {
    world.rows.ad_reports = { id: ID, status: 'ready', pdf_url: 'https://files.example.test/old.pdf', export_results: [] }
    await reportDownload.GET(request(`/api/advertising/reports/${ID}/download?format=pdf`), routeParams)
    expect(world.writes).toEqual(['ad_report_analytics.insert'])
  })

  it('a signed-out request is still told so', async () => {
    world.signedIn = null
    expect(await favorites.addFavorite({ entityType: 'page', href: '/dashboard', label: 'Home', iconKey: 'Home' } as Parameters<typeof favorites.addFavorite>[0])).toEqual({ ok: false, error: 'Not signed in.' })
    expect(await chat.markRead(ID)).toEqual({ ok: false, error: 'Not signed in.' })
    expect(world.writes).toEqual([])
  })
})
