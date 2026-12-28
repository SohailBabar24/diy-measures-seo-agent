#!/usr/bin/env python3
"""Assemble runs/<date>/gsc.json from the raw Search Console answers the agent saved.

Raw files (runs/<date>/raw/), copied unchanged from the OpenSEO tool answers
(get_search_console_performance / inspect_urls on property sc-domain:diymeasures.com):
  daily.json        {"rows": [...]}  dimensions ["date"], filter country notEquals "dnk", startDate = date-35, endDate = date
  queries.json      {"rows": [...]}  dimensions ["query","page","country"], startDate = date-28, endDate = date (no filter)
  inspections.json  [{"url","coverageState","verdict","lastCrawlTime","googleCanonical"}, ...] for every sitemap URL

Owner decision (4 Dec 2026): his own searches are excluded by leaving out country Denmark.
Search Console has no IP filter; the site targets US/CA/UK/AU, so this removes his visits and little else.
Usage: python3 -I make_gsc.py <run folder> <YYYY-MM-DD>
"""
import datetime as dt, json, sys
from pathlib import Path

run, day = Path(sys.argv[1]), dt.date.fromisoformat(sys.argv[2])
raw = run / "raw"
daily = json.loads((raw / "daily.json").read_text()).get("rows", [])
queries = json.loads((raw / "queries.json").read_text()).get("rows", []) if (raw / "queries.json").exists() else []
inspections = json.loads((raw / "inspections.json").read_text()) if (raw / "inspections.json").exists() else []

by_date = {r["keys"][0]: r for r in daily}


def win(start, end):
    rows = [by_date[d] for d in by_date if start <= d <= end]
    c = sum(r["clicks"] for r in rows)
    i = sum(r["impressions"] for r in rows)
    pos = sum(r["position"] * r["impressions"] for r in rows) / i if i else None
    return {"start": start, "end": end, "clicks": c, "impressions": i, "ctr": (c / i * 100) if i else 0.0, "position": pos, "days": len(rows)}


iso = lambda d: d.isoformat()  # noqa: E731
w = {
    "last7": win(iso(day - dt.timedelta(days=6)), iso(day)),
    "prev7": win(iso(day - dt.timedelta(days=13)), iso(day - dt.timedelta(days=7))),
    "last28": win(iso(day - dt.timedelta(days=27)), iso(day)),
}
agg = {}
for r in queries:
    q, page, country = r["keys"]
    if country == "dnk":
        continue
    a = agg.setdefault(q, {"query": q, "clicks": 0, "impressions": 0, "_pw": 0.0, "pages": {}})
    a["clicks"] += r["clicks"]
    a["impressions"] += r["impressions"]
    a["_pw"] += r["position"] * r["impressions"]
    a["pages"][page] = a["pages"].get(page, 0) + r["impressions"]
qs = []
for a in agg.values():
    qs.append({"query": a["query"], "clicks": a["clicks"], "impressions": a["impressions"], "ctr": a["clicks"] / a["impressions"] * 100 if a["impressions"] else 0,
               "position": a["_pw"] / a["impressions"] if a["impressions"] else None, "page": max(a["pages"], key=a["pages"].get), "pagesRanking": len(a["pages"])})
out = {
    "ok": True, "collectedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"), "property": "sc-domain:diymeasures.com",
    "source": "Search Console API via OpenSEO (no credits used)", "countryFilter": "all countries except Denmark (owner's own searches)",
    "windows": w, "daily": [{"date": d, "clicks": by_date[d]["clicks"], "impressions": by_date[d]["impressions"]} for d in sorted(by_date)],
    "queries": sorted(qs, key=lambda q: -q["impressions"]), "inspections": inspections,
    "cannibalization": [q for q in qs if q["pagesRanking"] > 1],
}
(run / "gsc.json").write_text(json.dumps(out, indent=1))
print(json.dumps({k: v for k, v in w.items()}, indent=1), f"\nqueries: {len(qs)}, inspections: {len(inspections)}")
