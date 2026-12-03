import type { Metadata } from 'next'
import { createAdminClient } from '@/lib/supabase/admin'
import { findPreviewByToken } from '@/lib/design-previews/load'
import { PREVIEW_DECISIONS, type PreviewDecision } from '@/lib/design-previews/rules'
import PreviewViewer from './preview-viewer'

export const dynamic = 'force-dynamic'

/**
 * Client-facing design preview: the real design in a frame, a device switcher,
 * and two decisions.
 *
 * PUBLIC ROUTE. The token in the address is the only credential, so the page
 * shows one design and nothing else: its title, the client's own name, the
 * version and what was last decided. No ids leave the server, and no staff
 * member is named.
 *
 * The design itself is not rendered here. It loads in a sandboxed frame from
 * /preview/<token>/site/…, whose every response is sandboxed again by header.
 *
 * A link that does not exist, was revoked or has expired gets one message:
 * which of the three it was is nobody's business but the agency's.
 */

async function load(token: string) {
  let admin: ReturnType<typeof createAdminClient>
  try { admin = createAdminClient() } catch { return null }
  const preview = await findPreviewByToken(admin, token)
  if (!preview || preview.state !== 'live') return null
  return { admin, preview }
}

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params
  const found = await load(token)
  return {
    title: found ? `${found.preview.title} · Design preview` : 'Design preview',
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  }
}

/**
 * Layout that plain utility classes cannot say: "a real phone or tablet" is a
 * narrow window OR a touch device with no hover, whatever its width. There the
 * device frame and the switcher go away, the design fills the screen and the
 * actions move to a bar at the bottom.
 */
const VIEWER_CSS = `
.pv-compact{display:none}
.pv-frame{width:100%;height:100%;background:#fff;overflow:hidden;transition:width .2s ease,height .2s ease,border-radius .2s ease}
.pv-frame[data-device="tablet"]{width:820px;height:min(1180px,100%);border-radius:28px;border:10px solid #1c2233;box-shadow:0 24px 80px rgba(0,0,0,.55)}
.pv-frame[data-device="mobile"]{width:390px;height:min(844px,100%);border-radius:40px;border:10px solid #1c2233;box-shadow:0 24px 80px rgba(0,0,0,.55)}
.pv-stage[data-device="tablet"],.pv-stage[data-device="mobile"]{padding:24px}
@media (max-width:1023px),(hover:none) and (pointer:coarse){
  .pv-wide{display:none!important}
  .pv-compact{display:flex}
  .pv-stage[data-device]{padding:0}
  .pv-frame[data-device]{width:100%;height:100%;border:0;border-radius:0;box-shadow:none}
}
`

export default async function DesignPreviewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const found = await load(token)
  if (!found) {
    return <Notice title="This preview link is unavailable" body="It may have expired or been replaced. Ask your Cirqle contact for a new link." />
  }
  const { admin, preview } = found
  if (preview.currentVersion < 1) {
    return <Notice title="Almost ready" body="This design is still being prepared. Please open the link again in a little while." />
  }

  const [client, logo, last] = await Promise.all([
    admin.from('clients').select('name').eq('id', preview.clientId).maybeSingle(),
    // Only whether a logo is set; /api/logo serves the image itself.
    admin.from('company_settings').select('key, value').in('key', ['logo_url_dark', 'logo_url']),
    admin.from('design_preview_feedback').select('decision, client_name, note, created_at, version')
      .eq('preview_id', preview.id).eq('version', preview.currentVersion)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ])
  const row = last.data as { decision: string; client_name: string; note: string | null; created_at: string; version: number } | null
  const decided = row && (PREVIEW_DECISIONS as readonly string[]).includes(row.decision)
    ? { decision: row.decision as PreviewDecision, name: row.client_name, note: row.note, version: row.version, at: row.created_at }
    : null

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: VIEWER_CSS }} />
      <PreviewViewer
        token={token}
        title={preview.title}
        clientName={(client.data as { name?: string } | null)?.name ?? ''}
        hasLogo={((logo.data ?? []) as { value: string | null }[]).some(s => !!s.value)}
        defaultDevice={preview.defaultDevice}
        version={preview.currentVersion}
        decided={decided}
      />
    </>
  )
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div className="min-h-dvh flex items-center justify-center p-6 bg-[#0b0f1a] text-white">
      <div className="text-center max-w-sm">
        <h1 className="text-lg font-semibold mb-2">{title}</h1>
        <p className="text-sm text-white/60">{body}</p>
      </div>
    </div>
  )
}
