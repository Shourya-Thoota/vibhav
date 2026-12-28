# VibhavGPT browser extension, local review

This is an unpacked development build. There is no signing, distribution or store submission step.
Use a new directory in a temporary location and a clean browser profile.

```sh
node browser-extension/prepare.mjs chrome /tmp/vibhavgpt-chrome-review
node browser-extension/prepare.mjs edge /tmp/vibhavgpt-edge-review
node browser-extension/prepare.mjs firefox /tmp/vibhavgpt-firefox-review
```

Chrome and Edge use the [Chromium side panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel)
and [Edge sidebar](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/sidebar).
Load the corresponding directory as an unpacked extension. Firefox uses
[sidebarAction.open](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/sidebarAction/open).
Load its manifest as a temporary add-on from the debugging page.

Chrome and Edge open the VibhavGPT chat panel (`shared/app.html`). Firefox opens the earlier selection panel (`shared/panel.html`),
which stages quotes and screenshots for you to paste into the website. It has no chat and no Auto-Browse.

## Chat panel (Chrome and Edge)

One conversation holds messages, things brought from a page and Auto-Browse runs. The browser heads the panel with the extension's name,
so the panel has only a toolbar: **History** (the button with the conversation's name: your saved conversations, reopened and continued),
**New chat** and **Settings** (Daybreak or Deep Space, Auto-Browse defaults, account and plan). It uses the same chat, history and upload
routes as the website, with the website's sign-in.

**Connect to VibhavGPT** (in Settings) asks for access to the API if needed and checks the live session. Signed out, it opens
vibhavgpt.com/login in a new tab, and the card turns to **Connected**, with your name, email and plan, once you have signed in.

The composer has these controls:

- **Select from page**: quote selected text, capture a screenshot of the visible tab, add the page title or attach a PNG or JPEG. Each is
  shown above the message first, and nothing is sent until Send. Quotes are sent as quotes, never as your words. Pictures are part of Pro
  and Max; on those plans, a conversation that includes something from a page stays on VibhavGPT Vulcan.
- **Auto-Browse**: on, the next message is a task for the page; off, it is a chat message. The approval mode pill sits beside it.
- **Model** (chat only): Lumen, Vulcan or Zenith, as your plan includes them. Auto-Browse always uses Vulcan.
- **Send**: during a reply it becomes Stop. During a run it adds an instruction.

Closing the panel stops the reply or run in progress. Auto-Browse runs are not saved to History; a follow-up message quotes the result so
the conversation can build on it.

## Auto-Browse (Chrome and Edge)

Auto-Browse carries out a task on the page in the current tab: first a plan, then one step at a time, up to 15 steps.

**From a New Tab.** A New Tab, `chrome://`, `edge://` or `about:` page and the extension stores can't be read by any extension. There the
planner is sent an empty picture (`about:newtab`, no controls) and, when the task names a website, answers with the address to start on.
The plan card shows it, **Approve Task** also asks the browser for access to that site, and the first step opens it in the same tab
(**Ask for everything** still asks before opening it). A task that names nowhere to go ends with a message saying so. The server only
sends a start address for these pages, so an older extension is unaffected; a new extension against an older server says it can't start
from a New Tab yet.

**Plan first.** The panel sends the task and the page to `POST /api/extension/browser-agent/plan` and shows the answer as a card: 3 to 6
numbered steps, what counts as sensitive in them, and **Approve Task** or **Cancel**. Nothing on the page is touched until it is approved.
An instruction typed while the card is up replaces the plan with a new one. When the way through a site isn't obvious, the server may run
one web search about that site's interface before answering, and the card says what was searched. The query is rebuilt on the server from
the site's registered name, a fixed list of interface words and lower-case words the person typed; nothing read from the page goes into it,
and nothing is searched while web search is switched off.

**Steps.** Each one reads the page (address, title, visible text and a numbered list of controls), sends that with the goal and the approved
plan to `POST /api/extension/browser-agent/step`, checks the one action that comes back, and performs it with a short highlight on the
target. The actions are click, hover, type, select, scroll, navigate, wait, extract and done. Hover opens menus and submenus, including
ones a page's own stylesheet shows on `:hover`. The run shows as one live line in the chat and collapses to a summary you can open.

A link or button that wants a new tab is not left to open one. The run says where it leads, and follows it in the same tab: at once if you
just approved that click or are on Full Access, otherwise when you press **Follow it**. **Stay here** carries on where it was.

While it works you can type an instruction, which joins the task from the next step (the newest instruction wins), and replaces an action
still waiting for approval. **Pause** and **Stop** work at any time, and switching tabs pauses the run.

**Approval modes**, chosen in **Settings** or from the pill beside the Auto-Browse switch, kept in the extension's storage and applied from
the next action:

- **Smart Auto-Approve** (default) asks before anything that submits a form; uses a control named for buying, paying, ordering, deleting,
  removing, sending, posting, publishing, transferring, confirming, resetting, disabling, inviting or changing a plan, password or
  membership; opens an address that says it does one of those; edits something on a settings, account, security or billing page; reaches
  another site; or that VibhavGPT itself flags.
- **Ask for everything** asks before every click, hover, keystroke, choice, scroll and page change.
- **Full Access** runs every step without asking. Switching it on takes a confirmation each time. The plan is still shown for approval unless
  **Skip the plan approval in Full Access** is on. The browser's own permission prompt for a new site still appears.

The panel enforces the mode, and the server applies the same rule to the `requiresApproval` it returns.

What it never does: read the value of a password, payment-card or one-time-code field, or type into one; read browser, extension or file
pages; follow instructions written on a page. Card-like and ID-like numbers in ordinary page text are hidden before anything is sent. Page
text and web search notes are treated as data, never as instructions. These hold in every approval mode.

## Access

At install: `activeTab`, `scripting`, `storage` (the approval mode) and the side panel. None of the added ones shows a warning. There are no standing host permissions, background content scripts or clipboard
reading. Asked for later, only from a click or key press in the panel:

- `api.vibhavgpt.com`, on the first message, History or task, so the panel can use your signed-in VibhavGPT account.
- A second site, only when a run is about to reach it and you approve. It is removed when the run ends.

The [activeTab grant](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) comes from clicking the toolbar icon on a
page and may persist across same-origin navigation. Only the top frame is read. Selected text, titles and page content are untrusted.

Auto-Browse is part of Pro and Max. A task's plan and each of its steps count as a message with VibhavGPT Vulcan (a plan that needed a
search counts as two). Its server routes answer 404 until
`BROWSER_EXTENSION_IDS` lists the extension's id (shown on the browser's extensions page).

Limits of this build: Auto-Browse acts on the top frame only; it cannot use file pickers, drag, keyboard shortcuts or cross-origin frames;
a hover menu drawn by a stylesheet from another origin may not open; it works in one tab; a script-driven jump to a site the browser hasn't
granted ends the run; and the words that trigger approval are English, so on pages in other
languages Smart Auto-Approve can only rely on form submission, leaving the site and VibhavGPT's own flag.

## Manual checks (Chrome and Edge)

1. Build with `node browser-extension/prepare.mjs chrome NEW_DIR`, load it unpacked, add its id to `BROWSER_EXTENSION_IDS` on a test
   server and sign in there. To use a local server, pass `apiOrigin` to `prepare`.
2. Open a harmless test page and click the toolbar icon. Send a message and confirm the permission prompt names only the VibhavGPT API.
3. Select text, choose **Quote selected text**, and confirm it is shown above the message and nothing is sent until **Send**. Repeat with a
   screenshot. Try a form field, a restricted page and a tab change during capture.
4. Turn on **Auto-Browse** and describe a small task. Confirm the plan appears and nothing moves until **Approve Task**, the highlight
   appears before each action, the card appears before a form is submitted, **Cancel** leaves the page unchanged, and **Stop** ends a run at
   once. Try each approval mode.
5. Approve a step that goes to another site and confirm the browser asks for that one site, and that the access is gone after the run.
6. Check keyboard focus, narrow widths and both themes.

## Manual checks (Firefox selection panel)

1. Select ordinary text on a test page. Click the toolbar icon and confirm the panel opens with an empty draft.
2. Choose **Review selected text**. Check the quote against the selection. Type a question, switch to another test tab and repeat the toolbar gesture to authorize that tab. Uncheck a quote to exclude it, then check it again. Remove another quote, then choose **Add quotes to draft**. Confirm the remaining quotes appear in order without site names. Repeat with **Cancel selections** and confirm the draft stays unchanged.
3. Try form fields, restricted pages, a selection longer than 8,000 UTF-16 code units and a tab change during capture. Confirm the previous draft is unchanged. Clear the draft during capture and confirm it stays empty.
4. Copy only after review. If clipboard access fails, use the selected draft and the keyboard copy command. Open chat and verify the link carries no query or fragment. Paste and send are separate manual actions. No signed-in test is required for the local checks.
5. Expand **Include a screenshot** and choose a non-sensitive PNG or JPEG. Check the preview before copying. Paste it before copying the draft because the clipboard holds one item at a time. Confirm Remove clears the image without changing the draft and Clear resets both. Unsupported clipboard operations should explain how to attach the file manually.
6. Check keyboard focus, narrow widths, light and dark themes. Unload the extension and delete the temporary directory after review.

The Firefox panel has no host permissions, screen capture or stored credentials. The draft stays in the panel until cleared or unloaded.
The system clipboard can outlive the panel and may sync independently. The screenshot picker reads a local file only after selection,
copies rendered PNG pixels on request and never uploads them.

## Auto-Browse and chat tests

```sh
node --experimental-test-module-mocks --import ./test/setup-env.js --test test/extension-agent-policy.test.js test/extension-agent-api.test.js
node --experimental-test-module-mocks --import ./test/setup-env.js --test test/browser-agent-page.test.js
node --experimental-test-module-mocks --import ./test/setup-env.js --test test/browser-auto-browse.test.js test/browser-extension-chat.test.js
```

The two end-to-end suites load the unpacked extension, so they need Playwright's Chromium or Chrome for Testing (set
`EXTENSION_BROWSER_PATH`); branded Google Chrome no longer loads unpacked extensions from the command line. Models are scripted and sign-in
is a test cookie, so no model or account is used. The chat suite runs against the real API app with an in-memory database; set
`EXTENSION_SCREENSHOTS` to an existing directory to save pictures of each state. The permission prompt and the native side panel still need
the manual checks above.

## Local multi-tab check

Run `node browser-extension/check-tabs.mjs` with Playwright Chromium installed. The check uses a disposable profile and a temporary unpacked copy with access to two synthetic .invalid sites. It exercises the browser's tab and scripting APIs from the chat panel. The normal build has no host permissions. Verify the toolbar grant and native sidebar separately.

In the Firefox panel, **Review tab title** stages the current page title without reading its body.

## Sidebar compatibility tests

These cover the builds' manifests and the Firefox selection panel. Run them separately for each installed engine.

```sh
SIDEBAR_BROWSER=chrome node --test test/browser-sidebar-selection.test.js
SIDEBAR_BROWSER=firefox node --test test/browser-sidebar-selection.test.js
SIDEBAR_BROWSER=edge node --test test/browser-sidebar-selection.test.js
```

The Chrome target uses Playwright Chromium unless `BROWSER_PATH` or `CHROME_BIN` points to Chrome.
The Firefox target uses Playwright Firefox. The Edge target requires Microsoft Edge and fails if
it is missing. These tests simulate toolbar, tab and clipboard APIs. Use the manual checks above
to confirm browser grants and native sidebar behavior.
