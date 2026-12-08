"""Soundtrack for motion film m01 ("The sale didn't just disappear").

Original score + SFX synthesised from scratch with numpy (no samples, no licences), VO placed on the same
clock the visuals use (films/m01_sale.html, object W), music side-chained under the voice.

    python3 motion/films/m01_audio.py            # -> out/m01/m01_mix.wav (48 kHz stereo)

Score: 120 BPM, C major / A minor.
  0.0 - 6.3   ARRIVAL       airy Cmaj9 pad, glassy plucks
  6.3 - 12.4  JOURNEY       Fmaj7 / Am7 / G6 with soft kick, ticks, bass pulse
  12.41       BREAK         hard cut to silence + restrained impact
  12.6 - 20   INTERRUPTION  low drone, muffled heartbeat, deep tone on "wrong"
  20 - 30.1   QUESTION      clock pulse + bass ostinato, stop-hit on WHY?, riser into the reveal
  30.13 - 45  REVEAL        bright hit, full warm progression, four-on-the-floor, bell on the logo
"""
import os, subprocess, sys, wave
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))          # marketing/video
sys.path.insert(0, ROOT)
import cine  # noqa: E402  (sfx library)

SR = 48000
DUR = 45.0
N = int(DUR * SR)
BEAT = 0.5

# VO clip -> start time (s). Must match W in m01_sale.html.
VO = {'vo_01': 0.40, 'vo_02': 3.45, 'vo_03': 11.90, 'vo_04': 15.95, 'vo_05': 20.00,
      'vo_06': 23.70, 'vo_07': 29.50, 'vo_08': 32.50}
W = dict(buying=8.19, nt=12.41, wrong=18.62, why1=22.70, understand1=24.51, why2=30.13, revluma=30.46)


def mtof(m):
    return 440.0 * 2 ** ((m - 69) / 12)


NOTE = {n: i for i, n in enumerate(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'])}


def nm(s):  # 'E4' -> midi
    return NOTE[s[:-1]] + 12 * (int(s[-1]) + 1)


class Bus:
    def __init__(self):
        self.L = np.zeros(N + SR * 4, np.float32)
        self.R = np.zeros(N + SR * 4, np.float32)

    def add(self, x, t, gain=1.0, pan=0.0):
        i = int(t * SR)
        if i >= N or len(x) == 0:
            return
        if i < 0:
            x, i = x[-i:], 0
        x = x[: len(self.L) - i] * gain
        a = (pan + 1) * np.pi / 4
        self.L[i:i + len(x)] += x * np.cos(a)
        self.R[i:i + len(x)] += x * np.sin(a)

    def arr(self):
        return np.stack([self.L[:N], self.R[:N]])


def env(n, a, r, hold=None):
    t = np.arange(n) / SR
    e = np.minimum(1, t / max(a, 1e-4))
    if hold is None:
        e *= np.exp(-np.maximum(0, t - a) / max(r, 1e-4))
    else:
        e *= np.clip(1 - (t - hold) / max(r, 1e-4), 0, 1) if True else 1
    return e


def adsr(n, a, rel):
    t = np.arange(n) / SR
    d = n / SR
    return np.minimum(1, t / a) * np.clip((d - t) / rel, 0, 1)


def pad(notes, dur, bright=0.5, detune=0.12, seed=0, a=0.8, rel=1.0):
    """warm additive 'saw' pad; brightness = harmonic roll-off"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    out = np.zeros(n, np.float32)
    r = np.random.default_rng(seed)
    p = 2.4 - 1.4 * bright
    for m in notes:
        f0 = mtof(m)
        for dv in (-detune, 0, detune):
            f = f0 * 2 ** (dv / 12)
            ph = r.uniform(0, 6.28)
            for k in range(1, 9):
                if f * k > 9000:
                    break
                out += (1 / k ** p) * np.sin(2 * np.pi * f * k * t + ph * k)
    lfo = 1 + 0.06 * np.sin(2 * np.pi * 0.23 * t + seed)
    return out * adsr(n, a, rel) * lfo / (len(notes) * 3)


def pluck(m, dur=1.2, bright=0.6, decay=0.35):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = mtof(m)
    x = np.sin(2 * np.pi * f * t + bright * 1.6 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t / 0.08))
    x += 0.25 * np.sin(2 * np.pi * f * 3 * t) * np.exp(-t / 0.05)
    return x * np.minimum(1, t / 0.002) * np.exp(-t / decay)


def bell(m, dur=3.5):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = mtof(m)
    x = np.zeros(n)
    for ratio, amp, dec in [(1, 1, 1.6), (2.0, .35, .9), (2.76, .3, .7), (5.4, .12, .35), (8.93, .05, .2)]:
        x += amp * np.sin(2 * np.pi * f * ratio * t) * np.exp(-t / dec)
    return x * np.minimum(1, t / 0.003) * 0.5


def kick(gain=1.0, soft=False):
    n = int(0.45 * SR)
    t = np.arange(n) / SR
    f = (95 if soft else 120) * np.exp(-t * 28) + 46
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / (0.16 if soft else 0.22))
    if not soft:
        x += 0.15 * np.random.default_rng(1).standard_normal(n) * np.exp(-t / 0.004)
    return x * gain


def hat(seed=0, dec=0.03):
    n = int(0.12 * SR)
    x = np.random.default_rng(seed).standard_normal(n + 1)
    x = np.diff(np.diff(np.r_[x, 0]))[:n]
    t = np.arange(n) / SR
    return x * np.exp(-t / dec) * 0.25


def bass(m, dur, gain=1.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = mtof(m)
    x = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t) + 0.1 * np.sin(6 * np.pi * f * t)
    return x * adsr(n, 0.01, min(0.12, dur * 0.4)) * gain


def lowpass_fft(x, cutoff):
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    X *= 1 / np.sqrt(1 + (f / cutoff) ** 4)
    return np.fft.irfft(X, len(x)).astype(np.float32)


def noise_swell(dur, seed=0, f0=300, f1=6000):
    """filtered noise rising in brightness (block-wise FFT lowpass)"""
    n = int(dur * SR)
    x = np.random.default_rng(seed).standard_normal(n).astype(np.float32)
    out = np.zeros(n, np.float32)
    B = 4096
    win = np.hanning(B * 2)
    for i in range(0, n, B):
        seg = x[max(0, i - B // 2): i + B + B // 2]
        cf = f0 * (f1 / f0) ** (i / n)
        y = lowpass_fft(seg, cf)
        a = i - max(0, i - B // 2)
        out[i:i + B] += y[a:a + B][: n - i]
    t = np.arange(n) / SR
    return out * (t / t[-1]) ** 2.2 * 0.35


def reverb_ir(sec=2.4, seed=3):
    n = int(sec * SR)
    t = np.arange(n) / SR
    r = np.random.default_rng(seed)
    irs = []
    for c in range(2):
        ir = r.standard_normal(n) * np.exp(-t / (sec / 6.5))
        ir = lowpass_fft(ir, 5200)
        ir[: int(0.012 * SR)] = 0
        irs.append(ir / np.sqrt((ir ** 2).sum()))
    return irs


def convolve(x, ir):
    L = len(x) + len(ir) - 1
    nf = 1 << (L - 1).bit_length()
    y = np.fft.irfft(np.fft.rfft(x, nf) * np.fft.rfft(ir, nf), nf)[:len(x)]
    return y.astype(np.float32)


def read_vo(name):
    ff = subprocess.run([sys.executable, '-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'],
                        capture_output=True, text=True).stdout.strip()
    raw = subprocess.run([ff, '-v', 'error', '-i', os.path.join(ROOT, 'assets', 'm01', name + '.wav'),
                          '-ar', str(SR), '-ac', '1', '-f', 'f32le', '-'], capture_output=True).stdout
    return np.frombuffer(raw, np.float32).copy()


# ============================================================ MUSIC
mus = Bus()     # dry music
send = Bus()    # reverb send

def place(x, t, g=1.0, pan=0.0, wet=0.35):
    mus.add(x, t, g, pan)
    send.add(x, t, g * wet, pan)

C = lambda *s: [nm(x) for x in s]

# ---- ARRIVAL 0-6.3: airy pad, glassy plucks
place(pad(C('C3', 'G3', 'B3', 'D4', 'E4'), 6.6, bright=0.35, seed=1, a=2.2, rel=0.8), 0.0, 0.32, 0, 0.6)
r = np.random.default_rng(7)
for k, (t, m) in enumerate([(2.0, 'E5'), (2.75, 'B5'), (3.5, 'G5'), (3.95, 'D6'), (4.2, 'B5'), (4.45, 'G5'), (4.7, 'E5'), (5.25, 'D6')]):
    place(pluck(nm(m), 1.6, 0.4, 0.5), t, 0.07, r.uniform(-0.5, 0.5), 0.8)

# ---- JOURNEY 6.3-12.41: progression, soft kick, offbeat ticks, bass pulse
J0, CUT = 6.3, W['nt']
for i, (ch, root) in enumerate([(C('F3', 'A3', 'C4', 'E4'), 'F2'), (C('A2', 'E3', 'G3', 'C4'), 'A1'), (C('G2', 'D3', 'E3', 'B3'), 'G1')]):
    t0 = J0 + i * 2.0
    d = 2.0 if i < 2 else CUT - t0
    place(pad(ch, d + 0.05, bright=0.5, seed=10 + i, a=0.25, rel=0.15), t0, 0.26, 0, 0.4)
    for b in range(int(d / BEAT + 0.01)):
        place(bass(nm(root) + 12, 0.22, 1), t0 + b * BEAT + 0.25, 0.10, 0, 0.05)
nb = int((CUT - J0) / BEAT + 0.01)
for b in range(nb):
    t = J0 + b * BEAT
    place(kick(1, soft=True), t, 0.30 if b % 2 == 0 else 0.20, 0, 0.05)
    place(hat(b, 0.025), t + 0.25, 0.10, 0.25, 0.1)
    if b >= 4:
        place(hat(b + 99, 0.012), t + 0.125, 0.04, -0.3, 0.1)
        place(hat(b + 199, 0.012), t + 0.375, 0.04, 0.3, 0.1)
# arp on the journey (C major pentatonic), stops dead at the cut
arp = C('C5', 'E5', 'G5', 'A5', 'G5', 'E5', 'D5', 'G5')
for k in range(int((CUT - 7.3) / 0.25)):
    place(pluck(arp[k % len(arp)], 0.6, 0.5, 0.18), 7.3 + k * 0.25, 0.045, 0.4 * np.sin(k), 0.5)

# ---- INTERRUPTION 12.41-20.0: drone + heartbeat + deep tone
dr = pad(C('A1', 'E2', 'A2'), 8.0, bright=0.15, detune=0.18, seed=20, a=2.5, rel=1.5)
place(dr, 12.6, 0.42, 0, 0.5)
tt = np.arange(int(7.3 * SR)) / SR
place(np.sin(2 * np.pi * mtof(nm('F2')) * tt) * adsr(len(tt), 3.0, 1.2) * 0.5, 13.5, 0.18, 0, 0.4)  # minor-6 colour
for k, t in enumerate(np.arange(14.2, 19.6, 1.05)):
    hb = lowpass_fft(kick(1, soft=True), 180)
    place(hb, t, 0.30, 0, 0.2)
    place(hb, t + 0.24, 0.18, 0, 0.2)
n = int(3.0 * SR); tt = np.arange(n) / SR
place(np.sin(2 * np.pi * 41.2 * tt) * np.exp(-tt / 1.1) * np.minimum(1, tt / 0.01), W['wrong'], 0.55, 0, 0.3)   # deep tone

# ---- QUESTION 20.0-30.1: clock pulse + ostinato + pads, stop-hit at WHY?, build
Q0 = 20.25
qch = [(C('A2', 'E3', 'C4'), 'A1'), (C('F2', 'C3', 'A3'), 'F1'), (C('D3', 'F3', 'A3'), 'D2'), (C('E3', 'G#3', 'B3'), 'E2'),
       (C('A2', 'E3', 'C4'), 'A1')]
for i, (ch, root) in enumerate(qch):
    t0 = Q0 + i * 2.0
    d = min(2.0, 29.85 - t0)
    if d <= 0:
        break
    place(pad(ch, d + 0.05, bright=0.3 + 0.08 * i, seed=30 + i, a=0.6 if i == 0 else 0.1, rel=0.2), t0, 0.22, 0, 0.5)
    for b in range(int(d / 0.25)):
        tb = t0 + b * 0.25
        if W['why1'] - 0.3 < tb < W['why1'] + 1.0:
            continue   # the stop at WHY?
        place(bass(nm(root) + (12 if b % 2 else 0), 0.2), tb, 0.09 + 0.012 * i, 0, 0.05)
for b, t in enumerate(np.arange(Q0, 29.85, 0.25)):
    if W['why1'] - 0.3 < t < W['why1'] + 1.0:
        continue
    place(cine.sfx('blip', b) * 0.5, t, 0.05 if b % 2 else 0.08, 0.35 if b % 4 < 2 else -0.35, 0.15)
for b, t in enumerate(np.arange(26.25, 29.85, BEAT)):
    place(kick(1, soft=True), t, 0.18 + 0.03 * b, 0, 0.05)
place(noise_swell(3.6, 4, 250, 9000), 26.3, 0.9, 0, 0.6)
place(cine.sfx('riser', 2), 28.45, 0.55, 0, 0.5)

# ---- REVEAL 30.13-45
R0 = W['why2']
rch = [(C('F3', 'A3', 'C4', 'E4', 'G4'), 'F1'), (C('E3', 'G3', 'C4', 'D4'), 'C2'), (C('D3', 'G3', 'B3', 'D4'), 'G1'),
       (C('C3', 'E3', 'A3', 'C4'), 'A1'), (C('F3', 'A3', 'C4', 'E4'), 'F1'), (C('G3', 'C4', 'D4', 'E4'), 'C2')]
for i, (ch, root) in enumerate(rch):
    t0 = R0 + i * 2.0
    d = min(2.0, 41.6 - t0)
    if d <= 0:
        break
    place(pad(ch, d + 0.08, bright=0.65, seed=40 + i, a=0.05 if i else 0.02, rel=0.12), t0, 0.26, 0, 0.45)
    for b in range(int(d / BEAT + 0.01)):
        place(bass(nm(root) + 12, 0.24), t0 + b * BEAT + 0.25, 0.11, 0, 0.05)
for b, t in enumerate(np.arange(R0 + 2.0, 41.55, BEAT)):
    place(kick(1), t, 0.26, 0, 0.05)
    place(hat(300 + b, 0.03), t + 0.25, 0.09, 0.25, 0.1)
arp2 = C('C5', 'G5', 'E5', 'A5', 'D5', 'G5', 'E5', 'C6')
for k in range(int((41.55 - (R0 + 1.0)) / 0.25)):
    place(pluck(arp2[k % 8], 0.6, 0.55, 0.2), R0 + 1.0 + k * 0.25, 0.04, 0.5 * np.sin(k * 0.9), 0.55)
# resolution + logo
place(pad(C('C3', 'G3', 'B3', 'D4', 'E4', 'G4'), 3.5, bright=0.55, seed=60, a=0.4, rel=2.2), 41.6, 0.30, 0, 0.7)
place(bass(nm('C2'), 3.2, 1), 41.6, 0.14, 0, 0.1)

music = mus.arr()
irL, irR = reverb_ir(2.6)
S = send.arr()
music[0] += convolve(S[0], irL) * 0.9
music[1] += convolve(S[1], irR) * 0.9

# ============================================================ SFX (synced to the motion)
fx = Bus(); fxs = Bus()
def cue(name, t, g, pan=0.0, wet=0.25, seed=None, x=None):
    s = x if x is not None else cine.sfx(name, seed if seed is not None else int(t * 100))
    fx.add(s, t, g, pan)
    fxs.add(s, t, g * wet, pan)

def rev_whoosh(t_end, dur=0.55, g=0.5, seed=0):
    s = cine.sfx('whoosh', seed)[::-1].copy()
    cue(None, t_end - len(s) / SR, g, 0, 0.3, x=s)

# scene 1
cue('whoosh', 0.15, 0.25, 0.4)                       # blob enters from lower right
cue('whoosh', 1.75, 0.35, 0)                         # phone emerges
cue(None, 2.15, 0.25, 0, 0.3, x=lowpass_fft(cine.sfx('hit', 1), 300))   # soft landing
for k, (t, p) in enumerate([(3.95, -0.6), (4.20, 0.6), (4.45, -0.6), (4.70, 0.6)]):
    cue('blip', t, 0.13, p, 0.4)                     # product cards
cue('blip', 5.2, 0.12, -0.2)                         # tap on the storefront
cue('whoosh', 5.7, 0.55, 0, 0.3)                     # push-through into the journey
# scene 2
cue('whoosh', 6.05, 0.25, 0.3)
cue('key', W['buying'] - 0.02, 0.9, 0.2, 0.1)        # cursor click on Add to cart
cue('blip', W['buying'], 0.15, 0.2)
cue('whoosh', W['buying'] + 0.12, 0.30, -0.3)        # product flies into the cart
cue('blip', W['buying'] + 0.82, 0.16, -0.4)          # badge
cue('whoosh', 8.1, 0.18, -0.4); cue('whoosh', 9.5, 0.18, 0.4)    # stages arrive
for k, t in enumerate([6.3, 8.3, 9.25, 9.65]):
    cue('key', t, 0.5, 0.0, 0.1)                     # thin lines connecting
# scene 3: the break
cue('hit', W['nt'], 0.75, 0, 0.5)
cue('glitch', W['nt'] + 0.02, 0.10, 0.2, 0.2)
cue(None, W['nt'], 0.3, 0, 0.6, x=lowpass_fft(cine.sfx('whoosh', 5), 900))
cue('whoosh', 14.4, 0.15, 0, 0.6)                    # headline rises
# scene 4
cue('whoosh', 19.95, 0.40, 0, 0.3)                   # into the data space
for k, t in enumerate([20.25, 20.6, 20.95, 21.3, 21.6, 21.9]):
    cue('blip', t, 0.10, [-0.6, 0.6, -0.6, 0.6, 0.6, -0.6][k], 0.4)
rev_whoosh(W['why1'], g=0.55, seed=8)
cue('hit', W['why1'] - 0.01, 0.95, 0, 0.6)          # WHY?
for k in range(9):
    cue('blip', W['understand1'] + k * 0.22, 0.08, 0.5 * np.sin(k), 0.4)   # lines connect
cue('whoosh', 26.75, 0.25, 0, 0.3)
cue('whoosh', 29.1, 0.2, 0, 0.3)
# scene 5
rev_whoosh(R0, g=0.5, seed=9)
cue('hit', R0, 0.8, 0, 0.7)
shim = np.zeros(int(2.5 * SR))
for m in C('C6', 'E6', 'G6', 'B6', 'D7'):
    b_ = bell(m, 2.5); shim[: len(b_)] += b_ * 0.2
cue(None, R0 + 0.02, 0.35, 0, 0.8, x=shim)           # orb is born
cue(None, W['revluma'] + 0.05, 0.22, 0, 0.6, x=bell(nm('G5'), 2.5))      # brand
for t, p in [(36.0, 0.4), (38.4, 0.4), (39.8, 0.4), (41.45, -0.3)]:
    cue('whoosh', t - 0.1, 0.30, p, 0.3)             # product screens
for t in (36.75, 38.05, 38.85, 40.35):
    cue('blip', t, 0.10, 0.1, 0.4)                   # highlights
logo = bell(nm('C6'), 4.0) + 0.6 * bell(nm('G6'), 4.0) + 0.4 * bell(nm('C5'), 4.0)
cue(None, 41.75, 0.30, 0, 0.7, x=logo)               # clean logo accent

sfxm = fx.arr()
F = fxs.arr()
sfxm[0] += convolve(F[0], irL) * 0.7
sfxm[1] += convolve(F[1], irR) * 0.7

# ============================================================ VO + side-chain
vo = np.zeros(N, np.float32)
for k, t in VO.items():
    x = read_vo(k)
    i = int(t * SR)
    vo[i:i + len(x)] += x[: N - i]
# envelope follower (50 ms attack-ish via moving RMS, 350 ms hold/release)
win = int(0.05 * SR)
rms = np.sqrt(np.convolve(vo ** 2, np.ones(win) / win, 'same'))
active = (rms > 0.01).astype(np.float32)
rel = int(0.35 * SR)
active = np.convolve(active, np.ones(rel) / rel, 'same')
active = np.clip(active * 1.6, 0, 1)
duck = 1 - 0.42 * active                              # about -4.7 dB under the voice

# master fade, mix
t = np.arange(N) / SR
fade = np.clip((DUR - t) / 1.4, 0, 1) * np.clip(t / 0.05, 0, 1)
mix = (music * duck * 0.9 + sfxm * 0.85) * fade
voc = vo * 1.0
mix[0] += voc; mix[1] += voc
peak = np.abs(mix).max()
mix *= 0.89 / peak
os.makedirs(os.path.join(ROOT, 'out', 'm01'), exist_ok=True)
out = os.path.join(ROOT, 'out', 'm01', 'm01_mix.wav')
with wave.open(out, 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes((np.clip(mix.T, -1, 1) * 32767).astype(np.int16).tobytes())
# also stems for checking balance
for nm_, x in [('music', music * duck * 0.9 * fade), ('vo', np.stack([voc, voc]))]:
    with wave.open(os.path.join(ROOT, 'out', 'm01', f'stem_{nm_}.wav'), 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x.T * 0.89 / peak, -1, 1) * 32767).astype(np.int16).tobytes())
print(out, f'peak-normalised from {peak:.2f}')
