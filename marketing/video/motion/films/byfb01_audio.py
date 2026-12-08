"""Soundtrack for BUILD YOUR FIRST BRAND, Episode 01 (films/byfb01.html).

Original score + SFX synthesised from scratch with numpy (no samples, no licences). Every cue is placed on the
same clock as the visuals: window.T in byfb01_timeline.js (word times of the VO). Music is side-chained under
the voice so the narration stays on top.

    python3 motion/films/byfb01_audio.py        # -> out/byfb01/byfb01_mix.wav (48 kHz stereo)

Score: 120 BPM, A minor -> C major.
  SEARCH       atmospheric Am9 pad, sub, glassy plucks, real keyboard typing on the query
  OPPORTUNITY  rhythm grows card by card: kick, ticks, bass ostinato, arp, 16ths, riser into the fan-out
  REALITY      lighter half-time on the shiny store, then the DROP on "but": drums out, drone, dull alerts
  TURN         spark shimmer, lime burst, rising hop notes per opportunity, riser, peak hit on "build"
  JOURNEY      confident four-on-the-floor in C, wipe whooshes, bell on the series title
  INVITATION   strip back on the promise, ticks on the checks, final chord + bell on "Let's build"
"""
import json, os, subprocess, sys, wave
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))          # marketing/video
sys.path.insert(0, ROOT)
import cine  # noqa: E402  (sfx library)

T = json.loads(open(os.path.join(HERE, 'byfb01_timeline.js')).read().split('=', 1)[1].strip().rstrip(';'))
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



# ------------------------------------------------------------ the film's cut points (mirror byfb01.html)
S2a = CL('vo_02')[0] - 0.25
CARD_T = [w(k) - 0.25 for k in ('vo_02.tried', 'vo_02.digital', 'vo_02.you', 'vo_02.trading', 'vo_02.sports', 'vo_02.bought')]
FAN = w('vo_02.promising') - 0.1
S3a = CL('vo_02')[1] + 0.35
DROP = w('vo_04.but')
TOASTS = [w(k) - 0.05 for k in ('vo_04.started', 'vo_04.excitement', 'vo_04.somewhere', 'vo_04.way', 'vo_04.things', 'vo_04.work', 'vo_04.expected')]
WHAT = w('vo_06.what')
STONES = [w(k) for k in ('vo_06.instead', 'vo_06.jumping', 'vo_06.one', 'vo_06.money', 'vo_06.opportunity', 'vo_06.another')]
BUILD = w('vo_06.build')
BUSINESS = w('vo_06.business')
CUTS = [w(k) - 0.42 for k in ('vo_07.products', 'vo_07.customers', 'vo_07.operations', 'vo_07.and', 'vo_07.understand', 'vo_07.grow')]
TITLE = w('vo_07.grow') + 0.05
S6a = w('vo_08.know') - 0.35
CHECKS = [w(k) - 0.12 for k in ('vo_08.practical', 'vo_08.tools', 'vo_08.real')]
E0 = CL('vo_08')[1] + 0.25
LB = w('vo_09.build')

# ============================================================ MUSIC
mus = Bus(); send = Bus()
def place(x, t, g=1.0, pan=0.0, wet=0.35):
    mus.add(x, t, g, pan); send.add(x, t, g * wet, pan)
C = lambda *s: [nm(x) for x in s]
def sine(f, d, a=0.01, r=0.5):
    n = int(d * SR); tt = np.arange(n) / SR
    return (np.sin(2 * np.pi * f * tt) * adsr(n, a, r)).astype(np.float32)

# ---- SEARCH 0 - S2a: atmospheric
place(pad(C('A2', 'E3', 'G3', 'B3', 'C4'), S2a + 0.6, bright=0.22, seed=1, a=2.0, rel=0.6), 0.0, 0.30, 0, 0.7)
place(sine(mtof(nm('A1')), S2a + 0.4, 1.5, 0.5), 0.0, 0.16, 0, 0.1)
for t, m in [(1.2, 'E5'), (2.1, 'B5'), (2.9, 'C6'), (3.6, 'G5'), (4.3, 'E5'), (4.9, 'B5')]:
    place(pluck(nm(m), 1.8, 0.35, 0.6), t, 0.06, np.sin(t * 3) * 0.5, 0.85)
place(noise_swell(1.3, 3, 400, 7000), S2a - 1.2, 0.5, 0, 0.5)

# ---- OPPORTUNITY S2a - S3a: rhythm grows with each card
prog_ch = [(C('A2', 'E3', 'G3', 'C4'), 'A1'), (C('F2', 'C3', 'E3', 'A3'), 'F1'), (C('C3', 'E3', 'G3', 'B3'), 'C2'), (C('G2', 'D3', 'G3', 'B3'), 'G1')]
end2 = S3a
nb = int((end2 - S2a) / BEAT)
for b in range(nb):
    t = S2a + b * BEAT
    lvl = min(1.0, 0.45 + (t - S2a) / 9)                     # density/intensity rises
    place(kick(1, soft=t < CARD_T[2]), t, 0.22 + 0.10 * lvl, 0, 0.05)
    place(hat(b, 0.025), t + 0.25, 0.07 + 0.04 * lvl, 0.25, 0.1)
    if t >= CARD_T[2]:
        place(hat(b + 99, 0.012), t + 0.125, 0.035, -0.3, 0.1); place(hat(b + 199, 0.012), t + 0.375, 0.035, 0.3, 0.1)
    if t >= CARD_T[3] and b % 2 == 1:
        place(lowpass_fft(cine.sfx('hit', b) * 0.6, 2500), t, 0.07, 0, 0.3)     # backbeat snap
for i in range(int((end2 - S2a) / 2.0) + 1):
    ch, root = prog_ch[i % 4]; t0 = S2a + i * 2.0; d = min(2.0, end2 - t0)
    if d <= 0: break
    place(pad(ch, d + 0.05, bright=0.38 + 0.03 * i, seed=10 + i, a=0.15, rel=0.15), t0, 0.22, 0, 0.45)
    for b in range(int(d / 0.25)):
        if t0 + b * 0.25 >= CARD_T[1]:
            place(bass(nm(root) + (12 if b % 2 else 0), 0.2), t0 + b * 0.25, 0.09, 0, 0.05)
arp = C('A4', 'C5', 'E5', 'G5', 'E5', 'C5', 'B4', 'E5')
for k in range(int((end2 - CARD_T[1]) / 0.25)):
    place(pluck(arp[k % 8] + (12 if CARD_T[4] < CARD_T[1] + k * 0.25 < FAN else 0), 0.5, 0.5, 0.16), CARD_T[1] + k * 0.25, 0.04, 0.5 * np.sin(k), 0.5)
place(noise_swell(FAN - CARD_T[5] + 0.6, 5, 300, 9000), CARD_T[5], 0.55, 0, 0.6)

# ---- REALITY: hopeful half-time on the bright store, then the drop
for b in range(int((DROP - S3a) / BEAT)):
    t = S3a + b * BEAT
    if b % 2 == 0: place(kick(1, soft=True), t, 0.22, 0, 0.05)
    place(hat(400 + b, 0.02), t + 0.25, 0.05, 0.3, 0.1)
place(pad(C('C3', 'G3', 'B3', 'D4', 'E4'), DROP - S3a + 0.05, bright=0.5, seed=50, a=0.3, rel=0.05), S3a, 0.24, 0, 0.5)
for b in range(int((DROP - S3a) / BEAT)):
    place(bass(nm('C2') + (12 if b % 2 else 0), 0.3), S3a + b * BEAT, 0.08, 0, 0.05)
# DROP: drums out; drone + slow heartbeat until the turn
place(pad(C('A1', 'E2', 'A2', 'C3'), WHAT - DROP + 0.4, bright=0.14, detune=0.2, seed=60, a=0.8, rel=0.8), DROP, 0.28, 0, 0.55)
place(sine(41.2, 2.6, 0.005, 2.2), DROP, 0.36, 0, 0.3)
for k, t in enumerate(np.arange(DROP + 1.2, CL('vo_05')[0] - 0.2, 1.1)):
    hb = lowpass_fft(kick(1, soft=True), 180); place(hb, t, 0.26, 0, 0.2); place(hb, t + 0.24, 0.15, 0, 0.2)
place(sine(mtof(nm('F2')), 4.0, 2.0, 1.5), DROP + 1.0, 0.10, 0, 0.4)

# ---- TURN: shimmer, burst, rising hops, riser, PEAK on "build"
sh = np.zeros(int(3.5 * SR), np.float32)
for m in C('E6', 'A6', 'B6'):
    b_ = bell(m, 3.5); sh[:len(b_)] += b_ * 0.18
place(sh, w("vo_05.here's") + 0.1, 0.30, 0, 0.9)
place(pad(C('A2', 'E3', 'B3', 'C4', 'E4'), BUILD - WHAT, bright=0.45, seed=70, a=0.05, rel=0.2), WHAT, 0.24, 0, 0.6)
for b, t in enumerate(np.arange(WHAT + 0.5, BUILD - 0.05, 0.25)):
    place(bass(nm('A1') + (12 if b % 2 else 0), 0.2), t, 0.05 + 0.05 * (t - WHAT) / (BUILD - WHAT), 0, 0.05)
for b, t in enumerate(np.arange(STONES[0] - 0.02, w('vo_06.you') - 0.1, BEAT)):
    place(kick(1, soft=True), t, 0.16, 0, 0.05)
for k, t in enumerate(STONES):
    place(pluck(nm(['E5', 'G5', 'A5', 'B5', 'C6', 'D6'][k]), 0.9, 0.55, 0.3), t, 0.09, -0.4 if k % 2 == 0 else 0.4, 0.6)
place(noise_swell(BUILD - w('vo_06.you') + 0.1, 8, 200, 11000), w('vo_06.you') - 0.1, 0.75, 0, 0.6)
place(cine.sfx('riser', 4)[-int(min(1.6, BUILD - w('vo_06.you')) * SR):], w('vo_06.you') + 0.0, 0.45, 0, 0.5)

# ---- JOURNEY: confident groove in C from "build" to the promise
J0 = BUILD
jch = [(C('C3', 'E3', 'G3', 'B3', 'D4'), 'C2'), (C('A2', 'E3', 'G3', 'C4'), 'A1'), (C('F2', 'C3', 'E3', 'A3'), 'F1'), (C('G2', 'D3', 'G3', 'B3'), 'G1')]
JEND = S6a + 0.35
for i in range(int((JEND - J0) / 2.0) + 1):
    ch, root = jch[i % 4]; t0 = J0 + i * 2.0; d = min(2.0, JEND - t0)
    if d <= 0: break
    place(pad(ch, d + 0.06, bright=0.62, seed=80 + i, a=0.03, rel=0.12), t0, 0.19, 0, 0.45)
    for b in range(int(d / BEAT + 0.01)):
        place(bass(nm(root) + 12, 0.24), t0 + b * BEAT + 0.25, 0.10, 0, 0.05)
for b, t in enumerate(np.arange(J0 + 2.0, JEND - 0.05, BEAT)):
    place(kick(1), t, 0.26, 0, 0.05); place(hat(500 + b, 0.03), t + 0.25, 0.08, 0.25, 0.1)
    if b % 2 == 1: place(lowpass_fft(cine.sfx('hit', 600 + b) * 0.6, 3000), t, 0.06, 0, 0.3)
arp2 = C('C5', 'G5', 'E5', 'A5', 'D5', 'G5', 'E5', 'C6')
for k in range(int((JEND - (J0 + 1.0)) / 0.25)):
    place(pluck(arp2[k % 8], 0.55, 0.55, 0.18), J0 + 1.0 + k * 0.25, 0.035, 0.5 * np.sin(k * 0.9), 0.55)

# ---- INVITATION: strip back, then resolve
place(pad(C('F2', 'C3', 'A3', 'E4'), E0 - S6a + 0.2, bright=0.4, seed=90, a=0.4, rel=0.3), S6a, 0.24, 0, 0.6)
for b, t in enumerate(np.arange(S6a + 1.0, E0 - 0.1, BEAT)):
    place(kick(1, soft=True), t, 0.15 if b % 2 == 0 else 0.08, 0, 0.05)
    place(hat(700 + b, 0.02), t + 0.25, 0.05, 0.25, 0.1)
place(pad(C('C3', 'G3', 'B3', 'D4', 'E4', 'G4'), DUR - E0 + 0.5, bright=0.55, seed=95, a=0.15, rel=1.6), E0, 0.30, 0, 0.75)
place(bass(nm('C2'), DUR - E0, 1), E0, 0.13, 0, 0.1)

music = mus.arr()
irL, irR = reverb_ir(2.6)
S = send.arr()
music[0] += convolve(S[0], irL) * 0.9
music[1] += convolve(S[1], irR) * 0.9

# ============================================================ SFX (synced to the motion)
fx = Bus(); fxs = Bus()
def cue(name, t, g, pan=0.0, wet=0.25, seed=None, x=None):
    s = x if x is not None else cine.sfx(name, seed if seed is not None else int(t * 100))
    fx.add(s, t, g, pan); fxs.add(s, t, g * wet, pan)
def rev_whoosh(t_end, g=0.4, seed=0):
    s = cine.sfx('whoosh', seed)[::-1].copy(); cue(None, t_end - len(s) / SR, g, 0, 0.3, x=s)

# S1: typing the query, search bar arrives, history rows
q0, q1 = w('vo_01.how') - 0.05, w('vo_01.online') + 0.35
for k, t in enumerate(np.linspace(q0, q1, 24)):
    cue('key', t + 0.012 * np.sin(k * 7), 0.10, 0.15, 0.1, seed=k)
cue('whoosh', 1.45, 0.18, 0)
for k, key in enumerate(('vo_01.more', 'vo_01.times', 'vo_01.than', 'vo_01.count')):
    cue('blip', w(key) - 0.12, 0.07, 0.3 * (-1) ** k, 0.3)
rev_whoosh(S2a + 0.1, 0.45, 3)
# S2: each opportunity card whooshes in; counters tick; the commission pops
for k, t in enumerate(CARD_T):
    cue('whoosh', t - 0.05, 0.28, 0.5 - 0.2 * k, 0.25, seed=10 + k)
    cue('blip', t + 0.45, 0.07, 0.2, 0.3, seed=20 + k)
cue('ping', CARD_T[0] + 0.8, 0.12, 0.3, 0.4)
cue('whoosh', FAN, 0.30, 0, 0.4, seed=33)
cue('whoosh', S3a, 0.22, 0, 0.3, seed=34)
# S3: phone rises; good news chimes; problems arrive dull and low
cue('whoosh', S3a + 0.1, 0.25, -0.3, 0.3, seed=40)
for k, t in enumerate(TOASTS):
    if k < 2: cue('ping', t, 0.13, 0.35, 0.4, seed=41 + k)
    else: cue(None, t, 0.20, 0.35, 0.3, x=lowpass_fft(cine.sfx('blip', 50 + k), 900))
cue(None, DROP, 0.45, 0, 0.5, x=lowpass_fft(cine.sfx('hit', 2), 260))            # the drop
cue('close', w('vo_04.things') + 0.1, 0.18, 0, 0.5)                                 # "the reality"
# S4: lime burst, hops, fall, peak
cue('whoosh', WHAT - 0.05, 0.40, 0, 0.5, seed=60)
cue(None, WHAT + 0.3, 0.25, 0, 0.6, x=lowpass_fft(cine.sfx('hit', 61), 1200))
for k, t in enumerate(STONES):
    cue('blip', t - 0.02, 0.10, -0.4 if k % 2 == 0 else 0.4, 0.3, seed=70 + k)
cue('whoosh', w('vo_06.you') - 0.05, 0.25, 0, 0.3, seed=80)
cue('hit', BUILD - 0.05, 0.75, 0, 0.7)
pk = np.zeros(int(3.0 * SR), np.float32)
for m in C('C6', 'E6', 'G6', 'B6', 'D7'):
    b_ = bell(m, 3.0); pk[:len(b_)] += b_ * 0.2
cue(None, BUILD - 0.03, 0.35, 0, 0.8, x=pk)
cue(None, BUSINESS + 0.25, 0.30, 0, 0.3, x=lowpass_fft(cine.sfx('hit', 90), 500))  # product lands in the box
for k in range(3):
    cue('blip', CL('vo_06')[1] + 0.3 + k * 0.25, 0.08, (-0.4, 0.4, 0)[k], 0.3, seed=91 + k)        # ecosystem nodes
cue('ping', w('vo_07.brand') - 0.25, 0.13, 0, 0.5)
# S5: lime wipes, success check, title
for k, t in enumerate(CUTS):
    cue('whoosh', t - 0.05, 0.28, (0.4, -0.4, 0.4, -0.3, 0.4, 0)[k], 0.3, seed=100 + k)
cue('ping', w('vo_07.customers') + 0.05, 0.14, 0, 0.4)
cue(None, TITLE + 0.05, 0.30, 0, 0.7, x=bell(nm('G5'), 3.0) + 0.6 * bell(nm('C6'), 3.0))
for k in range(5):
    tm = w("vo_08.we're") - 0.1 + (w('vo_08.journey') + 0.25 - (w("vo_08.we're") - 0.1)) * k / 4
    cue(None, tm + 0.15, 0.08, -0.4 + 0.2 * k, 0.4, x=pluck(nm(['C5', 'D5', 'E5', 'G5', 'A5'][k]), 0.8, 0.6, 0.25))
# S6
rev_whoosh(S6a + 0.3, 0.3, 120)
for k, t in enumerate(CHECKS):
    cue('blip', t + 0.1, 0.11, 0, 0.3, seed=130 + k)
cue('whoosh', E0 - 0.3, 0.25, 0, 0.4, seed=140)
logo = bell(nm('C6'), 4.0) + 0.6 * bell(nm('G6'), 4.0) + 0.4 * bell(nm('C5'), 4.0)
cue(None, E0, 0.22, 0, 0.7, x=logo)
cue(None, LB, 0.30, 0, 0.8, x=logo)                                                  # final lime accent
cue(None, LB, 0.22, 0, 0.4, x=lowpass_fft(cine.sfx('hit', 150), 700))

sfxm = fx.arr()
F = fxs.arr()
sfxm[0] += convolve(F[0], irL) * 0.7
sfxm[1] += convolve(F[1], irR) * 0.7

# ============================================================ VO + side-chain
with wave.open(os.path.join(ROOT, 'out', 'byfb01', 'vo_track.wav')) as wf:
    assert wf.getframerate() == SR and wf.getnchannels() == 1
    raw = wf.readframes(wf.getnframes())
vo = np.frombuffer(raw, np.int16).astype(np.float32) / 32768
vo = np.pad(vo, (0, max(0, N - len(vo))))[:N]
win = int(0.05 * SR)
rms = np.sqrt(np.convolve(vo ** 2, np.ones(win) / win, 'same'))
active = (rms > 0.01).astype(np.float32)
rel = int(0.35 * SR)
active = np.clip(np.convolve(active, np.ones(rel) / rel, 'same') * 1.6, 0, 1)
duck = 1 - 0.55 * active                               # about -6 dB extra under the voice

t = np.arange(N) / SR
fade = np.clip((DUR - t) / 0.6, 0, 1) * np.clip(t / 0.05, 0, 1)
mix = (music * duck * 0.68 + sfxm * 0.8) * fade
mix[0] += vo * 1.1; mix[1] += vo * 1.1
peak = np.abs(mix).max()
mix *= 0.89 / peak
out = os.path.join(ROOT, 'out', 'byfb01', 'byfb01_mix.wav')
with wave.open(out, 'wb') as wf:
    wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(SR)
    wf.writeframes((np.clip(mix.T, -1, 1) * 32767).astype(np.int16).tobytes())
for nm_, x in [('music', (music * duck * 0.68 + sfxm * 0.8) * fade), ('vo', np.stack([vo * 1.1, vo * 1.1]))]:
    with wave.open(os.path.join(ROOT, 'out', 'byfb01', f'stem_{nm_}.wav'), 'wb') as wf:
        wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(SR)
        wf.writeframes((np.clip(x.T * 0.89 / peak, -1, 1) * 32767).astype(np.int16).tobytes())
print(out, f'{DUR:.2f}s peak-normalised from {peak:.2f}')
