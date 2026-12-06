import type { MetadataRoute } from 'next'

/**
 * Web App Manifest — makes Cirqle an installable PWA (Android/desktop Chrome
 * "Install app", iOS/iPadOS Safari "Add to Home Screen"). Next auto-injects the
 * <link rel="manifest"> tag from this file convention.
 *
 * This is the zero-cost, no-Apple-account path to an installable iPhone/iPad
 * app: the home-screen icon (apple-icon.png) + these standalone hints give a
 * chromeless, native-feeling shell over the live app. Android employees use the
 * signed APK instead; this manifest is harmless there and on the desktop app.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Cirqle — Business Management',
    short_name: 'Cirqle',
    description: 'Cirqle business management system',
    // Installed app opens straight into Chat; middleware handles auth.
    // `source=pwa` marks an app launch so LastPageRestorer can drop the marker.
    start_url: '/dashboard/chat?source=pwa',
    scope: '/',
    display: 'standalone',
    // A link to the app (a chat link shared in WhatsApp) opens the installed
    // app at that page, in the window already open, instead of a browser tab.
    // Newer manifest members the Next type does not list yet.
    ...({ handle_links: 'preferred', launch_handler: { client_mode: ['navigate-existing', 'auto'] } } as object),
    orientation: 'portrait',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
