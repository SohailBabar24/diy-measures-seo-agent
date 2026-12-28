#!/usr/bin/env node
// Read-only Bing Webmaster Tools API collector for the SEO agent (see README.md).
// Needs the repository secret BING_API_KEY (created by the owner in Bing Webmaster Tools >
// Settings > API access). Without it, it writes {ok:false} and exits 0 so the audit never fails.
// Usage: node scripts/bing-api.mjs https://diymeasures.com/ --out bing-api.json
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const site = args.find((a) => !a.startsWith('--')) || 'https://diymeasures.com/';
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? args[outIdx + 1] : 'bing-api.json';
const key = process.env.BING_API_KEY || '';
const BASE = 'https://ssl.bing.com/webmaster/api.svc/json/';
// Read-only methods only. Never submit, block or change anything through the API.
const METHODS = ['GetRankAndTrafficStats', 'GetQueryStats', 'GetPageStats', 'GetCrawlStats', 'GetCrawlIssues', 'GetUrlSubmissionQuota'];

const result = { ok: false, source: 'Bing Webmaster API (read-only)', site, collectedAt: new Date().toISOString(), methods: {} };

if (!key) {
  result.note = 'No BING_API_KEY secret configured; Bing is read through Chrome instead.';
} else {
  for (const m of METHODS) {
    const url = `${BASE}${m}?siteUrl=${encodeURIComponent(site)}&apikey=${encodeURIComponent(key)}`;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      const text = await res.text();
      let body;
      try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
      result.methods[m] = { status: res.status, data: body && typeof body === 'object' && 'd' in body ? body.d : body };
    } catch (e) {
      result.methods[m] = { status: 0, error: String(e.message || e) };
    }
  }
  result.ok = Object.values(result.methods).some((r) => r.status === 200);
  if (!result.ok) result.note = 'API key set but no method answered 200 (check the key and that the site is verified).';
}
// Never write the key anywhere.
writeFileSync(out, JSON.stringify(result, null, 1));
console.log(`Bing API: ok=${result.ok} ${Object.entries(result.methods).map(([m, r]) => `${m}:${r.status}`).join(' ') || result.note}`);
