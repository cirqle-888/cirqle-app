#!/usr/bin/env bash
# Build a Google Play bundle (AAB) of the latest main — double-click on a Mac.
#
# Builds from a clean copy of origin/main in a separate folder, so whatever is
# open or half-finished in this checkout is never touched. The signing files
# stay where they are: mobile/keystore.properties, the keystore it points to,
# and mobile/google-services.json are copied in from this checkout.
#
# The build number comes from the clock (see build-android.sh), so there is
# nothing to edit between builds. Result: mobile/dist/Cirqle-<version>-<code>-play.aab
# in THIS checkout — drag it into Play Console (Test and release > Closed
# testing > Create new release), or let GitHub Actions upload it instead
# (docs/ANDROID_RELEASE.md).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
WT="$REPO/.claude/worktrees/play-build"
cd "$REPO"

# Keep the window open on any failure, so the reason can be read.
trap 'code=$?; if [ "$code" -ne 0 ]; then echo; echo "✗ No Play build was made. The reason is in the lines above."; read -r -p "Press Enter to close…" || true; fi' EXIT

for f in mobile/keystore.properties mobile/google-services.json; do
  [ -f "$f" ] || { echo "✗ $f is missing in $REPO — the Play build needs it."; exit 1; }
done

# The build folder is a fresh checkout with no android/local.properties, so
# Gradle has to be told where the Android SDK is: the one this checkout's own
# build uses, else the usual places.
SDK="$(sed -n 's/^sdk.dir=//p' mobile/android/local.properties 2>/dev/null || true)"
[ -d "$SDK" ] || SDK="${ANDROID_HOME:-}"
[ -d "$SDK" ] || SDK="$HOME/Library/Android/sdk"
[ -d "$SDK" ] || SDK="/opt/homebrew/share/android-commandlinetools"
[ -d "$SDK" ] || { echo "✗ Android SDK not found."; exit 1; }
export ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK"

# Capacitor 8 needs Java 21; a double-clicked window may start with another.
if ! java -version 2>&1 | grep -q '"21'; then
  for J in "$(/usr/libexec/java_home -v 21 2>/dev/null || true)" /opt/homebrew/opt/openjdk@21 \
           "/Applications/Android Studio.app/Contents/jbr/Contents/Home"; do
    if [ -x "$J/bin/java" ]; then export JAVA_HOME="$J" PATH="$J/bin:$PATH"; break; fi
  done
fi
echo "  Android SDK: $SDK"
echo "  Java: $(java -version 2>&1 | head -n 1)"

echo "▶ Fetching the latest main…"
git fetch origin main --quiet
if [ -d "$WT/.git" ] || [ -f "$WT/.git" ]; then
  git -C "$WT" checkout --quiet --detach origin/main
  git -C "$WT" reset --quiet --hard origin/main
  git -C "$WT" clean -fdq -e mobile/node_modules -e mobile/android -e node_modules
else
  git worktree prune
  mkdir -p "$(dirname "$WT")"
  git worktree add --quiet --detach "$WT" origin/main
fi
echo "  Building commit $(git -C "$WT" log -1 --format='%h %s')"

cp mobile/keystore.properties "$WT/mobile/keystore.properties"
cp mobile/google-services.json "$WT/mobile/google-services.json"
cp mobile/*.keystore "$WT/mobile/" 2>/dev/null || true

CIRQLE_STORE=play bash "$WT/mobile/scripts/build-android.sh"

mkdir -p "$REPO/mobile/dist"
AAB="$(ls -t "$WT"/mobile/dist/Cirqle-*-play.aab | head -n 1)"
cp "$AAB" "$REPO/mobile/dist/"
echo
echo "✓ Ready for Google Play: $REPO/mobile/dist/$(basename "$AAB")"
shasum -a 256 "$REPO/mobile/dist/$(basename "$AAB")"
open "$REPO/mobile/dist" 2>/dev/null || true
read -r -p "Press Enter to close…"
