import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { advise, bodyFrom, explain, parseSizes, CUTS } from "../public/lib/fit.js";

const tee = { cut: "regular", sizes: parseSizes("S:98;M:104;L:112") };

test("picks the size whose room is closest to what the cut aims for", () => {
  const v = advise(tee, { chest: 94 });
  assert.equal(v.status, "fits");
  assert.equal(v.size, "M"); // 10 cm of room, the regular aim
  assert.match(explain(v).detail, /10 cm of room/);
});

test("the way the shopper likes it changes the size", () => {
  assert.equal(advise(tee, { chest: 92 }, "snug").size, "S");
  assert.equal(advise(tee, { chest: 96 }, "relaxed").size, "L");
});

test("says between sizes when two are about as good", () => {
  const v = advise(tee, { chest: 91 }); // S +7, M +13: both 3 from the aim of 10
  assert.equal(v.status, "between");
  assert.equal(explain(v).head, "Between S and M");
  assert.equal(v.size, "M");
  assert.match(explain(v).detail, /as close to what you like; we suggest M/);
  assert.match(explain(advise(tee, { chest: 91.8 })).detail, /M is closer to what you like/);
});

test("says so when no size is big enough, or even the smallest is loose", () => {
  const small = advise(tee, { chest: 130 });
  assert.equal(small.status, "small");
  assert.equal(small.size, null);
  assert.match(explain(small).detail, /18 cm less than you/);
  assert.equal(advise(tee, { chest: 70 }).status, "loose");
});

test("waist and hips rule a size out only when both the chart and the shopper give them", () => {
  const dress = { cut: "loose", sizes: parseSizes("S:106/90/104;M:114/100/112") };
  assert.equal(advise(dress, { chest: 88 }).size, "S");
  assert.equal(advise(dress, { chest: 88, hips: 108 }).size, "M");
  const none = advise(dress, { chest: 88, hips: 120 });
  assert.equal(none.status, "small");
  assert.match(explain(none).detail, /8 cm smaller than your hips/);
});

test("no chart or no chest measurement means no size", () => {
  assert.equal(advise(null, { chest: 90 }).status, "no-chart");
  assert.equal(advise(tee, {}).status, "need-measure");
});

test("inches are converted both ways", () => {
  const chart = { cut: "regular", sizes: parseSizes("M:41", "in") };
  assert.ok(Math.abs(chart.sizes[0].chest - 104.14) < 0.01);
  const body = bodyFrom({ chest: "37" }, "in");
  assert.match(explain(advise(chart, body), "in").detail, /4 in of room/);
});

test("a chart from a store page must be believable", () => {
  for (const bad of ["", "M", "M:abc", "M:5", "M:900", "<b>:100", "VERYLONGNAME:100", Array(11).fill("M:100").join(";"), "M:100/1/2/3"]) {
    assert.equal(parseSizes(bad), null, bad);
  }
  assert.deepEqual(parseSizes("L:112;S:96").map((s) => s.label), ["S", "L"]);
});

test("shopper numbers outside human ranges are ignored", () => {
  assert.deepEqual(bodyFrom({ chest: "9", waist: "abc", hips: "100" }), { hips: 100 });
  assert.deepEqual(bodyFrom({ chest: "92,5" }), { chest: 92.5 });
});

test("every demo shop piece has a readable chart and a known cut", async () => {
  const cat = JSON.parse(await readFile(new URL("../public/shop/catalog.json", import.meta.url), "utf8"));
  for (const item of cat.items) {
    assert.ok(parseSizes(item.sizes), item.id);
    assert.ok(CUTS[item.cut], item.id);
  }
});
