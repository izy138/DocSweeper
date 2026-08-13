const APPS = [
  { name: "Docs", url: "https://docs.google.com/document/u/0/", color: "#4f8ff7" },
  { name: "Sheets", url: "https://docs.google.com/spreadsheets/u/0/", color: "#3fa66a" },
  { name: "Slides", url: "https://docs.google.com/presentation/u/0/", color: "#d9a634" },
  { name: "Forms", url: "https://docs.google.com/forms/u/0/", color: "#6a3fa0" },
  { name: "Drive", url: "https://drive.google.com/drive/u/0/my-drive", color: "#4f5d95" },
];

const UNTITLED_RE = /^untitled document$/i;

const state = {
  filter: "all",
  searchTerm: "",
  nextPageToken: null,
  loading: false,
  folders: null, // lazy-loaded, cached
  selected: new Set(), // fileIds currently checked
  filesById: new Map(), // fileId -> file object, for bulk actions
};

const els = {
  appLinks: document.getElementById("appLinks"),
  connStatus: document.getElementById("connStatus"),
  docList: document.getElementById("docList"),
  emptyState: document.getElementById("emptyState"),
  searchInput: document.getElementById("searchInput"),
  refreshBtn: document.getElementById("refreshBtn"),
  loadMoreBtn: document.getElementById("loadMoreBtn"),
  loadingLine: document.getElementById("loadingLine"),
  template: document.getElementById("docCardTemplate"),
  bulkBar: document.getElementById("bulkBar"),
  selectAllCheckbox: document.getElementById("selectAllCheckbox"),
  selectionCount: document.getElementById("selectionCount"),
  bulkStarBtn: document.getElementById("bulkStarBtn"),
  bulkMoveBtn: document.getElementById("bulkMoveBtn"),
  bulkMoveMenu: document.getElementById("bulkMoveMenu"),
  bulkTrashBtn: document.getElementById("bulkTrashBtn"),
  bulkClearBtn: document.getElementById("bulkClearBtn"),
};

// Runs async jobs with limited concurrency so bulk actions on large
// selections don't fire 50 simultaneous Drive API requests at once.
async function runWithConcurrency(items, worker, limit = 4) {
  const results = [];
  let i = 0;
  async function next() {
    while (i < items.length) {
      const idx = i++;
      try {
        results[idx] = await worker(items[idx]);
      } catch (err) {
        results[idx] = { error: err };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
  return results;
}

function sendMessage(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, ...payload }, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!res || !res.ok) {
        reject(new Error(res?.error || "Unknown error"));
        return;
      }
      resolve(res.data);
    });
  });
}

// ---- App quick links ----

APPS.forEach((app) => {
  const btn = document.createElement("button");
  btn.className = "app-link";
  btn.innerHTML = `<span class="dot" style="background:${app.color}"></span>${app.name}`;
  btn.addEventListener("click", () => chrome.tabs.create({ url: app.url }));
  els.appLinks.appendChild(btn);
});

// ---- Filters ----

document.querySelectorAll(".filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".filter-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.filter = btn.dataset.filter;
    resetAndLoad();
  });
});

// ---- Search ----

let searchDebounce;
els.searchInput.addEventListener("input", () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    state.searchTerm = els.searchInput.value.trim();
    resetAndLoad();
  }, 350);
});

els.refreshBtn.addEventListener("click", resetAndLoad);
els.loadMoreBtn.addEventListener("click", () => loadPage());

// ---- Lazy preview loading ----

const previewObserver = new IntersectionObserver(
  (entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        const card = entry.target;
        previewObserver.unobserve(card);
        loadPreviewFor(card);
      }
    });
  },
  { rootMargin: "200px" }
);

function formatPages(pageCount) {
  if (pageCount == null) return "";
  if (pageCount === 0) return "0 pages";
  return pageCount === 1 ? "1 page" : `${pageCount} pages`;
}

async function loadPreviewFor(card) {
  const fileId = card.dataset.fileId;
  const previewEl = card.querySelector(".doc-preview");
  const pagesEl = card.querySelector(".doc-pages");
  try {
    const { preview, isEmpty, pageCount } = await sendMessage("getPreview", { fileId });
    previewEl.textContent = isEmpty ? "(this doc is empty)" : preview;
    pagesEl.textContent = formatPages(pageCount);
  } catch (err) {
    previewEl.textContent = "Couldn't load a preview — click Open to view it.";
    pagesEl.textContent = "";
  }
}

// ---- Rendering ----

function makeCard(file) {
  const node = els.template.content.firstElementChild.cloneNode(true);
  node.dataset.fileId = file.id;
  state.filesById.set(file.id, file);

  const selectBox = node.querySelector(".doc-select");
  selectBox.checked = state.selected.has(file.id);
  node.classList.toggle("is-selected", selectBox.checked);
  selectBox.addEventListener("change", () => {
    setSelected(file.id, selectBox.checked);
    node.classList.toggle("is-selected", selectBox.checked);
  });

  const isUntitled = UNTITLED_RE.test(file.name.trim());
  if (isUntitled) {
    node.classList.add("is-untitled");
    node.querySelector(".untitled-flag").classList.remove("hidden");
  }

  const titleInput = node.querySelector(".doc-title");
  titleInput.value = file.name;
  titleInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") titleInput.blur();
    if (e.key === "Escape") {
      titleInput.value = file.name;
      titleInput.blur();
    }
  });
  titleInput.addEventListener("blur", async () => {
    const newName = titleInput.value.trim();
    if (!newName || newName === file.name) {
      titleInput.value = file.name;
      return;
    }
    try {
      await sendMessage("renameDoc", { fileId: file.id, newName });
      file.name = newName;
      const stillUntitled = UNTITLED_RE.test(newName);
      node.classList.toggle("is-untitled", stillUntitled);
      node.querySelector(".untitled-flag").classList.toggle("hidden", !stillUntitled);
    } catch (err) {
      alert("Couldn't rename this doc: " + err.message);
      titleInput.value = file.name;
    }
  });

  node.querySelector(".doc-modified").textContent = formatDate(file.modifiedTime);
  node.querySelector(".doc-folder").textContent = "";

  const starBtn = node.querySelector(".star-btn");
  starBtn.classList.toggle("active", !!file.starred);
  starBtn.addEventListener("click", async () => {
    const next = !file.starred;
    starBtn.disabled = true;
    try {
      await sendMessage("toggleStar", { fileId: file.id, starred: next });
      file.starred = next;
      starBtn.classList.toggle("active", next);
      if (state.filter === "starred" && !next) node.remove();
    } catch (err) {
      alert("Couldn't update star: " + err.message);
    } finally {
      starBtn.disabled = false;
    }
  });

  node.querySelector(".open-btn").addEventListener("click", () => {
    chrome.tabs.create({ url: file.webViewLink || `https://docs.google.com/document/d/${file.id}/edit` });
  });

  wireMoveMenu(node, file);

  node.querySelector(".trash-btn").addEventListener("click", async () => {
    if (!confirm(`Move "${file.name}" to trash?`)) return;
    try {
      await sendMessage("trashDoc", { fileId: file.id });
      node.remove();
      setSelected(file.id, false);
      state.filesById.delete(file.id);
      maybeShowEmptyState();
    } catch (err) {
      alert("Couldn't delete this doc: " + err.message);
    }
  });

  previewObserver.observe(node);
  return node;
}

function wireMoveMenu(node, file) {
  const moveBtn = node.querySelector(".move-btn");
  const menu = node.querySelector(".move-menu");

  async function openMenu() {
    const isHidden = menu.classList.contains("hidden");
    document.querySelectorAll(".move-menu").forEach((m) => m.classList.add("hidden"));
    if (!isHidden) return;
    menu.classList.remove("hidden");
    menu.innerHTML = `<div style="padding:8px;color:var(--ink-faint);font-size:12px;">Loading folders…</div>`;

    if (!state.folders) {
      try {
        const { files } = await sendMessage("listFolders");
        state.folders = files;
      } catch (err) {
        menu.innerHTML = `<div style="padding:8px;font-size:12px;">Couldn't load folders</div>`;
        return;
      }
    }
    renderMoveMenu(menu, node, file);
  }

  moveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openMenu();
  });

  document.addEventListener("click", (e) => {
    if (!node.contains(e.target)) menu.classList.add("hidden");
  });
}

function renderMoveMenu(menu, node, file) {
  menu.innerHTML = "";
  state.folders.forEach((folder) => {
    const btn = document.createElement("button");
    btn.textContent = folder.name;
    btn.addEventListener("click", async () => {
      await performMove(node, file, folder.id);
    });
    menu.appendChild(btn);
  });

  const row = document.createElement("div");
  row.className = "new-folder-row";
  const input = document.createElement("input");
  input.placeholder = "New folder…";
  const go = document.createElement("button");
  go.textContent = "+";
  go.style.width = "auto";
  go.style.padding = "5px 8px";
  go.addEventListener("click", async () => {
    const name = input.value.trim();
    if (!name) return;
    try {
      const created = await sendMessage("createFolder", { name });
      state.folders.push(created);
      await performMove(node, file, created.id);
    } catch (err) {
      alert("Couldn't create folder: " + err.message);
    }
  });
  row.appendChild(input);
  row.appendChild(go);
  menu.appendChild(row);
}

async function performMove(node, file, folderId) {
  try {
    const previousParents = file.parents || [];
    const updated = await sendMessage("moveDoc", {
      fileId: file.id,
      newFolderId: folderId,
      previousParents,
    });
    file.parents = updated.parents || [folderId];
    const folder = state.folders.find((f) => f.id === folderId);
    node.querySelector(".doc-folder").textContent = folder ? `→ ${folder.name}` : "";
    node.querySelector(".move-menu").classList.add("hidden");
  } catch (err) {
    alert("Couldn't move this doc: " + err.message);
  }
}

function formatDate(iso) {
  const d = new Date(iso);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

function maybeShowEmptyState() {
  els.emptyState.classList.toggle("hidden", els.docList.children.length > 0);
}

// ---- Loading pages ----

async function loadPage() {
  if (state.loading) return;
  state.loading = true;
  els.loadingLine.classList.remove("hidden");
  els.loadMoreBtn.classList.add("hidden");

  try {
    const data = await sendMessage("listDocs", {
      pageToken: state.nextPageToken || undefined,
      query: state.searchTerm,
      starredOnly: state.filter === "starred",
    });

    let files = data.files || [];
    if (state.filter === "untitled") {
      files = files.filter((f) => UNTITLED_RE.test(f.name.trim()));
    }

    files.forEach((file) => els.docList.appendChild(makeCard(file)));

    state.nextPageToken = data.nextPageToken || null;
    els.loadMoreBtn.classList.toggle("hidden", !state.nextPageToken);
    maybeShowEmptyState();
    updateBulkBar();
    els.connStatus.textContent = "Connected to Google Drive";
  } catch (err) {
    els.connStatus.textContent = "Connection issue — see console";
    console.error(err);
    if (els.docList.children.length === 0) {
      els.emptyState.classList.remove("hidden");
      els.emptyState.querySelector("p").textContent =
        "Couldn't load your docs. Try Refresh, or check the extension's OAuth setup.";
    }
  } finally {
    state.loading = false;
    els.loadingLine.classList.add("hidden");
  }
}

function resetAndLoad() {
  state.nextPageToken = null;
  els.docList.innerHTML = "";
  state.selected.clear();
  state.filesById.clear();
  updateBulkBar();
  loadPage();
}

// ---- Bulk selection ----

function setSelected(fileId, isSelected) {
  if (isSelected) state.selected.add(fileId);
  else state.selected.delete(fileId);
  updateBulkBar();
}

function updateBulkBar() {
  const count = state.selected.size;
  els.bulkBar.classList.toggle("hidden", count === 0);
  els.selectionCount.textContent = count === 1 ? "1 selected" : `${count} selected`;

  const totalVisible = els.docList.querySelectorAll(".doc-card").length;
  const allChecked = totalVisible > 0 && count === totalVisible;
  els.selectAllCheckbox.checked = allChecked;
  els.selectAllCheckbox.indeterminate = count > 0 && !allChecked;
}

els.selectAllCheckbox.addEventListener("change", () => {
  const checkAll = els.selectAllCheckbox.checked;
  els.docList.querySelectorAll(".doc-card").forEach((card) => {
    const box = card.querySelector(".doc-select");
    box.checked = checkAll;
    card.classList.toggle("is-selected", checkAll);
    setSelected(card.dataset.fileId, checkAll);
  });
});

els.bulkClearBtn.addEventListener("click", () => {
  els.docList.querySelectorAll(".doc-card").forEach((card) => {
    card.querySelector(".doc-select").checked = false;
    card.classList.remove("is-selected");
  });
  state.selected.clear();
  updateBulkBar();
});

els.bulkStarBtn.addEventListener("click", async () => {
  const ids = Array.from(state.selected);
  if (ids.length === 0) return;
  els.bulkStarBtn.disabled = true;
  await runWithConcurrency(ids, async (fileId) => {
    await sendMessage("toggleStar", { fileId, starred: true });
    const card = els.docList.querySelector(`.doc-card[data-file-id="${fileId}"]`);
    if (card) card.querySelector(".star-btn").classList.add("active");
    const file = state.filesById.get(fileId);
    if (file) file.starred = true;
  });
  els.bulkStarBtn.disabled = false;
});

els.bulkTrashBtn.addEventListener("click", async () => {
  const ids = Array.from(state.selected);
  if (ids.length === 0) return;
  if (!confirm(`Move ${ids.length} doc${ids.length === 1 ? "" : "s"} to trash?`)) return;

  els.bulkTrashBtn.disabled = true;
  const results = await runWithConcurrency(ids, (fileId) => sendMessage("trashDoc", { fileId }));

  ids.forEach((fileId, idx) => {
    if (results[idx]?.error) return; // leave failed ones in place
    const card = els.docList.querySelector(`.doc-card[data-file-id="${fileId}"]`);
    if (card) card.remove();
    state.filesById.delete(fileId);
    state.selected.delete(fileId);
  });

  const failedCount = results.filter((r) => r?.error).length;
  if (failedCount > 0) {
    alert(`${failedCount} doc${failedCount === 1 ? "" : "s"} couldn't be deleted. Try again.`);
  }

  els.bulkTrashBtn.disabled = false;
  updateBulkBar();
  maybeShowEmptyState();
});

els.bulkMoveBtn.addEventListener("click", async (e) => {
  e.stopPropagation();
  const isHidden = els.bulkMoveMenu.classList.contains("hidden");
  document.querySelectorAll(".move-menu").forEach((m) => m.classList.add("hidden"));
  if (!isHidden) return;

  els.bulkMoveMenu.classList.remove("hidden");
  els.bulkMoveMenu.innerHTML = `<div style="padding:8px;color:var(--ink-faint);font-size:12px;">Loading folders…</div>`;

  if (!state.folders) {
    try {
      const { files } = await sendMessage("listFolders");
      state.folders = files;
    } catch (err) {
      els.bulkMoveMenu.innerHTML = `<div style="padding:8px;font-size:12px;">Couldn't load folders</div>`;
      return;
    }
  }
  renderBulkMoveMenu();
});

document.addEventListener("click", (e) => {
  if (!els.bulkMoveBtn.parentElement.contains(e.target)) {
    els.bulkMoveMenu.classList.add("hidden");
  }
});

function renderBulkMoveMenu() {
  els.bulkMoveMenu.innerHTML = "";
  state.folders.forEach((folder) => {
    const btn = document.createElement("button");
    btn.textContent = folder.name;
    btn.addEventListener("click", () => performBulkMove(folder.id, folder.name));
    els.bulkMoveMenu.appendChild(btn);
  });

  const row = document.createElement("div");
  row.className = "new-folder-row";
  const input = document.createElement("input");
  input.placeholder = "New folder…";
  const go = document.createElement("button");
  go.textContent = "+";
  go.style.width = "auto";
  go.style.padding = "5px 8px";
  go.addEventListener("click", async () => {
    const name = input.value.trim();
    if (!name) return;
    try {
      const created = await sendMessage("createFolder", { name });
      state.folders.push(created);
      await performBulkMove(created.id, created.name);
    } catch (err) {
      alert("Couldn't create folder: " + err.message);
    }
  });
  row.appendChild(input);
  row.appendChild(go);
  els.bulkMoveMenu.appendChild(row);
}

async function performBulkMove(folderId, folderName) {
  const ids = Array.from(state.selected);
  if (ids.length === 0) return;
  els.bulkMoveMenu.classList.add("hidden");
  els.bulkMoveBtn.disabled = true;

  const results = await runWithConcurrency(ids, async (fileId) => {
    const file = state.filesById.get(fileId);
    const previousParents = file?.parents || [];
    const updated = await sendMessage("moveDoc", { fileId, newFolderId: folderId, previousParents });
    if (file) file.parents = updated.parents || [folderId];
    const card = els.docList.querySelector(`.doc-card[data-file-id="${fileId}"]`);
    if (card) card.querySelector(".doc-folder").textContent = `→ ${folderName}`;
  });

  const failedCount = results.filter((r) => r?.error).length;
  if (failedCount > 0) {
    alert(`${failedCount} doc${failedCount === 1 ? "" : "s"} couldn't be moved. Try again.`);
  }
  els.bulkMoveBtn.disabled = false;
}

resetAndLoad();
