#!/usr/bin/env bash
#
# Copy the existing Cirqle Desktop installers to the public releases repository.
#
#   bash scripts/mirror-desktop-releases.sh          dry run: shows what it would copy, changes nothing
#   bash scripts/mirror-desktop-releases.sh --run    copies
#
# Why: the installers are release assets on cirqle-888/cirqle-app. When that
# repository goes private nobody can download them without a GitHub login. This
# copies the releases below, with the same tags and the same file names, to
# cirqle-888/cirqle-desktop-releases, which stays public.
#
# Run it WHILE cirqle-app is still public or while you are signed in to gh as
# someone who can read it. Needs only `gh`, signed in as an owner of both
# repositories (gh auth status). Safe to run again: a file that is already
# there is replaced with the same file.
#
# To copy other releases:  TAGS="desktop-v0.13.0 desktop-v0.14.0" bash scripts/mirror-desktop-releases.sh --run

set -euo pipefail

SOURCE="${SOURCE:-cirqle-888/cirqle-app}"
TARGET="${TARGET:-cirqle-888/cirqle-desktop-releases}"
TAGS="${TAGS:-desktop-v0.14.0 desktop-v0.14.1}"

RUN=0
case "${1:-}" in
  --run) RUN=1 ;;
  "") ;;
  *) echo "Unknown option: $1 (the only option is --run)"; exit 2 ;;
esac

command -v gh >/dev/null || { echo "The GitHub CLI (gh) is not installed. https://cli.github.com"; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh is not signed in. Run: gh auth login"; exit 1; }
gh repo view "$TARGET" >/dev/null 2>&1 || {
  echo "Cannot see $TARGET. Create it first (public, with a README), then run this again."
  exit 1
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

[ "$RUN" = 1 ] && echo "Copying from $SOURCE to $TARGET" || echo "DRY RUN: nothing will be changed. Add --run to copy."
echo

for TAG in $TAGS; do
  if ! gh release view "$TAG" --repo "$SOURCE" >/dev/null 2>&1; then
    echo "$TAG: no such release on $SOURCE"
    exit 1
  fi
  TITLE="$(gh release view "$TAG" --repo "$SOURCE" --json name --jq '.name')"
  ASSETS="$(gh release view "$TAG" --repo "$SOURCE" --json assets --jq '.assets[] | "\(.name)\t\(.size)"')"
  if [ -z "$ASSETS" ]; then
    echo "$TAG: the release on $SOURCE has no files"
    exit 1
  fi

  echo "$TAG  (${TITLE:-no title})"
  while IFS=$'\t' read -r NAME SIZE; do
    echo "   $NAME  ($((SIZE / 1024 / 1024)) MB)"
  done <<< "$ASSETS"

  if [ "$RUN" != 1 ]; then
    if gh release view "$TAG" --repo "$TARGET" >/dev/null 2>&1; then
      echo "   would add these files to the release that already exists on $TARGET"
    else
      echo "   would create the release on $TARGET and add these files"
    fi
    echo
    continue
  fi

  mkdir -p "$WORK/$TAG"
  gh release download "$TAG" --repo "$SOURCE" --dir "$WORK/$TAG" --clobber
  if ! gh release view "$TAG" --repo "$TARGET" >/dev/null 2>&1; then
    gh release create "$TAG" --repo "$TARGET" \
      --title "${TITLE:-Cirqle Desktop ${TAG#desktop-v}}" \
      --notes "Cirqle Desktop ${TAG#desktop-v}. Install steps: https://app.cirqle.work/download"
  fi
  gh release upload "$TAG" "$WORK/$TAG"/* --repo "$TARGET" --clobber

  # Every file must now be on the target, at the same size.
  COPIED="$(gh release view "$TAG" --repo "$TARGET" --json assets --jq '.assets[] | "\(.name)\t\(.size)"')"
  while IFS=$'\t' read -r NAME SIZE; do
    if ! grep -qxF "$(printf '%s\t%s' "$NAME" "$SIZE")" <<< "$COPIED"; then
      echo "   $NAME did not arrive whole on $TARGET. Run this again."
      exit 1
    fi
    echo "   copied: https://github.com/$TARGET/releases/download/$TAG/$NAME"
  done <<< "$ASSETS"
  rm -rf "${WORK:?}/$TAG"
  echo
done

[ "$RUN" = 1 ] && echo "Done." || echo "Dry run finished. Nothing was changed."
