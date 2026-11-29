#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -ms)" == "Darwin arm64" ]] || { echo "Build on an Apple Silicon Mac."; exit 1; }
base="$PWD/desktop"
mkdir -p "$base/build" "$base/dist"
stage=$(mktemp -d "$base/build/stage.XXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/image/QA Harness.app"
resources="$app/Contents/Resources"
runtime="$stage/runtime"
mkdir -p "$app/Contents/MacOS" "$resources" "$runtime/Example/qa" "$runtime/browsers"
swiftc -O -target arm64-apple-macos14.0 desktop/{Engine,Discovery,Authoring,History,Runner,Commands,CommandEditor,App}.swift -o "$app/Contents/MacOS/QA Harness"
ditto "$(command -v node)" "$runtime/node"
k6_archive="k6-v1.5.0-macos-arm64.zip"
k6_cache="$base/build/downloads"
mkdir -p "$k6_cache" "$runtime/k6"
if [[ ! -f "$k6_cache/$k6_archive" ]]; then
  curl --fail --location --retry 2 "https://github.com/grafana/k6/releases/download/v1.5.0/$k6_archive" -o "$stage/$k6_archive"
  mv "$stage/$k6_archive" "$k6_cache/$k6_archive"
fi
(cd "$k6_cache" && printf '%s  %s\n' 33c9c42c61e9e3daa31453e52b2754af4a473e60e86f9a08d836a121d13c10e3 "$k6_archive" | shasum -a 256 -c -)
unzip -p "$k6_cache/$k6_archive" k6-v1.5.0-macos-arm64/k6 > "$runtime/k6/k6"
chmod +x "$runtime/k6/k6"
curl --fail --location --retry 2 https://raw.githubusercontent.com/grafana/k6/v1.5.0/LICENSE.md -o "$runtime/k6/LICENSE.md"
bundle_download() {
  local url="$1" archive="$2" checksum="$3"
  if [[ ! -f "$k6_cache/$archive" ]]; then
    curl --fail --location --retry 2 "$url" -o "$stage/$archive"
    mv "$stage/$archive" "$k6_cache/$archive"
  fi
  (cd "$k6_cache" && printf '%s  %s\n' "$checksum" "$archive" | shasum -a 256 -c -)
  cp "$k6_cache/$archive" "$resources/$archive"
}
bundle_download https://github.com/zaproxy/zaproxy/releases/download/v2.17.0/ZAP_2.17.0_Crossplatform.zip \
  ZAP_2.17.0_Crossplatform.zip 94c8f767b1c2e94f0db66b3ae56514d5e3f5a728ee1b6c798e0c8fe2d61fbff0
bundle_download https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13%2B9/OpenJDK21U-jre_aarch64_mac_hotspot_21.0.13_9.tar.gz \
  OpenJDK21U-jre_aarch64_mac_hotspot_21.0.13_9.tar.gz 225bab0a09491ef06835488cd942f5d2befa9a0410a2484f0c8bbcf7506ec09a
node_license="$(dirname "$(command -v node)")/../LICENSE"
if [[ -f "$node_license" ]]; then cp "$node_license" "$runtime/NODE-LICENSE"; fi
cp -R qa/{fixtures,performance,pilot,scripts,tests,package.json,package-lock.json,playwright.config.ts} "$runtime/Example/qa/"
ditto "$(npm root -g)/npm" "$runtime/npm-package"
ln -s npm-package/bin/npm-cli.js "$runtime/npm"
cp desktop/{site,static-server,repo-playwright,zap-passive,listeners,package-run}.mjs "$runtime/Example/qa/"
(cd "$runtime/Example/qa" && npm ci --no-audit --no-fund)
cache="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/Library/Caches/ms-playwright}"
(cd "$runtime/Example/qa" && node node_modules/@playwright/test/cli.js install chromium --only-shell)
for name in chromium-headless-shell ffmpeg; do
  revision=$(node -p "require(process.argv[1]).browsers.find(x=>x.name===process.argv[2]).revision" "$runtime/Example/qa/node_modules/playwright-core/browsers.json" "$name")
  folder="${name//-/_}-$revision"
  ditto "$cache/$folder" "$runtime/browsers/$folder"
done
COPYFILE_DISABLE=1 tar -czf "$resources/runtime.tgz" -C "$runtime" .
shasum -a 256 "$resources/runtime.tgz" | cut -c1-16 > "$resources/runtime-id"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>QA Harness</string>
<key>CFBundleIdentifier</key><string>org.local.qaharness.desktop</string>
<key>CFBundleName</key><string>QA Harness</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>11</string>
<key>CFBundleShortVersionString</key><string>0.11.0</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>
PLIST
codesign --force --sign - "$app"
codesign --verify --strict "$app"
ln -s /Applications "$stage/image/Applications"
hdiutil create -quiet -volname "QA Harness" -srcfolder "$stage/image" -format UDZO "$stage/QA Harness.dmg"
mv "$stage/QA Harness.dmg" "$base/dist/QA Harness.dmg"
echo "Created $base/dist/QA Harness.dmg"
