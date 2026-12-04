# Mortgage Rate Tracker: setup and maintenance guide

Live dashboard: **https://israelsanche.github.io/mortgage-rate-tracker/**
Widget (iframe version): **https://israelsanche.github.io/mortgage-rate-tracker/widget.html**
Code and data: **https://github.com/israelsanche/mortgage-rate-tracker**

## 1. How it works (the 60-second version)

```
GitHub Actions (on a schedule)
   1. opens each lender's public rate page in a real browser
   2. reads the advertised rates (30-yr, 15-yr, FHA, VA, jumbo, ARM...)
   3. saves them to docs/data/rates.json (and a daily history file)
   4. republishes the site on GitHub Pages
              |
              v
   Dashboard (docs/index.html)  +  Widget (docs/widget.js, docs/widget.html)
```

Everything runs on GitHub's free tier. Nothing needs to be running on your computer.

If a lender's page breaks or blocks the collector, that lender keeps its **last good rates**, is marked **Stale** with its age, and drops out of the rankings after 36 hours. The dashboard never shows blanks or made-up numbers.

## 2. Put the widget on a website

**Option A, script (best look, adapts to your page).** Paste this where you want it to appear:

```html
<div data-mortgage-widget data-product="fixed30" data-count="8"></div>
<script async src="https://israelsanche.github.io/mortgage-rate-tracker/widget.js"></script>
```

| Setting | Values | Default |
|---|---|---|
| `data-purpose` | `purchase` or `refinance` (visitors can switch with the toggle) | `purchase` |
| `data-product` | `fixed30`, `fixed15`, `fixed20`, `fha30`, `va30` | `fixed30` |
| `data-count` | how many lenders to list | `8` |
| `data-rank` | `apr` or `rate` | `apr` |
| `data-theme` | `light`, `dark`, `auto` | `light` |
| `data-title` | heading text | "Lender mortgage rates" |
| `data-link` | `false` hides the "Full comparison" link | shown |

You can put several widgets on one page (for example one for `fixed30` and one for `fixed15`).

**Option B, iframe (works almost everywhere):**

```html
<iframe src="https://israelsanche.github.io/mortgage-rate-tracker/widget.html?purpose=purchase&product=fixed30&count=8"
        width="100%" height="460" style="border:0" title="Mortgage rates"></iframe>
```

Where to paste it: WordPress (a "Custom HTML" block), Wix ("Embed code"), Squarespace ("Code" block), Webflow ("Embed"), Shopify (custom Liquid or HTML section). Some builders only allow iframes: use Option B there.

## 3. Refreshing: schedule, "Refresh now" and timestamps

**Purchase and Refinance.** The dashboard has a Purchase / Refinance toggle. `https://israelsanche.github.io/mortgage-rate-tracker/#refinance` opens it on Refinance. Lenders that publish only one kind of rate appear only under that one (for example SoFi shows purchase only), and a lender that publishes one set of rates for both (Navy Federal) appears in both with a note.

**What the top of the page tells you**

* *Rates collected*: when the rates were last read from the lenders, and whether that was a scheduled run, a manual run or a site update. "run details" opens that run on GitHub.
* *Page checked*: when your browser last loaded the data file.
* A yellow warning appears if the data is more than 18 hours old (the longest normal gap overnight or over a weekend is about 16 hours), meaning the schedule has probably stopped.

**The two buttons**

* **Refresh now** reloads the newest data file immediately. It does not contact the lenders. (The page also reloads it by itself every 15 minutes.)
* **Run a new collection** opens the workflow on GitHub. Sign in as the repository owner, click **Run workflow**, then **Run workflow** again. A run takes about 2 to 3 minutes; then click **Refresh now**. This is the only safe way to force a collection from a public web page: a one-click button would need a GitHub access key stored in the page where anyone could copy it and misuse your repository.

**Schedule.** Open `.github/workflows/refresh.yml` on GitHub (pencil icon) and edit the `cron` lines. Times are **UTC**. Currently:

| When (UTC) | Roughly (US Eastern, winter) |
|---|---|
| Weekdays 12:17, 13:43, 14:17, 16:17, 18:17, 20:17, 22:17 | 7:17am to 5:17pm, about every 2 hours |
| Weekends 15:23, 19:23, 23:23 | 10:23am, 2:23pm, 6:23pm |

The minutes are deliberately odd: GitHub delays or skips scheduled jobs at :00 and :30 when it is busy.

Examples:

* Once a day at 14:17 UTC: `- cron: "17 14 * * *"` (delete the other lines)
* Every 2 hours on weekdays from 12:17 to 22:17 UTC: `- cron: "17 12-22/2 * * 1-5"`

**Backup schedule (important).** When this was set up, GitHub's cron did not start a single scheduled run in this repository (checked over about 8 hours and several test slots), although manual and push-triggered runs worked every time. GitHub does not say why, and it documents that scheduled runs can be delayed or dropped. So there is a second, independent mechanism in `.github/workflows/keepalive.yml`: each run starts a collection, waits 100 minutes, then starts the next run of itself using GitHub's built-in token (no keys or secrets of yours). This gives a collection about every 100 minutes, around the clock. Details:

* It uses a free runner that sits waiting between collections. Public repositories have free Actions minutes; if you ever make the repository private, those minutes count against your plan, so disable this workflow (Actions tab, **Keep refreshing**, three-dot menu, **Disable workflow**) or ask me to switch it to a once-a-day schedule.
* A scheduled run that happens within about 50 minutes of a collection skips itself, so the two mechanisms do not double up.
* If the chain stops (the Actions tab shows no waiting **Keep refreshing** run), open that workflow and click **Run workflow** to restart it.
* A more robust (and also free) alternative is an outside timer such as cron-job.org that calls GitHub's workflow-dispatch API with a fine-grained access token limited to this repository's Actions. I did not set that up because it needs a token that only you should create.

Notes:

* GitHub documents that scheduled runs can start late, and under heavy load may be dropped. If the yellow warning appears, use **Run a new collection**.
* Every change you push to `docs/`, `scraper/` or `lenders.json` also triggers a collection.
* GitHub can pause scheduled jobs in a *public* repository after 60 days with no repository activity. The refresh job commits data whenever it runs, which normally counts as activity, but if the Actions tab ever shows scheduled runs disabled, click **Enable workflow**.

## 4. When a lender shows "Stale"

1. Open the **Actions** tab, click the latest run, open **Collect rates**. Each failure says why, for example `no rates found on the page (layout may have changed)` or `HTTP 403`.
2. `HTTP 403` or "nearly empty" usually means the lender blocks automated visits from cloud servers. It may clear up by itself. If it persists there is no clean fix from GitHub's servers; consider removing that lender from `lenders.json` or listing it as "no public rate".
3. "Layout may have changed" means the page was redesigned. Update that lender's reader (section 5).

## 5. Add a lender or repair a reader (needs Node.js 20+ on your computer)

```bash
git clone https://github.com/israelsanche/mortgage-rate-tracker.git
cd mortgage-rate-tracker
npm install
npx playwright install chromium
npm run capture -- https://www.examplelender.com/mortgage-rates examplelender
```

The last command saves the page's visible text to `scraper/test/fixtures/examplelender.txt` and prints the lines with percentages. Then:

1. In `scraper/parsers.mjs`, copy the parser closest to the new page (`citizens` for label-then-values pages, `usbank` for tables with section headings), rename it, and adjust it to read your saved text. Add it to the `PARSERS` list at the bottom.
2. In `scraper/test/parsers.test.mjs`, add the lender to `EXPECT` with the rates you can see on the page.
3. In `lenders.json`, add `{ "id": "...", "name": "...", "category": "...", "url": "...", "parser": "examplelender" }`. If the lender also publishes refinance rates, add a `views` entry: `"views": { "purchase": {}, "refinance": { "url": "https://..." } }`. Use `{ "click": { "text": "Refinance" } }` when refinance is a tab on the same page, or `{ "samePage": true }` when both are on the purchase page (then your reader uses the `purpose` argument to pick the right rows; see the `usaa` reader). Capture the refinance page the same way (`npm run capture`) and add it to the tests.
4. Check: `npm test` then `ONLY=examplelender DRY_RUN=1 npm run scrape`.
5. Commit and push. The site rebuilds itself.

To list a lender that publishes no usable rate, add it with `"parser": null` and a `"reason"`. It appears in the "no public rate" section.

Run everything locally with `npm run scrape`, then `npm run preview` to see the site at a local address. If Playwright's browser download is blocked, point `CHROME_PATH` at an installed Chrome.

## 6. Know the limits

* **These are advertised sample rates, not quotes.** Each lender assumes its own borrower (credit score, down payment, points, ZIP). Only compare APR and points together. The dashboard says this on every page.
* **Not every big lender publishes a rate.** When this was built, 14 of the 25 lenders checked (including Bank of America, loanDepot, PennyMac, Freedom, Citi, Guild and Guaranteed Rate) showed no readable rate on a public page and quote only after you enter your details. They are listed with links; they are not guessed.
* **Refinance rates** use each lender's own example (balance, equity, cash-out or not), so compare refinance rates only on APR and points, and check whether a row is a cash-out or streamline product (the label says).
* **Membership lenders** (Navy Federal, USAA, PenFed) show rates only some borrowers can get, and Navy Federal's are "as low as" rates. USAA and PenFed do not state the loan term next to some rates, so those appear in their lender's detail card but not in the 30-year or 15-year rankings.
* **Terms of use.** Check each lender's website terms about automated access before relying on this for a business. The collector is gentle (one or two visits per lender per run, a few runs a day), but permission is the lender's call.
* **Advertising rules.** If you show rates publicly on a business website, a quick review by your compliance contact or attorney is wise. Each rate is attributed to its lender and carries a disclaimer, and the dashboard links to each lender's own page, but this guide is not legal advice.

## 7. Files

| Path | What it is |
|---|---|
| `docs/index.html` | The dashboard |
| `docs/widget.js`, `docs/widget.html` | The embeddable widget (script and iframe versions) |
| `docs/data/rates.json` | Latest rates, rewritten by each refresh |
| `docs/data/history.json` | One entry per day, up to 180 days (feeds the trend chart) |
| `lenders.json` | The lender list |
| `scraper/parsers.mjs` | One reader per lender |
| `scraper/scrape.mjs` | The collector |
| `scraper/capture.mjs` | Helper that saves a page's text for building a reader |
| `scraper/test/` | Saved lender pages (purchase and refinance) and tests, so a code mistake can't publish bad numbers |
| `.github/workflows/refresh.yml` | The collection and publishing steps, with GitHub's cron schedule |
| `.github/workflows/keepalive.yml` | Backup that triggers a collection about every 100 minutes |
