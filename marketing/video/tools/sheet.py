"""Contact sheet of a video: python3 sheet.py <video> <out.jpg> <fps> <cols> <start> <end> [thumb_w]"""
import subprocess, sys, os, tempfile, imageio_ffmpeg
from PIL import Image, ImageDraw, ImageFont
FF = imageio_ffmpeg.get_ffmpeg_exe()
src, out, fps, cols, start, end = sys.argv[1], sys.argv[2], float(sys.argv[3]), int(sys.argv[4]), float(sys.argv[5]), float(sys.argv[6])
tw = int(sys.argv[7]) if len(sys.argv) > 7 else 300
with tempfile.TemporaryDirectory() as tmp:
    subprocess.run([FF, '-v', 'error', '-ss', str(start), '-to', str(end), '-i', src, '-vf', f'fps={fps},scale={tw}:-2', f'{tmp}/%04d.png'], check=True)
    ims = [Image.open(os.path.join(tmp, f)).convert('RGB') for f in sorted(os.listdir(tmp))]
w, h = ims[0].size; rows = (len(ims) + cols - 1) // cols
sheet = Image.new('RGB', (cols * w, rows * h), (40, 0, 0)); d = ImageDraw.Draw(sheet); fnt = ImageFont.load_default(size=18)
for i, im in enumerate(ims):
    x, y = (i % cols) * w, (i // cols) * h; sheet.paste(im, (x, y))
    d.rectangle([x, y, x + 62, y + 22], fill=(0, 0, 0)); d.text((x + 3, y + 1), f'{start + i / fps:.2f}', fill=(255, 220, 0), font=fnt)
sheet.save(out, quality=88); print(out, len(ims), sheet.size)
