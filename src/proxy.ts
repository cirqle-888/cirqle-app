import { type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/middleware'

export async function proxy(request: NextRequest) {
  return await updateSession(request)
}

export const config = {
  /*
   * `webmanifest` is in this list for a reason that is easy to miss: a browser
   * fetches the web app manifest ANONYMOUSLY — no cookies, unless the link tag
   * opts in with crossorigin="use-credentials". Running it through the auth
   * check therefore redirected /manifest.webmanifest to /login, and Chrome saw
   * an HTML login page where it expected JSON. The icons were all fine (they
   * are excluded by extension), so the iPhone home-screen icon worked and
   * nothing looked broken — but "Install app" on Android and desktop Chrome
   * had no name, no icons and no standalone display to read.
   *
   * The manifest holds the app's name and icon paths and nothing private.
   *
   * `push-sw.js` is skipped for the same kind of reason: a browser refuses a service
   * worker script that answers with a redirect, so a signed-out phone could never
   * update it. It holds no data, only how to show a notification.
   *
   * `mobile/latest.json` is what an installed phone app reads to learn that a
   * newer app exists. Behind the auth check a signed-out phone got the login
   * page instead and was never offered the update. It holds a version number
   * and a public download address, nothing else.
   *
   * `desktop/latest.json` is the same thing for Cirqle Desktop (app/desktop/
   * latest.json/route.ts). The desktop app asks for it with no session at all,
   * from its main process, and would get the login page behind the auth
   * check. It holds a version number and public download addresses, nothing
   * else. Installed apps depend on this address: do not move or protect it.
   *
   * `.well-known/` holds assetlinks.json: Android reads it, signed out, to
   * confirm that app.cirqle.work links may open the installed app. It names
   * the app and its public signing fingerprint, nothing private.
   *
   * `sounds/` holds the notification sounds (public/sounds): short audio files
   * with nothing private in them. Outside the check they are plain static
   * files, fetched once and cached, with no session lookup per play.
   *
   * `plugins/` holds the Offer Studio Figma plugin zip and its small version
   * file (public/plugins), offered on /download. A new team member downloads it
   * signed out, like the apps. The plugin itself asks for a Cirqle sign-in
   * before it does anything, and the zip holds no keys.
   */
  matcher: ['/((?!_next/static|_next/image|favicon.ico|push-sw\\.js$|theme-init\\.js$|mobile/latest\\.json$|desktop/latest\\.json$|pdfjs/|sounds/|plugins/|\\.well-known/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|webmanifest|ico)$).*)'],
}
