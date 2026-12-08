"""Contact sheet of render.cjs stills: python3 tools/stillsheet.py <dir> <out.jpg> [cols] [thumb_w] [t0] [t1]"""
import glob, os, sys
from PIL import Image, ImageDraw
d, out = sys.argv[1], sys.argv[2]
cols = int(sys.argv[3]) if len(sys.argv) > 3 else 5
tw = int(sys.argv[4]) if len(sys.argv) > 4 else 300
t0 = float(sys.argv[5]) if len(sys.argv) > 5 else -1
t1 = float(sys.argv[6]) if len(sys.argv) > 6 else 1e9
fs = [(float(os.path.basename(f)[6:-4]), f) for f in glob.glob(os.path.join(d, 'still_*.png'))]
fs = sorted(x for x in fs if t0 <= x[0] <= t1)
th = int(tw * 16 / 9)
rows = (len(fs) + cols - 1) // cols
S = Image.new('RGB', (cols * (tw + 8) + 8, rows * (th + 34) + 8), (40, 40, 40))
dr = ImageDraw.Draw(S)
for i, (t, f) in enumerate(fs):
    x, y = 8 + (i % cols) * (tw + 8), 8 + (i // cols) * (th + 34)
    S.paste(Image.open(f).convert('RGB').resize((tw, th), Image.LANCZOS), (x, y + 26))
    dr.text((x + 4, y + 6), f'{t:.2f}s', fill=(255, 255, 0))
S.save(out, quality=88)
print(out, S.size)
