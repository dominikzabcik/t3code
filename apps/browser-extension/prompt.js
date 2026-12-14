const params = new URLSearchParams(location.search);
const id = params.get("id");
const origin = params.get("origin") ?? "";

document.getElementById("origin").textContent = origin;
document.title = `T3 Code wants to control ${origin}`;

for (const button of document.querySelectorAll("button[data-decision]")) {
  button.addEventListener("click", () => {
    for (const other of document.querySelectorAll("button")) other.disabled = true;
    chrome.runtime.sendMessage({ type: "decide", id, decision: button.dataset.decision });
  });
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") window.close();
});
