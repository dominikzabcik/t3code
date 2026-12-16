import type { ClaudeRouterMode, ClaudeRouterStatus } from "@t3tools/contracts";

interface ServedTurn {
  readonly id: string;
  readonly providerThreadId: string;
  readonly ordinal: number;
  readonly model?: string | undefined;
}

/** Model the provider reported for the newest turn of one provider thread. */
export function latestServedModel(
  providerTurns: ReadonlyArray<ServedTurn>,
  providerThreadId: string | null,
): string | null {
  if (providerThreadId === null) return null;
  let latest: ServedTurn | null = null;
  for (const turn of providerTurns) {
    if (turn.providerThreadId !== providerThreadId || turn.model === undefined) continue;
    if (latest === null || turn.ordinal > latest.ordinal) latest = turn;
  }
  return latest?.model ?? null;
}

function normalizeModel(model: string): string {
  return model.toLowerCase().replace(/\[[^\]]*\]$/, "");
}

/** Aliases such as `sonnet` and full ids such as `claude-sonnet-5-5` name the same model. */
export function isSameModel(selected: string, served: string): boolean {
  const a = normalizeModel(selected);
  const b = normalizeModel(served);
  return a === b || a.includes(b) || b.includes(a);
}

/** The served model when it differs from the selected one, else null. */
export function servedModelIfDifferent(
  served: string | null | undefined,
  selected: string,
): string | null {
  if (!served || isSameModel(selected, served)) return null;
  return served;
}

export type RouterBadgeState = "on" | "off" | "missing-key" | "error";

export function routerBadgeState(status: ClaudeRouterStatus | null): RouterBadgeState | null {
  if (status === null || !status.enabled) return null;
  const err = status.session?.lastDecision?.err;
  if (err === "missing-key") return "missing-key";
  if (err) return "error";
  const mode: ClaudeRouterMode = status.session?.mode ?? "unknown";
  return mode === "off" ? "off" : "on";
}

/** `claude-haiku-4-5-20251001` reads as `haiku-4-5`; a catalog name wins when one matches. */
export function servedModelLabel(
  slug: string,
  models: ReadonlyArray<{ readonly slug: string; readonly name: string }>,
): string {
  const known = models.find((model) => model.slug === slug);
  if (known) return known.name;
  return slug.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}
