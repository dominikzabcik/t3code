import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";

import { Permissions, siteOf } from "./permissions.js";

it("blocks browser-internal and local schemes without a prompt", () => {
  const permissions = new Permissions();
  for (const url of [
    "chrome://settings",
    "chrome-extension://abc/page.html",
    "devtools://devtools/bundled/inspector.html",
    "file:///etc/passwd",
    "view-source:https://example.com",
    "javascript:alert(1)",
    "edge://flags",
    "dia://extensions",
    "arc://extensions",
    "brave://settings",
    "data:text/html,hi",
    "about:srcdoc",
    "ftp://example.com",
    "not a url",
  ]) {
    NodeAssert.equal(permissions.check(1, url).kind, "block", url);
  }
  NodeAssert.equal(permissions.hold(1, "x"), false);
});

it("about:blank needs no approval; http origins do", () => {
  NodeAssert.deepEqual(siteOf("about:blank"), { free: true });
  NodeAssert.deepEqual(siteOf("https://example.com/a?b"), { origin: "https://example.com" });
  NodeAssert.deepEqual(new Permissions().check(1, "about:blank"), { kind: "allow" });
});

it("always-allowed origins pass for every tab", () => {
  const permissions = new Permissions(["https://example.com"]);
  NodeAssert.equal(permissions.check(1, "https://example.com/x").kind, "allow");
  NodeAssert.equal(permissions.check(2, "https://example.com/y").kind, "allow");
  NodeAssert.equal(permissions.check(2, "https://other.com").kind, "prompt");
});

it("holds commands while prompting and releases them in order on allow once", () => {
  const permissions = new Permissions();
  NodeAssert.equal(permissions.hold(1, "before"), false);
  NodeAssert.deepEqual(permissions.check(1, "https://example.com"), {
    kind: "prompt",
    origin: "https://example.com",
    isNew: true,
  });
  NodeAssert.equal(permissions.check(1, "https://example.com/again").isNew, false);
  NodeAssert.equal(permissions.hold(1, "a"), true);
  NodeAssert.equal(permissions.hold(1, "b"), true);

  NodeAssert.deepEqual(permissions.decide(1, "https://example.com", "once"), [
    { key: 1, origin: "https://example.com", allowed: true, queue: ["a", "b"] },
  ]);
  NodeAssert.equal(permissions.hold(1, "c"), false);
  NodeAssert.equal(permissions.check(1, "https://example.com/next").kind, "allow");
  NodeAssert.equal(permissions.check(2, "https://example.com").kind, "prompt");
  NodeAssert.deepEqual(permissions.always, []);
});

it("deny fails the queue and asks again next time", () => {
  const permissions = new Permissions();
  permissions.check(1, "https://example.com");
  permissions.hold(1, "a");
  NodeAssert.deepEqual(permissions.decide(1, "https://example.com", "deny"), [
    { key: 1, origin: "https://example.com", allowed: false, queue: ["a"] },
  ]);
  NodeAssert.equal(permissions.check(1, "https://example.com").kind, "prompt");
});

it("always persists the origin and settles every gate waiting on it", () => {
  const permissions = new Permissions();
  permissions.check(1, "https://example.com");
  permissions.check(2, "https://example.com/other");
  permissions.check(3, "https://elsewhere.com");
  const outcomes = permissions.decide(2, "https://example.com", "always");
  NodeAssert.deepEqual(
    outcomes.map(({ key, allowed }) => [key, allowed]),
    [
      [1, true],
      [2, true],
    ],
  );
  NodeAssert.deepEqual(permissions.always, ["https://example.com"]);
  NodeAssert.equal(permissions.hold(3, "x"), true);
});

it("a navigation to another origin replaces the pending prompt", () => {
  const permissions = new Permissions();
  permissions.check(1, "https://a.com");
  permissions.hold(1, "a");
  NodeAssert.deepEqual(permissions.check(1, "https://b.com"), {
    kind: "prompt",
    origin: "https://b.com",
    isNew: true,
  });
  NodeAssert.deepEqual(permissions.decide(1, "https://a.com", "once"), []);
  NodeAssert.deepEqual(permissions.decide(1, "https://b.com", "once")[0].queue, ["a"]);
  NodeAssert.equal(permissions.check(1, "https://a.com").kind, "prompt");
});

it("rekey moves a one-time grant from an open request to its tab", () => {
  const permissions = new Permissions();
  permissions.check("open:r1", "https://example.com");
  permissions.decide("open:r1", "https://example.com", "once");
  permissions.rekey("open:r1", 7);
  NodeAssert.equal(permissions.check(7, "https://example.com").kind, "allow");
  NodeAssert.equal(permissions.check("open:r1", "https://example.com").kind, "prompt");
});

it("forget drops grants and returns held commands", () => {
  const permissions = new Permissions();
  permissions.check(1, "https://a.com");
  permissions.decide(1, "https://a.com", "once");
  permissions.check(1, "https://b.com");
  permissions.hold(1, "x");
  NodeAssert.deepEqual(permissions.forget(1), ["x"]);
  NodeAssert.equal(permissions.hold(1, "y"), false);
  NodeAssert.equal(permissions.check(1, "https://a.com").kind, "prompt");
});

it("setAlways replaces the approved list", () => {
  const permissions = new Permissions(["https://a.com"]);
  permissions.setAlways(["https://b.com"]);
  NodeAssert.equal(permissions.check(1, "https://a.com").kind, "prompt");
  NodeAssert.equal(permissions.check(2, "https://b.com").kind, "allow");
});
