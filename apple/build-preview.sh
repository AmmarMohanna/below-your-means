#!/bin/sh
# Build an ad hoc Mac preview that only uses the local sample Worker.
set -eu
cd "$(dirname "$0")"
swift build -c debug
bundle="../build/BelowYourMeans Preview.app"
mkdir -p "$bundle/Contents/MacOS"
cp "$(swift build -c debug --show-bin-path)/BelowYourMeans" "$bundle/Contents/MacOS/BelowYourMeans"
cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>BelowYourMeans Preview</string>
<key>CFBundleExecutable</key><string>BelowYourMeans</string>
<key>CFBundleIdentifier</key><string>ai.ammarmohanna.BelowYourMeans.preview</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>BYMLocalURL</key><string>http://127.0.0.1:8793</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
plutil -lint "$bundle/Contents/Info.plist"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
