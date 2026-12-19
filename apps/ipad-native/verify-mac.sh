#!/bin/sh
# Run with /bin/sh on a Mac with Xcode and the matching iOS SDK. No signing or upload.
set -eu
cd "$(dirname "$0")"
if [ "$(uname)" != Darwin ]; then echo '需要 macOS + Xcode。' >&2; exit 2; fi
mkdir -p .build
xcrun swiftc Sources/Wire.swift Tests/main.swift -o .build/WireCheck
.build/WireCheck
xcodebuild -project CampusDesk.xcodeproj -scheme CampusDesk \
  -destination 'generic/platform=iOS' -configuration Debug \
  -derivedDataPath "$PWD/.build/DerivedData" \
  -clonedSourcePackagesDirPath "$PWD/.build/Packages" \
  CODE_SIGNING_ALLOWED=NO build
