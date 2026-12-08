#!/bin/bash
# Rebuild everything the motion renderer needs after a sandbox reset (all of it lives outside git).
set -e
cd "$(dirname "$0")"
# 1. headless Chromium + puppeteer
mkdir -p /tmp/shot && (cd /tmp/shot && [ -d node_modules/puppeteer-core ] || (npm init -y >/dev/null && npm i -s @sparticuz/chromium@131 puppeteer-core@23))
[ -f /tmp/al2023/lib/libnss3.so ] || (node -e "const fs=require('fs'),z=require('zlib');fs.writeFileSync('/tmp/al2023.tar',z.brotliDecompressSync(fs.readFileSync('/tmp/shot/node_modules/@sparticuz/chromium/bin/al2023.tar.br')))" && mkdir -p /tmp/al2023 && tar -xf /tmp/al2023.tar -C /tmp/al2023)
# 2. brand fonts
mkdir -p /tmp/fonts && cd /tmp/fonts && for p in schibsted-grotesk instrument-sans; do
  [ -d fontsource-variable-$p ] || (npm pack -q @fontsource-variable/$p >/dev/null && mkdir -p fontsource-variable-$p && tar -xzf fontsource-variable-$p-*.tgz -C fontsource-variable-$p --strip-components=1); done
cd - >/dev/null
# 3. example assets (fonts, logo, orb frames)
A=examples/assets; mkdir -p $A/orb
cp /tmp/fonts/fontsource-variable-schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2 /tmp/fonts/fontsource-variable-instrument-sans/files/instrument-sans-latin-wght-normal.woff2 $A/
cp ../../../Frontend/assets/images/Revluma-logo.png $A/
FF=$(python3 -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())")
[ -f $A/orb/072.jpg ] || $FF -v error -y -t 2.4 -i ../../../Frontend/assets/videos/rev-intell-orb-1080.mp4 -vf "fps=30,scale=900:900" -q:v 2 $A/orb/%03d.jpg
echo "motion setup ok. Render: LD_LIBRARY_PATH=/tmp/al2023/lib:/tmp node render.cjs examples/style_test.html out.mp4"
