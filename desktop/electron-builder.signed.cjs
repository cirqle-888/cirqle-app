'use strict'
module.exports = {
  extends: './electron-builder.yml',
  forceCodeSigning: true,
  extraMetadata: { signedUpdates: true },
  mac: {
    identity: process.env.CIRQLE_SIGN_IDENTITY,
    hardenedRuntime: true,
    notarize: true,
    entitlements: 'assets/entitlements.mac.plist',
    entitlementsInherit: 'assets/entitlements.mac.plist',
    target: ['dmg', 'zip'],
  },
  // Installers live on a public repository that holds releases and no source
  // code, so they stay downloadable when this repository is private.
  publish: [{ provider: 'github', owner: 'cirqle-888', repo: 'cirqle-desktop-releases' }],
}
