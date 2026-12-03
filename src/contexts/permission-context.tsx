'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { PermKey } from '@/lib/permissions/keys'
// TEMPORARY — remove with the bypass. See src/lib/permissions/dev-bypass.ts
import { isDevPermissionBypassActive } from '@/lib/permissions/dev-bypass'
import { setBrowserPreview } from '@/lib/supabase/preview-fetch'
import { nameFor, setVisibleNames } from '@/lib/utils/employee-display'

export interface PermissionUser {
  employeeId: string
  authId: string
  cqid: string
  // No `name` — real names never reach the browser. See CurrentUser.
  email: string
  designationId: string | null
  designationName: string | null
  isAdmin: boolean
  permissions: string[]
  dateOfBirth: string | null
  /** The chat picture, for the header avatar. */
  avatarUrl?: string | null
  /** True while an admin is browsing as this employee (read-only preview).
   *  The provider also tells the browser's database client, which then refuses
   *  writes. */
  isViewAs?: boolean
  /** A business-unit team member: only the unit-team pages are offered; 'staff' = the shorter staff list (lib/units/access). */
  unitRoutesOnly?: boolean | 'staff'
}

interface PermissionContextValue {
  user: PermissionUser
  can: (key: PermKey | string) => boolean
  /** Always false. There is no app-wide reveal; kept so older call sites
   *  type-check. Names appear only per the admin's mapping — see nameOf. */
  revealNames: boolean
  setRevealNames: (v: boolean) => void
  /** What to call a person: their name if the admin let this viewer see it
   *  (Settings → Name visibility), otherwise the CQID. */
  nameOf: (cqid: string | null | undefined) => string
  /** The CQIDs whose names this viewer may see. */
  visibleNames: Readonly<Record<string, string>>
  /** Workspace-level logo for light mode (from company_settings.logo_url). null = no logo configured; render the default brand mark. */
  logoUrl: string | null
  /** Workspace-level logo for dark mode (from company_settings.logo_url_dark).
   *  Falls back to logoUrl when not set so light-only workspaces still work in dark mode. */
  logoUrlDark: string | null
  /** Workspace icon / favicon (from company_settings.favicon_url) — used for the
   *  collapsed sidebar rail where the full wordmark logo doesn't fit. null = none. */
  faviconUrl: string | null
}

const EMPTY_NAMES: Readonly<Record<string, string>> = {}
const Ctx = createContext<PermissionContextValue | null>(null)

export function PermissionProvider(
  { user, logoUrl = null, logoUrlDark = null, faviconUrl = null, visibleNames = EMPTY_NAMES, children }: {
    user: PermissionUser
    logoUrl?: string | null
    logoUrlDark?: string | null
    faviconUrl?: string | null
    /** Names this viewer may see, by CQID (lib/names/visible-names, server). */
    visibleNames?: Readonly<Record<string, string>>
    children: ReactNode
  },
) {
  // The browser's database client refuses writes during a preview. Set while
  // rendering, so it is in place before anything below can act.
  setBrowserPreview(!!user.isViewAs)
  // Likewise the names: registered before any child calls displayEmployee().
  setVisibleNames(visibleNames)

  const perms = useMemo(() => new Set(user.permissions), [user.permissions])

  // Stable value reference — without useMemo every consumer re-renders on every Provider tick.
  const value = useMemo<PermissionContextValue>(() => ({
    user,
    // TEMPORARY dev bypass (dead code in production builds) — see
    // src/lib/permissions/dev-bypass.ts. Keeps the client's `can()` in step
    // with the server guards so the UI doesn't hide what the server allows.
    //
    // Skipped while previewing another account, mirroring hasPermission on the
    // server. Without this the sidebar showed every page during a preview in
    // development — including Requests, which the previewed designer cannot
    // open — making the preview confidently wrong about the one thing it is for.
    can: (key) =>
      user.isAdmin || (!user.isViewAs && isDevPermissionBypassActive())
        ? true
        : perms.has(key),
    revealNames: false,
    setRevealNames: () => {},
    nameOf: nameFor,
    visibleNames,
    logoUrl,
    // Dark logo falls back to light logo so workspaces with one logo still look right in both modes.
    logoUrlDark: logoUrlDark || logoUrl,
    faviconUrl,
  }), [user, perms, logoUrl, logoUrlDark, faviconUrl, visibleNames])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function usePermissions(): PermissionContextValue {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('usePermissions must be used inside <PermissionProvider>')
  return ctx
}
