// Protects the team's limited try-on credits so the public demo stays usable
// for judges until judging ends:
//  - each visitor gets a few live try-ons per UTC day;
//  - live try-ons pause when the account falls to a floor of credits;
//  - starts are paced to Clothsy's 12-a-minute limit with a FIFO wait,
//    so a full rail never trips RATE_LIMITED.

import { createHash } from "node:crypto";

export class Guard {
  constructor({ perVisitor = 4, floor = 8, startsPerMinute = 12, maxWaitMs = 40_000, now = () => Date.now() } = {}) {
    this.perVisitor = perVisitor;
    this.floor = floor;
    this.startsPerMinute = startsPerMinute;
    this.maxWaitMs = maxWaitMs;
    this.now = now;
    this.used = new Map(); // visitor -> { day, count }
    this.owner = new Map(); // tryon id -> visitor (for refunds)
    this.starts = []; // timestamps of reserved start slots
  }

  static visitorId(ip, userAgent = "") {
    return createHash("sha256").update(`${ip}|${userAgent}`).digest("hex").slice(0, 16);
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
    if (typeof credits === "number" && credits <= this.floor) throw coded("CREDIT_FLOOR", 503);
  }

  charge(visitor, tryonId) {
    const day = this.#day();
    const u = this.used.get(visitor);
    if (!u || u.day !== day) this.used.set(visitor, { day, count: 1 });
    else u.count += 1;
    if (tryonId) this.owner.set(tryonId, visitor);
  }

  /** A failed try-on is refunded by Clothsy, so give the visitor the slot back too. */
  refund(tryonId) {
    const visitor = this.owner.get(tryonId);
    if (!visitor) return;
    this.owner.delete(tryonId);
    const u = this.used.get(visitor);
    if (u && u.count > 0) u.count -= 1;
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
