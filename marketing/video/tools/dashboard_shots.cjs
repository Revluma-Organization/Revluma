// Screenshots of the REAL Revluma dashboard components for story videos.
// Uses the dashboard's own DEV-only preview routes (sample data built into the repo,
// no backend). Crops used in Part 2 are listed in STORY_SERIES.md.
//
//   cd Frontend/Dashboard && npm ci && npx vite --host 127.0.0.1 --port 5199 --strictPort
//   mkdir -p /tmp/shot/raw && cd /tmp/shot && npm i @sparticuz/chromium@131 puppeteer-core@23
//   AWS_EXECUTION_ENV=AWS_Lambda_nodejs20.x node -e "require('@sparticuz/chromium').executablePath()"   # unpacks libs
//   cp <repo>/marketing/video/tools/dashboard_shots.cjs . && LD_LIBRARY_PATH=/tmp/al2023/lib:/tmp node dashboard_shots.cjs
const chromium = require('@sparticuz/chromium');
const puppeteer = require('puppeteer-core');
// name, path, heading text, min width of the card to climb to, viewport height
const jobs = [
  ['perf_full', '/dashboard/__preview/performance', null, 0, 1400],
  ['briefdoc_full', '/dashboard/__preview/brief-document', 'Operational Brief', 0, 2600],
  ['readiness_full', '/dashboard/__preview/store-readiness', 'Store readiness', 0, 1500],
  ['investigation_full', '/dashboard/__preview/investigation', null, 0, 1000],
];
(async () => {
  const b = await puppeteer.launch({ executablePath: await chromium.executablePath(), args: [...chromium.args, '--no-sandbox'], headless: true });
  const p = await b.newPage();
  await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  for (const [name, path, heading, minW, vh] of jobs) {
    await p.setViewport({ width: 1600, height: vh, deviceScaleFactor: 2 });
    await p.goto('http://127.0.0.1:5199' + path, { waitUntil: 'networkidle0', timeout: 60000 });
    await new Promise(r => setTimeout(r, 2500));
    let clip = null;
    if (heading && minW) {
      clip = await p.evaluate((heading, minW) => {
        const el = [...document.querySelectorAll('h1,h2,h3,p,span,div')].find(e => e.childElementCount === 0 && e.textContent.trim() === heading);
        if (!el) return null;
        let n = el;
        while (n && n.getBoundingClientRect().width < minW) n = n.parentElement;
        const r = n.getBoundingClientRect();
        return { x: r.x, y: r.y + window.scrollY, width: r.width, height: r.height };
      }, heading, minW);
      console.log(name, JSON.stringify(clip));
    }
    await p.screenshot({ path: `raw/${name}.png`, fullPage: !clip, clip: clip || undefined });
    // also dump section headings with their y positions for cropping
    const hs = await p.evaluate(() => [...document.querySelectorAll('h1,h2,h3')].map(h => `${Math.round(h.getBoundingClientRect().y + scrollY)}:${Math.round(h.getBoundingClientRect().x)}:${h.textContent.trim().slice(0, 50)}`));
    console.log(name, 'H', hs.join(' | '), 'docH', await p.evaluate(() => document.documentElement.scrollHeight));
  }
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
