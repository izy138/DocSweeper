const APPS = [
  { name: "Docs", url: "https://docs.google.com/document/u/0/", color: "#4f8ff7" },
  { name: "Sheets", url: "https://docs.google.com/spreadsheets/u/0/", color: "#3fa66a" },
  { name: "Slides", url: "https://docs.google.com/presentation/u/0/", color: "#d9a634" },
  { name: "Forms", url: "https://docs.google.com/forms/u/0/", color: "#6a3fa0" },
  { name: "Drive", url: "https://drive.google.com/drive/u/0/my-drive", color: "#4f5d95" },
  { name: "New Doc", url: "https://docs.google.com/document/u/0/create", color: "#d98e3f" },
];

const grid = document.getElementById("appGrid");
APPS.forEach((app) => {
  const btn = document.createElement("button");
  btn.className = "app-btn";
  btn.innerHTML = `<span class="dot" style="background:${app.color}"></span>${app.name}`;
  btn.addEventListener("click", () => chrome.tabs.create({ url: app.url }));
  grid.appendChild(btn);
});

document.getElementById("openDashboard").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
});

// Light-touch status check — doesn't force a login prompt, just reflects
// whether we already have a cached token.
chrome.identity.getAuthToken({ interactive: false }, (token) => {
  void chrome.runtime.lastError; // expected when not yet connected
  const line = document.getElementById("statusLine");
  line.textContent = token ? "Connected to Google Drive" : "Not connected yet";
});
