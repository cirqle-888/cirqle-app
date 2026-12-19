#!/usr/bin/env bash
# Prepare the Cirqle iPhone app for Xcode (native apps, phase 4): generate the
# native project if needed, sync it, apply Cirqle's own settings, stamp the
# version, and open Xcode. Archiving and the TestFlight upload happen in
# Xcode (Product → Archive → Distribute App), see docs/IOS_TESTFLIGHT.md.
#
# Requirements: a Mac with Xcode 16+, Node 22+, CocoaPods not needed
# (Capacitor 8 uses Swift Package Manager), and an Apple Developer account
# signed in to Xcode.
#
# Usage:  bash mobile/scripts/build-ios.sh
set -euo pipefail
cd "$(dirname "$0")/.."   # -> mobile/

VERSION_NAME="$(node -p "require('./app-version.json').versionName")"
# App Store Connect refuses a build number it has seen; take it from the clock
# (UTC, yyMMddHHm), which only ever goes up, unless BUILD_NUMBER is set.
m="$(date -u +%M)"
BUILD_NUMBER="${BUILD_NUMBER:-$(date -u +%y%m%d%H)${m:0:1}}"
echo "▶ Preparing Cirqle iPhone  version=$VERSION_NAME  build=$BUILD_NUMBER"

npm install --silent
if [ ! -d ios ]; then
  echo "▶ Generating native iPhone project…"
  npx cap add ios
fi
npx cap sync ios
node scripts/patch-ios-native.mjs

# Version and build number, in the project file Xcode reads them from.
PBX=ios/App/App.xcodeproj/project.pbxproj
sed -i '' -E "s/MARKETING_VERSION = [^;]+;/MARKETING_VERSION = $VERSION_NAME;/g; s/CURRENT_PROJECT_VERSION = [^;]+;/CURRENT_PROJECT_VERSION = $BUILD_NUMBER;/g" "$PBX"

echo "✓ Ready. Opening Xcode: choose your team under Signing & Capabilities, then Product → Archive."
npx cap open ios
