#!/usr/bin/env bash
# Build the Linux packages (.AppImage + .deb) and attach them to the GitHub
# release for the current version. Run it in Linux or WSL (Ubuntu), from a copy
# of the project on the LINUX filesystem (for example ~/omcomium), not /mnt/c.
#
#   ./scripts/release-linux.sh "What changed"
#
# Publish the Windows release first (.\scripts\release.ps1); this script adds
# the Linux files to that same release, or creates the release if it is missing.
# Needs: node 22+, npm, the GitHub CLI (gh auth login), and dpkg/fakeroot for the .deb.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="omcho-root/omcomium"
NOTES="${1:-Bug fixes and improvements.}"
VERSION="$(node -p "require('./package.json').version")"
TAG="v$VERSION"

command -v gh >/dev/null || { echo "Install the GitHub CLI first: https://cli.github.com" >&2; exit 1; }
echo "Building Omcomium $VERSION for Linux..."
npm install
if ! npm run build:linux; then
  # The .deb step needs Debian tools and often fails on Arch/Fedora. The AppImage is enough.
  echo "Full build failed (probably the .deb). Building the AppImage only..."
  npx electron-builder --linux AppImage
fi

shopt -s nullglob
FILES=(dist/Omcomium-Browser-"$VERSION"-*.AppImage dist/Omcomium-Browser-"$VERSION"-*.deb)
[ ${#FILES[@]} -gt 0 ] || { echo "No Linux packages found in dist/" >&2; exit 1; }

if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  echo "Adding files to existing release $TAG..."
  gh release upload "$TAG" "${FILES[@]}" --repo "$REPO" --clobber
else
  echo "Creating release $TAG..."
  gh release create "$TAG" "${FILES[@]}" --repo "$REPO" --title "Omcomium $VERSION" --notes "$NOTES"
fi
echo "Done. Linux users can now install or update to $VERSION."
