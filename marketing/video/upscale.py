"""
AI upscaler for the episode art: Real-ESRGAN "realesr-animevideov3" (an
anime-trained 4x model, BSD-3 licence, Xintao Wang et al.), run in plain numpy.

    python3 marketing/video/upscale.py in.png out.png [--scale 4]

The weights are read straight from the ncnn export (.param + .bin, 1.2 MB),
because this machine has no GPU and no PyTorch. The network is
SRVGGNetCompact: 18 3x3 convolutions (64 channels) with PReLU, a pixel shuffle,
plus a nearest-neighbour upsampled copy of the input. Each conv is computed as
nine 64x64 matrix products over shifted views, tile by tile, so memory stays
small. Fetch the model once with:

    mkdir -p /tmp/sr && cd /tmp/sr && for f in realesr-animevideov3-x4.param realesr-animevideov3-x4.bin; do
      gh api -H "Accept: application/vnd.github.raw" repos/k4yt3x/video2x/contents/models/realesrgan/$f > $f; done
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

MODEL_DIR = Path("/tmp/sr")
FP16_TAG = 0x01306B47


def load_model(scale=4, model="realesr-animevideov3"):
    """model: realesr-animevideov3 (cel art, x2/x3/x4) or realesr-generalv3 (photos, x4); same compact SRVGG net."""
    param = (MODEL_DIR / f"{model}-x{scale}.param").read_text().split("\n")
    blob = (MODEL_DIR / f"{model}-x{scale}.bin").read_bytes()
    off, layers = 0, []
    for line in param[2:]:
        parts = line.split()
        if not parts:
            continue
        kind = parts[0]
        kv = dict(p.split("=") for p in parts if "=" in p)
        if kind == "Convolution":
            out_c, n = int(kv["0"]), int(kv["6"])
            tag = int.from_bytes(blob[off:off + 4], "little")
            off += 4
            if tag == FP16_TAG:
                w = np.frombuffer(blob, np.float16, n, off).astype(np.float32)
                off += 2 * n
            elif tag == 0:
                w = np.frombuffer(blob, np.float32, n, off).copy()
                off += 4 * n
            else:
                raise ValueError(f"unknown weight tag {tag:#x}")
            in_c = n // (out_c * 9)
            b = np.frombuffer(blob, np.float32, out_c, off).copy()
            off += 4 * out_c
            # (out, in, 3, 3) -> 9 matrices of (out, in), one per kernel tap
            w = w.reshape(out_c, in_c, 3, 3).transpose(2, 3, 0, 1).reshape(9, out_c, in_c)
            layers.append(("conv", w, b))
        elif kind == "PReLU":
            n = int(kv["0"])
            a = np.frombuffer(blob, np.float32, n, off).copy()
            off += 4 * n
            layers.append(("prelu", a))
    assert off == len(blob), f"parsed {off} of {len(blob)} bytes"
    return layers


def conv3x3(x, w, b):
    """x: (C, H, W) -> (O, H, W), zero padding 1."""
    c, h, wd = x.shape
    xp = np.pad(x, ((0, 0), (1, 1), (1, 1)))
    out = np.empty((w.shape[1], h * wd), np.float32)
    out[:] = b[:, None]
    k = 0
    for dy in range(3):
        for dx in range(3):
            out += w[k] @ xp[:, dy:dy + h, dx:dx + wd].reshape(c, -1)
            k += 1
    return out.reshape(-1, h, wd)


def run_tile(layers, x, scale):
    y = x
    for layer in layers:
        if layer[0] == "conv":
            y = conv3x3(y, layer[1], layer[2])
        else:
            a = layer[1][:, None, None]
            y = np.where(y > 0, y, y * a)
    c, h, w = y.shape  # pixel shuffle: (3*s*s, h, w) -> (3, h*s, w*s)
    y = y.reshape(3, scale, scale, h, w).transpose(0, 3, 1, 4, 2).reshape(3, h * scale, w * scale)
    base = x.repeat(scale, axis=1).repeat(scale, axis=2)
    return y + base


def upscale(img: Image.Image, scale=4, tile=192, pad=12, layers=None) -> Image.Image:
    layers = layers or load_model(scale)
    x = np.asarray(img.convert("RGB"), np.float32).transpose(2, 0, 1) / 255.0
    _, h, w = x.shape
    out = np.zeros((3, h * scale, w * scale), np.float32)
    for ty in range(0, h, tile):
        for tx in range(0, w, tile):
            y0, x0 = max(0, ty - pad), max(0, tx - pad)
            y1, x1 = min(h, ty + tile + pad), min(w, tx + tile + pad)
            r = run_tile(layers, x[:, y0:y1, x0:x1], scale)
            th, tw = min(tile, h - ty), min(tile, w - tx)
            oy, ox = (ty - y0) * scale, (tx - x0) * scale
            out[:, ty * scale:(ty + th) * scale, tx * scale:(tx + tw) * scale] = \
                r[:, oy:oy + th * scale, ox:ox + tw * scale]
    out = np.clip(out * 255.0 + 0.5, 0, 255).astype(np.uint8).transpose(1, 2, 0)
    return Image.fromarray(out)


if __name__ == "__main__":
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    scale = int(sys.argv[sys.argv.index("--scale") + 1]) if "--scale" in sys.argv else 4
    model = sys.argv[sys.argv.index("--model") + 1] if "--model" in sys.argv else "realesr-animevideov3"
    t = time.time()
    im = Image.open(src)
    upscale(im, scale, layers=load_model(scale, model)).save(dst)
    print(f"{src.name}: {im.size} -> x{scale} in {time.time() - t:.0f}s -> {dst}")
