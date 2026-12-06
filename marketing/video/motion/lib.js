/* Motion library: easing, keyframes, kinetic type helpers. Every function is a pure function of time t,
 * so any frame can be rendered in any order (the renderer seeks frame by frame). */
(function () {
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, p) => a + (b - a) * p;
  const E = {
    linear: (p) => p,
    outCubic: (p) => 1 - Math.pow(1 - p, 3),
    inCubic: (p) => p * p * p,
    inOutCubic: (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
    outExpo: (p) => (p >= 1 ? 1 : 1 - Math.pow(2, -10 * p)),
    inExpo: (p) => (p <= 0 ? 0 : Math.pow(2, 10 * p - 10)),
    inOutExpo: (p) => (p <= 0 ? 0 : p >= 1 ? 1 : p < 0.5 ? Math.pow(2, 20 * p - 10) / 2 : (2 - Math.pow(2, -20 * p + 10)) / 2),
    outBack: (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); },
    outQuint: (p) => 1 - Math.pow(1 - p, 5),
  };
  /** progress of t through [a, b], eased */
  const prog = (t, a, b, ease = E.outExpo) => ease(clamp((t - a) / (b - a)));
  /** velocity of an eased move (per second, normalised) for motion blur */
  const vel = (t, a, b, ease = E.outExpo) => {
    const h = 1 / 120;
    return (prog(t + h, a, b, ease) - prog(t - h, a, b, ease)) / (2 * h);
  };
  /** visible window helper: 1 inside [a, b], with fade in/out durations */
  const win = (t, a, b, fin = 0.12, fout = 0.12) => Math.min(prog(t, a, a + fin, E.outCubic), 1 - prog(t, b - fout, b, E.inCubic));

  // seeded PRNG so letter-scramble timings are identical on every frame
  const rng = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

  /** wrap each letter of el in a span; returns spans */
  function letters(el) {
    const txt = el.textContent; el.textContent = '';
    return [...txt].map((ch) => {
      const s = document.createElement('span'); s.className = 'ch'; s.textContent = ch === ' ' ? '\u00a0' : ch;
      el.appendChild(s); return s;
    });
  }

  // SVG filters for directional motion blur: one per element id, stdDeviation updated per frame
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', 0); svg.setAttribute('height', 0); svg.style.position = 'absolute';
  document.documentElement.appendChild(svg);
  const filters = {};
  function mblur(el, dx, dy = 0) {
    const id = el.dataset.mb || (el.dataset.mb = 'mb' + Object.keys(filters).length);
    if (!filters[id]) {
      const f = document.createElementNS('http://www.w3.org/2000/svg', 'filter');
      f.setAttribute('id', id); f.setAttribute('x', '-50%'); f.setAttribute('y', '-50%');
      f.setAttribute('width', '200%'); f.setAttribute('height', '200%');
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'feGaussianBlur');
      f.appendChild(g); svg.appendChild(f); filters[id] = g;
    }
    const ax = Math.abs(dx), ay = Math.abs(dy);
    if (ax < 0.3 && ay < 0.3) { el.style.filter = el.dataset.extraFilter || ''; return; }
    filters[id].setAttribute('stdDeviation', `${ax.toFixed(2)} ${ay.toFixed(2)}`);
    el.style.filter = `url(#${id}) ${el.dataset.extraFilter || ''}`;
  }

  function set(el, { x = 0, y = 0, s = 1, sx, sy, r = 0, rx = 0, ry = 0, o = 1, blur = 0, persp = 0 } = {}) {
    const p = persp ? `perspective(${persp}px) ` : '';
    const scl = sx !== undefined || sy !== undefined ? `scale(${sx ?? s}, ${sy ?? s})` : `scale(${s})`;
    el.style.transform = `${p}translate(${x}px, ${y}px) rotateX(${rx}deg) rotateY(${ry}deg) rotate(${r}deg) ${scl}`;
    el.style.opacity = o;
    if (blur > 0.05) el.style.filter = `blur(${blur.toFixed(2)}px)`; else if (!el.dataset.mb) el.style.filter = '';
  }

  /** keyframes: kf(t, [[t0, v0], [t1, v1, ease?], ...]) -> value; v may be a number or an array of numbers */
  function kf(t, keys) {
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      const [t1, v1, ease = E.inOutCubic] = keys[i], [t0, v0] = keys[i - 1];
      if (t <= t1) {
        const p = ease(clamp((t - t0) / (t1 - t0)));
        return Array.isArray(v0) ? v0.map((a, k) => lerp(a, v1[k], p)) : lerp(v0, v1, p);
      }
    }
    return keys[keys.length - 1][1];
  }
  /** smooth closed blob path through points generated in polar coordinates (Catmull-Rom -> cubic Bezier) */
  function blobPath(cx, cy, R, t, seed = 1, n = 9, amp = 0.12) {
    const r = rng(seed), ph = Array.from({ length: 4 }, () => [r() * 6.28, 0.4 + r() * 0.9]);
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      let k = 1;
      ph.forEach(([p, w], j) => { k += (amp / (j + 1)) * Math.sin((j + 2) * a + p + w * t); });
      pts.push([cx + Math.cos(a) * R * k, cy + Math.sin(a) * R * k]);
    }
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
    return d + 'Z';
  }

  window.M = { clamp, lerp, E, prog, vel, win, rng, letters, mblur, set, kf, blobPath };
})();
