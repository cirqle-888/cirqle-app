#!/usr/bin/env bash
# Build the Cirqle Android app locally: regenerate the native project, apply
# branding, stamp the version, and produce a release APK (for sideloading) and
# an AAB. Signs them if mobile/keystore.properties exists (see gen-keystore.sh);
# otherwise builds unsigned and warns.
#
# Requirements: Node 22+, a JDK 21, and the Android SDK (ANDROID_HOME / an
# installed Android Studio). Capacitor 8 compiles against Java 21 and its CLI
# declares engines.node >= 22 — older toolchains fail before the build starts.
# Nothing here touches web or desktop code.
#
# Usage:  bash mobile/scripts/build-android.sh
#         CIRQLE_STORE=play bash mobile/scripts/build-android.sh   (Google Play bundle:
#         no APK updater; build number from the clock unless VERSION_CODE is set;
#         output mobile/dist/Cirqle-<version>-<code>-play.aab)
#         On a Mac, double-click mobile/scripts/build-play.command instead.
# Output: mobile/android/app/build/outputs/apk/release/app-release.apk
#         mobile/android/app/build/outputs/bundle/release/app-release.aab
set -euo pipefail
cd "$(dirname "$0")/.."   # -> mobile/

VERSION_NAME="$(node -p "require('./app-version.json').versionName" 2>/dev/null || echo 0.6.0)"
# Google Play refuses a build number it has seen before, so a Play build that
# was not given one takes it from the clock (UTC): yyMMddHH plus the tens of
# minutes, e.g. 261214183 for 14 Dec 2026 18:3x. It only ever goes up, is far
# above every sideload number (app-version.json), and stays under Play's
# 2,100,000,000 limit until the year 2100. Sideload builds keep app-version.json
# so their in-app updater (public/mobile/latest.json) keeps working.
play_version_code() { local m; m="$(date -u +%M)"; echo "$(date -u +%y%m%d%H)${m:0:1}"; }
if [ -z "${VERSION_CODE:-}" ] && [ "${CIRQLE_STORE:-}" = "play" ]; then
  VERSION_CODE="$(play_version_code)"
fi
VERSION_CODE="${VERSION_CODE:-$(node -p "require('./app-version.json').versionCode" 2>/dev/null || echo 1)}"
echo "▶ Building Cirqle Android  version=$VERSION_NAME  code=$VERSION_CODE  store=${CIRQLE_STORE:-sideload}"

echo "▶ Installing Capacitor deps…"
npm install --silent

if [ ! -d android ]; then
  echo "▶ Generating native Android project…"
  npx cap add android
else
  echo "▶ Syncing native Android project…"
  npx cap sync android
fi

echo "▶ Applying app icon + splash…"
npx @capacitor/assets generate --android

# android/ is generated, so Cirqle's own native settings (keyboard resize mode,
# launch screen, window colour) are re-applied on every build. See the script
# for what each one fixes.
echo "▶ Applying Cirqle native settings…"
node scripts/patch-android-native.mjs

# Phone notifications need Firebase's google-services.json inside the generated
# project. android/ is generated, so the file is kept at mobile/google-services.json
# (git-ignored) and copied in on every build.
#
# From build 4 on, the web app asks the phone to register for push
# (PUSH_MIN_ANDROID_BUILD in src/lib/native-push.ts — keep the two in step). An
# app at or past that number WITHOUT Firebase closes itself on launch, so such a
# build is refused here rather than handed to the team.
PUSH_MIN_CODE=4
# Firebase's own instructions say to drop the file into android/app/. If that is
# where it was put, keep a copy in the place that survives a regenerate.
if [ ! -f google-services.json ] && [ -f android/app/google-services.json ]; then
  cp android/app/google-services.json google-services.json
fi
if [ -f google-services.json ]; then
  echo "▶ Firebase config found — phone notifications ON."
  cp google-services.json android/app/google-services.json
elif [ "$VERSION_CODE" -ge "$PUSH_MIN_CODE" ]; then
  echo "✗ mobile/google-services.json is missing."
  echo "  Builds from code $PUSH_MIN_CODE on must include Firebase (see docs/MOBILE_NATIVE.md,"
  echo "  'Push notifications'). Download it from the Firebase console and put it at"
  echo "  mobile/google-services.json, then run this again."
  exit 1
else
  echo "⚠ No mobile/google-services.json — phone notifications OFF in this build."
fi

echo "▶ Stamping version (code=$VERSION_CODE name=$VERSION_NAME)…"
sed -i.bak "s/versionCode [0-9][0-9]*/versionCode $VERSION_CODE/" android/app/build.gradle
sed -i.bak "s/versionName \"[^\"]*\"/versionName \"$VERSION_NAME\"/" android/app/build.gradle
rm -f android/app/build.gradle.bak

SIGN_ARGS=()
if [ -f keystore.properties ]; then
  echo "▶ keystore.properties found — building SIGNED release."
  # shellcheck disable=SC1091
  source keystore.properties
  # The saved path is absolute, so it goes stale when the project folder moves.
  # The keystore lives beside this file; use that one when the saved path is gone.
  # Signing with a DIFFERENT key would stop the update installing over the app.
  if [ ! -f "$KEYSTORE_PATH" ] && [ -f "$PWD/cirqle-release.keystore" ]; then
    echo "  (saved keystore path not found — using mobile/cirqle-release.keystore)"
    KEYSTORE_PATH="$PWD/cirqle-release.keystore"
  fi
  [ -f "$KEYSTORE_PATH" ] || { echo "✗ Keystore not found: $KEYSTORE_PATH"; exit 1; }
  SIGN_ARGS=(
    -Pandroid.injected.signing.store.file="$KEYSTORE_PATH"
    -Pandroid.injected.signing.store.password="$KEYSTORE_PASSWORD"
    -Pandroid.injected.signing.key.alias="$KEY_ALIAS"
    -Pandroid.injected.signing.key.password="$KEY_PASSWORD"
  )
else
  echo "⚠ No keystore.properties — building UNSIGNED (run gen-keystore.sh to sign)."
fi

# android/ is generated and kept between builds, so a hand edit to the Gradle
# wrapper outlives the reason for it. One such edit pointed the wrapper at a
# Gradle zip in ~/Downloads; when that file was cleared the build stopped with
# "FileNotFoundException" before compiling anything. If the wrapper names a
# local zip that is not there, put the official address back — the same version,
# which Gradle already has unpacked from an earlier build or fetches once.
WRAPPER=android/gradle/wrapper/gradle-wrapper.properties
if [ -f "$WRAPPER" ]; then
  DIST_URL="$(sed -n 's/^distributionUrl=//p' "$WRAPPER" | sed 's/\\:/:/g')"
  case "$DIST_URL" in
    file:*)
      DIST_FILE="/$(printf '%s' "$DIST_URL" | sed -E 's#^file:/+##')"
      if [ ! -f "$DIST_FILE" ]; then
        DIST_NAME="$(basename "$DIST_FILE")"
        echo "▶ Gradle wrapper pointed at a missing file ($DIST_FILE) — using the official $DIST_NAME."
        sed -i.bak "s#^distributionUrl=.*#distributionUrl=https\\\\://services.gradle.org/distributions/$DIST_NAME#" "$WRAPPER"
        rm -f "$WRAPPER.bak"
      fi
      ;;
  esac
fi

echo "▶ Gradle assembleRelease + bundleRelease…"
( cd android && chmod +x ./gradlew && ./gradlew assembleRelease bundleRelease --no-daemon ${SIGN_ARGS[@]+"${SIGN_ARGS[@]}"} )

mkdir -p dist
if [ ${#SIGN_ARGS[@]} -gt 0 ]; then
  if [ "${CIRQLE_STORE:-}" = "play" ]; then
    # Play build: only the bundle is for upload. Its APK is NOT copied to dist/,
    # so publish-android.mjs can never offer a Play build as a sideload update.
    cp android/app/build/outputs/bundle/release/app-release.aab "dist/Cirqle-$VERSION_NAME-$VERSION_CODE-play.aab"
  else
    cp android/app/build/outputs/apk/release/app-release.apk "dist/Cirqle-$VERSION_NAME-release-signed.apk"
    cp android/app/build/outputs/bundle/release/app-release.aab "dist/Cirqle-$VERSION_NAME.aab"
  fi
fi

echo
echo "✓ Done."
echo "  APK: mobile/android/app/build/outputs/apk/release/app-release.apk"
echo "  AAB: mobile/android/app/build/outputs/bundle/release/app-release.aab"
# `if`, not `[ … ] && echo`: as the last line, a false test made a successful
# signed build exit 1.
if [ ${#SIGN_ARGS[@]} -gt 0 ] && [ "${CIRQLE_STORE:-}" = "play" ]; then
  echo "  Google Play upload: mobile/dist/Cirqle-$VERSION_NAME-$VERSION_CODE-play.aab"
elif [ ${#SIGN_ARGS[@]} -gt 0 ]; then
  echo "  Copies: mobile/dist/Cirqle-$VERSION_NAME-release-signed.apk, mobile/dist/Cirqle-$VERSION_NAME.aab"
else
  echo "  (UNSIGNED — sideload will be blocked until signed.)"
fi
