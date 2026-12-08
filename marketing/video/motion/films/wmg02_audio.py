"""Soundtrack for WHERE THE MONEY GOES, Part 2 (films/wmg02.html).

Original score + SFX synthesised with numpy (no samples), placed on the film clock (wmg02_timeline.js),
music side-chained under the voice.   python3 motion/films/wmg02_audio.py  ->  out/wmg02/wmg02_mix.wav

  HOOK     the Ep 1 suspended pad + ticking clock (continuity), stamp on "4 NUMBERS"
  FIXES    bright major groove that adds a layer with every fix; each gain = rising coin + counter ticks UP
  REVEAL   drop-out, snare roll + riser, impact + bright chord on "fifteen"
  ENDING   light groove, row ticks on the receipt, click on Follow
  LOOP     rewind whoosh + falling ticks back into the opening pad (the video loops)
"""
import json, os, sys, wave
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, ROOT)
import cine  # noqa: E402

T = json.loads(open(os.path.join(HERE, 'wmg02_timeline.js')).read().split('=', 1)[1].strip().rstrip(';'))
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





FIXT = [(w('vo_02.number') - 0.15, w('vo_02.nine'), w('vo_02.seven')), (w('vo_03.to') - 0.2, w('vo_03.six'), w('vo_03.three')),
        (w('vo_04.three') - 0.2, w('vo_04.fifteen'), w('vo_04.ten')), (w('vo_05.for') - 0.2, w('vo_05.three'), w('vo_05.one'))]
G0 = CL('vo_01')[1] - 0.05            # hook -> fixes
REVEAL = w('vo_06.now') - 0.25
HIT = w('vo_06.fifteen') - 0.05
L0 = w('vo_07.small') - 0.1
END0 = CL('vo_07')[1] + 0.15

mus = Bus(); send = Bus()
def place(x, t, g=1.0, pan=0.0, wet=0.35):
    mus.add(x, t, g, pan); send.add(x, t, g * wet, pan)
C = lambda *s: [nm(x) for x in s]

# ---- HOOK: the Ep 1 suspended pad + ticking clock
place(pad(C('A2', 'E3', 'B3', 'D4'), G0 + 0.3, bright=0.3, seed=1, a=0.05, rel=0.3), 0.0, 0.26, 0, 0.6)
for b, t in enumerate(np.arange(0.0, G0, 0.25)):
    place(hat(b, 0.012), t, 0.07 if b % 2 == 0 else 0.04, 0.3 if b % 2 else -0.3, 0.1)
for t in np.arange(0.0, G0, 1.0):
    place(kick(1, soft=True), t, 0.18, 0, 0.05)
place(noise_swell(1.0, 2, 400, 8000), G0 - 0.9, 0.45, 0, 0.5)

# ---- FIXES: bright major groove, one more layer per fix
ch = [(C('C3', 'G3', 'B3', 'E4'), 'C2'), (C('G2', 'D3', 'G3', 'B3'), 'G1'), (C('A2', 'E3', 'G3', 'C4'), 'A1'), (C('F2', 'C3', 'E3', 'A3'), 'F1')]
cend = REVEAL
lvl_at = lambda t: sum(1 for te, _, _ in FIXT if t >= te)          # 1..4
for i in range(int((cend - G0) / 2.0) + 1):
    c, root = ch[i % 4]; t0 = G0 + i * 2.0; d = min(2.0, cend - t0)
    if d <= 0: break
    L = lvl_at(t0)
    place(pad(c, d + 0.04, bright=0.42 + 0.05 * L, seed=10 + i, a=0.04, rel=0.1), t0, 0.17, 0, 0.45)
    for b in range(int(d / 0.25)):
        place(bass(nm(root) + (12 if b % 2 else 0), 0.2), t0 + b * 0.25, 0.075 + 0.006 * L, 0, 0.05)
for b, t in enumerate(np.arange(G0, cend - 0.05, BEAT)):
    L = lvl_at(t)
    place(kick(1), t, 0.22 + 0.03 * L, 0, 0.05)
    place(hat(100 + b, 0.025), t + 0.25, 0.07 + 0.01 * L, 0.25, 0.1)
    if L >= 2:
        place(hat(300 + b, 0.012), t + 0.125, 0.03, -0.3, 0.1); place(hat(500 + b, 0.012), t + 0.375, 0.03, 0.3, 0.1)
    if L >= 3 and b % 2 == 1:
        place(lowpass_fft(cine.sfx('hit', 700 + b) * 0.6, 2800), t, 0.06, 0, 0.3)
arp = C('E5', 'G5', 'C6', 'G5', 'D5', 'G5', 'B5', 'G5')
for k in range(int((cend - FIXT[1][0]) / 0.25)):
    place(pluck(arp[k % 8], 0.45, 0.55, 0.14), FIXT[1][0] + k * 0.25, 0.03, 0.5 * np.sin(k), 0.5)
for k in range(int((cend - FIXT[3][0]) / 0.5)):                       # high counter-melody on the last fix
    place(bell(arp[(k * 3) % 8] + 12, 0.8), FIXT[3][0] + k * 0.5 + 0.25, 0.018, -0.4, 0.6)

# ---- REVEAL: drop-out, roll, impact
place(noise_swell(HIT - REVEAL, 7, 200, 10000), REVEAL, 0.45, 0, 0.5)
n_hits = []; t = REVEAL + 0.1; gap = 0.16
while t < HIT - 0.04:
    n_hits.append(t); t += gap; gap = max(0.035, gap * 0.86)
for k, tt in enumerate(n_hits):
    place(lowpass_fft(cine.sfx('hit', 900 + k), 5000) * 0.5, tt, 0.04 + 0.07 * k / max(1, len(n_hits)), 0.15 * (-1) ** k, 0.3)
place(pad(C('C3', 'G3', 'C4', 'E4', 'G4', 'D5'), L0 - HIT + 0.3, bright=0.7, seed=60, a=0.01, rel=1.2), HIT, 0.28, 0, 0.7)
place(bass(nm('C2'), 3.0, 1), HIT, 0.16, 0, 0.1)
for b, t in enumerate(np.arange(HIT + 1.0, L0 - 0.05, BEAT)):          # soft pulse under "same product, same price"
    place(kick(1, soft=True), t, 0.12, 0, 0.05); place(hat(1200 + b, 0.02), t + 0.25, 0.045, 0.25, 0.1)

# ---- ENDING: light groove
lch = [(C('F2', 'C3', 'E3', 'A3'), 'F1'), (C('G2', 'D3', 'G3', 'B3'), 'G1'), (C('A2', 'E3', 'G3', 'C4'), 'A1'), (C('C3', 'E3', 'G3', 'B3'), 'C2')]
for i in range(int((END0 - L0) / 2.0) + 1):
    c, root = lch[i % 4]; t0 = L0 + i * 2.0; d = min(2.0, END0 - t0)
    if d <= 0: break
    place(pad(c, d + 0.05, bright=0.55, seed=70 + i, a=0.05, rel=0.12), t0, 0.18, 0, 0.5)
    for b in range(int(d / BEAT + 0.01)):
        place(bass(nm(root) + 12, 0.22), t0 + b * BEAT + 0.25, 0.08, 0, 0.05)
for b, t in enumerate(np.arange(L0 + 0.5, END0 - 0.05, BEAT)):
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
def rising_coin(seed):
    """bright metallic ping gliding UP: money coming back"""
    n = int(0.5 * SR); tt = np.arange(n) / SR
    f = 1500 * np.exp(np.minimum(tt, 0.12) * 5.5)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return ((np.sin(ph) + 0.35 * np.sin(2.76 * ph)) * np.exp(-tt * 7) * np.minimum(1, tt / 0.002)).astype(np.float32)
def chime(seed):
    sh = np.zeros(int(1.6 * SR), np.float32)
    for k, m in enumerate(C('G5', 'C6', 'E6')):
        b_ = bell(m, 1.4); o = int(k * 0.05 * SR); sh[o:o + len(b_)] += b_[:len(sh) - o] * 0.22
    return sh

cue('ping', 0.02, 0.10, 0.3, 0.4)                                        # tag glint on the first frame
cue(None, w('vo_01.three') + 0.02, 0.18, 0, 0.3, x=lowpass_fft(cine.sfx('hit', 5), 420))   # $3.50 thud
cue('whoosh', w("vo_01.that's") - 0.15, 0.18, 0.2, 0.3, seed=4)
cue('whoosh', w("vo_01.let's") - 0.2, 0.2, -0.2, 0.3, seed=5)
cue('blip', w('vo_01.numbers') - 0.05, 0.14, 0, 0.3)                      # 4 NUMBERS stamp
for k, (te, told, th) in enumerate(FIXT):
    cue('whoosh', te - 0.05, 0.26, 0.5 if k % 2 else -0.5, 0.25, seed=10 + k)
    cue('blip', te + 0.05, 0.08, 0, 0.2, seed=15 + k)                                         # FIX n chip
    cue(None, told, 0.16, 0.1, 0.3, x=lowpass_fft(cine.sfx('hit', 20 + k), 600))             # old cost lands
    cue('whoosh', th - 0.25, 0.12, 0.3, 0.2, seed=25 + k)                                    # strike-through
    big = 1.4 if k == 2 else 1.0
    cue(None, th, 0.13 * big, 0.15, 0.45, x=rising_coin(k))                                   # gain
    cue(None, th + 0.22, 0.10 * big, -0.1, 0.6, x=chime(k))                                   # +$ pill
    for j in range(8):
        cue('blip', th + 0.4 + j * 0.05, 0.03, 0, 0.1, seed=40 + j)                          # counter ticks UP
cue('blip', w('vo_02.bulk') - 0.05, 0.10, -0.3, 0.3, seed=60)          # x500
cue('typing', w('vo_02.asked') - 0.1, 0.05, 0.3, 0.2, seed=61)
cue('ping', w('vo_02.nine') + 0.1, 0.10, 0.35, 0.4, seed=62)                                # "Yes, deal"
cue('blip', w('vo_03.minimum') - 0.05, 0.10, 0.3, 0.3, seed=63)
cue('key', w('vo_03.two') - 0.05, 0.14, 0, 0.2, seed=64)                                    # qty x2
cue('ping', w('vo_03.two') + 0.35, 0.10, 0.2, 0.4, seed=65)                                 # free shipping unlocked
cue('whoosh', w('vo_04.new') - 0.1, 0.16, -0.3, 0.25, seed=66)                              # video swipe
cue('blip', w('vo_04.videos') + 0.1, 0.10, -0.3, 0.3, seed=67)                              # best video
cue('ping', w('vo_04.past') - 0.1, 0.10, 0.3, 0.4, seed=68)                                 # email
for k, key in enumerate(['vo_05.photos', 'vo_05.details', 'vo_05.mean']):
    cue('blip', w(key) - 0.1, 0.07, -0.2 + 0.1 * k, 0.2, seed=70 + k)                       # checklist ticks
cue('hit', HIT - 0.04, 0.5, 0, 0.7)
sh = np.zeros(int(3.0 * SR), np.float32)
for m in C('C6', 'E6', 'G6', 'C7'):
    b_ = bell(m, 3.0); sh[:len(b_)] += b_ * 0.2
cue(None, HIT + 0.01, 0.32, 0, 0.8, x=sh)
cue('ping', w('vo_06.same') - 0.05, 0.07, -0.2, 0.4, seed=80)
cue('ping', w('vo_06.same2') - 0.05, 0.07, 0.2, 0.4, seed=81)
cue('blip', w('vo_06.four') - 0.05, 0.14, 0, 0.3, seed=82)                                  # 4x pill
cue('whoosh', L0 + 0.05, 0.28, 0, 0.3, seed=90)                                             # receipt in
for i in range(7):
    cue('blip', L0 + 0.2 + i * 0.08, 0.05, -0.3 + 0.08 * i, 0.2, seed=91 + i)
cue(None, w('vo_07.big') - 0.05, 0.12, 0, 0.5, x=rising_coin(9))
cue('whoosh', w('vo_07.next') - 0.2, 0.30, 0, 0.3, seed=110)                                # next episode
cue(None, w('vo_07.next') - 0.05, 0.25, 0, 0.6, x=bell(nm('G5'), 2.5))
cue('key', w('vo_07.follow'), 0.25, 0, 0.2, seed=120)                                       # tap
cue('ping', w('vo_07.follow') + 0.1, 0.16, 0, 0.4, seed=121)                                # following
s = cine.sfx('whoosh', 130)[::-1].copy(); cue(None, END0 + 0.9 - len(s) / SR, 0.35, 0, 0.3, x=s)   # rewind
for j in range(14):
    cue('blip', END0 + 0.25 + j * 0.075, 0.03, 0, 0.1, seed=140 + j)                        # counter rolls back
cue(None, END0 + 1.3, 0.2, 0, 0.3, x=lowpass_fft(cine.sfx('hit', 150), 500))               # bottle lands

sfxm = fx.arr(); F = fxs.arr()
sfxm[0] += convolve(F[0], irL) * 0.7
sfxm[1] += convolve(F[1], irR) * 0.7

# ============================================================ VO + side-chain
with wave.open(os.path.join(ROOT, 'out', 'wmg02', 'vo_track.wav')) as wf:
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
out = os.path.join(ROOT, 'out', 'wmg02', 'wmg02_mix.wav')
with wave.open(out, 'wb') as wf:
    wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(SR)
    wf.writeframes((np.clip(mix.T, -1, 1) * 32767).astype(np.int16).tobytes())
for nm_, x in [('music', mus_mix), ('vo', np.stack([vo * 1.1, vo * 1.1]))]:
    with wave.open(os.path.join(ROOT, 'out', 'wmg02', f'stem_{nm_}.wav'), 'wb') as wf:
        wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(SR)
        wf.writeframes((np.clip(x.T * 0.89 / peak, -1, 1) * 32767).astype(np.int16).tobytes())
print(out, f'{DUR:.2f}s peak-normalised from {peak:.2f}')
