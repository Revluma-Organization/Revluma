import sys, numpy as np
sys.path.insert(0, '.')
import cine
SR = cine.SR
v = np.zeros(int(6.0 * SR), np.float32)
cues = [(0.10, 'whoosh'), (0.80, 'hit'), (1.40, 'whoosh')]
cues += [(1.50 + 0.07 * k, 'blip') for k in range(6)]
cues += [(2.55, 'whoosh'), (2.74, 'hit'), (3.40, 'whoosh'), (3.58, 'hit')]
cues += [(4.30 + 0.055 * k, 'blip') for k in range(7)]
cues += [(4.96 + 0.03 * k, 'key') for k in range(17)]
cine.SFX_GAIN.update({'whoosh': 0.5, 'hit': 0.8, 'blip': 0.18, 'key': 0.35})
out = cine.mix_sfx(v, cues)
cine.write_wav(out, 'motion/examples/assets/sfx.wav')
print('ok')
