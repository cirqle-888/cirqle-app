/**
 * Workspace icon name → component.
 *
 * A workspace stores its icon as a plain string (one of WORKSPACE_ICONS in
 * ./catalogue). Both places that draw it used to do
 * `import * as Icons from 'lucide-react'` and index that by the string — and
 * a namespace indexed at runtime cannot be tree-shaken, so the WHOLE icon set
 * (well over a thousand components) shipped in the dashboard shell, on every
 * page, to draw one of eighteen.
 *
 * REGISTER EVERY ICON THE CATALOGUE LISTS. A name that is not here falls back
 * to LayoutGrid; icon-map.test.ts fails when the two drift apart.
 */
import {
  LayoutGrid, Users2, Wallet, Megaphone, Briefcase, Building2,
  Headphones, Palette, Truck, Factory, ShieldCheck, BarChart3,
  CheckSquare, FileText, Handshake, Boxes, Wrench, Home,
  type LucideIcon,
} from 'lucide-react'

export const WORKSPACE_ICON_MAP: Record<string, LucideIcon> = {
  LayoutGrid, Users2, Wallet, Megaphone, Briefcase, Building2,
  Headphones, Palette, Truck, Factory, ShieldCheck, BarChart3,
  CheckSquare, FileText, Handshake, Boxes, Wrench, Home,
}

/** The icon for a stored workspace icon name; LayoutGrid for an unknown one. */
export function workspaceIcon(name: string | null | undefined): LucideIcon {
  // Own keys only: a stored name like "constructor" must not resolve to
  // something inherited from Object.prototype.
  return name && Object.prototype.hasOwnProperty.call(WORKSPACE_ICON_MAP, name)
    ? WORKSPACE_ICON_MAP[name]
    : LayoutGrid
}
