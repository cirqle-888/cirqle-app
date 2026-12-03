/**
 * /preview/<token>/site → the design's entry page.
 *
 * The file route below it needs a path. This sends a bare address to
 * index.html, where the token is checked like any other request. The same
 * headers as every response under /site/.
 */
import { SITE_HEADERS, TOKEN_RE, siteEntry } from '@/lib/design-previews/rules'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!TOKEN_RE.test(token)) {
    return new Response('Not found', { status: 404, headers: { ...SITE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } })
  }
  return new Response(null, { status: 307, headers: { ...SITE_HEADERS, Location: siteEntry(token) } })
}
