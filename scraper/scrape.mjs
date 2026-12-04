// Collects published mortgage rates and writes docs/data/rates.json (+ history.json).
//
//   npm run scrape                       (uses Playwright's own Chromium)
//   CHROME_PATH=/usr/bin/google-chrome npm run scrape   (use an installed Chrome instead)
//   ONLY=rocket,chase npm run scrape     (just some lenders, handy when fixing one)
//   DRY_RUN=1 npm run scrape             (print results, write nothing)
//
// Each lender has a purchase view and, where the lender publishes them, a refinance view
// (see "views" in lenders.json). The two are read and kept independently.
//
// Safety rules (so a broken page never publishes wrong numbers):
//  * a view that fails keeps its last good rates, marked "stale" with its age;
//  * parsed numbers must pass sanity checks (see validateProducts);
//  * a refinance view that shows exactly the purchase rates (tab did not switch) is rejected;
//  * if EVERY view of every lender fails the files are left untouched and the run exits non-zero.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PARSERS, validateProducts } from "./parsers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RATES_FILE = path.join(ROOT, "docs/data/rates.json");
const HISTORY_FILE = path.join(ROOT, "docs/data/history.json");
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const CONCURRENCY = 3;
const ATTEMPTS = 2;
const PURPOSES = ["purchase", "refinance"];

const readJson = (f, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return fallback;
  }
};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const short = (e) => String(e.message || e).split("\n")[0].slice(0, 200);

/** Open a page, optionally click a tab, and return its visible text. */
async function fetchText(browser, url, click, label) {
  let lastError = "unknown";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: "en-US" });
    const page = await ctx.newPage();
    try {
      const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
      const status = resp ? resp.status() : 0;
      // Many lenders fill their rate tables in with JavaScript: wait until percentages appear.
      await page
        .waitForFunction(() => (document.body.innerText.match(/\d\.\d{1,3}\s?%/g) || []).length >= 3, null, { timeout: 30000 })
        .catch(() => {});
      await page.waitForTimeout(1500);
      if (click) {
        const re = new RegExp("^" + escapeRe(click.text) + "$", "i");
        const loc = page.locator("button,[role=tab],a,label,span,div").filter({ hasText: re });
        const n = await loc.count();
        let clicked = false;
        // The rate-table tab is usually the last match (earlier ones are menus).
        for (let i = n - 1; i >= 0 && !clicked; i--) {
          try {
            await loc.nth(i).click({ timeout: 3000 });
            clicked = true;
          } catch {}
        }
        if (!clicked) throw new Error(`could not click the "${click.text}" tab`);
        await page.waitForTimeout(3000);
      }
      const text = await page.innerText("body");
      if (status >= 400) throw new Error(`HTTP ${status}`);
      if (text.length < 400) throw new Error("page came back nearly empty (possibly blocked)");
      return text;
    } catch (e) {
      lastError = short(e);
      log(`  ${label} attempt ${attempt} failed: ${lastError}`);
    } finally {
      await ctx.close().catch(() => {});
    }
  }
  throw new Error(lastError);
}

const signature = (products) => JSON.stringify(products.map((p) => [p.key, p.rate, p.apr]).sort());

/** Read every view of one lender. Returns { purchase: {ok,...}, refinance: {ok,...} }. */
async function scrapeLender(browser, lender) {
  const views = lender.views || { purchase: {} };
  const out = {};
  const texts = {};
  for (const purpose of PURPOSES) {
    const view = views[purpose];
    if (!view) continue;
    const label = `${lender.id}/${purpose}`;
    try {
      let text;
      if (view.samePage) {
        text = texts.purchase;
        if (!text) throw new Error("purchase page was not available");
      } else {
        text = await fetchText(browser, view.url || lender.url, view.click, label);
      }
      texts[purpose] = text;
      const parsed = PARSERS[lender.parser](text, purpose);
      if (!parsed.products.length) throw new Error("no rates found on the page (layout may have changed)");
      const problems = validateProducts(parsed.products);
      if (problems.length) throw new Error("failed sanity check: " + problems.slice(0, 2).join("; "));
      if (purpose === "refinance" && !view.samePage && out.purchase?.ok && signature(parsed.products) === signature(out.purchase.products)) {
        throw new Error("refinance view showed exactly the purchase rates (the tab may not have switched)");
      }
      out[purpose] = { ok: true, ...parsed, products: parsed.products.map((p) => ({ ...p, purpose })) };
    } catch (e) {
      out[purpose] = { ok: false, error: short(e) };
      log(`  ${label} failed: ${short(e)}`);
    }
  }
  return out;
}

async function benchmark() {
  // Freddie Mac Primary Mortgage Market Survey: the standard weekly national average.
  try {
    const r = await fetch("https://www.freddiemac.com/pmms/docs/PMMS_history.csv", { headers: { "user-agent": UA } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const rows = (await r.text()).trim().split(/\r?\n/).slice(1).filter(Boolean);
    const [date, p30, , p15] = rows[rows.length - 1].split(",");
    const [m, d, y] = date.split("/").map(Number);
    return {
      name: "Freddie Mac weekly average",
      url: "https://www.freddiemac.com/pmms",
      week_of: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
      fixed30: parseFloat(p30),
      fixed15: parseFloat(p15),
    };
  } catch (e) {
    log("benchmark failed:", e.message);
    return null;
  }
}

async function main() {
  const config = readJson(path.join(ROOT, "lenders.json"), null);
  if (!config) throw new Error("lenders.json missing or invalid");
  const previous = readJson(RATES_FILE, { lenders: [] });
  const prevById = new Map((previous.lenders || []).map((l) => [l.id, l]));
  const only = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;

  const targets = config.lenders.filter((l) => l.parser && (!only || only.has(l.id)));
  // Prefer a real Google Chrome when available (GitHub's runners have one): some lender sites refuse the
  // bundled test browser. Falls back to Playwright's own Chromium.
  const launchOpts = { headless: true, args: ["--no-sandbox", "--disable-http2"] };
  if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;
  let browser;
  if (!process.env.CHROME_PATH && process.env.USE_CHROME) {
    try {
      browser = await chromium.launch({ ...launchOpts, channel: "chrome" });
      log("using installed Google Chrome");
    } catch (e) {
      log("Google Chrome not available, using bundled Chromium:", String(e.message).split("\n")[0]);
    }
  }
  browser = browser || (await chromium.launch(launchOpts));

  const results = new Map();
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const lender = targets[next++];
      log(`scraping ${lender.name}`);
      results.set(lender.id, await scrapeLender(browser, lender));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  await browser.close();

  const now = new Date().toISOString();
  const lenders = config.lenders.map((l) => {
    const base = { id: l.id, name: l.name, category: l.category, url: l.url, note: l.note || null };
    if (!l.parser) return { ...base, status: "no_public_rate", reason: l.reason || null, products: [], views: {} };
    const prev = prevById.get(l.id);
    const res = results.get(l.id);
    if (!res) return prev ? { ...base, ...prev, ...base } : { ...base, status: "error", error: "not run", products: [], views: {} };

    const viewsCfg = l.views || { purchase: {} };
    const products = [];
    const views = {};
    for (const purpose of PURPOSES) {
      if (!viewsCfg[purpose]) continue;
      const r = res[purpose];
      // Older data files kept purchase details at the top level of the lender.
      const prevView = prev?.views?.[purpose] || (purpose === "purchase" && prev ? { last_success_at: prev.last_success_at, rates_as_of: prev.rates_as_of, note: prev.parser_note } : null);
      const prevProducts = (prev?.products || []).filter((p) => (p.purpose || "purchase") === purpose);
      if (r.ok) {
        views[purpose] = { status: "ok", checked_at: now, last_success_at: now, rates_as_of: r.asOf || null, note: r.note || null, error: null };
        products.push(...r.products);
      } else {
        views[purpose] = {
          status: prevProducts.length ? "stale" : "error",
          checked_at: now,
          last_success_at: prevView?.last_success_at || null,
          rates_as_of: prevView?.rates_as_of || null,
          note: prevView?.note || null,
          error: r.error,
        };
        products.push(...prevProducts.map((p) => ({ ...p, purpose })));
      }
    }
    const main = views.purchase;
    return {
      ...base,
      status: main.status,
      checked_at: now,
      last_success_at: main.last_success_at,
      rates_as_of: main.rates_as_of,
      parser_note: main.note,
      error: main.error,
      products,
      views,
    };
  });

  const attempted = [...results.values()].flatMap((r) => Object.values(r));
  const okCount = attempted.filter((r) => r.ok).length;
  log(`done: ${okCount}/${attempted.length} lender views updated`);
  for (const l of lenders)
    for (const [purpose, v] of Object.entries(l.views || {}))
      if (v.status !== "ok") log(`  ! ${l.name} (${purpose}): ${v.status} - ${v.error}`);

  if (attempted.length && okCount === 0) {
    console.error("Every lender view failed; leaving the existing data untouched.");
    process.exit(1);
  }

  const out = {
    generated_at: now,
    trigger: process.env.TRIGGER || "local",
    run_url: process.env.RUN_URL || null,
    schedule_note: "Refreshed automatically by GitHub Actions (see .github/workflows/refresh.yml).",
    benchmark: (await benchmark()) || previous.benchmark || null,
    lenders,
  };

  // History: one entry per day (latest value wins), purchase 30- and 15-year fixed only.
  const history = readJson(HISTORY_FILE, { days: {} });
  const day = now.slice(0, 10);
  const snap = {};
  for (const l of lenders) {
    if (l.views?.purchase?.status !== "ok") continue;
    const e = {};
    for (const k of ["fixed30", "fixed15"]) {
      const p = l.products.find((x) => x.key === k && (x.purpose || "purchase") === "purchase");
      if (p) e[k] = [p.rate, p.apr];
    }
    if (Object.keys(e).length) snap[l.id] = e;
  }
  if (out.benchmark) snap._pmms = { fixed30: out.benchmark.fixed30, fixed15: out.benchmark.fixed15 };
  history.days[day] = { ...(history.days[day] || {}), ...snap };
  for (const d of Object.keys(history.days).sort().slice(0, -180)) delete history.days[d];

  if (process.env.DRY_RUN) {
    console.log(JSON.stringify(out, null, 1).slice(0, 3000));
    return;
  }
  fs.mkdirSync(path.dirname(RATES_FILE), { recursive: true });
  fs.writeFileSync(RATES_FILE + ".tmp", JSON.stringify(out, null, 1));
  fs.renameSync(RATES_FILE + ".tmp", RATES_FILE);
  fs.writeFileSync(HISTORY_FILE + ".tmp", JSON.stringify(history));
  fs.renameSync(HISTORY_FILE + ".tmp", HISTORY_FILE);
  log("wrote", path.relative(ROOT, RATES_FILE));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
