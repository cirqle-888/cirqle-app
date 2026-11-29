/**
 * Every dropdown in the app opens the same list: the standard panel of
 * components/ui/select.tsx (also behind AppSelect), never the operating
 * system's menu. A plain <select> in a page would bring that menu back, so
 * this fails on one. Use <Select> (same props) instead.
 */
import { readdirSync, readFileSync } from 'fs'
import { join, sep } from 'path'
import { expect, it } from 'vitest'

const ROOT = process.cwd()
/** The one native select allowed: the hidden one that carries a form's name and required check. */
const ALLOWED = new Set(['src/components/ui/select.tsx'])

/** Every .tsx file under src, as a path from the repo root. */
function pages(): string[] {
  return (readdirSync(join(ROOT, 'src'), { recursive: true }) as string[])
    .map(rel => `src/${rel.split(sep).join('/')}`)
    .filter(rel => rel.endsWith('.tsx') && !rel.endsWith('.test.tsx'))
}

it('no page uses a native <select>: every dropdown is the standard one', () => {
  const offenders: string[] = []
  for (const file of pages()) {
    if (ALLOWED.has(file)) continue
    const code = readFileSync(join(ROOT, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    const at = code.search(/<select[\s>]/)
    if (at >= 0) offenders.push(`${file}:${code.slice(0, at).split('\n').length}`)
  }
  expect(offenders, 'Use <Select> from @/components/ui/select (same props as <select>):\n  ' + offenders.join('\n  ')).toEqual([])
})
