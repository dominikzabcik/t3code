import type {
  ClaudeRouterBreakdownEntry,
  ClaudeRouterDay,
  ClaudeRouterDecision,
  ClaudeRouterMode,
  ClaudeRouterSession,
  ClaudeRouterTotals,
  ClaudeRouterUsage,
  UsageDay,
} from "@t3tools/contracts";

/**
 * Pure readers for the claude-router plugin's `router_*.json` store. The plugin owns that
 * file and changes it between versions, so every read tolerates a missing or odd value.
 */
export const CLAUDE_ROUTER_PLUGIN_ID = "router@alexei-led-claude-router";

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finite = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** `enabledPlugins` of each settings layer, user first; a later boolean wins. */
export function isClaudeRouterEnabled(layers: ReadonlyArray<unknown>): boolean {
  let enabled = false;
  for (const layer of layers) {
    if (!isObject(layer) || !isObject(layer.enabledPlugins)) continue;
    const flag = layer.enabledPlugins[CLAUDE_ROUTER_PLUGIN_ID];
    if (typeof flag === "boolean") enabled = flag;
  }
  return enabled;
}

const MODES: Record<string, ClaudeRouterMode> = { auto: "on", manual: "off" };

function readLastDecision(value: unknown): ClaudeRouterDecision | undefined {
  const rows = isObject(value) && Array.isArray(value.rows) ? value.rows : [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (!isObject(row) || row.kind !== "start") continue;
    const at = typeof row.at === "number" && Number.isFinite(row.at) ? row.at : undefined;
    return {
      ...(at === undefined ? {} : { at }),
      ...(text(row.tier) === undefined ? {} : { tier: text(row.tier)! }),
      ...(text(row.route) === undefined ? {} : { route: text(row.route)! }),
      ...(text(row.reason) === undefined ? {} : { reason: text(row.reason)! }),
      ...(text(row.err) === undefined ? {} : { err: text(row.err)! }),
    };
  }
  return undefined;
}

// [replies, routedUsd, yoursUsd, cheaperUsd, strongerUsd, switchUsd, input, cacheRead, output]
interface Cell {
  readonly activity: string;
  readonly tier: string;
  readonly model: string;
  readonly replies: number;
  readonly routed: number;
  readonly yours: number;
  readonly cheaper: number;
  /** Observed without a price for the model you picked, so it has no baseline. */
  readonly uncompared: boolean;
}

function parseCell(key: string, sums: unknown, uncompared: boolean): Cell | undefined {
  if (!Array.isArray(sums)) return undefined;
  const parts = key.split("|");
  if (parts.length < 4) return undefined;
  const route = parts.slice(3).join("|");
  const at = route.lastIndexOf("@");
  return {
    activity: parts[1] ?? "none",
    tier: parts[2] ?? "none",
    model: at > 0 ? route.slice(0, at) : route,
    replies: finite(sums[0]),
    routed: finite(sums[1]),
    yours: uncompared ? finite(sums[1]) : finite(sums[2]),
    cheaper: finite(sums[3]),
    uncompared,
  };
}

function* usageDays(record: unknown): Generator<readonly [string, ReadonlyArray<Cell>]> {
  if (!isObject(record) || !isObject(record.days)) return;
  for (const [day, value] of Object.entries(record.days)) {
    if (!isObject(value)) continue;
    const cells: Array<Cell> = [];
    for (const [group, uncompared] of [
      ["cells", false],
      ["uncompared", true],
    ] as const) {
      const entries = value[group];
      if (!isObject(entries)) continue;
      for (const [key, sums] of Object.entries(entries)) {
        const cell = parseCell(key, sums, uncompared);
        if (cell) cells.push(cell);
      }
    }
    yield [day, cells];
  }
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;

function totalsOf(cells: ReadonlyArray<Cell>): ClaudeRouterTotals {
  let turns = 0;
  let cost = 0;
  let baselineCost = 0;
  for (const cell of cells) {
    turns += cell.replies;
    cost += cell.routed;
    baselineCost += cell.yours;
  }
  return {
    turns: Math.max(0, Math.round(turns)),
    cost: round(cost),
    baselineCost: round(baselineCost),
    saved: round(baselineCost - cost),
  };
}

function breakdown(
  cells: ReadonlyArray<Cell>,
  by: (cell: Cell) => string,
): ReadonlyArray<ClaudeRouterBreakdownEntry> {
  const groups = new Map<string, Cell[]>();
  for (const cell of cells) groups.set(by(cell), [...(groups.get(by(cell)) ?? []), cell]);
  return [...groups]
    .map(([key, group]) => {
      const { turns, cost, baselineCost } = totalsOf(group);
      return { key, turns, cost, baselineCost };
    })
    .toSorted((a, b) => b.turns - a.turns || a.key.localeCompare(b.key));
}

/** One session's mode, last routing decision and spend (its own file keys, never the archive). */
export function readSession(store: unknown, sessionId: string): ClaudeRouterSession | undefined {
  if (!isObject(store)) return undefined;
  const mode = typeof store[`mode:${sessionId}`] === "string" ? store[`mode:${sessionId}`] : "";
  const lastDecision = readLastDecision(store[`decisions:v1:${sessionId}`]);
  const usage = store[`usage:v1:${sessionId}`];
  if (!mode && lastDecision === undefined && usage === undefined) return undefined;
  const cells = [...usageDays(usage)].flatMap(([, dayCells]) => dayCells);
  return {
    mode: MODES[mode as string] ?? "unknown",
    ...(lastDecision === undefined ? {} : { lastDecision }),
    totals: totalsOf(cells),
  };
}

/** Every session's usage across stores, archives included, between two local days. */
export function readUsage(
  stores: ReadonlyArray<unknown>,
  range: { readonly sinceDay?: string | undefined; readonly untilDay?: string | undefined },
): ClaudeRouterUsage {
  const cells: Array<Cell> = [];
  const perDay = new Map<string, Cell[]>();
  for (const store of stores) {
    if (!isObject(store)) continue;
    for (const [key, record] of Object.entries(store)) {
      if (!key.startsWith("usage:v1:")) continue;
      for (const [day, dayCells] of usageDays(record)) {
        if (range.sinceDay !== undefined && day < range.sinceDay) continue;
        if (range.untilDay !== undefined && day > range.untilDay) continue;
        cells.push(...dayCells);
        perDay.set(day, [...(perDay.get(day) ?? []), ...dayCells]);
      }
    }
  }
  const days: Array<ClaudeRouterDay> = [...perDay]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([day, dayCells]) => {
      const { turns, cost, baselineCost } = totalsOf(dayCells);
      return { day: day as UsageDay, turns, cost, baselineCost };
    });
  return {
    totals: totalsOf(cells),
    downgradedTurns: Math.max(
      0,
      Math.round(
        cells.reduce(
          (sum, cell) => sum + (!cell.uncompared && cell.cheaper < 0 ? cell.replies : 0),
          0,
        ),
      ),
    ),
    byTier: breakdown(cells, (cell) => cell.tier),
    byModel: breakdown(cells, (cell) => cell.model),
    byActivity: breakdown(cells, (cell) => cell.activity),
    days,
  };
}
