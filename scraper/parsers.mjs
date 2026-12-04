// Turns the visible text of a lender's rate page into a list of products.
// Every parser takes the page's plain text (document.body.innerText) and returns
// { products: [...], asOf: string|null, note?: string }.
// Pure functions: no network, easy to test against saved page text (scraper/test/fixtures).

const ZERO_WIDTH = /[\u200b\u200c\u200d\u2060\ufeff]/g;

export const toLines = (text) =>
  text
    .replace(ZERO_WIDTH, "")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((s) => s.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);

const pctOf = (s) => {
  const m = s && s.match(/(\d{1,2}(?:\.\d{1,3})?)\s*%/);
  return m ? parseFloat(m[1]) : null;
};
const numOf = (s) => {
  const m = s && s.replace(/,/g, "").match(/\d*\.?\d+/);
  return m ? parseFloat(m[0]) : null;
};
const isPct = (s) => /^\d{1,2}(\.\d{1,3})?\s*%$/.test(s || "");

/** Classify a product label into a stable key used to compare lenders. */
export function classify(label, context = "") {
  const l = label.toLowerCase();
  const s = `${l} ${context.toLowerCase()}`;
  const termM = l.match(/(\d{1,2})\s*[- ]?\s*(?:year|yr)\b/);
  const term = termM ? parseInt(termM[1], 10) : null;
  const armM = l.match(/(\d{1,2})\s*\/\s*(\d{1,2})/);
  const isArm = !!armM || /\barm\b|adjustable/.test(s);
  const jumbo = /jumbo/.test(s);
  let type = "fixed";
  if (isArm) type = "arm";
  else if (/\bfha\b/.test(s)) type = "fha";
  else if (/\bva\b/.test(s)) type = jumbo ? "vajumbo" : "va";
  else if (jumbo) type = "jumbo";
  let key;
  if (type === "arm") {
    const tag = armM ? `${armM[1]}_${armM[2]}` : "x";
    key = `arm_${tag}${jumbo ? "_jumbo" : ""}`;
  } else {
    key = `${type}${term ?? "_na"}`;
  }
  return { key, type, term };
}

function product(label, rate, apr, points, context = "", extra = {}) {
  const c = classify(label, context);
  return {
    key: c.key,
    label,
    loan_type: c.type,
    term_years: c.term,
    rate,
    apr: apr ?? null,
    points: points ?? null,
    ...extra,
  };
}

/** Keep the first product per key (purchase rates come before refinance on most pages). */
function dedupe(products) {
  const seen = new Set();
  return products.filter((p) => (seen.has(p.key) ? false : (seen.add(p.key), true)));
}

/** Find the first line in win matching labelRe, then the first numeric value (via fn) in the next 3 lines. */
function valueAfter(win, labelRe, fn) {
  const i = win.findIndex((l) => labelRe.test(l));
  if (i < 0) return null;
  for (let j = i + 1; j <= i + 3 && j < win.length; j++) {
    const v = fn(win[j]);
    if (v !== null && v !== undefined) return v;
  }
  return null;
}

/** Split lines into blocks that start at every line matching labelRe. */
function blocksFrom(lines, labelRe, maxLen = 16) {
  const idx = [];
  lines.forEach((l, i) => labelRe.test(l) && idx.push(i));
  return idx.map((start, n) => ({
    label: lines[start],
    win: lines.slice(start + 1, Math.min(idx[n + 1] ?? lines.length, start + 1 + maxLen)),
  }));
}

// ---------------------------------------------------------------- lenders

export function rocket(text) {
  const lines = toLines(text);
  const out = [];
  for (const b of blocksFrom(lines, /^\d{1,2}-year (fixed|FHA|VA|jumbo fixed|jumbo)$/i)) {
    // Rocket sometimes shows a small badge such as "0.125%" between the label and the real rate: skip anything that cannot be a rate.
    const plausible = (t) => { const v = pctOf(t); return v !== null && v >= 1.5 ? v : null; };
    const rate = valueAfter(b.win, /^rate$/i, plausible);
    const apr = valueAfter(b.win, /^apr$/i, plausible);
    const points = valueAfter(b.win, /^points$/i, numOf);
    if (rate !== null) out.push(product(b.label, rate, apr, points));
  }
  return { products: dedupe(out), asOf: null };
}

export function chase(text) {
  const lines = toLines(text);
  const out = [];
  for (const b of blocksFrom(lines, /^(\d{1,2}-year [a-z ]*fixed|\d{1,2}\/\d{1,2} month [a-z ]*ARM)$/i)) {
    const ps = b.win.filter(isPct).map(pctOf);
    const points = valueAfter(b.win, /discount points/i, numOf);
    if (ps.length >= 1) out.push(product(b.label, ps[0], ps[1] ?? null, points));
  }
  const asOf = (text.match(/Rates as of ([^.\n]+?\d{4})\./) || [])[1] || null;
  return { products: dedupe(out), asOf };
}

export function wellsfargo(text) {
  const lines = toLines(text);
  const out = [];
  const label = /^(\d{1,2}-Year [A-Za-z -]*Fixed[A-Za-z -]*|\d{1,2}\/\d{1,2}-Month ARM[A-Za-z -]*)$/i;
  lines.forEach((l, i) => {
    if (!label.test(l)) return;
    // The live page sometimes puts column headings ("Interest", "APR") between the label and the numbers.
    const nextLabel = lines.findIndex((x, j) => j > i && label.test(x));
    const win = lines.slice(i + 1, Math.min(i + 8, nextLabel === -1 ? lines.length : nextLabel));
    const ps = win.filter(isPct).map(pctOf);
    if (ps.length) out.push(product(l.replace(/-Month/i, " month"), ps[0], ps[1] ?? null, null));
  });
  const asOf = (text.match(/as of (\d{1,2}\/\d{1,2}\/\d{4} [\d:]+ [AP]M [A-Za-z ]+?Time)/i) || [])[1] || null;
  return { products: dedupe(out), asOf };
}

export function usbank(text) {
  const lines = toLines(text);
  const sections = [
    [/^CONVENTIONAL FIXED-RATE LOANS$/i, ""],
    [/^CONFORMING ADJUSTABLE-RATE/i, "arm"],
    [/^JUMBO ADJUSTABLE-RATE/i, "arm jumbo"],
    [/^FEDERAL HOUSING ADMINISTRATION/i, "fha"],
    [/^VETERANS AFFAIRS/i, "va"],
    [/^JUMBO LOANS$/i, "jumbo"],
  ];
  const row = /^(\d{1,2}-year|\d{1,2}\/\d{1,2} ?(mo|yr))$/i;
  let ctx = null;
  const out = [];
  lines.forEach((l, i) => {
    const s = sections.find(([re]) => re.test(l));
    if (s) {
      ctx = s[1];
      return;
    }
    if (ctx === null || !row.test(l)) return;
    const rate = pctOf(lines[i + 1]);
    const apr = pctOf(lines[i + 2]);
    const points = numOf(lines[i + 4]);
    if (!isPct(lines[i + 1])) return;
    const label = /\/\d/.test(l) ? `${l.replace(/ ?mo$/i, "/6 ARM").replace(/ ?yr$/i, "/1 ARM")}` : l;
    out.push(product(/\/\d/.test(l) ? label : `${l} ${ctx || "fixed"}`.trim(), rate, apr, points, ctx));
  });
  const asOf = (text.match(/current as of (\d{2}\/\d{2}\/\d{4})/i) || [])[1] || null;
  return { products: dedupe(out), asOf, note: "Assumes a 740+ FICO and 25% down on conventional loans." };
}

export function better(text) {
  const lines = toLines(text);
  const out = [];
  // Refinance page layout: "Term / 30-yr fixed / See my rates / Rate / 6.750% / APR / 7.026% / Points (cost) / 2.31 ($8,085)"
  const termIdx = [];
  lines.forEach((l, i) => l === "Term" && termIdx.push(i));
  termIdx.forEach((start, n) => {
    const win = lines.slice(start + 1, Math.min(termIdx[n + 1] ?? lines.length, start + 14));
    const label = win[0];
    if (!/^\d{1,2}(-yr|\/\d)/i.test(label || "")) return;
    const rate = valueAfter(win, /^Rate$/i, pctOf);
    const apr = valueAfter(win, /^APR$/i, pctOf);
    const points = valueAfter(win, /^Points/i, numOf);
    if (rate !== null) out.push(product(label, rate, apr, points));
  });
  if (out.length) return { products: dedupe(out), asOf: null };
  // Purchase page: a single example sentence for one ZIP code.
  const m = text.match(/30-year fixed mortgage rate in (\d{5}) is (\d{1,2}\.\d+)% \((\d{1,2}\.\d+)% APR\) with ([\d.]+) points/i);
  if (!m) return { products: [], asOf: null };
  return {
    products: [product("30-year fixed", parseFloat(m[2]), parseFloat(m[3]), parseFloat(m[4]))],
    asOf: null,
    note: `Example for ZIP ${m[1]}.`,
  };
}

export function sofi(text) {
  const lines = toLines(text);
  const out = [];
  for (const b of blocksFrom(lines, /^\d{1,2}-YEAR FIXED/i, 6)) {
    const ps = b.win.filter(isPct).map(pctOf);
    const label = b.label.replace(/[^\x20-\x7e]/g, "").replace(/\d+$/, "").trim().toLowerCase();
    if (ps.length >= 1) out.push(product(label, ps[0], ps[1] ?? null, null));
  }
  return { products: dedupe(out), asOf: null };
}

export function citizens(text) {
  const lines = toLines(text);
  const out = [];
  for (const b of blocksFrom(lines, /^\d{1,2}-Year Fixed Rate$/i, 6)) {
    const rate = pctOf((b.win.find((l) => /^Rate:/i.test(l)) || "").replace(/^Rate:/i, ""));
    const apr = pctOf((b.win.find((l) => /^APR:/i.test(l)) || "").replace(/^APR:/i, ""));
    const pts = (b.win.find((l) => /^Points:/i.test(l)) || "").replace(/^Points:/i, "");
    if (rate !== null) out.push(product(b.label.replace(/ Rate$/i, ""), rate, apr, numOf(pts)));
  }
  const asOf = (text.match(/Rates (?:listed are )?effective as of ([\d/]+ [\d:]+ [AP]M [A-Z]{2,3})/i) || [])[1] || null;
  return { products: dedupe(out), asOf };
}

export function navyfederal(text, purpose = "purchase") {
  const lines = toLines(text);
  let ctx = null;
  const out = [];
  const row = /^(15|20|30) Year( Jumbo)?$/i;
  lines.forEach((l, i) => {
    if (l.length < 60 && /^VA loan rates$/i.test(l)) ctx = "va";
    else if (l.length < 60 && /^Conventional fixed mortgage rates$/i.test(l)) ctx = "conventional";
    else if (l.length < 60 && /^(FHA|Adjustable|ARM)/i.test(l)) ctx = null;
    if (!ctx || !row.test(l) || !isPct(lines[i + 1])) return;
    const rate = pctOf(lines[i + 1]);
    const points = numOf(lines[i + 2]);
    const apr = pctOf(lines[i + 3]);
    const label = ctx === "va" ? `${l} VA` : `${l} fixed`;
    out.push(product(label, rate, apr, points));
  });
  const asOf = (text.match(/Rates as of ([A-Za-z]{3} \d{2}, \d{4} ET)/i) || [])[1] || null;
  return { products: dedupe(out), asOf, note: "Rates are 'as low as'." + (purpose === "refinance" ? " Navy Federal publishes one set of rates for purchase and refinance." : "") };
}

export function usaa(text, purpose = "purchase") {
  const lines = toLines(text);
  const labels = {
    purchase: [
      [/^VA purchase loan/i, "VA purchase loan", "va_na", "va"],
      [/^VA jumbo purchase loan/i, "VA jumbo purchase loan", "vajumbo_na", "vajumbo"],
      [/^Conventional purchase loan/i, "Conventional purchase loan", "fixed_na", "fixed"],
      [/^Low down payment purchase loan/i, "Low down payment purchase loan", "lowdown_na", "lowdown"],
    ],
    refinance: [
      [/^VA Interest Rate Reduction Refinance/i, "VA streamline refinance (IRRRL)", "va_irrrl", "va"],
      [/^VA cash-out refinance loan/i, "VA cash-out refinance", "va_cashout", "va"],
      [/^Conventional refinance loan/i, "Conventional refinance loan", "fixed_na", "fixed"],
      [/^Conventional cash-out loan/i, "Conventional cash-out refinance", "fixed_cashout", "fixed"],
    ],
  }[purpose] || [];
  const out = [];
  lines.forEach((l, i) => {
    const hit = labels.find(([re]) => re.test(l));
    if (!hit) return;
    const nums = lines.slice(i + 1, i + 9).filter((x) => /^\d+(\.\d+)?%?$/.test(x));
    const pcts = nums.filter(isPct).map(pctOf);
    const pts = nums.find((x) => !x.includes("%") && /\./.test(x));
    if (pcts.length >= 1) {
      out.push({
        key: hit[2],
        label: hit[1],
        loan_type: hit[3],
        term_years: null,
        rate: pcts[0],
        apr: pcts[1] ?? null,
        points: pts ? parseFloat(pts) : null,
      });
    }
  });
  return { products: dedupe(out), asOf: null };
}

export function penfed(text, purpose = "purchase") {
  const lines = toLines(text);
  const labels = {
    purchase: [
      [/^Conventional Loan\d?$/i, "Conventional loan", "fixed_na", "fixed"],
      [/^FHA Loan\d?$/i, "FHA loan", "fha_na", "fha"],
      [/^VA Loan\d?$/i, "VA loan", "va_na", "va"],
      [/^Jumbo ARM\d?$/i, "Jumbo ARM", "arm_jumbo", "arm"],
    ],
    refinance: [[/^VA Refi Loan\d?$/i, "VA streamline refinance", "va_irrrl", "va"]],
  }[purpose] || [];
  const out = [];
  lines.forEach((l, i) => {
    const hit = labels.find(([re]) => re.test(l));
    if (!hit) return;
    const win = lines.slice(i + 1, i + 8);
    const rate = valueAfter(win, /^Interest Rate$/i, pctOf);
    const apr = valueAfter(win, /^APR$/i, pctOf);
    if (rate !== null) {
      out.push({ key: hit[2], label: hit[1], loan_type: hit[3], term_years: null, rate, apr, points: null });
    }
  });
  return { products: dedupe(out), asOf: null, note: "Rates update weekdays around 10:15am ET." };
}

export function veteransunited(text, purpose = "purchase") {
  const lines = toLines(text);
  const out = [];
  const row = /^(\d{1,2}-Year [A-Za-z() -]+?)\s+(\d{1,2}\.\d+)%\s+(\d{1,2}\.\d+)%$/i;
  lines.forEach((l, i) => {
    const m = l.match(row);
    if (!m) return;
    const label = m[1];
    const isRefi = /Refinance$/i.test(label);
    if ((purpose === "refinance") !== isRefi) return;
    if (!isRefi && !/Purchase$/i.test(label)) return;
    const next = lines[i + 1] || "";
    const points = /^\d+\.\d+$/.test(next) ? parseFloat(next) : null;
    const rate = parseFloat(m[2]), apr = parseFloat(m[3]);
    if (!isRefi) {
      out.push(product(label.replace(/ Purchase$/i, ""), rate, apr, points));
    } else {
      const jumbo = /jumbo/i.test(label);
      const kind = /streamline|irrrl/i.test(label) ? "irrrl" : "cashout";
      out.push({
        key: `${jumbo ? "vajumbo" : "va"}30_${kind}`,
        label: label.replace(/ Refinance$/i, ""),
        loan_type: jumbo ? "vajumbo" : "va",
        term_years: 30,
        rate, apr, points,
      });
    }
  });
  const asOf = (text.match(/As of today, ([A-Za-z]+ \d{1,2}[a-z]{2}, \d{4})/i) || [])[1] || null;
  return { products: dedupe(out), asOf, note: "VA loans, 720 credit score." };
}

export const PARSERS = {
  rocket,
  chase,
  wellsfargo,
  usbank,
  better,
  sofi,
  citizens,
  navyfederal,
  usaa,
  penfed,
  veteransunited,
};

/** Sanity checks so a layout change can never publish nonsense numbers. */
export function validateProducts(products) {
  const problems = [];
  for (const p of products) {
    if (!(p.rate >= 1.5 && p.rate <= 15)) problems.push(`${p.label}: rate ${p.rate} out of range`);
    if (p.apr != null && !(p.apr >= p.rate - 1 && p.apr <= p.rate + 3)) problems.push(`${p.label}: APR ${p.apr} implausible for rate ${p.rate}`);
  }
  return problems;
}
