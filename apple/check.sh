#!/bin/sh
set -eu
cd "$(dirname "$0")"
swift build
check=$(mktemp -d)
trap 'rm -rf "$check"' EXIT
swiftc -D DEBUG -parse-as-library Sources/BelowYourMeans/Service.swift Tests/BelowYourMeansTests/EntryTests.swift -o "$check/check"
"$check/check"
