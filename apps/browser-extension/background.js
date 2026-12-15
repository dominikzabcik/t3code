import { REFUSED, withoutCookies } from "./cdp.js";
import { Permissions } from "./permissions.js";

const ROUTE = "/api/browser-extension";
const GROUP_TITLE = "T3 Code";
const RECONNECT_ALARM = "reconnect";
const MAX_RETRY_MS = 30_000;
// Chrome rejects these for extension clients; downloads stay with the user's browser.
const ANSWERED_LOCALLY = new Set(["Page.setDownloadBehavior", "Browser.setDownloadBehavior"]);

const permissions = new Permissions();
// Tab id -> main frame id, which is the tab's target id.
const controlled = new Map();
const emulated = new Set();
const prompts = new Map();
const pendingOpens = new Set();
let socket = null;
// Proof that whoever owns the port is the paired T3 Code, not a process that took it over.
let handshake = null;
let pairCode = null;
let halted = false;
let retryDelay = 1000;
let retryTimer = null;
let keepAlive = null;
let connected = false;

const ready = init();

async function init() {
  const { always = [] } = await chrome.storage.local.get("always");
  permissions.setAlways(always);
  await chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
  await publish();
  await connect();
}

// Connection

async function connect() {
  if (socket) return;
  clearTimeout(retryTimer);
  retryTimer = null;
  const { port, token, error } = await chrome.storage.local.get(["port", "token", "error"]);
  if (!port || (!token && !pairCode) || (error && !pairCode) || halted) return publish();
  const ws = new WebSocket(`ws://127.0.0.1:${port}${ROUTE}`);
  socket = ws;
  handshake = pairCode ? null : { token, nonce: randomNonce(), trusted: false };
  await publish();
  ws.onopen = () => {
    const browser = browserInfo();
    send(
      handshake
        ? { type: "hello", nonce: handshake.nonce, browser }
        : { type: "pair", code: pairCode, browser },
    );
  };
  ws.onmessage = (event) => handle(JSON.parse(event.data)).catch(console.error);
  ws.onclose = () => {
    if (socket !== ws) return;
    dropConnection();
    if (halted) return void publish();
    retryTimer = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
    publish();
  };
}

function dropConnection() {
  const ws = socket;
  socket = null;
  handshake = null;
  connected = false;
  clearTimeout(retryTimer);
  retryTimer = null;
  clearInterval(keepAlive);
  ws?.close();
  for (const tabId of controlled.keys()) releaseTab(tabId, null);
  for (const key of pendingOpens) {
    for (const item of permissions.forget(key)) item.fail("T3 Code disconnected");
    closePrompts((prompt) => prompt.key === key);
  }
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function browserInfo() {
  const brands = navigator.userAgentData?.brands ?? [];
  const brand =
    brands.find(({ brand }) => brand !== "Chromium" && !/not.?a.?brand/i.test(brand)) ??
    brands.find(({ brand }) => brand === "Chromium");
  return {
    name: (brand?.brand ?? "Chromium").slice(0, 64),
    version: (brand?.version ?? "").slice(0, 64),
  };
}

async function handle(message) {
  if (message.type === "challenge") return onChallenge(message);
  if (message.type === "rejected") return onRejected(message.reason);
  if (handshake && !handshake.trusted) return dropUntrusted();
  switch (message.type) {
    case "paired":
      pairCode = null;
      await chrome.storage.local.set({ token: message.token });
      return;
    case "ready":
      retryDelay = 1000;
      connected = true;
      clearInterval(keepAlive);
      // Extension API calls reset the service worker's idle timer while T3 Code is connected.
      keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20_000);
      return publish();
    case "open":
      return openTab(message);
    case "cdp":
      return onCdp(message);
    case "release":
      await releaseTab(message.tabId, null);
      if (message.close) await chrome.tabs.remove(message.tabId).catch(() => {});
      return;
  }
}

async function onChallenge({ nonce, proof }) {
  const current = handshake;
  if (!current || current.trusted) return dropUntrusted();
  const key = await proofKey(current.token);
  const expected = await sign(key, `server|${current.nonce}|${nonce}`);
  if (handshake !== current) return;
  if (expected !== proof) return dropUntrusted();
  current.trusted = true;
  send({ type: "prove", proof: await sign(key, `client|${current.nonce}|${nonce}`) });
}

// Not the paired T3 Code. Close and keep retrying; the real one may come back on this port.
function dropUntrusted() {
  socket?.close();
}

async function proofKey(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(key, text) {
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return base64url(new Uint8Array(bytes));
}

function randomNonce() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function onRejected(reason) {
  halted = true;
  pairCode = null;
  if (/token/i.test(reason)) await chrome.storage.local.remove("token");
  await chrome.storage.local.set({ error: reason });
  dropConnection();
  await publish();
}

async function pair(code) {
  const trimmed = code.trim();
  if (trimmed) {
    const port = Number(trimmed.split("-")[0]);
    if (!/^\d{1,5}-[a-z0-9]+-[a-z0-9]+$/i.test(trimmed) || port < 1 || port > 65_535) {
      throw new Error(
        "That code doesn't look right. Copy it again from T3 Code Settings > Browser.",
      );
    }
    pairCode = trimmed;
    await chrome.storage.local.set({ port });
  } else if (!(await chrome.storage.local.get("token")).token) {
    throw new Error("Paste the connection code from T3 Code Settings > Browser.");
  }
  halted = false;
  retryDelay = 1000;
  await chrome.storage.local.remove("error");
  dropConnection();
  await connect();
}

async function disconnect() {
  halted = true;
  pairCode = null;
  dropConnection();
  await chrome.storage.local.remove(["token", "port", "error"]);
  await publish();
}

async function publish() {
  const { token } = await chrome.storage.local.get("token");
  const status = connected
    ? "connected"
    : socket || retryTimer
      ? "connecting"
      : token
        ? "disconnected"
        : "unpaired";
  await chrome.storage.session.set({ status, controlledTabs: controlled.size });
}

// Tabs

async function openTab({ requestId, url }) {
  const key = `open:${requestId}`;
  const requestedOn = socket;
  pendingOpens.add(key);
  try {
    await approve(key, url);
    const tab = await createTab(url);
    permissions.rekey(key, tab.id);
    const opened = await control(tab, url);
    // The connection that asked dropped while the tab was opening; no server will drive it.
    if (socket !== requestedOn) {
      await releaseTab(tab.id, null);
      await chrome.tabs.remove(tab.id).catch(() => {});
      return;
    }
    send({ type: "opened", requestId, tab: opened });
  } catch (error) {
    send({ type: "openFailed", requestId, message: messageOf(error) });
  } finally {
    pendingOpens.delete(key);
    permissions.forget(key);
  }
}

function approve(key, url) {
  const verdict = requestSite(key, url);
  if (verdict.kind === "block") return Promise.reject(new Error(verdict.reason));
  if (verdict.kind === "allow") return Promise.resolve();
  return new Promise((resolve, reject) => {
    permissions.hold(key, { run: resolve, fail: (reason) => reject(new Error(reason)) });
  });
}

async function createTab(url) {
  const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  if (!window) {
    const created = await chrome.windows.create({ url, focused: false, type: "normal" });
    return created.tabs[0];
  }
  const tab = await chrome.tabs.create({ windowId: window.id, url, active: false });
  await addToGroup(tab).catch(() => {});
  return tab;
}

async function addToGroup(tab) {
  if (!chrome.tabGroups) return;
  const [group] = await chrome.tabGroups.query({ windowId: tab.windowId, title: GROUP_TITLE });
  if (group) return chrome.tabs.group({ groupId: group.id, tabIds: tab.id });
  const groupId = await chrome.tabs.group({
    tabIds: tab.id,
    createProperties: { windowId: tab.windowId },
  });
  await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "grey" });
}

async function control(tab, url) {
  controlled.set(tab.id, null);
  try {
    await chrome.debugger.attach({ tabId: tab.id }, "1.3");
  } catch (error) {
    controlled.delete(tab.id);
    permissions.forget(tab.id);
    await chrome.tabs.remove(tab.id).catch(() => {});
    throw new Error(`Could not attach to the tab: ${messageOf(error)}`, { cause: error });
  }
  await publish();
  const target = (await chrome.debugger.getTargets()).find((t) => t.tabId === tab.id);
  if (controlled.has(tab.id)) controlled.set(tab.id, target?.id ?? null);
  await prepareBackgroundTab(tab.id);
  // A redirect may have landed before the tab was tracked.
  const current = await chrome.tabs.get(tab.id);
  onNavigated(tab.id, current.pendingUrl || current.url);
  return {
    tabId: tab.id,
    targetId: target?.id ?? "",
    url: target?.url || url,
    title: target?.title ?? "",
    userAgent: navigator.userAgent,
  };
}

// A background tab is hidden, so it runs no animation frames and Playwright's actionability
// waits hang. Focus emulation keeps it rendering, as it does for any page Playwright drives.
// It may also have no layout yet, which breaks screenshots and input.
async function prepareBackgroundTab(tabId) {
  await chrome.debugger
    .sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true })
    .catch(() => {});
  const evaluated = await chrome.debugger
    .sendCommand({ tabId }, "Runtime.evaluate", {
      expression: "window.innerWidth",
      returnByValue: true,
    })
    .catch(() => null);
  if (evaluated?.result?.value !== 0) return;
  await chrome.debugger.sendCommand({ tabId }, "Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 0,
    mobile: false,
  });
  emulated.add(tabId);
}

async function releaseTab(tabId, reason) {
  if (!controlled.delete(tabId)) return;
  emulated.delete(tabId);
  for (const item of permissions.forget(tabId)) item.fail(reason ?? "T3 Code released the tab");
  closePrompts((prompt) => prompt.key === tabId);
  await chrome.debugger.detach({ tabId }).catch(() => {});
  if (reason) send({ type: "detached", tabId, reason });
  await publish();
}

async function stopAll() {
  await Promise.all(
    [...controlled.keys()].map((tabId) => releaseTab(tabId, "The user stopped T3 Code")),
  );
}

// CDP

function onCdp(message) {
  const { id, tabId, method, params } = message;
  const reply = (body) => send({ type: "result", id, ...body });
  const item = {
    run: () => forward(message),
    fail: (reason) => reply({ error: { message: reason } }),
  };
  if (!controlled.has(tabId)) return item.fail(`Tab ${tabId} is not controlled by T3 Code`);
  if (ANSWERED_LOCALLY.has(method)) return reply({ result: {} });
  if (REFUSED.has(method)) {
    return item.fail(`T3 Code doesn't let agents use ${method} in your browser`);
  }
  if (permissions.hold(tabId, item)) return;
  if (method === "Page.navigate") {
    const verdict = requestSite(tabId, String(params?.url ?? ""));
    if (verdict.kind === "block") return item.fail(verdict.reason);
    if (verdict.kind === "prompt") return void permissions.hold(tabId, item);
  }
  return item.run();
}

async function forward({ id, tabId, sessionId, method, params }) {
  const debuggee = sessionId ? { tabId, sessionId } : { tabId };
  try {
    const result = await chrome.debugger.sendCommand(debuggee, method, params);
    send({ type: "result", id, result: result ?? {} });
  } catch (error) {
    send({ type: "result", id, error: { message: messageOf(error) } });
  }
}

function onNavigated(tabId, url) {
  if (!controlled.has(tabId) || !url) return;
  const verdict = requestSite(tabId, url);
  if (verdict.kind === "block") releaseTab(tabId, verdict.reason);
}

// After the user takes a site off the always list, its tabs ask again before the next command.
async function recheckControlledTabs() {
  for (const tabId of controlled.keys()) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab) onNavigated(tabId, tab.pendingUrl || tab.url);
  }
}

// The main frame's document request: every redirect hop, before the response or any cookie event.
function isTopLevelRequest(source, method, params) {
  return (
    method === "Network.requestWillBeSent" &&
    !source.sessionId &&
    params?.type === "Document" &&
    params.frameId === controlled.get(source.tabId)
  );
}

// Prompts

function requestSite(key, url) {
  const verdict = permissions.check(key, url);
  if (verdict.kind === "prompt" && verdict.isNew) showPrompt(key, verdict.origin);
  return verdict;
}

async function showPrompt(key, origin) {
  closePrompts((prompt) => prompt.key === key);
  const id = crypto.randomUUID();
  const prompt = { key, origin, windowId: null };
  prompts.set(id, prompt);
  const url = chrome.runtime.getURL(`prompt.html?${new URLSearchParams({ id, origin })}`);
  const window = await chrome.windows.create({
    url,
    type: "popup",
    width: 420,
    height: 260,
    focused: true,
  });
  if (prompts.get(id) === prompt) prompt.windowId = window.id;
  else await chrome.windows.remove(window.id).catch(() => {});
}

function closePrompts(predicate) {
  for (const [id, prompt] of prompts) {
    if (!predicate(prompt)) continue;
    prompts.delete(id);
    if (prompt.windowId !== null) chrome.windows.remove(prompt.windowId).catch(() => {});
  }
}

async function decide(id, decision) {
  const prompt = prompts.get(id);
  if (!prompt) return;
  closePrompts((other) => other === prompt);
  const outcomes = permissions.decide(prompt.key, prompt.origin, decision);
  if (decision === "always") await chrome.storage.local.set({ always: permissions.always });
  for (const outcome of outcomes) settle(outcome);
}

function settle({ key, origin, allowed, queue }) {
  closePrompts((prompt) => prompt.key === key && prompt.origin === origin);
  if (allowed) return queue.forEach((item) => item.run());
  const reason = `The user denied ${origin}`;
  queue.forEach((item) => item.fail(reason));
  if (typeof key === "number") releaseTab(key, reason);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

// Listeners stay at the top level so Chrome can wake the worker for them.

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!controlled.has(source.tabId)) return;
  if (method === "Page.frameNavigated" && !source.sessionId && !params?.frame?.parentId) {
    onNavigated(source.tabId, params.frame.url);
  }
  if (isTopLevelRequest(source, method, params)) onNavigated(source.tabId, params.request.url);
  const event = {
    type: "event",
    tabId: source.tabId,
    sessionId: source.sessionId,
    method,
    params: withoutCookies(method, params),
  };
  // A page on a site the user has not approved yet stays unseen until they answer.
  const held = { run: () => send(event), fail: () => {} };
  if (!permissions.hold(source.tabId, held)) send(event);
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined) return;
  const message =
    reason === "canceled_by_user"
      ? "The user stopped debugging this tab"
      : `The debugger detached (${reason})`;
  releaseTab(source.tabId, message);
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url) onNavigated(tabId, change.url);
});

chrome.tabs.onRemoved.addListener((tabId) => releaseTab(tabId, "The tab was closed"));

chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (!emulated.delete(tabId)) return;
  chrome.debugger.sendCommand({ tabId }, "Emulation.clearDeviceMetricsOverride").catch(() => {});
});

chrome.windows.onRemoved.addListener((windowId) => {
  const entry = [...prompts].find(([, prompt]) => prompt.windowId === windowId);
  if (entry) decide(entry[0], "deny");
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.always) return;
  permissions.setAlways(changes.always.newValue ?? []);
  recheckControlledTabs();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== RECONNECT_ALARM) return;
  await ready;
  if (!socket && !retryTimer) await connect();
});

const UI_ACTIONS = {
  connect: (message) => pair(message.code ?? ""),
  disconnect,
  stopAll,
  decide: (message) => decide(message.id, message.decision),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = UI_ACTIONS[message?.type];
  if (sender.id !== chrome.runtime.id || !action) return false;
  ready
    .then(() => action(message))
    .then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ error: messageOf(error) }),
    );
  return true;
});
