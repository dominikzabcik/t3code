import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useQuietThreadProjection } from "../../state/entities";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { servedModelIfDifferent, servedModelLabel } from "./claudeRouter.logic";

/** The model the provider reported for this reply, shown only when it is not the selected one. */
export function AssistantServedModel(props: {
  threadRef: ScopedThreadRef | null | undefined;
  providerTurnId: string | null | undefined;
}) {
  const gt = useGT();
  const projection = useQuietThreadProjection(
    props.providerTurnId ? (props.threadRef ?? null) : null,
  )?.projection;
  const turn = projection?.providerTurns.find((candidate) => candidate.id === props.providerTurnId);
  const served = servedModelIfDifferent(turn?.model, projection?.thread.modelSelection.model ?? "");
  if (served === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger render={<p className="text-muted-foreground text-xs" />}>
        {servedModelLabel(served, [])}
      </TooltipTrigger>
      <TooltipPopup side="top">{gt`Served by ${{ model: served }}`}</TooltipPopup>
    </Tooltip>
  );
}
