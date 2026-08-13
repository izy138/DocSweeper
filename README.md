# Doc Sweep

A Chrome extension for cleaning up a messy Google Docs collection: a dashboard
lists every doc with a text preview so you can label (rename), move, star, or
trash it without opening it — plus one-click launchers for Docs, Sheets,
Slides, Forms, and Drive.

## What's in this scaffold

```
doc-sweep/
├── manifest.json      Manifest V3 config (permissions, OAuth scopes, icons)
├── background.js       Service worker — owns the OAuth token, wraps every
│                        Drive API call (list, preview, rename, move, star, trash)
├── popup.html/js/css    Toolbar popup — quick app links + "Open dashboard"
├── dashboard.html/js/css Main UI — the doc list, search, filters, inline actions
├── theme.css            Shared color/type tokens for popup + dashboard
└── icons/                16/32/48/128px extension icons (placeholder art)
```

The dashboard opens as its own extension tab (not a tiny popup) so there's
room for a real list with previews — the popup is just a fast launcher.

## How it works

- **Listing docs**: `Drive Files: list` filtered to
  `mimeType='application/vnd.google-apps.document'`.
- **Previews**: for each doc, `files/{id}/export?mimeType=text/plain` pulls
  the plain-text body, trimmed to ~400 characters. Previews load lazily
  (only when a card scrolls into view) so opening the dashboard with
  hundreds of docs doesn't fire hundreds of requests at once.
- **Labeling**: click straight into a title to rename it in place (Enter to
  save, Esc to cancel) — this is a real Drive rename, not local-only.
- **Organizing**: "Move" opens a folder picker (existing folders + a "new
  folder" field) and moves the file there via `addParents`/`removeParents`.
- **Cleanup**: "Delete" moves the file to Drive's trash (recoverable from
  Drive for 30 days, not a hard delete) with a confirm step.
- **Filters**: "Needs a title" flags anything still named "Untitled
  document"; "Starred" filters server-side.
- **Bulk actions**: check a doc's box (or use "select all" in the toolbar
  that appears) to star, move, or trash several docs in one go. Requests
  run with limited concurrency (4 at a time) so a big selection doesn't
  slam the Drive API at once, and if a few items fail you're told how
  many so you can retry just those.

## One-time setup (Google Cloud OAuth)

This extension needs its own OAuth client so it can read/rename/trash your
Docs on your behalf. This is a bit of Google Cloud console clicking, but
you only do it once.

1. **Load the extension first** (to get its ID):
   - Go to `chrome://extensions`, turn on **Developer mode** (top right).
   - Click **Load unpacked**, select this `doc-sweep` folder.
   - Copy the **ID** Chrome shows for it (a long string of letters).

2. **Create a Google Cloud project**: [console.cloud.google.com](https://console.cloud.google.com/) → new project (any name).

3. **Enable the Drive API**: APIs & Services → Library → search "Google
   Drive API" → Enable.

4. **Configure the OAuth consent screen**: APIs & Services → OAuth consent
   screen → External → fill in an app name and your email → on the Scopes
   step you can skip adding scopes here (the manifest already declares
   `.../auth/drive`) → on Test users, add your own Google account. Leave
   the app in **Testing** status — you don't need to publish or verify it
   for personal use.

5. **Create the OAuth client**: APIs & Services → Credentials → Create
   Credentials → OAuth client ID (or Google Auth Platform → Clients →
   Create client). Application type **must** be **Chrome Extension** — a
   Web application / Desktop client ID looks the same
   (`….apps.googleusercontent.com`) but `chrome.identity` will reject it
   with `bad client id: {0}`. Paste the extension ID from step 1 into
   **Item ID** (sometimes labeled Application ID). Create, then copy the
   **Client ID**.

6. **Paste it into `manifest.json`**: replace
   `YOUR_OAUTH_CLIENT_ID.apps.googleusercontent.com` in the `oauth2.client_id`
   field with the client ID you just copied.

7. Back in `chrome://extensions`, click the **reload** icon on Doc Sweep.
   A reload is required after any `manifest.json` change.

8. Click the extension icon → **Open dashboard**. The first time, Google
   will ask you to sign in and approve access — since the app is
   unverified/in testing, you'll see a "Google hasn't verified this app"
   screen; click **Advanced → Go to Doc Sweep (unsafe)** to proceed (this
   is expected for a personal, unpublished extension).

### If you see `bad client id: {0}`

Chrome's identity API only accepts an OAuth client of type **Chrome
Extension** whose **Item ID** is this unpacked extension's ID. Getting a
client ID is not enough if the type or Item ID is wrong.

1. On `chrome://extensions`, copy Doc Sweep's current **ID** (32
   lowercase letters). Removing and re-adding an unpacked extension, or
   loading it from a different folder, can change this ID.
2. In Google Cloud → Credentials (or Auth Platform → Clients), open the
   client you created. **Type** must be **Chrome extension**, not Web
   application. **Item ID** must match the ID from step 1 exactly.
3. If either is wrong, create a **new** Chrome Extension client (you
   cannot convert a Web client). Put the new Client ID in
   `manifest.json` → reload the extension.
4. Confirm the OAuth consent screen has an app name and that **your**
   Google account is listed as a test user.

### If you see `403: access_denied` / "has not completed the Google verification process"

The app is in **Testing**, which is correct for personal use — you do
**not** need to publish or go through Google's verification. Testing
apps can only be used by emails listed as test users.

1. Open [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience)
   (older console: APIs & Services → OAuth consent screen → Test users).
2. Under **Test users**, click **Add users** and add the exact Google
   account you're signing in with (the email shown on the 403 page).
3. Save, wait a minute, then retry from the extension. If Chrome still
   shows the old error, sign out of the blocked prompt and try
   **Open dashboard** again.

Keep publishing status on **Testing**. Publishing would trigger a real
verification review because this app uses the restricted `drive` scope.

### Why the `drive` scope specifically

Renaming and trashing existing files (ones the extension didn't create)
requires the broad `https://www.googleapis.com/auth/drive` scope — the
narrower `drive.file` scope only covers files an app created itself. If you
later want to publish this extension for other people to install, Google
requires a verification review for this scope; for your own personal use in
Testing mode, no verification is needed.

## Ideas for next iterations

- Bulk actions (select multiple docs, move/trash together)
- Extend beyond Docs to Sheets/Slides in the same list (swap the `mimeType`
  filter for an `in` clause and branch the preview logic per type)
- A "stale docs" filter (not modified in 6+ months)
- Keyboard navigation (j/k to move through the list, e to rename, # to trash)
- Sync labels to real Drive folders vs. a lightweight tagging scheme stored
  in `chrome.storage` if you don't want folder moves to affect Drive's
  actual structure elsewhere
