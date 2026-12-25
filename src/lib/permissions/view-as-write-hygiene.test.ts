/**
 * CI guard: "view as" is read-only, and a check written by hand can forget it.
 *
 * The shared write guards refuse a preview. An action that checks sign-in by
 * hand (loadCurrentUser + hasPermission) gets no refusal unless it adds one, and
 * nothing about it looks wrong when it does not: chat messages, approvals and
 * recruitment changes all went through during a preview, under the previewed
 * person's name.
 *
 * So this reads every function a signed-in browser can call ('use server'
 * exports and route handlers), follows its calls through src/, and fails when a
 * write can be reached before the preview has been refused. Earlier in the same
 * block (or an enclosing one) there must be one of:
 *   - a shared write guard (SHARED_GUARDS);
 *   - `if (….isViewAs) return/throw …`, alone or as one side of `||`;
 *   - a gate: a function that refuses in one of these ways and writes nothing,
 *     such as a local requireEdit();
 *   - the check of a guarded action: `const r = await a(); if (!r.ok) return …`
 * or the write must sit inside `if (!….isViewAs) { … }`.
 *
 * It cannot see whether a guard's answer is obeyed. view-as-staff-writes.test.ts
 * runs the actions themselves for that.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import path from 'path'
import ts from 'typescript'

/** They refuse a preview. The scan trusts them and does not look inside. */
const SHARED_GUARDS = new Set([
  'src/lib/permissions/check.ts#requirePermission',
  'src/lib/permissions/check.ts#requireAnyPermission',
  'src/lib/permissions/check.ts#requireAdmin',
  'src/lib/permissions/signed-in.ts#requireSignedIn',
])

/** Reached without a staff session, so there is no preview to refuse. */
const NO_STAFF_SESSION: [prefix: string, how: string][] = [
  ['src/app/intake/', 'public client request link'],
  ['src/app/feed/', 'public feed approval link'],
  ['src/app/preview/', 'public design preview link'],
  ['src/app/portal/', 'public client portal link'],
  ['src/app/start/', 'public client hub link'],
  ['src/app/careers/', 'public job application form'],
  ['src/app/(auth)/register/', 'public registration link'],
  ['src/app/api/cron/', 'Vercel cron, CRON_SECRET'],
  ['src/app/api/webhooks/', 'provider webhooks, signed'],
  ['src/app/api/figma/', 'Figma plugin, bearer secret'],
  ['src/app/api/mcp/', 'AI apps, bearer token'],
  ['src/app/api/shortcut/', 'iOS Shortcuts, bearer token'],
  ['src/app/api/chat/push-fetch/', 'Android background fetch, signed one-chat link'],
  ['src/app/api/ad-library/', 'Ad Saver extension, per-person connect key'],
]

/** May write during a preview: the write is not made as the previewed person. */
const ALLOWED_DURING_PREVIEW: Record<string, string> = {
  'src/lib/auth/temp-password-actions.ts#finishTemporaryPassword':
    'changes only the real signed-in account, never the previewed one',
  'src/app/api/login/activity/route.ts#POST':
    'records the real account signing in',
  'src/app/api/social/report/route.ts#GET':
    'caches figures fetched from Meta; changes nobody’s data',
  'src/app/(dashboard)/dashboard/chat/actions.ts#getMessages':
    'keeps a small copy of a picture already in the chat; changes nobody’s data',
  'src/app/(dashboard)/dashboard/chat/actions.ts#getThread':
    'keeps a small copy of a picture already in the chat; changes nobody’s data',
  'src/app/(dashboard)/dashboard/chat/actions.ts#getMessage':
    'keeps a small copy of a picture already in the chat; changes nobody’s data',
  'src/app/(dashboard)/dashboard/chat/actions.ts#getMessagesByPushLink':
    'no session at all (signed one-chat link); keeps a small copy of a picture already in the chat',
  'src/app/(dashboard)/dashboard/chat/actions.ts#getChangesSince':
    'keeps a small copy of a picture already in the chat; changes nobody’s data',
  'src/app/(dashboard)/dashboard/chat/actions.ts#getChatFeed':
    'keeps a small copy of a picture already in the chat; changes nobody’s data',
  'src/app/api/chat/messages/route.ts#GET':
    'keeps a small copy of a picture already in the chat; changes nobody’s data',
  'src/app/api/native/v1/[op]/route.ts#GET':
    'the phone app reading a chat: keeps a small copy of a picture already in the chat; changes nobody’s data',
  'src/app/(dashboard)/dashboard/chat/social-publish-actions.ts#openPublishSheet':
    'reads the Schedule sheet only; the publish repo it builds is never asked to write on this path',
  'src/app/(dashboard)/dashboard/chat/social-publish-actions.ts#publishStatusForMessages':
    'reads bubble status only; the publish repo it builds is never asked to write on this path',
}

/** Database functions that only read, so calling one is not a write. */
const READ_ONLY_RPCS = new Set(['chat_feed', 'chat_sidebar_summary', 'my_unit_route_level', 'my_unit_route_lock'])

const TABLE_WRITES = new Set(['insert', 'update', 'upsert', 'delete'])
const STORAGE_WRITES = new Set(['upload', 'remove', 'move', 'copy', 'createSignedUploadUrl', 'uploadToSignedUrl', 'createBucket', 'deleteBucket', 'emptyBucket'])
const AUTH_WRITES = new Set(['createUser', 'updateUserById', 'deleteUser', 'inviteUserByEmail', 'generateLink', 'updateUser', 'signUp', 'resetPasswordForEmail'])
const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']

// ── Reading the source ───────────────────────────────────────────────────────

type Sources = Map<string, string>
interface Module {
  sf: ts.SourceFile
  useServer: boolean
  functions: Map<string, ts.FunctionLikeDeclaration>
  imports: Map<string, { from: string; name: string }>
  namespaces: Map<string, string>
  exports: Map<string, string>
  reexports: { exported: string; local: string; from: string }[]
  stars: string[]
}
/** A write, or a call to another function in src/. */
interface Site { node: ts.Node; write?: string; call?: string }
interface Fn { name: string; file: string; node: ts.FunctionLikeDeclaration; sites: Site[]; targets: Map<ts.Node, string> }

function functionIn(node: ts.Expression | undefined): ts.FunctionLikeDeclaration | null {
  if (!node) return null
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node
  // export const loadCurrentUser = cache(async () => …)
  if (ts.isCallExpression(node)) {
    for (const argument of node.arguments) {
      const found = functionIn(argument)
      if (found) return found
    }
  }
  return null
}

function reader(sources: Sources) {
  const modules = new Map<string, Module>()

  const resolvePath = (spec: string, from: string): string | null => {
    const base = spec.startsWith('@/') ? `src/${spec.slice(2)}`
      : spec.startsWith('.') ? path.posix.join(path.posix.dirname(from), spec) : null
    if (!base) return null
    return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(f => sources.has(f)) ?? null
  }

  const load = (file: string): Module => {
    const cached = modules.get(file)
    if (cached) return cached
    const sf = ts.createSourceFile(file, sources.get(file)!, ts.ScriptTarget.Latest, true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const first = sf.statements[0]
    const mod: Module = {
      sf,
      useServer: !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use server',
      functions: new Map(), imports: new Map(), namespaces: new Map(), exports: new Map(), reexports: [], stars: [],
    }
    const exported = (node: ts.HasModifiers) => !!ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
        const from = resolvePath(st.moduleSpecifier.text, file)
        if (!from || st.importClause?.isTypeOnly) continue
        if (st.importClause?.name) mod.imports.set(st.importClause.name.text, { from, name: 'default' })
        const bindings = st.importClause?.namedBindings
        if (bindings && ts.isNamespaceImport(bindings)) mod.namespaces.set(bindings.name.text, from)
        if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) if (!el.isTypeOnly) mod.imports.set(el.name.text, { from, name: (el.propertyName ?? el.name).text })
        }
      } else if (ts.isFunctionDeclaration(st)) {
        const isDefault = !!ts.getModifiers(st)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)
        const name = st.name?.text ?? 'default'
        mod.functions.set(name, st)
        if (exported(st)) mod.exports.set(isDefault ? 'default' : name, name)
      } else if (ts.isVariableStatement(st)) {
        for (const declaration of st.declarationList.declarations) {
          const fn = functionIn(declaration.initializer)
          if (!fn || !ts.isIdentifier(declaration.name)) continue
          mod.functions.set(declaration.name.text, fn)
          if (exported(st)) mod.exports.set(declaration.name.text, declaration.name.text)
        }
      } else if (ts.isExportDeclaration(st) && !st.isTypeOnly) {
        const from = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? resolvePath(st.moduleSpecifier.text, file) : null
        if (st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) {
            if (el.isTypeOnly) continue
            const local = (el.propertyName ?? el.name).text
            if (from) mod.reexports.push({ exported: el.name.text, local, from })
            else mod.exports.set(el.name.text, local)
          }
        } else if (from && !st.exportClause) mod.stars.push(from)
      }
    }
    modules.set(file, mod)
    return mod
  }

  /** The function an exported name points to, as "file#name". */
  const resolveExport = (file: string, name: string, seen = new Set<string>()): string | null => {
    if (seen.has(`${file}#${name}`)) return null
    seen.add(`${file}#${name}`)
    const mod = load(file)
    const local = mod.exports.get(name)
    if (local) return resolveLocal(file, local, seen)
    const re = mod.reexports.find(r => r.exported === name)
    if (re) return resolveExport(re.from, re.local, seen)
    for (const from of mod.stars) {
      const found = resolveExport(from, name, seen)
      if (found) return found
    }
    return null
  }
  const resolveLocal = (file: string, name: string, seen = new Set<string>()): string | null => {
    const mod = load(file)
    if (mod.functions.has(name)) return `${file}#${name}`
    const imported = mod.imports.get(name)
    return imported ? resolveExport(imported.from, imported.name, seen) : null
  }

  return { load, resolvePath, resolveExport, resolveLocal }
}

/** True when the receiver of a call is a table query: `db.from('x')…`. */
function tableOf(node: ts.Expression): string | null {
  let e: ts.Expression = node
  for (;;) {
    if (ts.isCallExpression(e)) {
      const callee = e.expression
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'from' && !/^(Array|Buffer|Object)$/.test(callee.expression.getText())) {
        return e.arguments[0]?.getText() ?? '?'
      }
      e = callee
    } else if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isParenthesizedExpression(e)
      || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isAwaitExpression(e)) {
      e = e.expression
    } else return null
  }
}

function rootName(node: ts.Expression): string | null {
  let e: ts.Node = node
  while (!ts.isIdentifier(e)) {
    const inner = (e as { expression?: ts.Node }).expression
    if (!inner) return null
    e = inner
  }
  return e.text
}

function writeIn(call: ts.CallExpression, builders: Map<string, string>): string | null {
  if (!ts.isPropertyAccessExpression(call.expression)) return null
  const method = call.expression.name.text
  const receiver = call.expression.expression
  const text = receiver.getText()
  if (STORAGE_WRITES.has(method) && /\.storage\b|bucket/i.test(text)) return `storage.${method}`
  if (TABLE_WRITES.has(method)) {
    if (/\.storage\b/.test(text)) return `storage.${method}`
    const table = tableOf(receiver) ?? builders.get(rootName(receiver) ?? '')
    if (table) return `${method} ${table}`
    return method === 'insert' || method === 'upsert' ? `${method} (table not seen)` : null
  }
  if (method === 'rpc') {
    const [first] = call.arguments
    const name = first && ts.isStringLiteral(first) ? first.text : first?.getText() ?? '?'
    return READ_ONLY_RPCS.has(name) ? null : `rpc ${name}`
  }
  if (AUTH_WRITES.has(method) && /\.auth(\.admin)?$/.test(text)) return `auth.${method}`
  return null
}

function readFunction(read: ReturnType<typeof reader>, key: string): Fn {
  const [file, name] = key.split('#')
  const mod = read.load(file)
  const node = mod.functions.get(name)!
  const sites: Site[] = []
  const targets = new Map<ts.Node, string>()
  const builders = new Map<string, string>()
  const dynamic = new Map<string, string>()

  const refer = (at: ts.Node, target: string | null) => {
    if (!target || target === key) return
    targets.set(at, target)
    sites.push({ node: at, call: target })
  }

  const visit = (n: ts.Node) => {
    if (ts.isTypeNode(n)) return
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const value = ts.isAwaitExpression(n.initializer) ? n.initializer.expression : n.initializer
      if (ts.isCallExpression(value) && value.expression.kind === ts.SyntaxKind.ImportKeyword) {
        // const { a } = await import('…')
        const [spec] = value.arguments
        const from = ts.isStringLiteral(spec) ? read.resolvePath(spec.text, file) : null
        if (from && ts.isObjectBindingPattern(n.name)) {
          for (const el of n.name.elements) {
            const target = read.resolveExport(from, (el.propertyName ?? el.name).getText())
            if (target) dynamic.set(el.name.getText(), target)
          }
        }
      } else if (ts.isIdentifier(n.name)) {
        const table = tableOf(n.initializer)
        if (table) builders.set(n.name.text, table)
      }
    }
    if (ts.isCallExpression(n)) {
      const write = writeIn(n, builders)
      if (write) sites.push({ node: n, write })
      // ns.fn() through `import * as ns`
      if (ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)) {
        const from = mod.namespaces.get(n.expression.expression.text)
        if (from) refer(n.expression, read.resolveExport(from, n.expression.name.text))
      }
    }
    if (ts.isIdentifier(n)) {
      const p = n.parent
      const isName = (ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isParameter(p)
        || ts.isPropertyAssignment(p) || ts.isBindingElement(p) || ts.isPropertyAccessExpression(p)) && p.name === n
      // A function handed on, as in after(deliver), counts as calling it.
      if (!isName) refer(n, dynamic.get(n.text) ?? read.resolveLocal(file, n.text))
    }
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(node, visit)
  return { name, file, node, sites, targets }
}

// ── The rule ─────────────────────────────────────────────────────────────────

const unwrap = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e)
function operands(e: ts.Expression, operator: ts.SyntaxKind): ts.Expression[] {
  const x = unwrap(e)
  return ts.isBinaryExpression(x) && x.operatorToken.kind === operator
    ? [...operands(x.left, operator), ...operands(x.right, operator)] : [x]
}
const isViewAsRead = (e: ts.Expression) => ts.isPropertyAccessExpression(e) && e.name.text === 'isViewAs'
/** True whenever there is a preview (and perhaps at other times too). */
const trueInPreview = (e: ts.Expression) => operands(e, ts.SyntaxKind.BarBarToken).some(isViewAsRead)
/** Can only be true outside a preview. */
const onlyOutsidePreview = (e: ts.Expression) => operands(e, ts.SyntaxKind.AmpersandAmpersandToken)
  .some(o => ts.isPrefixUnaryExpression(o) && o.operator === ts.SyntaxKind.ExclamationToken && isViewAsRead(unwrap(o.operand)))

function leaves(st: ts.Statement): boolean {
  if (ts.isBlock(st)) return st.statements.some(leaves)
  if (ts.isReturnStatement(st) || ts.isThrowStatement(st)) return true
  return ts.isExpressionStatement(st) && ts.isCallExpression(st.expression) && st.expression.expression.getText() === 'redirect'
}

/** Every function a staff browser can call that can write, with the first write nothing refuses. */
function scan(sources: Sources) {
  const read = reader(sources)

  const entries: { key: string; file: string; target: string }[] = []
  for (const [file, text] of sources) {
    const isRoute = /^src\/app\/(.*\/)?route\.ts$/.test(file)
    if (!isRoute && !/^\s*(\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*['"]use server['"]/.test(text)) continue
    const mod = read.load(file)
    const names = isRoute ? HTTP_METHODS
      : mod.useServer ? [...mod.exports.keys(), ...mod.reexports.map(r => r.exported)] : []
    for (const name of names) {
      const target = read.resolveExport(file, name)
      if (target) entries.push({ key: `${file}#${name}`, file, target })
    }
  }

  // Everything those functions can call.
  const fns = new Map<string, Fn>()
  const queue = entries.map(e => e.target)
  while (queue.length) {
    const key = queue.pop()!
    if (fns.has(key) || SHARED_GUARDS.has(key)) continue
    const fn = readFunction(read, key)
    fns.set(key, fn)
    for (const site of fn.sites) if (site.call) queue.push(site.call)
  }

  /** Repeats `add` over every function until nothing new is learnt. */
  const settle = (add: (key: string, fn: Fn) => boolean) => {
    let changed = true
    while (changed) {
      changed = false
      for (const [key, fn] of fns) if (add(key, fn)) changed = true
    }
  }

  const writes = new Set<string>()
  settle((key, fn) => {
    if (writes.has(key) || !fn.sites.some(s => s.write || (s.call && writes.has(s.call)))) return false
    writes.add(key)
    return true
  })

  const gates = new Set<string>()
  const leaks = new Map<string, string>()

  /** A call that is certain to run (not tucked in a branch or a callback) to a guard or gate. */
  const callsGate = (node: ts.Node, fn: Fn): boolean => {
    if (ts.isFunctionLike(node)) return false
    if (ts.isConditionalExpression(node)) {
      return callsGate(node.condition, fn) || (callsGate(node.whenTrue, fn) && callsGate(node.whenFalse, fn))
    }
    if (ts.isBinaryExpression(node)) {
      const lazy = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]
      if (lazy.includes(node.operatorToken.kind)) return callsGate(node.left, fn)
    }
    if (ts.isCallExpression(node)) {
      const target = fn.targets.get(node.expression)
      if (target && (SHARED_GUARDS.has(target) || gates.has(target))) return true
    }
    return ts.forEachChild(node, child => callsGate(child, fn) || undefined) ?? false
  }

  /** `const r = await guardedAction(); if (!r.ok) return …` */
  const checksGuardedAction = (st: ts.IfStatement, before: readonly ts.Statement[], fn: Fn): boolean => {
    if (!leaves(st.thenStatement)) return false
    return operands(st.expression, ts.SyntaxKind.BarBarToken).some(o => {
      if (!ts.isPrefixUnaryExpression(o) || !ts.isPropertyAccessExpression(o.operand) || o.operand.name.text !== 'ok') return false
      const result = o.operand.expression.getText()
      return before.some(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => {
        const value = d.initializer && ts.isAwaitExpression(d.initializer) ? d.initializer.expression : d.initializer
        if (d.name.getText() !== result || !value || !ts.isCallExpression(value)) return false
        const target = fn.targets.get(value.expression)
        return !!target && fns.has(target) && !leaks.has(target) && refusesAtTop(fns.get(target)!)
      }))
    })
  }

  const refuses = (st: ts.Statement, before: readonly ts.Statement[], fn: Fn): boolean => {
    if (ts.isIfStatement(st)) {
      return (trueInPreview(st.expression) && leaves(st.thenStatement))
        || checksGuardedAction(st, before, fn) || callsGate(st.expression, fn)
    }
    return (ts.isVariableStatement(st) || ts.isExpressionStatement(st) || ts.isReturnStatement(st)) && callsGate(st, fn)
  }

  /** The function refuses a preview on its main path, not only in some branch. */
  const refusesAtTop = (fn: Fn): boolean => {
    const body = fn.node.body
    if (!body || !ts.isBlock(body)) return !!body && callsGate(body, fn)
    const blocks = [body.statements, ...body.statements.filter(ts.isTryStatement).map(t => t.tryBlock.statements)]
    return blocks.some(list => list.some((st, i) => refuses(st, list.slice(0, i), fn)))
  }

  const covered = (node: ts.Node, fn: Fn): boolean => {
    for (let child = node; child !== fn.node; child = child.parent) {
      const parent = child.parent
      if (ts.isIfStatement(parent)) {
        if (child === parent.thenStatement && onlyOutsidePreview(parent.expression)) return true
        if (child === parent.elseStatement && trueInPreview(parent.expression)) return true
      }
      if (ts.isBlock(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
        const list = parent.statements
        const at = list.indexOf(child as ts.Statement)
        for (let i = 0; i < at; i++) if (refuses(list[i], list.slice(0, i), fn)) return true
      }
    }
    return false
  }

  settle((key, fn) => {
    if (gates.has(key) || writes.has(key) || !refusesAtTop(fn)) return false
    gates.add(key)
    return true
  })

  const lineOf = (node: ts.Node) => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1
  settle((key, fn) => {
    if (leaks.has(key)) return false
    for (const site of fn.sites) {
      const inner = site.call ? leaks.get(site.call) : undefined
      if ((!site.write && !inner) || covered(site.node, fn)) continue
      leaks.set(key, site.write ? `${site.write.replace(/\s+/g, ' ')} at ${fn.file}:${lineOf(site.node)}` : `${site.call!.split('#')[1]}() → ${inner}`)
      return true
    }
    return false
  })

  return entries.map(e => ({ key: e.key, file: e.file, writes: writes.has(e.target), leak: leaks.get(e.target) ?? null }))
}

// ── The app ──────────────────────────────────────────────────────────────────

function appSources(): Sources {
  const root = process.cwd()
  const sources: Sources = new Map()
  const walk = (dir: string) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(file)
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$|\.d\.ts$/.test(entry.name)) sources.set(file, readFileSync(path.join(root, file), 'utf8'))
    }
  }
  walk('src')
  return sources
}

describe('no write skips the "view as" preview', () => {
  const sources = appSources()
  const found = scan(sources)
  const outside = (file: string) => NO_STAFF_SESSION.some(([prefix]) => file.startsWith(prefix))

  it('every write a staff browser can reach is refused in a preview', () => {
    const offenders = found
      .filter(e => e.leak && !outside(e.file) && !(e.key in ALLOWED_DURING_PREVIEW))
      .map(e => `${e.key}\n      writes: ${e.leak}`)
    expect(
      offenders,
      'These can write while an admin is viewing as someone else. Refuse the preview before the write:\n' +
      'use a shared write guard (requirePermission, requireAnyPermission, requireAdmin, requireSignedIn),\n' +
      'or `if (me.isViewAs) return PREVIEW_REFUSAL`. For a side write inside a read, wrap it in\n' +
      '`if (!me.isViewAs)`. If it must work in a preview, add it to ALLOWED_DURING_PREVIEW with why.\n  ' +
      offenders.join('\n  '),
    ).toEqual([])
  })

  it('the scan really sees the writes', () => {
    // Without this, a scan that stopped finding anything would pass the rule above.
    expect(found.filter(e => e.writes).length).toBeGreaterThan(300)
    for (const key of [
      'src/app/(dashboard)/dashboard/chat/actions.ts#sendMessage',
      'src/app/api/notifications/actions.ts#markNotificationRead',
      'src/app/api/advertising/reports/[id]/route.ts#DELETE',
    ]) expect(found.find(e => e.key === key)?.writes, key).toBe(true)
  })

  it('the allow-list names only writes that still exist', () => {
    const stale = Object.keys(ALLOWED_DURING_PREVIEW).filter(key => !found.find(e => e.key === key)?.leak)
    expect(stale).toEqual([])
  })

  it('what is left out for having no staff session does not use one', () => {
    const users = [...sources.keys()].filter(file => outside(file)
      && /\b(loadCurrentUser|resolveCurrentEmployeeId|requireSignedIn|require(Any)?(Read)?Permission|requireAdmin(Read)?)\s*\(/.test(sources.get(file)!))
    expect(users).toEqual([])
  })

  it('has no inline server actions, which the scan does not read', () => {
    expect([...sources.keys()].filter(file => /^[ \t]+['"]use server['"]/m.test(sources.get(file)!))).toEqual([])
  })
})

// ── The rule itself ──────────────────────────────────────────────────────────

describe('what the rule accepts as refusing a preview', () => {
  const leaksOf = (body: string, extra = '') => scan(new Map([
    ['src/lib/permissions/check.ts', ['loadCurrentUser', 'requirePermission', 'requireReadPermission', 'requireAdminRead']
      .map(fn => `export async function ${fn}(k?: string): Promise<any> {}`).join('\n')],
    ['src/app/x/actions.ts', `'use server'\nimport { loadCurrentUser, requirePermission, requireReadPermission, requireAdminRead } from '@/lib/permissions/check'\n${extra}\nexport async function act(db: any, flag: boolean) {\n${body}\n}`],
  ])).find(e => e.key.endsWith('#act'))!.leak !== null

  const signedIn = 'const me = await loadCurrentUser()\nif (!me) return\n'
  const write = "await db.from('t').insert({})"

  it('flags a check written by hand', () => {
    expect(leaksOf(signedIn + write)).toBe(true)
  })

  it.each([
    ['a shared write guard', `const g = await requirePermission('k')\nif (!g.ok) return g\n${write}`],
    ['a refusal of its own', `${signedIn}if (me.isViewAs) return\n${write}`],
    ['a refusal beside another reason', `const me = await loadCurrentUser()\nif (!me || me.isViewAs) return\n${write}`],
    ['a side write kept out of previews', `${signedIn}if (flag && !me.isViewAs) { ${write} }`],
    ['a guard inside try, with the write', `try { const g = await requirePermission('k')\nif (!g.ok) return\n${write} } catch {}`],
    ['a guard on both sides of a choice', `const g = flag ? await requirePermission('a') : await requirePermission('b')\nif (!g.ok) return g\n${write}`],
  ])('accepts %s', (_name, body) => {
    expect(leaksOf(body)).toBe(false)
  })

  it.each([
    ['a refusal that depends on something else', `${signedIn}if (flag && me.isViewAs) return\n${write}`],
    ['a refusal that does not stop', `${signedIn}if (me.isViewAs) { console.log(1) }\n${write}`],
    ['a guard in only one branch', `if (flag) { await requirePermission('k') }\n${write}`],
    ['a guard on one side of a choice', `const g = flag ? await requirePermission('a') : null\n${write}`],
    ['a write before the guard', `${write}\nawait requirePermission('k')`],
    ['a read guard, which lets a preview through', `const g = await requireReadPermission('k')\nif (!g.ok) return g\n${write}`],
    ['the admin read guard', `const g = await requireAdminRead()\nif (!g.ok) return g\n${write}`],
  ])('rejects %s', (_name, body) => {
    expect(leaksOf(body)).toBe(true)
  })

  it('accepts a local gate, but not one that only checks sign-in', () => {
    const gate = (check: string) => `async function requireUser() {\n const me = await loadCurrentUser()\n if (!me) return null\n ${check}\n return me\n}`
    const body = `const me = await requireUser()\nif (!me) return\n${write}`
    expect(leaksOf(body, gate('if (me.isViewAs) return null'))).toBe(false)
    expect(leaksOf(body, gate(''))).toBe(true)
  })

  it('follows a write into a helper', () => {
    const helper = `async function save(db: any) { ${write} }`
    expect(leaksOf(`${signedIn}await save(db)`, helper)).toBe(true)
    expect(leaksOf(`await requirePermission('k')\nawait save(db)`, helper)).toBe(false)
  })

  it('trusts the check of a guarded action, and only when it is made', () => {
    const guarded = `export async function first(db: any) { const g = await requirePermission('k'); if (!g.ok) return g\n ${write}\n return g }`
    expect(leaksOf(`const r = await first(db)\nif (!r.ok) return r\n${write}`, guarded)).toBe(false)
    expect(leaksOf(`await first(db)\n${write}`, guarded)).toBe(true)
  })
})
