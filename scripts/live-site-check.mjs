// Checks the LIVE site (default https://diymeasures.com) the way a search engine sees it.
// In the private repository it was set up to run after every deploy and once a week.
// Exit code 1 if anything that blocks crawling or indexing is wrong.
//
// Usage: node scripts/live-site-check.mjs [site] [--no-redirects]
const SITE = (process.argv.find((a) => /^https?:\/\//.test(a)) ?? 'https://diymeasures.com').replace(/\/$/, '');
const CHECK_REDIRECTS = !process.argv.includes('--no-redirects');
const INDEXNOW_KEY = process.env.INDEXNOW_KEY ?? ''; // optional; the key file is not checked when empty
const host = new URL(SITE).host;
// Canonical origin of the pages; differs from SITE only when testing a local copy of the production build.
const CANONICAL = process.env.CANONICAL_ORIGIN ?? SITE;
const errors = [];
const notes = [];
const fail = (msg) => errors.push(msg);
const get = (url, opts = {}) => fetch(url, { redirect: 'manual', headers: { 'user-agent': 'DIYMeasures-LiveCheck/1.0' }, ...opts });

// 1. robots.txt
const robots = await (await get(`${SITE}/robots.txt`)).text();
if (!/^Allow: \/$/m.test(robots)) fail('robots.txt does not say "Allow: /"');
if (/^Disallow: \/$/m.test(robots)) fail('robots.txt blocks the whole site');
if (!robots.includes(`Sitemap: ${CANONICAL}/sitemap-index.xml`)) fail('robots.txt has no sitemap line');

// 2. sitemap -> list of pages
const locs = (xml) => [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
const index = await get(`${SITE}/sitemap-index.xml`);
if (index.status !== 200) fail(`sitemap-index.xml returned ${index.status}`);
const urls = [];
for (const sm of locs(await index.text())) {
  const r = await get(sm.replace(/^https:\/\/[^/]+/, SITE));
  if (r.status !== 200) fail(`${sm} returned ${r.status}`);
  urls.push(...locs(await r.text()));
}
if (urls.length === 0) fail('sitemap lists no pages');
for (const u of urls) if (!u.startsWith(`${CANONICAL}/`)) fail(`sitemap has a foreign address: ${u}`);

// 3. every page: 200, indexable, self-canonical, one H1, valid structured data, no http:// resources
for (const u of urls) {
  const path = new URL(u).pathname;
  const r = await get(SITE + path);
  const html = await r.text();
  const where = path;
  if (r.status !== 200) { fail(`${where}: status ${r.status}`); continue; }
  if (/noindex/i.test(r.headers.get('x-robots-tag') ?? '')) fail(`${where}: X-Robots-Tag noindex`);
  if (/<meta[^>]+name="robots"[^>]+noindex/i.test(html)) fail(`${where}: meta robots noindex`);
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  if (canonical !== u) fail(`${where}: canonical is ${canonical ?? 'missing'}, expected ${u}`);
  const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1 !== 1) fail(`${where}: ${h1} H1 headings`);
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(m[1]); } catch { fail(`${where}: structured data is not valid JSON`); }
    if (/hostingersite|localhost|staging\.invalid/.test(m[1])) fail(`${where}: staging address in structured data`);
  }
  if (/(?:src|href)="http:\/\//.test(html)) fail(`${where}: loads something over plain http`);
}
notes.push(`${urls.length} pages in the sitemap checked`);

// 4. 404 page, hidden files, llms.txt, IndexNow key
const nf = await get(`${SITE}/this-page-does-not-exist-${Date.now()}/`);
if (nf.status !== 404) fail(`unknown page returned ${nf.status}, expected 404`);
for (const hidden of ['/.git/config', '/.htaccess']) {
  const r = await get(SITE + hidden);
  if (r.status === 200) fail(`${hidden} is readable`);
}
const llms = await get(`${SITE}/llms.txt`);
if (llms.status !== 200) fail(`/llms.txt returned ${llms.status}`);
if (INDEXNOW_KEY) {
  const key = await get(`${SITE}/${INDEXNOW_KEY}.txt`);
  if (key.status !== 200 || (await key.text()).trim() !== INDEXNOW_KEY) fail('IndexNow key file missing or wrong');
}

// 5. redirects: every variant reaches the canonical address in ONE 301
if (CHECK_REDIRECTS) {
  const sample = urls.filter((u) => u !== `${SITE}/`).slice(0, 3).map((u) => new URL(u).pathname);
  const variants = [[`http://${host}/`, `${SITE}/`], [`http://www.${host}/`, `${SITE}/`], [`https://www.${host}/`, `${SITE}/`]];
  for (const p of sample) {
    variants.push([`http://www.${host}${p.replace(/\/$/, '')}`, `${SITE}${p}`]);
    variants.push([`${SITE}${p.replace(/\/$/, '')}`, `${SITE}${p}`]);
  }
  for (const [from, to] of variants) {
    try {
      const r = await get(from);
      const loc = r.headers.get('location');
      if (r.status !== 301 || new URL(loc, from).toString() !== to) { fail(`redirect ${from} -> ${r.status} ${loc ?? ''} (expected 301 ${to})`); continue; }
      const r2 = await get(to);
      if (r2.status !== 200) fail(`redirect target ${to} returned ${r2.status}`);
    } catch (e) { fail(`redirect ${from} failed: ${e.message}`); }
  }
  const home = await get(`${SITE}/`);
  const hsts = home.headers.get('strict-transport-security');
  if (!hsts) fail('no HSTS header on the homepage'); else notes.push(`HSTS: ${hsts}`);
}

console.log(`Live site check for ${SITE}`);
for (const n of notes) console.log(`- ${n}`);
if (errors.length) {
  for (const e of errors) console.log(`::error::${e}`);
  console.log(`\n${errors.length} problem(s) found.`);
  process.exit(1);
}
console.log('All live checks passed.');
