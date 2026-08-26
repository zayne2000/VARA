#!/usr/bin/env node
// Crawl a site and capture full-page screenshots of every page, plus a
// contact-sheet index for review.
//
//   node tools/screenshot-site.mjs https://example.com [--out dir] [--max 100]
//                                  [--no-mobile] [--include-hash]
//
// Needs the globally installed playwright:
//   NODE_PATH=/opt/node22/lib/node_modules node tools/screenshot-site.mjs <url>

import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(import.meta.url);

function loadPlaywright() {
  const candidates = [
    'playwright',
    '/opt/node22/lib/node_modules/playwright',
    '/usr/lib/node_modules/playwright',
    '/usr/local/lib/node_modules/playwright',
  ];
  for (const id of candidates) {
    try { return require(id); } catch {}
  }
  throw new Error('playwright not found — install it or set NODE_PATH to the global node_modules');
}

const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith('--'));
if (!base) {
  console.error('usage: screenshot-site.mjs <url> [--out dir] [--max N] [--no-mobile] [--include-hash]');
  process.exit(1);
}
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const outDir = path.resolve(flag('out', 'screenshots'));
const maxPages = Number(flag('max', 100));
const mobile = !args.includes('--no-mobile');
const includeHash = args.includes('--include-hash');

const origin = new URL(base).origin;

const SKIP_EXT = /\.(pdf|zip|png|jpe?g|gif|svg|webp|avif|mp4|webm|mp3|docx?|xlsx?|pptx?|csv|rss|xml|json)$/i;

function normalize(href, from) {
  let u;
  try { u = new URL(href, from); } catch { return null; }
  if (u.origin !== origin) return null;
  if (!/^https?:$/.test(u.protocol)) return null;
  if (SKIP_EXT.test(u.pathname)) return null;
  u.search = '';
  if (!includeHash) u.hash = '';
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
  return u.toString();
}

function slug(url) {
  const u = new URL(url);
  const p = (u.pathname + (u.hash ? `_${u.hash.slice(1)}` : '')).replace(/^\//, '');
  const s = p.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-|-$/g, '');
  return s === '' ? 'home' : s.slice(0, 90);
}

// Pull URLs out of sitemap.xml (following sitemap-index files one level).
async function fromSitemap(page) {
  const found = new Set();
  const queue = [new URL('/sitemap.xml', origin).toString()];
  const seen = new Set();
  while (queue.length) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    let xml;
    try {
      const res = await page.request.get(url, { timeout: 20000 });
      if (!res.ok()) continue;
      xml = await res.text();
    } catch { continue; }
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);
    const isIndex = /<sitemapindex/i.test(xml);
    for (const loc of locs) {
      if (isIndex) queue.push(loc);
      else {
        const n = normalize(loc, origin);
        if (n) found.add(n);
      }
    }
  }
  return [...found];
}

const results = [];

const { chromium, devices } = loadPlaywright();

const browser = await chromium.launch();
const desktop = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});
const phone = mobile ? await browser.newContext({ ...devices['iPhone 13'] }) : null;

await mkdir(outDir, { recursive: true });

const scratch = await desktop.newPage();
const start = normalize(base, base) ?? base;
const seeded = await fromSitemap(scratch);
await scratch.close();
if (seeded.length) console.log(`sitemap.xml: ${seeded.length} url(s)`);

const queue = [start, ...seeded];
const visited = new Set();

async function settle(page) {
  try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch {}
  // trigger lazy-loaded imagery, then return to the top before shooting
  await page.evaluate(async () => {
    const step = Math.round(window.innerHeight * 0.8);
    for (let y = 0; y < document.body.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
    window.scrollTo(0, 0);
  }).catch(() => {});
  await page.waitForTimeout(500);
}

while (queue.length && visited.size < maxPages) {
  const url = queue.shift();
  if (!url || visited.has(url)) continue;
  visited.add(url);

  const name = slug(url);
  const page = await desktop.newPage();
  const entry = { url, name, status: null, title: '', error: null, desktop: null, mobile: null };
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    entry.status = res ? res.status() : null;
    await settle(page);
    entry.title = await page.title();

    const shot = `${name}.desktop.png`;
    await page.screenshot({ path: path.join(outDir, shot), fullPage: true });
    entry.desktop = shot;

    for (const href of await page.$$eval('a[href]', (as) => as.map((a) => a.getAttribute('href')))) {
      const n = normalize(href, url);
      if (n && !visited.has(n) && !queue.includes(n)) queue.push(n);
    }
  } catch (err) {
    entry.error = String(err.message || err).split('\n')[0];
  } finally {
    await page.close();
  }

  if (phone && !entry.error) {
    const mp = await phone.newPage();
    try {
      await mp.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await settle(mp);
      const shot = `${name}.mobile.png`;
      await mp.screenshot({ path: path.join(outDir, shot), fullPage: true });
      entry.mobile = shot;
    } catch (err) {
      entry.error = String(err.message || err).split('\n')[0];
    } finally {
      await mp.close();
    }
  }

  results.push(entry);
  console.log(`${entry.error ? 'FAIL' : String(entry.status ?? '')}\t${url}${entry.error ? ` — ${entry.error}` : ''}`);
}

await browser.close();

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const contactSheet = `<!doctype html>
<meta charset="utf-8">
<title>Screenshots — ${esc(origin)}</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 2rem; background: #fafafa; color: #111; }
  section { margin: 0 0 3rem; }
  h2 { font-size: 1rem; margin: 0 0 .25rem; }
  .meta { color: #666; font-size: .85rem; margin-bottom: .75rem; }
  .row { display: flex; gap: 1rem; align-items: flex-start; }
  figure { margin: 0; }
  figcaption { font-size: .8rem; color: #666; }
  img { border: 1px solid #ddd; background: #fff; max-height: 900px; width: auto; }
  .desktop img { max-width: 900px; }
  .mobile img { max-width: 260px; }
  .err { color: #b00; }
</style>
<h1>${esc(origin)} — ${results.length} page(s)</h1>
${results.map((r) => `<section>
  <h2><a href="${esc(r.url)}">${esc(r.url)}</a></h2>
  <div class="meta">${esc(r.title)} — HTTP ${esc(r.status ?? '?')}${r.error ? ` <span class="err">${esc(r.error)}</span>` : ''}</div>
  <div class="row">
    ${r.desktop ? `<figure class="desktop"><img src="${esc(r.desktop)}"><figcaption>desktop 1440</figcaption></figure>` : ''}
    ${r.mobile ? `<figure class="mobile"><img src="${esc(r.mobile)}"><figcaption>mobile 390</figcaption></figure>` : ''}
  </div>
</section>`).join('\n')}
`;
await writeFile(path.join(outDir, 'index.html'), contactSheet);
await writeFile(path.join(outDir, 'pages.json'), JSON.stringify(results, null, 2));

console.log(`\n${results.length} page(s) → ${outDir}`);
console.log(`contact sheet: ${path.join(outDir, 'index.html')}`);
