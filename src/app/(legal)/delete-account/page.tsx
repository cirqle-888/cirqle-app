import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Delete your Cirqle account',
  description: 'How to ask for your Cirqle account and its data to be deleted.',
  robots: { index: true, follow: true },
}

/**
 * Account deletion page — Google Play requires a web address, reachable
 * without the app, where a person can ask for their account to be deleted.
 * This is the address to give in Play Console (App content → Data deletion).
 */
const CONTACT = 'farooq@cirqle.work'
const MAIL = `mailto:${CONTACT}?subject=${encodeURIComponent('Delete my Cirqle account')}&body=${encodeURIComponent(
  'Please delete my Cirqle account.\n\nName:\nEmail used to sign in:\nPhone number:\n',
)}`

export default function DeleteAccountPage() {
  return (
    <>
      <h1>Delete your Cirqle account</h1>
      <p>
        You can ask us to delete your Cirqle account and the information linked to it at any time. This works for
        the Cirqle app on Android, desktop and the web.
      </p>

      <h2>How to ask</h2>
      <ul>
        <li>
          Send an email to <a href={MAIL}>{CONTACT}</a> from the email address you sign in with, with the subject
          &ldquo;Delete my Cirqle account&rdquo;.
        </li>
        <li>Or tell your Cirqle contact on WhatsApp, and we will confirm by email.</li>
      </ul>
      <p>
        <a
          href={MAIL}
          className="mt-2 inline-flex rounded-md bg-foreground px-4 py-2 text-sm font-medium text-background no-underline!"
        >
          Email a deletion request
        </a>
      </p>
      <p>We confirm the request and delete the account within 30 days.</p>

      <h2>What is deleted</h2>
      <ul>
        <li>Your account and sign-in details (name, email, phone number).</li>
        <li>Your profile, notification tokens and app settings.</li>
        <li>Chat messages, voice notes and files you sent, unless they are part of a client&apos;s work record.</li>
      </ul>

      <h2>What we keep, and for how long</h2>
      <ul>
        <li>
          Invoices, payment and expense records — kept for as long as Indian tax law requires (normally up to 8
          years), then deleted.
        </li>
        <li>Designs and posts already delivered to a client stay with that client&apos;s work.</li>
      </ul>
      <p>
        Questions? Read our <Link href="/privacy">privacy policy</Link> or write to <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
      </p>
    </>
  )
}
