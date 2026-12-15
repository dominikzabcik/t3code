import * as Schema from "effect/Schema";

import type { BrowserProfileId } from "./browserProfile.ts";

/** The browser profile that drives tabs in the user's own browser through the T3 Code extension. */
export const EXTERNAL_BROWSER_PROFILE_ID: BrowserProfileId = "your-browser";

/** The extension's id, fixed by the public `key` in its manifest; only this origin may connect. */
const BROWSER_EXTENSION_ID = "edcldigaannlmmpifjgkmolhmlemkmko";
export const BROWSER_EXTENSION_ORIGIN = `chrome-extension://${BROWSER_EXTENSION_ID}`;
export const BROWSER_EXTENSION_ROUTE = "/api/browser-extension";

export const BrowserExtensionBrowser = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(64)),
  version: Schema.String.check(Schema.isMaxLength(64)),
});
export type BrowserExtensionBrowser = typeof BrowserExtensionBrowser.Type;

export const BrowserExtensionState = Schema.Struct({
  paired: Schema.NullOr(
    Schema.Struct({ browser: BrowserExtensionBrowser, pairedAt: Schema.String }),
  ),
  connected: Schema.NullOr(Schema.Struct({ browser: BrowserExtensionBrowser })),
});
export type BrowserExtensionState = typeof BrowserExtensionState.Type;

export const BrowserExtensionPairingCode = Schema.Struct({
  /** `<port>-XXXX-XXXX`; the port tells the extension where this server listens. */
  code: Schema.String,
  expiresAt: Schema.String,
});
export type BrowserExtensionPairingCode = typeof BrowserExtensionPairingCode.Type;

export class BrowserExtensionError extends Schema.TaggedError<BrowserExtensionError>()(
  "BrowserExtensionError",
  { message: Schema.String },
) {}

const TabId = Schema.Int;
const SessionId = Schema.optional(Schema.String);

const Nonce = Schema.String.check(Schema.isMaxLength(64));
const Proof = Schema.String.check(Schema.isMaxLength(64));

/**
 * Sent by the extension over the loopback WebSocket. The first message is `pair` or `hello`.
 * After `hello`, the server answers `challenge` and the extension `prove`; each side shows it
 * holds the pairing token without sending it.
 */
export const BrowserExtensionInbound = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("pair"),
    code: Schema.String.check(Schema.isMaxLength(64)),
    browser: BrowserExtensionBrowser,
  }),
  Schema.Struct({
    type: Schema.Literal("hello"),
    nonce: Nonce,
    browser: BrowserExtensionBrowser,
  }),
  Schema.Struct({ type: Schema.Literal("prove"), proof: Proof }),
  Schema.Struct({
    type: Schema.Literal("opened"),
    requestId: Schema.String,
    tab: Schema.Struct({
      tabId: TabId,
      targetId: Schema.String,
      url: Schema.String,
      title: Schema.String,
      userAgent: Schema.String,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("openFailed"),
    requestId: Schema.String,
    message: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("result"),
    id: Schema.Int,
    result: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.Struct({ message: Schema.String })),
  }),
  Schema.Struct({
    type: Schema.Literal("event"),
    tabId: TabId,
    sessionId: SessionId,
    method: Schema.String,
    params: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    type: Schema.Literal("detached"),
    tabId: TabId,
    reason: Schema.String,
  }),
]);
export type BrowserExtensionInbound = typeof BrowserExtensionInbound.Type;

/** Sent by the server to the extension. */
export const BrowserExtensionOutbound = Schema.Union([
  Schema.Struct({ type: Schema.Literal("challenge"), nonce: Nonce, proof: Proof }),
  Schema.Struct({ type: Schema.Literal("paired"), token: Schema.String }),
  Schema.Struct({ type: Schema.Literal("ready") }),
  Schema.Struct({ type: Schema.Literal("rejected"), reason: Schema.String }),
  Schema.Struct({ type: Schema.Literal("open"), requestId: Schema.String, url: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("cdp"),
    id: Schema.Int,
    tabId: TabId,
    sessionId: SessionId,
    method: Schema.String,
    params: Schema.optional(Schema.Unknown),
  }),
  /** Ends control of a tab; `close` also closes it, otherwise it stays open for the user. */
  Schema.Struct({ type: Schema.Literal("release"), tabId: TabId, close: Schema.Boolean }),
]);
export type BrowserExtensionOutbound = typeof BrowserExtensionOutbound.Type;
