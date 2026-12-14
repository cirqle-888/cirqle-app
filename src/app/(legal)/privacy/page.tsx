import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Privacy policy — Cirqle',
  description: 'How the Cirqle app collects, uses and protects your information.',
  robots: { index: true, follow: true },
}

/**
 * Privacy policy for the Cirqle app (web, desktop and the Android app on
 * Google Play). Plain words on purpose: clients and team members read it, not
 * lawyers. Update LAST_UPDATED whenever the text changes, and keep the Play
 * Console "Data safety" answers in line with it.
 */
const LAST_UPDATED = '13 December 2026'
const CONTACT = 'farooq@cirqle.work'

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy policy</h1>
      <p className="text-muted-foreground">Last updated: {LAST_UPDATED}</p>

      <p>
        Cirqle is the business app of Cirqle Works. Our team and our clients use it to manage work: requests,
        designs, social media plans, invoices, payments and messages. This page explains what information the app
        keeps, why, and what you can do about it.
      </p>

      <h2>Who can use the app</h2>
      <p>
        The app is for Cirqle Works team members and clients who have been given an account. There is no public
        sign-up. The app is not meant for children.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li><strong>Account details</strong> — your name, email address, phone number and your role.</li>
        <li><strong>Business information</strong> — clients, requests, tasks, designs, invoices, quotations,
          payments and expenses that you or our team enter.</li>
        <li><strong>Messages and files</strong> — chat messages, photos, documents and voice notes you send in the
          app.</li>
        <li><strong>Location</strong> — only when you use field visits and allow it, to record where a visit took
          place. Never in the background.</li>
        <li><strong>Device information</strong> — the app version, device type and a notification token, so we can
          send you notifications and fix problems.</li>
      </ul>

      <h2>Microphone, camera and notifications</h2>
      <p>
        The app asks for the microphone only when you record a voice note, and for the camera or your photos only
        when you choose to attach one. You can say no, or change it later in your phone&apos;s settings. The app
        works without them.
      </p>

      <h2>How we use it</h2>
      <ul>
        <li>To run the services you use: your requests, designs, invoices and messages.</li>
        <li>To send notifications about your work (for example a new message or an approved design).</li>
        <li>To keep accounts secure and to fix errors.</li>
        <li>Some features use AI services to read text, transcribe voice notes or suggest content. Only the item
          you are working on is sent, and it is not used to train those services.</li>
      </ul>
      <p>We do not sell your information, and we do not show advertising in the app.</p>

      <h2>Who we share it with</h2>
      <p>
        Only the service providers that run the app for us: database and file storage, hosting, email, push
        notifications (Google Firebase) and the AI services above. They may only use the information to provide
        their service to us. We share information with others only if the law requires it.
      </p>

      <h2>How we protect it</h2>
      <p>
        Everything is sent over an encrypted connection (HTTPS). Each person only sees what their role allows.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We keep your information while your account is active. Invoices, payments and other financial records are
        kept for as long as Indian tax law requires, even after an account is closed.
      </p>

      <h2>Your choices</h2>
      <p>
        You can ask us to see, correct or delete your information at any time. To delete your account, follow the
        steps on the <Link href="/delete-account">Delete your account</Link> page.
      </p>

      <h2>Changes</h2>
      <p>If we change this policy we will update the date at the top of this page.</p>

      <h2>Contact</h2>
      <p>
        Cirqle Works, Malappuram, Kerala, India — <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
      </p>
    </>
  )
}
