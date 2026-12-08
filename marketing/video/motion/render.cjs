#!/usr/bin/env node
/*
 * Motion-design renderer: an HTML scene drives every layer from one clock, window.__seek(t).
 * Headless Chromium renders each frame at an exact time (deterministic, no real-time playback),
 * and the frames are piped straight into ffmpeg.
 *
 *   node render.cjs <scene.html> <out.mp4> [--fps 30] [--scale 1|2] [--from s] [--to s] [--audio a.wav]
 *   node render.cjs <scene.html> <dir> --stills 0.5,1.2,3   (writes PNG stills for review)
 *
 * Layout is always 1080 x 1920 CSS px; --scale 2 renders the same layout at 2160 x 3840 (4K).
 * The scene must define window.__duration and window.__seek(t), and may set window.__ready (a Promise).
 * Needs: npm i @sparticuz/chromium@131 puppeteer-core@23 (in /tmp/shot), LD_LIBRARY_PATH=/tmp/al2023/lib
 */
const path = require('path');
const fs = require('fs');
const { spawn, execSync } = require('child_process');
const req = (m) => require(require.resolve(m, { paths: [process.env.MOTION_NODE_PATH || '/tmp/shot', __dirname] }));
const chromium = req('@sparticuz/chromium');
const puppeteer = req('puppeteer-core');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const [scene, out] = argv;
const fps = +opt('fps', 30), scale = +opt('scale', 1);
const stills = opt('stills', null);
const FF = process.env.FFMPEG ||
  execSync('python3 -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())"').toString().trim();

(async () => {
  const browser = await puppeteer.launch({
    executablePath: await chromium.executablePath(),
    // software raster: ~10x faster than the bundled SwiftShader GL path on a CPU-only sandbox
    args: [...chromium.args.filter((a) => !/gpu|angle|gl=|swiftshader|single-process/i.test(a)),
      '--disable-gpu', '--disable-gpu-compositing', '--allow-file-access-from-files', '--force-color-profile=srgb'],
    headless: 'shell',
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: scale });
  page.on('console', (m) => console.log('[page]', m.text()));
  page.on('pageerror', (e) => console.log('[page error]', e.message));
  await page.goto('file://' + path.resolve(scene), { waitUntil: 'load' });
  await page.evaluate(async () => { await document.fonts.ready; if (window.__ready) await window.__ready; });
  const duration = await page.evaluate(() => window.__duration);

  if (stills) {
    fs.mkdirSync(out, { recursive: true });
    for (const t of stills.split(',').map(Number)) {
      await page.evaluate((x) => window.__seek(x), t);
      await page.screenshot({ path: path.join(out, `still_${t.toFixed(2)}.png`) });
    }
    await browser.close();
    return;
  }

  const t0 = +opt('from', 0), t1 = +opt('to', duration);
  const n = Math.round((t1 - t0) * fps);
  const audio = opt('audio', null);
  const args = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-'];
  if (audio) args.push('-ss', String(t0), '-i', audio);
  args.push('-c:v', 'libx264', '-preset', opt('preset', 'medium'), '-crf', opt('crf', '14'), '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-threads', '2');
  if (audio) args.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
  args.push('-movflags', '+faststart', out);
  const ff = spawn(FF, args, { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((res, rej) => ff.on('close', (c) => (c ? rej(new Error('ffmpeg ' + c)) : res())));

  const started = Date.now();
  for (let i = 0; i < n; i++) {
    const t = t0 + i / fps;
    await page.evaluate((x) => window.__seek(x), t);
    const buf = await page.screenshot({ type: 'jpeg', quality: 96, optimizeForSpeed: true });
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % 30 === 0) console.log(`frame ${i}/${n}  t=${t.toFixed(2)}  ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
  ff.stdin.end();
  await done;
  await browser.close();
  console.log(`wrote ${out} (${n} frames, ${((Date.now() - started) / 1000).toFixed(0)}s)`);
})().catch((e) => { console.error('ERR', e); process.exit(1); });
