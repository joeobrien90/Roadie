// The Pigeons' extras: the listening club and the practice poll. Loaded after
// app.js and uses its helpers ($, esc, api, loaders). Both pages only show when
// This site has them switched on; the server keeps their data in the site's own
// database (src/club.ts, src/practice.ts).

// ---------- listening club ----------
const shortDate = (iso) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });

// A post without a cover (a link we couldn't read, or the demo's) gets a printed one.
const COVER_INKS = [["#ff4fa3", "#22c7c0"], ["#8b5cf6", "#ffc93c"], ["#2f7cf6", "#ff9f1c"], ["#1fb866", "#b14ff7"], ["#ff7a59", "#2d2a6b"]];
function coverHtml(post, big) {
  if (post.image_url) return `<img src="${esc(post.image_url)}" alt="Cover of ${esc(post.title)}" loading="${big ? "eager" : "lazy"}" referrerpolicy="no-referrer">`;
  const hash = [...post.title].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const [a, b] = COVER_INKS[hash % COVER_INKS.length];
  return `<span class="made-cover" style="--a:${a};--b:${b};--tilt:${(hash % 40) - 20}deg" role="img" aria-label="${esc(post.title)}"><span>${esc(post.title)}</span></span>`;
}

function drawClub(posts) {
  const [week, ...older] = posts;
  const hero = $("#club-week");
  if (!week) {
    hero.innerHTML = `<p class="scrawl club-empty">no album yet. paste a link below and it's the album of the week.</p>`;
  } else {
    hero.innerHTML = `<article class="club-hero">
        ${week.image_url ? `<div class="club-blur" style="background-image:url('${esc(week.image_url)}')" aria-hidden="true"></div>` : ""}
        <a class="club-cover" href="${esc(week.url)}" target="_blank" rel="noopener noreferrer">${coverHtml(week, true)}</a>
        <div class="club-meta">
          <p class="scrawl">album of the week</p>
          <h3${week.title.length > 16 ? ' class="long"' : ""}>${esc(week.title)}</h3>
          ${week.artist ? `<p class="club-artist">${esc(week.artist)}</p>` : ""}
          ${week.note ? `<p class="club-note">${esc(week.note)}</p>` : ""}
          <p class="club-by">picked by ${esc(week.posted_by_name)}, ${esc(shortDate(week.posted_at))}</p>
          <a class="stamp" href="${esc(week.url)}" target="_blank" rel="noopener noreferrer">LISTEN ON ${esc(week.source.toUpperCase())}</a>
        </div>
      </article>`;
  }
  $("#club-history").innerHTML = older.length
    ? older
        .map(
          (p) => `<li><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" class="club-thumb">${coverHtml(p, false)}</a>
            <div><strong>${esc(p.title)}</strong>${p.artist ? `<br><small>${esc(p.artist)}</small>` : ""}<br><span class="club-by">${esc(p.posted_by_name)}, ${esc(shortDate(p.posted_at))}</span></div></li>`,
        )
        .join("")
    : `<li class="scrawl small">nothing older yet</li>`;
}

loaders.club = async () => {
  const posts = await api("/api/club");
  if (!posts.error) drawClub(posts);
};
$("#club-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const status = $("#club-status");
  const body = Object.fromEntries(new FormData(form).entries());
  if (!body.url.trim()) return void (status.textContent = "paste a link to the album first");
  status.textContent = "reading the link…";
  form.querySelector("button").disabled = true;
  const res = await api("/api/club", { method: "POST", body: JSON.stringify(body) });
  form.querySelector("button").disabled = false;
  if (res.error) return void (status.textContent = res.error);
  form.reset();
  status.textContent = "posted. it's the album of the week now.";
  drawClub(res);
  $("#club-week").scrollIntoView({ behavior: "smooth", block: "start" });
});

// ---------- practice poll ----------
let poll = [];
let monthShown = 0; // months from this one
let picked = null; // "YYYY-MM-DD"
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayIso = () => iso(new Date());
const longDate = (day) => new Date(`${day}T12:00`).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });

function drawCalendar() {
  const first = new Date();
  first.setDate(1);
  first.setMonth(first.getMonth() + monthShown);
  $("#cal-month").textContent = first.toLocaleDateString([], { month: "long", year: "numeric" });
  $("#cal-prev").disabled = monthShown <= -1;
  $("#cal-next").disabled = monthShown >= 12;
  const byDate = new Map(poll.map((d) => [d.date, d]));
  // Weeks start on Monday; pad with the days around the month.
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));
  const today = todayIso();
  const cells = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<span class="cal-dow" aria-hidden="true">${d}</span>`);
  for (let i = 0; i < 42; i++) {
    const day = new Date(start);
    day.setDate(start.getDate() + i);
    const key = iso(day);
    const p = byDate.get(key);
    const classes = ["cal-cell", day.getMonth() !== first.getMonth() && "other", key < today && "past", key === today && "today", p && "proposed", p?.heat && "hot", p?.mine && "mine", key === picked && "picked"]
      .filter(Boolean)
      .join(" ");
    const label = `${longDate(key)}${p ? `, ${p.count} in` : ""}`;
    cells.push(
      `<button type="button" class="${classes}" data-day="${key}" aria-label="${esc(label)}" aria-pressed="${key === picked}"${p?.heat ? ` style="--heat:${p.heat}"` : ""}>
        <span class="cal-num">${day.getDate()}</span>${p ? `<span class="cal-count">👍 ${p.count}</span>` : ""}
      </button>`,
    );
  }
  const grid = $("#cal-grid");
  grid.innerHTML = cells.join("");
  grid.querySelectorAll("[data-day]").forEach((b) =>
    b.addEventListener("click", () => {
      picked = b.dataset.day;
      drawCalendar();
      drawPicked();
    }),
  );
}

function drawPicked() {
  const box = $("#cal-day");
  if (!picked) return void (box.innerHTML = `<p class="scrawl small">pick a day on the calendar</p>`);
  const p = poll.find((d) => d.date === picked);
  const gone = picked < todayIso();
  let html = `<h3>${esc(longDate(picked))}</h3>`;
  if (p) {
    html += `<p>Proposed by ${esc(p.proposed_by_name)}. In so far (${p.count}): ${p.voters.map(esc).join(", ")}.</p>`;
    if (p.heat) html += `<p class="scrawl small">this is the day to beat</p>`;
    html += p.mine ? `<p class="scrawl small">you're in</p>` : gone ? "" : `<button type="button" class="stamp" id="cal-act">👍 I'M IN</button>`;
  } else {
    html += gone ? `<p>That day's gone.</p>` : `<p>Nobody's proposed a jam on this day yet.</p><button type="button" class="stamp" id="cal-act">PROPOSE A JAM</button>`;
  }
  html += `<p class="saved" id="cal-status"></p>`;
  box.innerHTML = html;
  $("#cal-act")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    const res = await api(`/api/practice/${picked}/${p ? "vote" : "propose"}`, { method: "POST" });
    if (res.error) {
      e.target.disabled = false;
      return void ($("#cal-status").textContent = res.error);
    }
    poll = res;
    drawCalendar();
    drawPicked();
  });
}

loaders.practice = async () => {
  const res = await api("/api/practice");
  if (res.error) return;
  poll = res;
  drawCalendar();
  drawPicked();
};
$("#cal-prev").addEventListener("click", () => {
  monthShown--;
  drawCalendar();
});
$("#cal-next").addEventListener("click", () => {
  monthShown++;
  drawCalendar();
});

// app.js opens the page named in the URL before this file loads; fill it in if it's one of these.
const openedOn = location.hash.slice(1);
if (openedOn === "club" || openedOn === "practice") loaders[openedOn]();
