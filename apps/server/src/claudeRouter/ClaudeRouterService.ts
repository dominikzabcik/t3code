import {
  type ClaudeRouterInput,
  ClaudeRouterStatus,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSettings from "../serverSettings.ts";
import { isClaudeRouterEnabled, readSession, readUsage } from "./routerStore.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const STORE_FILE = /^router_alexei-led-claude-router-.+\.json$/;

export class ClaudeRouterService extends Context.Service<
  ClaudeRouterService,
  { readonly read: (input: ClaudeRouterInput) => Effect.Effect<ClaudeRouterStatus> }
>()("t3/claudeRouter/ClaudeRouterService") {}

const NOT_ENABLED = ClaudeRouterStatus.make({ enabled: false });

export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const hostEnvironment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;

  const readJson = (filePath: string) =>
    fileSystem.readFileString(filePath).pipe(
      Effect.map((raw): unknown => JSON.parse(raw)),
      Effect.orElseSucceed((): unknown => undefined),
    );

  // The store is rewritten on every routed turn; reparse only when its mtime moved.
  const storeCache = new Map<string, { readonly mtimeMs: number; readonly value: unknown }>();
  const readStore = Effect.fn("ClaudeRouterService.readStore")(function* (configDir: string) {
    const storeDir = path.join(configDir, "plugins", "store");
    const names = yield* fileSystem.readDirectory(storeDir).pipe(Effect.orElseSucceed(() => []));
    const name = names.toSorted().find((entry) => STORE_FILE.test(entry));
    if (name === undefined) return undefined;
    const filePath = path.join(storeDir, name);
    const info = yield* fileSystem.stat(filePath).pipe(Effect.option);
    if (Option.isNone(info)) return undefined;
    const mtimeMs = Option.getOrUndefined(info.value.mtime)?.getTime() ?? 0;
    const cached = storeCache.get(filePath);
    if (cached !== undefined && cached.mtimeMs === mtimeMs) return cached.value;
    const value = yield* readJson(filePath);
    storeCache.set(filePath, { mtimeMs, value });
    return value;
  });

  const configDirOf = Effect.fn("ClaudeRouterService.configDirOf")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const settings = yield* settingsService.getSettings;
    const instance =
      settings.providerInstances[instanceId] ??
      (instanceId === defaultInstanceIdForDriver(CLAUDE_DRIVER)
        ? { driver: CLAUDE_DRIVER }
        : undefined);
    if (instance === undefined || instance.driver !== CLAUDE_DRIVER) return undefined;
    // Same resolution as the Claude usage reader: homePath, then CLAUDE_CONFIG_DIR, then ~/.claude.
    const homePath = (instance.config as { homePath?: unknown } | undefined)?.homePath;
    const configured = typeof homePath === "string" ? homePath.trim() : "";
    const environment = yield* mergeProviderInstanceEnvironment(
      instance.environment,
      hostEnvironment,
    );
    return path.resolve(
      configured
        ? expandHomePath(configured, home)
        : environment.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude"),
    );
  });

  const isEnabledFor = (configDir: string, cwd: string | undefined) =>
    // User settings, then the project's shared and local files; the last boolean wins.
    Effect.forEach(
      [
        path.join(configDir, "settings.json"),
        ...(cwd === undefined
          ? []
          : [
              path.join(cwd, ".claude", "settings.json"),
              path.join(cwd, ".claude", "settings.local.json"),
            ]),
      ],
      readJson,
    ).pipe(Effect.map(isClaudeRouterEnabled));

  // Usage without an instance covers every Claude instance; two can share a config dir.
  const allConfigDirs = Effect.gen(function* () {
    const settings = yield* settingsService.getSettings;
    const ids = new Set([
      defaultInstanceIdForDriver(CLAUDE_DRIVER),
      ...Object.entries(settings.providerInstances)
        .filter(([, instance]) => instance.driver === CLAUDE_DRIVER)
        .map(([id]) => ProviderInstanceId.make(id)),
    ]);
    const dirs = yield* Effect.forEach([...ids], configDirOf);
    return [...new Set(dirs.filter((dir): dir is string => dir !== undefined))];
  });

  const read = Effect.fn("ClaudeRouterService.read")(
    function* (input: ClaudeRouterInput) {
      const candidates =
        input.providerInstanceId === undefined
          ? yield* allConfigDirs
          : [yield* configDirOf(input.providerInstanceId)].filter(
              (dir): dir is string => dir !== undefined,
            );
      const enabledDirs = yield* Effect.filter(candidates, (dir) => isEnabledFor(dir, input.cwd));
      if (enabledDirs.length === 0) return NOT_ENABLED;
      const stores = (yield* Effect.forEach(enabledDirs, readStore)).filter(
        (store) => store !== undefined,
      );
      const sessionId = input.sessionId;
      const session =
        sessionId === undefined
          ? undefined
          : stores
              .map((store) => readSession(store, sessionId))
              .find((entry) => entry !== undefined);
      const wantsUsage = input.sinceDay !== undefined || input.untilDay !== undefined;
      return ClaudeRouterStatus.make({
        enabled: true,
        ...(session === undefined ? {} : { session }),
        ...(wantsUsage
          ? { usage: readUsage(stores, { sinceDay: input.sinceDay, untilDay: input.untilDay }) }
          : {}),
      });
    },
    Effect.catchCause(() => Effect.succeed(NOT_ENABLED)),
  );

  return ClaudeRouterService.of({ read });
});

export const layer = Layer.effect(ClaudeRouterService, make);
