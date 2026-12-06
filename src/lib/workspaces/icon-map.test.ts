/**
 * A workspace icon that is in the catalogue but not in the map does not
 * error — it silently draws LayoutGrid, and the picker shows the same square
 * twice. Pinned here so adding to one list without the other fails.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { LayoutGrid } from 'lucide-react'
import { WORKSPACE_ICONS } from './catalogue'
import { WORKSPACE_ICON_MAP, workspaceIcon } from './icon-map'

describe('workspace icon map', () => {
  it.each([...WORKSPACE_ICONS])('%s is registered', (name) => {
    expect(Object.keys(WORKSPACE_ICON_MAP), `${name} is missing from WORKSPACE_ICON_MAP`).toContain(name)
    expect(workspaceIcon(name)).toBe(WORKSPACE_ICON_MAP[name])
  })

  it('only LayoutGrid itself resolves to the fallback', () => {
    const fallen = WORKSPACE_ICONS.filter(name => name !== 'LayoutGrid' && workspaceIcon(name) === LayoutGrid)
    expect(fallen).toEqual([])
  })

  it('registers nothing the catalogue does not offer', () => {
    expect(Object.keys(WORKSPACE_ICON_MAP).sort()).toEqual([...WORKSPACE_ICONS].sort())
  })

  it('falls back to LayoutGrid for an unknown or missing name', () => {
    expect(workspaceIcon('NoSuchIcon')).toBe(LayoutGrid)
    expect(workspaceIcon('constructor')).toBe(LayoutGrid)
    expect(workspaceIcon('')).toBe(LayoutGrid)
    expect(workspaceIcon(null)).toBe(LayoutGrid)
  })
})

describe('the two places that draw a workspace icon use the map', () => {
  const files = [
    'src/components/layout/workspace-switcher.tsx',
    'src/app/(dashboard)/dashboard/settings/workspaces/workspaces-client.tsx',
  ]

  it.each(files)('%s does not import the whole icon set', (file) => {
    const source = readFileSync(join(process.cwd(), file), 'utf8')
    // The original cost, in one line: a namespace indexed by a runtime string
    // cannot be tree-shaken, so every lucide icon shipped with the sidebar.
    expect(source).not.toMatch(/import\s+\*\s+as\s+\w+\s+from\s+['"]lucide-react['"]/)
    expect(source).toContain('workspaceIcon(')
  })
})
