#!/usr/bin/env bash
# Install (or update) Omcomium Browser on Linux from the latest GitHub release.
#   curl -fsSL https://raw.githubusercontent.com/omcho-root/omcomium/main/scripts/install-linux.sh | bash
#
# Debian/Ubuntu/Mint: installs the .deb with apt (asks for sudo).
# Arch/Manjaro/etc.:  installs fuse2 via pacman, then the AppImage.
# Other distros:      installs the AppImage under ~/.local and adds a menu entry.
# Force the AppImage on any distro with:  ... | bash -s -- --appimage
set -euo pipefail

REPO="omcho-root/omcomium"
FORCE_APPIMAGE=0
[ "${1:-}" = "--appimage" ] && FORCE_APPIMAGE=1

case "$(uname -m)" in
  x86_64|amd64) ARCH_RE='x64|amd64|x86_64' ;;
  *) echo "Omcomium is only built for 64-bit Intel/AMD (x86_64) Linux so far." >&2; exit 1 ;;
esac

need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing '$1'. Please install it and run this again." >&2; exit 1; }; }
need curl

echo "Looking up the latest Omcomium release..."
JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$REPO/releases/latest")"
# Pick out asset download links without needing jq.
URLS="$(printf '%s' "$JSON" | grep -o '"browser_download_url": *"[^"]*"' | sed 's/.*"\(https[^"]*\)"/\1/')"
DEB_URL="$(printf '%s\n' "$URLS" | grep -iE "\.deb$" | grep -iE "$ARCH_RE" | head -n1 || true)"
IMG_URL="$(printf '%s\n' "$URLS" | grep -iE "\.AppImage$" | grep -iE "$ARCH_RE" | head -n1 || true)"

if [ "$FORCE_APPIMAGE" = 0 ] && [ -n "$DEB_URL" ] && command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1; then
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
  echo "Downloading $(basename "$DEB_URL")..."
  curl -fL --progress-bar -o "$TMP/omcomium.deb" "$DEB_URL"
  echo "Installing with apt (you may be asked for your password)..."
  sudo apt-get install -y "$TMP/omcomium.deb"
  echo "Done. Start Omcomium from your applications menu."
  exit 0
fi

[ -n "$IMG_URL" ] || { echo "No Linux download found in the latest release yet." >&2; exit 1; }
DIR="$HOME/.local/share/omcomium"; APPS="$HOME/.local/share/applications"
mkdir -p "$DIR" "$APPS" "$HOME/.local/bin"
# AppImages need FUSE 2. Arch does not ship it by default.
if command -v pacman >/dev/null 2>&1 && ! pacman -Qq fuse2 >/dev/null 2>&1; then
  echo "Arch Linux detected: installing fuse2 (needed by AppImages, asks for your password)..."
  sudo pacman -S --needed --noconfirm fuse2
fi
echo "Downloading $(basename "$IMG_URL")..."
curl -fL --progress-bar -o "$DIR/Omcomium.AppImage.part" "$IMG_URL"
mv "$DIR/Omcomium.AppImage.part" "$DIR/Omcomium.AppImage"
chmod +x "$DIR/Omcomium.AppImage"
ICON="$HOME/.local/share/icons/omcomium.png"
mkdir -p "$(dirname "$ICON")"
curl -fsSL -o "$ICON" "https://raw.githubusercontent.com/$REPO/main/build/icon.png" || true
ln -sf "$DIR/Omcomium.AppImage" "$HOME/.local/bin/omcomium"
cat > "$APPS/omcomium.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=Omcomium Browser
Comment=Fast, private browser
Icon=$ICON
Exec=$DIR/Omcomium.AppImage --no-sandbox %U
Terminal=false
Categories=Network;WebBrowser;
MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;
StartupNotify=true
StartupWMClass=Omcomium Browser
DESK
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true
echo "Done. Start Omcomium from your applications menu, or run: omcomium"
echo "(If 'omcomium' is not found, add ~/.local/bin to your PATH.)"
