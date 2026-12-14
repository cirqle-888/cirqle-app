import Sidebar from '@/components/layout/sidebar'
import { PrivacyProvider } from '@/contexts/privacy-context'
import { RoleProvider, type ServerEmployee } from '@/contexts/role-context'
import { PermissionProvider, type PermissionUser } from '@/contexts/permission-context'
import { FavoritesProvider } from '@/contexts/favorites-context'
import { WorkspaceProvider } from '@/contexts/workspace-context'
import { RequestsBadgeProvider } from '@/contexts/requests-badge-context'
import { PresenceProvider } from '@/contexts/presence-context'
import { CommandPalette } from '@/components/ui/command-palette'
import { KeyboardGuide } from '@/components/ui/keyboard-guide'
// TEMPORARY — remove with the bypass. See src/lib/permissions/dev-bypass.ts
import { PermissionBypassBanner } from '@/components/dev/permission-bypass-banner'
import { DesktopNotifier } from '@/components/desktop/desktop-notifier'
import { TempPasswordPrompt } from '@/components/auth/temp-password-prompt'
import { FloatingCommsWidget } from '@/components/comms/floating-comms-widget'
import { HelpGuide } from '@/components/help/help-guide'
import { BirthdayCelebration } from '@/components/ui/birthday-celebration'
import { FxRatesAutoSync } from './fx-rates-auto-sync'
import { LastPageRestorer } from '@/components/layout/last-page-restorer'
import { OfflineShell } from '@/components/layout/offline-shell'
import { PageEnter } from '@/components/layout/page-enter'
import { FeatureVisitTracker } from '@/components/layout/feature-visit-tracker'
import { loadCurrentUser } from '@/lib/permissions/check'
import { ViewAsBanner } from '@/components/layout/view-as-banner'
import { isBirthdayToday } from '@/lib/utils/birthday'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadVisibleNames } from '@/lib/names/visible-names'
import { listFavoritesForEmployee } from '@/lib/favorites/queries'
import { getMyWorkspaceState } from '@/lib/workspaces/actions'
import { unstable_cache } from 'next/cache'
import { resolveBrandingUrl } from '@/lib/utils/branding'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { canOpenHref } from '@/lib/nav-sections'
import { hasPermission } from '@/lib/permissions/check'
import { unitLockFor } from '@/lib/units/membership'
import { UNIT_TEAM_HOME } from '@/lib/units/access'
// Workspace logo URL fetch — pulls both dark and light variants.
// Service-role client so RLS on company_settings can't block it.
// Returns nulls on any failure so the Sidebar falls back to the default mark.
//
// EGRESS: this layout wraps EVERY dashboard route, so before caching this ran a
// fresh Postgres round-trip on every single navigation for every user. That is
// cheap when the values are https:// URLs and ruinous when they are base64 data
// URLs (the Settings uploader writes those — see settings-client.tsx), because
// then the whole image crosses the wire on every page view. These three values
// change perhaps twice a year, so they are cached process-wide for 5 minutes.
// Call revalidateTag('company-settings') after saving branding to bust it.
const getLogoUrls = unstable_cache(
  async (): Promise<{ logoUrl: string | null; logoUrlDark: string | null; faviconUrl: string | null }> => {
    const admin = createAdminClient()
    const { data } = await admin
      .from('company_settings')
      .select('key, value')
      .in('key', ['logo_url', 'logo_url_dark', 'favicon_url'])
    const map = Object.fromEntries((data || []).map((r: any) => [r.key, (r.value || '').trim()]))
    return {
      logoUrl:     resolveBrandingUrl(map['logo_url'])      || null,
      logoUrlDark: resolveBrandingUrl(map['logo_url_dark']) || null,
      faviconUrl:  resolveBrandingUrl(map['favicon_url'])   || null,
    }
  },
  ['company-logo-urls'],
  { revalidate: 300, tags: ['company-settings'] },
)

async function fetchLogoUrls(): Promise<{ logoUrl: string | null; logoUrlDark: string | null; faviconUrl: string | null }> {
  try {
    return await getLogoUrls()
  } catch {
    return { logoUrl: null, logoUrlDark: null, faviconUrl: null }
  }
}

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  // Best-effort loads — both graceful so the dashboard always renders.
  // Missing or failed profile loads never grant permissions.
  const [meResult, logos] = await Promise.all([
    loadCurrentUser().then(
      (u) => ({ user: u, failed: false }),
      () => ({ user: null, failed: true }),
    ),
    fetchLogoUrls(),
  ])
  // Favorites and workspace state both need only the employee, so they run
  // TOGETHER once it is known. This layout wraps every dashboard page, and
  // these used to be awaited one after the other — two extra round trips to
  // the database before any page could start, on every navigation.
  const [initialFavorites, wsState, unitOnly, visibleNames] = meResult.user
    ? await Promise.all([
        listFavoritesForEmployee(meResult.user.employeeId).catch(() => []),
        getMyWorkspaceState().catch(() => null),
        // A business-unit team member: only the unit-team pages (staff: the
        // shorter staff list). Not caught — a failed read must not quietly
        // open everything to a unit member.
        unitLockFor(createAdminClient(), meResult.user),
        // Whose real names this person may see (admin mapping); {} = nobody's.
        loadVisibleNames(meResult.user.employeeId),
      ])
    : [[], null, false, {}]

  // Graceful pre-migration fallback: if migration 022 isn't applied yet, the
  // workspaces table doesn't exist — fall back to a single synthetic
  // "All Workspace" so the app renders exactly as it did before this feature.
  const FALLBACK_ALL_WORKSPACE = {
    id: '', name: 'All Workspace', icon: 'LayoutGrid', color: 'slate',
    sidebarModuleHrefs: null, dashboardWidgetKeys: null,
    defaultLandingHref: '/dashboard', isSystem: true,
    ownerEmployeeId: null, memberIds: [], brandId: null, restrictMembers: false,
  }
  const initialWorkspaceState = wsState?.ok
    ? wsState.data
    : { current: FALLBACK_ALL_WORKSPACE, available: [FALLBACK_ALL_WORKSPACE], canManage: false }
  const me = meResult.user
  const loadFailed = meResult.failed
  const { logoUrl, logoUrlDark, faviconUrl } = logos

  // A missing profile gets a zero-permission shell.
  const fallbackUser: PermissionUser = {
    employeeId: '',
    authId: '',
    cqid: '',
    email: '',
    designationId: null,
    designationName: null,
    isAdmin: false,
    permissions: [],
    dateOfBirth: null,
  }

  const user: PermissionUser = me
    ? {
        employeeId: me.employeeId,
        authId: me.authId,
        cqid: me.cqid,
        email: me.email,
        designationId: me.designationId,
        designationName: me.designationName,
        // Use the same authority as server actions, including during previews.
        isAdmin: me.isAdmin,
        permissions: Array.from(me.permissions),
        dateOfBirth: me.dateOfBirth,
        avatarUrl: me.avatarUrl ?? null,
        isViewAs: me.isViewAs,
        unitRoutesOnly: unitOnly,
      }
    : fallbackUser

  const showBirthday = !!me && isBirthdayToday(me.dateOfBirth)

  // Pre-populate the client-side RoleProvider from server data so the
  // sidebar renders correctly on first paint — no async fetch / no flicker.
  const serverEmployee: ServerEmployee | null = me
    ? { id: me.employeeId, authId: me.authId, email: me.email, cqid: me.cqid, isAdmin: user.isAdmin }
    : null

  const headersList = await headers()
  const pathname = headersList.get('x-pathname') || '/dashboard'
  // Same helper the UI uses to decide whether to show a link at all — see
  // canOpenHref. Keeping one rule is what stops a button from offering a page
  // this guard would then bounce the user away from.
  if (!canOpenHref(pathname, (key) => hasPermission(me, key), user.isAdmin)) {
    redirect('/dashboard?denied=1')
  }
  // A business-unit team member opens only the unit-team pages. Checked
  // against the real path (x-request-path is set on every request); the
  // landing page is open to every member, so this can never loop. Also what
  // makes an admin's view-as preview of a member accurate.
  const requestPath = headersList.get('x-request-path')
  if (unitOnly && requestPath && requestPath !== UNIT_TEAM_HOME
      && !canOpenHref(requestPath, (key) => hasPermission(me, key), user.isAdmin, unitOnly)) {
    redirect(`${UNIT_TEAM_HOME}?denied=1`)
  }

  return (
    <PrivacyProvider>
      <RoleProvider initialEmployee={serverEmployee}>
        <PermissionProvider user={user} logoUrl={logoUrl} logoUrlDark={logoUrlDark} faviconUrl={faviconUrl} visibleNames={visibleNames}>
          {/* Online status + self-set status, app-wide. Disabled during a
              view-as preview: an admin previewing someone must not send
              heartbeats in their name and light them up green. */}
          <PresenceProvider
            myEmployeeId={me?.employeeId ?? ''}
            enabled={!!me?.employeeId && !me.isViewAs}
          >
          {/* key = whose favourites these are.
              FavoritesProvider seeds its state with useState(initialFavorites),
              which reads the prop ONLY on first mount. Across a client-side
              navigation the provider instance is reused, so a later render
              carrying a different person's favourites was ignored and the
              previous list stayed on screen. Harmless while the identity never
              changes mid-session — but view-as changes exactly that, and an
              admin previewing a designer kept seeing their OWN pinned pages
              (Invoices, Cash Book, Requests) in the sidebar, which reads as a
              permission leak and is not one.
              Keying on the employee forces a remount when, and only when, the
              identity actually changes. */}
          <FavoritesProvider key={me?.employeeId ?? 'anon'} initialFavorites={initialFavorites}>
          <WorkspaceProvider initial={initialWorkspaceState}>
          <RequestsBadgeProvider>
          {/* h-dvh = dynamic viewport height (adapts as Safari toolbar shows/hides).
              h-screen (100vh) on iOS uses the *large* viewport (toolbar-hidden),
              making the container taller than the visible area when the address bar
              is showing — that gap appears as blank white space on iPad.
              overscroll-none on main prevents iOS elastic-bounce into the
              background that's visible when page content is shorter than the viewport. */}
          {/* data-app-shell: while a slide-over (Discuss) is open, the rule in
              globals.css shrinks this container by the panel's width so the
              page reflows beside it instead of hiding underneath — tables keep
              every column reachable through their own scroller. */}
          {/* Outside data-app-shell so the side-panel width rule cannot shift
              it — the one thing that must stay put is the reminder that you
              are not looking at your own account. */}
          {meResult.user?.isViewAs && (
            <ViewAsBanner
              cqid={meResult.user.cqid}
              designation={meResult.user.designationName}
            />
          )}
          {/* data-bottom-nav: the mobile bottom nav bar is `fixed bottom-0
              z-50` and therefore paints over any page-level fixed action bar
              (e.g. Contributions' Save bar). The attribute drives
              --bottom-nav-h in globals.css so those bars can sit above it.
              Server-rendered so the offset is right on first paint.
              Everyone gets the bar now, admins included, so the value no
              longer names a role. */}
          <div
            data-app-shell
            data-bottom-nav="mobile"
            className={`flex h-dvh overflow-hidden ${meResult.user?.isViewAs ? 'pt-7' : ''}`}
          >
            {/* First tab stop on every dashboard page: lets keyboard users jump
                past the full sidebar nav. Visually hidden until focused. */}
            <a
              href="#main-content"
              className="fixed top-3 left-3 z-[100] -translate-y-[200%] focus:translate-y-0 bg-primary text-primary-foreground px-4 py-2 rounded-lg text-sm font-medium shadow-lg"
            >
              Skip to content
            </a>
            <Sidebar />
            {/* pb-16 on mobile gives clearance above the employee bottom nav bar.
                md:pb-0 restores normal layout on desktop where sidebar is visible. */}
            {/* pb-16 on mobile clears the bottom nav bar; md:pb-0 restores the
                normal layout on desktop, where the bar is hidden. */}
            {/* pb from --bottom-nav-h, not a literal: `pb-16` was 64px against
                a bar that measures 72px before the home-indicator inset is
                added, so the last few pixels of every page sat under it. The
                token is 0px at md+, which is what `md:pb-0` used to say. */}
            <main id="main-content" tabIndex={-1} className="flex-1 overflow-y-auto overscroll-none bg-background w-full pb-[var(--bottom-nav-h,0px)]">
              {children}
            </main>
            {/* TEMPORARY — remove with the permission bypass.
                See src/lib/permissions/dev-bypass.ts */}
            <PermissionBypassBanner />
            <CommandPalette />
            <KeyboardGuide />
            <DesktopNotifier />
            <TempPasswordPrompt />
            <FloatingCommsWidget />
            {/* "How do I…?" — step-by-step guides that point at the real buttons. */}
            <HelpGuide />
            <FxRatesAutoSync />
            <LastPageRestorer />
            <OfflineShell />
            {/* Phones: a new page fades in instead of swapping in one frame. */}
            <PageEnter />
            {/* One row per person per sidebar page per day, for Insights →
                Feature Usage. Off during view-as. */}
            <FeatureVisitTracker />
            {showBirthday && me && (
              <BirthdayCelebration
                employeeId={me.employeeId}
                cqid={me.cqid}
              />
            )}
          </div>
          </RequestsBadgeProvider>
          </WorkspaceProvider>
          </FavoritesProvider>
          </PresenceProvider>
        </PermissionProvider>
      </RoleProvider>
    </PrivacyProvider>
  )
}
