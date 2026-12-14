// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Pairing hashes with node:crypto; the CDP relay runs on promises.
/** Drives tabs in the user's own browser through the T3 Code extension, one paired browser at a time. */
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import {
  BROWSER_EXTENSION_ORIGIN,
  BROWSER_EXTENSION_ROUTE,
  BrowserExtensionBrowser,
  BrowserExtensionError,
  BrowserExtensionInbound,
  BrowserExtensionOutbound,
  type BrowserExtensionPairingCode,
  type BrowserExtensionState,
} from "@t3tools/contracts";
import { createCdpRelayConnection } from "@t3tools/shared/cdpRelay";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type * as Socket from "effect/socket/Socket";
import * as NodeCrypto from "node:crypto";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

const PAIRING_SECRET = "browser-extension-pairing";
const PAIRING_CODE_TTL_MS = 5 * 60_000;
const PAIRING_CODE_ATTEMPTS = 5;
const OPEN_TIMEOUT_MS = 120_000;
const HANDSHAKE_TIMEOUT = "10 seconds";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TOKEN_REJECTED = "The pairing token is invalid. Pair again from T3 Code Settings > Browser.";

const decodeInbound = Schema.decodeUnknownOption(Schema.fromJsonString(BrowserExtensionInbound));
const encodeOutbound = Schema.encodeSync(Schema.fromJsonString(BrowserExtensionOutbound));
const StoredPairing = Schema.fromJsonString(
  Schema.Struct({
    tokenHash: Schema.String,
    browser: BrowserExtensionBrowser,
    pairedAt: Schema.String,
  }),
);
type StoredPairing = typeof StoredPairing.Type;
const decodeStored = Schema.decodeUnknownOption(StoredPairing);
const encodeStored = Schema.encodeSync(StoredPairing);

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest();
/** Keyed by the token's hash, which both sides hold; the token itself never crosses again. */
const proofOf = (tokenHash: string, text: string) =>
  NodeCrypto.createHmac("sha256", Buffer.from(tokenHash, "hex")).update(text).digest("base64url");
const sameSecret = (a: string, b: string) => NodeCrypto.timingSafeEqual(hash(a), hash(b));
const randomCode = (length: number) =>
  Array.from(NodeCrypto.randomBytes(length), (byte) => CODE_ALPHABET[byte % 32]).join("");

/** One open tab in the user's browser, as the extension reported it. */
export interface ExternalTab {
  readonly tabId: number;
  readonly targetId: string;
  readonly url: string;
  readonly title: string;
  readonly userAgent: string;
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (cause: Error) => void;
  readonly received?: (() => void) | undefined;
}

interface TabRoute {
  readonly event: (method: string, params: unknown, sessionId: string | undefined) => void;
  readonly detached: () => void;
}

interface Connection {
  readonly browser: BrowserExtensionBrowser;
  readonly send: (message: BrowserExtensionOutbound) => void;
  readonly close: () => void;
  readonly commands: Map<number, Pending>;
  readonly opens: Map<string, Pending>;
  readonly tabs: Map<number, TabRoute>;
}

export class ExternalBrowser extends Context.Service<
  ExternalBrowser,
  {
    /** The connected browser, or null. Read synchronously by preview_status. */
    readonly connectedBrowser: () => BrowserExtensionBrowser | null;
    readonly state: Stream.Stream<BrowserExtensionState>;
    readonly createPairingCode: Effect.Effect<BrowserExtensionPairingCode, BrowserExtensionError>;
    readonly unpair: Effect.Effect<void, BrowserExtensionError>;
    /**
     * Opens `url` in a new tab of the user's browser and serves it on a loopback CDP endpoint
     * for Playwright. Closing the scope hands the tab back to the user.
     */
    readonly open: (url: string) => Effect.Effect<string, BrowserExtensionError, Scope.Scope>;
    /** Runs one extension connection until it ends. */
    readonly serve: (socket: Socket.Socket) => Effect.Effect<void>;
  }
>()("t3/preview/ExternalBrowser") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const secrets = yield* ServerSecretStore;
  const state = yield* SubscriptionRef.make<BrowserExtensionState>({
    paired: null,
    connected: null,
  });
  const readStored = secrets.get(PAIRING_SECRET).pipe(
    Effect.map((bytes) =>
      Option.flatMap(bytes, (value) => decodeStored(new TextDecoder().decode(value))),
    ),
    Effect.orElseSucceed(() => Option.none<StoredPairing>()),
  );
  const stored = yield* readStored;
  if (Option.isSome(stored)) {
    const { browser, pairedAt } = stored.value;
    yield* SubscriptionRef.set(state, { paired: { browser, pairedAt }, connected: null });
  }

  let code: { secret: string; expiresAt: number; attempts: number } | null = null;
  let current: Connection | null = null;
  // Bumped whenever the saved pairing changes, so a handshake that read the old one can't finish.
  let pairingGeneration = 0;
  let requestSequence = 0;

  const failSecretStore = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("browser extension pairing store failed", { cause }),
      ),
      Effect.mapError(
        () => new BrowserExtensionError({ message: "The pairing could not be saved." }),
      ),
    );

  const createPairingCode = Effect.fn("ExternalBrowser.createPairingCode")(function* () {
    if (config.port <= 0)
      return yield* new BrowserExtensionError({ message: "This server has no fixed port." });
    const secret = `${randomCode(4)}-${randomCode(4)}`;
    const expiresAt = (yield* Clock.currentTimeMillis) + PAIRING_CODE_TTL_MS;
    code = { secret, expiresAt, attempts: 0 };
    return {
      code: `${config.port}-${secret}`,
      expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)),
    };
  });

  const disconnect = (connection: Connection, reason: string) => {
    if (current === connection) current = null;
    for (const pending of [...connection.commands.values(), ...connection.opens.values()])
      pending.reject(new Error(reason));
    connection.commands.clear();
    connection.opens.clear();
    for (const tab of connection.tabs.values()) tab.detached();
    connection.tabs.clear();
  };

  const unpair = Effect.fn("ExternalBrowser.unpair")(function* () {
    yield* secrets.remove(PAIRING_SECRET).pipe(failSecretStore);
    pairingGeneration += 1;
    code = null;
    const connection = current;
    if (connection) {
      connection.send({
        type: "rejected",
        reason: `T3 Code unpaired this browser. ${TOKEN_REJECTED}`,
      });
      disconnect(connection, "T3 Code unpaired this browser.");
      connection.close();
    }
    yield* SubscriptionRef.set(state, { paired: null, connected: null });
  });

  /** Checks the first message; returns the browser on success, or a reason to reject. */
  const authenticate = Effect.fn("ExternalBrowser.authenticate")(function* (
    message: BrowserExtensionInbound,
  ) {
    if (message.type === "hello") {
      const generation = pairingGeneration;
      const saved = yield* readStored;
      if (Option.isNone(saved)) return { rejected: TOKEN_REJECTED } as const;
      const { tokenHash } = saved.value;
      return { browser: message.browser, generation, verify: { tokenHash, nonce: message.nonce } };
    }
    if (message.type !== "pair") return { rejected: "Send pair or hello first." } as const;
    const pending = code;
    const [port, ...rest] = message.code.trim().toUpperCase().split("-");
    if (!pending || pending.expiresAt < (yield* Clock.currentTimeMillis))
      return { rejected: "The connection code expired. Create a new one in T3 Code." } as const;
    if (port !== String(config.port) || !sameSecret(rest.join("-"), pending.secret)) {
      pending.attempts += 1;
      if (pending.attempts >= PAIRING_CODE_ATTEMPTS) code = null;
      return { rejected: "The connection code is wrong." } as const;
    }
    code = null;
    const token = NodeCrypto.randomBytes(32).toString("base64url");
    const pairedAt = DateTime.formatIso(yield* DateTime.now);
    yield* secrets
      .set(
        PAIRING_SECRET,
        new TextEncoder().encode(
          encodeStored({
            tokenHash: hash(token).toString("hex"),
            browser: message.browser,
            pairedAt,
          }),
        ),
      )
      .pipe(failSecretStore);
    pairingGeneration += 1;
    return { browser: message.browser, generation: pairingGeneration, token } as const;
  });

  const dispatch = (connection: Connection, message: BrowserExtensionInbound) => {
    switch (message.type) {
      case "result": {
        const pending = connection.commands.get(message.id);
        if (!pending) return;
        connection.commands.delete(message.id);
        pending.received?.();
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result ?? {});
        return;
      }
      case "event":
        connection.tabs
          .get(message.tabId)
          ?.event(message.method, message.params, message.sessionId);
        return;
      case "detached": {
        const tab = connection.tabs.get(message.tabId);
        connection.tabs.delete(message.tabId);
        tab?.detached();
        return;
      }
      case "opened":
      case "openFailed": {
        const pending = connection.opens.get(message.requestId);
        if (!pending) {
          // The open timed out while the user was still answering the browser's prompt.
          if (message.type === "opened")
            connection.send({ type: "release", tabId: message.tab.tabId, close: true });
          return;
        }
        connection.opens.delete(message.requestId);
        if (message.type === "opened") pending.resolve(message.tab);
        else pending.reject(new Error(message.message));
        return;
      }
      case "pair":
      case "hello":
      case "prove":
        return;
    }
  };

  const serve = Effect.fn("ExternalBrowser.serve")(
    function* (socket: Socket.Socket) {
      const writer = yield* socket.writer;
      const reader = yield* socket.reader;
      const outbound = yield* Queue.unbounded<string, Cause.Done>();
      const decoder = new TextDecoder();
      const frames = reader.pull.pipe(
        Effect.map((chunks) =>
          chunks.map((chunk) => (typeof chunk === "string" ? chunk : decoder.decode(chunk))),
        ),
      );
      const handshakeMessage = frames.pipe(
        Effect.map((chunks) => decodeInbound(chunks[0])),
        Effect.timeoutOption(HANDSHAKE_TIMEOUT),
        Effect.map(Option.flatten),
      );
      const reject = (reason: string) => writer.write(encodeOutbound({ type: "rejected", reason }));
      const first = yield* handshakeMessage;
      if (Option.isNone(first)) return;
      const result = yield* authenticate(first.value).pipe(
        Effect.catch((error) => Effect.succeed({ rejected: error.message } as const)),
      );
      if ("rejected" in result) return yield* reject(result.rejected);
      if ("verify" in result) {
        const { tokenHash, nonce: clientNonce } = result.verify;
        const nonce = NodeCrypto.randomBytes(32).toString("base64url");
        const proof = proofOf(tokenHash, `server|${clientNonce}|${nonce}`);
        yield* writer.write(encodeOutbound({ type: "challenge", nonce, proof }));
        const answer = yield* handshakeMessage;
        const expected = proofOf(tokenHash, `client|${clientNonce}|${nonce}`);
        if (
          Option.isNone(answer) ||
          answer.value.type !== "prove" ||
          !sameSecret(answer.value.proof, expected)
        )
          return yield* reject(TOKEN_REJECTED);
      }
      if (result.generation !== pairingGeneration)
        return yield* reject("The pairing changed while this browser connected. Try again.");
      const connection: Connection = {
        browser: result.browser,
        send: (message) => void Queue.offerUnsafe(outbound, encodeOutbound(message)),
        // Ending the queue still delivers what is queued, such as a `rejected` reason.
        close: () => void Queue.endUnsafe(outbound),
        commands: new Map(),
        opens: new Map(),
        tabs: new Map(),
      };
      const previous = current;
      current = connection;
      if (previous) {
        disconnect(previous, "Another browser connected.");
        previous.close();
      }
      if ("token" in result) connection.send({ type: "paired", token: result.token });
      connection.send({ type: "ready" });
      const saved = yield* readStored;
      yield* SubscriptionRef.set(state, {
        paired: Option.match(saved, {
          onNone: () => null,
          onSome: ({ browser, pairedAt }) => ({ browser, pairedAt }),
        }),
        connected: { browser: connection.browser },
      });
      const toExtension = Stream.fromQueue(outbound).pipe(
        Stream.runForEach((message) => writer.write(message)),
      );
      const fromExtension = frames.pipe(
        Effect.flatMap((chunks) =>
          Effect.sync(() => {
            for (const chunk of chunks) {
              const message = decodeInbound(chunk);
              if (Option.isSome(message)) dispatch(connection, message.value);
            }
          }),
        ),
        Effect.forever,
      );
      yield* Effect.raceFirst(toExtension, fromExtension).pipe(
        Effect.ignore,
        Effect.ensuring(
          Effect.suspend(() => {
            disconnect(connection, "Your browser disconnected from T3 Code.");
            return SubscriptionRef.update(state, (value) =>
              current === null ? { ...value, connected: null } : value,
            );
          }),
        ),
      );
    },
    Effect.scoped,
    (effect) => Effect.ignore(effect),
  );

  const notConnected = () =>
    new BrowserExtensionError({
      message:
        "Your browser is not connected. Install the T3 Code Browser extension and connect it in T3 Code Settings > Browser.",
    });

  const open = Effect.fn("ExternalBrowser.open")(function* (url: string) {
    const connection = current;
    if (!connection) return yield* notConnected();
    const requestId = NodeCrypto.randomUUID();
    const tab = yield* Effect.tryPromise({
      try: () =>
        new Promise<ExternalTab>((resolve, reject) => {
          const timeout = setTimeout(() => {
            connection.opens.delete(requestId);
            reject(new Error("The browser did not open the tab in time."));
          }, OPEN_TIMEOUT_MS);
          connection.opens.set(requestId, {
            resolve: (value) => {
              clearTimeout(timeout);
              resolve(value as ExternalTab);
            },
            reject: (cause) => {
              clearTimeout(timeout);
              reject(cause);
            },
          });
          connection.send({ type: "open", requestId, url });
        }),
      catch: (cause) =>
        new BrowserExtensionError({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (!connection.tabs.delete(tab.tabId)) return;
        connection.send({ type: "release", tabId: tab.tabId, close: false });
      }),
    );

    const toPlaywright = yield* Queue.unbounded<string>();
    let pageUrl = tab.url;
    let relay: ReturnType<typeof createCdpRelayConnection> | null = null;
    connection.tabs.set(tab.tabId, {
      event: (method, params, sessionId) => {
        if (method === "Page.frameNavigated" && sessionId === undefined) {
          const frame = (params as { frame?: { parentId?: string; url?: string } } | undefined)
            ?.frame;
          if (frame && frame.parentId === undefined && typeof frame.url === "string")
            pageUrl = frame.url;
        }
        relay?.event(method, params, sessionId);
      },
      detached: () => void Queue.shutdownUnsafe(toPlaywright),
    });

    const command = (
      method: string,
      params: Record<string, unknown>,
      sessionId: string | undefined,
      received?: () => void,
    ) => {
      // The extension cannot set download behavior; downloads stay with the user's browser.
      if (method === "Page.setDownloadBehavior") {
        received?.();
        return Promise.resolve({});
      }
      if (current !== connection || !connection.tabs.has(tab.tabId))
        return Promise.reject(new Error("The tab is no longer controlled."));
      const id = ++requestSequence;
      return new Promise<unknown>((resolve, reject) => {
        connection.commands.set(id, { resolve, reject, received });
        connection.send({
          type: "cdp",
          id,
          tabId: tab.tabId,
          ...(sessionId === undefined ? {} : { sessionId }),
          method,
          params,
        });
      });
    };

    const secret = NodeCrypto.randomBytes(24).toString("base64url");
    const server = yield* NodeSocketServer.makeWebSocket({
      host: "127.0.0.1",
      port: 0,
      path: `/${secret}`,
    }).pipe(Effect.orDie);
    let attached = false;
    yield* server
      .run((socket) =>
        Effect.gen(function* () {
          // The relay serves one Playwright connection; a second would see the first's sessions.
          if (attached) return;
          attached = true;
          const writer = yield* socket.writer;
          const reader = yield* socket.reader;
          const done = Promise.withResolvers<void>();
          relay = createCdpRelayConnection(
            {
              send: (method, params, sessionId, _owner, received) =>
                command(method, params, sessionId, received),
              receivesScreencast: () => true,
              ackScreencastFrame: (frameId) =>
                void command("Page.screencastFrameAck", { sessionId: frameId }, undefined).catch(
                  () => undefined,
                ),
              targetId: async () => tab.targetId,
              url: () => pageUrl,
              title: () => tab.title,
              userAgent: () => tab.userAgent,
              setDownloadDirectory: () => {},
              product: connection.browser.name,
            },
            (message) => void Queue.offerUnsafe(toPlaywright, message),
            () => done.resolve(),
          );
          const decoder = new TextDecoder();
          const toBrowser = reader.pull.pipe(
            Effect.flatMap((chunks) =>
              Effect.sync(() => {
                for (const chunk of chunks)
                  relay?.receive(typeof chunk === "string" ? chunk : decoder.decode(chunk));
              }),
            ),
            Effect.forever,
          );
          // A detach shuts the queue down, which closes the socket so Playwright sees the page go.
          const fromBrowser = Stream.fromQueue(toPlaywright).pipe(
            Stream.runForEach((message) => writer.write(message)),
          );
          yield* Effect.raceFirst(
            Effect.raceFirst(toBrowser, fromBrowser),
            Effect.promise(() => done.promise),
          );
        }).pipe(Effect.scoped, Effect.ignore),
      )
      .pipe(Effect.forkScoped);
    const address = server.address;
    if (address._tag !== "InetAddressV4") return yield* Effect.die("Unexpected relay address.");
    return `ws://127.0.0.1:${address.port}/${secret}`;
  });

  return ExternalBrowser.of({
    connectedBrowser: () => current?.browser ?? null,
    state: SubscriptionRef.changes(state),
    createPairingCode: createPairingCode(),
    unpair: unpair(),
    open,
    serve,
  });
});

export const layer = Layer.effect(ExternalBrowser, make);

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const PROXY_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip", "cf-ray"];

/** Only the pinned extension on this machine may connect: no other origin, no proxied request. */
export const acceptsExtensionRequest = (input: {
  readonly remoteAddress: string | undefined;
  readonly headers: Readonly<Record<string, string | undefined>>;
}) =>
  input.remoteAddress !== undefined &&
  LOOPBACK.has(input.remoteAddress) &&
  input.headers["origin"] === BROWSER_EXTENSION_ORIGIN &&
  input.headers["upgrade"]?.toLowerCase() === "websocket" &&
  PROXY_HEADERS.every((name) => input.headers[name] === undefined) &&
  !Object.keys(input.headers).some((name) => name.startsWith("tailscale-"));

const handler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const remoteAddress = NodeHttpServerRequest.toIncomingMessage(request).socket.remoteAddress;
  if (!acceptsExtensionRequest({ remoteAddress, headers: request.headers }))
    return HttpServerResponse.text("Forbidden", { status: 403 });
  const browser = yield* ExternalBrowser;
  const socket = yield* request.upgrade;
  yield* browser.serve(socket);
  return HttpServerResponse.empty();
}).pipe(Effect.orElseSucceed(() => HttpServerResponse.text("Bad Request", { status: 400 })));

export const routeLayer = HttpRouter.add("GET", BROWSER_EXTENSION_ROUTE, handler);
