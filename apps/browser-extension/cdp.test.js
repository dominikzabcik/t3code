import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";

import { REFUSED, withoutCookies } from "./cdp.js";

it("refuses commands that read cookies or fetch other sites with them", () => {
  for (const method of [
    "Network.getCookies",
    "Network.getAllCookies",
    "Storage.getCookies",
    "Network.loadNetworkResource",
  ]) {
    NodeAssert.ok(REFUSED.has(method), method);
  }
  NodeAssert.ok(!REFUSED.has("Runtime.evaluate"));
});

it("strips cookie values from network events and keeps the other headers", () => {
  NodeAssert.deepEqual(
    withoutCookies("Network.requestWillBeSentExtraInfo", {
      requestId: "1",
      headers: { Cookie: "sid=secret", accept: "text/html" },
      associatedCookies: [{ cookie: { name: "sid", value: "secret" }, blockedReasons: [] }],
    }),
    { requestId: "1", headers: { accept: "text/html" }, associatedCookies: [] },
  );
  NodeAssert.deepEqual(
    withoutCookies("Network.responseReceivedExtraInfo", {
      requestId: "1",
      statusCode: 302,
      headers: { "Set-Cookie": "sid=secret", location: "https://example.com/" },
      headersText: "HTTP/1.1 302 Found\r\nSet-Cookie: sid=secret\r\n",
      blockedCookies: [{ cookieLine: "sid=secret", blockedReasons: [] }],
    }),
    {
      requestId: "1",
      statusCode: 302,
      headers: { location: "https://example.com/" },
      blockedCookies: [],
    },
  );
  NodeAssert.deepEqual(
    withoutCookies("Network.responseReceived", {
      requestId: "1",
      response: { status: 200, requestHeaders: { Cookie: "sid=secret" }, requestHeadersText: "x" },
    }),
    { requestId: "1", response: { status: 200 } },
  );
  const untouched = { frame: { url: "https://example.com/" } };
  NodeAssert.equal(withoutCookies("Page.frameNavigated", untouched), untouched);
});
