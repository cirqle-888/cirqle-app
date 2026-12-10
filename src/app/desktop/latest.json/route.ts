import manifest from '../../../../desktop/latest.json'

/**
 * The Cirqle Desktop update manifest, at https://app.cirqle.work/desktop/latest.json.
 *
 * Installed desktop apps read this address to learn that a newer version
 * exists (desktop/src/main/updates.js). It used to be read straight from the
 * file on GitHub, which only answers while the repository is public.
 *
 * One source of truth: desktop/latest.json, the same file the /download page
 * imports, so the two can never disagree. It is bundled at build time, so a
 * new version is announced by the deploy that follows the change on main.
 *
 * Served signed out (see the matcher in src/proxy.ts): it holds a version
 * number and public download addresses, nothing private.
 */
export const dynamic = 'force-static'

export function GET() {
  return Response.json(manifest, {
    headers: {
      // Always ask again: an app must not sit on an old answer after a release.
      'Cache-Control': 'no-cache',
    },
  })
}
