const BLOCKED_SCHEMES = new Set([
  "chrome:",
  "chrome-extension:",
  "devtools:",
  "file:",
  "view-source:",
  "javascript:",
  "edge:",
  "dia:",
  "arc:",
  "brave:",
  "data:",
  "about:",
]);

// `{ free }` needs no approval, `{ blocked }` is never controlled, `{ origin }` needs approval.
export function siteOf(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { blocked: `"${url}" is not a valid URL` };
  }
  if (parsed.protocol === "about:" && parsed.pathname === "blank") return { free: true };
  if (parsed.protocol === "http:" || parsed.protocol === "https:") return { origin: parsed.origin };
  if (BLOCKED_SCHEMES.has(parsed.protocol)) {
    return { blocked: `T3 Code can't control ${parsed.protocol} pages` };
  }
  return { blocked: `T3 Code only controls http and https pages, not ${parsed.protocol}` };
}

// Each key (tab id or pending `open`) is "open" (commands flow) or "prompting" (commands queue).
// check(unapproved) -> prompting; decide(once|always|deny) -> open; check(other origin) replaces.
export class Permissions {
  #always = new Set();
  #once = new Map();
  #gates = new Map();

  constructor(always = []) {
    this.setAlways(always);
  }

  get always() {
    return [...this.#always].sort();
  }

  setAlways(origins) {
    this.#always = new Set(origins);
  }

  check(key, url) {
    const site = siteOf(url);
    if (site.blocked) return { kind: "block", reason: site.blocked };
    if (site.free || this.#allowed(key, site.origin)) return { kind: "allow" };
    const gate = this.#gates.get(key);
    if (gate?.origin === site.origin) return { kind: "prompt", origin: site.origin, isNew: false };
    this.#gates.set(key, { origin: site.origin, queue: gate?.queue ?? [] });
    return { kind: "prompt", origin: site.origin, isNew: true };
  }

  hold(key, item) {
    const gate = this.#gates.get(key);
    if (!gate) return false;
    gate.queue.push(item);
    return true;
  }

  // A stale answer (that origin is no longer pending) settles nothing.
  decide(key, origin, decision) {
    const gate = this.#gates.get(key);
    if (gate?.origin !== origin) return [];
    if (decision === "always") {
      this.#always.add(origin);
      return [...this.#gates.keys()]
        .filter((other) => this.#gates.get(other).origin === origin)
        .map((other) => this.#settle(other, true));
    }
    if (decision === "once") this.#grantOnce(key, origin);
    return [this.#settle(key, decision === "once")];
  }

  rekey(from, to) {
    for (const origin of this.#once.get(from) ?? []) this.#grantOnce(to, origin);
    this.#once.delete(from);
  }

  forget(key) {
    const queue = this.#gates.get(key)?.queue ?? [];
    this.#gates.delete(key);
    this.#once.delete(key);
    return queue;
  }

  #allowed(key, origin) {
    return this.#always.has(origin) || (this.#once.get(key)?.has(origin) ?? false);
  }

  #grantOnce(key, origin) {
    const origins = this.#once.get(key) ?? new Set();
    origins.add(origin);
    this.#once.set(key, origins);
  }

  #settle(key, allowed) {
    const { origin, queue } = this.#gates.get(key);
    this.#gates.delete(key);
    return { key, origin, allowed, queue };
  }
}
