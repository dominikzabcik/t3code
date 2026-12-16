import { useAtomValue } from "@effect/atom-react";
import type { ClaudeRouterInput, ClaudeRouterStatus, EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { serverEnvironment } from "./server";

const NO_CLAUDE_ROUTER_ATOM = Atom.make<AsyncResult.AsyncResult<ClaudeRouterStatus, unknown>>(
  AsyncResult.initial(),
).pipe(Atom.withLabel("web-claude-router:empty"));

/** The claude-router plugin's status for one environment; null until loaded or when `input` is null. */
export function useClaudeRouter(
  environmentId: EnvironmentId,
  input: ClaudeRouterInput | null,
): ClaudeRouterStatus | null {
  const result = useAtomValue(
    input === null
      ? NO_CLAUDE_ROUTER_ATOM
      : serverEnvironment.claudeRouter({ environmentId, input }),
  );
  return AsyncResult.getOrElse(result, () => null);
}
