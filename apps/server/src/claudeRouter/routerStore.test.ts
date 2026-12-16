import { describe, expect, it } from "@effect/vitest";

import { isClaudeRouterEnabled, readSession, readUsage } from "./routerStore.ts";

// Anonymised copy of the real store shape.
const store = {
  "mode:sess-a": "auto",
  "mode:sess-b": "manual",
  "decisions:v1:sess-a": {
    version: 1,
    rows: [
      {
        kind: "start",
        at: 100,
        tier: "low",
        route: "claude-haiku-5-5@low",
        reason: "downgrade",
        err: null,
      },
      { kind: "end", observed: 1, requests: 1, priced: 1, unpriced: 0 },
      {
        kind: "start",
        at: 200,
        tier: "high",
        route: "claude-opus-5-5@medium",
        reason: null,
        err: "missing-key",
      },
      { kind: "end", observed: 1 },
    ],
  },
  "usage:v1:sess-a": {
    version: 3,
    days: {
      "2026-12-15": {
        cells: {
          "balanced|coding|low|claude-haiku-5-5@low": [4, 0.1, 0.5, -0.4, 0, 0, 10, 5, 2],
          "balanced|none|high|claude-opus-5-5@medium": [2, 1, 1, 0, 0, 0, 10, 5, 2],
        },
        uncompared: { "balanced|none|none|claude-unknown@medium": [1, 0.2, 0, 0, 0, 0, 1, 0, 1] },
      },
      "2026-12-16": {
        cells: { "balanced|coding|low|claude-haiku-5-5@low": [1, 0.05, 0.25, -0.2, 0, 0, 1, 0, 1] },
        uncompared: {},
      },
    },
  },
  "usage:v1:archive:old": {
    version: 3,
    days: {
      "2026-12-15": {
        cells: { "balanced|coding|low|claude-haiku-5-5@low": [3, 0.3, 0.9, -0.6, 0, 0, 1, 0, 1] },
      },
    },
  },
  "activity:goals:v1:sess-a": { ignored: true },
};

describe("claude router store", () => {
  it("reads mode, last start decision and session totals", () => {
    const session = readSession(store, "sess-a");
    expect(session?.mode).toBe("on");
    expect(session?.lastDecision).toEqual({
      at: 200,
      tier: "high",
      route: "claude-opus-5-5@medium",
      err: "missing-key",
    });
    expect(session?.totals).toEqual({ turns: 8, cost: 1.35, baselineCost: 1.95, saved: 0.6 });
    expect(readSession(store, "sess-b")?.mode).toBe("off");
    expect(readSession(store, "missing")).toBeUndefined();
  });

  it("aggregates every session and archive inside the day range", () => {
    const usage = readUsage([store], { sinceDay: "2026-12-15", untilDay: "2026-12-15" });
    expect(usage.totals.turns).toBe(10);
    expect(usage.totals.saved).toBeCloseTo(1.0, 6);
    expect(usage.downgradedTurns).toBe(7);
    expect(usage.byTier.map((entry) => [entry.key, entry.turns])).toEqual([
      ["low", 7],
      ["high", 2],
      ["none", 1],
    ]);
    expect(usage.byModel[0]).toMatchObject({ key: "claude-haiku-5-5", turns: 7 });
    expect(usage.days).toHaveLength(1);
    expect(readUsage([store], {}).days.map((day) => day.day)).toEqual(["2026-12-15", "2026-12-16"]);
  });

  it("tolerates garbage", () => {
    expect(readSession(null, "x")).toBeUndefined();
    expect(readUsage(["nope"], {}).totals.turns).toBe(0);
    expect(
      readUsage(
        [{ "usage:v1:x": { days: { "2026-12-15": { cells: { bad: [1], "a|b|c|d@e": "x" } } } } }],
        {},
      ).totals.turns,
    ).toBe(0);
  });

  it("lets a later settings layer override the plugin flag", () => {
    const on = { enabledPlugins: { "router@alexei-led-claude-router": true } };
    const off = { enabledPlugins: { "router@alexei-led-claude-router": false } };
    expect(isClaudeRouterEnabled([on])).toBe(true);
    expect(isClaudeRouterEnabled([on, off])).toBe(false);
    expect(isClaudeRouterEnabled([off, on, {}])).toBe(true);
    expect(isClaudeRouterEnabled([{}, null])).toBe(false);
  });
});
