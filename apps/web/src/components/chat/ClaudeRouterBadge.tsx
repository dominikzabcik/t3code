import type { EnvironmentId, ProviderInstanceId, ScopedThreadRef } from "@t3tools/contracts";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { useGT } from "gt-react";

import { useClaudeRouter } from "../../state/claudeRouter";
import { useQuietThreadProjection } from "../../state/entities";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  latestServedModel,
  routerBadgeState,
  servedModelIfDifferent,
  servedModelLabel,
} from "./claudeRouter.logic";

/**
 * Shows whether the claude-router plugin is routing this Claude thread and which model served
 * the last turn. Renders nothing unless the plugin is installed and enabled.
 */
export function ClaudeRouterBadge(props: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  providerInstanceId: ProviderInstanceId;
  cwd: string | null;
  selectedModel: string;
  models: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
}) {
  const gt = useGT();
  const projection = useQuietThreadProjection(props.threadRef)?.projection ?? null;
  const providerThreadId = projection?.thread.activeProviderThreadId ?? null;
  const sessionId =
    projection?.providerThreads.find((thread) => thread.id === providerThreadId)?.nativeThreadRef
      ?.nativeId ?? null;
  const status = useClaudeRouter(props.environmentId, {
    providerInstanceId: props.providerInstanceId,
    ...(sessionId ? { sessionId } : {}),
    ...(props.cwd ? { cwd: props.cwd } : {}),
  });
  const state = routerBadgeState(status);
  if (state === null || status === null) return null;

  const served = servedModelIfDifferent(
    latestServedModel(projection?.providerTurns ?? [], providerThreadId),
    props.selectedModel,
  );
  const servedLabel = served === null ? null : servedModelLabel(served, props.models);
  const label =
    state === "on"
      ? gt`Router on`
      : state === "off"
        ? gt`Router off`
        : state === "missing-key"
          ? gt`Router: missing key`
          : gt`Router: error`;
  const decision = status.session?.lastDecision;
  const totals = status.session?.totals;
  const details = [
    decision?.tier ? gt`Tier: ${{ tier: decision.tier }}` : null,
    decision?.route ? gt`Route: ${{ route: decision.route }}` : null,
    decision?.reason ? gt`Reason: ${{ reason: decision.reason }}` : null,
    decision?.err ? gt`Error: ${{ error: decision.err }}` : null,
    totals && totals.turns > 0
      ? gt`Saved this session: ${{ saved: formatUsd(totals.saved) }}`
      : null,
  ].filter((line): line is string => line !== null);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-chat-claude-router={state}
            className={
              state === "on"
                ? "inline-flex shrink-0 items-center gap-1 px-1.5 text-muted-foreground text-xs"
                : "inline-flex shrink-0 items-center gap-1 px-1.5 text-warning-foreground text-xs"
            }
          />
        }
      >
        {label}
        {servedLabel === null ? null : <span>{gt`→ ${{ model: servedLabel }}`}</span>}
      </TooltipTrigger>
      {details.length === 0 ? null : (
        <TooltipPopup side="top">
          <div className="flex flex-col gap-0.5">
            {details.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
        </TooltipPopup>
      )}
    </Tooltip>
  );
}
