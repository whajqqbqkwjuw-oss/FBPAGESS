"use strict";
const $ = (s) => document.querySelector(s);
const csrf = $("meta[name=csrf-token]").content;
const icons = (name) =>
  `<img class="icon" src="/assets/icons/${name}.svg" alt="">`;
const esc = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const fmt = (d) =>
  d
    ? new Date(d).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
const seconds = (v) => `${((v || 0) / 1000).toFixed(1)} s`;
const titles = {
  "/": "Dashboard",
  "/publishing": "Publishing Control",
  "/pages": "Facebook Page Connection",
  "/schedules": "Scheduled Publishing",
  "/logs": "Live Logs",
  "/history": "Publishing History",
  "/cleanup": "Auto Delete",
  "/statistics": "Statistics",
  "/settings": "Settings",
  "/about": "About",
};
const sub = {
  "/": "Manage your Facebook Page, monitor operations, and publish with confidence.",
  "/publishing":
    "Verify a public Page post and publish a link using the official Meta Graph API.",
  "/pages": "Connect and verify Facebook Pages you are authorized to manage.",
  "/schedules":
    "Queue verified posts for future publication and manage pending schedules.",
  "/logs": "Inspect actual workspace events as they happen.",
  "/history": "Review the status and outcome of every publishing operation.",
  "/cleanup":
    "Control local data retention and manage Facebook post removal separately.",
  "/statistics": "Measure actual operations and processing times.",
  "/settings": "Customize publishing cooldowns and the workspace appearance.",
  "/about": "A workspace for responsible Facebook Page publishing.",
};
const noData = {
  pages: [],
  counts: {},
  settings: { speed: "normal", retention: 0 },
  recent: [],
  activity: { items: [], total: 0 },
  database: false,
};
let state = noData,
  path = document.body.dataset.route,
  selected = "",
  verified = null,
  postUrl = "",
  stream,
  toastTimer,
  jobRows = [],
  recordPage = 1,
  logPage = 1,
  recordSeq = 0,
  logSeq = 0,
  tableTimer,
  streamOk = false,
  busy = false;
const activePage = () =>
  state.pages.find((x) => x._id === selected && x.status === "connected");
const btn = (label, act, icon = "", style = "", extra = "") =>
  `<button type="button" class="btn ${style}" data-action="${act}" ${extra}>${icon ? icons(icon) : ""}${label}</button>`;
const pill = (label, tone = "") =>
  `<span class="pill ${tone}">${esc(label)}</span>`;
const head = (title, desc, icon, right = "") =>
  `<div class="card-head"><span class="tile">${icons(icon)}</span><div><h2>${title}</h2><p>${desc}</p></div>${right ? `<div class="push">${right}</div>` : ""}</div>`;
const viewLink = (label, href) =>
  `<a class="btn" data-nav href="${href}">${label}${icons("arrow-up-right")}</a>`;
const statusPill = (s) =>
  pill(
    {
      success: "Successful",
      failed: "Failed",
      pending: "Pending",
      processing: "Processing",
      cancelled: "Cancelled",
      connected: "Connected",
      invalid: "Invalid token",
      disconnected: "Disconnected",
    }[s] || s,
    {
      success: "green",
      connected: "green",
      failed: "red",
      invalid: "red",
      pending: "amber",
      processing: "amber",
    }[s] || "",
  );
const toast = (msg, error = false) => {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("error", error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 5500);
};
async function api(url, method = "GET", body) {
  const res = await fetch(`/api${url}`, {
    method,
    headers: {
      "X-CSRF-Token": csrf,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    location.assign("/login");
    throw Error("Sign in again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Error(data.error || "The workspace could not complete this request.");
  return data;
}
function header() {
  return `<section class="heading"><div><div class="eyebrow"><span class="dot"></span> ${path === "/" ? "WORKSPACE OVERVIEW" : "PUBLISHING WORKSPACE"}</div><h1>${path === "/" ? "Publishing dashboard" : titles[path]}</h1><p>${sub[path]}</p></div>${path === "/" ? `<a class="btn primary heading-action" data-nav href="/schedules">${icons("calendar-plus")} Scheduled publishing</a>` : ""}</section>`;
}
function metrics() {
  return `<section class="metrics" aria-label="Operation statistics">${[
    [
      "Successful",
      "circle-check",
      "",
      state.counts.success || 0,
      "Confirmed Meta publications",
    ],
    [
      "Failed",
      "circle-x",
      "red",
      state.counts.failed || 0,
      "Failed or unconfirmed operations",
    ],
    [
      "Pending",
      "clock-3",
      "amber",
      state.counts.pending || 0,
      "Waiting in the queue",
    ],
    [
      "Completed",
      "list-checks",
      "blue",
      (state.counts.success || 0) + (state.counts.failed || 0),
      "Successful and failed",
    ],
  ]
    .map(
      ([label, icon, tone, count, note]) =>
        `<div class="metric"><div class="metric-top"><span class="tile ${tone}">${icons(icon)}</span>${label}</div><strong>${count}</strong><small>${note}</small></div>`,
    )
    .join("")}</section>`;
}
function tokenInputs() {
  return `<div class="fields"><div class="input-row"><label for="token">Facebook Page Access Token<input id="token" type="password" autocomplete="off" spellcheck="false" maxlength="4096" placeholder="Paste a Meta Page access token"></label>${btn("Clear Token", "clear-token", "", "", 'id="clear-token" disabled')}</div><div class="actions">${btn("Validate Token", "token", "shield-check", "", 'id="validate-token" disabled')}${btn("Connect with Meta", "oauth", "external-link", "", document.body.dataset.oauth === "true" ? "" : 'disabled title="Meta OAuth is not configured"')}</div><div id="token-feedback" class="subtle"></div></div>`;
}
function publishing(schedule = false) {
  return `<section class="card">${head(schedule ? "New schedule" : "Publishing control", schedule ? "Choose a Page, verify the source, and set a date." : "Connect a Page and verify the source post.", "send", `<span id="queue-pill"></span>`)}${schedule ? "" : `${tokenInputs()}<hr class="section-line">`}<div class="fields"><label for="page-select">Publishing Page<select id="page-select"></select></label><div class="input-row"><label for="post-url">Facebook Post URL<input id="post-url" type="url" placeholder="https://www.facebook.com/…" maxlength="2048" autocomplete="off" value="${esc(postUrl)}"></label>${btn("Clear URL", "clear-url", "", "", 'id="clear-url"')}</div><div class="actions">${btn("Validate Post URL", "verify", "link-2", "", 'id="verify" disabled')}${btn("Preview Content", "preview", "eye", "", 'id="preview" disabled')}</div><div id="post-feedback" aria-live="polite"></div>${schedule ? '<label for="run-at">Date and time (your local time)<input id="run-at" type="datetime-local"></label>' : ""}</div><hr class="section-line"><div class="actions">${btn(schedule ? "Schedule Post" : "Publish", schedule ? "schedule" : "publish", schedule ? "calendar-plus" : "send", "primary", 'id="publish" disabled')}${schedule ? "" : `${btn("Pause", "pause", "pause", "", 'id="pause" disabled')}${btn("Resume", "resume", "play", "", 'id="resume" disabled')}${btn("Stop", "stop", "square", "danger", 'id="stop" disabled')}`}${btn("Clear Form", "clear-form", "rotate-ccw")}</div></section>`;
}
function speed() {
  const options = [
    ["slow", "Slow", "5 min"],
    ["normal", "Normal", "2 min"],
    ["fast", "Fast", "1 min"],
    ["custom", "Custom", "60 s minimum"],
  ];
  return `<section class="card">${head("Publishing speed", "Set a minimum delay between operations.", "gauge")}<div class="speed-strip" id="speed-strip">${options.map(([v, l, t]) => btn(`${l}<small>${t}</small>`, "speed", "", "", `data-speed="${v}" aria-pressed="false"`)).join("")}</div><div class="input-row next" id="custom-speed" hidden><label for="interval">Custom interval (seconds)<input id="interval" type="number" min="60" max="86400" step="1"></label>${btn("Save", "custom-speed", "", "primary")}</div><div class="kv next"><span>Next eligible operation</span><b id="next-at">—</b></div></section>`;
}
function connection() {
  return `<section class="card">${head("Connection status", "Page access and workspace services.", "activity")}<div id="connection"></div></section>`;
}
function counters() {
  return `<section class="card">${head("Live operation counter", "Updates from stored publishing results.", "timer")}<div id="counter"></div></section>`;
}
function retention() {
  return `<section class="card">${head("Local data retention", "Applies only to local activity logs.", "archive")}<div class="input-row"><label for="retention">Auto Delete<select id="retention"><option value="0">Disabled</option>${[1, 5, 12, 24].map((x) => `<option value="${x}">After ${x} hour${x === 1 ? "" : "s"}</option>`).join("")}</select></label>${btn("Save", "retention", "", "primary")}</div><hr class="section-line"><p class="subtle">Manual cleanup removes stored activity logs only. Account records, job history, and Facebook posts are not deleted.</p><div class="actions next">${btn("Manual cleanup", "clear-logs", "trash-2", "danger")}</div></section>`;
}
function activity(full = false) {
  return `<section class="card">${head("Live activity logs", "Real-time events from the publishing workspace.", "terminal", '<span id="live-pill"></span>')}${full ? '<form class="toolbar" id="log-filter"><input id="log-q" aria-label="Search logs" placeholder="Search activity logs"><select id="log-level" aria-label="Filter by status"><option value="">All statuses</option><option value="info">Info</option><option value="success">Success</option><option value="warning">Warning</option><option value="error">Error</option></select><button class="btn" type="submit">Search</button></form>' : ""}<div id="terminal" class="terminal" tabindex="0" aria-label="Activity log entries"></div>${full ? '<div class="pager" id="log-pager"></div>' : ""}<div class="actions next">${btn("Refresh Logs", "refresh-logs", "refresh-cw")}${btn("Download Logs", "download-logs", "download")}${btn("Clear Logs", "clear-logs", "trash-2", "danger")}${full ? "" : viewLink("View all", "/logs")}</div></section>`;
}
function records(mode) {
  return `<section class="card">${head(mode === "cleanup" ? "Facebook post deletion" : mode === "schedule" ? "Scheduled operations" : "Publishing history", mode === "cleanup" ? "Delete only posts published by this workspace. This is a separate, permanent Facebook action." : "Search and review actual publishing operations.", mode === "cleanup" ? "trash-2" : "list-checks")}<form class="toolbar" id="job-filter"><input id="job-q" aria-label="Search operations" placeholder="Search Page, post ID or operation"><select id="job-status" aria-label="Filter operation status"><option value="">All statuses</option>${["pending", "processing", "success", "failed", "cancelled"].map((s) => `<option value="${s}">${s[0].toUpperCase() + s.slice(1)}</option>`).join("")}</select><select id="job-sort" aria-label="Sort operations"><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select><button type="submit" class="btn">Search</button></form><div id="job-results" class="table-wrap"></div><div class="pager" id="job-pager"></div></section>`;
}
function render() {
  const m = $("#main");
  document.title = `${titles[path]} · fbpagess`;
  $("#breadcrumb").textContent = titles[path];
  document
    .querySelectorAll("nav [data-nav]")
    .forEach((a) =>
      a.getAttribute("href") === path
        ? a.setAttribute("aria-current", "page")
        : a.removeAttribute("aria-current"),
    );
  let body;
  switch (path) {
    case "/":
      body = `<div id="metrics"></div><div class="grid"><div class="stack">${publishing()}${activity()}</div><div class="stack">${connection()}${speed()}${counters()}<section class="card">${head("Data retention", "Manage local logs and Facebook deletions separately.", "archive", viewLink("Configure", "/cleanup"))}<div id="retention-summary"></div></section><section class="card">${head("Recent operations", "Latest workspace activity.", "history", viewLink("History", "/history"))}<div id="recent" class="table-wrap"></div></section></div></div>`;
      break;
    case "/publishing":
      body = `<div class="grid"><div class="stack">${publishing()}${activity()}</div><div class="stack">${connection()}${speed()}${counters()}</div></div>`;
      break;
    case "/pages":
      body = `<div class="grid"><div class="stack"><section class="card">${head("Connect a Facebook Page", "Validate a Page token or authorize access with Meta.", "panels-top-left")}${tokenInputs()}</section><section class="card">${head("Your Pages", "Manage stored credentials and connection status.", "list")}<div class="table-wrap" id="pages-list"></div></section></div>${connection()}</div>`;
      break;
    case "/schedules":
      body = `<div class="stack">${publishing(true)}${records("schedule")}</div>`;
      break;
    case "/logs":
      body = activity(true);
      break;
    case "/history":
      body = records("history");
      break;
    case "/cleanup":
      body = `<div class="stack">${retention()}${records("cleanup")}</div>`;
      break;
    case "/statistics":
      body = `<div id="metrics"></div><div class="grid">${counters()}${connection()}</div>`;
      break;
    case "/settings":
      body = `<div class="grid"><div class="stack">${speed()}${retention()}</div><section class="card">${head("Appearance", "Choose a light or dark workspace.", "palette")}${btn("Toggle theme", "theme", "sun-moon")}</section></div>`;
      break;
    case "/about":
      body = `<section class="card about-copy">${head("About fbpagess", "Facebook Page Publishing Management System", "layers")}<p>Verify public Page posts, schedule link publications, and review the results in one workspace. fbpagess uses the official Meta Graph API and does not change post privacy settings.</p><p>Created by <a href="https://www.facebook.com/katagaki.nnn" rel="noopener noreferrer">Aldwin Padronia</a>.</p><p>Copyright © 2026 Aldwin Padronia.</p></section>`;
      break;
  }
  m.innerHTML = header() + body;
  paint();
  if ($("#job-results")) loadJobs();
  if (path === "/logs") loadLogs();
}
function kv(label, value) {
  return `<div class="kv"><span>${label}</span><b>${value}</b></div>`;
}
function paint() {
  const pages = state.pages.filter((p) => p.status === "connected");
  if (!pages.some((p) => p._id === selected)) {
    selected = pages[0]?._id || "";
    if (verified?.page !== selected) verified = null;
  }
  const select = $("#page-select");
  if (select) {
    const html = pages.length
      ? pages
          .map(
            (p) =>
              `<option value="${esc(p._id)}">${esc(p.name)} · ${esc(p.pageId)}</option>`,
          )
          .join("")
      : '<option value="">Connect a Page first</option>';
    if (select.dataset.options !== html) {
      select.innerHTML = html;
      select.dataset.options = html;
    }
    select.value = selected;
  }
  const metricsEl = $("#metrics");
  if (metricsEl) metricsEl.innerHTML = metrics();
  const p = activePage();
  const connected = p
    ? statusPill("connected")
    : pill(
        state.pages.some((x) => x.status === "invalid")
          ? "Invalid token"
          : "Not connected",
        state.pages.some((x) => x.status === "invalid") ? "red" : "",
      );
  if ($("#connection"))
    $("#connection").innerHTML =
      kv("Meta Page connection", connected) +
      kv("Page", p ? esc(p.name) : "No Page selected") +
      kv("Page ID", p ? esc(p.pageId) : "—") +
      kv("Credential check", p ? esc(fmt(p.checkedAt)) : "—") +
      kv(
        "MongoDB",
        pill(
          state.database && streamOk
            ? "Connected"
            : streamOk
              ? "Unavailable"
              : "Checking",
          state.database && streamOk ? "green" : "amber",
        ),
      );
  if ($("#token-feedback"))
    $("#token-feedback").textContent = p
      ? "Saved token: •••••••••••• · Encrypted at rest"
      : "Page credentials are stored encrypted and never displayed.";
  if ($("#queue-pill"))
    $("#queue-pill").innerHTML = pill(
      state.settings.paused ? "Paused" : state.current ? "Processing" : "Ready",
      state.settings.paused ? "amber" : "green",
    );
  if ($("#next-at")) {
    const next = Math.max(
      +new Date(state.settings.nextAt || 0),
      +new Date(p?.nextAt || 0),
    );
    $("#next-at").textContent = state.settings.paused
      ? "Paused"
      : next > Date.now()
        ? fmt(next)
        : "Now";
  }
  document
    .querySelectorAll("[data-speed]")
    .forEach((b) =>
      b.setAttribute(
        "aria-pressed",
        String(state.settings.speed === b.dataset.speed),
      ),
    );
  if ($("#custom-speed")) {
    $("#custom-speed").hidden = state.settings.speed !== "custom";
    if (!$("#interval").dataset.dirty)
      $("#interval").value = state.settings.interval || 120;
  }
  if ($("#retention-summary"))
    $("#retention-summary").innerHTML = kv(
      "Local log retention",
      state.settings.retention
        ? `After ${state.settings.retention} h`
        : "Disabled",
    );
  if ($("#retention") && !$("#retention").dataset.dirty)
    $("#retention").value = state.settings.retention;
  if ($("#pages-list"))
    $("#pages-list").innerHTML = state.pages.length
      ? `<table><thead><tr><th>Page</th><th>Status</th><th>Actions</th></tr></thead><tbody>${state.pages.map((x) => `<tr><td>${esc(x.name)}<small>${esc(x.pageId)}</small></td><td>${statusPill(x.status)}</td><td><div class="actions">${x.status === "connected" ? btn("Recheck", "recheck", "", "", `data-id="${x._id}"`) : ""}${x.status !== "disconnected" ? btn("Disconnect", "disconnect", "", "danger", `data-id="${x._id}"`) : "—"}</div></td></tr>`).join("")}</tbody></table>`
      : '<p class="empty">No Facebook Pages are connected.</p>';
  if ($("#recent"))
    $("#recent").innerHTML = state.recent.length
      ? `<table><thead><tr><th>Operation</th><th>Status</th></tr></thead><tbody>${state.recent.map((x) => `<tr><td>#${x.number} · ${esc(x.pageName)}<small>${esc(fmt(x.runAt))}</small></td><td>${statusPill(x.status)}</td></tr>`).join("")}</tbody></table>`
      : '<p class="empty">No publishing operations yet.</p>';
  $("#side-dot").classList.toggle("off", !streamOk);
  $("#side-status").textContent = streamOk
    ? "Workspace online"
    : "Reconnecting";
  if ($("#live-pill"))
    $("#live-pill").innerHTML = pill(
      streamOk ? "Live" : "Connecting",
      streamOk ? "green" : "amber",
    );
  if ($("#terminal") && path !== "/logs") paintLogs(state.activity.items);
  paintCounter();
  controls();
}
function paintCounter() {
  if ($("#counter"))
    $("#counter").innerHTML =
      kv(
        "Current operation",
        state.current ? `#${state.current.number}` : "—",
      ) +
      kv(
        "Elapsed processing time",
        seconds(
          state.current
            ? Math.max(0, Date.now() - new Date(state.current.startedAt))
            : 0,
        ),
      ) +
      kv("Average duration", seconds(state.average)) +
      kv(
        "Queue status",
        state.settings.paused
          ? "Paused"
          : state.current
            ? "Processing"
            : "Idle",
      );
}
function controls() {
  const flags = {
    "validate-token": !$("#token")?.value.trim(),
    "clear-token": !$("#token")?.value && !activePage(),
    "clear-url": !postUrl,
    verify: !activePage() || !postUrl.trim(),
    preview: !verified?.post,
    publish:
      !verified?.post?.verified ||
      verified.page !== selected ||
      verified.url !== postUrl ||
      (path === "/schedules" && !$("#run-at")?.value) ||
      (path !== "/schedules" && state.settings.paused),
    pause: state.settings.paused,
    resume: !state.settings.paused,
    stop: state.settings.paused && !state.counts.pending,
  };
  for (const [id, off] of Object.entries(flags)) {
    const el = document.getElementById(id);
    if (el) el.disabled = off || busy;
  }
  if ($("#post-feedback")) {
    const v = verified;
    if (!v)
      $("#post-feedback").innerHTML =
        '<div class="feedback"><strong>Public visibility verification</strong>Validate the URL to confirm Page ownership and public audience.</div>';
    else if (v.error)
      $("#post-feedback").innerHTML =
        `<div class="feedback error"><strong>PUBLIC VISIBILITY REQUIRED</strong>This post must be PUBLIC before you can continue. Please check its visibility settings and try again.<br>${esc(v.error)}<div class="next">${btn("Retry Verification", "verify", "refresh-cw")}</div></div>`;
    else
      $("#post-feedback").innerHTML =
        `<div class="feedback ${v.post.verified ? "success" : "warning"}"><strong>${v.post.verified ? "PUBLIC VISIBILITY VERIFIED" : "PUBLIC VISIBILITY REQUIRED"}</strong>${esc(v.post.detail)}${v.post.verified ? "" : `<div class="next">${btn("Retry Verification", "verify", "refresh-cw")}</div>`}</div>`;
  }
}
function paintLogs(rows, newestAtBottom = true) {
  const el = $("#terminal");
  if (!el) return;
  const near = el.scrollHeight - el.scrollTop - el.clientHeight < 35;
  const html = rows.length
    ? (newestAtBottom ? [...rows].reverse() : rows)
        .map(
          (x) =>
            `<div class="line ${esc(x.level)}"><time>[${esc(new Date(x.createdAt).toLocaleTimeString())}]</time> <span class="level">${esc(x.level.toUpperCase())}</span> ${x.operation ? `#${x.operation} · ` : ""}${esc(x.message)}</div>`,
        )
        .join("")
    : '<p class="empty">No activity logs yet.</p>';
  if (html !== el.innerHTML) {
    el.innerHTML = html;
    if (near && newestAtBottom) el.scrollTop = el.scrollHeight;
  }
}
function pages(el, prefix, n, total) {
  const max = Math.max(1, Math.min(500, Math.ceil(total / 20)));
  el.innerHTML = `<span class="subtle">${total} result${total !== 1 ? "s" : ""} · Page ${n} of ${max}</span><div class="actions">${btn("Previous", `${prefix}-prev`, "", "", n <= 1 ? "disabled" : "")}${btn("Next", `${prefix}-next`, "", "", n >= max ? "disabled" : "")}</div>`;
}
function logQuery() {
  return new URLSearchParams({
    q: $("#log-q")?.value || "",
    level: $("#log-level")?.value || "",
    page: logPage,
  });
}
async function loadLogs() {
  const seq = ++logSeq;
  try {
    const d = await api(`/logs?${logQuery()}`);
    if (seq !== logSeq || path !== "/logs") return;
    if (!d.items.length && logPage > 1) {
      logPage--;
      return loadLogs();
    }
    paintLogs(d.items, logPage === 1);
    pages($("#log-pager"), "log", d.page, d.total);
  } catch (e) {
    toast(e.message, true);
  }
}
async function loadJobs() {
  const seq = ++recordSeq,
    route = path;
  const q = new URLSearchParams({
    q: $("#job-q")?.value || "",
    status: route === "/cleanup" ? "success" : $("#job-status")?.value || "",
    sort: $("#job-sort")?.value || "newest",
    page: recordPage,
  });
  if (route === "/cleanup" && $("#job-status")) $("#job-status").hidden = true;
  try {
    const d = await api(`/jobs?${q}`);
    if (seq !== recordSeq || route !== path || !$("#job-results")) return;
    if (!d.items.length && recordPage > 1) {
      recordPage--;
      return loadJobs();
    }
    jobRows = d.items;
    $("#job-results").innerHTML = d.items.length
      ? `<table><thead><tr><th>Operation / Page</th><th>Post</th><th>Timing</th><th>Result / Verification</th><th>Actions</th></tr></thead><tbody>${d.items.map((x) => `<tr><td>#${x.number}<small>${esc(x.pageName)}</small></td><td><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">Source post</a>${x.resultId ? `<small><a href="https://www.facebook.com/${esc(x.resultId.replace("_", "/posts/"))}" target="_blank" rel="noopener noreferrer">${esc(x.resultId)}</a></small>` : ""}</td><td>${esc(fmt(x.endedAt || x.runAt))}<small>${x.duration !== undefined ? seconds(x.duration) : "Scheduled time"}</small></td><td>${statusPill(x.status)}<small>${x.verification === "public" ? "Public verified" : "Unverified"}${x.deletedAt ? " · Deleted from Facebook" : ""}</small>${x.error ? `<small>${esc(x.error)}</small>` : ""}</td><td><div class="actions">${x.status === "pending" ? btn("Edit", "edit-job", "", "", `data-id="${x._id}"`) + btn("Cancel", "cancel-job", "", "danger", `data-id="${x._id}"`) : route === "/cleanup" && x.resultId && !x.deletionStatus ? btn("Delete post", "delete-post", "trash-2", "danger", `data-id="${x._id}"`) : esc(x.deletionStatus === "unknown" || x.deletionStatus === "processing" ? "Check Facebook" : "—")}</div></td></tr>`).join("")}</tbody></table>`
      : '<p class="empty">No operations match this view.</p>';
    pages($("#job-pager"), "job", d.page, d.total);
  } catch (e) {
    toast(e.message, true);
  }
}
function navigate(url, push = true) {
  if (!(url in titles)) return;
  path = url;
  recordPage = logPage = 1;
  recordSeq++;
  logSeq++;
  if (push) history.pushState({}, "", url);
  closeMenu();
  render();
  window.scrollTo(0, 0);
}
function closeMenu() {
  $("#sidebar").classList.remove("open");
  $(".mobile-menu").setAttribute("aria-expanded", "false");
}
function setTheme(theme) {
  document.body.dataset.theme = theme;
  $("#theme-icon").src =
    `/assets/icons/${theme === "dark" ? "sun" : "moon"}.svg`;
  try {
    localStorage.setItem("fbp-theme", theme);
  } catch {}
}
function modal(title, body, withInput = false) {
  const d = $("#dialog");
  $("#dialog-body").innerHTML = `<h2>${esc(title)}</h2>${body}`;
  d.returnValue = "";
  d.querySelector("[value=confirm]").textContent = withInput
    ? "Confirm"
    : "Continue";
  d.showModal();
  return new Promise((resolve) =>
    d.addEventListener(
      "close",
      () =>
        resolve(
          d.returnValue === "confirm"
            ? ($("#modal-input")?.value ?? true)
            : false,
        ),
      { once: true },
    ),
  );
}
async function ask(title, text) {
  return modal(title, `<p>${esc(text)}</p>`);
}
async function refresh() {
  state = await api("/dashboard");
  paint();
  if ($("#job-results")) loadJobs();
  if (path === "/logs") loadLogs();
}
function clearUrl() {
  postUrl = "";
  verified = null;
  if ($("#post-url")) $("#post-url").value = "";
  controls();
}
function download() {
  const q = logQuery();
  q.delete("page");
  const a = document.createElement("a");
  a.href = `/api/logs/download?${q}`;
  a.click();
}
async function action(a, b) {
  if (a === "menu") {
    const on = $("#sidebar").classList.toggle("open");
    b.setAttribute("aria-expanded", String(on));
    return;
  }
  if (a === "theme") {
    setTheme(document.body.dataset.theme === "dark" ? "light" : "dark");
    return;
  }
  if (a === "download-logs") {
    download();
    return;
  }
  if (a === "log-prev" || a === "log-next") {
    logPage += a === "log-prev" ? -1 : 1;
    return loadLogs();
  }
  if (a === "job-prev" || a === "job-next") {
    recordPage += a === "job-prev" ? -1 : 1;
    return loadJobs();
  }
  if (a === "clear-url") {
    clearUrl();
    return;
  }
  if (a === "clear-form") {
    clearUrl();
    if ($("#token")) $("#token").value = "";
    if ($("#run-at")) $("#run-at").value = "";
    controls();
    return;
  }
  if (busy) return;
  busy = true;
  controls();
  let message = "",
    update = true;
  try {
    switch (a) {
      case "logout":
        if (
          await ask(
            "Sign out?",
            "You can sign back in to access your workspace.",
          )
        ) {
          await api("/logout", "POST", {});
          location.assign("/login");
        }
        return;
      case "token": {
        const input = $("#token");
        const token = input.value;
        try {
          const d = await api("/pages/token", "POST", { token });
          selected = d.page._id;
          verified = null;
          message = "Facebook Page connected.";
        } finally {
          input.value = "";
        }
        break;
      }
      case "oauth": {
        const d = await api("/oauth/start", "POST", {});
        location.assign(d.url);
        return;
      }
      case "clear-token":
        if ($("#token")?.value) {
          $("#token").value = "";
          return;
        }
        if (!activePage()) return;
        if (
          !(await ask(
            "Clear saved token?",
            "This removes the stored credential and disconnects the selected Page.",
          ))
        )
          return;
        await api("/pages/disconnect", "POST", { page: selected });
        verified = null;
        message = "Saved token cleared.";
        break;
      case "disconnect":
        if (
          !(await ask(
            "Disconnect this Page?",
            "The stored token will be removed. Queued operations require a connected Page.",
          ))
        )
          return;
        await api("/pages/disconnect", "POST", { page: b.dataset.id });
        if (b.dataset.id === selected) verified = null;
        message = "Page disconnected.";
        break;
      case "recheck":
        await api("/pages/recheck", "POST", { page: b.dataset.id });
        message = "Page credential verified.";
        break;
      case "verify": {
        if (!activePage() || !postUrl.trim()) return;
        const page = selected,
          url = postUrl;
        try {
          const { post } = await api("/verify", "POST", { page, url });
          if (page === selected && url === postUrl)
            verified = { page, url, post };
        } catch (e) {
          if (page === selected && url === postUrl)
            verified = { page, url, error: e.message };
          throw e;
        }
        break;
      }
      case "preview": {
        const p = verified?.post;
        if (!p) return;
        await modal(
          "Content preview",
          `<p>${esc(p.detail)}</p><div class="feedback preview-text">${esc(p.message || "Meta did not return a text preview for this post.")}</div><p><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Open source on Facebook</a></p>`,
        );
        return;
      }
      case "publish":
      case "schedule": {
        if (!verified?.post?.verified) return;
        const page = selected,
          url = postUrl,
          schedule = a === "schedule",
          value = $("#run-at")?.value;
        if (
          schedule &&
          (!value ||
            !Number.isFinite(+new Date(value)) ||
            +new Date(value) <= Date.now())
        )
          throw Error("Choose a future date and time.");
        if (
          !(await ask(
            schedule ? "Schedule this post?" : "Publish a link to this post?",
            schedule
              ? `The job is eligible on ${fmt(value)} and remains subject to verification and cooldowns.`
              : "This queues a real Facebook Page link post. Visibility will be checked again before the API call.",
          ))
        )
          return;
        const result = await api("/jobs", "POST", {
          page,
          url,
          ...(schedule ? { runAt: new Date(value).toISOString() } : {}),
        });
        message = `Operation #${result.number} ${schedule ? "scheduled" : "queued"}.`;
        break;
      }
      case "pause":
      case "resume":
      case "stop":
        if (
          a === "stop" &&
          !(await ask(
            "Stop publishing?",
            "This pauses publishing and cancels all pending operations. A running operation cannot be recalled.",
          ))
        )
          return;
        await api(`/control/${a}`, "POST", {});
        message =
          a === "pause"
            ? "Publishing paused."
            : a === "resume"
              ? "Publishing resumed."
              : "Pending operations cancelled.";
        break;
      case "speed":
        await api("/settings", "PATCH", { speed: b.dataset.speed });
        message = "Publishing speed updated.";
        break;
      case "custom-speed":
        await api("/settings", "PATCH", {
          speed: "custom",
          interval: Number($("#interval").value),
        });
        delete $("#interval").dataset.dirty;
        message = "Custom interval saved.";
        break;
      case "retention":
        await api("/settings", "PATCH", {
          retention: Number($("#retention").value),
        });
        delete $("#retention").dataset.dirty;
        message = "Retention saved.";
        break;
      case "clear-logs":
        if (
          !(await ask(
            "Clear local activity logs?",
            "This permanently removes stored logs only. It does not delete Facebook posts or operation history.",
          ))
        )
          return;
        await api("/logs", "DELETE");
        logPage = 1;
        message = "Local logs cleared.";
        break;
      case "refresh-logs":
        message = "Activity logs refreshed.";
        break;
      case "edit-job": {
        const j = jobRows.find((x) => x._id === b.dataset.id);
        if (!j) return;
        const d = new Date(j.runAt);
        const dateValue = new Date(+d - d.getTimezoneOffset() * 60000)
          .toISOString()
          .slice(0, 16);
        const v = await modal(
          `Edit operation #${j.number}`,
          `<label>New date and time (local)<input id="modal-input" type="datetime-local" value="${dateValue}"></label>`,
          true,
        );
        if (!v) return;
        await api(`/jobs/${j._id}`, "PATCH", {
          runAt: new Date(v).toISOString(),
        });
        message = "Schedule updated.";
        break;
      }
      case "cancel-job":
        if (
          !(await ask(
            "Cancel this operation?",
            "The pending operation will not be published.",
          ))
        )
          return;
        await api(`/jobs/${b.dataset.id}`, "DELETE");
        message = "Operation cancelled.";
        break;
      case "delete-post": {
        const j = jobRows.find((x) => x._id === b.dataset.id);
        if (!j?.resultId) return;
        const typed = await modal(
          "Permanently delete this Facebook post?",
          `<p>Page: ${esc(j.pageName)}<br>Facebook post ID: <strong>${esc(j.resultId)}</strong></p><label>Type the exact post ID to confirm<input id="modal-input" autocomplete="off"></label>`,
          true,
        );
        if (typed === false) return;
        if (typed !== j.resultId)
          throw Error("The confirmation ID does not match.");
        await api(`/jobs/${j._id}/delete-post`, "POST", { confirm: typed });
        message = "Facebook post deletion confirmed.";
        break;
      }
      default:
        update = false;
    }
    if (update) await refresh();
    if (message) toast(message);
  } catch (e) {
    toast(e.message, true);
  } finally {
    busy = false;
    controls();
  }
}
document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-nav]");
  if (
    nav &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.shiftKey &&
    !e.altKey &&
    e.button === 0
  ) {
    e.preventDefault();
    navigate(nav.getAttribute("href"));
    return;
  }
  const b = e.target.closest("[data-action]");
  if (b && !b.disabled) action(b.dataset.action, b);
  else if (!e.target.closest("#sidebar") && !e.target.closest(".mobile-menu"))
    closeMenu();
});
document.addEventListener("input", (e) => {
  const id = e.target.id;
  if (id === "post-url") {
    postUrl = e.target.value;
    verified = null;
  }
  if (id === "interval" || id === "retention") e.target.dataset.dirty = "true";
  if (["token", "post-url", "run-at"].includes(id)) controls();
});
document.addEventListener("change", (e) => {
  if (e.target.id === "page-select") {
    selected = e.target.value;
    verified = null;
    paint();
  }
  if (e.target.id === "log-level") {
    logPage = 1;
    loadLogs();
  }
  if (["job-status", "job-sort"].includes(e.target.id)) {
    recordPage = 1;
    loadJobs();
  }
});
document.addEventListener("submit", (e) => {
  if (e.target.id === "job-filter") {
    e.preventDefault();
    recordPage = 1;
    loadJobs();
  }
  if (e.target.id === "log-filter") {
    e.preventDefault();
    logPage = 1;
    loadLogs();
  }
});
window.addEventListener("popstate", () => navigate(location.pathname, false));
try {
  setTheme(localStorage.getItem("fbp-theme") || "light");
} catch {
  setTheme("light");
}
render();
refresh().catch((e) => toast(e.message, true));
const oauth = new URLSearchParams(location.search).get("oauth");
if (oauth) {
  toast(
    oauth === "connected"
      ? "Meta OAuth connected your Pages."
      : "No Pages were connected. Check Meta permissions or use a Page token.",
    oauth !== "connected",
  );
  history.replaceState({}, "", location.pathname);
}
stream = new EventSource("/api/stream");
stream.addEventListener("dashboard", (e) => {
  streamOk = true;
  state = JSON.parse(e.data);
  paint();
  clearTimeout(tableTimer);
  tableTimer = setTimeout(() => {
    if ($("#job-results")) loadJobs();
    if (path === "/logs" && logPage === 1) loadLogs();
  }, 250);
});
for (const event of ["error", "degraded"])
  stream.addEventListener(event, () => {
    streamOk = false;
    paint();
  });
stream.addEventListener("expired", () => location.assign("/login"));
setInterval(() => {
  paintCounter();
  if ($("#next-at")) {
    const next = Math.max(
      +new Date(state.settings.nextAt || 0),
      +new Date(activePage()?.nextAt || 0),
    );
    if (!state.settings.paused && next <= Date.now())
      $("#next-at").textContent = "Now";
  }
}, 1000);
