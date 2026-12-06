"""Word timings for every vo_*.wav in a folder (Vosk). Writes <dir>/words_asr.json and prints a readable summary.
    python3 tools/asr.py assets/<episode>
Model: /tmp/asr/vosk-model-small-en-us-0.15 (see MOTION_STYLE.md for how to re-fetch it after a sandbox reset)."""
import glob, json, os, subprocess, sys
import imageio_ffmpeg
from vosk import Model, KaldiRecognizer, SetLogLevel
SetLogLevel(-1)
d = sys.argv[1]
m = Model('/tmp/asr/vosk-model-small-en-us-0.15'); FF = imageio_ffmpeg.get_ffmpeg_exe(); res = {}
for f in sorted(glob.glob(os.path.join(d, 'vo_*.wav'))):
    pcm = subprocess.run([FF, '-v', 'error', '-i', f, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], capture_output=True).stdout
    r = KaldiRecognizer(m, 16000); r.SetWords(True); out = []
    for k in range(0, len(pcm), 8000):
        if r.AcceptWaveform(pcm[k:k + 8000]): out += json.loads(r.Result()).get('result', [])
    out += json.loads(r.FinalResult()).get('result', [])
    name = os.path.basename(f); dur = len(pcm) / 32000
    res[name] = [[w['word'], round(w['start'], 3), round(w['end'], 3)] for w in out]
    print(f"{name} dur {dur:.2f}  speech {out[0]['start']:.2f}-{out[-1]['end']:.2f}  ::", ' '.join(f"{w['word']}@{w['start']:.2f}" for w in out))
json.dump(res, open(os.path.join(d, 'words_asr.json'), 'w'), indent=0)
