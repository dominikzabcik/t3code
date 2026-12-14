// oxlint-disable effecttsgo/node-builtin-import -- the test signs the handshake like the extension does.
import * as PlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import { BROWSER_EXTENSION_ORIGIN, type BrowserExtensionState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "node:crypto";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ExternalBrowser from "./ExternalBrowser.ts";

const PORT = 3773;
const dia = { name: "Dia", version: "1.61" };
const TOKEN_REJECTED = "The pairing token is invalid. Pair again from T3 Code Settings > Browser.";

/** What a holder of `token` signs in the handshake, computed the way the extension does. */
const proofOf = (token: string, text: string) =>
  NodeCrypto.createHmac("sha256", NodeCrypto.createHash("sha256").update(token).digest())
    .update(text)
    .digest("base64url");

const layer = ExternalBrowser.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(
    Layer.effect(
      ServerConfig.ServerConfig,
      Effect.gen(function* () {
        return { ...(yield* ServerConfig.ServerConfig), port: PORT };
      }),
    ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-external-" }))),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, PlatformCrypto.layer)),
);

/** A WebSocket peer that hands its messages out in order. */
const connect = (url: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const socket = new NodeWS.WebSocket(url);
      const inbox: Array<unknown> = [];
      const waiters: Array<(message: unknown) => void> = [];
      const closed = Promise.withResolvers<void>();
      socket.on("message", (data) => {
        const message: unknown = JSON.parse(String(data));
        const waiter = waiters.shift();
        if (waiter) waiter(message);
        else inbox.push(message);
      });
      socket.on("close", () => closed.resolve());
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      return {
        send: (message: unknown) => socket.send(JSON.stringify(message)),
        next: () =>
          Effect.promise<any>(() =>
            inbox.length > 0
              ? Promise.resolve(inbox.shift())
              : new Promise((resolve) => waiters.push(resolve)),
          ),
        closed: Effect.promise(() => closed.promise),
        close: () => socket.terminate(),
      };
    }),
    (peer) => Effect.sync(peer.close),
  );

const setup = Effect.gen(function* () {
  const browser = yield* ExternalBrowser.ExternalBrowser;
  const server = yield* NodeSocketServer.makeWebSocket({ host: "127.0.0.1", port: 0 });
  yield* server.run((socket) => browser.serve(socket)).pipe(Effect.forkScoped);
  const address = server.address;
  if (address._tag !== "InetAddressV4") throw new Error("Expected a TCP address.");
  const extension = () => connect(`ws://127.0.0.1:${address.port}`);
  const latestState = Effect.gen(function* () {
    const state = yield* browser.state.pipe(Stream.take(1), Stream.runCollect);
    return state[0] as BrowserExtensionState;
  });
  const pair = Effect.gen(function* () {
    const { code } = yield* browser.createPairingCode;
    const peer = yield* extension();
    peer.send({ type: "pair", code: code.toLowerCase(), browser: dia });
    const paired = yield* peer.next();
    expect(yield* peer.next()).toEqual({ type: "ready" });
    return { peer, token: paired.token as string };
  });
  /** Starts a reconnect; `prove` answers the server's challenge as a holder of `token`. */
  const hello = (token: string) =>
    Effect.gen(function* () {
      const peer = yield* extension();
      const nonce = NodeCrypto.randomBytes(32).toString("base64url");
      peer.send({ type: "hello", nonce, browser: dia });
      const challenge = yield* peer.next();
      expect(challenge.type).toBe("challenge");
      return {
        peer,
        serverProved: challenge.proof === proofOf(token, `server|${nonce}|${challenge.nonce}`),
        prove: () =>
          peer.send({ type: "prove", proof: proofOf(token, `client|${nonce}|${challenge.nonce}`) }),
      };
    });
  return { browser, extension, hello, latestState, pair };
});

it.effect("pairs with a code once, then reconnects with the token", () =>
  Effect.gen(function* () {
    const { browser, hello, latestState, pair } = yield* setup;
    const { code } = yield* browser.createPairingCode;
    expect(code).toMatch(/^3773-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const { peer: first, token } = yield* pair;
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(browser.connectedBrowser()).toEqual(dia);
    expect(yield* latestState).toMatchObject({
      paired: { browser: dia },
      connected: { browser: dia },
    });

    // The token, not the used code, is what lets the browser back in; the newest connection wins.
    // The server proves it holds the pairing first, so a process squatting the port learns nothing.
    const second = yield* hello(token);
    expect(second.serverProved).toBe(true);
    second.prove();
    expect(yield* second.peer.next()).toEqual({ type: "ready" });
    yield* first.closed;

    const stranger = yield* hello("forged");
    expect(stranger.serverProved).toBe(false);
    stranger.prove();
    expect(yield* stranger.peer.next()).toEqual({ type: "rejected", reason: TOKEN_REJECTED });
    expect(browser.connectedBrowser()).toEqual(dia);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a pairing code stops working after five wrong tries or five minutes", () =>
  Effect.gen(function* () {
    const { browser, extension } = yield* setup;
    const attempt = (code: string) =>
      Effect.gen(function* () {
        const peer = yield* extension();
        peer.send({ type: "pair", code, browser: dia });
        return (yield* peer.next()).reason as string | undefined;
      });

    const guessed = yield* browser.createPairingCode;
    for (let index = 0; index < 5; index++)
      expect(yield* attempt(`${PORT}-AAAA-AAAA`)).toBe("The connection code is wrong.");
    expect(yield* attempt(guessed.code)).toBe(
      "The connection code expired. Create a new one in T3 Code.",
    );

    const late = yield* browser.createPairingCode;
    yield* TestClock.adjust("5 minutes");
    yield* TestClock.adjust("1 second");
    expect(yield* attempt(late.code)).toBe(
      "The connection code expired. Create a new one in T3 Code.",
    );
    expect(browser.connectedBrowser()).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("unpairing disconnects the browser and forgets its token", () =>
  Effect.gen(function* () {
    const { browser, extension, hello, latestState, pair } = yield* setup;
    const { peer, token } = yield* pair;
    const reconnecting = yield* hello(token);

    yield* browser.unpair;
    expect((yield* peer.next()).type).toBe("rejected");
    yield* peer.closed;
    // A handshake that read the pairing before Unpair can't finish after it.
    reconnecting.prove();
    expect((yield* reconnecting.peer.next()).type).toBe("rejected");
    expect(browser.connectedBrowser()).toBeNull();
    expect(yield* latestState).toEqual({ paired: null, connected: null });

    const again = yield* extension();
    again.send({ type: "hello", nonce: "n", browser: dia });
    expect(yield* again.next()).toEqual({ type: "rejected", reason: TOKEN_REJECTED });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("relays a tab between Playwright and the extension, and hands it back", () =>
  Effect.gen(function* () {
    const { browser, pair } = yield* setup;
    yield* Effect.flip(browser.open("https://example.com/")).pipe(
      Effect.map((error) => expect(error.message).toContain("Your browser is not connected.")),
      Effect.scoped,
    );
    const { peer } = yield* pair;

    const tabScope = yield* Scope.make();
    const opening = yield* browser
      .open("https://example.com/")
      .pipe(Scope.provide(tabScope), Effect.forkScoped);
    const open = yield* peer.next();
    expect(open).toMatchObject({ type: "open", url: "https://example.com/" });
    peer.send({
      type: "opened",
      requestId: open.requestId,
      tab: {
        tabId: 7,
        targetId: "target-7",
        url: "https://example.com/",
        title: "Example",
        userAgent: "Dia/1.61",
      },
    });
    const endpoint = yield* Fiber.join(opening);
    expect(endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/[\w-]+$/);

    const playwright = yield* connect(endpoint);
    playwright.send({ id: 1, method: "Browser.getVersion" });
    expect(yield* playwright.next()).toMatchObject({ id: 1, result: { product: "Dia" } });
    playwright.send({ id: 2, method: "Target.setAutoAttach", params: { autoAttach: true } });
    expect(yield* playwright.next()).toEqual({ id: 2, result: {} });
    const attached = yield* playwright.next();
    expect(attached).toMatchObject({
      method: "Target.attachedToTarget",
      params: { targetInfo: { targetId: "target-7", url: "https://example.com/" } },
    });

    const sessionId = attached.params.sessionId as string;
    playwright.send({
      id: 3,
      sessionId,
      method: "Runtime.evaluate",
      params: { expression: "1 + 1" },
    });
    const command = yield* peer.next();
    expect(command).toMatchObject({
      type: "cdp",
      tabId: 7,
      method: "Runtime.evaluate",
      params: { expression: "1 + 1" },
    });
    expect(command.sessionId).toBeUndefined();
    peer.send({ type: "result", id: command.id, result: { result: { value: 2 } } });
    expect(yield* playwright.next()).toEqual({
      id: 3,
      sessionId,
      result: { result: { value: 2 } },
    });

    // Downloads stay with the user's browser, which chrome.debugger cannot change.
    playwright.send({ id: 4, sessionId, method: "Page.setDownloadBehavior", params: {} });
    expect(yield* playwright.next()).toEqual({ id: 4, sessionId, result: {} });

    peer.send({ type: "event", tabId: 7, method: "Page.loadEventFired", params: {} });
    expect(yield* playwright.next()).toEqual({
      method: "Page.loadEventFired",
      params: {},
      sessionId,
    });

    yield* Scope.close(tabScope, Exit.void);
    expect(yield* peer.next()).toEqual({ type: "release", tabId: 7, close: false });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a tab the user takes back ends the Playwright connection", () =>
  Effect.gen(function* () {
    const { browser, pair } = yield* setup;
    const { peer } = yield* pair;
    const opening = yield* browser.open("https://example.com/").pipe(Effect.forkScoped);
    const open = yield* peer.next();
    peer.send({
      type: "opened",
      requestId: open.requestId,
      tab: { tabId: 3, targetId: "t", url: "https://example.com/", title: "", userAgent: "" },
    });
    const playwright = yield* connect(yield* Fiber.join(opening));
    playwright.send({ id: 1, method: "Browser.getVersion" });
    yield* playwright.next();

    peer.send({ type: "detached", tabId: 3, reason: "The user stopped sharing this tab." });
    yield* playwright.closed;
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a failed open reports the browser's reason, and a late tab is closed", () =>
  Effect.gen(function* () {
    const { browser, pair } = yield* setup;
    const { peer } = yield* pair;
    const opening = yield* browser
      .open("https://bank.example/")
      .pipe(Effect.flip, Effect.scoped, Effect.forkScoped);
    const open = yield* peer.next();
    peer.send({ type: "openFailed", requestId: open.requestId, message: "The user denied it." });
    expect((yield* Fiber.join(opening)).message).toBe("The user denied it.");

    const tab = { tabId: 9, targetId: "t", url: "https://bank.example/", title: "", userAgent: "" };
    peer.send({ type: "opened", requestId: open.requestId, tab });
    expect(yield* peer.next()).toEqual({ type: "release", tabId: 9, close: true });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.each([
  { case: "the extension on this machine", accepted: true },
  { case: "another machine", remoteAddress: "100.64.0.2", accepted: false },
  { case: "IPv6 loopback", remoteAddress: "::1", accepted: true },
  { case: "a web page", origin: "https://evil.example", accepted: false },
  { case: "another extension", origin: "chrome-extension://abc", accepted: false },
  { case: "a proxy", headers: { "x-forwarded-for": "1.2.3.4" }, accepted: false },
  { case: "a Cloudflare tunnel", headers: { "cf-ray": "8a1b2c3d4e5f-PRG" }, accepted: false },
  { case: "Tailscale Serve", headers: { "tailscale-user-login": "a@b" }, accepted: false },
  { case: "a plain request", headers: { upgrade: undefined }, accepted: false },
])("accepts an extension socket only from $case", (row) => {
  expect(
    ExternalBrowser.acceptsExtensionRequest({
      remoteAddress: row.remoteAddress ?? "127.0.0.1",
      headers: {
        origin: row.origin ?? BROWSER_EXTENSION_ORIGIN,
        upgrade: "websocket",
        ...row.headers,
      },
    }),
  ).toBe(row.accepted);
});
