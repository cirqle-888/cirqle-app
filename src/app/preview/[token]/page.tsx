import type { Metadata } from 'next'
import { cache } from 'react'
import { createAdminClient } from '@/lib/supabase/admin'
import { findPreviewByToken, readPublicComments } from '@/lib/design-previews/load'
import { PREVIEW_DECISIONS, type PreviewDecision } from '@/lib/design-previews/rules'
import PreviewViewer from './preview-viewer'

export const dynamic = 'force-dynamic'

/**
 * Client-facing design preview: the real design in a frame, a device switcher,
 * and two decisions.
 *
 * PUBLIC ROUTE. The token in the address is the only credential, so the page
 * shows one design and nothing else: its title, the client's own name, the
 * version, what was last decided and the comments left on it. No ids leave
 * the server, and no staff member is named.
 *
 * The design itself is not rendered here. It loads in a sandboxed frame from
 * /preview/<token>/site/…, whose every response is sandboxed again by header.
 *
 * A link that does not exist, was revoked or has expired gets one message:
 * which of the three it was is nobody's business but the agency's.
 */

/** One lookup for the page and its metadata, which are built for the same request. */
const load = cache(async (token: string) => {
  let admin: ReturnType<typeof createAdminClient>
  try { admin = createAdminClient() } catch { return null }
  const preview = await findPreviewByToken(admin, token)
  if (!preview || preview.state !== 'live') return null
  return { admin, preview }
})

const DESCRIPTION = 'A design shared with you by Cirqle. Open it to look through the design on your phone or computer and send your feedback.'

/**
 * The picture a chat app draws beside the link: Cirqle's name and "Design
 * preview". One file in public/, the same for every design, so it shows whose
 * link this is and can say nothing about the design itself.
 */
const CARD = { url: '/design-preview-card.jpg', width: 1200, height: 630, alt: 'Design preview by Cirqle' }

/** Chat apps want the picture's full address. */
function appUrl(): URL {
  try { return new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://app.cirqle.work') } catch { return new URL('https://app.cirqle.work') }
}

/**
 * A link pasted into WhatsApp or an email is first seen as a card: a picture,
 * a title and a line of text. Without these a client is shown a bare address
 * and has to decide whether to trust it. The card says what it is and who sent
 * it. Search engines are still told to keep out, and a link that is not live
 * gets the card with no design's name on it.
 */
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params
  const found = await load(token)
  const title = found ? `${found.preview.title} · Design preview` : 'Design preview'
  return {
    metadataBase: appUrl(),
    title,
    description: DESCRIPTION,
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
    openGraph: { type: 'website', siteName: 'Cirqle', title, description: DESCRIPTION, images: [CARD] },
    twitter: { card: 'summary_large_image', title, description: DESCRIPTION, images: [CARD.url] },
  }
}

/**
 * Layout that plain utility classes cannot say: "a real phone or tablet" is a
 * narrow window OR a touch device with no hover, whatever its width. There the
 * device frame and the switcher go away, the design fills the screen and the
 * actions move to a bar at the bottom. The comments (.pv-side) stand beside
 * the design on a computer and come up as a sheet from the bottom on a phone,
 * where the sheet steps aside while a spot on the design is being chosen.
 */
const VIEWER_CSS = `
.pv-compact{display:none}
.pv-compact-inline{display:none}
.pv-side{width:340px;flex-shrink:0;min-height:0;display:flex;flex-direction:column;background:#0f1422;border-left:1px solid rgba(255,255,255,.1)}
.pv-scrim{display:none}
.pv-frame{width:100%;height:100%;background:#fff;overflow:hidden;transition:width .2s ease,height .2s ease,border-radius .2s ease}
.pv-frame[data-device="tablet"]{width:820px;height:min(1180px,100%);border-radius:28px;border:10px solid #1c2233;box-shadow:0 24px 80px rgba(0,0,0,.55)}
.pv-frame[data-device="mobile"]{width:390px;height:min(844px,100%);border-radius:40px;border:10px solid #1c2233;box-shadow:0 24px 80px rgba(0,0,0,.55)}
.pv-stage[data-device="tablet"],.pv-stage[data-device="mobile"]{padding:24px}
@media (max-width:1023px),(hover:none) and (pointer:coarse){
  .pv-wide{display:none!important}
  .pv-compact{display:flex}
  .pv-wide-inline{display:none}
  .pv-compact-inline{display:inline}
  .pv-side{position:fixed;left:0;right:0;bottom:0;z-index:40;width:auto;max-height:min(78dvh,640px);border-left:0;border-top:1px solid rgba(255,255,255,.14);border-radius:16px 16px 0 0;box-shadow:0 -16px 48px rgba(0,0,0,.55);padding-bottom:env(safe-area-inset-bottom)}
  .pv-scrim{display:block;position:fixed;inset:0;z-index:39;border:0;padding:0;background:rgba(3,6,14,.35)}
  .pv-side[data-placing="true"],.pv-scrim[data-placing="true"]{display:none}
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

  const [client, logo, last, comments] = await Promise.all([
    admin.from('clients').select('name').eq('id', preview.clientId).maybeSingle(),
    // Only whether a logo is set; /api/logo serves the image itself.
    admin.from('company_settings').select('key, value').in('key', ['logo_url_dark', 'logo_url']),
    admin.from('design_preview_feedback').select('decision, client_name, note, created_at, version')
      .eq('preview_id', preview.id).eq('version', preview.currentVersion)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    readPublicComments(admin, preview.id, preview.currentVersion),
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
        comments={comments.comments}
        commentsOn={comments.installed}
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
