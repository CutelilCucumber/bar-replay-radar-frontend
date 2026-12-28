#!/usr/bin/env bash
# Builds release binaries into dist/ (needs Go 1.22+). Upload them to a GitHub release
# of this repo; the site's "Micro Radar launcher" link points at releases/latest.
set -euo pipefail
cd "$(dirname "$0")"
go vet ./... && go test ./...
mkdir -p dist
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o dist/micro-radar-launcher.exe .
GOOS=linux   GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o dist/micro-radar-launcher-linux-amd64 .
cp micro_radar_jump.lua dist/
( cd dist && sha256sum micro-radar-launcher.exe micro-radar-launcher-linux-amd64 micro_radar_jump.lua > SHA256SUMS )
ls -la dist
