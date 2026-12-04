// Run with: npm test
// Each fixture is the saved text of a real lender page (captured 2026-12-04).
// When a lender changes its page, capture a fresh fixture (see INSTRUCTIONS.md) and update the expectations.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PARSERS, validateProducts } from "../parsers.mjs";

const fx = (name) => fs.readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), "utf8");
const get = (res, key) => res.products.find((p) => p.key === key);

const EXPECT = {
  rocket: { fixed30: [7.375, 7.692], fha30: [6.875, 7.741], fixed15: null },
  chase: { fixed30: [6.99, 7.171], fixed15: [5.99, 6.285] },
  wellsfargo: { fixed30: [7.25, 7.426], fixed15: [6.5, 6.776], va30: [6.625, 6.871] },
  usbank: { fixed30: [7.25, 7.436], fixed15: [6.625, 6.917], fixed20: [6.99, 7.186], fha30: [7.25, 8.148], va30: [7.125, 7.498] },
  better: { fixed30: [6.875, 7.129] },
  sofi: { fixed30: [6.875, 7.087], fixed15: [6.125, 6.514], fixed20: [6.5, 6.804] },
  citizens: { fixed30: [7.5, 7.594], fixed15: [6.75, 6.896] },
  navyfederal: { va30: [6.5, 6.944], fixed30: [6.75, 6.924], fixed15: [6.125, 6.323] },
  usaa: { va_na: [6.625, 7.064], fixed_na: [7.25, 7.467] },
  penfed: { fixed_na: [6.75, 6.977], va_na: [6.375, 6.675] },
  veteransunited: { va30: [6.625, 7.065], va15: [5.875, 6.618] },
};

for (const [lender, checks] of Object.entries(EXPECT)) {
  test(`${lender} parser reads the saved page`, () => {
    const res = PARSERS[lender](fx(lender));
    assert.ok(res.products.length >= Object.keys(checks).length, `${lender}: only ${res.products.length} products`);
    for (const [key, want] of Object.entries(checks)) {
      const p = get(res, key);
      if (want === null) continue;
      assert.ok(p, `${lender}: missing ${key} (have ${res.products.map((x) => x.key).join(", ")})`);
      assert.equal(p.rate, want[0], `${lender} ${key} rate`);
      assert.equal(p.apr, want[1], `${lender} ${key} APR`);
    }
    assert.deepEqual(validateProducts(res.products), []);
  });
}

test("wellsfargo parser also handles column headings between label and numbers", () => {
  const res = PARSERS.wellsfargo(fx("wellsfargo_headers"));
  assert.equal(get(res, "fixed30").rate, 7.25);
  assert.equal(get(res, "fixed15").apr, 6.776);
});

// Refinance views: [parser, fixture, expectations]. Same-page lenders reuse their purchase fixture with purpose "refinance".
const REFI = [
  ["rocket", "rocket_refi", { fixed30: [6.875, 7.171], fha30: [6.625, 7.532] }],
  ["chase", "chase_refi", { fixed30: [6.625, 6.804], fixed15: [5.99, 6.284] }],
  ["wellsfargo", "wellsfargo_refi", { fixed15: [6.5, 6.755] }],
  ["usbank", "usbank_refi", { fixed30: [7.375, 7.535], fixed15: [6.625, 6.918] }],
  ["better", "better_refi", { fixed30: [6.75, 7.026], fixed20: [6.49, 6.813], fixed15: [6.0, 6.422] }],
  ["citizens", "citizens_refi", { fixed30: [7.5, 7.63], fixed15: [6.75, 6.871] }],
  ["usaa", "usaa", { va_irrrl: [6.75, 6.984], va_cashout: [6.75, 7.302], fixed_na: [7.375, 7.592] }],
  ["veteransunited", "veteransunited", { va30_cashout: [7.125, 7.462], va30_irrrl: [6.875, 7.18], vajumbo30_irrrl: [6.99, 7.285] }],
  ["penfed", "penfed", { va_irrrl: [7.0, 7.189] }],
];
for (const [lender, fixture, checks] of REFI) {
  test(`${lender} refinance rates are read separately from purchase rates`, () => {
    const res = PARSERS[lender](fx(fixture), "refinance");
    for (const [key, want] of Object.entries(checks)) {
      const p = get(res, key);
      assert.ok(p, `${lender}: missing refinance ${key} (have ${res.products.map((x) => x.key).join(", ")})`);
      assert.equal(p.rate, want[0], `${lender} refinance ${key} rate`);
      assert.equal(p.apr, want[1], `${lender} refinance ${key} APR`);
    }
    assert.deepEqual(validateProducts(res.products), []);
  });
}

test("same-page lenders do not leak refinance rows into purchase (or the reverse)", () => {
  const vuP = PARSERS.veteransunited(fx("veteransunited"), "purchase").products.map((p) => p.key);
  assert.ok(vuP.includes("va30") && !vuP.some((k) => /cashout|irrrl/.test(k)));
  const usaaP = PARSERS.usaa(fx("usaa"), "purchase").products.map((p) => p.key);
  assert.ok(usaaP.includes("va_na") && !usaaP.includes("va_irrrl"));
  assert.equal(PARSERS.penfed(fx("penfed"), "purchase").products.some((p) => p.key === "va_irrrl"), false);
});

test("a page with no rates yields no products (so the scraper reports a failure, never zeros)", () => {
  for (const [name, parse] of Object.entries(PARSERS)) {
    assert.equal(parse("Skip to content\nWelcome\nCall us today").products.length, 0, name);
  }
});

test("validation rejects nonsense numbers", () => {
  assert.ok(validateProducts([{ label: "x", rate: 77.5, apr: 7 }]).length > 0);
  assert.ok(validateProducts([{ label: "x", rate: 6.5, apr: 12 }]).length > 0);
});
