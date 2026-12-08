"""Soundtrack for WHERE THE MONEY GOES, Ep 1 (films/wmg01.html).

Original score + SFX synthesised with numpy (no samples), placed on the film clock (wmg01_timeline.js),
music side-chained under the voice.   python3 motion/films/wmg01_audio.py  ->  out/wmg01/wmg01_mix.wav

  HOOK     ticking-clock pulse + suspended pad, pop on the guess bubble
  COSTS    driving A-minor groove that thickens with every cost; each deduction = thud + falling coin + counter ticks
  REVEAL   music cuts, snare roll + riser, impact + bright chord on "$3.50"
  LESSON   lighter C-major groove, row ticks, pings on FIXABLE, click on Follow
  LOOP     rewind whoosh + rising ticks back into the opening pad (the video loops)
"""
import json, os, sys, wave
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, ROOT)
import cine  # noqa: E402

T = json.loads(open(os.path.join(HERE, 'wmg01_timeline.js')).read().split('=', 1)[1].strip().rstrip(';'))
SR = 48000
DUR = T['dur']
N = int(DUR * SR)
BEAT = 0.5
w = lambda k: T['w'][k]
CL = lambda k: T['clips'][k]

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



HITS = [w('vo_02.nine'), w('vo_02.to'), w('vo_02.six'), w('vo_03.fifty'), w('vo_03.fifteen'), w('vo_03.three')]
ENTERS = [w('vo_02.first') - 0.15, w('vo_02.packaging') - 0.2, w('vo_02.free') - 0.2, w('vo_03.payment') - 0.2, w('vo_03.ads') - 0.2, w('vo_03.refunds') - 0.2]
G0 = CL('vo_01')[1] - 0.05            # hook -> costs
REVEAL = w('vo_04.so') - 0.2
HIT = w('vo_04.three') - 0.05
L0 = w('vo_05.winning') - 0.1
END0 = CL('vo_05')[1] + 0.15

mus = Bus(); send = Bus()
def place(x, t, g=1.0, pan=0.0, wet=0.35):
    mus.add(x, t, g, pan); send.add(x, t, g * wet, pan)
C = lambda *s: [nm(x) for x in s]

# ---- HOOK: suspended pad + ticking clock
place(pad(C('A2', 'E3', 'B3', 'D4'), G0 + 0.3, bright=0.3, seed=1, a=0.05, rel=0.3), 0.0, 0.26, 0, 0.6)
for b, t in enumerate(np.arange(0.0, G0, 0.25)):
    place(hat(b, 0.012), t, 0.07 if b % 2 == 0 else 0.04, 0.3 if b % 2 else -0.3, 0.1)
for t in np.arange(0.0, G0, 1.0):
    place(kick(1, soft=True), t, 0.18, 0, 0.05)
place(noise_swell(1.0, 2, 400, 8000), G0 - 0.9, 0.45, 0, 0.5)

# ---- COSTS: groove thickens with every item
ch = [(C('A2', 'E3', 'G3', 'C4'), 'A1'), (C('F2', 'C3', 'E3', 'A3'), 'F1'), (C('D3', 'F3', 'A3', 'C4'), 'D2'), (C('E3', 'G#3', 'B3', 'D4'), 'E2')]
cend = REVEAL
for i in range(int((cend - G0) / 2.0) + 1):
    c, root = ch[i % 4]; t0 = G0 + i * 2.0; d = min(2.0, cend - t0)
    if d <= 0: break
    place(pad(c, d + 0.04, bright=0.4 + 0.02 * i, seed=10 + i, a=0.04, rel=0.1), t0, 0.18, 0, 0.45)
    for b in range(int(d / 0.25)):
        place(bass(nm(root) + (12 if b % 2 else 0), 0.2), t0 + b * 0.25, 0.08 + 0.004 * i, 0, 0.05)
for b, t in enumerate(np.arange(G0, cend - 0.05, BEAT)):
    lvl = min(1, (t - G0) / 14)
    place(kick(1), t, 0.22 + 0.08 * lvl, 0, 0.05)
    place(hat(100 + b, 0.025), t + 0.25, 0.07 + 0.03 * lvl, 0.25, 0.1)
    if t > ENTERS[2]:
        place(hat(300 + b, 0.012), t + 0.125, 0.03, -0.3, 0.1); place(hat(500 + b, 0.012), t + 0.375, 0.03, 0.3, 0.1)
    if t > ENTERS[3] and b % 2 == 1:
        place(lowpass_fft(cine.sfx('hit', 700 + b) * 0.6, 2800), t, 0.06, 0, 0.3)
arp = C('A4', 'C5', 'E5', 'A5', 'G5', 'E5', 'C5', 'E5')
for k in range(int((cend - ENTERS[1]) / 0.25)):
    place(pluck(arp[k % 8], 0.45, 0.5, 0.14), ENTERS[1] + k * 0.25, 0.032, 0.5 * np.sin(k), 0.5)

# ---- REVEAL: cut, roll, impact
place(noise_swell(HIT - REVEAL, 7, 200, 10000), REVEAL, 0.45, 0, 0.5)
n_hits = []
t = REVEAL + 0.1
gap = 0.16
while t < HIT - 0.04:
    n_hits.append(t); t += gap; gap = max(0.035, gap * 0.86)
for k, tt in enumerate(n_hits):
    sn = lowpass_fft(cine.sfx('hit', 900 + k), 5000) * 0.5
    place(sn, tt, 0.04 + 0.07 * k / max(1, len(n_hits)), 0.15 * (-1) ** k, 0.3)
place(pad(C('C3', 'G3', 'B3', 'E4', 'G4'), 3.2, bright=0.65, seed=60, a=0.01, rel=1.8), HIT, 0.30, 0, 0.7)
place(bass(nm('C2'), 2.5, 1), HIT, 0.16, 0, 0.1)

# ---- LESSON: lighter groove in C
lch = [(C('C3', 'E3', 'G3', 'B3'), 'C2'), (C('A2', 'E3', 'G3', 'C4'), 'A1'), (C('F2', 'C3', 'E3', 'A3'), 'F1'), (C('G2', 'D3', 'G3', 'B3'), 'G1')]
for i in range(int((END0 - L0) / 2.0) + 1):
    c, root = lch[i % 4]; t0 = L0 + i * 2.0; d = min(2.0, END0 - t0)
    if d <= 0: break
    place(pad(c, d + 0.05, bright=0.55, seed=70 + i, a=0.05, rel=0.12), t0, 0.18, 0, 0.5)
    for b in range(int(d / BEAT + 0.01)):
        place(bass(nm(root) + 12, 0.22), t0 + b * BEAT + 0.25, 0.08, 0, 0.05)
for b, t in enumerate(np.arange(L0 + 1.0, END0 - 0.05, BEAT)):
    place(kick(1, soft=True), t, 0.18, 0, 0.05); place(hat(800 + b, 0.025), t + 0.25, 0.06, 0.25, 0.1)
# ---- LOOP: back into the opening pad
place(pad(C('A2', 'E3', 'B3', 'D4'), DUR - END0 + 0.2, bright=0.3, seed=1, a=0.6, rel=0.1), END0 + 0.3, 0.24, 0, 0.6)
for b, t in enumerate(np.arange(END0 + 1.0, DUR, 0.25)):
    place(hat(b, 0.012), t, 0.07 if b % 2 == 0 else 0.04, 0.3 if b % 2 else -0.3, 0.1)

music = mus.arr()
irL, irR = reverb_ir(2.2)
S = send.arr()
music[0] += convolve(S[0], irL) * 0.85
music[1] += convolve(S[1], irR) * 0.85

# ============================================================ SFX
fx = Bus(); fxs = Bus()
def cue(name, t, g, pan=0.0, wet=0.25, seed=None, x=None):
    s = x if x is not None else cine.sfx(name, seed if seed is not None else int(t * 100))
    fx.add(s, t, g, pan); fxs.add(s, t, g * wet, pan)
def falling_coin(seed):
    """metallic ping gliding down: money leaving"""
    n = int(0.55 * SR); tt = np.arange(n) / SR
    f = 2600 * np.exp(-tt * 2.2)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return ((np.sin(ph) + 0.4 * np.sin(2.76 * ph)) * np.exp(-tt * 6) * np.minimum(1, tt / 0.002)).astype(np.float32)

cue('ping', 0.02, 0.10, 0.3, 0.4)                                     # tag glint on the first frame
cue('blip', w('vo_01.keep') - 0.05, 0.12, 0, 0.3)                       # KEEP? stamp
cue('ping', w('vo_01.guess') - 0.12, 0.14, 0.35, 0.4)                    # guess bubble
cue('whoosh', CL('vo_01')[1] - 0.15, 0.30, 0, 0.3, seed=3)               # tag flies into the counter
for k, (te, th) in enumerate(zip(ENTERS, HITS)):
    if k: cue('whoosh', te - 0.05, 0.26, 0.5 if k % 2 else -0.5, 0.25, seed=10 + k)
    big = 1.6 if k == 4 else 1.0
    cue(None, th - 0.03, 0.30 * big, 0, 0.35, x=lowpass_fft(cine.sfx('hit', 20 + k), 380))      # thud
    cue(None, th + 0.01, 0.10, 0.2, 0.4, x=falling_coin(k))                                  # coin falls
    for j in range(8):
        cue('blip', th + 0.03 + j * 0.06, 0.035, 0, 0.1, seed=40 + j)                       # counter ticks
    if k == 4:
        cue(None, th, 0.5, 0, 0.3, x=np.sin(2 * np.pi * 45 * np.arange(int(1.2 * SR)) / SR).astype(np.float32) * np.exp(-np.arange(int(1.2 * SR)) / SR / 0.5))
cue('blip', w('vo_03.sale') - 0.05, 0.12, 0.3, 0.3)                       # "1 sale"
cue('glitch', w('vo_03.returns') - 0.1, 0.10, -0.2, 0.3)                  # return badge
for k in range(14):
    cue('key', w('vo_03.about') + k * 0.1, 0.03, 0.3, 0.1, seed=60 + k)   # ad spend ticking
cue('hit', HIT - 0.04, 0.5, 0, 0.7)
sh = np.zeros(int(3.0 * SR), np.float32)
for m in C('C6', 'E6', 'G6', 'C7'):
    b_ = bell(m, 3.0); sh[:len(b_)] += b_ * 0.2
cue(None, HIT + 0.01, 0.32, 0, 0.8, x=sh)
cue('ping', w('vo_04.cents') - 0.05, 0.10, 0.2, 0.4)
cue('whoosh', L0 + 0.05, 0.28, 0, 0.3, seed=80)                          # receipt in
for i in range(8):
    cue('blip', L0 + 0.25 + i * 0.09, 0.05, -0.3 + 0.08 * i, 0.2, seed=90 + i)
for i in range(4):
    cue('ping', w('vo_05.fixing') - 0.05 + i * 0.12, 0.08, 0.3, 0.4, seed=100 + i)
cue('whoosh', w('vo_05.park') - 0.2, 0.30, 0, 0.3, seed=110)              # part 2
cue(None, w('vo_05.park') - 0.05, 0.25, 0, 0.6, x=bell(nm('G5'), 2.5))
cue('key', w('vo_05.follow'), 0.25, 0, 0.2, seed=120)                     # tap
cue('ping', w('vo_05.follow') + 0.1, 0.16, 0, 0.4, seed=121)              # following
s = cine.sfx('whoosh', 130)[::-1].copy(); cue(None, END0 + 0.9 - len(s) / SR, 0.35, 0, 0.3, x=s)   # rewind
for j in range(14):
    cue('blip', END0 + 0.25 + j * 0.075, 0.03, 0, 0.1, seed=140 + j)      # counter rolls back up
cue(None, END0 + 1.3, 0.2, 0, 0.3, x=lowpass_fft(cine.sfx('hit', 150), 500))   # bottle lands

sfxm = fx.arr(); F = fxs.arr()
sfxm[0] += convolve(F[0], irL) * 0.7
sfxm[1] += convolve(F[1], irR) * 0.7

# ============================================================ VO + side-chain
with wave.open(os.path.join(ROOT, 'out', 'wmg01', 'vo_track.wav')) as wf:
    vo = np.frombuffer(wf.readframes(wf.getnframes()), np.int16).astype(np.float32) / 32768
vo = np.pad(vo, (0, max(0, N - len(vo))))[:N]
win = int(0.05 * SR)
rms = np.sqrt(np.convolve(vo ** 2, np.ones(win) / win, 'same'))
active = np.clip(np.convolve((rms > 0.01).astype(np.float32), np.ones(int(0.3 * SR)) / int(0.3 * SR), 'same') * 1.6, 0, 1)
duck = 1 - 0.55 * active
t = np.arange(N) / SR
fade = np.clip(t / 0.01, 0, 1)                      # no fade-out: the loop continues into the first frame
mus_mix = (music * duck * 0.6 + sfxm * 0.7) * fade
mix = mus_mix.copy(); mix[0] += vo * 1.1; mix[1] += vo * 1.1
peak = np.abs(mix).max(); mix *= 0.89 / peak
out = os.path.join(ROOT, 'out', 'wmg01', 'wmg01_mix.wav')
with wave.open(out, 'wb') as wf:
    wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(SR)
    wf.writeframes((np.clip(mix.T, -1, 1) * 32767).astype(np.int16).tobytes())
for nm_, x in [('music', mus_mix), ('vo', np.stack([vo * 1.1, vo * 1.1]))]:
    with wave.open(os.path.join(ROOT, 'out', 'wmg01', f'stem_{nm_}.wav'), 'wb') as wf:
        wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(SR)
        wf.writeframes((np.clip(x.T * 0.89 / peak, -1, 1) * 32767).astype(np.int16).tobytes())
print(out, f'{DUR:.2f}s peak-normalised from {peak:.2f}')
