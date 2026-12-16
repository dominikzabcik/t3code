import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { UsageDay } from "./usage.ts";

/**
 * Read-only view of the claude-router Claude Code plugin's local store
 * (`<claude config dir>/plugins/store/router_*.json`). Every field is best effort: the
 * plugin owns the file, so unknown or missing values are omitted rather than failing.
 */
export const ClaudeRouterInput = Schema.Struct({
  /** Omitted: every Claude instance (usage only). */
  providerInstanceId: Schema.optional(ProviderInstanceId),
  /** Native Claude session id; adds `session` to the reply. */
  sessionId: Schema.optional(TrimmedNonEmptyString),
  /** Thread working directory; project `.claude/settings*.json` can turn the plugin off. */
  cwd: Schema.optional(TrimmedNonEmptyString),
  /** Local-day range (inclusive); adds `usage` to the reply. */
  sinceDay: Schema.optional(UsageDay),
  untilDay: Schema.optional(UsageDay),
});
export type ClaudeRouterInput = typeof ClaudeRouterInput.Type;

export const ClaudeRouterMode = Schema.Literals(["on", "off", "unknown"]);
export type ClaudeRouterMode = typeof ClaudeRouterMode.Type;

export const ClaudeRouterDecision = Schema.Struct({
  at: Schema.optional(Schema.Number),
  tier: Schema.optional(Schema.String),
  route: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  /** Plugin error code such as `missing-key`. */
  err: Schema.optional(Schema.String),
});
export type ClaudeRouterDecision = typeof ClaudeRouterDecision.Type;

export const ClaudeRouterTotals = Schema.Struct({
  turns: NonNegativeInt,
  cost: Schema.Number,
  /** What the same tokens would have cost on the model you picked. */
  baselineCost: Schema.Number,
  saved: Schema.Number,
});
export type ClaudeRouterTotals = typeof ClaudeRouterTotals.Type;

export const ClaudeRouterSession = Schema.Struct({
  mode: ClaudeRouterMode,
  lastDecision: Schema.optional(ClaudeRouterDecision),
  totals: ClaudeRouterTotals,
});
export type ClaudeRouterSession = typeof ClaudeRouterSession.Type;

export const ClaudeRouterBreakdownEntry = Schema.Struct({
  key: Schema.String,
  turns: NonNegativeInt,
  cost: Schema.Number,
  baselineCost: Schema.Number,
});
export type ClaudeRouterBreakdownEntry = typeof ClaudeRouterBreakdownEntry.Type;

export const ClaudeRouterDay = Schema.Struct({
  day: UsageDay,
  turns: NonNegativeInt,
  cost: Schema.Number,
  baselineCost: Schema.Number,
});
export type ClaudeRouterDay = typeof ClaudeRouterDay.Type;

export const ClaudeRouterUsage = Schema.Struct({
  totals: ClaudeRouterTotals,
  /** Turns the router sent to a cheaper model than the one you picked. */
  downgradedTurns: NonNegativeInt,
  byTier: Schema.Array(ClaudeRouterBreakdownEntry),
  byModel: Schema.Array(ClaudeRouterBreakdownEntry),
  byActivity: Schema.Array(ClaudeRouterBreakdownEntry),
  days: Schema.Array(ClaudeRouterDay),
});
export type ClaudeRouterUsage = typeof ClaudeRouterUsage.Type;

export const ClaudeRouterStatus = Schema.Struct({
  /** False when the plugin is not installed or is disabled for this instance and project. */
  enabled: Schema.Boolean,
  session: Schema.optional(ClaudeRouterSession),
  usage: Schema.optional(ClaudeRouterUsage),
});
export type ClaudeRouterStatus = typeof ClaudeRouterStatus.Type;
