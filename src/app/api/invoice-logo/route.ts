import { NextResponse } from 'next/server'
import { loadDocumentLogo } from '@/lib/branding/company-logo'

export const dynamic = 'force-dynamic'

/**
 * The invoice logo, always served SAME-ORIGIN. Payslips use it too: the
 * emailed payslip and its preview point their <img> here.
 *
 * The invoice renders on a white page, so this prefers the LIGHT logo — unlike
 * /api/logo, which is dark-first for the app chrome.
 *
 * Why proxy instead of pointing <img> straight at the stored URL: the invoice
 * is rasterised to a canvas for the PDF, so the <img> carries
 * crossorigin="anonymous" (without it the canvas is tainted and toDataURL
 * throws). `logo_url` is a remote https URL on cirqle.work, and a CORS-mode
 * request there fails in the browser — so the image never loaded and both the
 * preview and the downloaded PDF came out with no logo. Streaming the bytes
 * through our own origin removes CORS from the picture entirely.
 *
 * Note this must NOT redirect to the remote URL (as /api/logo does) — the
 * browser follows the redirect and the final response is cross-origin again,
 * which puts the CORS failure right back.
 *
 * Which logo is served — and the fall-through past a dead link — lives in
 * loadDocumentLogo (src/lib/branding/company-logo.ts).
 */
export async function GET() {
  try {
    const logo = await loadDocumentLogo()
    if (logo) {
      return new NextResponse(logo.body, {
        headers: {
          'Content-Type': logo.type,
          'Cache-Control': 'public, max-age=3600',
        },
      })
    }
  } catch (err) {
    console.error('[api/invoice-logo] failed:', err)
  }

  // No logo configured, or none could be fetched — 204 keeps the <img> quiet
  // instead of rendering a broken-image icon on the invoice.
  return new NextResponse(null, { status: 204 })
}
