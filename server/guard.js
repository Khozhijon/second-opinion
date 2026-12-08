// Protects the team's limited try-on credits so the public demo stays usable
// for judges until judging ends:
//  - each visitor gets a few live try-ons per UTC day, and all visitors
//    together get a daily cap, so no one script can drain the demo;
//  - live try-ons pause when the account falls to a floor of credits;
//  - status checks stay under Clothsy's 60-a-minute account limit;
//  - starts are paced to Clothsy's 12-a-minute limit with a FIFO wait,
//    so a full rail never trips RATE_LIMITED.

import { createHash } from "node:crypto";

export class Guard {
  constructor({ perVisitor = 4, dailyCap = 25, uploadsPerVisitor = 12, uploadsDaily = 200, floor = 8, startsPerMinute = 12, checksPerMinute = 50, maxWaitMs = 40_000, now = () => Date.now() } = {}) {
    this.perVisitor = perVisitor;
    this.dailyCap = dailyCap;
    this.checksPerMinute = checksPerMinute;
    this.checks = []; // timestamps of status checks sent to Clothsy
    this.polled = new Map(); // pending try-on id -> when a browser last asked about it
    this.total = { day: "", count: 0 }; // all visitors, this UTC day
    this.floor = floor;
    this.uploadsPerVisitor = uploadsPerVisitor;
    this.uploadsDaily = uploadsDaily;
    this.uploads = { day: "", total: 0, by: new Map() };
    this.startsPerMinute = startsPerMinute;
    this.maxWaitMs = maxWaitMs;
    this.now = now;
    this.used = new Map(); // visitor -> { day, count }
    this.owner = new Map(); // tryon id -> visitor (for refunds)
    this.starts = []; // timestamps of reserved start slots
  }

  // By address only: a script can change its user agent at will.
  static visitorId(ip) {
    return createHash("sha256").update(String(ip)).digest("hex").slice(0, 16);
  }

  #day() {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  remaining(visitor) {
    const u = this.used.get(visitor);
    if (!u || u.day !== this.#day()) return this.perVisitor;
    return Math.max(0, this.perVisitor - u.count);
  }

  /** Throws a coded error if this visitor may not start a live try-on. */
  check(visitor, credits) {
    if (this.remaining(visitor) <= 0) throw coded("VISITOR_LIMIT", 429);
    if (this.#todayTotal() >= this.dailyCap) throw coded("DAILY_CAP", 503);
    if (typeof credits === "number" && credits <= this.floor) throw coded("CREDIT_FLOOR", 503);
  }

  #todayTotal() {
    if (this.total.day !== this.#day()) this.total = { day: this.#day(), count: 0 };
    return this.total.count;
  }

  /** Counts one picture upload; throws when this visitor, or everyone together, has sent too many today. */
  takeUpload(visitor) {
    const day = this.#day();
    if (this.uploads.day !== day) this.uploads = { day, total: 0, by: new Map() };
    const mine = this.uploads.by.get(visitor) || 0;
    if (mine >= this.uploadsPerVisitor || this.uploads.total >= this.uploadsDaily) throw coded("UPLOAD_LIMIT", 429);
    this.uploads.total += 1;
    this.uploads.by.set(visitor, mine + 1);
  }

  charge(visitor, tryonId) {
    const day = this.#day();
    this.#todayTotal();
    this.total.count += 1;
    const u = this.used.get(visitor);
    if (!u || u.day !== day) this.used.set(visitor, { day, count: 1 });
    else u.count += 1;
    if (tryonId) this.owner.set(tryonId, visitor);
  }

  /**
   * Checks and takes a slot in one step, so parallel requests can't all slip
   * under a limit while the first one is still on its way to Clothsy.
   */
  take(visitor, credits) {
    this.check(visitor, credits);
    this.charge(visitor);
    return {
      own: (tryonId) => this.owner.set(tryonId, visitor),
      release: () => this.#giveBack(visitor),
    };
  }

  #giveBack(visitor) {
    const u = this.used.get(visitor);
    if (u && u.count > 0) u.count -= 1;
    if (this.#todayTotal() > 0) this.total.count -= 1;
  }

  /** A failed try-on is refunded by Clothsy, so give the visitor the slot back too. */
  refund(tryonId) {
    const visitor = this.owner.get(tryonId);
    if (!visitor) return;
    this.owner.delete(tryonId);
    this.#giveBack(visitor);
  }

  /**
   * How old a pending answer may get before Clothsy is asked again. The looks
   * being polled right now share the minute's budget, so it doesn't run out
   * half-way and leave finished looks showing as pending.
   */
  spacing(id, baseMs) {
    const t = this.now();
    this.polled.set(id, t);
    for (const [k, at] of this.polled) if (t - at > 10_000) this.polled.delete(k);
    const n = this.polled.size;
    return n > 1 ? Math.max(baseMs, Math.ceil((60_000 / this.checksPerMinute) * n)) : baseMs;
  }

  settled(id) {
    this.polled.delete(id);
  }

  /** True if a status check may go to Clothsy now (and counts it); false means answer from cache. */
  allowCheck() {
    const t = this.now();
    this.checks = this.checks.filter((s) => t - s < 60_000);
    if (this.checks.length >= this.checksPerMinute) return false;
    this.checks.push(t);
    return true;
  }

  /** Milliseconds to wait before the next start may go out (reserves the slot). */
  reserveStart() {
    const t = this.now();
    this.starts = this.starts.filter((s) => t - s < 60_000);
    let at = t;
    if (this.starts.length >= this.startsPerMinute) {
      at = this.starts[this.starts.length - this.startsPerMinute] + 60_000;
    }
    const wait = Math.max(0, at - t);
    if (wait > this.maxWaitMs) throw coded("RATE_LIMITED", 429, Math.ceil(wait / 1000));
    this.starts.push(at);
    return wait;
  }
}

export function coded(code, status, retryAfter) {
  const e = new Error(code);
  e.code = code;
  e.status = status;
  if (retryAfter) e.retryAfter = retryAfter;
  return e;
}
