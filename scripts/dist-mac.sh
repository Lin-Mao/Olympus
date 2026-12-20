#!/bin/bash
# Local Apple Silicon build. Keep native helpers and the Swift script on disk.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(node -p 'process.platform + "-" + process.arch')" != darwin-arm64 ]]; then
  echo 'Use arm64 Node.js on an Apple Silicon Mac.' >&2
  exit 1
fi

name=$(node -p 'require("./package.json").productName')
version=$(node -p 'require("./package.json").version')
bundle_id=com.maolin.olympus
filename="$name-$version-arm64.dmg"
stage=$(mktemp -d "${TMPDIR:-/tmp}/olympus-build.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/volume/$name.app"
contents="$app/Contents"
resources="$contents/Resources"
frameworks="$contents/Frameworks"
electron=node_modules/electron/dist

# Electron downloads its distribution on first use.
node -e 'require("electron")'
mkdir -p "$stage/volume"
ditto "$electron/Electron.app" "$app"
cp "$electron/LICENSE" "$resources/LICENSE.electron.txt"
cp "$electron/LICENSES.chromium.html" "$resources/"
rm "$resources/default_app.asar" "$resources/electron.icns"
mv "$contents/MacOS/Electron" "$contents/MacOS/$name"
plist="$contents/Info.plist"
plutil -remove ElectronAsarIntegrity "$plist"
for key in CFBundleName CFBundleDisplayName CFBundleExecutable; do
  plutil -replace "$key" -string "$name" "$plist"
done
plutil -replace CFBundleIdentifier -string "$bundle_id" "$plist"
plutil -replace CFBundleShortVersionString -string "$version" "$plist"
plutil -replace CFBundleVersion -string "$version" "$plist"
plutil -replace CFBundleIconFile -string olympus.icns "$plist"

icons="$stage/olympus.iconset"
mkdir "$icons"
for size in 16 32 128 256 512; do
  base="$icons/icon_${size}x${size}"
  sips -Z "$size" assets/olympus.png --out "$base.png" >/dev/null
  sips -Z "$((size*2))" assets/olympus.png --out "$base@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$resources/olympus.icns"

# Stage only the application and locked production dependencies. The prebuilt
# PTY works with Electron via Node-API and needs an executable spawn-helper.
mkdir "$resources/app"
cp -R assets src package.json package-lock.json "$resources/app/"
(
  cd "$resources/app"
  npm ci --omit=dev --include=optional --ignore-scripts --no-audit --no-fund --prefer-offline
  rm -rf package-lock.json node_modules/{.bin,.package-lock.json}
  cd node_modules
  rm -rf node-pty/{deps,third_party,prebuilds/{win32-*,darwin-x64}}
  chmod 755 node-pty/prebuilds/darwin-arm64/spawn-helper
  # The preview protocol serves only Mermaid's standalone browser bundle.
  test -s mermaid/dist/mermaid.min.js
  find mermaid/dist -mindepth 1 -maxdepth 1 ! -name mermaid.min.js -exec rm -rf {} +
  for binary in node-pty/prebuilds/darwin-arm64/{spawn-helper,pty.node} @anthropic-ai/claude-agent-sdk-darwin-arm64/claude; do
    lipo -verify_arch arm64 "./$binary"
  done
)

# Sign inside out. Keep the original signature on the SDK's Claude executable.
sign_bundle() { codesign --force --sign - --timestamp=none "$1"; }
for helper in "$frameworks"/Electron\ Helper*.app; do
  old=$(basename "$helper" .app)
  new="$name${old#Electron}"
  mv "$helper/Contents/MacOS/$old" "$helper/Contents/MacOS/$new"
  plutil -replace CFBundleName -string "$new" "$helper/Contents/Info.plist"
  plutil -replace CFBundleExecutable -string "$new" "$helper/Contents/Info.plist"
  plutil -replace CFBundleIdentifier -string "$bundle_id.helper" "$helper/Contents/Info.plist"
  mv "$helper" "$frameworks/$new.app"
  sign_bundle "$frameworks/$new.app"
done
for framework in "$frameworks"/*.framework; do sign_bundle "$framework"; done
sign_bundle "$app"
codesign --verify --deep --strict "$app"
test "$(lipo -archs "$contents/MacOS/$name")" = arm64

ln -s /Applications "$stage/volume/Applications"
# The window people drag from: its size, icon positions and background (scripts/dmg-window.py).
mkdir "$stage/volume/.background"
cp assets/dmg/background.tiff "$stage/volume/.background/"
cp assets/dmg/DS_Store "$stage/volume/.DS_Store"
cp "$resources/olympus.icns" "$stage/volume/.VolumeIcon.icns"
# The volume shows its own icon only if its root is marked, which needs a writable image first.
hdiutil create -quiet -volname "$name" -srcfolder "$stage/volume" -fs HFS+ -format UDRW "$stage/writable.dmg"
mkdir "$stage/mount"
hdiutil attach -quiet -nobrowse -noautoopen -mountpoint "$stage/mount" "$stage/writable.dmg"
trap 'hdiutil detach -quiet -force "$stage/mount" 2>/dev/null || true; rm -rf "$stage"' EXIT
SetFile -a C "$stage/mount"
# Spotlight may still be looking at the new volume; give it a moment.
for try in 1 2 3 4 5 6 7 8 9 10; do
  hdiutil detach -quiet "$stage/mount" && break
  if [[ $try = 10 ]]; then echo 'Could not eject the temporary disk image.' >&2; exit 1; fi
  sleep 2
done
hdiutil convert -quiet "$stage/writable.dmg" -format UDZO -o "$stage/$filename"
hdiutil verify -quiet "$stage/$filename"
mkdir -p dist
# An installer of this app that was opened from here and never ejected is an older build by now. It
# has the same disk name, and Finder finds the window's background by that name: the new installer
# would show the old one's picture, and the old app would be the one in the window you look at first.
# So put those disks away. One that is in use stays.
hdiutil info | awk -v from="$PWD/dist/$name-" '
  /^image-path/ { mine = index($0, from) > 0 }
  mine && /^\/dev\/disk/ { print $1; mine = 0 }' | while read -r disk; do
  hdiutil detach -quiet "$disk" 2>/dev/null ||
    echo "An installer of an older build is still open and in use ($disk). Eject it in Finder before opening the new one: until then the new one shows the old window." >&2
done
mv "$stage/$filename" "dist/$filename"
echo "Built dist/$filename"
