// Saves the visible text of a lender page so you can write/test a parser for it.
//   npm run capture -- https://example-lender.com/mortgage-rates examplelender
// Writes scraper/test/fixtures/examplelender.txt and prints the lines that contain percentages.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const [url, name] = process.argv.slice(2);
if (!url || !name) {
  console.error("Usage: npm run capture -- <page-url> <short-name>");
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const opts = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH;
const browser = await chromium.launch(opts);
const ctx = await browser.newContext({
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  viewport: { width: 1280, height: 900 },
  locale: "en-US",
});
const page = await ctx.newPage();
const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
await page.waitForFunction(() => (document.body.innerText.match(/\d\.\d{1,3}\s?%/g) || []).length >= 3, null, { timeout: 30000 }).catch(() => console.log("(no rates appeared within 30s)"));
await page.waitForTimeout(1500);
const text = await page.innerText("body");
await browser.close();
const file = path.join(here, "test/fixtures", `${name}.txt`);
fs.writeFileSync(file, text);
console.log(`HTTP ${resp?.status()} - saved ${text.length} characters to ${path.relative(process.cwd(), file)}\n`);
text.split("\n").map((l) => l.trim()).filter((l) => /\d\.\d{1,3}\s?%/.test(l) || /year|ARM|fixed|FHA|VA\b/i.test(l)).slice(0, 40).forEach((l) => console.log("  " + l.slice(0, 120)));
