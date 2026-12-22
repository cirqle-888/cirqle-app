#!/usr/bin/env bash
# Builds the React Native app from a folder with no spaces in its path (the
# C++ part of a React Native build breaks on spaces), with its own Android SDK
# folder (the Homebrew one is read-only for this user).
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
rsync -a --delete --exclude /android --exclude /ios --exclude /.expo "$SRC/" "$B/"
cd "$B"
export ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK" CI=1
[ -d android ] || npx expo prebuild -p android --no-install
echo "sdk.dir=$SDK" > android/local.properties
# The Gradle wrapper gives up after 10 s on a slow line: fetch its zip ourselves.
URL="$(sed -n 's/^distributionUrl=//p' android/gradle/wrapper/gradle-wrapper.properties | sed 's/\\:/:/g')"
Z="$HOME/.gradle/cirqle-dl/$(basename "$URL")"; mkdir -p "$(dirname "$Z")"
if [ ! -f "$Z.ok" ]; then
  curl -sSL --retry 6 --retry-all-errors --connect-timeout 15 -C - -o "$Z" "$URL"
  echo "$(curl -sSL --retry 6 --retry-all-errors "$URL.sha256")  $Z" | shasum -a 256 -c - && touch "$Z.ok"
fi
sed -i.bak "s#^distributionUrl=.*#distributionUrl=file\\\\://$Z#" android/gradle/wrapper/gradle-wrapper.properties
cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon -Dorg.gradle.internal.http.connectionTimeout=60000 -Dorg.gradle.internal.http.socketTimeout=120000
mkdir -p "$SRC/dist" && cp app/build/outputs/apk/release/app-release.apk "$SRC/dist/Cirqle-native-test.apk"
echo "APK: $SRC/dist/Cirqle-native-test.apk"
