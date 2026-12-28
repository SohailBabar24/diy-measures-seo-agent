// SEO agent: daily evidence collection for the LIVE site (default https://diymeasures.com).
// Read-only. It changes nothing on the site. It only measures and writes one JSON file.
//
// Planned to run from GitHub Actions once every 24 hours (see workflow/seo-agent.yml), or by hand.
// The JSON is the evidence the SEO agent uses for the dashboard, the daily report and
// the checklists. Nothing in it is estimated: every value is measured in this run.
//
// Usage: node scripts/daily-audit.mjs [site] [--out file.json] [--no-external] [--no-redirects]
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import tls from 'node:tls';

const argv = process.argv.slice(2);
const SITE = (argv.find((a) => /^https?:\/\//.test(a)) ?? 'https://diymeasures.com').replace(/\/$/, '');
const OUT = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : 'agent-audit.json';
const CHECK_EXTERNAL = !argv.includes('--no-external');
const CHECK_REDIRECTS = !argv.includes('--no-redirects');
const CANONICAL = process.env.CANONICAL_ORIGIN ?? SITE;
// Optional: address of a password-protected test site that must never be public. Not checked when empty.
const STAGING = process.env.STAGING_URL ?? '';
const UA = 'DIYMeasures-SEOAgent/1.0 (+https://diymeasures.com/contact/)';
const started = Date.now();

const issues = [];
// severity: critical (site down / deindex risk), high, medium, low. rows = checklist row numbers it affects.
const issue = (severity, area, message, rows = []) => issues.push({ severity, area, message, rows });

async function timed(url, opts = {}) {
  const t = performance.now();
  try {
    const r = await fetch(url, { redirect: 'manual', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000), ...opts });
    const body = opts.method === 'HEAD' ? '' : await r.text();
    return { status: r.status, ms: Math.round(performance.now() - t), headers: r.headers, body, location: r.headers.get('location') };
  } catch (e) {
    return { status: 0, ms: Math.round(performance.now() - t), error: e.cause?.code ?? e.message, headers: new Headers(), body: '' };
  }
}

// ---------- 1. TLS certificate ----------
function certInfo(host) {
  return new Promise((resolve) => {
    const s = tls.connect({ host, port: 443, servername: host, timeout: 15000 }, () => {
      const c = s.getPeerCertificate();
      s.end();
      const validTo = new Date(c.valid_to);
      resolve({ host, issuer: c.issuer?.O ?? c.issuer?.CN ?? null, validTo: validTo.toISOString(), daysLeft: Math.floor((validTo - Date.now()) / 864e5), authorized: s.authorized });
    });
    s.on('error', (e) => resolve({ host, error: e.message }));
    s.on('timeout', () => { s.destroy(); resolve({ host, error: 'timeout' }); });
  });
}
const host = new URL(SITE).host;
const certificate = SITE.startsWith('https://') ? await certInfo(host) : { host, skipped: 'not https' };
if (certificate.error) issue('critical', 'security', `TLS certificate check failed: ${certificate.error}`, [25]);
else if (certificate.daysLeft !== undefined && certificate.daysLeft < 14) issue('high', 'security', `TLS certificate expires in ${certificate.daysLeft} days`, [25]);

// ---------- 2. Existing crawl/index check (robots, sitemap, canonical, noindex, H1, schema JSON, 404, redirects, HSTS) ----------
const lc = spawnSync(process.execPath, [new URL('./live-site-check.mjs', import.meta.url).pathname, SITE, ...(CHECK_REDIRECTS ? [] : ['--no-redirects'])], { encoding: 'utf8', env: process.env, timeout: 600000 });
const lcOut = (lc.stdout ?? '') + (lc.stderr ?? '');
const liveCheck = {
  passed: lc.status === 0,
  errors: [...lcOut.matchAll(/::error::(.*)/g)].map((m) => m[1]),
  notes: [...lcOut.matchAll(/^- (.*)$/gm)].map((m) => m[1]),
};
for (const e of liveCheck.errors) {
  const sev = /noindex|blocks the whole site|sitemap|status 5|robots/i.test(e) ? 'critical' : 'high';
  issue(sev, 'crawl-index', e, [45, 47, 51, 54]);
}

// ---------- 3. Sitemap -> pages ----------
const locs = (xml) => [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
const lastmods = (xml) => [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => ({ loc: m[1].match(/<loc>(.*?)<\/loc>/)?.[1], lastmod: m[1].match(/<lastmod>(.*?)<\/lastmod>/)?.[1] ?? null }));
const sitemapEntries = [];
const idx = await timed(`${SITE}/sitemap-index.xml`);
for (const sm of locs(idx.body)) {
  const r = await timed(sm.replace(/^https:\/\/[^/]+/, SITE));
  sitemapEntries.push(...lastmods(r.body));
}

// ---------- 4. Every page: availability, speed, on-page SEO, content inventory ----------
const strip = (s) => s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
const decode = (s) => (s ?? '').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const pageType = (p) => p === '/' ? 'home' : p.startsWith('/calculators/') ? (/-calculator\/$/.test(p) ? 'calculator' : 'hub') : p.startsWith('/guides/') ? (p === '/guides/' ? 'hub' : 'guide') : 'trust';
const pages = [];
const internalTargets = new Map(); // path -> Set(from)
const externalTargets = new Map(); // url -> Set(from)
for (const { loc, lastmod } of sitemapEntries) {
  const path = new URL(loc).pathname;
  const r = await timed(SITE + path);
  const html = r.body;
  const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? html;
  const text = strip(main);
  const title = decode(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.trim());
  const desc = decode(html.match(/<meta name="description" content="([^"]*)"/i)?.[1]);
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const schemaTypes = [...html.matchAll(/"@type"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
  const dateModified = html.match(/"dateModified"\s*:\s*"([^"]+)"/)?.[1] ?? null;
  const links = [...main.matchAll(/<a\b[^>]*href="([^"#]+)[^"]*"/gi)].map((m) => decode(m[1]));
  let internal = 0;
  let external = 0;
  for (const l of links) {
    if (l.startsWith('mailto:') || l.startsWith('tel:')) continue;
    const u = new URL(l, SITE + path);
    if (u.origin === new URL(SITE).origin || u.origin === new URL(CANONICAL).origin) {
      internal++;
      if (!internalTargets.has(u.pathname)) internalTargets.set(u.pathname, new Set());
      internalTargets.get(u.pathname).add(path);
    } else if (/^https?:$/.test(u.protocol)) {
      external++;
      const key = u.toString();
      if (!externalTargets.has(key)) externalTargets.set(key, new Set());
      externalTargets.get(key).add(path);
    }
  }
  // Every <a> in the whole page (nav + footer too) counts for "is this page linked from somewhere"
  for (const m of html.matchAll(/<a\b[^>]*href="([^"#]+)[^"]*"/gi)) {
    try {
      const u = new URL(decode(m[1]), SITE + path);
      if (u.origin === new URL(SITE).origin) {
        if (!internalTargets.has(u.pathname)) internalTargets.set(u.pathname, new Set());
        internalTargets.get(u.pathname).add(path);
      }
    } catch { /* ignore bad href */ }
  }
  const p = {
    path, type: pageType(path), status: r.status, ms: r.ms, kb: Math.round(Buffer.byteLength(html) / 1024),
    title, titleLen: title?.length ?? 0, description: desc, descLen: desc?.length ?? 0,
    h1: decode(strip(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '')), h2: (main.match(/<h2[\s>]/gi) ?? []).length,
    words: text ? text.split(' ').length : 0, images: imgs.length, imagesNoAlt: imgs.filter((i) => !/\salt(?:=|[\s>/])/i.test(i)).length,
    internalLinks: internal, externalLinks: external, schemaTypes: [...new Set(schemaTypes)], dateModified, sitemapLastmod: lastmod,
    headings: [...main.matchAll(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/gi)].map((m) => decode(strip(m[1]))),
    intro: text.split(' ').slice(0, 100).join(' '),
    text: text.toLowerCase(),
    hasFaq: /<h2[^>]*>[^<]*(?:FAQ|Frequently asked)/i.test(main) || schemaTypes.includes('FAQPage'),
  };
  pages.push(p);
  if (r.status !== 200) issue('critical', 'availability', `${path} returned ${r.status}${r.error ? ` (${r.error})` : ''}`, [56]);
  if (r.ms > 3000) issue('medium', 'performance', `${path} took ${r.ms} ms to download (server response)`, [113]);
  if (!title) issue('high', 'on-page', `${path}: no <title>`, [64]);
  else if (p.titleLen > 60) issue('low', 'on-page', `${path}: title is ${p.titleLen} characters (Google may cut it after ~60)`, [64]);
  if (!desc) issue('medium', 'on-page', `${path}: no meta description`, [65]);
  else if (p.descLen < 70 || p.descLen > 165) issue('low', 'on-page', `${path}: meta description is ${p.descLen} characters (aim 120-160)`, [65]);
  if (p.imagesNoAlt) issue('medium', 'accessibility', `${path}: ${p.imagesNoAlt} image(s) without alt attribute`, [104]);
  if (p.type !== 'trust' && p.type !== 'home' && p.words < 300) issue('medium', 'content', `${path}: only ${p.words} words of main content (thin-content risk)`, [87]);
}
const noLastmod = pages.filter((p) => !p.sitemapLastmod).map((p) => p.path);
if (noLastmod.length) issue('low', 'crawl-index', `${noLastmod.length} of ${pages.length} sitemap pages have no <lastmod> (${noLastmod.slice(0, 4).join(', ')}${noLastmod.length > 4 ? ', ...' : ''})`, [48]);
// duplicates
const dup = (key) => {
  const m = new Map();
  for (const p of pages) if (p[key]) m.set(p[key], [...(m.get(p[key]) ?? []), p.path]);
  return [...m.entries()].filter(([, v]) => v.length > 1);
};
for (const [t, ps] of dup('title')) issue('medium', 'on-page', `Duplicate title "${t}" on ${ps.join(', ')}`, [64]);
for (const [t, ps] of dup('description')) issue('medium', 'on-page', `Duplicate meta description on ${ps.join(', ')} ("${t.slice(0, 50)}...")`, [65]);
// orphans (sitemap pages that no other page links to)
const orphans = pages.filter((p) => p.path !== '/' && ![...(internalTargets.get(p.path) ?? [])].some((f) => f !== p.path)).map((p) => p.path);
for (const o of orphans) issue('medium', 'architecture', `${o} is in the sitemap but no other page links to it (orphan)`, [71]);

// ---------- 5. Broken internal links (anything linked that is not a sitemap page gets fetched) ----------
const sitemapPaths = new Set(pages.map((p) => p.path));
const brokenInternal = [];
for (const [path, from] of internalTargets) {
  if (sitemapPaths.has(path)) continue;
  const r = await timed(SITE + path, { method: 'HEAD' });
  let status = r.status;
  if (status === 301 || status === 302) status = `${status} -> ${r.location}`;
  if (r.status >= 400 || r.status === 0) {
    brokenInternal.push({ path, status, from: [...from].slice(0, 5) });
    issue('high', 'links', `Broken internal link ${path} (${status}) on ${[...from].slice(0, 3).join(', ')}`, [56]);
  } else if (r.status >= 300) {
    issue('low', 'links', `Internal link ${path} redirects (${status}); link straight to the final address`, [54]);
  }
}

// ---------- 6. External links (sources). 403/429 = site blocks robots: "could not verify", not broken ----------
const external = [];
if (CHECK_EXTERNAL) {
  const list = [...externalTargets.entries()];
  for (let i = 0; i < list.length; i += 6) {
    await Promise.all(list.slice(i, i + 6).map(async ([url, from]) => {
      let r = await timed(url, { method: 'HEAD', redirect: 'follow' });
      if (r.status === 405 || r.status === 403 || r.status === 0) r = await timed(url, { redirect: 'follow' });
      const state = r.status >= 200 && r.status < 400 ? 'ok' : [401, 403, 429, 999].includes(r.status) ? 'unverified' : 'broken';
      external.push({ url, status: r.status || r.error, state, from: [...from].slice(0, 5) });
      if (state === 'broken') issue('medium', 'links', `External source link may be broken: ${url} (${r.status || r.error}) on ${[...from].slice(0, 3).join(', ')}`, [57]);
    }));
  }
}

// ---------- 7. Security headers, compression, protocol hints ----------
const home = await timed(`${SITE}/`, { headers: { 'user-agent': UA, 'accept-encoding': 'br, gzip' } });
const h = (n) => home.headers.get(n);
const securityHeaders = {
  'strict-transport-security': h('strict-transport-security'), 'x-content-type-options': h('x-content-type-options'),
  'referrer-policy': h('referrer-policy'), 'content-security-policy': h('content-security-policy') ? 'present' : null,
  'x-frame-options': h('x-frame-options'), 'permissions-policy': h('permissions-policy') ? 'present' : null,
  'content-encoding': h('content-encoding'), 'cache-control': h('cache-control'), server: h('server'),
};
for (const k of ['strict-transport-security', 'x-content-type-options', 'referrer-policy']) if (!securityHeaders[k]) issue('medium', 'security', `Missing security header ${k}`, [29]);
const hstsAge = Number(securityHeaders['strict-transport-security']?.match(/max-age=(\d+)/)?.[1] ?? 0);

// ---------- 8. Staging must stay private; trust and AdSense-readiness pages ----------
const stagingRes = STAGING ? await timed(`${STAGING}/`) : { status: null };
const staging = { status: stagingRes.status, protected: STAGING ? stagingRes.status === 401 : null };
if (STAGING && !staging.protected) issue('critical', 'crawl-index', `Staging site answered ${stagingRes.status} instead of 401 (password); duplicate-content risk`, [53]);

const trustPaths = { about: '/about/', contact: '/contact/', privacy: '/privacy-policy/', terms: '/terms/', disclaimer: '/disclaimer/', methodology: '/methodology/' };
const trust = {};
for (const [k, p] of Object.entries(trustPaths)) {
  const pg = pages.find((x) => x.path === p);
  trust[k] = pg ? pg.status : (await timed(SITE + p, { method: 'HEAD' })).status;
  if (trust[k] !== 200) issue('high', 'adsense', `Trust page ${p} returned ${trust[k]}`, [82, 83, 145]);
}
const adsTxtRes = await timed(`${SITE}/ads.txt`);
const adsenseReadiness = {
  trustPages: trust,
  adsTxtStatus: adsTxtRes.status,
  adsTxtHasPublisherLine: /google\.com,\s*pub-\d+/i.test(adsTxtRes.body),
  adScriptsOnHome: /adsbygoogle|googlesyndication/i.test(home.body),
  guides: pages.filter((p) => p.type === 'guide').length,
  calculators: pages.filter((p) => p.type === 'calculator').length,
  thinPages: pages.filter((p) => p.type !== 'trust' && p.type !== 'home' && p.words < 300).map((p) => p.path),
  contactEmailShown: /contact@diymeasures\.com/i.test(pages.find((p) => p.path === '/contact/') ? (await timed(`${SITE}/contact/`)).body : ''),
};

// ---------- 9. AI crawlers and llms.txt ----------
const robots = (await timed(`${SITE}/robots.txt`)).body;
const aiBots = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'ClaudeBot', 'Claude-SearchBot', 'Google-Extended', 'Bingbot'];
const aiCrawlers = Object.fromEntries(aiBots.map((b) => {
  const block = robots.match(new RegExp(`User-agent: ${b}\\s*\\n([\\s\\S]*?)(?:\\n\\n|$)`, 'i'))?.[1] ?? '';
  return [b, /Disallow: \/\s*$/m.test(block) ? 'blocked' : (block ? 'allowed (named)' : 'allowed (default)')];
}));
for (const [b, s] of Object.entries(aiCrawlers)) if (s === 'blocked' && ['OAI-SearchBot', 'PerplexityBot', 'Claude-SearchBot', 'Bingbot'].includes(b)) issue('high', 'geo', `robots.txt blocks ${b}`, [184]);
const llms = await timed(`${SITE}/llms.txt`, { method: 'HEAD' });

// ---------- Output ----------
const order = { critical: 0, high: 1, medium: 2, low: 3 };
issues.sort((a, b) => order[a.severity] - order[b.severity]);
const homePage = pages.find((p) => p.path === '/');
const out = {
  schema: 'diymeasures-seo-agent-audit/1',
  runAt: new Date(started).toISOString(),
  durationSec: Math.round((Date.now() - started) / 1000),
  site: SITE,
  summary: {
    siteUp: homePage?.status === 200,
    pagesInSitemap: pages.length,
    pagesOk: pages.filter((p) => p.status === 200).length,
    avgResponseMs: Math.round(pages.reduce((s, p) => s + p.ms, 0) / Math.max(pages.length, 1)),
    slowestPage: [...pages].sort((a, b) => b.ms - a.ms)[0]?.path ?? null,
    liveCheckPassed: liveCheck.passed,
    brokenInternalLinks: brokenInternal.length,
    externalLinksChecked: external.length,
    externalLinksBroken: external.filter((e) => e.state === 'broken').length,
    externalLinksUnverified: external.filter((e) => e.state === 'unverified').length,
    orphans: orphans.length,
    stagingProtected: staging.protected,
    certificateDaysLeft: certificate.daysLeft ?? null,
    hstsMaxAgeDays: Math.round(hstsAge / 86400),
    issues: Object.fromEntries(Object.keys(order).map((k) => [k, issues.filter((i) => i.severity === k).length])),
  },
  certificate, liveCheck, securityHeaders, staging, adsenseReadiness, aiCrawlers,
  llmsTxtStatus: llms.status,
  issues, pages, brokenInternal, external, orphans,
};
mkdirSync(dirname(OUT) || '.', { recursive: true });
writeFileSync(OUT, JSON.stringify(out, null, 2));
const s = out.summary;
console.log(`SEO agent audit of ${SITE} (${out.durationSec}s)`);
console.log(`- site up: ${s.siteUp}; ${s.pagesOk}/${s.pagesInSitemap} sitemap pages answer 200; average response ${s.avgResponseMs} ms`);
console.log(`- crawl/index check passed: ${s.liveCheckPassed}; broken internal links: ${s.brokenInternalLinks}; orphans: ${s.orphans}`);
console.log(`- external source links: ${s.externalLinksChecked} checked, ${s.externalLinksBroken} broken, ${s.externalLinksUnverified} could not be verified`);
console.log(`- staging password-protected: ${s.stagingProtected ?? 'not checked'}; certificate days left: ${s.certificateDaysLeft}; HSTS ${s.hstsMaxAgeDays} days`);
console.log(`- issues: ${JSON.stringify(s.issues)}`);
for (const i of issues.slice(0, 30)) console.log(`  [${i.severity}] ${i.message}`);
console.log(`Wrote ${OUT}`);
// Exit 1 only for critical problems, so a red run means "look now".
process.exit(s.issues.critical > 0 ? 1 : 0);
