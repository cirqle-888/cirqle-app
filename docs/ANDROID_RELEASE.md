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
`ANDROID_KEYSTORE_*` secrets in CI). The Cirqle app uses **Play App Signing with
a key Google generated** (chosen 14 Dec 2026): Play re-signs every AAB with its
own key before it reaches phones.

What follows from that:

- `public/.well-known/assetlinks.json` lists **both** fingerprints — the upload
  key (`8F:5E:…:15:F6`, sideload APKs) and Google's app signing key
  (`09:16:…:F5:0E`, Play installs, from Play Console → App integrity → App
  signing). Remove neither, or `app.cirqle.work` links stop opening the app.
- A phone with the sideloaded APK cannot update to the Play version (different
  signature). Uninstall the APK once, then install from the Play link.
- Keep the upload keystore backed up. If it is lost, Play Console can reset the
  upload key; the app signing key stays with Google.

## Updating the app

Most changes need **no Play release**: the app loads `app.cirqle.work`, so a
merge to `main` (Vercel deploy) reaches Play installs at once.

A new AAB is needed only for **native** changes: Capacitor or SDK versions, a new
plugin, permissions, icon/splash, `mobile/capacitor.config.json`, or
`mobile/scripts/patch-android-native.mjs`. Then either:

1. **Mac:** double-click `mobile/scripts/build-play.command`. It builds the latest
   `main` in a separate folder and leaves the AAB in `mobile/dist/`. Drag it into
   Play Console → Test and release → (track) → Create new release.
2. **GitHub:** Actions → *Mobile Android build* → Run workflow, store = `play`,
   track = `alpha` (closed testing). With `PLAY_SERVICE_ACCOUNT_JSON` set, the AAB
   is uploaded and sent for review; without it, download the AAB from the run.

Play build numbers come from the clock (UTC `yyMMddHH` + tens of minutes, e.g.
`261214183`), so nothing needs editing between builds. Sideload builds still use
`mobile/app-version.json`.

## CI secrets (GitHub → Settings → Secrets and variables → Actions)

| Secret | Value |
|---|---|
| `GOOGLE_SERVICES_JSON` | contents of `mobile/google-services.json` (Firebase). **Required**: builds from code 4 on fail without it — this is why the December runs failed. |
| `ANDROID_KEYSTORE_BASE64` | `base64 -i mobile/cirqle-release.keystore` |
| `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | from `mobile/keystore.properties` |
| `RELEASES_REPO_TOKEN` | only for publishing sideload APKs |
| `PLAY_SERVICE_ACCOUNT_JSON` | optional: JSON key of a Google Cloud service account invited in Play Console (Users and permissions → Invite, app Cirqle, "Release to testing tracks" / "Release apps to production"). Lets a `play` run upload to Play by itself. |

The Mac build needs none of these; it reads the local files.

## Play Console checklist

- [x] Personal developer account "Cirqle Works" (trader), created 13 Dec 2026 — identity verified 14 Dec.
- [x] Create app: name **Cirqle**, package `work.cirqle.app`, free, App.
- [x] Play App Signing (Google-generated key, see Signing above).
- [x] **Privacy policy URL:** `https://app.cirqle.work/privacy`
- [x] **Account deletion URL:** `https://app.cirqle.work/delete-account`
- [x] **Terms of Service URL** (trader account, per app): `https://app.cirqle.work/terms`
- [x] **App access:** give reviewers a demo login (a test account with sample data) — every screen is behind sign-in.
- [x] **Data safety:** collects name, email, phone; financial info (invoices/payments); messages, photos, files, audio (voice notes); approximate/precise location (field visits, optional); app info and device IDs (push token). Encrypted in transit; not sold; deletion on request.
- [x] Content rating questionnaire, target audience 18+, no ads.
- [x] Store listing: short + full description, 512×512 icon, 1024×500 feature graphic, ≥2 phone screenshots, category Business.
- [x] Closed testing track (alpha): India + UAE, email list "Cirqle testers", build 0.14.0 (10) sent for review 14 Dec 2026.
- [ ] **Closed testing** (new personal accounts): ≥12 testers opted in for 14 continuous days, installing from the Play link (not the APK). Then apply for production.
