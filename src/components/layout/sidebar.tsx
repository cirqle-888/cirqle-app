'use client'

import { clearChatLists } from '@/lib/chat/list-cache'
import { forgetOfflineShell } from '@/lib/offline/shell'
import { clearChatPages } from '@/lib/chat/message-store'
import { clearInbox } from '@/lib/chat/push-inbox'
import { clearOutbox } from '@/lib/chat/outbox-runtime'
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useBackClose } from '@/lib/mobile/back-stack'
import { createClient } from '@/lib/supabase/client'
import { usePrivacy } from '@/contexts/privacy-context'
import { usePermissions } from '@/contexts/permission-context'
import { useTheme } from '@/contexts/theme-context'
import {
  LayoutDashboard,
  CheckSquare,
  LogOut, Download,
  ChevronRight,
  TrendingUp,
  Lock,
  Unlock,
  Menu,
  X,
  ChevronLeft,
  Sun,
  Moon,
  Monitor,
  KeyRound,
  UserCircle,
  ChevronDown,
} from 'lucide-react'
import { navSections, isNavItemVisible, resolveActiveHref, canOpenHref, buildNavRows, activeRowKey } from '@/lib/nav-sections'
import { useWorkspace } from '@/contexts/workspace-context'
import { useRequestsBadge } from '@/contexts/requests-badge-context'
import { ChatUnreadBadge } from '@/components/chat/chat-unread-badge'
import { WorkspaceSwitcher } from '@/components/layout/workspace-switcher'
import { BrandSwitcher } from '@/components/brands/brand-switcher'
import { EmployeeAvatar } from '@/components/ui/employee-avatar'
import { FavoritesSection } from '@/components/layout/favorites-section'
import { FavoriteToggle } from '@/components/ui/favorite-toggle'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { useSheetDismiss } from '@/components/ui/use-sheet-dismiss'
import { useLiquidGlass } from '@/components/ui/use-liquid-glass'
import { resolveFavoriteIcon, iconKeyFor } from '@/lib/favorites/icon-map'
import { useFavorites } from '@/contexts/favorites-context'
import type { FavoriteEntry } from '@/lib/favorites/queries'
import { forgetNativePush, forgetWebPush } from '@/lib/native-push'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'

// ─────────────────────────────────────────────────────
// Change Password Modal
// ─────────────────────────────────────────────────────
export function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (password.length < 8) return setError('Password must be at least 8 characters')
    if (password !== confirm) return setError('Passwords do not match')
    setLoading(true)
    setError('')
    const supabase = createClient()
    const { error } = await supabase.auth.updateUser({ password })
    if (error) {
      setError(error.message)
      setLoading(false)
    } else {
      setSuccess(true)
      setTimeout(onClose, 2000)
    }
  }

  return (
    <ModalOverlay onClose={onClose} zIndex="z-[100]">
      <div className="w-full max-w-sm bg-card border border-border rounded-2xl p-6 shadow-xl relative" onClick={e => e.stopPropagation()}>
        <button onClick={onClose} aria-label="Close" className="absolute top-4 right-4 text-muted-foreground hover:text-foreground">
          <X className="w-4 h-4" />
        </button>
        <h2 className="text-lg font-semibold mb-1">Change Password</h2>
        <p className="text-sm text-muted-foreground mb-5">Update your account password</p>

        {success ? (
          <div className="text-center py-6">
            <div className="w-12 h-12 mx-auto rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center mb-3">
              <span className="text-2xl">✓</span>
            </div>
            <p className="font-medium text-emerald-500">Password updated successfully!</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-foreground mb-1.5">New password</label>
              <input type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} autoFocus className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground" placeholder="At least 8 characters" />
            </div>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1.5">Confirm password</label>
              <input type="password" value={confirm} onChange={e => setConfirm(e.target.value)} required minLength={8} className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground" placeholder="Re-enter password" />
            </div>
            {error && <div className="text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded-lg px-3 py-2">{error}</div>}
            <button type="submit" disabled={loading} className="w-full gradient-bg text-white font-medium py-2 rounded-lg text-sm hover:opacity-90 disabled:opacity-50">
              {loading ? 'Updating…' : 'Update password'}
            </button>
          </form>
        )}
      </div>
    </ModalOverlay>
  )
}

// Nav definition (grouped by workflow, top = most used) lives in
// src/lib/nav-sections.ts — shared with the icon-grid app launcher so both
// surfaces render the exact same destinations/permissions from one place.

// ─────────────────────────────────────────────────────
// Profile action menu items (shared between sidebar + employee sheet)
// ─────────────────────────────────────────────────────
export function ProfileActions({
  onChangePassword,
  compact = false,
}: {
  onChangePassword: () => void
  compact?: boolean
}) {
  const router = useRouter()
  const { isUnlocked, openUnlockModal, lock } = usePrivacy()
  const { user } = usePermissions()
  const { theme, cycleTheme, mounted: themeMounted } = useTheme()

  async function handleSignOut() {
    // While still signed in: stop this phone and browser getting this person's notifications.
    await Promise.all([forgetNativePush(), forgetWebPush()])
    const supabase = createClient()
    // scope 'local' ends only this browser's session — the default ('global')
    // revokes every session for the user, including the desktop app.
    await supabase.auth.signOut({ scope: 'local' })
    clearChatLists()
    await forgetOfflineShell()
    await clearChatPages()
    await clearInbox()
    await clearOutbox()
    router.replace('/login')
  }

  const itemCls = compact
    ? 'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors w-full text-left'
    : 'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors w-full text-left'

  return (
    <div className="space-y-0.5">
      {/* Theme cycle button — Light → Dark → System → Light.
          ─ Until `themeMounted` flips, we render the SSR-safe "System" label
            with a Monitor icon so the server + first client render match.
            After mount, the actual user choice + icon take over. */}
      <button
        onClick={cycleTheme}
        aria-label="Cycle theme (light / dark / system)"
        title={
          !themeMounted ? 'Theme' :
          theme === 'light' ? 'Light mode — click for Dark' :
          theme === 'dark'  ? 'Dark mode — click for System' :
                              'System mode — click for Light'
        }
        className={`${itemCls} text-muted-foreground hover:bg-sidebar-accent hover:text-foreground`}
      >
        <span className="w-4 h-4 shrink-0" aria-hidden="true">
          {!themeMounted ? (
            <Monitor className="w-4 h-4 text-muted-foreground" />
          ) : theme === 'light' ? (
            <Sun className="w-4 h-4 text-amber-500" />
          ) : theme === 'dark' ? (
            <Moon className="w-4 h-4 text-blue-700 dark:text-blue-300" />
          ) : (
            <Monitor className="w-4 h-4 text-violet-700 dark:text-violet-300" />
          )}
        </span>
        <span className="truncate whitespace-nowrap">
          {!themeMounted ? 'Theme' :
            theme === 'light' ? 'Light mode' :
            theme === 'dark'  ? 'Dark mode'  :
                                'System mode'}
        </span>
      </button>

      {/* Privacy lock — all users */}
      <button
        onClick={isUnlocked ? lock : openUnlockModal}
        className={`${itemCls} ${
          isUnlocked
            ? 'text-green-400 hover:bg-green-500/10 hover:text-green-700 dark:text-green-300'
            : 'text-muted-foreground hover:bg-sidebar-accent hover:text-amber-400'
        }`}
      >
        {isUnlocked
          ? <Unlock className="w-4 h-4 shrink-0" />
          : <Lock className="w-4 h-4 shrink-0" />}
        <span className="truncate whitespace-nowrap">
          {isUnlocked ? 'Privacy unlocked' : 'Privacy locked'}
        </span>
      </button>

      {/* Change password */}
      {/* My own details, and where I change my picture. */}
      <Link
        href="/dashboard/profile"
        className={`${itemCls} text-muted-foreground hover:bg-sidebar-accent hover:text-foreground`}
      >
        <UserCircle className="w-4 h-4 shrink-0" />
        <span className="truncate whitespace-nowrap">My profile</span>
      </Link>

      <button
        onClick={onChangePassword}
        className={`${itemCls} text-muted-foreground hover:bg-sidebar-accent hover:text-foreground`}
      >
        <KeyRound className="w-4 h-4 shrink-0" />
        <span className="truncate whitespace-nowrap">Change password</span>
      </button>

      {/* The Mac and Android apps, with how to install them. A public page, so
          the link can also be sent to someone who is not signed in yet. */}
      <a
        href="/download"
        target="_blank"
        rel="noreferrer"
        className={`${itemCls} text-muted-foreground hover:bg-sidebar-accent hover:text-foreground`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span className="truncate whitespace-nowrap">Get the apps</span>
      </a>

      {/* Sign out */}
      <button
        onClick={handleSignOut}
        className={`${itemCls} text-muted-foreground hover:bg-sidebar-accent hover:text-destructive`}
      >
        <LogOut className="w-4 h-4 shrink-0" />
        <span className="whitespace-nowrap">Sign out</span>
      </button>
    </div>
  )
}

// ─────────────────────────────────────────────────────
// Sidebar content (shared between desktop and mobile)
// ─────────────────────────────────────────────────────
function SidebarContent({ onNavClick, isCollapsed = false }: { onNavClick?: () => void; isCollapsed?: boolean }) {
  const pathname = usePathname()
  const router = useRouter()
  const { user, can, logoUrl, logoUrlDark, faviconUrl } = usePermissions()
  const { current: activeWorkspace } = useWorkspace()
  // Local state so a broken/expired logo URL can fall back to the brand mark
  // without leaving a broken-image placeholder visible.
  // Logos that failed to load. Each theme's <img> falls back to the other
  // slot rather than the whole mark dropping to the placeholder: the hidden
  // light-mode logo failing used to blank a perfectly good dark-mode one.
  const [brokenLogos, setBrokenLogos] = useState<string[]>([])
  const markBroken = (src: string | null) => { if (src) setBrokenLogos(b => b.includes(src) ? b : [...b, src]) }
  // A server-rendered <img> can fail before React attaches onError, so also
  // check on mount whether it already finished loading with nothing to show.
  const failedBeforeHydration = (src: string | null) => (el: HTMLImageElement | null) => {
    if (el && el.complete && el.naturalWidth === 0) markBroken(src)
  }
  const usable = (...srcs: (string | null | undefined)[]) => srcs.find(u => !!u && !brokenLogos.includes(u)) ?? null
  const lightLogo = usable(logoUrl, logoUrlDark)
  const darkLogo = usable(logoUrlDark, logoUrl)
  const [faviconBroken, setFaviconBroken] = useState(false)

  // Requests badge — shared with the App Launcher via RequestsBadgeProvider
  // (single subscription/fetch, see src/contexts/requests-badge-context.tsx).
  const requestsBadge = useRequestsBadge()

  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (typeof window !== 'undefined' && (window as any).__CIRQLE_DESKTOP__) {
      // Absolute URL only — the desktop toolbar is a file:// page, so a
      // relative /path would resolve against the app bundle and 404.
      let abs = ''
      try { abs = logoUrl ? new URL(logoUrl, window.location.origin).href : '' } catch { abs = '' }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(window as any).__CIRQLE_DESKTOP__.updateLogo(abs)
    }
  }, [logoUrl])

  // Pre-compute visible sections once per permission change — avoids re-filtering on
  // every route transition (pathname is the only thing changing in the common case).
  // Workspace scoping is a pure UI filter LAYERED ON TOP of the permission
  // filter below — it can only hide items the workspace didn't select, never
  // reveal anything the viewer's permissions don't already allow. A workspace
  // with sidebarModuleHrefs=null (e.g. "All Workspace") applies no restriction.
  const workspaceHrefs = activeWorkspace.sidebarModuleHrefs
  // Rows, not items: a module's tab pages (lib/nav-sections `tabOf`) fold into
  // its one row and are reached from the tab bar on the page itself.
  const visibleNavSections = useMemo(
    () =>
      navSections
        .map(s => ({
          ...s,
          rows: buildNavRows(s.items, i =>
            isNavItemVisible(i, can, user.isAdmin, (user.unitRoutesOnly ?? false)) &&
            (!workspaceHrefs || workspaceHrefs.includes(i.href))
          ),
        }))
        .filter(s => s.rows.length > 0),
    [can, user.isAdmin, user.unitRoutesOnly, workspaceHrefs],
  )

  // The exact page (for pinned Favorites) and the row that holds it (for the
  // sidebar: a tab page lights its module's row).
  const activeHref = useMemo(() => resolveActiveHref(navSections, pathname), [pathname])
  const activeKey = useMemo(() => activeRowKey(pathname), [pathname])

  // ── Accordion state ─────────────────────────────────
  // Labeled sections collapse to keep the sidebar short. First paint uses each
  // section's defaultOpen (SSR-safe); the user's own toggles then hydrate from
  // localStorage and persist on every change.
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({})
  useEffect(() => {
    try { setOpenSections(JSON.parse(localStorage.getItem('sidebar-open-sections') || '{}')) } catch { /* first run */ }
  }, [])

  const isSectionOpen = (label: string | undefined, defaultOpen?: boolean) =>
    !label || (openSections[label] ?? defaultOpen ?? true)

  function toggleSection(label: string, currentOpen: boolean) {
    setOpenSections(prev => {
      const next = { ...prev, [label]: !currentOpen }
      try { localStorage.setItem('sidebar-open-sections', JSON.stringify(next)) } catch { /* private mode */ }
      return next
    })
  }

  // Never let the active route hide inside a closed group: opening happens in
  // state only (not persisted), so the user's saved preference is untouched.
  const activeSectionLabel = useMemo(
    () => visibleNavSections.find(s => s.rows.some(r => r.key === activeKey))?.label ?? null,
    [visibleNavSections, activeKey],
  )
  useEffect(() => {
    if (!activeSectionLabel) return
    setOpenSections(prev => prev[activeSectionLabel] === true ? prev : { ...prev, [activeSectionLabel]: true })
  }, [activeSectionLabel])

  async function handleSignOut() {
    // While still signed in: stop this phone and browser getting this person's notifications.
    await Promise.all([forgetNativePush(), forgetWebPush()])
    const supabase = createClient()
    // scope 'local' ends only this browser's session — the default ('global')
    // revokes every session for the user, including the desktop app.
    await supabase.auth.signOut({ scope: 'local' })
    clearChatLists()
    await forgetOfflineShell()
    await clearChatPages()
    await clearInbox()
    await clearOutbox()
    router.replace('/login')
  }

  return (
    <div className="flex flex-col flex-1 overflow-hidden min-h-0">
      {/* Logo */}
      <div className={`py-5 border-b border-sidebar-border transition-[padding] duration-200 ease-out-strong ${isCollapsed ? 'flex flex-col items-center px-0' : 'px-5'}`}>
        <div className={`flex items-center transition-[gap] duration-200 ease-out-strong ${isCollapsed ? 'justify-center gap-0' : 'gap-2.5'}`}>
          {/* When a workspace logo is configured, show ONLY the logo — it
              already contains the brand wordmark, so the "Cirqle / Design
              Agency" text is redundant. Falls back to the gradient "C" tile
              + brand text only when no logo exists (first-run installs).
              Two <img> elements allow pure-CSS dark/light switching without
              any JS flicker or theme-context read. The dark logo is shown by
              default and hidden in light mode; the light logo is hidden by
              default and shown in light mode. If only one logo is configured,
              logoUrlLight falls back to logoUrl so both imgs use the same src
              and the correct one is always visible. */}
          {lightLogo || darkLogo ? (
            isCollapsed && faviconUrl && !faviconBroken ? (
              /* Collapsed rail: show the favicon / icon mark from Settings — the
                 full wordmark logo doesn't fit. Falls back to the shrunk logo
                 below if no favicon is configured (or it fails to load). */
              <img
                src={faviconUrl}
                alt="Workspace icon"
                onError={() => setFaviconBroken(true)}
                className="w-8 h-8 object-contain"
              />
            ) : (
              <>
                {/* Light-mode logo (logo_url) — shown in light mode, hidden in dark */}
                <img
                  key={`light:${lightLogo ?? ''}`}
                  src={lightLogo ?? darkLogo ?? undefined}
                  alt="Workspace logo"
                  ref={failedBeforeHydration(lightLogo)}
                  onError={() => markBroken(lightLogo)}
                  className={`object-contain transition-[width,height,max-width] duration-200 ease-out-strong block dark:hidden ${
                    isCollapsed ? 'w-8 h-8' : 'h-10 max-w-[160px]'
                  }`}
                />
                {/* Dark-mode logo (logo_url_dark) — shown in dark mode, hidden in light.
                    Falls back to logoUrl when no separate dark logo has been uploaded. */}
                <img
                  key={`dark:${darkLogo ?? ''}`}
                  src={darkLogo ?? lightLogo ?? undefined}
                  alt="Workspace logo"
                  ref={failedBeforeHydration(darkLogo)}
                  onError={() => markBroken(darkLogo)}
                  className={`object-contain transition-[width,height,max-width] duration-200 ease-out-strong hidden dark:block ${
                    isCollapsed ? 'w-8 h-8' : 'h-10 max-w-[160px]'
                  }`}
                />
              </>
            )
          ) : (
            <>
              <div className="w-8 h-8 rounded-lg gradient-bg flex items-center justify-center shrink-0">
                <span className="text-white font-bold text-sm">C</span>
              </div>
              <div className={`overflow-hidden transition-[width,opacity] duration-200 ease-out-strong flex flex-col justify-center ${isCollapsed ? 'w-0 opacity-0' : 'w-[120px] opacity-100'}`}>
                <div className="font-bold text-sidebar-foreground text-sm leading-tight gradient-text whitespace-nowrap">Cirqle</div>
                <div className="text-[10px] text-muted-foreground leading-tight whitespace-nowrap">Design Agency</div>
              </div>
            </>
          )}
        </div>

        {/* Designation badge */}
        {(user.isAdmin || user.designationName) && (
          <div className={`overflow-hidden transition-[max-height,opacity,margin] duration-200 ease-out-strong ${isCollapsed ? 'max-h-0 opacity-0 mt-0' : 'max-h-10 opacity-100 mt-3'}`}>
            <span className={`inline-flex items-center text-[10px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${
              user.isAdmin
                ? 'bg-purple-500/15 text-purple-400 border-purple-500/25'
                : 'bg-secondary text-muted-foreground border-border'
            }`}>
              {user.designationName || (user.isAdmin ? 'Admin' : 'Member')}
            </span>
          </div>
        )}
      </div>

      <WorkspaceSwitcher isCollapsed={isCollapsed} />
      <BrandSwitcher isCollapsed={isCollapsed} />

      {/* Nav */}
      {/* Nav — the scrolling region, and three things it needs to stay one.

          min-h-0: a `flex-1` child of a flex COLUMN gets `min-height: auto`,
          which means "at least as tall as my content". So `overflow-y-auto`
          never engaged: instead of scrolling, the nav grew to its full height
          and the parent's `overflow-hidden` clipped whatever did not fit. The
          last sections — Tools, System — were not below a scroll position, they
          were outside the box altogether, which is why no amount of scrolling
          reached them.

          pb: the fixed bottom bar measures 72px PLUS the home-indicator inset,
          which is another 34px on a notched phone — so the old flat `pb-20`
          (80px) was short by 26px exactly where it mattered. --bottom-nav-h
          carries that sum (globals.css) and is already 0px at md+ and on
          desktop, so one expression replaces the hardcoded pair.

          overscroll-contain: stops a flick that reaches the end of the nav
          from chaining into the page behind the drawer, which on iOS reads as
          the menu scrolling the wrong thing. */}
      <nav className={`flex-1 min-h-0 overscroll-contain pt-4 pb-[calc(var(--bottom-nav-h,0px)+1rem)] overflow-y-auto ${isCollapsed ? 'px-2' : 'px-3'}`}>
        <FavoritesSection isCollapsed={isCollapsed} activeHref={activeHref} onNavClick={onNavClick} />
        {visibleNavSections.map((section, sIdx) => {
          const rows = section.rows
          const open = isSectionOpen(section.label, section.defaultOpen)
          const sectionHasActive = rows.some(r => r.key === activeKey)
          const sectionHasBadge = rows.some(r => r.item.href === '/dashboard/requests') && requestsBadge > 0
          const itemsBlock = (
            <div className="space-y-px">
              {rows.map(({ key, item: { label, href, icon: Icon } }) => {
                const active = key === activeKey
                // iconKeyFor, NOT Icon.displayName: displayName is lucide's
                // CURRENT name for an icon, while this codebase imports the
                // older alias — so favouriting Tasks stored "SquareCheckBig"
                // against a map keyed "CheckSquare", and the favourite came
                // back a Star. iconKeyFor returns the key the map actually has.
                const iconKey = iconKeyFor(Icon)
                return (
                  <div key={href} className="relative group">
                    <Link
                      href={href}
                      onClick={onNavClick}
                      title={isCollapsed ? label : undefined}
                      aria-current={active ? 'page' : undefined}
                      className={`relative flex items-center rounded-lg text-sm transition-[color,background-color,padding,gap] duration-200 ease-out-strong ${
                        isCollapsed ? 'justify-center p-2.5' : 'gap-2.5 px-3 py-2'
                      } ${
                        active
                          ? 'bg-sidebar-accent/70 text-foreground font-semibold'
                          : 'font-medium text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-foreground'
                      }`}
                    >
                      {/* Active indicator — slim brand-gradient bar */}
                      {active && !isCollapsed && (
                        <span aria-hidden className="absolute left-0 top-1/2 -translate-y-1/2 h-4 w-[3px] rounded-full gradient-bg" />
                      )}
                      <span className="relative shrink-0">
                        <Icon className={`w-4 h-4 shrink-0 transition-colors ${active ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground'}`} />
                        {href === '/dashboard/requests' && requestsBadge > 0 && isCollapsed && (
                          <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-400" />
                        )}
                        {href === '/dashboard/chat' && isCollapsed && <ChatUnreadBadge variant="overlay" />}
                      </span>
                      <div className={`flex items-center overflow-hidden transition-[width,flex-grow,opacity] duration-200 ease-out-strong ${isCollapsed ? 'w-0 opacity-0' : 'flex-1 opacity-100'}`}>
                        <span className="flex-1 truncate whitespace-nowrap">{label}</span>
                        {href === '/dashboard/chat' && <ChatUnreadBadge variant="inline" />}
                        {href === '/dashboard/requests' && requestsBadge > 0 && (
                          <span className="ml-2 shrink-0 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/30 text-[10px] font-bold flex items-center justify-center">
                            {requestsBadge > 99 ? '99+' : requestsBadge}
                          </span>
                        )}
                      </div>
                    </Link>
                    {!isCollapsed && (
                      <FavoriteToggle
                        entityType="nav_page"
                        // href doubles as the entity id — each nav page must be
                        // individually identifiable or pinning one replaces another
                        entityId={href}
                        href={href}
                        label={label}
                        iconKey={iconKey}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100"
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )

          // Collapsed rail: every icon stays reachable — accordion only applies
          // to the expanded sidebar. Sections separate with a short divider.
          if (isCollapsed) {
            return (
              <div key={sIdx} className={sIdx > 0 ? 'mt-2' : ''}>
                {section.label && (
                  <div className="flex justify-center mb-2">
                    <div className="w-4 h-px bg-sidebar-border" />
                  </div>
                )}
                {itemsBlock}
              </div>
            )
          }

          // Unlabeled section (Dashboard) — always visible, no header.
          if (!section.label) return <div key={sIdx} className={sIdx > 0 ? 'mt-3' : ''}>{itemsBlock}</div>

          return (
            <div key={sIdx} className="mt-3">
              <button
                type="button"
                onClick={() => toggleSection(section.label!, open)}
                aria-expanded={open}
                className="w-full flex items-center justify-between px-3 py-1 rounded-md group/hdr select-none"
              >
                <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.09em] text-muted-foreground/50 group-hover/hdr:text-muted-foreground transition-colors whitespace-nowrap">
                  {section.label}
                  {/* Closed-state hints: a dot when the group holds the active page
                      (can only flash briefly — it auto-opens), amber when it holds
                      the Requests badge so pending work is never invisible. */}
                  {!open && sectionHasActive && <span className="w-1 h-1 rounded-full gradient-bg" />}
                  {!open && sectionHasBadge && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />}
                </span>
                <ChevronDown className={`w-3 h-3 text-muted-foreground/40 group-hover/hdr:text-muted-foreground transition-transform duration-200 ${open ? '' : '-rotate-90'}`} />
              </button>
              <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
                {/* inert removes the hidden links from tab order + screen readers
                    while collapsed — overflow-hidden alone only hides them visually. */}
                <div className="overflow-hidden min-h-0" inert={!open}>
                  {itemsBlock}
                </div>
              </div>
            </div>
          )
        })}
      </nav>
    </div>
  )
}

// ─────────────────────────────────────────────────────
// Employee Profile Sheet (slide-up from bottom nav)
// ─────────────────────────────────────────────────────
function EmployeeProfileSheet({ onClose, onChangePassword }: { onClose: () => void; onChangePassword: () => void }) {
  const { user } = usePermissions()
  // The sheet draws a grab handle, so it can be grabbed: drag or flick it down
  // to close, and tapping the backdrop slides it out the way it came in.
  const { sheetRef, backdropRef, sheetProps, dismiss } = useSheetDismiss(onClose)
  useScrollGuard(backdropRef)

  return (
    <>
      {/* Backdrop */}
      <div
        ref={backdropRef}
        className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm"
        onClick={dismiss}
        aria-hidden="true"
      />
      {/* Sheet — sits directly on top of the bottom nav bar.
          --bottom-nav-h rather than a literal: the old `bottom-[57px]` both
          understated the bar's real height and ignored the home-indicator
          inset entirely, so on a notched phone the sheet's lower edge slid
          underneath the very bar it is anchored to.

          The outer box is only a window: it ends at the nav bar's top edge and
          clips, so the sheet rises out of that edge and sinks back into it
          instead of sliding across the bar. It ignores pointer events so taps
          on the backdrop still land. The `after:` strip extends the sheet's
          own colour below it, so pulling the sheet up past its resting place
          stretches it rather than opening a gap above the bar. */}
      <div className="fixed inset-x-0 top-0 bottom-[var(--bottom-nav-h,0px)] z-50 overflow-hidden pointer-events-none">
      <div
        ref={sheetRef}
        {...sheetProps}
        className="absolute bottom-0 left-0 right-0 pointer-events-auto touch-none bg-sidebar border-t border-sidebar-border rounded-t-2xl shadow-2xl px-4 pt-4 pb-3 after:absolute after:inset-x-0 after:top-full after:h-24 after:bg-sidebar"
      >
        {/* Handle */}
        <div className="w-10 h-1 bg-border rounded-full mx-auto mb-4" />

        {/* Profile row */}
        <div className="flex items-center gap-3 px-1 mb-3">
          {user.cqid ? (
            <EmployeeAvatar
              avatarUrl={null}
              name={user.cqid}
              cqid={user.cqid}
              size={36}
              rounded="full"
              className="shrink-0"
            />
          ) : (
            <UserCircle className="w-9 h-9 text-muted-foreground shrink-0" />
          )}
          <div className="min-w-0">
            <div className="text-sm font-semibold text-foreground truncate">{user.cqid ?? 'Account'}</div>
            {user.designationName && (
              <span className="inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-secondary text-muted-foreground border border-border whitespace-nowrap mt-0.5">
                {user.designationName}
              </span>
            )}
          </div>
        </div>

        <div className="h-px bg-border mb-2" />

        <ProfileActions onChangePassword={() => { onClose(); onChangePassword() }} compact />
      </div>
      </div>
    </>
  )
}

// ─────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────
export default function Sidebar() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const drawerBackdropRef = useRef<HTMLDivElement>(null)
  useScrollGuard(drawerBackdropRef, mobileOpen)
  const [showPwdModal, setShowPwdModal] = useState(false)
  const [profileSheetOpen, setProfileSheetOpen] = useState(false)
  // Liquid glass on the mobile bottom nav: pages scroll under it and bend
  // along its top edge (Chromium; frosted only elsewhere).
  const bottomNavRef = useRef<HTMLDivElement>(null)
  useLiquidGlass(bottomNavRef, { bezel: 14, strength: 16 })
  const { user, can } = usePermissions()
  const [isPinned, setIsPinned] = useState(true)
  /** Chat wants the room: the rail collapses there unless it was pinned while in chat. */
  const [chatPinned, setChatPinned] = useState(false)
  const [isHovered, setIsHovered] = useState(false)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    const stored = localStorage.getItem('sidebar-pinned')
    if (stored !== null) {
      setIsPinned(stored === 'true')
    }
    setChatPinned(localStorage.getItem('sidebar-pinned-chat') === 'true')
    
    // Auto-collapse on tablet
    const checkWidth = () => {
      if (window.innerWidth >= 768 && window.innerWidth < 1024) {
        setIsPinned(false)
      }
    }
    window.addEventListener('resize', checkWidth)
    checkWidth()
    return () => window.removeEventListener('resize', checkWidth)
  }, [])

  const pathname = usePathname()
  // A sheet belongs to the page it was opened on. Arriving on another page by
  // any road (a tab below, a notification, the phone's Back button) closes the
  // drawer and the Me sheet, so neither is left standing over the new page.
  const [sheetPath, setSheetPath] = useState(pathname)
  if (sheetPath !== pathname) {
    setSheetPath(pathname)
    setMobileOpen(false)
    setProfileSheetOpen(false)
  }
  // The phone's Back button closes an open sheet before it leaves the page.
  useBackClose(mobileOpen, () => setMobileOpen(false))
  useBackClose(profileSheetOpen, () => setProfileSheetOpen(false))
  // On the chat page the conversation gets the width: the rail collapses on
  // its own (hover still reveals it). Pinning while in chat keeps it open
  // there, remembered separately from the preference for the rest of the app.
  const onChat = !!pathname?.startsWith('/dashboard/chat')
  const togglePin = () => {
    if (onChat) {
      const next = !chatPinned
      setChatPinned(next)
      localStorage.setItem('sidebar-pinned-chat', String(next))
      return
    }
    const next = !isPinned
    setIsPinned(next)
    localStorage.setItem('sidebar-pinned', String(next))
  }

  const { favorites } = useFavorites()
  const isCollapsed = !isPinned && !isHovered

  // Default to pinned state when rendering on server to avoid layout shift,
  // client will adjust immediately on mount.
  const effectivePinned = mounted ? (onChat ? chatPinned : isPinned) : true
  const effectiveCollapsed = !effectivePinned && !isHovered

  return (
    <>
      {/* Spacer for desktop layout so main content doesn't shift on hover when unpinned */}
      <div className={`hidden md:block shrink-0 relative transition-[width] duration-200 ease-out-strong ${effectivePinned ? 'w-60' : 'w-[72px]'}`}>
        {/* ── Desktop sidebar ── */}
        <aside
          data-app-rail
          onMouseEnter={() => !effectivePinned && setIsHovered(true)}
          onMouseLeave={() => !effectivePinned && setIsHovered(false)}
          className={`absolute left-0 top-0 h-dvh flex-col bg-sidebar border-r border-sidebar-border transition-[width] duration-200 ease-out-strong z-40 flex overflow-hidden ${effectiveCollapsed ? 'w-[72px]' : 'w-60'}`}
        >
          <SidebarContent isCollapsed={effectiveCollapsed} />
          
          <div className="p-3 border-t border-sidebar-border mt-auto">
            <button
              onClick={togglePin}
              title={effectivePinned ? 'Collapse sidebar' : 'Pin sidebar'}
              className="flex w-full items-center gap-3 px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent rounded-lg transition-colors"
            >
              {effectivePinned ? <ChevronLeft className="w-4 h-4 shrink-0" /> : <ChevronRight className="w-4 h-4 shrink-0" />}
              <span className={`truncate whitespace-nowrap transition-[width,opacity] duration-200 ease-out-strong ${effectiveCollapsed ? 'opacity-0 w-0' : 'opacity-100'}`}>
                {effectivePinned ? 'Collapse' : 'Pin sidebar'}
              </span>
            </button>
          </div>
        </aside>
      </div>

      {/* ── Mobile: backdrop (drawer) ── */}
      {mobileOpen && (
        <div
          ref={drawerBackdropRef}
          className="md:hidden fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* ── Mobile: slide-out drawer ──
          Was admin-only, alongside a three-item bottom bar for everyone else.
          That assumed an employee only ever needs Home, Tasks and Activity —
          true when employees were designers, and false now: a Task Manager
          holds Invoices, Cash Book, Statements, Follow-ups, Clients, Requests
          and Approvals on desktop and could reach none of them on a phone.

          The drawer already renders exactly what the person is allowed to see
          (SidebarContent filters through isNavItemVisible), so it needed no
          new nav logic — only for the gate to come off. Admins open it from
          the hamburger; employees open it from the More tab below, since the
          employee header reserves no room at top-left for one. */}
      {(
        <aside
          /* h-dvh, not h-full. A `fixed` element's `height: 100%` resolves
             against the initial containing block — the LARGE viewport, as if
             the browser's toolbars were hidden. With them showing (Safari on
             iPhone and iPad, and the in-app WebView) the drawer's bottom sits
             below the visible area, taking the end of its scroller with it.
             The desktop rail above already uses h-dvh; this had been left
             behind. */
          className={`md:hidden fixed top-0 left-0 z-50 h-dvh w-72 bg-sidebar border-r border-sidebar-border shadow-2xl flex flex-col
            transition-transform duration-300 ease-in-out
            ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}
        >
          <button
            onClick={() => setMobileOpen(false)}
            aria-label="Close menu"
            className="absolute top-4 right-4 w-7 h-7 flex items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-accent transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
          <SidebarContent onNavClick={() => setMobileOpen(false)} isCollapsed={false} />
        </aside>
      )}

      {/* ── Mobile: Bottom Nav Bar ──
          Admins used to get only a top-left hamburger and no shortcuts at all,
          which on a phone meant every destination was two taps behind a menu.
          The bar is the same for everyone now — the shortcuts differ, because
          they come from each person's own Favorites — and it replaces the
          hamburger rather than sitting beside it: More opens the same drawer,
          from where a thumb already is. */}
      {(
        <div ref={bottomNavRef} data-mobile-bottom-nav className="md:hidden fixed bottom-0 left-0 w-full z-50 liquid-glass liquid-glass-bar-bottom pb-safe pt-1 px-2 flex items-center justify-around">
          {/* Home is fixed; the shortcuts beside it are the person's own first
              Favorites, which they already curate from ⌘K or the star and which
              only ever contain pages their permissions allow. Someone with no
              favourites keeps the original Tasks/Activity pair, so nothing
              regresses for anyone who has never used the feature.

              Two, not three: at 375px a sixth tab leaves ~62px each, and
              favourite labels ("Contributions", "Social Calendar") truncate to
              nonsense at that width. */}
          {[
            // Home really is fixed now. The bar used to take the first THREE
            // favourites instead, so anyone who had pinned a page lost Home.
            { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
            ...(favorites.length
              ? favorites
                  .filter((f: FavoriteEntry) => f.href !== '/dashboard')
                  .map((f: FavoriteEntry) => ({
                    href: f.href,
                    label: f.label,
                    icon: resolveFavoriteIcon(f.iconKey),
                  }))
              // Never favourited anything: the original pair, so the bar is
              // still useful on day one. Named for the page it opens — this
              // one used to say "Activity" and open Contributions.
              : [
                  { href: '/dashboard/tasks',         label: 'Tasks',         icon: CheckSquare },
                  { href: '/dashboard/contributions', label: 'Contributions', icon: TrendingUp },
                ]),
          ]
          // Only pages this person can open — a business-unit team member
          // (lib/units/access) must not be offered Home or a stale favourite.
          .filter(item => canOpenHref(item.href, can, user.isAdmin, (user.unitRoutesOnly ?? false))).slice(0, 3).map(item => {
            // Dashboard root: exact match only so Tasks/Contributions don't highlight it
            const active = item.href === '/dashboard'
              ? pathname === '/dashboard'
              : pathname.startsWith(item.href)
            const Icon = item.icon
            return (
              <Link key={item.href} href={item.href} className="flex flex-col items-center justify-center py-2 px-1 w-1/5">
                <div className={`relative w-10 h-8 flex items-center justify-center rounded-full transition-colors ${active ? 'bg-primary/20 text-primary' : 'text-muted-foreground'}`}>
                  <Icon className="w-5 h-5" />
                  {item.href === '/dashboard/chat' && <ChatUnreadBadge variant="overlay" />}
                </div>
                <span
                  title={item.label}
                  className={`text-[10px] mt-1 font-medium transition-colors max-w-full truncate ${active ? 'text-foreground' : 'text-muted-foreground'}`}
                >
                  {item.label}
                </span>
              </Link>
            )
          })}

          {/* Everything else they can reach. The three tabs above are the
              daily destinations; this is the rest of what their permissions
              allow, which used to be unreachable on a phone entirely. */}
          <button
            // Toggles, like every other tab in this bar: the drawer sits above
            // its own backdrop, so tapping More again is the natural way to
            // dismiss it and reaching for the backdrop's edge is not.
            onClick={() => { setProfileSheetOpen(false); setMobileOpen(o => !o) }}
            aria-label={mobileOpen ? 'Close menu' : 'More sections'}
            aria-expanded={mobileOpen}
            className="flex flex-col items-center justify-center py-2 px-1 w-1/5"
          >
            <div className={`w-10 h-8 flex items-center justify-center rounded-full transition-colors ${mobileOpen ? 'bg-primary/20 text-primary' : 'text-muted-foreground'}`}>
              <Menu className="w-5 h-5" />
            </div>
            <span className={`text-[10px] mt-1 font-medium transition-colors ${mobileOpen ? 'text-foreground' : 'text-muted-foreground'}`}>More</span>
          </button>

          {/* Profile tab */}
          <button
            onClick={() => setProfileSheetOpen(o => !o)}
            className="flex flex-col items-center justify-center py-2 px-1 w-1/5"
          >
            <div className={`w-10 h-8 flex items-center justify-center rounded-full transition-colors ${profileSheetOpen ? 'bg-primary/20 text-primary' : 'text-muted-foreground'}`}>
              <UserCircle className="w-5 h-5" />
            </div>
            <span className={`text-[10px] mt-1 font-medium transition-colors ${profileSheetOpen ? 'text-foreground' : 'text-muted-foreground'}`}>
              Me
            </span>
          </button>
        </div>
      )}

      {/* ── Profile sheet (the Me tab) ── */}
      {profileSheetOpen && (
        <EmployeeProfileSheet
          onClose={() => setProfileSheetOpen(false)}
          onChangePassword={() => setShowPwdModal(true)}
        />
      )}

      {/* Change password modal (employee path) */}
      {showPwdModal && <ChangePasswordModal onClose={() => setShowPwdModal(false)} />}
    </>
  )
}
