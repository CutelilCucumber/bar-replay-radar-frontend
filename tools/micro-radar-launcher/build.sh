#!/usr/bin/env bash
# Builds the launcher into dist/ (needs Go 1.22+) and copies it to the site's
# public/downloads/, which is where visitors get it. Commit that folder to publish.
set -euo pipefail
cd "$(dirname "$0")"
go vet ./... && go test ./...
mkdir -p dist ../../public/downloads
GOOS=windows GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags "-s -w" -o dist/micro-radar-launcher.exe .
GOOS=linux   GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags "-s -w" -o dist/micro-radar-launcher-linux-amd64 .
cp micro_radar_jump.lua dist/
( cd dist && sha256sum micro-radar-launcher.exe micro-radar-launcher-linux-amd64 micro_radar_jump.lua > SHA256SUMS )
cp dist/* ../../public/downloads/
ls -la dist
