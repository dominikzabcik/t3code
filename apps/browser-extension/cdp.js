// Cookie values stay in the browser, and nothing reaches past the per-site permission.
export const REFUSED = new Set([
  "Network.getCookies",
  "Network.getAllCookies",
  "Network.clearBrowserCookies",
  "Network.clearBrowserCache",
  "Network.setCookie",
  "Network.setCookies",
  "Network.deleteCookies",
  "Storage.getCookies",
  "Storage.setCookies",
  "Storage.clearCookies",
  "Storage.clearDataForOrigin",
  "Storage.clearDataForStorageKey",
  "Target.createTarget",
  // Fetches any URL with the user's cookies and hands back the body.
  "Network.loadNetworkResource",
]);

export function withoutCookies(method, params) {
  if (method === "Network.requestWillBeSentExtraInfo") {
    return { ...params, headers: dropHeaders(params.headers, "cookie"), associatedCookies: [] };
  }
  if (method === "Network.responseReceivedExtraInfo") {
    const { headersText: _, ...rest } = params;
    return { ...rest, headers: dropHeaders(params.headers, "set-cookie"), blockedCookies: [] };
  }
  if (method === "Network.responseReceived" && params?.response) {
    const { requestHeaders: _, requestHeadersText: __, ...response } = params.response;
    return { ...params, response };
  }
  return params;
}

function dropHeaders(headers, name) {
  return Object.fromEntries(
    Object.entries(headers ?? {}).filter(([key]) => key.toLowerCase() !== name),
  );
}
