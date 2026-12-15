const $ = (id) => document.getElementById(id);
let actionError = "";

async function render() {
  const [local, session] = await Promise.all([
    chrome.storage.local.get(["port", "token", "error", "always"]),
    chrome.storage.session.get(["status", "controlledTabs"]),
  ]);
  const status = session.status ?? (local.token ? "disconnected" : "unpaired");
  const tabs = session.controlledTabs ?? 0;

  $("status").dataset.state = status;
  $("status").textContent = statusText(status, local.port);
  $("tabs").hidden = tabs === 0;
  $("tabs").textContent = tabs === 1 ? "Controlling 1 tab" : `Controlling ${tabs} tabs`;
  $("pairing").hidden = status === "connected";
  $("stop-all").disabled = tabs === 0;
  $("disconnect").disabled = !local.token && !local.port;

  const error = actionError || local.error || "";
  $("error-section").hidden = !error;
  $("error").textContent = error;

  renderSites(local.always ?? []);
}

function statusText(status, port) {
  if (status === "connected") return `Connected to T3 Code on port ${port}`;
  if (status === "connecting") return `Connecting to T3 Code on port ${port}…`;
  if (status === "disconnected") return "Not connected";
  return "Not paired";
}

function renderSites(origins) {
  $("no-sites").hidden = origins.length > 0;
  $("sites").replaceChildren(
    ...origins.map((origin) => {
      const item = document.createElement("li");
      item.className = "row";
      const label = document.createElement("span");
      label.textContent = origin;
      label.title = origin;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.addEventListener("click", () =>
        chrome.storage.local.set({ always: origins.filter((other) => other !== origin) }),
      );
      item.append(label, remove);
      return item;
    }),
  );
}

async function run(type, extra = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...extra });
  actionError = response?.error ?? "";
  await render();
  return !response?.error;
}

$("connect").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (await run("connect", { code: $("code").value })) $("code").value = "";
});
$("stop-all").addEventListener("click", () => run("stopAll"));
$("disconnect").addEventListener("click", () => run("disconnect"));

chrome.storage.onChanged.addListener(() => render());
render();
