// Front end. Schedule and tasks live in localStorage;
// only the assistant talks to the server (/api/chat).
"use strict";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

// Trusted, constant SVG markup only.
const ICONS = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7"/></svg>',
};
function icon(name) {
  const s = document.createElement("span");
  s.className = "ico";
  s.innerHTML = ICONS[name];
  return s;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(c);
  return node;
}

function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// ---------- Dates ----------
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function addDays(d, n) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const mondayOf = (d) => addDays(d, -((d.getDay() + 6) % 7));
const daysFromToday = (s) => Math.round((parseYmd(s) - startOfDay(new Date())) / 864e5);
function minutes(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}
const nowMinutes = () => new Date().getHours() * 60 + new Date().getMinutes();
function fmtTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
// "8:00 – 9:45 AM" when both are in the same half of the day.
function fmtRange(a, b) {
  const s = fmtTime(a), e = fmtTime(b);
  const sp = s.match(/^(.*?)\s?([AP]M)$/i), ep = e.match(/^(.*?)\s?([AP]M)$/i);
  if (sp && ep && sp[2] === ep[2]) return `${sp[1]}–${e}`;
  return `${s}–${e}`;
}
const fmtHour = (h) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" });
const shortDate = (d) => d.toLocaleDateString([], { month: "short", day: "numeric" });
function dayLabel(n, d) {
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  return n > 1 && n < 7 ? DAYS[d.getDay()] : shortDate(d);
}
// For task rows: "Today", "Tomorrow", "Fri, Nov 28", "2 days late"
function dueInfo(s) {
  const n = daysFromToday(s);
  const d = parseYmd(s);
  if (n < 0) return { text: n === -1 ? "Yesterday" : `${-n} days late`, cls: "pill overdue" };
  if (n === 0) return { text: "Today", cls: "pill today" };
  if (n === 1) return { text: "Tomorrow", cls: "" };
  return { text: d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }), cls: "" };
}

// =====================================================================
// State
// =====================================================================
let schedule = load("hr_schedule", []); // [{id, name, day, start, end, room}]
let tasks = load("hr_tasks", []); // [{id, title, cls, due, priority, done, doneAt, created}]
let weekOffset = 0;
let query = "";
let currentView = "home";
let justDone = null; // id of the task just checked off, for a small animation

const PRIORITY_RANK = { high: 0, medium: 1, low: 2, "": 3 };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const byDueThenPriority = (a, b) =>
  (a.due || "9999").localeCompare(b.due || "9999") ||
  PRIORITY_RANK[a.priority || ""] - PRIORITY_RANK[b.priority || ""] ||
  a.created - b.created;

function saveTasks() {
  save("hr_tasks", tasks);
  renderAll();
}
function toggleTask(t) {
  t.done = !t.done;
  t.doneAt = t.done ? Date.now() : undefined;
  justDone = t.done ? t.id : null;
  saveTasks();
  justDone = null;
}

// =====================================================================
// Navigation
// =====================================================================
const TITLES = { home: "Home", tasks: "Tasks", calendar: "Calendar", assistant: "AI", settings: "Settings", admin: "Admin" };
let isAdmin = false;

function showView(name) {
  if (!TITLES[name] || (name === "admin" && !isAdmin)) name = "home";
  currentView = name;
  for (const v of Object.keys(TITLES)) $(`#view-${v}`).hidden = v !== name;
  for (const b of $$(".nav-item[data-view]")) {
    if (b.dataset.view === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  document.title = TITLES[name];
  closeMenu();
  renderAll();
  if (name === "assistant") {
    $("#chat-input").focus();
    scrollChat();
  }
  if (name === "admin") loadCodes();
}

for (const b of $$("[data-view]")) b.addEventListener("click", () => (location.hash = b.dataset.view));
for (const b of $$("[data-go]")) b.addEventListener("click", () => (location.hash = b.dataset.go));
window.addEventListener("hashchange", () => showView(location.hash.slice(1)));

async function signOut() {
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  location.href = "/login";
}
for (const b of $$(".sign-out")) b.addEventListener("click", signOut);

// ---- Account menu ----
const menu = $("#account-menu");
const accountBtn = $("#account-btn");
function closeMenu() {
  menu.hidden = true;
  accountBtn.setAttribute("aria-expanded", "false");
}
accountBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  menu.hidden = !menu.hidden;
  accountBtn.setAttribute("aria-expanded", String(!menu.hidden));
});
document.addEventListener("click", (e) => {
  if (!menu.hidden && !menu.contains(e.target)) closeMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMenu();
});

function renderAll() {
  const open = tasks.filter((t) => !t.done).length;
  $("#task-badge").textContent = open ? String(open) : "";
  for (const p of $$(".week-pill")) p.textContent = weekTitle();
  if (currentView === "home") {
    renderWeek($("#home-week"), { hourH: 36, labelEvery: 4 });
    renderMyTasks();
  }
  if (currentView === "calendar") {
    renderWeek($("#cal-week"), { hourH: 52, labelEvery: 1 });
    renderUpcoming();
  }
  if (currentView === "tasks") renderTasks();
}

// =====================================================================
// Home: My Tasks
// =====================================================================
function taskRow(t, full = false) {
  const due = t.due ? dueInfo(t.due) : null;
  return el("li", { class: "trow" + (full ? " task" : "") + (t.done ? " done" : "") },
    el("button", {
      class: "check" + (t.id === justDone ? " just-done" : ""),
      role: "checkbox",
      "aria-checked": String(!!t.done),
      "aria-label": `Mark "${t.title}" ${t.done ? "not done" : "done"}`,
      onclick: () => toggleTask(t),
    }, icon("check")),
    full
      ? el("div", { class: "task-main" }, el("div", { class: "trow-title" }, t.title), t.cls ? el("div", { class: "task-meta" }, t.cls) : null)
      : el("div", { class: "trow-title" }, t.title, t.cls ? el("span", { class: "trow-sub" }, t.cls) : null),
    full ? (t.priority ? el("span", { class: `prio ${t.priority}` }, cap(t.priority)) : el("span")) : null,
    due ? el("span", { class: `when ${t.done ? "" : due.cls}` }, due.text) : el("span"),
    full ? el("button", {
      class: "icon-btn danger",
      title: "Delete",
      "aria-label": `Delete "${t.title}"`,
      onclick: () => {
        tasks = tasks.filter((x) => x.id !== t.id);
        saveTasks();
      },
    }, icon("x")) : null);
}

function renderMyTasks() {
  const list = $("#home-tasks");
  const open = tasks.filter((t) => !t.done).sort(byDueThenPriority).slice(0, 5);
  if (!open.length) {
    list.replaceChildren(el("li", { class: "empty" }, tasks.length ? "All caught up." : "No tasks yet."));
    return;
  }
  list.replaceChildren(...open.map((t) => taskRow(t)));
}

// =====================================================================
// Calendar
// =====================================================================
function weekTitle() {
  if (weekOffset === 0) return "This Week";
  if (weekOffset === 1) return "Next Week";
  if (weekOffset === -1) return "Last Week";
  const start = addDays(mondayOf(new Date()), weekOffset * 7);
  return `Week of ${shortDate(start)}`;
}

function renderWeek(container, { hourH, labelEvery }) {
  const start = addDays(mondayOf(new Date()), weekOffset * 7);
  const days = [...Array(7)].map((_, i) => addDays(start, i));
  const todayStr = ymd(new Date());
  const nowMin = nowMinutes();

  let minH = 8, maxH = 20;
  for (const c of schedule) {
    minH = Math.min(minH, Math.floor(minutes(c.start) / 60));
    maxH = Math.max(maxH, Math.ceil(minutes(c.end) / 60));
  }
  minH = Math.floor(minH / labelEvery) * labelEvery;
  const height = (maxH - minH) * hourH;

  const head = el("div", { class: "wk-row" }, el("div"),
    days.map((d) => el("div", { class: "wk-day" + (ymd(d) === todayStr ? " today" : "") },
      SHORT[d.getDay()], el("br"), shortDate(d))));

  const dueByDay = days.map((d) => tasks.filter((t) => !t.done && t.due === ymd(d)).sort(byDueThenPriority));
  const dueRow = dueByDay.some((l) => l.length)
    ? el("div", { class: "wk-row wk-due" }, el("div", { class: "wk-label" }, "Due"),
        dueByDay.map((list) => el("div", {},
          list.slice(0, 2).map((t) => el("button", {
            class: "due-chip" + (t.due < todayStr ? " overdue" : ""),
            title: `${t.title}${t.cls ? " · " + t.cls : ""} (due)`,
            onclick: () => (location.hash = "tasks"),
          }, el("span", {}, t.title))),
          list.length > 2 ? el("span", { class: "due-more" }, `+${list.length - 2} more`) : null)))
    : null;

  const hoursCol = el("div", { class: "wk-hours" });
  for (let h = minH; h < maxH; h += labelEvery) hoursCol.append(el("span", { style: `top:${(h - minH) * hourH}px` }, fmtHour(h)));

  const cols = days.map((d) => {
    const isToday = ymd(d) === todayStr;
    const col = el("div", { class: "wk-col" + (isToday ? " today" : "") });
    for (const c of schedule.filter((x) => Number(x.day) === d.getDay())) {
      const s = minutes(c.start), e = minutes(c.end);
      const isNow = isToday && s <= nowMin && nowMin < e;
      const isPast = startOfDay(d) < startOfDay(new Date()) || (isToday && e <= nowMin);
      const h = Math.max(((e - s) / 60) * hourH - 3, 26);
      col.append(el("div", {
        class: "wk-block" + (isNow ? " now" : "") + (isPast ? " past" : ""),
        style: `top:${((s - minH * 60) / 60) * hourH + 1}px;height:${h}px`,
        title: `${c.name} · ${fmtRange(c.start, c.end)}${c.room ? " · " + c.room : ""}`,
      },
        el("div", { class: "wk-name" }, c.name),
        h >= 40 ? el("div", { class: "wk-time" }, fmtRange(c.start, c.end)) : null,
        h >= 70 && c.room ? el("div", { class: "wk-time" }, c.room) : null));
    }
    if (isToday && nowMin >= minH * 60 && nowMin <= maxH * 60) {
      col.append(el("div", { class: "wk-now", style: `top:${((nowMin - minH * 60) / 60) * hourH}px` }));
    }
    return col;
  });

  const grid = el("div", { class: "wk", style: `--line:${hourH * labelEvery}px` }, head, dueRow,
    el("div", { class: "wk-row wk-body", style: `height:${height}px` }, hoursCol, cols));
  const parts = [grid];
  if (!schedule.length) {
    parts.push(el("div", { class: "week-empty" }, "No classes yet.",
      el("button", { class: "btn", onclick: openScheduleEditor }, "Add your schedule")));
  }
  container.replaceChildren(...parts);

  // On narrow screens, scroll today's column into view.
  const todayCol = grid.querySelector(".wk-day.today");
  if (todayCol && grid.scrollWidth > grid.clientWidth) grid.scrollLeft = todayCol.offsetLeft - 70;
}

for (const b of $$("[data-week]")) {
  b.addEventListener("click", () => {
    const n = Number(b.dataset.week);
    weekOffset = n === 0 ? 0 : weekOffset + n;
    renderAll();
  });
}

// Next class occurrences from now, over the coming week.
function renderUpcoming() {
  const list = $("#upcoming");
  const out = [];
  const nowMin = nowMinutes();
  for (let off = 0; off < 7 && out.length < 8; off++) {
    const d = addDays(new Date(), off);
    for (const c of schedule.filter((x) => Number(x.day) === d.getDay()).sort((a, b) => minutes(a.start) - minutes(b.start))) {
      if (off === 0 && minutes(c.end) <= nowMin) continue;
      if (out.length < 8) out.push({ c, off, d, now: off === 0 && minutes(c.start) <= nowMin });
    }
  }
  if (!out.length) {
    list.replaceChildren(el("li", { class: "empty" }, schedule.length ? "Nothing else this week." : "No classes yet. Use Edit schedule to add them."));
    return;
  }
  list.replaceChildren(...out.map(({ c, off, d, now }) =>
    el("li", { class: "trow" },
      el("span", { class: "time-tag" + (now ? " now" : "") }, now ? "Now" : fmtTime(c.start)),
      el("div", { class: "trow-title" }, c.name, el("span", { class: "trow-sub" }, [c.room, fmtRange(c.start, c.end)].filter(Boolean).join(" · "))),
      el("span", { class: "when" + (off === 0 ? " pill today" : "") }, dayLabel(off, d)))));
}

// ---- Schedule editor ----
const dialog = $("#schedule-dialog");

function scheduleRow(c) {
  const daySelect = el("select", { name: "day", "aria-label": "Day" }, DAYS.map((d, i) => el("option", { value: i }, d)));
  daySelect.value = String(c.day);
  const row = el("div", { class: "sched-row", "data-id": c.id },
    el("input", { type: "text", name: "name", value: c.name, placeholder: "e.g. Biology", maxlength: 60, class: "sched-name", "aria-label": "Class name" }),
    daySelect,
    el("input", { type: "time", name: "start", value: c.start, "aria-label": "Start time" }),
    el("input", { type: "time", name: "end", value: c.end, "aria-label": "End time" }),
    el("input", { type: "text", name: "room", value: c.room || "", placeholder: "Room", maxlength: 30, "aria-label": "Room" }),
    el("button", { type: "button", class: "icon-btn danger", title: "Remove", "aria-label": "Remove class", onclick: () => row.remove() }, icon("x")));
  return row;
}

function openScheduleEditor() {
  const rows = $("#schedule-rows");
  rows.replaceChildren(...[...schedule].sort((a, b) => a.day - b.day || minutes(a.start) - minutes(b.start)).map(scheduleRow));
  if (!schedule.length) rows.append(scheduleRow({ id: uid(), name: "", day: 1, start: "08:00", end: "08:50", room: "" }));
  $("#schedule-error").textContent = "";
  dialog.showModal();
}
for (const b of $$(".edit-schedule")) b.addEventListener("click", openScheduleEditor);

$("#add-class").addEventListener("click", () => {
  const rows = $("#schedule-rows");
  const last = rows.lastElementChild;
  const v = (n) => last.querySelector(`[name="${n}"]`).value;
  // Copy the previous row (next day) for quick entry of repeating classes.
  const prev = last ? { name: v("name"), start: v("start"), end: v("end"), room: v("room"), day: (Number(v("day")) + 1) % 7 } : {};
  const row = scheduleRow({ id: uid(), name: "", day: 1, start: "08:00", end: "08:50", room: "", ...prev });
  rows.append(row);
  row.querySelector('[name="name"]').focus();
});

$("#save-schedule").addEventListener("click", (e) => {
  const next = [];
  for (const row of $("#schedule-rows").children) {
    const get = (n) => row.querySelector(`[name="${n}"]`).value.trim();
    const name = get("name");
    if (!name) continue;
    const start = get("start"), end = get("end");
    if (!start || !end || minutes(end) <= minutes(start)) {
      e.preventDefault();
      $("#schedule-error").textContent = `"${name}" needs an end time after its start time.`;
      return;
    }
    next.push({ id: row.dataset.id, name, day: Number(get("day")), start, end, room: get("room") });
  }
  schedule = next;
  save("hr_schedule", schedule);
  renderClassNames();
  renderAll();
});

// =====================================================================
// Tasks page
// =====================================================================
function renderClassNames() {
  const names = [...new Set([...schedule.map((c) => c.name), ...tasks.map((t) => t.cls).filter(Boolean)])].sort();
  $("#class-names").replaceChildren(...names.map((n) => el("option", { value: n })));
}

const GROUPS = [
  ["overdue", "Overdue"],
  ["today", "Due today"],
  ["week", "Next 7 days"],
  ["later", "Later"],
  ["nodate", "No date"],
  ["done", "Done"],
];

function groupOf(t, today, weekEnd) {
  if (t.done) return "done";
  if (!t.due) return "nodate";
  if (t.due < today) return "overdue";
  if (t.due === today) return "today";
  if (t.due <= weekEnd) return "week";
  return "later";
}

function renderTasks() {
  const today = ymd(new Date());
  const weekEnd = ymd(addDays(new Date(), 7));
  const q = query.trim().toLowerCase();
  const shown = q ? tasks.filter((t) => `${t.title} ${t.cls}`.toLowerCase().includes(q)) : tasks;

  const buckets = Object.fromEntries(GROUPS.map(([k]) => [k, []]));
  for (const t of shown) buckets[groupOf(t, today, weekEnd)].push(t);
  for (const list of Object.values(buckets)) list.sort(byDueThenPriority);
  buckets.done.sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));

  const container = $("#task-groups");
  container.replaceChildren();
  if (q) {
    container.append(el("div", { class: "search-note" }, `Results for “${query.trim()}”`,
      el("button", { class: "btn ghost", onclick: () => { query = ""; $("#search").value = ""; renderTasks(); } }, "Clear")));
  }
  if (!shown.length) {
    container.append(el("div", { class: "empty" }, q ? "No matching tasks." : "No tasks yet. Add one above."));
    return;
  }
  for (const [key, label] of GROUPS) {
    const list = buckets[key];
    if (!list.length) continue;
    container.append(el("section", { class: `group group-${key}` },
      el("h3", {}, `${label} · ${list.length}`),
      el("ul", { class: "rows" }, list.map((t) => taskRow(t, true)))));
  }
}

$("#add-task").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const title = f.title.value.trim();
  if (!title) return;
  tasks.push({ id: uid(), title, cls: f.cls.value.trim(), due: f.due.value || "", priority: f.priority.value, done: false, created: Date.now() });
  saveTasks();
  renderClassNames();
  f.title.value = "";
  f.title.focus();
});

$("#search").addEventListener("input", (e) => {
  query = e.target.value;
  if (currentView !== "tasks" && query.trim()) location.hash = "tasks";
  else renderTasks();
});

// =====================================================================
// AI
// =====================================================================
let chat = JSON.parse(sessionStorage.getItem("hr_chat") || "[]"); // [{role, content}]
let sending = false;

const SUGGESTIONS = [
  "Explain photosynthesis simply",
  "Quiz me on Spanish verbs, one at a time",
  "Break my history essay into steps",
  "Help me plan my week",
];

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function inline(s) {
  // s is already escaped. Handles `code`, **bold**, *italic* and _italic_.
  return s
    .split(/(`[^`]+`)/g)
    .map((part) =>
      part.startsWith("`") && part.endsWith("`") && part.length > 1
        ? `<code>${part.slice(1, -1)}</code>`
        : part
            .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
            .replace(/(^|[\s(])\*(\S(?:.*?\S)?)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>")
            .replace(/(^|[\s(])_(\S(?:.*?\S)?)_(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>"),
    )
    .join("");
}

// Tiny, safe Markdown renderer: everything is escaped before any tags are added.
function renderMarkdown(text) {
  const lines = escapeHtml(text).split("\n");
  let html = "", list = null, para = [], code = null;
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join("<br>"))}</p>`; para = []; } };
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const line of lines) {
    if (code !== null) {
      if (line.trim().startsWith("```")) { html += `<pre><code>${code.join("\n")}</code></pre>`; code = null; }
      else code.push(line);
      continue;
    }
    if (line.trim().startsWith("```")) { flushPara(); closeList(); code = []; continue; }
    let m;
    if ((m = line.match(/^\s*#{1,6}\s+(.*)$/))) { flushPara(); closeList(); html += `<h4>${inline(m[1])}</h4>`; continue; }
    if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) { flushPara(); if (list !== "ul") { closeList(); html += "<ul>"; list = "ul"; } html += `<li>${inline(m[1])}</li>`; continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { flushPara(); if (list !== "ol") { closeList(); html += "<ol>"; list = "ol"; } html += `<li>${inline(m[1])}</li>`; continue; }
    if (!line.trim()) { flushPara(); closeList(); continue; }
    closeList();
    para.push(line);
  }
  if (code !== null) html += `<pre><code>${code.join("\n")}</code></pre>`;
  flushPara();
  closeList();
  return html;
}

function message(role, content, { previews = [], imageCount = 0 } = {}) {
  const bubble = el("div", { class: "bubble" });
  if (role === "user") {
    if (previews.length) {
      bubble.append(el("div", { class: "msg-images" }, previews.map((src) => el("img", { src, alt: "Attached image" }))));
    } else if (imageCount) {
      bubble.append(el("span", { class: "msg-images-note" }, `📷 ${imageCount} image${imageCount > 1 ? "s" : ""} attached`));
    }
    if (content) bubble.append(document.createTextNode(content));
  } else bubble.innerHTML = renderMarkdown(content);
  return el("div", { class: `msg ${role}` }, bubble);
}

// ---------- Image attachments ----------
// Images are shrunk in the browser before upload: smaller images cost far fewer
// tokens. The server re-checks the size and enforces a daily allowance per person.
let pending = []; // [{ dataUrl: string | null while processing }]
let imageQuota = { limit: 0, used: 0, remaining: 0, perMessage: 3, maxDim: 1024, maxBytes: 700000 };

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, done: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file couldn't be opened as an image."));
    };
    img.src = url;
  });
}

async function downscale(file) {
  const { img, done } = await loadImage(file);
  try {
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    if (!w0 || !h0) throw new Error("That file couldn't be opened as an image.");
    const scale = Math.min(1, imageQuota.maxDim / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; // transparent PNGs would otherwise turn black as JPEG
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    for (const q of [0.82, 0.7, 0.55, 0.4]) {
      const dataUrl = canvas.toDataURL("image/jpeg", q);
      if ((dataUrl.length - 23) * 0.75 <= imageQuota.maxBytes) return dataUrl;
    }
    throw new Error("That image is too detailed to send. Try cropping it.");
  } finally {
    done();
  }
}

const slotsLeft = () => Math.min(imageQuota.perMessage, imageQuota.remaining) - pending.length;

function chatNotice(text) {
  const m = message("assistant", "");
  m.classList.add("error");
  m.querySelector(".bubble").textContent = text;
  $("#chat-log").append(m);
  scrollChat();
}

function renderAttachments() {
  const tray = $("#chat-attachments");
  tray.replaceChildren(
    ...pending.map((p) =>
      el("div", { class: `thumb${p.dataUrl ? "" : " loading"}` },
        p.dataUrl ? el("img", { src: p.dataUrl, alt: "Image to send" }) : "",
        el("button", { type: "button", "aria-label": "Remove image", onclick: () => { pending = pending.filter((q) => q !== p); renderAttachments(); } }, "×"))),
    el("span", { class: "quota" }, `${Math.max(0, imageQuota.remaining - pending.length)} of ${imageQuota.limit} image uploads left today`),
  );
  tray.hidden = pending.length === 0;
  const attach = $("#chat-attach");
  attach.disabled = sending || slotsLeft() <= 0;
  attach.title = imageQuota.remaining <= 0
    ? `You've used all ${imageQuota.limit} image uploads for today`
    : pending.length >= imageQuota.perMessage
      ? `Up to ${imageQuota.perMessage} images per message`
      : `Attach images (${imageQuota.remaining - pending.length} left today)`;
  $("#chat-send").disabled = sending || pending.some((p) => !p.dataUrl);
}

async function refreshImageQuota() {
  try {
    const res = await fetch("/api/chat/images");
    if (res.ok) imageQuota = { ...imageQuota, ...(await res.json()) };
  } catch {
    // offline: keep the last known numbers
  }
  renderAttachments();
}

function addFiles(files) {
  const images = [...files].filter((f) => f.type.startsWith("image/"));
  if (!images.length) return;
  const room = slotsLeft();
  if (room <= 0) {
    chatNotice(imageQuota.remaining <= 0
      ? `You've used all ${imageQuota.limit} image uploads for today. They reset tomorrow.`
      : `You can attach up to ${imageQuota.perMessage} images per message.`);
    return;
  }
  for (const file of images.slice(0, room)) {
    const p = { dataUrl: null };
    pending.push(p);
    downscale(file)
      .then((url) => { p.dataUrl = url; })
      .catch((err) => {
        pending = pending.filter((q) => q !== p);
        chatNotice(err.message);
      })
      .finally(renderAttachments);
  }
  if (images.length > room) chatNotice(`Only ${room} more image${room > 1 ? "s" : ""} could be added. The rest were skipped.`);
  renderAttachments();
}

// Keeps image previews out of sessionStorage (they'd fill it quickly).
const saveChat = () => sessionStorage.setItem("hr_chat", JSON.stringify(chat.map(({ previews, ...m }) => m)));

function scrollChat() {
  const log = $("#chat-log");
  log.scrollTop = log.scrollHeight;
}

function renderChat() {
  const log = $("#chat-log");
  log.replaceChildren();
  if (!chat.length) {
    log.append(el("div", { class: "welcome" },
      el("h3", {}, "How can I help?"),
      el("p", {}, "Explain a topic, quiz you, break down an assignment, or plan your week."),
      el("div", { class: "suggestions" }, SUGGESTIONS.map((s) => el("button", { class: "chip", type: "button", onclick: () => send(s) }, s)))));
    return;
  }
  for (const m of chat) log.append(message(m.role, m.content, m));
  scrollChat();
}

async function send(text) {
  text = text.trim();
  if (sending || pending.some((p) => !p.dataUrl)) return;
  if (!text && !pending.length) return;
  sending = true;
  const input = $("#chat-input");
  const attached = pending;
  pending = [];
  renderAttachments();
  input.value = "";
  autosize();

  const entry = { role: "user", content: text };
  if (attached.length) {
    entry.imageCount = attached.length;
    entry.previews = attached.map((p) => p.dataUrl);
  }
  chat.push(entry);
  const outgoing = chat.map(({ previews, ...m }) => m);
  if (attached.length) outgoing[outgoing.length - 1].images = attached.map((p) => ({ data: p.dataUrl.split(",")[1] }));
  renderChat();
  const bubble = el("div", { class: "bubble" }, el("span", { class: "dots", "aria-label": "Thinking" }, el("i"), el("i"), el("i")));
  $("#chat-log").append(el("div", { class: "msg assistant" }, bubble));
  scrollChat();

  let answer = "";
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: outgoing,
        today: new Date().toLocaleString([], { weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }),
      }),
    });
    if (res.status === 401) {
      location.href = "/login";
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Something went wrong.");
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      answer += decoder.decode(value, { stream: true });
      bubble.innerHTML = renderMarkdown(answer);
      scrollChat();
    }
    if (!answer.trim()) throw new Error("No reply. Please try again.");
    chat.push({ role: "assistant", content: answer });
    saveChat();
  } catch (err) {
    // Roll back the unanswered question so the conversation stays valid,
    // and put the text and images back so it can be re-sent as is.
    chat.pop();
    renderChat();
    chatNotice(err.message);
    input.value = text;
    autosize();
    if (attached.length && !pending.length) pending = attached;
  } finally {
    sending = false;
    if (attached.length) refreshImageQuota();
    else renderAttachments();
    input.focus();
  }
}

function autosize() {
  const t = $("#chat-input");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 160) + "px";
}

$("#chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  send($("#chat-input").value);
});
$("#chat-input").addEventListener("input", autosize);
$("#chat-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send(e.target.value);
  }
});
$("#new-chat").addEventListener("click", () => {
  if (sending) return;
  chat = [];
  pending = [];
  sessionStorage.removeItem("hr_chat");
  renderChat();
  renderAttachments();
});
// Pasting a screenshot into the message box attaches it.
$("#chat-input").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  e.preventDefault();
  addFiles(files);
});
$("#chat-attach").addEventListener("click", () => $("#chat-file").click());
$("#chat-file").addEventListener("change", (e) => {
  addFiles(e.target.files);
  e.target.value = "";
});
refreshImageQuota();

// =====================================================================
// Admin: access codes (only shown to the admin code's session)
// =====================================================================
let codes = [];
let codeStorage = { readonly: false };
let editingId = null;

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    location.href = "/login";
    throw new Error("Signed out.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function adminMsg(text, kind = "") {
  const m = $("#admin-msg");
  m.textContent = text;
  m.className = `form-msg ${kind}`;
}

function relTime(iso) {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  if (days < 14) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

async function loadCodes() {
  try {
    const data = await api("GET", "/api/admin/codes");
    codes = data.codes;
    codeStorage = data.storage;
    renderCodes();
    if (codeStorage.readonly) {
      adminMsg("Read-only for now: CODES_TABLE isn't set, so these come from ACCESS_CODES. Finish the AWS setup to edit them here.", "warn");
    }
  } catch (err) {
    adminMsg(err.message, "error");
  }
}

function copyButton(text) {
  const btn = el("button", { class: "icon-btn", title: "Copy code", "aria-label": "Copy code" }, icon("copy"));
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      btn.replaceChildren(icon("check"));
      btn.classList.add("copied");
      setTimeout(() => { btn.replaceChildren(icon("copy")); btn.classList.remove("copied"); }, 1200);
    } catch {
      adminMsg("Couldn't copy. Select the code and copy it manually.", "error");
    }
  });
  return btn;
}

function codeRow(c) {
  const ro = codeStorage.readonly;
  if (editingId === c.id) {
    const label = el("input", { type: "text", value: c.label || "", maxlength: 40, placeholder: "Name", "aria-label": "Name" });
    const code = el("input", { type: "text", value: c.code, maxlength: 64, "aria-label": "Code", autocomplete: "off", spellcheck: "false" });
    const save = async () => {
      try {
        await api("PATCH", `/api/admin/codes/${c.id}`, { label: label.value, code: code.value });
        editingId = null;
        adminMsg(code.value.trim() !== c.code ? "Saved. Anyone using the old code will be signed out." : "Saved.", "ok");
        await loadCodes();
      } catch (err) {
        adminMsg(err.message, "error");
      }
    };
    for (const input of [label, code]) {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") save();
        if (e.key === "Escape") { editingId = null; renderCodes(); }
      });
    }
    setTimeout(() => label.focus(), 0);
    return el("li", { class: "code-edit" }, label, code,
      el("button", { class: "btn primary", onclick: save }, "Save"),
      el("button", { class: "btn ghost", onclick: () => { editingId = null; renderCodes(); } }, "Cancel"));
  }
  return el("li", { class: "trow code-row" },
    el("div", { class: "code-main" },
      el("div", { class: "code-label" + (c.label ? "" : " unnamed") }, c.label || "Unnamed"),
      el("div", { class: "code-meta" }, [c.createdAt ? `Added ${new Date(c.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })}` : null, `Last sign-in ${relTime(c.lastUsedAt)}`].filter(Boolean).join(" · "))),
    el("code", { class: "code-chip" }, c.code),
    el("div", { class: "code-actions" },
      copyButton(c.code),
      ro ? null : el("button", { class: "icon-btn", title: "Edit", "aria-label": `Edit ${c.label || "code"}`, onclick: () => { editingId = c.id; renderCodes(); } }, icon("edit")),
      ro ? null : el("button", {
        class: "icon-btn danger",
        title: "Remove",
        "aria-label": `Remove ${c.label || "code"}`,
        onclick: async () => {
          if (!confirm(`Remove the code for ${c.label || "this person"}? They'll be signed out within about a minute.`)) return;
          try {
            await api("DELETE", `/api/admin/codes/${c.id}`);
            adminMsg(`Removed ${c.label || "the code"}.`, "ok");
            await loadCodes();
          } catch (err) {
            adminMsg(err.message, "error");
          }
        },
      }, icon("trash"))));
}

function renderCodes() {
  $("#code-count").textContent = `${codes.length} code${codes.length === 1 ? "" : "s"}`;
  for (const input of $("#add-code").elements) input.disabled = codeStorage.readonly;
  const list = $("#code-list");
  if (!codes.length) {
    list.replaceChildren(el("li", { class: "empty" }, "No access codes yet. Only the admin code can sign in."));
    return;
  }
  list.replaceChildren(...codes.map(codeRow));
}

$("#add-code").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  try {
    const { code } = await api("POST", "/api/admin/codes", { label: f.label.value, code: f.code.value });
    f.label.value = "";
    f.code.value = "";
    adminMsg(`Added ${code.label || "a code"}: ${code.code}`, "ok");
    await loadCodes();
  } catch (err) {
    adminMsg(err.message, "error");
  }
});

// =====================================================================
// Boot
// =====================================================================
renderClassNames();
renderChat();
showView(location.hash.slice(1));
fetch("/api/me")
  .then((r) => (r.ok ? r.json() : {}))
  .then((me) => {
    isAdmin = Boolean(me.admin);
    $("#admin-nav").hidden = !isAdmin;
    if (isAdmin && location.hash.slice(1) === "admin") showView("admin");
  })
  .catch(() => {});
setInterval(() => {
  if (currentView === "home" || currentView === "calendar") renderAll();
}, 60_000);
window.addEventListener("storage", (e) => {
  if (e.key === "hr_schedule") schedule = load("hr_schedule", []);
  if (e.key === "hr_tasks") tasks = load("hr_tasks", []);
  renderClassNames();
  renderAll();
});
