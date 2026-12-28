# DIY Measures SEO Agent

A daily routine that checks [diymeasures.com](https://diymeasures.com), records search data and writes a report. A person sets the limits for what it may change.

**Status: partially operational.** A scheduled Claude task does the daily work. The planned second layer on GitHub Actions has been stopped since early December 2026 by a billing or spending limit.

## The problem

A small website needs regular checks: is it online, are the pages indexed, what do people search for, and what should improve next? Doing that by hand every day is easy to skip.

## How it works

```mermaid
flowchart LR
  A[Live website] --> C[Daily check]
  B[Google Search Console] --> C
  C --> D[Dated records]
  D --> E[Claude compares with earlier days]
  E --> F[Daily report]
  E --> G[Small agreed change as a pull request]
  E --> H[Bigger suggestion]
  H --> I{Owner approves?}
```

1. The check of the website is saved as a dated file before the AI writes anything about it.
2. Search Console data is added and compared with earlier days.
3. Claude writes a report. It may publish small, agreed improvements through pull requests that pass the tests.
4. Money, domains, legal text, indexing rules and large deletions always need the owner's approval. See [the rules](docs/agent-rules.md).

## What is in this repository

These are the data collection scripts from the private DIY Measures repository. Private addresses and account IDs were removed, and two checks became optional.

| File | What it does |
|---|---|
| [`scripts/daily-audit.mjs`](scripts/daily-audit.mjs) | Reads the live site: certificate, sitemap, titles, descriptions, links, security headers. Writes one JSON file. |
| [`scripts/live-site-check.mjs`](scripts/live-site-check.mjs) | Finds errors that block search engines, such as a wrong canonical address or `noindex`. |
| [`scripts/make_gsc.py`](scripts/make_gsc.py) | Turns saved Search Console answers into 7-day and 28-day totals. |
| [`scripts/bing-api.mjs`](scripts/bing-api.mjs) | Reads Bing Webmaster data. It needs a key and has not been used with one yet. |
| [`workflow/seo-agent.yml`](workflow/seo-agent.yml) | The GitHub Actions plan. A reference copy that does not run here. |
| [`examples/`](examples/) | A real, shortened result from 28 December 2026. |

The report builder, keyword research and daily records stay in the private repository.

## Run the check

You need Node.js 22 or newer. No packages and no keys are needed.

```bash
node scripts/daily-audit.mjs https://diymeasures.com --no-external --no-redirects
```

The result is saved as `agent-audit.json`. The script only reads the website. It was written for the structure of DIY Measures, so another website will show errors for pages it does not have.

## Evidence

| What | Result |
|---|---|
| Daily records | One for each day from 5 to 28 December 2026 |
| Check on 28 December 2026 | 53 of 53 pages answered, 0 critical errors, 1 low-priority note |
| Pages indexed by Google | 35 on 5 December, 53 on 25 December. It is not shown that the agent caused this. |
| Search traffic | Still close to zero |
| Quality of the suggestions | Not measured |

## What is missing

- The GitHub Actions layer is stopped
- An alarm when a daily run is missing
- Scoring of the suggestions against later results
- Automated tests for these scripts

## Who did what

**Babar Sohail:** the goal, the limits for the agent, the approval rules and the review of reports.
**Claude:** wrote the scripts and does the daily work.

**Technologies:** Claude, JavaScript (Node.js), Python, GitHub, Google Search Console

[Full case study](https://sohail.digiparat.com/en/diy-measures-seo-agent/) | [The calculators it looks after](https://github.com/SohailBabar24/diy-measures-calculators) | [Portfolio](https://sohail.digiparat.com/en/)

The code is public for reading. No open-source licence has been chosen.
