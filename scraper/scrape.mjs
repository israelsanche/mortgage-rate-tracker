// Collects published mortgage rates and writes docs/data/rates.json (+ history.json).
//
//   npm run scrape                       (uses Playwright's own Chromium)
//   CHROME_PATH=/usr/bin/google-chrome npm run scrape   (use an installed Chrome instead)
//   ONLY=rocket,chase npm run scrape     (just some lenders, handy when fixing one)
//   DRY_RUN=1 npm run scrape             (print results, write nothing)
//
// Safety rules (so a broken page never publishes wrong numbers):
//  * a lender that fails keeps its last good rates, marked "stale" with its age;
//  * parsed numbers must pass sanity checks (see validateProducts);
//  * if EVERY lender fails the files are left untouched and the run exits non-zero.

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

const readJson = (f, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return fallback;
  }
};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function scrapeOne(browser, lender) {
  let lastError = "unknown";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: "en-US" });
    const page = await ctx.newPage();
    try {
      const resp = await page.goto(lender.url, { waitUntil: "domcontentloaded", timeout: 45000 });
      const status = resp ? resp.status() : 0;
      // Many lenders fill their rate tables in with JavaScript: wait until percentages appear.
      await page
        .waitForFunction(() => (document.body.innerText.match(/\d\.\d{1,3}\s?%/g) || []).length >= 3, null, { timeout: 30000 })
        .catch(() => {});
      await page.waitForTimeout(1500);
      const text = await page.innerText("body");
      if (status >= 400) throw new Error(`HTTP ${status}`);
      if (text.length < 400) throw new Error("page came back nearly empty (possibly blocked)");
      const parsed = PARSERS[lender.parser](text);
      if (!parsed.products.length) throw new Error("no rates found on the page (layout may have changed)");
      const problems = validateProducts(parsed.products);
      if (problems.length) throw new Error("failed sanity check: " + problems.slice(0, 2).join("; "));
      return { ok: true, ...parsed };
    } catch (e) {
      lastError = String(e.message || e).split("\n")[0].slice(0, 200);
      log(`  ${lender.id} attempt ${attempt} failed: ${lastError}`);
    } finally {
      await ctx.close().catch(() => {});
    }
  }
  return { ok: false, error: lastError };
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
      results.set(lender.id, await scrapeOne(browser, lender));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  await browser.close();

  const now = new Date().toISOString();
  const lenders = config.lenders.map((l) => {
    const base = { id: l.id, name: l.name, category: l.category, url: l.url, note: l.note || null };
    if (!l.parser) return { ...base, status: "no_public_rate", reason: l.reason || null, products: [] };
    const prev = prevById.get(l.id);
    const res = results.get(l.id);
    if (!res) return prev ? { ...base, ...prev, ...base } : { ...base, status: "error", error: "not run", products: [] };
    if (res.ok) {
      return {
        ...base,
        status: "ok",
        checked_at: now,
        last_success_at: now,
        rates_as_of: res.asOf || null,
        parser_note: res.note || null,
        error: null,
        products: res.products,
      };
    }
    return {
      ...base,
      status: prev && prev.products?.length ? "stale" : "error",
      checked_at: now,
      last_success_at: prev?.last_success_at || null,
      rates_as_of: prev?.rates_as_of || null,
      parser_note: prev?.parser_note || null,
      error: res.error,
      products: prev?.products || [],
    };
  });

  const attempted = [...results.values()];
  const okCount = attempted.filter((r) => r.ok).length;
  log(`done: ${okCount}/${attempted.length} lenders updated`);
  for (const l of lenders.filter((x) => x.status === "stale" || x.status === "error")) log(`  ! ${l.name}: ${l.status} - ${l.error}`);

  if (attempted.length && okCount === 0) {
    console.error("Every lender failed; leaving the existing data untouched.");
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

  // History: one entry per day (latest value wins), 30- and 15-year conventional fixed only.
  const history = readJson(HISTORY_FILE, { days: {} });
  const day = now.slice(0, 10);
  const snap = {};
  for (const l of lenders) {
    if (l.status !== "ok") continue;
    const e = {};
    for (const k of ["fixed30", "fixed15"]) {
      const p = l.products.find((x) => x.key === k);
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
