'use strict'
/**
 * Microsoft Store package (native apps, phase 6). Builds an MSIX/APPX that
 * Microsoft signs when the Store accepts it, so Windows users install Cirqle
 * with no "unknown publisher" warning. The direct installer (nsis) stays as it is.
 *
 * The three values come from Partner Center → the app → Product identity,
 * after the app name is reserved there:
 *   CIRQLE_STORE_IDENTITY   Package/Identity/Name   e.g. 12345Cirqle.CirqleDesktop
 *   CIRQLE_STORE_PUBLISHER  Package/Identity/Publisher   e.g. CN=ABCD1234-...
 *   CIRQLE_STORE_PUBLISHER_NAME  Package/Properties/PublisherDisplayName
 * Build on Windows:  npx electron-builder --win appx -c electron-builder.store.cjs
 * Upload the .appx from dist/ in Partner Center. Steps: docs/STORE_RELEASE.md.
 */
for (const key of ['CIRQLE_STORE_IDENTITY', 'CIRQLE_STORE_PUBLISHER', 'CIRQLE_STORE_PUBLISHER_NAME']) {
  if (!process.env[key]) throw new Error(`${key} is not set (Partner Center → Product identity)`)
}
module.exports = {
  extends: './electron-builder.yml',
  // The Store updates the app itself; the in-app updater must stay quiet.
  extraMetadata: { storeBuild: 'microsoft' },
  win: { target: ['appx'] },
  appx: {
    identityName: process.env.CIRQLE_STORE_IDENTITY,
    publisher: process.env.CIRQLE_STORE_PUBLISHER,
    publisherDisplayName: process.env.CIRQLE_STORE_PUBLISHER_NAME,
    displayName: 'Cirqle Desktop',
    applicationId: 'CirqleDesktop',
    backgroundColor: '#0b1120',
    languages: ['en-US'],
  },
}
