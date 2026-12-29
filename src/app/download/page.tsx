import type { Metadata } from 'next'
import { Apple, Download, Monitor, Puzzle, Smartphone } from 'lucide-react'
import desktop from '../../../desktop/latest.json'
import android from '../../../public/mobile/latest.json'
import offerStudioPlugin from '../../../public/plugins/offer-studio.json'
import { CopyCommand } from './copy-command'
import { DeviceNote } from './device-note'
import { MIN_ANDROID_MAJOR } from './device'

export const metadata: Metadata = {
  title: 'Get the Cirqle apps',
  description: 'Download Cirqle Desktop for Mac and Windows, the Cirqle app for Android, and the Offer Studio plugin for Figma.',
}

/**
 * The one public address for the installable apps. No sign-in: a new team
 * member has no session on the machine they are installing onto.
 *
 * Nothing here is typed by hand. The versions and download addresses come from
 * the two manifests the release scripts write (desktop/latest.json and
 * public/mobile/latest.json) — the same files the installed apps read to offer
 * an update — so this page can never advertise a build that was not published.
 */
export default function DownloadPage() {
  const mac = desktop as { version: string; download?: string; url?: string }
  const macHref = mac.download ?? mac.url
  // Windows has its own version: a Windows-only release does not ask every Mac to update.
  const win = (desktop as { windows?: { version: string; download: string } }).windows
  const winFile = win ? decodeURIComponent(win.download.split('/').pop() ?? '') : ''
  return (
    // pt-safe / pb-safe: in the Android app the page runs edge to edge, under the status bar.
    <main className="min-h-dvh bg-background pt-safe pb-safe text-foreground">
      <div className="mx-auto max-w-3xl px-5 py-12 sm:py-16">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Get the Cirqle apps</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Every app opens the same Cirqle you use in the browser. Sign in with your usual account.
        </p>
        <DeviceNote android={{ versionCode: android.versionCode, versionName: android.versionName, url: android.url }} />

        {/* On a phone the Android app comes first; on a computer, the Mac and Windows apps. */}
        <div className="mt-8 flex flex-col gap-5">
        <section className="rounded-xl border border-border bg-card p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <Apple className="mt-0.5 h-6 w-6 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold">Cirqle Desktop for Mac</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Version {mac.version} · Apple Silicon Macs (M1 and newer). Cirqle and WhatsApp side by side, with
                your daily actions one click away.
              </p>
              {macHref && (
                <a
                  href={macHref}
                  className="mt-4 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
                >
                  <Download className="h-4 w-4" aria-hidden /> Download for Mac
                </a>
              )}
              <h3 className="mt-5 text-sm font-semibold">The first time you open it</h3>
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
                <li>Open the downloaded file and drag <b className="text-foreground">Cirqle Desktop</b> into Applications.</li>
                <li>Open Cirqle Desktop from Applications. macOS will say it could not verify the app. Choose <b className="text-foreground">Done</b>.</li>
                <li>
                  Open <b className="text-foreground">System Settings → Privacy &amp; Security</b>, scroll down, and choose{' '}
                  <b className="text-foreground">Open Anyway</b> next to Cirqle Desktop. Confirm with your Mac password.
                </li>
                <li>From then on it opens like any other app. Updates are offered inside the app.</li>
              </ol>
              <h3 className="mt-5 text-sm font-semibold">Or do it in one line</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                After dragging the app into Applications, open the <b className="text-foreground">Terminal</b> app, paste
                this, and press Return. Then open Cirqle Desktop as usual, with no warning.
              </p>
              <CopyCommand command={'xattr -dr com.apple.quarantine "/Applications/Cirqle Desktop.app"'} />
              <p className="mt-3 text-xs text-muted-foreground">
                Why the extra step: the app is not yet registered with Apple, so macOS will not open it until you say
                so, once. The command only removes the &ldquo;downloaded from the internet&rdquo; mark from this one app. It is
                the same Cirqle. It asks for the microphone when you record a voice note, and for the camera only
                for a WhatsApp video call.
              </p>
            </div>
          </div>
        </section>

        {win && (
        <section className="rounded-xl border border-border bg-card p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <Monitor className="mt-0.5 h-6 w-6 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold">Cirqle Desktop for Windows</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Version {win.version} · Windows 10 or 11 (64-bit). Cirqle and WhatsApp side by side, with your daily
                actions one click away.
              </p>
              <a
                href={win.download}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
              >
                <Download className="h-4 w-4" aria-hidden /> Download for Windows
              </a>
              <h3 className="mt-5 text-sm font-semibold">The first time you install it</h3>
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
                <li>
                  Download the file. If your browser says it is not commonly downloaded, open the download&rsquo;s{' '}
                  <b className="text-foreground">⋯</b> menu and choose <b className="text-foreground">Keep</b>, then{' '}
                  <b className="text-foreground">Keep anyway</b>.
                </li>
                <li>
                  Open the downloaded file. Windows shows a blue box, <b className="text-foreground">Windows protected your PC</b>.
                  Choose <b className="text-foreground">More info</b>, then <b className="text-foreground">Run anyway</b>.
                </li>
                <li>Follow the installer: keep the suggested folder, choose <b className="text-foreground">Install</b>, then <b className="text-foreground">Finish</b>.</li>
                <li>
                  Open <b className="text-foreground">Cirqle Desktop</b> from the Start menu and sign in with your usual
                  account. If Windows asks about the microphone or the network, choose <b className="text-foreground">Allow</b>.
                </li>
                <li>From then on it opens like any other app. When a new version is ready the app says so and brings you back to this page.</li>
              </ol>
              <h3 className="mt-5 text-sm font-semibold">Or skip the blue box with one line</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                After downloading, open <b className="text-foreground">Windows PowerShell</b> from the Start menu, paste
                this, and press Enter. Then open the file from your Downloads folder as usual.
              </p>
              <CopyCommand command={`Unblock-File "$env:USERPROFILE\\Downloads\\${winFile}"`} />
              <p className="mt-3 text-xs text-muted-foreground">
                Why the extra step: the app is not yet registered with Microsoft, so Windows asks you once before
                opening it. The command only removes the &ldquo;downloaded from the internet&rdquo; mark from this one
                file; it works if the file is still in Downloads under its original name. It is the same Cirqle. It
                asks for the microphone when you record a voice note, and for the camera only for a WhatsApp video
                call.
              </p>
            </div>
          </div>
        </section>
        )}

        <section className="rounded-xl border border-border bg-card p-5 max-sm:order-first sm:p-6">
          <div className="flex items-start gap-3">
            <Smartphone className="mt-0.5 h-6 w-6 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold">Cirqle for Android</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Version {android.versionName} · Android {MIN_ANDROID_MAJOR} or newer. Notifications reach you even when the app is closed.
              </p>
              <a
                href={android.url}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
              >
                <Download className="h-4 w-4" aria-hidden /> Download for Android
              </a>
              <ol className="mt-5 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
                <li>Download in Chrome (not inside WhatsApp or another app&rsquo;s browser). If Chrome warns about the file, choose <b className="text-foreground">Download anyway</b>.</li>
                <li>Open the downloaded file on your phone. If asked, allow your browser to install apps.</li>
                <li>Install. It replaces an older Cirqle app and keeps you signed in. If the phone says <b className="text-foreground">App not installed</b>, uninstall the old Cirqle app first, then open the file again.</li>
                <li>
                  Open Cirqle. To be alerted about messages, choose <b className="text-foreground">Turn on</b> when the app
                  offers it. It asks for the microphone the first time you record a voice note, and never for your
                  camera, location or contacts.
                </li>
              </ol>
            </div>
          </div>
        </section>

        {/* The plugin needs the Figma desktop app, so on a phone it sits last. */}
        <section className="rounded-xl border border-border bg-card p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <Puzzle className="mt-0.5 h-6 w-6 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold">Offer Studio plugin for Figma</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Version {offerStudioPlugin.version} · Figma desktop app on Mac or Windows. Fills a flyer from the
                client&rsquo;s list: names, prices and photos.
              </p>
              <a
                href={offerStudioPlugin.file}
                download
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
              >
                <Download className="h-4 w-4" aria-hidden /> Download the plugin
              </a>
              <h3 className="mt-5 text-sm font-semibold">Set it up once</h3>
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
                <li>
                  Unzip the file and keep the folder somewhere you will not delete it, for example{' '}
                  <b className="text-foreground">Documents</b>. Figma loads the plugin from that folder every time.
                </li>
                <li>
                  In the Figma desktop app (not the browser) choose{' '}
                  <b className="text-foreground">Plugins → Development → Import plugin from manifest…</b> and pick{' '}
                  <b className="text-foreground">manifest.json</b> in the folder.
                </li>
                <li>
                  Run it from <b className="text-foreground">Plugins → Development → Offer Studio</b> and sign in with
                  your Cirqle account.
                </li>
              </ol>
              <p className="mt-3 text-xs text-muted-foreground">
                To update: download again, unzip, and replace the files in the same folder. If Figma says the plugin is
                missing, quit Figma and open it again.
              </p>
            </div>
          </div>
        </section>
        </div>
      </div>
    </main>
  )
}
