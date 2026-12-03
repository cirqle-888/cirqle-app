import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typescript: {
    // Production/typecheck uses fresh `next typegen` output. Dev validators
    // can be stale or mid-write while a development server is running.
    tsconfigPath: process.env.NODE_ENV === 'production' ? 'tsconfig.typecheck.json' : 'tsconfig.json',
  },
  experimental: {
    // Client Router Cache TTLs (seconds). Next 15+ defaults `dynamic` to 0,
    // which means our `force-dynamic` pages are NEVER cached client-side — so
    // every sidebar click re-runs all server queries and re-fetches the full
    // payload, even when returning to a page you visited seconds ago. That is
    // the page-switch lag.
    //
    // Setting `dynamic: 30` lets the client reuse a page's rendered segments
    // for 30s after a visit: re-navigation within that window is instant (no
    // server round-trip). Safe for our data because every mutating server
    // action calls `revalidatePath(...)`, which busts this cache immediately —
    // so an edit is always reflected on the next navigation, never stale.
    // `static: 300` keeps loading.tsx shells/prefetched routes reusable for 5m.
    staleTimes: {
      dynamic: 30,
      static: 300,
    },
  },
  async headers() {
    return [
      {
        // The background-removal model and its WASM runtime are static, public,
        // non-secret assets. They are fetched by the Cirqle Figma plugin, whose
        // iframe has a null origin, so they need an explicit CORS allow. Scoped
        // to /models/ so nothing else in the app becomes cross-origin readable.
        source: '/models/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
          // ~18MB that never changes — cache it hard.
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        // Design previews (lib/design-previews): the files of a design a client
        // is shown, which the viewer at /preview/<token> loads in a frame.
        // They are untrusted HTML and JavaScript served from this origin, so
        // the policy is the sandbox: no allow-same-origin, which puts the
        // design in an opaque origin where it cannot read the app's cookies.
        // The route sets these same headers itself (SITE_HEADERS in
        // lib/design-previews/rules.ts, and a test keeps the two in step);
        // they are repeated here so the answer is the same whichever layer
        // writes the response. These paths are left out of the app-wide rule
        // below, whose X-Frame-Options: DENY would stop the viewer framing them.
        source: '/preview/:token/site/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          // The address holds the link's token; nothing a design links to may learn it.
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'private, no-store' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      {
        // Everything except the design-preview files above.
        source: '/((?!preview/[^/]+/site(?:/|$)).*)',
        headers: [
          // Clickjacking protection — the app is never legitimately iframed.
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          // Prevent MIME-type sniffing of responses.
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // Force HTTPS for a year (Vercel already serves HTTPS; this pins it).
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
          // Don't leak full URLs (which contain portal/intake tokens) to third parties.
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // Lock down powerful browser features the app doesn't use. Geolocation
          // and the microphone are allowed for the app's OWN origin only (self):
          // Field Marketing needs the "you are here"/distance GPS, and chat
          // voice notes need the microphone. The browser still prompts, and no
          // iframe/third party is granted (the app is never iframed).
          // microphone=() here silently broke voice notes: getUserMedia was
          // refused before the browser could even ask.
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=(self)' },
        ],
      },
    ]
  },
  // OAuth discovery for the MCP endpoint (lib/mcp/oauth.ts). AI apps look for
  // these exact paths; the handlers live under /api/oauth/metadata.
  async rewrites() {
    return [
      { source: '/.well-known/oauth-protected-resource', destination: '/api/oauth/metadata/protected-resource' },
      { source: '/.well-known/oauth-protected-resource/api/mcp', destination: '/api/oauth/metadata/protected-resource' },
      { source: '/.well-known/oauth-authorization-server', destination: '/api/oauth/metadata/authorization-server' },
      { source: '/.well-known/oauth-authorization-server/api/mcp', destination: '/api/oauth/metadata/authorization-server' },
    ]
  },
  async redirects() {
    return [
      {
        source: '/dashboard/advertising/campaigns/:id',
        destination: '/dashboard/advertising/:id',
        permanent: true,
      },
    ]
  },
};

import withBundleAnalyzer from '@next/bundle-analyzer';

const analyze = process.env.ANALYZE === 'true';
export default analyze ? withBundleAnalyzer()(nextConfig) : nextConfig;
