// background.js — service worker
// Owns the OAuth token and proxies all Drive API calls so the UI pages
// never have to deal with auth directly.

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";

function getToken(interactive = true) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(chrome.runtime.lastError?.message || "No token returned");
        return;
      }
      resolve(token);
    });
  });
}

async function authFetch(url, options = {}, retry = true) {
  const token = await getToken(true);
  const res = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`,
    },
  });

  if (res.status === 401 && retry) {
    // Token expired/invalid — clear it and get a fresh one once.
    await new Promise((resolve) => chrome.identity.removeCachedAuthToken({ token }, resolve));
    return authFetch(url, options, false);
  }
  return res;
}

// ---- Public actions, called via chrome.runtime.onMessage ----

async function listDocs({ pageToken, pageSize = 25, query = "", starredOnly = false } = {}) {
  const params = new URLSearchParams({
    q: buildQuery(query, starredOnly),
    fields:
      "nextPageToken, files(id, name, modifiedTime, iconLink, webViewLink, starred, parents)",
    orderBy: "modifiedTime desc",
    pageSize: String(pageSize),
    spaces: "drive",
  });
  if (pageToken) params.set("pageToken", pageToken);

  const res = await authFetch(`${DRIVE_FILES_URL}?${params.toString()}`);
  if (!res.ok) throw new Error(`listDocs failed: ${res.status} ${await res.text()}`);
  return res.json();
}

function buildQuery(searchTerm, starredOnly) {
  const base = [
    "mimeType='application/vnd.google-apps.document'",
    "trashed=false",
  ];
  if (starredOnly) base.push("starred=true");
  if (searchTerm) {
    const escaped = searchTerm.replace(/'/g, "\\'");
    base.push(`(name contains '${escaped}' or fullText contains '${escaped}')`);
  }
  return base.join(" and ");
}

// ~400 words is a typical Google Doc page (11pt, default margins).
const WORDS_PER_PAGE = 400;

async function getPreview(fileId, maxChars = 900) {
  const url = `${DRIVE_FILES_URL}/${fileId}/export?mimeType=text/plain`;
  const res = await authFetch(url);
  if (!res.ok) {
    return { fileId, preview: "(couldn't load a preview for this doc)" };
  }
  const text = await res.text();
  const cleaned = text.replace(/\s+/g, " ").trim();
  const wordCount = cleaned ? cleaned.split(/\s+/).length : 0;
  const pageCount = wordCount === 0 ? 0 : Math.max(1, Math.round(wordCount / WORDS_PER_PAGE));
  return {
    fileId,
    preview: cleaned.slice(0, maxChars) + (cleaned.length > maxChars ? "…" : ""),
    isEmpty: cleaned.length === 0,
    wordCount,
    pageCount,
  };
}

async function renameDoc(fileId, newName) {
  const res = await authFetch(`${DRIVE_FILES_URL}/${fileId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: newName }),
  });
  if (!res.ok) throw new Error(`rename failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function trashDoc(fileId) {
  const res = await authFetch(`${DRIVE_FILES_URL}/${fileId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trashed: true }),
  });
  if (!res.ok) throw new Error(`trash failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function toggleStar(fileId, starred) {
  const res = await authFetch(`${DRIVE_FILES_URL}/${fileId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ starred }),
  });
  if (!res.ok) throw new Error(`star failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function listFolders() {
  const params = new URLSearchParams({
    q: "mimeType='application/vnd.google-apps.folder' and trashed=false",
    fields: "files(id, name)",
    orderBy: "name",
    pageSize: "100",
  });
  const res = await authFetch(`${DRIVE_FILES_URL}?${params.toString()}`);
  if (!res.ok) throw new Error(`listFolders failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function createFolder(name) {
  const res = await authFetch(DRIVE_FILES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  if (!res.ok) throw new Error(`createFolder failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function moveDoc(fileId, newFolderId, previousParents) {
  const params = new URLSearchParams({
    addParents: newFolderId,
    removeParents: previousParents.join(","),
  });
  const res = await authFetch(`${DRIVE_FILES_URL}/${fileId}?${params.toString()}`, {
    method: "PATCH",
  });
  if (!res.ok) throw new Error(`move failed: ${res.status} ${await res.text()}`);
  return res.json();
}

// ---- Message router ----

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handlers = {
    listDocs,
    getPreview: (m) => getPreview(m.fileId, m.maxChars),
    renameDoc: (m) => renameDoc(m.fileId, m.newName),
    trashDoc: (m) => trashDoc(m.fileId),
    toggleStar: (m) => toggleStar(m.fileId, m.starred),
    listFolders,
    createFolder: (m) => createFolder(m.name),
    moveDoc: (m) => moveDoc(m.fileId, m.newFolderId, m.previousParents),
  };

  const handler = handlers[msg.action];
  if (!handler) {
    sendResponse({ ok: false, error: `Unknown action: ${msg.action}` });
    return false;
  }

  handler(msg)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));

  return true; // keep the message channel open for the async response
});
