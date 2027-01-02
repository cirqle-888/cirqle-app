#!/usr/bin/env bash
# Builds the React Native app from a folder with no spaces in its path (the
# C++ part of a React Native build breaks on spaces), with its own Android SDK
# folder (the Homebrew one is read-only for this user).
#
#   bash native-app/scripts/build-android.sh
#       test APK (debug key) -> native-app/dist/Cirqle-native-test.apk
#   CIRQLE_STORE=play bash native-app/scripts/build-android.sh
#       Google Play bundle, signed with the Cirqle upload key from
#       mobile/keystore.properties, build number from the clock (as the
#       Capacitor Play build) -> native-app/dist/Cirqle-native-<version>-<code>-play.aab
#       The Android id is app.json's "package": work.cirqle.chat would be a new
#       app on Play; change it to work.cirqle.app to update the Cirqle listing.
set -euo pipefail
SRC="/Volumes/FQLab/Cirqle Projects/Cirqle Apps and Tools/cirqle-app/native-app"
B="$HOME/cirqle-native-build"; SDK="$HOME/Library/Android/sdk"
mkdir -p "$B" "$SDK/licenses"
cp -n /opt/homebrew/share/android-commandlinetools/licenses/* "$SDK/licenses/" 2>/dev/null || true
# The publishable Supabase key (public, the same one the website sends to every
# browser) is read from the web project's own settings when native-app/.env is missing.
if [ ! -f "$SRC/.env" ]; then
  K="$(grep '^NEXT_PUBLIC_SUPABASE_ANON_KEY=' "$SRC/../.env.local" | cut -d= -f2- | tr -d '"')"
  [ -n "$K" ] || { echo "No Supabase publishable key found (native-app/.env or .env.local)."; exit 1; }
  printf 'EXPO_PUBLIC_SUPABASE_KEY=%s\n' "$K" > "$SRC/.env"
fi
STORE="${CIRQLE_STORE:-}"
if [ "$STORE" = "play" ]; then
  # Play refuses a build number it has seen: UTC yyMMddHH + tens of minutes.
  if [ -z "${VERSION_CODE:-}" ]; then M="$(date -u +%M)"; VERSION_CODE="$(date -u +%y%m%d%H)${M:0:1}"; fi
  export VERSION_CODE
  KP="$SRC/../mobile/keystore.properties"
  [ -f "$KP" ] || { echo "✗ $KP is missing — a Play build must be signed with the Cirqle upload key."; exit 1; }
  # shellcheck disable=SC1090
  source "$KP"
  [ -f "${KEYSTORE_PATH:-}" ] || KEYSTORE_PATH="$SRC/../mobile/cirqle-release.keystore"
  [ -f "$KEYSTORE_PATH" ] || { echo "✗ Keystore not found: $KEYSTORE_PATH"; exit 1; }
  PKG="$(node -p "require('$SRC/app.json').expo.android.package")"
  VER="$(node -p "require('$SRC/app.json').expo.version")"
  echo "▶ Google Play build: $PKG $VER ($VERSION_CODE)"
  [ "$PKG" = "work.cirqle.app" ] || echo "  Note: $PKG is not the Cirqle listing's id (work.cirqle.app); Play would treat it as a new app."
fi
# Phone alerts need Firebase's settings file for this app's id. The older
# app's file (mobile/google-services.json) is used when it lists this id too;
# app.config.js leaves out a file that does not, and the app builds without alerts.
if [ ! -f "$SRC/google-services.json" ] && [ -f "$SRC/../mobile/google-services.json" ]; then
  cp "$SRC/../mobile/google-services.json" "$SRC/google-services.json"
fi
PKG_NOW="$(node -p "require('$SRC/app.json').expo.android.package")"
if grep -q "\"package_name\": *\"$PKG_NOW\"" "$SRC/google-services.json" 2>/dev/null; then
  echo "▶ Phone alerts: Firebase settings found for $PKG_NOW"
else
  echo "▶ Phone alerts: OFF in this build. Add an Android app with the id $PKG_NOW in the Firebase console"
  echo "  and save its google-services.json as native-app/google-services.json."
fi
rsync -a --delete --exclude /android --exclude /ios --exclude /.expo "$SRC/" "$B/"
cd "$B"
export ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK" CI=1
if [ "$STORE" = "play" ]; then
  # Regenerate so the id and build number from app.json / app.config.js are current.
  npx expo prebuild -p android --no-install --clean
else
  # Regenerated every time: a new permission (microphone, camera, alerts) or
  # native part only reaches the app through this step.
  npx expo prebuild -p android --no-install --clean
fi
echo "sdk.dir=$SDK" > android/local.properties
# The Gradle wrapper gives up after 10 s on a slow line: fetch its zip ourselves.
URL="$(sed -n 's/^distributionUrl=//p' android/gradle/wrapper/gradle-wrapper.properties | sed 's/\\:/:/g')"
Z="$HOME/.gradle/cirqle-dl/$(basename "$URL")"; mkdir -p "$(dirname "$Z")"
if [ ! -f "$Z.ok" ]; then
  curl -sSL --retry 6 --retry-all-errors --connect-timeout 15 -C - -o "$Z" "$URL"
  echo "$(curl -sSL --retry 6 --retry-all-errors "$URL.sha256")  $Z" | shasum -a 256 -c - && touch "$Z.ok"
fi
sed -i.bak "s#^distributionUrl=.*#distributionUrl=file\\\\://$Z#" android/gradle/wrapper/gradle-wrapper.properties
NET=(--no-daemon -Dorg.gradle.internal.http.connectionTimeout=60000 -Dorg.gradle.internal.http.socketTimeout=120000)
cd android
mkdir -p "$SRC/dist"
if [ "$STORE" = "play" ]; then
  # All phone CPU types for Play (it sends each phone only its own part), and
  # the upload key passed in the same way as the Capacitor build does.
  ./gradlew bundleRelease "${NET[@]}" \
    -Pandroid.injected.signing.store.file="$KEYSTORE_PATH" \
    -Pandroid.injected.signing.store.password="$KEYSTORE_PASSWORD" \
    -Pandroid.injected.signing.key.alias="$KEY_ALIAS" \
    -Pandroid.injected.signing.key.password="$KEY_PASSWORD"
  OUT="$SRC/dist/Cirqle-native-$VER-$VERSION_CODE-play.aab"
  cp app/build/outputs/bundle/release/app-release.aab "$OUT"
  echo "AAB: $OUT"
  shasum -a 256 "$OUT"
else
  ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a "${NET[@]}"
  cp app/build/outputs/apk/release/app-release.apk "$SRC/dist/Cirqle-native-test.apk"
  echo "APK: $SRC/dist/Cirqle-native-test.apk"
fi
