import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Terms of use — Cirqle',
  description: 'The terms for using the Cirqle app.',
  robots: { index: true, follow: true },
}

/**
 * Terms of use for the Cirqle app. Google Play asks a trader account for a
 * Terms of Service link for each app (Play Console → App content). Plain
 * words on purpose. Update LAST_UPDATED whenever the text changes.
 */
const LAST_UPDATED = '13 December 2026'
const CONTACT = 'farooq@cirqle.work'

export default function TermsPage() {
  return (
    <>
      <h1>Terms of use</h1>
      <p className="text-muted-foreground">Last updated: {LAST_UPDATED}</p>

      <p>
        These terms apply to the Cirqle app on Android, desktop and the web (app.cirqle.work), run by Cirqle Works,
        Malappuram, Kerala, India. By signing in, you agree to them.
      </p>

      <h2>Who can use Cirqle</h2>
      <p>
        Cirqle is for Cirqle Works team members and clients who have been given an account. Keep your sign-in details
        to yourself. You are responsible for what is done with your account. Tell us at once if you think someone
        else has used it.
      </p>

      <h2>Using the app</h2>
      <ul>
        <li>Use Cirqle only for your work with Cirqle Works.</li>
        <li>Do not upload anything illegal, harmful, or that you do not have the right to share.</li>
        <li>Do not try to break, overload or get around the app&apos;s security, or see data that is not yours.</li>
      </ul>

      <h2>Your content</h2>
      <p>
        Files, messages and information you add stay yours. You let us store and use them only to provide the
        service, for example to make the designs and posts you ask for. Work we deliver, and its payment terms, is
        covered by your agreement or quotation with Cirqle Works.
      </p>

      <h2>Invoices and payments</h2>
      <p>
        Invoices and payment records shown in the app are for information. If something looks wrong, tell us and we
        will check it.
      </p>

      <h2>Availability</h2>
      <p>
        We work to keep Cirqle running, but it may sometimes be unavailable or change. We are not responsible for
        losses caused by the app being unavailable, as far as the law allows.
      </p>

      <h2>Ending your account</h2>
      <p>
        You can stop using Cirqle at any time and ask us to delete your account (see{' '}
        <Link href="/delete-account">Delete your account</Link>). We may close an account that breaks these terms or
        when our work together ends.
      </p>

      <h2>Privacy</h2>
      <p>
        How we handle your information is explained in our <Link href="/privacy">privacy policy</Link>.
      </p>

      <h2>Changes and law</h2>
      <p>
        We may update these terms and will change the date above when we do. These terms are governed by the laws of
        India.
      </p>

      <h2>Contact</h2>
      <p>
        Cirqle Works, Malappuram, Kerala, India — <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
      </p>
    </>
  )
}
