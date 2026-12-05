import type { Metadata } from 'next'
import { Apple, Download, Smartphone } from 'lucide-react'
import desktop from '../../../desktop/latest.json'
import android from '../../../public/mobile/latest.json'
import { CopyCommand } from './copy-command'
import { DeviceNote } from './device-note'
import { MIN_ANDROID_MAJOR } from './device'

export const metadata: Metadata = {
  title: 'Get the Cirqle apps',
  description: 'Download Cirqle Desktop for Mac and the Cirqle app for Android.',
}

/**
 * The one public address for both installable apps. No sign-in: a new team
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
  return (
    // pt-safe / pb-safe: in the Android app the page runs edge to edge, under the status bar.
    <main className="min-h-dvh bg-background pt-safe pb-safe text-foreground">
      <div className="mx-auto max-w-3xl px-5 py-12 sm:py-16">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Get the Cirqle apps</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Both apps open the same Cirqle you use in the browser. Sign in with your usual account.
        </p>
        <DeviceNote android={{ versionCode: android.versionCode, versionName: android.versionName, url: android.url }} />

        {/* On a phone the Android app comes first; on a computer, the Mac app. */}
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
        </div>
      </div>
    </main>
  )
}
