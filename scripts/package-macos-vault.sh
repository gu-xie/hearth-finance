#!/usr/bin/env bash
# Package a compiled macOS `hearth-vault` binary into `Hearth Vault.app` (and optionally a `.dmg`).
#
# Usage:
#   scripts/package-macos-vault.sh app --binary PATH --version VER --out-dir DIR
#   scripts/package-macos-vault.sh dmg --app PATH --out PATH
set -euo pipefail

SUBCMD="${1:-}"
shift || true

BUNDLE_ID="app.hearthmoney.vault"
APP_NAME="Hearth Vault"
EXEC_NAME="hearth-vault"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ICON_SRC="${REPO_ROOT}/design/brand/hearth-money-icon.png"

build_icns() {
  local src_png="$1"
  local out_icns="$2"
  local tmp_dir
  tmp_dir="$(mktemp -d -t hearth-iconset)"
  local iconset="${tmp_dir}/AppIcon.iconset"
  mkdir -p "${iconset}"

  sips -z 16 16     "${src_png}" --out "${iconset}/icon_16x16.png" >/dev/null
  sips -z 32 32     "${src_png}" --out "${iconset}/icon_16x16@2x.png" >/dev/null
  sips -z 32 32     "${src_png}" --out "${iconset}/icon_32x32.png" >/dev/null
  sips -z 64 64     "${src_png}" --out "${iconset}/icon_32x32@2x.png" >/dev/null
  sips -z 128 128   "${src_png}" --out "${iconset}/icon_128x128.png" >/dev/null
  sips -z 256 256   "${src_png}" --out "${iconset}/icon_128x128@2x.png" >/dev/null
  sips -z 256 256   "${src_png}" --out "${iconset}/icon_256x256.png" >/dev/null
  sips -z 512 512   "${src_png}" --out "${iconset}/icon_256x256@2x.png" >/dev/null
  sips -z 512 512   "${src_png}" --out "${iconset}/icon_512x512.png" >/dev/null
  sips -z 1024 1024 "${src_png}" --out "${iconset}/icon_512x512@2x.png" >/dev/null

  iconutil -c icns "${iconset}" -o "${out_icns}"
  rm -rf "${tmp_dir}"
}

case "${SUBCMD}" in
  app)
    BINARY=""
    VERSION=""
    OUT_DIR=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --binary) BINARY="$2"; shift 2 ;;
        --version) VERSION="$2"; shift 2 ;;
        --out-dir) OUT_DIR="$2"; shift 2 ;;
        *) echo "Unknown arg: $1" >&2; exit 1 ;;
      esac
    done
    : "${BINARY:?--binary is required}"
    : "${VERSION:?--version is required}"
    : "${OUT_DIR:?--out-dir is required}"
    test -f "${BINARY}" || { echo "Binary not found: ${BINARY}" >&2; exit 1; }
    test -f "${ICON_SRC}" || { echo "Icon not found: ${ICON_SRC}" >&2; exit 1; }

    CLEAN_VERSION="${VERSION#v}"
    APP_DIR="${OUT_DIR}/${APP_NAME}.app"
    rm -rf "${APP_DIR}"
    mkdir -p "${APP_DIR}/Contents/MacOS" "${APP_DIR}/Contents/Resources"

    cp "${BINARY}" "${APP_DIR}/Contents/MacOS/${EXEC_NAME}"
    chmod 755 "${APP_DIR}/Contents/MacOS/${EXEC_NAME}"
    build_icns "${ICON_SRC}" "${APP_DIR}/Contents/Resources/AppIcon.icns"

    cat > "${APP_DIR}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleExecutable</key>
  <string>${EXEC_NAME}</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${CLEAN_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${CLEAN_VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSLocalNetworkUsageDescription</key>
  <string>Hearth Vault connects to AI servers on your local network (such as Ollama, LM Studio, llama.cpp, or vLLM) when you scan or configure a LAN endpoint.</string>
  <key>NSBonjourServices</key>
  <array>
    <string>_http._tcp</string>
    <string>_ollama._tcp</string>
  </array>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
EOF
    echo "Packaged ${APP_DIR} (version ${CLEAN_VERSION})"
    ;;

  dmg)
    APP_PATH=""
    OUT_DMG=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --app) APP_PATH="$2"; shift 2 ;;
        --out) OUT_DMG="$2"; shift 2 ;;
        *) echo "Unknown arg: $1" >&2; exit 1 ;;
      esac
    done
    : "${APP_PATH:?--app is required}"
    : "${OUT_DMG:?--out is required}"
    test -d "${APP_PATH}" || { echo "App bundle not found: ${APP_PATH}" >&2; exit 1; }

    STAGE_DIR="$(mktemp -d -t hearth-dmg-stage)"
    trap 'rm -rf "${STAGE_DIR}"' EXIT
    COPYFILE_DISABLE=1 ditto "${APP_PATH}" "${STAGE_DIR}/${APP_NAME}.app"
    ln -s /Applications "${STAGE_DIR}/Applications"
    rm -f "${OUT_DMG}"
    mkdir -p "$(dirname "${OUT_DMG}")"

    COPYFILE_DISABLE=1 hdiutil create \
      -volname "${APP_NAME}" \
      -srcfolder "${STAGE_DIR}" \
      -ov \
      -format UDZO \
      -imagekey zlib-level=9 \
      "${OUT_DMG}"
    echo "Created ${OUT_DMG}"
    ;;

  *)
    echo "Usage: $0 {app|dmg} ..." >&2
    exit 1
    ;;
esac
