// Size guidance. A try-on picture shows style; it cannot show size. This compares
// the garment's own measurements (from the shop's size chart) with the
// shopper's, shows the arithmetic, and says so when no size is right.
// Everything here runs in the browser: measurements are never sent anywhere.

// Room (garment minus body, in cm, around the chest) each cut aims for, by how
// the shopper likes to wear things, and the least room it can be worn with.
export const CUTS = {
  close: { snug: 2, regular: 6, relaxed: 12, min: 0 },
  regular: { snug: 6, regular: 10, relaxed: 16, min: 2 },
  outer: { snug: 10, regular: 16, relaxed: 24, min: 6 },
  loose: { snug: 12, regular: 20, relaxed: 28, min: 6 },
};
export const PREFS = ["snug", "regular", "relaxed"];

const CM_PER_INCH = 2.54;
const PARTS = ["chest", "waist", "hips"];
// What a person could plausibly measure, and what a garment chart could say (cm).
const BODY_RANGE = { chest: [60, 180], waist: [45, 180], hips: [60, 190] };
const GARMENT_RANGE = [30, 260];
const MAX_SIZES = 10;
const TOO_LOOSE = 10; // cm past the aim before a size is called loose
const BETWEEN = 2; // two sizes this close to the aim: say "between"

export const toCm = (n, unit) => (unit === "in" ? n * CM_PER_INCH : n);
export const fromCm = (cm, unit) => (unit === "in" ? Math.round((cm / CM_PER_INCH) * 10) / 10 : Math.round(cm));
export const length = (cm, unit) => `${fromCm(cm, unit)} ${unit === "in" ? "in" : "cm"}`;

/**
 * A size chart written as "S:96;M:104;L:112" (garment chest), or
 * "S:96/80/100;…" with waist and hips. Returns sizes in cm, smallest first,
 * or null if anything in it is not a believable chart.
 */
export function parseSizes(text, unit = "cm") {
  const entries = String(text || "").split(";").map((s) => s.trim()).filter(Boolean);
  if (!entries.length || entries.length > MAX_SIZES) return null;
  const sizes = [];
  for (const entry of entries) {
    const m = entry.match(/^([A-Za-z0-9 .+-]{1,8}):\s*(.+)$/);
    if (!m) return null;
    const values = m[2].split("/").map((v) => (v.trim() === "" ? null : toCm(Number(v), unit)));
    if (values.length > PARTS.length || values[0] === null) return null;
    if (values.some((v) => v !== null && !(v >= GARMENT_RANGE[0] && v <= GARMENT_RANGE[1]))) return null;
    const size = { label: m[1].trim() };
    values.forEach((v, i) => v !== null && (size[PARTS[i]] = v));
    sizes.push(size);
  }
  return sizes.sort((a, b) => a.chest - b.chest);
}

/** The shopper's numbers in cm; anything missing or not believable is left out. */
export function bodyFrom(values, unit = "cm") {
  const body = {};
  for (const part of PARTS) {
    const text = String(values?.[part] ?? "").replace(",", ".").trim();
    if (!text) continue;
    const cm = toCm(Number(text), unit);
    if (cm >= BODY_RANGE[part][0] && cm <= BODY_RANGE[part][1]) body[part] = cm;
  }
  return body;
}

/**
 * Which size, and why. chart = { cut, sizes }, body = { chest, waist?, hips? }
 * in cm. Status is one of: no-chart, need-measure, fits, between, loose, small.
 */
export function advise(chart, body, pref = "regular") {
  if (!chart?.sizes?.length) return { status: "no-chart" };
  if (!body?.chest) return { status: "need-measure" };
  const cut = CUTS[chart.cut] || CUTS.regular;
  const aim = cut[PREFS.includes(pref) ? pref : "regular"];
  const rows = chart.sizes.map((s) => {
    const room = s.chest - body.chest;
    // Waist and hips count only when both the chart and the shopper give them.
    const tight = ["waist", "hips"].filter((p) => s[p] && body[p] && s[p] < body[p]);
    return { label: s.label, room, fits: room >= cut.min && !tight.length, tight: tight[0], short: tight[0] ? body[tight[0]] - s[tight[0]] : 0 };
  });
  const wearable = rows.filter((r) => r.fits);
  const base = { rows, aim, min: cut.min };
  if (!wearable.length) {
    const biggest = rows[rows.length - 1];
    return { ...base, status: "small", size: null, closest: biggest };
  }
  const ranked = [...wearable].sort((a, b) => Math.abs(a.room - aim) - Math.abs(b.room - aim) || b.room - a.room);
  const [best, next] = ranked;
  if (best.room > aim + TOO_LOOSE) return { ...base, status: "loose", size: best.label, pick: best };
  if (next && Math.abs(next.room - aim) - Math.abs(best.room - aim) < BETWEEN) {
    const [small, large] = [best, next].sort((a, b) => a.room - b.room);
    return { ...base, status: "between", size: best.label, pick: best, small, large };
  }
  return { ...base, status: "fits", size: best.label, pick: best };
}

/** The verdict in words: a headline and the sum behind it. */
export function explain(v, unit = "cm") {
  const room = (r) => (r >= 0 ? `${length(r, unit)} of room` : `${length(-r, unit)} less than you`);
  switch (v.status) {
    case "no-chart":
      return { head: "No size chart, so no size advice", detail: "This piece came without garment measurements. We don't guess a size from a picture." };
    case "need-measure":
      return { head: "Add your chest measurement", detail: "Measure around the fullest part, with a tape held level." };
    case "fits":
      return { head: `Take ${v.size}`, detail: `${room(v.pick.room)} at the chest. This cut aims for about ${length(v.aim, unit)} the way you like it.` };
    case "between": {
      // When both are the same distance from the aim, neither is "closer": say so.
      const tie = Math.abs(Math.abs(v.small.room - v.aim) - Math.abs(v.large.room - v.aim)) < 0.5;
      const lean = tie ? `Both are as close to what you like; we suggest ${v.size}, the roomier one.` : `${v.size} is closer to what you like.`;
      return { head: `Between ${v.small.label} and ${v.large.label}`, detail: `${v.small.label} gives ${room(v.small.room)} at the chest, ${v.large.label} gives ${room(v.large.room)}. ${lean}` };
    }
    case "loose":
      return { head: `Even ${v.size} will be loose`, detail: `The smallest size you can wear still gives ${room(v.pick.room)} at the chest; this cut aims for about ${length(v.aim, unit)}.` };
    case "small": {
      const c = v.closest;
      return {
        head: "Not made in your size",
        detail: c.tight
          ? `Even ${c.label}, the largest, is ${length(c.short, unit)} smaller than your ${c.tight}.`
          : `Even ${c.label}, the largest, gives ${room(c.room)} at the chest; this cut needs at least ${length(v.min, unit)}.`,
      };
    }
    default:
      return { head: "", detail: "" };
  }
}
