#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
source_icon="$root/public/tavern-harness-logo.png"
iconset="$root/build/tavern-harness.iconset"
prepared_icon="$root/build/tavern-harness-icon-white.png"
output="$root/build/tavern-harness.icns"
rm -rf "$iconset" "$prepared_icon"
mkdir -p "$iconset"
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i color=c=white:s=1024x1024 \
  -i "$source_icon" \
  -filter_complex "[1:v]scale=900:900:force_original_aspect_ratio=decrease[logo];[0:v][logo]overlay=(W-w)/2:(H-h)/2:format=auto" \
  -frames:v 1 "$prepared_icon"
for spec in "16 icon_16x16.png" "32 icon_16x16@2x.png" "32 icon_32x32.png" "64 icon_32x32@2x.png" "128 icon_128x128.png" "256 icon_128x128@2x.png" "256 icon_256x256.png" "512 icon_256x256@2x.png" "512 icon_512x512.png" "1024 icon_512x512@2x.png"; do
  size="${spec%% *}"
  name="${spec#* }"
  sips -z "$size" "$size" "$prepared_icon" --out "$iconset/$name" >/dev/null
done
iconutil -c icns "$iconset" -o "$output"
rm -rf "$iconset" "$prepared_icon"
