/**
 * Design previews — serves the files of the version a link shows.
 *
 *   GET /preview/<token>/site/index.html
 *   GET /preview/<token>/site/assets/hero.jpg
 *
 * PUBLIC, and what it serves is UNTRUSTED: HTML and JavaScript that anyone on
 * staff uploaded, from the app's own address. So:
 *
 *   · EVERY response, a 404 included, carries SITE_HEADERS. The sandbox policy
 *     (no allow-same-origin) puts the design in an opaque origin, where it
 *     cannot read the app's cookies or act as whoever is signed in. It applies
 *     in the viewer's frame and when the file is opened in a tab of its own.
 *   · The token is the only credential, checked on every request: it must
 *     exist, not be revoked, not be expired. No cookie is read.
 *   · A request reaches storage only as <the version's folder>/<path>. The
 *     folder comes from the version's own row (Supabase storage or R2, see
 *     rules.ts) and <path> came through sitePath(): safe names, an allowed
 *     extension, no ".." however it was encoded. The browser is never sent to
 *     a store's own address: the bytes pass through here, under these headers.
 *
 * Image addresses skip the middleware (src/proxy.ts leaves .png, .jpg … out
 * of its matcher) and every other file passes through it as a public path
 * ('/preview/' in lib/supabase/middleware.ts). Either way the request lands
 * here, and this is where the token is checked.
 */
import { createAdminClient } from '@/lib/supabase/server'
import { findPreviewByToken, versionLocation } from '@/lib/design-previews/load'
import { SITE_HEADERS, contentTypeFor, injectPreviewScript, siteBase, sitePath } from '@/lib/design-previews/rules'
import { openSiteFile, siteFileExists } from '@/lib/design-previews/storage'

export const dynamic = 'force-dynamic'

const withSiteHeaders = (extra: Record<string, string>) => {
  const headers = new Headers(SITE_HEADERS)
  for (const [key, value] of Object.entries(extra)) headers.set(key, value)
  return headers
}

/** One answer for every way a request can fail, so nothing is learned from which it was. */
const notFound = () => new Response('Not found', { status: 404, headers: withSiteHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }) })

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')

export async function GET(req: Request, { params }: { params: Promise<{ token: string; path: string[] }> }) {
  const { token, path } = await params
  const target = sitePath(path ?? [])
  if (!target) return notFound()

  let admin: ReturnType<typeof createAdminClient>
  try { admin = createAdminClient() } catch { return notFound() }
  const preview = await findPreviewByToken(admin, token)
  if (!preview || preview.state !== 'live' || preview.currentVersion < 1) return notFound()
  const at = await versionLocation(admin, preview.id, preview.currentVersion)
  if (!at) return notFound()

  if (target.kind === 'folder') {
    // "/about" is sent on to "/about/index.html" when that page exists, so the
    // page's own relative links resolve against the right folder.
    const index = `${target.path}/index.html`
    if (!(await siteFileExists(admin, at, index))) return notFound()
    return new Response(null, { status: 307, headers: withSiteHeaders({ Location: `${siteBase(token)}${encodePath(index)}` }) })
  }

  const type = contentTypeFor(target.path)
  if (!type) return notFound()
  const isHtml = type.startsWith('text/html')
  // A page is rewritten below, so it is always sent whole.
  const file = await openSiteFile(admin, at, target.path, isHtml ? null : req.headers.get('range'))
  if (!file) return notFound()

  if (isHtml) {
    const html = file.body instanceof Blob ? await file.body.text() : await new Response(file.body).text()
    return new Response(injectPreviewScript(html, siteBase(token)), { status: 200, headers: withSiteHeaders({ 'Content-Type': type }) })
  }

  const headers = withSiteHeaders({ 'Content-Type': type, 'Accept-Ranges': 'bytes' })
  if (file.contentLength) headers.set('Content-Length', file.contentLength)
  if (file.contentRange) headers.set('Content-Range', file.contentRange)
  return new Response(file.body, { status: file.status, headers })
}
