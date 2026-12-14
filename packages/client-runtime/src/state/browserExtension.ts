import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Pairing with the T3 Code extension in the user's own browser, on the server's machine. */
export function createBrowserExtensionEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:browser-extension:state",
      tag: WS_METHODS.subscribeBrowserExtension,
      idleTtlMs: 30_000,
    }),
    createPairingCode: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:browser-extension:create-pairing-code",
      tag: WS_METHODS.browserExtensionCreatePairingCode,
    }),
    unpair: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:browser-extension:unpair",
      tag: WS_METHODS.browserExtensionUnpair,
    }),
  };
}
