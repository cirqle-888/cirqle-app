import { createAdminClient } from '@/lib/supabase/admin'
import { resolveBrandingUrl } from '@/lib/utils/branding'
import { safePublicFetch } from '@/lib/safe-fetch'

/**
 * The company logo for documents printed on white — invoices and payslips.
 *
 * Every configured logo is a candidate, tried in order until one loads. The
 * light logo used to be the only one: it pointed at a fingerprinted website
 * build file (/assets/cirqle-logo-<hash>.png), the website was rebuilt, that
 * URL went 404, and every invoice (and later every payslip) lost its logo
 * while a perfectly good upload sat in `logo_url_dark`. A dead link now falls
 * through to the next logo.
 */
export const DOCUMENT_LOGO_KEYS = ['logo_url_light', 'logo_url', 'logo_url_dark'] as const

/** Where the first working document logo is served from, with no sign-in. */
export const DOCUMENT_LOGO_PATH = '/api/invoice-logo'

export interface CompanyLogo { body: ArrayBuffer | Uint8Array<ArrayBuffer>; type: string }

/** The first document logo that actually loads, or null when none does. */
export async function loadDocumentLogo(): Promise<CompanyLogo | null> {
  const admin = createAdminClient()
  const { data: rows } = await admin
    .from('company_settings')
    .select('key, value')
    .in('key', [...DOCUMENT_LOGO_KEYS])

  const settings: Record<string, string> = {}
  ;(rows || []).forEach((s: { key: string; value: unknown }) => { settings[s.key] = s.value as string })

  for (const key of DOCUMENT_LOGO_KEYS) {
    const logo = await loadLogo(resolveBrandingUrl(settings[key]))
    if (logo) return logo
  }
  return null
}

/** The logo's bytes, or null when it is not set, not an image, or unreachable. */
export async function loadLogo(url: string): Promise<CompanyLogo | null> {
  if (!url) return null

  if (url.startsWith('data:image/')) {
    const m = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/)
    return m ? { body: new Uint8Array(Buffer.from(m[2], 'base64')), type: m[1] } : null
  }

  if (/^https?:\/\//.test(url)) {
    try {
      // The address is whatever Settings holds and the logo route needs no
      // sign-in, so it must not be a way to make the server read an internal
      // address: the host is resolved and checked at every redirect hop.
      const upstream = await safePublicFetch(new URL(url), { timeoutMs: 8000 })
      const type = upstream.headers.get('content-type') || ''
      // A missing file on a website often answers 200 with its HTML 404 page;
      // only an actual image counts.
      if (upstream.ok && type.startsWith('image/')) {
        return { body: await upstream.arrayBuffer(), type }
      }
      console.warn(`[company-logo] ${url} → ${upstream.status} ${type}; trying the next logo`)
    } catch (err) {
      console.warn(`[company-logo] ${url} unreachable; trying the next logo`, err)
    }
  }

  return null
}
