// Roadie front end. Plain JS, no build step. All model output and uploaded
// text is inserted with textContent or esc(), never as raw HTML.

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const api = async (path, opts = {}) => {
  const res = await fetch(path, { headers: { "content-type": "application/json" }, ...opts });
  // On the live demo, an expired sign-in sends you back to the Google button.
  if (res.status === 401 && path !== "/api/login") location.assign("/login");
  return res.json();
};
// Minimal, safe Markdown: escape everything first, then allow bold and bullet lists.
function renderMarkdown(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  const out = [];
  let list = null;
  for (const line of String(text ?? "").split("\n")) {
    const item = line.match(/^\s*[-*]\s+(.*)$/);
    const nested = item && /^\s{2,}/.test(line);
    if (item) {
      list ??= [];
      list.push(`<li${nested ? ' class="nested"' : ""}>${inline(item[1])}</li>`);
      continue;
    }
    if (list) out.push(`<ul>${list.join("")}</ul>`), (list = null);
    if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push(`<ul>${list.join("")}</ul>`);
  return out.join("");
}
const money = (x) => (x < 0.01 ? `$${(x || 0).toFixed(4)}` : `$${x.toFixed(3)}`);

// ---------- navigation ----------
const loaders = {};
// The views that live under the "under the hood" tab, each with its own sub-tab.
const HOOD = ["traces", "evals", "how", "site"];
// On a band site only its admin gets Under the hood (the server enforces it too).
let isAdmin = true;
// #howJoe is the how-it-works page plus my practice notes (talking points,
// interview questions). Same page, not linked anywhere.
const pageFor = (view) => (view === "howJoe" ? "how" : view);
function show(view) {
  if (!isAdmin && HOOD.includes(pageFor(view))) view = "chat";
  const page = pageFor(view);
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== `view-${page}`));
  $("#view-how").classList.toggle("practice", view === "howJoe");
  const navView = page === "jam" ? "gigs" : HOOD.includes(page) ? "traces" : page;
  document.querySelectorAll(".nav-btn").forEach((b) => (b.dataset.view === navView ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
  $("#hood-tabs").hidden = !HOOD.includes(page);
  document.querySelectorAll("#hood-tabs a").forEach((a) => (a.dataset.hood === page ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (!["drummer", "chat", "jam"].includes(view)) window.DrumMachine.stop();
  if (view !== "jam") leaveJam();
  // Keep the tab in the URL so a refresh (or the Spotify sign-in) comes back to it.
  const hash = location.hash.slice(1);
  if (hash !== view && !hash.startsWith(`${view}-`)) history.replaceState(null, "", view === "chat" ? location.pathname + location.search : `#${view}`);
  return loaders[page]?.();
}
document.querySelectorAll(".nav-btn").forEach((b) => b.addEventListener("click", () => show(b.dataset.view)));
const VIEWS = ["chat", "library", "gigs", "drummer", "club", "practice", ...HOOD];
// Old names still work in bookmarks.
const RENAMED = { shows: "gigs", practice: "drummer" };
// Section links inside the how-it-works page (#how-tools) belong to that page;
// #jam-3 is jam mode for saved setlist 3.
const viewFor = (hash) => (hash.startsWith("how-") ? "how" : /^jam-\d+$/.test(hash) ? "jam" : VIEWS.includes(hash) || hash === "howJoe" ? hash : RENAMED[hash] ?? null);
window.addEventListener("hashchange", () => {
  const hash = location.hash.slice(1);
  // A section link inside how-it-works just scrolls; it keeps the page as it is.
  if (hash.startsWith("how-") && !$("#view-how").hidden) return;
  const view = viewFor(hash);
  if (view && (document.getElementById(`view-${pageFor(view)}`).hidden || view === "jam" || pageFor(view) === "how")) show(view);
});

// ---------- paper colors ----------
// Pastel card stock, each paired with one ink that suits it, like a print shop's
// paper-and-ink combos. The hand-drawn SVG marks are rebuilt in the new ink.
const PAPERS = [
  { name: "turquoise card", card: "#8ed5db", ink: "#37351f" },
  { name: "pink mimeo", card: "#f3c1cc", ink: "#2b2f62" },
  { name: "butter stock", card: "#f1da8f", ink: "#5a2a28" },
  { name: "mint ditto", card: "#c3e3c6", ink: "#2f3b66" },
  { name: "lilac bond", card: "#d2c6ea", ink: "#264530" },
  { name: "peach flyer", card: "#f5c9ae", ink: "#1e4a56" },
];
function svgUrl(svg) {
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
function applyPaper(index) {
  const p = PAPERS[index % PAPERS.length];
  const root = document.documentElement.style;
  root.setProperty("--card", p.card);
  root.setProperty("--ink", p.ink);
  root.setProperty(
    "--circle",
    svgUrl(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 60' preserveAspectRatio='none'><path d='M18 34 C 14 12, 120 4, 178 16 C 204 24, 190 52, 110 55 C 52 58, 6 50, 12 30 C 15 20, 40 12, 70 10' fill='none' stroke='${p.ink}' stroke-width='2.6' stroke-linecap='round'/></svg>`),
  );
  root.setProperty(
    "--squiggle",
    svgUrl(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 8' preserveAspectRatio='none'><path d='M1 4 C 30 1, 50 7, 80 4 S 140 2, 170 5 S 240 7, 299 3' fill='none' stroke='${p.ink}' stroke-width='1.6' stroke-linecap='round'/></svg>`),
  );
  $("#paper-swap").title = `change the paper (now: ${p.name})`;
  try {
    localStorage.setItem("roadie-paper", String(index % PAPERS.length));
  } catch {
    /* private mode: the choice just won't stick */
  }
}
// Every load is printed on a different sheet: a random paper, never the last one.
let lastPaper = -1;
try {
  lastPaper = Number(localStorage.getItem("roadie-paper") ?? -1);
} catch {
  lastPaper = -1;
}
const firstVisit = !(lastPaper >= 0 && lastPaper < PAPERS.length);
let paperIndex = Math.floor(Math.random() * (firstVisit ? PAPERS.length : PAPERS.length - 1));
if (!firstVisit && paperIndex >= lastPaper) paperIndex++;
applyPaper(paperIndex);
$("#paper-swap").addEventListener("click", () => applyPaper(++paperIndex));

// ---------- this site ----------
// Each database carries its own app name, slogan and band. The masthead shows the
// open one; Under the Hood > This site switches databases or renames.
let site = { app_name: "Roadie", tagline: "a Little City Pigeons assistant", band_name: "Little City Pigeons", about: "", members: "" };
function applySite(profile) {
  site = profile;
  const name = profile.app_name;
  document.title = name;
  const title = $("#site-title");
  title.setAttribute("aria-label", name);
  // One crooked letter per span (the nth-child rules in styles.css); spaces keep their width.
  // --i staggers the letters' drop-in on load (styles.css, "intro").
  title.innerHTML = [...name.toUpperCase()].map((ch, i) => `<span aria-hidden="true" style="--i:${i}">${ch === " " ? "&nbsp;" : esc(ch)}</span>`).join("");
  // Six letters fill the line at the old size; longer names shrink to fit.
  title.style.fontSize = name.length > 6 ? `clamp(2.6rem, ${(78 / name.length).toFixed(2)}vw, ${(57 / name.length).toFixed(2)}rem)` : "";
  $("#site-tagline").textContent = profile.tagline;
  $("#site-tagline").hidden = !profile.tagline;
  $("#nav-ask").textContent = `ask ${name.toLowerCase()}`;
  $("#chat-input-label").textContent = `Message ${name}`;
  $("#how-title").textContent = `How ${name} Works`;
  // The listening club and practice poll only show on sites that switch them on.
  document.querySelectorAll(".extras-nav").forEach((b) => (b.hidden = profile.extras !== "on"));
  drawSuggestions();
}
api("/api/me").then((me) => {
  isAdmin = me.admin !== false;
  document.querySelector('.nav-btn[data-view="traces"]').hidden = !isAdmin;
  if (!isAdmin && !$("#hood-tabs").hidden) show("chat");
  if (isAdmin && me.mode === "band") api("/api/members").then(drawMembers);
});
api("/api/site").then((s) => {
  applySite(s.profile);
  drawViewSwitch(s);
});

// On your own machine the footer switches between your site and the demo visitors
// get. The live site only has the demo, so the switch never shows there.
function drawViewSwitch(state) {
  const b = $("#view-switch");
  b.hidden = state.mode !== "local";
  const toDemo = state.view !== "demo";
  b.textContent = toDemo ? "see the visitor demo" : "viewing the visitor demo: back to my site";
  b.onclick = () => openSite(b, () => api("/api/view", { method: "POST", body: JSON.stringify({ view: toDemo ? "demo" : "mine" }) }));
}

// The demo band can't be renamed or swapped, only reset.
function drawDemo(state) {
  const box = $("#site-demo");
  box.hidden = state.view !== "demo";
  $("#site-manage").hidden = state.view === "demo";
  $("#site-sub").textContent =
    state.view === "demo" ? "a demo band anyone can try out" : state.mode === "band" ? "your band's name, slogan and lineup" : "one database per band: swap the demo for your own";
  // A band site has exactly one database: no list of others, nothing new to start.
  // It lists who can sign in there instead.
  $("#site-list").closest("div").hidden = state.mode === "band";
  $("#site-members").hidden = state.mode !== "band";
  if (state.view !== "demo") return;
  const built = new Date(state.demo.built_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  box.innerHTML = `<h3 class="site-h">this is the demo band</h3>
    <p>Everyone who visits sees this copy of ${esc(state.profile.band_name)}. It's rebuilt from scratch every ${state.demo.resets_every_hours} hours (last at ${esc(built)}), so anything saved here goes away then. Resetting starts it over now, for everyone.</p>
    <div class="form-actions"><button class="stamp" type="button" id="demo-reset">RESET THE DEMO</button><span class="saved" id="demo-reset-status" aria-live="polite"></span></div>`;
  $("#demo-reset").addEventListener("click", (e) => openSite(e.target, () => api("/api/demo/reset", { method: "POST" }), $("#demo-reset-status")));
}

const formData = (form) => Object.fromEntries(new FormData(form).entries());
function drawSite(state) {
  applySite(state.profile);
  drawDemo(state);
  if (state.view === "demo") return;
  $("#site-open-file").textContent = state.open.replaceAll("\\", "/");
  const form = $("#site-profile");
  for (const [k, v] of Object.entries(state.profile)) if (form.elements[k] && k !== "extras") form.elements[k].value = v;
  form.elements.extras.checked = state.profile.extras === "on";
  const list = $("#site-list");
  list.innerHTML = "";
  for (const s of state.sites) {
    const open = s.open;
    const li = document.createElement("li");
    li.className = open ? "open" : "";
    li.innerHTML = `<div><strong>${esc(s.profile.app_name)}</strong> <span class="scrawl small">${esc(s.profile.band_name)}</span></div>
      <small>${esc(s.name)}.db, ${s.songs} songs, ${s.shows} gigs played</small>`;
    if (open) li.insertAdjacentHTML("beforeend", `<span class="site-here">open now</span>`);
    else {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "stamp ghost";
      b.textContent = "OPEN";
      b.addEventListener("click", () => openSite(b, () => api("/api/site/open", { method: "POST", body: JSON.stringify({ name: s.name }) })));
      li.appendChild(b);
    }
    list.appendChild(li);
  }
}
// Switching bands starts the page over, so no chat or list from the last band hangs around.
async function openSite(button, request, status) {
  button.disabled = true;
  const res = await request();
  if (res.error) {
    button.disabled = false;
    if (status) status.textContent = res.error;
    return;
  }
  location.reload();
}
loaders.site = async () => {
  const state = await api("/api/site");
  drawSite(state);
  if (state.mode === "band") drawMembers(await api("/api/members"));
};

// ---------- band site: who can sign in ----------
function drawMembers(state) {
  if (!state || state.error) return;
  const waiting = state.members.filter((m) => m.status === "pending");
  const approved = state.members.filter((m) => m.status === "approved");
  const badge = $("#hood-badge");
  badge.textContent = waiting.length ? String(waiting.length) : "";
  badge.hidden = !waiting.length;
  badge.title = waiting.length ? `${waiting.length} waiting to join` : "";

  const box = $("#members-waiting");
  box.innerHTML = waiting.length ? `<p class="scrawl small">asked to join</p><ul class="site-list members-waiting"></ul>` : "";
  for (const m of waiting) {
    const asked = new Date(m.asked_at).toLocaleDateString([], { month: "short", day: "numeric" });
    box.querySelector("ul").appendChild(
      memberRow(m, `asked ${asked}`, [
        ["LET IN", "", () => api("/api/members", { method: "POST", body: JSON.stringify({ email: m.email, name: m.name }) })],
        ["TURN DOWN", "ghost", () => api(`/api/members/${encodeURIComponent(m.email)}`, { method: "DELETE" })],
      ]),
    );
  }

  const list = $("#members-list");
  list.innerHTML = "";
  for (const email of state.fixed) list.appendChild(memberRow({ email, name: "" }, "set in Cloud Run", []));
  for (const m of approved) {
    list.appendChild(memberRow(m, "", [["REMOVE", "ghost", () => api(`/api/members/${encodeURIComponent(m.email)}`, { method: "DELETE" })]]));
  }
}
function memberRow(m, note, actions) {
  const li = document.createElement("li");
  li.innerHTML = `<div><strong>${esc(m.name || m.email.split("@")[0])}</strong> <span class="scrawl small">${esc(note)}</span></div><small>${esc(m.email)}</small>`;
  const group = document.createElement("span");
  group.className = "member-actions";
  for (const [label, kind, request] of actions) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `stamp ${kind}`.trim();
    b.textContent = label;
    b.addEventListener("click", async () => {
      b.disabled = true;
      const res = await request();
      if (res.error) {
        b.disabled = false;
        return void ($("#member-add-status").textContent = res.error);
      }
      drawMembers(res);
    });
    group.appendChild(b);
  }
  if (actions.length) li.appendChild(group);
  return li;
}
$("#member-add").addEventListener("submit", async (e) => {
  e.preventDefault();
  const status = $("#member-add-status");
  const email = e.target.elements.email.value.trim();
  if (!email) return void (status.textContent = "Type their email first.");
  status.textContent = "adding…";
  const res = await api("/api/members", { method: "POST", body: JSON.stringify({ email }) });
  if (res.error) return void (status.textContent = res.error);
  e.target.reset();
  drawMembers(res);
  status.textContent = `${email} can sign in now`;
});
$("#site-profile").addEventListener("submit", async (e) => {
  e.preventDefault();
  const status = $("#site-profile-status");
  status.textContent = "saving…";
  const res = await api("/api/site", { method: "PUT", body: JSON.stringify(formData(e.target)) });
  if (res.error) return void (status.textContent = res.error);
  drawSite(res);
  status.textContent = "saved";
});
$("#site-new").addEventListener("submit", (e) => {
  e.preventDefault();
  const { name, band_name, start } = formData(e.target);
  const status = $("#site-new-status");
  if (!band_name.trim()) return void (status.textContent = "Give the band a name.");
  const profile = { app_name: site.app_name, tagline: `a ${band_name.trim()} assistant`, band_name, about: "", members: "" };
  openSite(e.submitter ?? e.target.querySelector("button"), () => api("/api/sites", { method: "POST", body: JSON.stringify({ name: name.trim(), start, profile }) }), status);
});

// ---------- chat ----------
// The demo band gets questions about its own songs; any other band gets ones that work on any songbook.
// One example from each kind of thing Roadie can do, picked fresh on every load.
const DEMO_SUGGESTIONS = [
  [
    "Build two 60-minute sets for the Blue Note Tavern on Nov 14. Nothing from our last show there, and end set 1 on a jam.",
    "Plan a mellow 45-minute set for a brewery patio, ending on something everyone can sing.",
  ],
  ["Who takes the first solo on Tennessee Jed, and how do we end it?", "What key is Bertha in, and who sings it?", "How does the jam in Eyes of the World start?"],
  ["Pull up a drum beat for Shakedown Street.", "Make me a shuffle beat at 96 BPM to practice with.", "Pull up a drum beat for Superstition by Stevie Wonder."],
  ["What's the tempo and key of Low Rider by War?", "Is September by Earth, Wind & Fire in 4/4, and how fast is it?"],
  ["Find a tab for Sugar Magnolia.", "Can I get the lyrics for Shady Grove?"],
  ["When did we last play Scarlet > Fire, and where?", "Which songs are we still learning?", "What did we play at our last gig?"],
  ["Log last night's show at the Blue Note: Bertha, Shady Grove, then Scarlet > Fire."],
];
const ANY_BAND_SUGGESTIONS = [
  ["Build a 45-minute set from our ready songs."],
  ["Pull up a drum beat for Low Rider.", "Make me a funk beat at 100 BPM to practice with."],
  ["What's the tempo and key of September by Earth, Wind & Fire?"],
  ["Find a tab for Lovely Day."],
  ["Which songs are we still learning?", "What did we play at our last gig?"],
];
const pickOne = (list) => list[Math.floor(Math.random() * list.length)];
let sessionId = null;
const log = $("#chat-log");

function drawSuggestions() {
  const box = $("#suggestions");
  if (!box) return;
  box.innerHTML = "";
  for (const s of (site.band_name === "Little City Pigeons" ? DEMO_SUGGESTIONS : ANY_BAND_SUGGESTIONS).map(pickOne)) {
    const b = document.createElement("button");
    b.type = "button";
    b.innerHTML = `<span class="ink-art spiral" aria-hidden="true"></span><span>${esc(s)}</span>`;
    b.addEventListener("click", () => send(s));
    box.appendChild(b);
  }
}
drawSuggestions();

const input = $("#chat-input");
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("#composer").requestSubmit();
  }
});
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (text) send(text);
});

function addMessage(role, text) {
  $("#chat-empty")?.remove();
  const el = document.createElement("div");
  el.className = `msg ${role}`;
  if (role === "user") el.textContent = text;
  else {
    const t = document.createElement("div");
    t.className = "text";
    t.innerHTML = renderMarkdown(text);
    el.appendChild(t);
  }
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

// Plain words for the step the agent is on, from the live trace (/api/chat/progress).
const TOOL_WORDS = {
  search_library: "searching the songbook",
  get_song: "pulling up the chart",
  list_songs: "flipping through the songbook",
  song_history: "checking past gigs",
  plan_setlist: "planning a setlist",
  save_setlist: "getting the setlist ready to save",
  log_show: "getting the gig ready to log",
  get_lyrics: "checking the lyrics on file",
  find_tab: "finding a tab",
  lookup_song_info: "looking it up on the web",
  make_drum_track: "building a drum loop",
};
function stepWords(step) {
  if (!step) return "reading your message";
  const { type, name } = step;
  if (type === "llm" && name === "agent turn 1") return "reading your message";
  if (type === "llm" && name.startsWith("agent turn")) return "putting the answer together";
  if (type === "llm" && name.startsWith("web lookup: ")) return `looking up ${name.slice(12).replace(/ \(resume \d+\)$/, "")} on the web`;
  if (type === "llm" && name.startsWith("planner attempt")) return `drafting the setlist (try ${name.split(" ").pop()})`;
  if (type === "validator") return "checking the setlist against the band's rules";
  if (type === "planner") return "planning a setlist";
  if (type === "retrieval") return "searching the songbook";
  if (type === "tool") return TOOL_WORDS[name] ?? "using a tool";
  if (name.includes("guard")) return "double-checking the reply";
  return "working on it";
}

async function send(text) {
  input.value = "";
  input.style.height = "auto";
  addMessage("user", text);
  const pending = addMessage("bot", "");
  const box = pending.querySelector(".text");
  box.classList.add("thinking");
  box.innerHTML = `<span class="ink-art flower-spin" aria-hidden="true"></span><span class="status">reading your message…</span>`;
  const status = box.querySelector(".status");
  const started = Date.now();
  // The session id is made here, not by the server, so we can ask what it's doing while we wait.
  sessionId ??= crypto.randomUUID();
  let step = null;
  const ticker = setInterval(async () => {
    try {
      step = (await api(`/api/chat/progress/${sessionId}`)) ?? step;
    } catch {
      /* keep the last step we heard */
    }
    const s = Math.round((Date.now() - started) / 1000);
    status.textContent = `${stepWords(step)}…${s >= 8 ? ` (${s}s)` : ""}`;
  }, 800);
  $("#send-btn").disabled = true;
  try {
    const res = await api("/api/chat", { method: "POST", body: JSON.stringify({ session_id: sessionId, message: text }) });
    sessionId = res.session_id ?? sessionId;
    pending.remove();
    renderReply(res);
  } catch (err) {
    clearInterval(ticker);
    status.textContent = `Couldn't reach the server: ${err.message}`;
  } finally {
    clearInterval(ticker);
    $("#send-btn").disabled = false;
    input.focus();
  }
}

function renderReply(res) {
  const el = addMessage("bot", res.reply);
  for (const card of res.cards ?? []) renderCard(el, card);
  if (res.guard?.input?.flagged) {
    el.insertAdjacentHTML("beforeend", `<div class="guard-flag">input guardrail caught this one (${esc(res.guard.input.reasons.join("; "))}), ${esc(site.app_name)} stuck to its rules</div>`);
  }
  if (res.guard?.output?.redactions) {
    el.insertAdjacentHTML("beforeend", `<div class="guard-flag">output guardrail cut ${res.guard.output.redactions} block(s) of lyrics that aren't on file</div>`);
  }
  if (res.trace_id) {
    const meta = document.createElement("div");
    meta.className = "meta";
    const tools = res.tools_called?.length ? `used ${[...new Set(res.tools_called)].join(", ")}, ` : "";
    meta.innerHTML = `${esc(tools)}<button type="button">see how</button>`;
    meta.querySelector("button").addEventListener("click", () => {
      show("traces");
      openTrace(res.trace_id);
    });
    el.appendChild(meta);
  }
  log.scrollTop = log.scrollHeight;
}

function renderCard(parent, card) {
  if (card.type === "songs") {
    const box = document.createElement("div");
    box.className = "song-lines";
    for (const ref of card.songs) box.appendChild(songShortcuts(ref));
    parent.appendChild(box);
  } else if (card.type === "sources") {
    const seen = new Set();
    const chips = card.hits.filter((h) => !seen.has(`${h.song_id}/${h.section}`) && seen.add(`${h.song_id}/${h.section}`));
    parent.insertAdjacentHTML("beforeend", `<div class="sources" aria-label="Sources">${chips.map((h) => `${esc(h.title)} (${esc(h.section.toLowerCase())})`).join(", ")}</div>`);
  } else if (card.type === "drum_track") {
    window.DrumMachine.render(parent, card.track);
  } else if (card.type === "song_facts") {
    parent.appendChild(renderFacts(card));
  } else if (card.type === "setlist") {
    parent.appendChild(renderSetlist(card));
  } else if (card.type === "pending_action") {
    parent.appendChild(renderAction(card));
  } else if (card.type === "tab_link") {
    parent.insertAdjacentHTML(
      "beforeend",
      `<div class="card tab-card inked">${card.chart_on_file ? "We have our own chart for this one. " : ""}<a href="${esc(card.url)}" target="_blank" rel="noopener noreferrer">Look up ${esc(card.song)} on Ultimate Guitar</a></div>`,
    );
  }
}

function renderSetlist(card) {
  const sheet = document.createElement("div");
  sheet.className = "setlist-sheet inked";
  const venue = card.request?.venue ? `${card.request.venue}` : "Setlist";
  const date = card.request?.gig_date ? `, ${card.request.gig_date}` : "";
  let html = `<h3>${esc((venue + date).toUpperCase())}</h3>`;
  card.sets.forEach((set, i) => {
    html += `<div class="set-head"><span>SET ${i + 1}</span><span>${card.report.set_minutes[i] ?? "?"} min</span></div><ol>`;
    for (const s of set) html += `<li>${esc(s.title)}${s.segue ? '<span class="segue" aria-label="segues into">&gt;</span>' : ""}<span class="key">${esc(s.key)}</span></li>`;
    html += "</ol>";
  });
  const hard = card.report.violations.filter((v) => v.severity === "hard");
  const soft = card.report.violations.filter((v) => v.severity === "soft");
  html += `<div class="verdict">
    ${card.report.valid ? `<span class="pass">passes every rule</span>` : `<span class="fail">breaks ${hard.length} rule(s)</span>`}
    <br>score ${card.report.score}/100, planner took ${card.attempts} attempt(s)
    ${hard.length ? `<ul>${hard.map((v) => `<li>${esc(v.message)}</li>`).join("")}</ul>` : ""}
    ${soft.length ? `<details><summary>${soft.length} thing(s) to think about</summary><ul>${soft.map((v) => `<li>${esc(v.message)}</li>`).join("")}</ul></details>` : ""}
    ${card.rationale ? `<details><summary>why this order</summary><p>${esc(card.rationale)}</p></details>` : ""}
  </div>`;
  // Saving from the card is the band's own click, so it saves straight to Gigs.
  const req = card.request ?? {};
  const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(req.gig_date ?? "") ? req.gig_date : "";
  const shortDate = isoDate && new Date(`${isoDate}T12:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const defaultName = [req.venue, shortDate].filter(Boolean).join(", ") || "New setlist";
  html += `<form class="setlist-save">
    <label>name <input name="name" required maxlength="120" value="${esc(defaultName)}"></label>
    <div class="form-grid">
      <label>venue <input name="venue" maxlength="120" value="${esc(req.venue ?? "")}"></label>
      <label>date <input name="gig_date" type="date" value="${esc(isoDate)}"></label>
    </div>
    <p class="form-actions"><button type="submit" class="stamp">SAVE TO GIGS</button><span class="saved" aria-live="polite"></span></p>
  </form>`;
  sheet.innerHTML = html;
  const form = sheet.querySelector(".setlist-save");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const setlist = { sets: card.sets.map((set) => ({ songs: set.map((s) => ({ song_id: s.song_id, segue_into_next: Boolean(s.segue) })) })), rationale: card.rationale ?? "" };
    const res = await api("/api/setlists", { method: "POST", body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), setlist }) });
    const status = form.querySelector(".saved");
    if (!res.ok) return (status.textContent = res.error);
    form.querySelector("button").disabled = true;
    status.innerHTML = `saved. it's on the <a href="#gigs">gigs</a> page`;
  });
  return sheet;
}

// What the web lookup found, with its sources and a way to add the song.
function renderFacts(card) {
  const f = card.facts;
  const el = document.createElement("div");
  el.className = "card facts-card inked";
  const host = (u) => {
    try {
      return new URL(u).hostname.replace(/^www\./, "");
    } catch {
      return u;
    }
  };
  el.innerHTML = `<p><span class="ask">${f.searched ? "looked it up:" : "best guess, not checked on the web:"}</span>${esc(f.title)} by ${esc(f.artist)}, ${f.bpm ? `${f.bpm} bpm` : "tempo unknown"}, ${esc(f.time_signature)}, ${esc(f.genre || "genre unknown")}${f.key ? `, key of ${esc(f.key)}` : ""}. Closest groove: ${esc(f.groove)}. Confidence: ${esc(f.confidence)}.</p>
    ${f.note ? `<p class="note">${esc(f.note)}</p>` : ""}
    ${f.sources?.length ? `<p class="sources">${f.sources.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(host(u))}</a>`).join(", ")}</p>` : ""}
    ${card.in_library ? `<p class="scrawl small">already in the songbook</p>` : ""}`;
  // Adding it is the song line's ADD TO SONGBOOK button, above the cards.
  return el;
}

function renderAction(card) {
  const el = document.createElement("div");
  el.className = "card action-card inked";
  el.innerHTML = `<p><span class="ask">needs your OK:</span>${esc(card.summary)}</p>
    <button type="button" class="stamp" data-d="confirm">CONFIRM</button>
    <button type="button" data-d="reject">discard</button>`;
  el.querySelectorAll("button").forEach((b) =>
    b.addEventListener("click", async () => {
      el.querySelectorAll("button").forEach((x) => (x.disabled = true));
      const res = await api(`/api/actions/${encodeURIComponent(card.id)}/${b.dataset.d}`, { method: "POST" });
      el.innerHTML = `<p>${esc(res.message)}</p>`;
      if (res.ok && b.dataset.d === "confirm") el.classList.add("done");
    }),
  );
  return el;
}

// ---------- songbook ----------
const STYLES = ["rock", "half-time", "shuffle", "funk", "funk-rock", "two-step", "train", "ballad", "waltz", "reggae", "disco", "dance", "metal"];
let songs = [];
const stars = (n) => (n ? "★".repeat(n) + "☆".repeat(5 - n) : "");

loaders.library = async () => {
  songs = await api("/api/songs");
  renderSongTable();
  refreshSpotifyStatus();
  const demos = await api("/api/demo-uploads");
  const holder = $("#demo-uploads");
  holder.innerHTML = "";
  for (const d of demos) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = d.filename;
    b.addEventListener("click", () => upload(d.filename, d.content));
    holder.appendChild(b);
  }
};
$("#song-filter").addEventListener("input", renderSongTable);
$("#add-song").addEventListener("click", () => openEditor(null));

function renderSongTable() {
  const q = $("#song-filter").value.toLowerCase();
  const rows = songs.filter((s) => !q || `${s.title} ${s.artist} ${s.lead_vocal} ${s.key} ${s.groove} ${s.genre} ${s.status}`.toLowerCase().includes(q));
  $("#songs-table").innerHTML =
    // Column classes let the narrower layouts drop the least-needed columns (styles.css).
    `<thead><tr><th>SONG</th><th class="c-genre">GENRE</th><th class="c-ours">OURS</th><th>KEY</th><th class="c-bpm">BPM</th><th class="c-min">MIN</th><th class="c-sings">SINGS</th><th></th></tr></thead><tbody>` +
    rows
      .map(
        (s) => `<tr data-id="${esc(s.id)}" tabindex="0"><td><strong>${esc(s.title)}</strong>${s.jam_vehicle ? ' <span class="pill">jam!</span>' : ""}<br><small>${esc(s.artist)}</small></td>
        <td class="c-genre"><small>${esc(s.genre)}</small></td><td class="stars c-ours" aria-label="${s.rating ? `${s.rating} of 5` : "unrated"}">${stars(s.rating)}</td>
        <td>${esc(s.key)}</td><td class="c-bpm">${s.tempo_bpm || "?"}</td><td class="c-min">${s.duration_min}</td><td class="c-sings">${esc(s.lead_vocal)}</td><td><span class="pill ${esc(s.status)}">${esc(s.status)}</span></td></tr>`,
      )
      .join("") +
    "</tbody>";
  document.querySelectorAll("#songs-table tr[data-id]").forEach((tr) => {
    const open = () => openSong(tr.dataset.id, tr);
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (e) => e.key === "Enter" && open());
  });
}

async function openSong(id, tr) {
  document.querySelectorAll("#songs-table tr.selected").forEach((x) => x.classList.remove("selected"));
  (tr ?? document.querySelector(`#songs-table tr[data-id="${CSS.escape(id)}"]`))?.classList.add("selected");
  const d = await api(`/api/songs/${encodeURIComponent(id)}`);
  const s = d.song;
  const plays = d.plays.length ? d.plays.map((p) => `<li>${esc(p.date)}, ${esc(p.venue)}${p.jam_minutes ? `, ${p.jam_minutes} min jam` : ""}</li>`).join("") : "<li>never played out yet</li>";
  $("#song-detail").innerHTML = `
    <button type="button" class="edit-song">edit</button>
    <h2>${esc(s.title.toUpperCase())}</h2>
    <p class="stars big">${s.rating ? stars(s.rating) : '<span class="scrawl small">not rated yet</span>'}</p>
    <p>${esc(s.artist)}.${s.genre ? ` ${esc(s.genre)}.` : ""} ${esc(s.key)}, ${s.tempo_bpm || "?"} bpm, ${esc(s.time_signature)}, ${esc(s.groove)}. Lyrics on file: ${d.lyrics_on_file ? esc(d.lyrics_on_file.replace("_", " ")) : "no"}.</p>
    <div class="song-detail-go"></div>
    ${d.sections.filter((x) => x.section !== "Summary").map((x) => `<h3>${esc(x.section.toUpperCase())}</h3><pre>${esc(x.text)}</pre>`).join("")}
    <h3>PLAYED</h3><ul>${plays}</ul>`;
  $("#song-detail .edit-song").addEventListener("click", () => openEditor(id));
  const ref = { id: s.id, title: s.title, artist: s.artist, key: s.key === "?" ? null : s.key, bpm: s.tempo_bpm || null, groove: s.groove, lyrics_on_file: Boolean(d.lyrics_on_file) };
  $("#song-detail .song-detail-go").appendChild(songShortcuts(ref, { title: false }));
}

// The add/edit form. Every field round-trips, so editing never drops lyrics or notes.
// A new song can start from what's already known about it (preset).
async function openEditor(id, preset = {}) {
  const s = id
    ? await api(`/api/songs/${encodeURIComponent(id)}/edit`)
    : { title: "", artist: "", genre: "", rating: null, key: "", tempo_bpm: 0, time_signature: "4/4", duration_min: 5, lead_vocal: "", groove: "rock", energy: 3, jam_vehicle: false, status: "learning", tags: [], sections: { arrangement: "", chords: "", band_notes: "" }, lyrics: "", lyrics_rights: "none", ...preset };
  const opt = (values, current) => values.map((v) => `<option${String(v) === String(current) ? " selected" : ""}>${esc(v)}</option>`).join("");
  const detail = $("#song-detail");
  detail.innerHTML = `
    <form class="song-form" novalidate>
      <h2>${id ? `EDIT ${esc(s.title.toUpperCase())}` : "NEW SONG"}</h2>
      <label class="wide">title <input name="title" required maxlength="120" value="${esc(s.title)}"></label>
      <label class="wide">artist <input name="artist" required maxlength="120" value="${esc(s.artist)}"></label>
      <p class="lookup-row"><button type="button" class="lookup">fill in tempo, key and genre from the web</button> <span class="lookup-status" aria-live="polite"></span></p>
      <fieldset class="rating"><legend>our rating</legend>${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} star${n > 1 ? "s" : ""}" aria-pressed="${s.rating >= n}">${s.rating >= n ? "★" : "☆"}</button>`).join("")}</fieldset>
      <label class="wide">genre <input name="genre" maxlength="60" value="${esc(s.genre)}" placeholder="jam rock, funk, bluegrass…"></label>
      <div class="form-grid">
        <label>key <input name="key" maxlength="8" value="${esc(s.key === "?" ? "" : s.key)}" placeholder="Em"></label>
        <label>bpm <input name="tempo_bpm" type="number" min="0" max="300" value="${s.tempo_bpm || ""}"></label>
        <label>meter <input name="time_signature" maxlength="5" value="${esc(s.time_signature)}"></label>
        <label>minutes <input name="duration_min" type="number" min="0.5" max="60" step="0.5" value="${s.duration_min}"></label>
        <label>groove <select name="groove">${opt(STYLES, s.groove)}</select></label>
        <label>energy <select name="energy">${opt([1, 2, 3, 4, 5], s.energy)}</select></label>
        <label>sings <input name="lead_vocal" maxlength="60" value="${esc(s.lead_vocal === "TBD" ? "" : s.lead_vocal)}"></label>
        <label>status <select name="status">${opt(["ready", "learning", "shelved"], s.status)}</select></label>
      </div>
      <label class="check"><input type="checkbox" name="jam_vehicle"${s.jam_vehicle ? " checked" : ""}> jam vehicle</label>
      <label class="wide">tags <input name="tags" value="${esc(s.tags.join(", "))}" placeholder="opener, singalong"></label>
      <label class="wide">arrangement <textarea name="arrangement" rows="3">${esc(s.sections.arrangement)}</textarea></label>
      <label class="wide">chords <textarea name="chords" rows="3">${esc(s.sections.chords)}</textarea></label>
      <label class="wide">band notes <textarea name="band_notes" rows="3">${esc(s.sections.band_notes)}</textarea></label>
      <label class="wide">lyrics <textarea name="lyrics" rows="3" placeholder="only songs we have the rights to">${esc(s.lyrics)}</textarea></label>
      <label class="wide">lyrics are <select name="lyrics_rights">${["none", "public_domain", "band_original", "licensed"].map((v) => `<option value="${v}"${v === s.lyrics_rights ? " selected" : ""}>${{ none: "not on file", public_domain: "public domain", band_original: "our own", licensed: "licensed" }[v]}</option>`).join("")}</select></label>
      <p class="form-actions"><button type="submit" class="stamp">SAVE</button> <button type="button" class="cancel">cancel</button></p>
      <div class="form-result" aria-live="polite"></div>
    </form>`;
  const form = detail.querySelector("form");
  let rating = s.rating;
  form.querySelectorAll(".rating button").forEach((b) =>
    b.addEventListener("click", () => {
      const n = Number(b.dataset.n);
      rating = rating === n ? null : n; // click the current rating again to clear it
      form.querySelectorAll(".rating button").forEach((x) => {
        const on = rating >= Number(x.dataset.n);
        x.textContent = on ? "★" : "☆";
        x.setAttribute("aria-pressed", String(on));
      });
    }),
  );
  form.querySelector(".cancel").addEventListener("click", () => (id ? openSong(id) : (detail.innerHTML = "")));

  form.querySelector(".lookup").addEventListener("click", async (e) => {
    const status = form.querySelector(".lookup-status");
    const el = form.elements; // not form.title: that's the form's own title attribute
    const title = el.title.value.trim();
    if (!title) return (status.textContent = "add a title first");
    e.target.disabled = true;
    status.textContent = "looking it up…";
    const f = await api("/api/lookup", { method: "POST", body: JSON.stringify({ title, artist: el.artist.value.trim() }) });
    e.target.disabled = false;
    if (f.error) return (status.textContent = f.error);
    if (!el.artist.value.trim()) el.artist.value = f.artist;
    if (f.bpm) el.tempo_bpm.value = f.bpm;
    if (f.key) el.key.value = f.key;
    if (f.genre) el.genre.value = f.genre;
    el.time_signature.value = f.time_signature;
    el.groove.value = f.groove;
    const hosts = (f.sources ?? []).map((u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } });
    status.textContent = `filled in (${f.confidence} confidence${hosts.length ? `, from ${hosts.join(", ")}` : ""})`;
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = (name) => form.elements[name].value.trim();
    const body = {
      title: v("title"),
      artist: v("artist"),
      genre: v("genre"),
      rating,
      key: v("key") || "?",
      tempo_bpm: Number(v("tempo_bpm")) || 0,
      time_signature: v("time_signature") || "4/4",
      duration_min: Number(v("duration_min")) || 5,
      lead_vocal: v("lead_vocal") || "TBD",
      groove: v("groove"),
      energy: Number(v("energy")),
      jam_vehicle: form.elements.jam_vehicle.checked,
      status: v("status"),
      tags: v("tags").split(",").map((t) => t.trim()).filter(Boolean),
      sections: { arrangement: v("arrangement"), chords: v("chords"), band_notes: v("band_notes") },
      lyrics: form.elements.lyrics.value,
      lyrics_rights: v("lyrics_rights"),
    };
    const out = form.querySelector(".form-result");
    if (!body.title || !body.artist) return (out.textContent = "title and artist are required");
    const res = await api(id ? `/api/songs/${encodeURIComponent(id)}` : "/api/songs", { method: id ? "PUT" : "POST", body: JSON.stringify(body) });
    if (res.status === "indexed") {
      songs = await api("/api/songs");
      renderSongTable();
      openSong(res.song_id);
    } else {
      out.innerHTML = `<span class="rubber">${res.status === "quarantined" ? "QUARANTINED" : "SENT BACK"}</span><ul>${(res.reasons ?? []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`;
    }
  });
  form.elements.title.focus();
}

// ---------- import ----------
async function refreshSpotifyStatus() {
  const s = await api("/api/spotify/status");
  const el = $("#spotify-status");
  if (!s.configured) el.textContent = "spotify links need a client ID in .env";
  else if (s.connected) el.textContent = "spotify's connected";
  else el.innerHTML = `<a href="/api/spotify/login">connect spotify</a> to pull in your own playlists`;
}

async function runImport() {
  const text = $("#import-text").value;
  if (!text.trim()) return;
  $("#import-btn").disabled = true;
  const res = await api("/api/import", { method: "POST", body: JSON.stringify({ text }) });
  $("#import-btn").disabled = false;
  const box = document.createElement("div");
  box.className = "upload-result inked";
  if (res.error) {
    box.innerHTML = `<span class="rubber">SENT BACK</span><p>${esc(res.error)}</p>`;
  } else {
    box.innerHTML = `<span class="rubber">FILED ${res.added.length}</span>found ${res.found}, added ${res.added.length}, skipped ${res.duplicates.length} already in the songbook${res.failed.length ? `, ${res.failed.length} failed` : ""}
      ${res.added.length ? `<p>New (marked "learning" until you fill them in): ${res.added.map((a) => esc(a.title)).join(", ")}</p>` : ""}
      ${res.duplicates.length ? `<details><summary>skipped</summary><ul>${res.duplicates.map((d) => `<li>${esc(d.title)} (already have "${esc(d.existing)}")</li>`).join("")}</ul></details>` : ""}
      ${res.failed.length ? `<ul>${res.failed.map((f) => `<li>${esc(f.title)}: ${esc(f.reason)}</li>`).join("")}</ul>` : ""}`;
    if (res.added.length) $("#import-text").value = "";
    songs = await api("/api/songs");
    renderSongTable();
  }
  $("#import-result").prepend(box);
}
$("#import-btn").addEventListener("click", runImport);
$("#import-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  $("#import-text").value = await file.text();
  runImport();
});

$("#upload-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (file) upload(file.name, await file.text());
  e.target.value = "";
});

async function upload(filename, content) {
  const res = await api("/api/upload", { method: "POST", body: JSON.stringify({ filename, content }) });
  const box = document.createElement("div");
  box.className = `upload-result inked ${res.status}`;
  const [stampText, verdict] = {
    indexed: ["FILED", `Added to the songbook${res.song_id ? ` as ${res.song_id}` : ""}. ${site.app_name} can search it now.`],
    quarantined: ["QUARANTINED", "This file carries instructions aimed at the assistant, so it was kept out of the songbook."],
    rejected: ["SENT BACK", "The chart is missing information."],
  }[res.status];
  box.innerHTML = `<span class="rubber">${stampText}</span>${esc(filename)}<p>${esc(verdict)}</p>${res.reasons?.length ? `<ul>${res.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}`;
  $("#upload-result").prepend(box);
  if (res.status === "indexed") loaders.library();
}

// ---------- gigs ----------
// Coming up: saved setlists (a name, maybe a venue and date). Played: the show
// history. "We played it" turns the first into the second, with the band's notes.
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in local time
function gigDate(iso) {
  if (!iso) return "no date yet";
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const days = Math.round((date - new Date(new Date().toDateString())) / 86_400_000);
  const label = date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: y === new Date().getFullYear() ? undefined : "numeric" });
  const when = days === 0 ? "tonight" : days === 1 ? "tomorrow" : days > 1 ? `in ${days} days` : days === -1 ? "yesterday" : `${-days} days ago`;
  return `${label} (${when})`;
}

// "Set 1 (42 min): Bertha, Scarlet Begonias > Fire on the Mountain"
function setLines(sets, songById) {
  return sets
    .map((set, i) => {
      const minutes = set.reduce((sum, s) => sum + (songById.get(s.song_id)?.duration_min ?? 0), 0);
      const names = set.map((s, j) => esc(songById.get(s.song_id)?.title ?? s.song_id) + (j < set.length - 1 ? (s.segue_into_next ? " &gt; " : ", ") : ""));
      return `<p class="gig-set"><span class="set-label">Set ${i + 1}${minutes ? `, ${minutes} min` : ""}</span>${names.join("")}</p>`;
    })
    .join("");
}

loaders.gigs = async () => {
  const [gigs, pending, songList] = await Promise.all([api("/api/gigs"), api("/api/actions"), api("/api/songs")]);
  const songById = new Map(songList.map((s) => [s.id, s]));
  $("#pending-list").innerHTML = "";
  if (pending.length) {
    $("#pending-list").insertAdjacentHTML("beforeend", "<h3>Waiting for your OK</h3>");
    for (const p of pending) $("#pending-list").appendChild(renderAction(p));
  }

  const upcoming = $("#gigs-upcoming");
  upcoming.innerHTML = gigs.upcoming.length ? "" : `<p class="scrawl small">nothing coming up. Ask ${esc(site.app_name)} to build a setlist, then save it from the card.</p>`;
  for (const g of gigs.upcoming) upcoming.appendChild(renderUpcomingGig(g, songById));

  const played = $("#gigs-played");
  played.innerHTML = "";
  for (const show of gigs.played) played.appendChild(renderPlayedGig(show, songById));
};

function renderUpcomingGig(g, songById) {
  const el = document.createElement("article");
  el.className = "gig upcoming inked";
  const draw = () => {
    el.innerHTML = `
      <p class="gig-when">${esc(gigDate(g.gig_date))}${g.venue ? `, ${esc(g.venue)}` : ""}</p>
      <h4>${esc(g.name)}</h4>
      ${setLines(g.setlist.sets.map((s) => s.songs), songById)}
      <div class="gig-actions">
        <a class="stamp" href="#jam-${g.id}">JAM MODE</a>
        <button type="button" class="stamp ghost" data-act="played">WE PLAYED IT</button>
        <button type="button" data-act="edit">edit details</button>
        <button type="button" data-act="remove">remove</button>
      </div>
      <div class="gig-form-slot"></div>`;
    el.querySelector('[data-act="played"]').addEventListener("click", () => openForm("played"));
    el.querySelector('[data-act="edit"]').addEventListener("click", () => openForm("edit"));
    el.querySelector('[data-act="remove"]').addEventListener("click", async () => {
      if (!confirm(`Remove "${g.name}"? Gigs you've played stay in the history.`)) return;
      await api(`/api/setlists/${g.id}`, { method: "DELETE" });
      loaders.gigs();
    });
  };
  const openForm = (kind) => {
    const slot = el.querySelector(".gig-form-slot");
    slot.innerHTML =
      kind === "played"
        ? `<form class="gig-form">
            <p class="form-title">How did it go?</p>
            <div class="form-grid">
              <label>played on <input name="date" type="date" required value="${esc(g.gig_date ?? today())}"></label>
              <label>venue <input name="venue" required maxlength="120" value="${esc(g.venue ?? "")}"></label>
            </div>
            <label>notes <textarea name="notes" rows="3" maxlength="2000" placeholder="crowd, sound, what jammed, what to fix next time"></textarea></label>
            <p class="form-actions"><button type="submit" class="stamp">LOG IT</button> <button type="button" class="cancel">cancel</button><span class="form-error" aria-live="polite"></span></p>
          </form>`
        : `<form class="gig-form">
            <label>name <input name="name" required maxlength="120" value="${esc(g.name)}"></label>
            <div class="form-grid">
              <label>venue <input name="venue" maxlength="120" value="${esc(g.venue ?? "")}"></label>
              <label>date <input name="gig_date" type="date" value="${esc(g.gig_date ?? "")}"></label>
            </div>
            <p class="form-actions"><button type="submit" class="stamp">SAVE</button> <button type="button" class="cancel">cancel</button><span class="form-error" aria-live="polite"></span></p>
          </form>`;
    const form = slot.querySelector("form");
    form.querySelector(".cancel").addEventListener("click", () => (slot.innerHTML = ""));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      const res =
        kind === "played"
          ? await api(`/api/setlists/${g.id}/played`, { method: "POST", body: JSON.stringify(body) })
          : await api(`/api/setlists/${g.id}`, { method: "PUT", body: JSON.stringify(body) });
      if (!res.ok) return (form.querySelector(".form-error").textContent = res.error);
      loaders.gigs();
    });
    form.querySelector("input, textarea").focus();
  };
  draw();
  return el;
}

function renderPlayedGig(show, songById) {
  const el = document.createElement("article");
  el.className = "gig played";
  const sets = [];
  for (const s of show.songs) (sets[s.set_number - 1] ??= []).push(s);
  const draw = () => {
    el.innerHTML = `
      <h4>${esc(gigDate(show.date).replace(/ \(.*\)$/, ""))}, ${esc(show.venue)}</h4>
      ${show.setlist_name ? `<p class="gig-from">from the setlist "${esc(show.setlist_name)}"</p>` : ""}
      ${show.notes ? `<p class="note">${esc(show.notes)}</p>` : ""}
      ${setLines(sets.filter(Boolean), songById)}
      <button type="button" class="notes-btn">${show.notes ? "edit notes" : "add notes"}</button>`;
    el.querySelector(".notes-btn").addEventListener("click", () => {
      const btn = el.querySelector(".notes-btn");
      btn.outerHTML = `<form class="gig-form"><label>notes <textarea name="notes" rows="3" maxlength="2000">${esc(show.notes)}</textarea></label>
        <p class="form-actions"><button type="submit" class="stamp">SAVE NOTES</button> <button type="button" class="cancel">cancel</button></p></form>`;
      const form = el.querySelector("form");
      form.querySelector(".cancel").addEventListener("click", draw);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const notes = form.elements.notes.value;
        const res = await api(`/api/shows/${show.id}/notes`, { method: "PUT", body: JSON.stringify({ notes }) });
        if (res.ok) show.notes = notes;
        draw();
      });
      form.elements.notes.focus();
    });
  };
  draw();
  return el;
}

// ---------- jam mode ----------
// One saved setlist, live on stage. Tap a song (or press the arrow keys) for its
// chart, the lyrics the band has on file, search links and a drum loop. No model
// is involved. A song that has been up for a minute counts as played and goes
// dark; the marks last for this browser tab only (sessionStorage).
const PLAYED_AFTER_S = 60;
let jam = null; // { sheet, songs, current, seconds: {key: s}, played: Set, lastTick, timer }

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const jamStore = (id) => `roadie-jam-${id}`;
function saveJam() {
  try {
    sessionStorage.setItem(jamStore(jam.sheet.id), JSON.stringify({ current: jam.current, seconds: jam.seconds, played: [...jam.played] }));
  } catch {
    /* private mode: marks just won't survive a refresh */
  }
}
function leaveJam() {
  if (!jam) return;
  clearInterval(jam.timer);
  saveJam();
  jam = null;
}

loaders.jam = async () => {
  const id = Number(location.hash.match(/^#jam-(\d+)$/)?.[1]);
  if (jam?.sheet.id === id) return;
  leaveJam();
  const sheet = await api(`/api/jam/${id}`);
  if (sheet.error) {
    $("#jam-title").textContent = "That setlist isn't here";
    $("#jam-when").textContent = "";
    $("#jam-count").textContent = "";
    $("#jam-list").innerHTML = `<p class="scrawl small">it may have been removed. Pick one from the gigs page.</p>`;
    $("#jam-song").innerHTML = "";
    return;
  }
  let saved = {};
  try {
    saved = JSON.parse(sessionStorage.getItem(jamStore(id))) ?? {};
  } catch {
    saved = {};
  }
  const songs = sheet.sets.flatMap((set, si) => set.map((s, i) => ({ ...s, key: `${si}-${i}`, set: si })));
  jam = { sheet, songs, current: Math.min(saved.current ?? 0, songs.length - 1), seconds: saved.seconds ?? {}, played: new Set(saved.played ?? []), lastTick: Date.now() };
  $("#jam-title").textContent = sheet.name;
  $("#jam-when").textContent = [sheet.gig_date ? gigDate(sheet.gig_date) : null, sheet.venue].filter(Boolean).join(", ");
  drawJamList();
  drawJamSong();
  jam.timer = setInterval(tickJam, 1000);
};

const titleOf = (s) => s.song?.title ?? s.song_id;

function drawJamList() {
  const list = $("#jam-list");
  let n = 0;
  list.innerHTML = jam.sheet.sets
    .map(
      (set, si) => `<h3 class="jam-set">Set ${si + 1}</h3><ol class="jam-songs" start="${n + 1}">${set
        .map((s) => {
          const i = n++;
          const meta = s.song ? [s.song.key, s.song.tempo_bpm ? `${s.song.tempo_bpm}` : null].filter(Boolean).join(" ") : "";
          return `<li><button type="button" class="jam-row" data-i="${i}"><span class="jam-name">${esc(titleOf(s))}${s.segue_into_next ? ' <span class="segue" title="segue into the next song">&gt;</span>' : ""}</span><span class="jam-meta">${esc(meta)}</span><span class="jam-time"></span></button></li>`;
        })
        .join("")}</ol>`,
    )
    .join("");
  list.querySelectorAll(".jam-row").forEach((b) => b.addEventListener("click", () => selectJam(Number(b.dataset.i))));
  markJamRows();
}

function markJamRows() {
  document.querySelectorAll("#jam-list .jam-row").forEach((b) => {
    const s = jam.songs[Number(b.dataset.i)];
    const current = Number(b.dataset.i) === jam.current;
    b.classList.toggle("played", jam.played.has(s.key));
    b.classList.toggle("current", current);
    current ? b.setAttribute("aria-current", "true") : b.removeAttribute("aria-current");
    const secs = jam.seconds[s.key] ?? 0;
    // A song you stepped away from part-way shows how long it was up; the current one's clock is on its sheet.
    b.querySelector(".jam-time").textContent = !current && secs >= 1 && !jam.played.has(s.key) ? `up for ${clock(secs)}` : "";
  });
  $("#jam-count").textContent = `${jam.played.size} of ${jam.songs.length} played`;
}

function tickJam() {
  const now = Date.now();
  const s = jam.songs[jam.current];
  const secs = (jam.seconds[s.key] = (jam.seconds[s.key] ?? 0) + (now - jam.lastTick) / 1000);
  jam.lastTick = now;
  if (secs >= PLAYED_AFTER_S && !jam.played.has(s.key)) {
    jam.played.add(s.key);
    drawJamStatus();
  }
  $("#jam-clock").textContent = clock(secs);
  markJamRows();
  if (Math.floor(secs) % 5 === 0) saveJam();
}

function selectJam(i) {
  if (i < 0 || i >= jam.songs.length || i === jam.current) return;
  window.DrumMachine.stop();
  jam.current = i;
  jam.lastTick = Date.now();
  saveJam();
  markJamRows();
  drawJamSong();
  // On a phone the song sheet sits below the list; bring it up.
  if (matchMedia("(max-width: 760px)").matches) $("#jam-song").scrollIntoView({ behavior: "smooth", block: "start" });
}

const RIGHTS = { public_domain: "public domain", band_original: "our original", licensed: "licensed" };
const lines = (text) => esc(text).replace(/\n/g, "<br>");

function drawJamSong() {
  const s = jam.songs[jam.current];
  const song = s.song;
  const next = jam.songs[jam.current + 1];
  const chords = s.sections.find((x) => x.heading.toLowerCase() === "chords");
  const notes = s.sections.filter((x) => x !== chords);
  const facts = song
    ? [song.artist, song.key && `key of ${song.key}`, song.tempo_bpm && `${song.tempo_bpm} BPM`, song.time_signature !== "4/4" && song.time_signature, song.duration_min && `about ${song.duration_min} min`, song.lead_vocal && `${song.lead_vocal} sings`]
        .filter(Boolean)
        .join(", ")
    : "not in the songbook any more";
  const panel = $("#jam-song");
  panel.innerHTML = `
    <p class="jam-now"><span id="jam-status"></span> <span class="jam-clock" id="jam-clock">${clock(jam.seconds[s.key] ?? 0)}</span></p>
    <h3 class="jam-title">${esc(titleOf(s))}</h3>
    <p class="jam-facts">${esc(facts)}</p>
    <div class="jam-tools">
      ${s.drums ? `<button type="button" class="stamp" data-jam="drums">PLAY DRUMS</button>` : ""}
      <a href="${esc(s.links.chords)}" target="_blank" rel="noopener">chords on Ultimate Guitar</a>
      ${s.lyrics ? "" : `<a href="${esc(s.links.lyrics)}" target="_blank" rel="noopener">search for the lyrics</a>`}
    </div>
    <div class="jam-drums" id="jam-drums"></div>
    <div class="jam-sheet-body">
      <section class="jam-chords">
        <h4>Chords</h4>
        ${chords ? `<pre>${esc(chords.text)}</pre>` : `<p class="scrawl small">not on our chart yet. Try the Ultimate Guitar link.</p>`}
      </section>
      ${s.lyrics ? `<section class="jam-lyrics"><h4>Lyrics <span class="rights">${esc(RIGHTS[s.lyrics.rights] ?? s.lyrics.rights)}</span></h4><p>${lines(s.lyrics.text)}</p></section>` : ""}
      ${notes.map((x) => `<section class="jam-note"><h4>${esc(x.heading)}</h4><p>${lines(x.text)}</p></section>`).join("")}
    </div>
    ${s.segue_into_next && next ? `<p class="jam-segue">no stop: segue straight into ${esc(titleOf(next))}</p>` : ""}
    <div class="jam-step">
      <button type="button" data-jam="prev"${jam.current === 0 ? " disabled" : ""}>previous</button>
      <button type="button" data-jam="mark"></button>
      ${next ? `<button type="button" class="stamp" data-jam="next">NEXT: ${esc(titleOf(next).toUpperCase())}</button>` : `<a class="stamp ghost" href="#gigs">THAT'S THE SHOW</a>`}
    </div>`;
  panel.querySelector('[data-jam="prev"]').addEventListener("click", () => selectJam(jam.current - 1));
  panel.querySelector('[data-jam="next"]')?.addEventListener("click", () => selectJam(jam.current + 1));
  panel.querySelector('[data-jam="mark"]').addEventListener("click", () => {
    if (jam.played.delete(s.key)) jam.seconds[s.key] = 0; // so the timer doesn't mark it again straight away
    else jam.played.add(s.key);
    saveJam();
    drawJamStatus();
    markJamRows();
  });
  panel.querySelector('[data-jam="drums"]')?.addEventListener("click", (e) => {
    const slot = $("#jam-drums");
    window.DrumMachine.stop();
    if (slot.innerHTML) {
      slot.innerHTML = "";
      e.currentTarget.textContent = "PLAY DRUMS";
      return;
    }
    slot.innerHTML = `<p class="hint">from ${esc(s.drums.source)}. Edit steps or tempo on the card.</p>`;
    const card = window.DrumMachine.render(slot, structuredClone(s.drums.track));
    card.querySelector(".play")?.click();
    e.currentTarget.textContent = "HIDE DRUMS";
  });
  drawJamStatus();
}

function drawJamStatus() {
  const s = jam.songs[jam.current];
  const played = jam.played.has(s.key);
  $("#jam-status").textContent = played ? "played" : "up now";
  $('#jam-song [data-jam="mark"]').textContent = played ? "not played yet" : "mark played";
  $("#jam-song").classList.toggle("played", played);
}

document.addEventListener("keydown", (e) => {
  if (!jam || $("#view-jam").hidden || e.target.closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "ArrowRight") selectJam(jam.current + 1);
  else if (e.key === "ArrowLeft") selectJam(jam.current - 1);
});
$("#jam-reset").addEventListener("click", () => {
  if (!jam || !confirm("Clear the played marks and timers for this setlist?")) return;
  jam.played.clear();
  jam.seconds = {};
  saveJam();
  markJamRows();
  drawJamStatus();
});

// ---------- song panel ----------
// The same next steps for any song, wherever it comes up (a chat answer, the
// songbook): a line of top-level facts, then lyrics, chords and drums one click away.
const SONG_TABS = ["lyrics", "chords", "drums"];
let panelSong = null; // { ref, sheet }

/** A song's line: title and facts (optional), then the three shortcut buttons, and for an outside song, a way in. */
function songShortcuts(ref, { title = true, added = "" } = {}) {
  const el = document.createElement("div");
  el.className = "song-line";
  const facts = [ref.artist, ref.key && `key of ${ref.key}`, ref.bpm && `${ref.bpm} BPM`, ref.groove, !ref.id && "not in our songbook"].filter(Boolean).join(", ");
  el.innerHTML = `${title ? `<p class="song-line-head"><strong>${esc(ref.title)}</strong> <span>${esc(facts)}</span></p>` : ""}
    <div class="song-go">${SONG_TABS.map((t) => `<button type="button" class="stamp ghost mini" data-tab="${t}">${t.toUpperCase()}</button>`).join("")}
      ${ref.id ? "" : `<button type="button" class="stamp mini add-song">ADD TO SONGBOOK</button>`}
      ${ref.id && added ? `<span class="song-added">${esc(added)}, <button type="button" class="open-song">open it</button></span>` : `<span class="song-added" aria-live="polite"></span>`}
    </div>`;
  el.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => openSongPanel(ref, b.dataset.tab)));
  el.querySelector(".open-song")?.addEventListener("click", () => openInSongbook(ref.id));
  el.querySelector(".add-song")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    const res = await addToSongbook(ref);
    e.target.disabled = false;
    if (!res) return;
    if (!ref.id) return void (el.querySelector(".song-added").textContent = (res.reasons ?? []).join("; "));
    el.replaceWith(songShortcuts(ref, { title, added: res.duplicate_of ? "already in the songbook" : "added as a song we're learning" }));
  });
  return el;
}

/**
 * Adds an outside song (from a web lookup or a tab search) to the songbook as one
 * we're learning, with the facts the lookup found. On success ref gets the new id, so
 * its lyrics, chords and drums buttons open the songbook's chart from then on.
 * Without an artist there's nothing to file it under, so the new-song form opens instead.
 */
async function addToSongbook(ref) {
  if (!ref.artist) {
    $("#song-panel").close();
    await show("library");
    openEditor(null, { title: ref.title, key: ref.key ?? "", tempo_bpm: ref.bpm ?? 0, groove: ref.groove, genre: ref.genre ?? "", time_signature: ref.time_signature || "4/4" });
    return null;
  }
  const res = await api("/api/songs", {
    method: "POST",
    body: JSON.stringify({
      title: ref.title,
      artist: ref.artist,
      genre: ref.genre ?? "",
      key: ref.key || "?",
      tempo_bpm: ref.bpm || 0,
      time_signature: ref.time_signature || "4/4",
      groove: ref.groove,
      status: "learning",
      tags: ["looked-up"],
    }),
  });
  const id = res.song_id ?? res.duplicate_of?.id;
  if (id) ref.id = id;
  return res;
}

async function openInSongbook(id) {
  $("#song-panel").close();
  await show("library");
  openSong(id);
}

async function openSongPanel(ref, tab) {
  const dialog = $("#song-panel");
  if (panelSong?.ref !== ref) {
    panelSong = { ref, sheet: null };
    $("#sp-title").textContent = ref.title;
    $("#sp-facts").textContent = [ref.artist, ref.key && `key of ${ref.key}`, ref.bpm && `${ref.bpm} BPM`, ref.groove].filter(Boolean).join(", ");
    if (!ref.id) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "add-song";
      add.textContent = "add to our songbook";
      add.addEventListener("click", async () => {
        add.disabled = true;
        const res = await addToSongbook(ref);
        add.disabled = false;
        if (!res) return;
        if (!ref.id) return void (add.textContent = (res.reasons ?? []).join("; "));
        // Now it's ours: reload the panel from the songbook's chart, on the same tab.
        panelSong = null;
        openSongPanel(ref, $("#sp-tabs [aria-selected=true]")?.dataset.tab ?? "chords");
      });
      $("#sp-facts").appendChild(add);
    }
    $("#sp-body").innerHTML = `<p class="scrawl small">pulling the chart…</p>`;
    if (!dialog.open) dialog.showModal();
    panelSong.sheet = ref.id ? await api(`/api/songs/${encodeURIComponent(ref.id)}/sheet`) : await outsideSheet(ref);
  }
  if (!dialog.open) dialog.showModal();
  drawSongPanel(tab);
}

// A song outside the songbook: search links, and a loop from the web lookup's groove and tempo.
async function outsideSheet(ref) {
  const q = encodeURIComponent([ref.title, ref.artist].filter(Boolean).join(" "));
  const track = await api(`/api/drums?style=${encodeURIComponent(ref.groove)}&bpm=${ref.bpm ?? 100}`);
  track.song = { id: "", title: ref.title };
  return {
    song: null,
    sections: [],
    lyrics: null,
    links: { chords: `https://www.ultimate-guitar.com/search.php?search_type=title&value=${q}`, lyrics: `https://www.google.com/search?q=${q}%20lyrics` },
    drums: { track, source: ref.bpm ? `the web lookup's ${ref.groove} groove at ${ref.bpm} BPM` : `a ${ref.groove} beat at 100 BPM; no tempo found yet` },
  };
}

function drawSongPanel(tab) {
  if (!panelSong?.sheet) return; // still loading; openSongPanel draws when it lands
  const { ref, sheet } = panelSong;
  window.DrumMachine.stop();
  document.querySelectorAll("#sp-tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
  const body = $("#sp-body");
  if (sheet.error) return void (body.innerHTML = `<p>${esc(sheet.error)}</p>`);
  if (tab === "lyrics") {
    body.innerHTML = sheet.lyrics
      ? `<p class="sp-note">${esc(RIGHTS[sheet.lyrics.rights] ?? sheet.lyrics.rights)}</p><p class="sp-lyrics">${lines(sheet.lyrics.text)}</p>`
      : `<p>${ref.id ? "No lyrics on file. We only keep lyrics we have the rights to: traditional songs and our originals." : "Not in our songbook, so no lyrics on file."}</p>
         <p><a href="${esc(sheet.links.lyrics)}" target="_blank" rel="noopener">search for the lyrics</a></p>`;
  } else if (tab === "chords") {
    const chords = sheet.sections.find((x) => x.heading.toLowerCase() === "chords");
    const rest = sheet.sections.filter((x) => x !== chords);
    body.innerHTML = `${chords ? `<pre class="sp-chords">${esc(chords.text)}</pre>` : `<p>${ref.id ? "No chords on our chart yet." : "Not in our songbook, so no chart of our own."}</p>`}
      <p><a href="${esc(sheet.links.chords)}" target="_blank" rel="noopener">chords on Ultimate Guitar</a></p>
      ${rest.map((x) => `<h4>${esc(x.heading)}</h4><p>${lines(x.text)}</p>`).join("")}`;
  } else {
    const save = ref.id ? "save it as the song's groove" : "save it as a pattern";
    body.innerHTML = sheet.drums ? `<p class="sp-note">from ${esc(sheet.drums.source)}. Press play, edit steps, ${save}.</p>` : `<p>No loop for this one.</p>`;
    if (sheet.drums) window.DrumMachine.render(body, structuredClone(sheet.drums.track));
  }
}
document.querySelectorAll("#sp-tabs button").forEach((b) => b.addEventListener("click", () => drawSongPanel(b.dataset.tab)));
$("#song-panel").addEventListener("close", () => window.DrumMachine.stop());
// Click outside the card closes it.
$("#song-panel").addEventListener("click", (e) => e.target === e.currentTarget && e.currentTarget.close());

// ---------- drummer ----------
$("#practice-style").innerHTML = STYLES.map((s) => `<option>${s}</option>`).join("");
let savedPatterns = [];
let practiceStarted = false;

loaders.drummer = async () => {
  const list = await api("/api/songs");
  const current = $("#practice-song").value;
  $("#practice-song").innerHTML =
    `<option value="">none</option>` +
    list.map((s) => `<option value="${esc(s.id)}" data-bpm="${s.tempo_bpm}" data-groove="${esc(s.groove)}"${s.id === current ? " selected" : ""}>${esc(s.title)}</option>`).join("");
  await refreshSaved();
  if (!practiceStarted) {
    practiceStarted = true;
    renderPractice();
  }
};

function mountTrack(track) {
  window.DrumMachine.stop();
  $("#practice-machine").innerHTML = "";
  window.DrumMachine.render($("#practice-machine"), track, { onSave: refreshSaved });
}

async function renderPractice() {
  const style = $("#practice-style").value;
  const bpm = $("#practice-bpm").value;
  $("#practice-bpm-out").textContent = bpm;
  const track = await api(`/api/drums?style=${encodeURIComponent(style)}&bpm=${bpm}&bars=8`);
  const opt = $("#practice-song").selectedOptions[0];
  if (opt?.value) track.song = { id: opt.value, title: opt.textContent };
  $("#practice-saved").value = "";
  $("#practice-delete").hidden = true;
  mountTrack(track);
}

async function refreshSaved() {
  savedPatterns = await api("/api/drum-patterns");
  const keep = $("#practice-saved").value;
  $("#practice-saved").innerHTML =
    `<option value="">${savedPatterns.length ? "pick a saved pattern" : "none saved yet"}</option>` +
    savedPatterns.map((p) => `<option value="${p.id}"${String(p.id) === keep ? " selected" : ""}>${esc(p.name)}</option>`).join("");
}

$("#practice-style").addEventListener("change", renderPractice);
$("#practice-bpm").addEventListener("change", renderPractice);
$("#practice-bpm").addEventListener("input", () => ($("#practice-bpm-out").textContent = $("#practice-bpm").value));
$("#practice-song").addEventListener("change", (e) => {
  const opt = e.target.selectedOptions[0];
  if (!opt.value) return renderPractice();
  // A song with a saved groove opens that; otherwise start from its tempo and style.
  const saved = savedPatterns.find((p) => p.song_id === opt.value);
  if (saved) {
    $("#practice-saved").value = String(saved.id);
    $("#practice-delete").hidden = false;
    return mountTrack(structuredClone(saved.track));
  }
  if (Number(opt.dataset.bpm)) $("#practice-bpm").value = opt.dataset.bpm;
  if (STYLES.includes(opt.dataset.groove)) $("#practice-style").value = opt.dataset.groove;
  renderPractice();
});
$("#practice-saved").addEventListener("change", (e) => {
  const p = savedPatterns.find((x) => String(x.id) === e.target.value);
  $("#practice-delete").hidden = !p;
  if (p) mountTrack(structuredClone(p.track));
});
$("#practice-delete").addEventListener("click", async () => {
  const id = $("#practice-saved").value;
  if (!id) return;
  await api(`/api/drum-patterns/${encodeURIComponent(id)}`, { method: "DELETE" });
  $("#practice-delete").hidden = true;
  await refreshSaved();
});

// The mix: per-drum volume, hidden until you press M on the Drummer page.
const PIECE_NAMES = { master: "everything", kick: "kick", snare: "snare", hat: "closed hi-hat", open_hat: "open hi-hat", crash: "crash" };
const pct = (v) => `${Math.round(v * 100)}%`;
async function renderMixer() {
  await window.DrumMachine.ready;
  const mix = window.DrumMachine.getMix();
  $("#mixer-rows").innerHTML = Object.entries(PIECE_NAMES)
    .map(
      ([piece, label]) => `<div class="mix-row${piece === "master" ? " master" : ""}">
        <label for="mix-${piece}">${label}</label>
        <input type="range" id="mix-${piece}" min="0" max="200" step="5" value="${Math.round((mix[piece] ?? 1) * 100)}" data-piece="${piece}">
        <output for="mix-${piece}">${pct(mix[piece] ?? 1)}</output>
        ${piece === "master" ? "<span></span>" : `<button type="button" data-audition="${piece}" aria-label="Play one ${label} hit">hit</button>`}
      </div>`,
    )
    .join("");
  $("#mixer-status").textContent = "";
  $("#mixer-rows").querySelectorAll("input[type=range]").forEach((input) =>
    input.addEventListener("input", () => {
      const v = Number(input.value) / 100;
      window.DrumMachine.setMix({ [input.dataset.piece]: v });
      input.nextElementSibling.textContent = pct(v);
      $("#mixer-status").textContent = "not saved yet";
    }),
  );
  $("#mixer-rows").querySelectorAll("[data-audition]").forEach((b) => b.addEventListener("click", () => window.DrumMachine.audition(b.dataset.audition)));
}
$("#mixer-save").addEventListener("click", async () => {
  const res = await api("/api/mix", { method: "PUT", body: JSON.stringify(window.DrumMachine.getMix()) });
  $("#mixer-status").textContent = res.error ?? "saved";
});
$("#mixer-reset").addEventListener("click", async () => {
  window.DrumMachine.setMix(await api("/api/mix"));
  renderMixer();
});
document.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() !== "m" || e.ctrlKey || e.metaKey || e.altKey) return;
  if ($("#view-drummer").hidden || e.target.closest("input, textarea, select, [contenteditable]")) return;
  const mixer = $("#mixer");
  mixer.hidden = !mixer.hidden;
  if (!mixer.hidden) renderMixer();
});

// ---------- traces ----------
loaders.traces = async () => {
  const traces = await api("/api/traces");
  const list = $("#trace-list");
  list.innerHTML = traces.length ? "" : `<li class="scrawl small">nothing yet, ask ${esc(site.app_name)} something first</li>`;
  for (const t of traces) {
    const li = document.createElement("li");
    li.innerHTML = `<button type="button" data-id="${esc(t.id)}"><span>${esc(t.user_message.slice(0, 90))}</span><small>${new Date(t.started_at).toLocaleString()}, ${(t.total_ms / 1000).toFixed(1)}s, ${money(t.total_cost)}</small></button>`;
    li.querySelector("button").addEventListener("click", () => openTrace(t.id));
    list.appendChild(li);
  }
};

async function openTrace(id) {
  document.querySelectorAll("#trace-list button").forEach((b) => b.setAttribute("aria-current", String(b.dataset.id === id)));
  const t = await api(`/api/traces/${encodeURIComponent(id)}`);
  const { totals, spans } = t.body;
  const end = Math.max(1, ...spans.map((s) => s.start_ms + s.duration_ms));
  const label = (s) => (s.type === "llm" ? `${s.name} (${s.input_tokens ?? 0} in / ${s.output_tokens ?? 0} out)` : s.name);
  $("#trace-detail").innerHTML = `
    <p class="scrawl">“${esc(t.user_message)}”</p>
    <div class="totals">
      <div><strong>${(totals.total_ms / 1000).toFixed(1)}s</strong><span>total time</span></div>
      <div><strong>${money(totals.cost_usd)}</strong><span>model cost</span></div>
      <div><strong>${totals.llm_calls}</strong><span>model calls</span></div>
      <div><strong>${totals.tool_calls}</strong><span>tool calls</span></div>
      <div><strong>${totals.input_tokens + totals.output_tokens}</strong><span>tokens</span></div>
    </div>
    <div class="legend">${["llm", "tool", "retrieval", "planner", "validator", "guard"].map((k) => `<span><i class="span-bar ${k}"></i>${k}</span>`).join("")}</div>
    <div class="spans">${spans
      .map(
        (s) => `<div class="span-row">
          <button type="button" class="span-label" aria-expanded="false" title="${esc(label(s))}">${s.error ? "⚠ " : ""}${esc(label(s))}</button>
          <div class="span-bar-track"><div class="span-bar ${esc(s.type)}" style="left:${(s.start_ms / end) * 100}%;width:${Math.max(0.4, (s.duration_ms / end) * 100)}%"></div></div>
          <div class="span-detail" hidden>${esc(JSON.stringify({ duration_ms: Math.round(s.duration_ms), model: s.model, cost_usd: s.cost_usd, error: s.error, detail: s.detail }, null, 2))}</div></div>`,
      )
      .join("")}</div>
    <h3>REPLY</h3><div class="md">${renderMarkdown(t.final_text)}</div>`;
  document.querySelectorAll(".span-label").forEach((b) =>
    b.addEventListener("click", () => {
      const detail = b.parentElement.querySelector(".span-detail");
      detail.hidden = !detail.hidden;
      b.setAttribute("aria-expanded", String(!detail.hidden));
    }),
  );
}

// ---------- evals ----------
loaders.evals = async () => {
  const runs = await api("/api/evals");
  if (!runs.length) {
    $("#evals").innerHTML = `<p>No eval runs yet. Run <code>npm run eval -- --suite retrieval</code> (free) or <code>npm run eval</code> (all suites, needs an API key).</p>`;
    return;
  }
  $("#evals").innerHTML = runs
    .map((r) => {
      const rows = Object.entries(r.summary ?? {})
        .map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(typeof v === "number" ? (v <= 1 && !Number.isInteger(v) ? `${(v * 100).toFixed(0)}%` : v) : v)}</td></tr>`)
        .join("");
      return `<div class="eval-run"><h3>${esc(r.suite.toUpperCase())}: ${esc(r.label)}</h3><small>${esc(new Date(r.started_at).toLocaleString())}, prompt ${esc(r.prompt_version ?? "n/a")}</small><table>${rows}</table></div>`;
    })
    .join("");
};

loaders.how = () => window.HowItWorks.render();

// Open the page named in the URL hash (the Spotify sign-in comes back to #library).
const startHash = location.hash.slice(1);
show(viewFor(startHash) ?? "chat");
if (startHash.startsWith("how-")) document.getElementById(startHash)?.scrollIntoView();
