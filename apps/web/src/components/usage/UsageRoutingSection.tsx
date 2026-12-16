import {
  type ClaudeRouterBreakdownEntry,
  type EnvironmentId,
  type UsageDay,
} from "@t3tools/contracts";
import { formatDayShort, formatPercent, formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale } from "gt-react";

import { useClaudeRouter } from "../../state/claudeRouter";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { UsageShareBar, type ShareSegment } from "./UsageShareBar";

const ink = (percent: number) =>
  `color-mix(in oklab, var(--foreground) ${percent}%, var(--background))`;

function turnSegments(entries: readonly ClaudeRouterBreakdownEntry[]): readonly ShareSegment[] {
  return entries.slice(0, 6).map((entry, index) => ({
    label: entry.key,
    value: entry.turns,
    color: ink(Math.max(24, 100 - index * 14)),
  }));
}

/**
 * Cost with claude-router against what the same turns would have cost on the model that was
 * picked. Renders nothing when the plugin is off or has no usage in the range.
 */
export function UsageRoutingSection(props: {
  environmentId: EnvironmentId;
  sinceDay: UsageDay;
  untilDay: UsageDay;
}) {
  const gt = useGT();
  const locale = useLocale();
  const status = useClaudeRouter(props.environmentId, {
    sinceDay: props.sinceDay,
    untilDay: props.untilDay,
  });
  const usage = status?.enabled ? status.usage : undefined;
  if (!usage || usage.totals.turns === 0) return null;

  const { totals } = usage;
  const peak = Math.max(...usage.days.map((day) => Math.max(day.cost, day.baselineCost)), 0);

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-sm font-medium text-foreground">
        <T>Routing</T>
      </h2>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
        {[
          [gt`Cost with routing`, formatUsd(totals.cost, locale)],
          [gt`Cost without routing`, formatUsd(totals.baselineCost, locale)],
          [gt`Saved`, formatUsd(totals.saved, locale)],
          [
            gt`Turns downgraded`,
            formatPercent(usage.downgradedTurns / totals.turns, undefined, locale),
          ],
        ].map(([label, value]) => (
          <div key={label} className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-base font-medium text-foreground tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-2">
        <UsageShareBar
          label={gt`Turns by tier`}
          segments={turnSegments(usage.byTier)}
          format={(value) => String(value)}
        />
        <UsageShareBar
          label={gt`Turns by model`}
          segments={turnSegments(usage.byModel)}
          format={(value) => String(value)}
        />
      </div>
      {peak > 0 && usage.days.length > 1 ? (
        <div aria-hidden className="flex h-16 items-end gap-0.5">
          {usage.days.map((day) => (
            <SharedTooltipTrigger
              key={day.day}
              render={
                <div
                  className="relative min-w-1 flex-1 rounded-t-xs bg-muted"
                  style={{ height: `${(Math.max(day.cost, day.baselineCost) / peak) * 100}%` }}
                >
                  <div
                    className="absolute inset-x-0 bottom-0 rounded-t-xs"
                    style={{
                      height: `${(day.cost / Math.max(day.cost, day.baselineCost, 1e-9)) * 100}%`,
                      backgroundColor: ink(72),
                    }}
                  />
                </div>
              }
              label={gt`${{ day: formatDayShort(day.day, locale) }}: ${{ cost: formatUsd(day.cost, locale) }} of ${{ baseline: formatUsd(day.baselineCost, locale) }}`}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
