# T3 Code Browser

A Chromium extension that lets agents in T3 Code use tabs in your own browser (Chrome, Dia, Arc, Brave), where you are already signed in. You approve every site before an agent can control it.

## Install

1. Open `chrome://extensions` (in Dia, `dia://extensions`; Arc and Brave use their own `://extensions` page).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick the `apps/browser-extension` folder.

## Pair with T3 Code

1. In T3 Code, open **Settings > Browser > Your browser** and click **Connect browser**.
2. Click the T3 Code Browser icon in the toolbar, paste the code, and click **Connect**.

The extension reconnects on its own while T3 Code runs. **Disconnect** in the popup forgets the pairing.

## What you approve

- When an agent opens or navigates to a site, a window asks: **Allow once** (this tab only), **Always allow**, or **Deny**. Closing the window denies.
- Agent tabs open in the background, in a "T3 Code" tab group. Chrome shows its "started debugging this browser" bar while a tab is controlled.
- Browser pages (`chrome://`, `dia://`, extensions, `file://` and similar) are never controlled.
- The popup lists always-allowed sites, each with **Remove**. Agent tabs on a removed site ask again before their next step. **Stop all** ends control of every tab at once; so does canceling the debugging bar.
- Cookie values never leave the browser. Cookie commands are refused, and cookies are stripped from the network data T3 Code sees.

## Development

No build step. Run the tests with:

```sh
vp test run apps/browser-extension
```

Regenerate the icons with `node apps/browser-extension/scripts/make-icons.js`.
