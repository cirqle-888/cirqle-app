# iPhone app through TestFlight (native apps, phase 4)

What is ready in the repo, and the steps only the account owner can do.

## Ready in the repo

- `mobile/scripts/build-ios.sh`: makes the Xcode project (`npx cap add ios` the
  first time), syncs it, applies Cirqle's settings, stamps the version from
  `mobile/app-version.json` and a build number from the clock, and opens Xcode.
- `mobile/scripts/patch-ios-native.mjs` (run by the script above, safe to run
  twice): microphone text for voice notes, background modes (push wakes the
  app; voice notes keep playing with the screen locked), `cirqle://` links, no
  export-encryption question on each upload, and push through Firebase in
  `AppDelegate.swift`. The Firebase part is written so the project still builds
  before the Firebase package is added; the app then just gets no push.
- The server already sends phone pushes through Firebase with an `apns` block
  (`src/lib/push/native-send.ts`), and the web app already registers an iPhone
  for push (`src/lib/native-push.ts`).

## Steps for Farooq (once)

1. **Apple Developer Program** ($99 a year): https://developer.apple.com/programs/enroll/
   Enrol as an individual or as the company (a company needs a D-U-N-S number).
   Approval usually takes one to two days.
2. **App ID**: Certificates, Identifiers & Profiles → Identifiers → + → App IDs →
   bundle id `work.cirqle.app`, tick **Push Notifications**.
3. **Push key**: Keys → + → tick **Apple Push Notifications service (APNs)** →
   download the `.p8` file (only downloadable once; keep it safe). Note the Key ID
   and your Team ID.
4. **Firebase**: in the same Firebase project as Android → Project settings →
   add an **iOS app** with bundle id `work.cirqle.app` → download
   `GoogleService-Info.plist` into `mobile/` (it is git-ignored). Then Project
   settings → Cloud Messaging → Apple app configuration → upload the `.p8` key
   with its Key ID and Team ID.
5. **App Store Connect**: My Apps → + → New App → iOS, name "Cirqle", bundle id
   `work.cirqle.app`, SKU `cirqle-ios`.

## Build and upload (each release, on the Mac)

1. `bash mobile/scripts/build-ios.sh` (Xcode opens).
2. First time only, in Xcode:
   - App target → **Signing & Capabilities** → Team: your developer team.
   - **+ Capability** → **Push Notifications**, and **Background Modes** (the
     script already ticked Remote notifications and Audio in Info.plist).
   - **File → Add Package Dependencies…** →
     `https://github.com/firebase/firebase-ios-sdk` → add **FirebaseMessaging**
     to the App target.
   - Drag `mobile/ios/App/App/GoogleService-Info.plist` into the App group in
     Xcode's file list (tick "Copy items if needed" and the App target).
3. Choose **Any iOS Device (arm64)** → **Product → Archive** → **Distribute App**
   → **App Store Connect** → Upload.
4. App Store Connect → TestFlight: the build appears after processing (10 to 30
   minutes). Add the team under **Internal Testing** (up to 100 people who are
   App Store Connect users, no review needed). They install the TestFlight app
   and accept the invite.

## Test on an iPhone

- Sign in, open Chat, send a text and a voice note.
- Airplane mode: open the app, read chats, write a message and record a voice
  note; turn airplane mode off and check both send by themselves.
- Lock the screen while a voice note plays: it should keep playing.
- From another phone, send a message: the push should arrive with the app closed.
- Cross-device voice: play on the iPhone a voice note recorded on Android, and on
  Android one recorded on the iPhone. If either does not play, tell Claude: the
  fix is converting every note to one format when it is uploaded.

## Not yet on iPhone

- Voice notes to the ear speaker (Android only for now).
- Save photo to the gallery with the native plugin (Android only for now; iPhone
  uses the share sheet).
- App Store release (not TestFlight) should wait for the chat to be bundled in
  the app (phase 5), because of App Store guideline 4.2.
