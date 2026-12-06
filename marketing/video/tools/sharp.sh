#!/usr/bin/env bash
# SHARP delivery encodes from a high-res master: crisp like the 4K, small enough to upload in ~2 minutes.
#   bash tools/sharp.sh <master.mp4> <audio.wav|-> <out_prefix> [--motion]
# Writes <out_prefix>_1440.mp4 (~45 MB / 80 s) and <out_prefix>_1080.mp4.
# Audio is loudness-normalised to -16 LUFS / -1.5 dBTP. --motion drops -tune animation (for motion graphics).
set -euo pipefail
MASTER=$1; AUDIO=$2; OUT=$3; TUNE="-tune animation"
[[ "${4:-}" == "--motion" ]] && TUNE=""
FF=$(python3 -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())")
if [[ "$AUDIO" == "-" ]]; then AIN=(); AMAP=(-map 0:a?); else AIN=(-i "$AUDIO"); AMAP=(-map 1:a); fi
enc() { # size unsharp level crf maxrate abr suffix
  "$FF" -v error -stats -y -i "$MASTER" "${AIN[@]}" -map 0:v "${AMAP[@]}" \
    -vf "scale=$1:flags=lanczos:in_range=auto:out_range=tv,hqdn3d=2:1.5:6:4,unsharp=5:5:$2:5:5:0,format=yuv420p" \
    -color_range tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:v libx264 -preset slow $TUNE -profile:v high -level "$3" -g 60 -crf "$4" -maxrate "$5" -bufsize "$(( ${5%k} * 2 ))k" \
    -rc-lookahead 20 -refs 3 \
    -af "loudnorm=I=-16:TP=-1.5:LRA=11" -ar 48000 -c:a aac -b:a "$6" -movflags +faststart -shortest "${OUT}_$7.tmp.mp4"
  mv "${OUT}_$7.tmp.mp4" "${OUT}_$7.mp4"
  ls -la "${OUT}_$7.mp4"
}
enc 1440:2560 0.6 5.0 19 4500k 128k 1440
enc 1080:1920 0.7 4.2 20 2800k 112k 1080
