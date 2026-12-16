import { describe, expect, it } from "vite-plus/test";

import {
  isSameModel,
  latestServedModel,
  routerBadgeState,
  servedModelIfDifferent,
  servedModelLabel,
} from "./claudeRouter.logic";

describe("claudeRouter.logic", () => {
  it("picks the newest turn model of the provider thread", () => {
    const turns = [
      { id: "a", providerThreadId: "p1", ordinal: 1, model: "claude-opus-4-5" },
      { id: "b", providerThreadId: "p1", ordinal: 3, model: "claude-haiku-4-5-20251001" },
      { id: "c", providerThreadId: "p2", ordinal: 9, model: "other" },
      { id: "d", providerThreadId: "p1", ordinal: 4 },
    ];
    expect(latestServedModel(turns, "p1")).toBe("claude-haiku-4-5-20251001");
    expect(latestServedModel(turns, null)).toBeNull();
  });

  it("treats aliases and full ids as the same model", () => {
    expect(isSameModel("sonnet", "claude-sonnet-5-5")).toBe(true);
    expect(isSameModel("opus[1m]", "claude-opus-4-5")).toBe(true);
    expect(isSameModel("sonnet", "claude-haiku-4-5")).toBe(false);
    expect(servedModelIfDifferent("claude-haiku-4-5", "sonnet")).toBe("claude-haiku-4-5");
    expect(servedModelIfDifferent("claude-sonnet-5-5", "sonnet")).toBeNull();
    expect(servedModelIfDifferent(undefined, "sonnet")).toBeNull();
  });

  it("derives the badge state", () => {
    expect(routerBadgeState(null)).toBeNull();
    expect(routerBadgeState({ enabled: false })).toBeNull();
    expect(routerBadgeState({ enabled: true })).toBe("on");
    const totals = { turns: 0, cost: 0, baselineCost: 0, saved: 0 };
    expect(routerBadgeState({ enabled: true, session: { mode: "off", totals } })).toBe("off");
    expect(
      routerBadgeState({
        enabled: true,
        session: { mode: "on", lastDecision: { err: "missing-key" }, totals },
      }),
    ).toBe("missing-key");
    expect(
      routerBadgeState({
        enabled: true,
        session: { mode: "on", lastDecision: { err: "boom" }, totals },
      }),
    ).toBe("error");
  });

  it("labels served models", () => {
    expect(servedModelLabel("claude-haiku-4-5-20251001", [])).toBe("haiku-4-5");
    expect(servedModelLabel("x", [{ slug: "x", name: "X Model" }])).toBe("X Model");
  });
});
