# Cirqle Android — Release & Google Play

The Android app is a Capacitor 8 shell around the live web app (`app.cirqle.work`).
The native project is generated on every build from `mobile/capacitor.config.json`
(`mobile/android/` is git-ignored); everything custom is re-applied by
`mobile/scripts/patch-android-native.mjs`.

- **App ID / package:** `work.cirqle.app`
- **App name:** Cirqle
- **SDK:** Capacitor 8 defaults — compileSdk/targetSdk 36 (what Play requires), minSdk 24
- **Version:** `mobile/app-version.json` (`versionName`, `versionCode`). Raise
  `versionCode` for every build you upload or publish — Play refuses a code it has seen.

## Two kinds of build

| | Sideload (team APK) | Google Play |
|---|---|---|
| Command (Mac) | `bash mobile/scripts/build-android.sh` | `CIRQLE_STORE=play bash mobile/scripts/build-android.sh` |
| GitHub Actions | *Mobile Android build* → store = `sideload` | *Mobile Android build* → store = `play` |
| Output | `mobile/dist/Cirqle-<v>-release-signed.apk` | `mobile/dist/Cirqle-<v>-<code>-play.aab` |
| Updates | in-app "Update available" banner → APK download | Play only |

Why two: Google Play does not allow an app it distributes to update itself any
other way. The Play build appends `CirqleStore/play` to the WebView user agent,
and the web app (`isPlayStoreBuild()` in `src/lib/native.ts`) then hides the APK
update banner. The Play build is never published to the releases repo or
`latest.json`.

## Signing

Builds are signed with the upload keystore (`mobile/keystore.properties` locally;
`ANDROID_KEYSTORE_*` secrets in CI). For Play, enrol in **Play App Signing**.

Choose **"Use my own app signing key"** (upload the existing key with Google's
PEPK tool, as Play Console explains) if phones that already have the sideloaded
app should be able to update to the Play version without uninstalling. If you let
Google generate a new key instead, team members must uninstall the APK once
before installing from Play, and the new **SHA-256 from Play Console → App
integrity** must be added to `public/.well-known/assetlinks.json` (keep the
existing one) so `app.cirqle.work` links keep opening the app.

## CI secrets (GitHub → Settings → Secrets and variables → Actions)

| Secret | Value |
|---|---|
| `GOOGLE_SERVICES_JSON` | contents of `mobile/google-services.json` (Firebase). **Required**: builds from code 4 on fail without it — this is why the December runs failed. |
| `ANDROID_KEYSTORE_BASE64` | `base64 -i mobile/cirqle-release.keystore` |
| `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | from `mobile/keystore.properties` |
| `RELEASES_REPO_TOKEN` | only for publishing sideload APKs |

The Mac build needs none of these; it reads the local files.

## Play Console checklist

- [x] Personal developer account "Cirqle Works" (trader), created 13 Dec 2026 — identity verification pending.
- [ ] Create app: name **Cirqle**, package `work.cirqle.app`, free, App.
- [ ] Play App Signing (see Signing above).
- [ ] **Privacy policy URL:** `https://app.cirqle.work/privacy`
- [ ] **Account deletion URL:** `https://app.cirqle.work/delete-account`
- [ ] **Terms of Service URL** (trader account, per app): `https://app.cirqle.work/terms`
- [ ] **App access:** give reviewers a demo login (a test account with sample data) — every screen is behind sign-in.
- [ ] **Data safety:** collects name, email, phone; financial info (invoices/payments); messages, photos, files, audio (voice notes); approximate/precise location (field visits, optional); app info and device IDs (push token). Encrypted in transit; not sold; deletion on request.
- [ ] Content rating questionnaire, target audience 18+, no ads.
- [ ] Store listing: short + full description, 512×512 icon, 1024×500 feature graphic, ≥2 phone screenshots, category Business.
- [ ] **Closed testing** (new personal accounts): ≥12 testers opted in for 14 continuous days, installing from the Play link (not the APK). Then apply for production.
