# Gmail Hover Summary (Claude)

A Chrome extension: hover over an email row in your Gmail inbox and get a
2-3 bullet AI summary in a tooltip, powered by the Claude API.

## How it works

- **Content script** (`content.js`) watches the Gmail inbox list. On hover
  (after a short debounce) it tries to pull a Gmail thread ID out of the row's
  DOM. If found, it asks the background worker for a full-email summary; if
  not, it falls back to summarizing the subject + preview snippet that's
  already visible in the DOM.
- **Background service worker** (`background.js`):
  - Uses `chrome.identity` + the Gmail API (readonly scope) to fetch the full
    email body when a thread ID is available.
  - Calls the Claude API (`api.anthropic.com/v1/messages`, model
    `claude-haiku-4-5-20251001`) directly from the browser with your API key.
  - Caches summaries per-thread for 12h so re-hovering is instant.
- Nothing is sent to any server other than Google's Gmail API and Anthropic's
  Claude API — there is no backend.

## Setup

### 1. Load the extension

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this folder
   (`/Users/shubham/Desktop/Projects/gmail_plugin`).
4. Note the extension's ID shown on its card (also visible on the Settings
   page you'll open next).

### 2. Add your Claude API key

1. Click the extension icon → **Open settings** (or right-click the icon →
   Options).
2. Paste your key from https://console.anthropic.com/settings/keys and
   save.

At this point, hovering over emails in Gmail will already summarize using the
inbox preview snippet — no Google setup required. For full-email accuracy,
continue below.

### 3. (Optional but recommended) Connect Gmail for full-email summaries

This needs a one-time Google Cloud OAuth client, since Google requires every
app that reads Gmail to be registered:

1. Go to https://console.cloud.google.com/apis/credentials (create a project
   if needed).
2. **Create Credentials → OAuth client ID**.
3. If asked, configure the consent screen first: choose **External**, add
   yourself as a test user, and add the `.../auth/gmail.readonly` scope.
4. Application type: **Chrome Extension**.
5. Paste in the Extension ID from step 1.
6. Copy the resulting Client ID (`...apps.googleusercontent.com`).
7. Open `manifest.json` in this folder and replace
   `YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com` under
   `oauth2.client_id` with your Client ID.
8. Go back to `chrome://extensions` and click the reload icon on this
   extension.
9. Open the extension's settings page and click **Connect Gmail**, then sign
   in and grant read-only access.

### 4. Use it

Open https://mail.google.com, hover over any row in your inbox list, and
after ~0.5s a tooltip with the summary appears.

## Notes / limitations

- Gmail's DOM isn't a public API, so thread-ID extraction uses a few
  heuristics and can occasionally miss — the extension always falls back to
  summarizing the visible snippet rather than failing silently.
- Your Claude API key is stored in `chrome.storage.local` (this browser
  profile only) and is used to call Anthropic directly from the extension.
- The Gmail OAuth token is managed by Chrome's `chrome.identity` API and
  scoped to `gmail.readonly` — the extension cannot send, delete, or modify
  email.
