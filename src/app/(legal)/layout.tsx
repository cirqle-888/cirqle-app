import Link from 'next/link'

/**
 * Public legal pages (/privacy, /delete-account). No sign-in: Google Play
 * links to them from the store listing and its reviewers have no account.
 * Both paths are listed in isPublic (src/lib/supabase/middleware.ts).
 */
export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    // pt-safe / pb-safe: inside the Android app the page runs edge to edge.
    <main className="min-h-dvh bg-background pt-safe pb-safe text-foreground">
      <article className="mx-auto max-w-2xl px-5 py-12 text-sm leading-relaxed sm:py-16 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-8 [&_h2]:text-base [&_h2]:font-semibold [&_li]:mt-1 [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5 [&_a]:underline [&_a]:underline-offset-2">
        {children}
        <footer className="mt-12 border-t pt-6 text-xs text-muted-foreground">
          <Link href="/privacy">Privacy policy</Link>
          {' · '}
          <Link href="/terms">Terms of use</Link>
          {' · '}
          <Link href="/delete-account">Delete your account</Link>
          {' · '}
          Cirqle Works, Malappuram, Kerala, India · <a href="mailto:farooq@cirqle.work">farooq@cirqle.work</a>
        </footer>
      </article>
    </main>
  )
}
