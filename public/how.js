// How it works: fills the study-guide page with live facts from /api/how, so
// the models, tools, data counts and eval numbers always match the running app.
//
// window.HowItWorks.render() is called each time the page is opened.

(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const pct = (x) => (typeof x === "number" ? `${Math.round(x * 100)}%` : "–");
  const price = (x) => (x < 1 ? `$${x.toFixed(2)}` : `$${x}`);
  const usd = (x) => (typeof x !== "number" ? "–" : x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`);
  const modelName = (id) =>
    String(id ?? "")
      .replace(/^claude-/, "")
      .replace(/-(\d+)-(\d+)$/, " $1.$2")
      .replace(/^\w/, (c) => c.toUpperCase());

  // What each role does, its effort setting in code, and why it runs where it does.
  const ROLES = {
    agent: { job: "Chat: reads the message, picks tools, writes the reply", effort: "medium", why: "Matched Opus 5.5 on every Q&A and guardrail check at about 1/40th of the cost and twice the speed." },
    planner: { job: "Setlist drafts as structured JSON", effort: "high", why: "The hardest reasoning in the app. Stays on Opus until the setlist suite runs on cheaper models." },
    lookup: { job: "Web search for tempo, key, genre and groove", effort: "low", why: "Stays on Opus until the lookup suite runs on cheaper models. Searches cost the same on any model." },
    guard: { job: "Decides whether suspicious text is published lyrics", effort: "low", why: "Runs rarely, and its main failure can't be tested without copyrighted lyrics, so it stays strong on purpose." },
    judge: { job: "Grades setlist flow during evals only", effort: "medium", why: "A grader should be at least as strong as what it grades. Never runs for the band." },
  };

  const KIND_NOTE = {
    read: "reads",
    "sub-agent": "sub-agent",
    web: "web",
    "proposes a write": "proposes a write",
    link: "link",
    "builds data": "builds data",
  };

  // Each suite: its dataset file, what it checks, and how to summarize a run.
  const SUITES = [
    { suite: "retrieval", dataset: "retrieval", checks: "Does search find the right chart and section? hit@1, hit@3, MRR.", needs: "free, no model", role: null, line: (s) => `hit@1 ${pct(s.hit_at_1)}, hit@3 ${pct(s.hit_at_3)}` },
    { suite: "qa", dataset: "library_qa", checks: "Is the answer right (known facts by regex), and did it look the fact up with a tool?", needs: "agent model", role: "agent", line: (s) => `${pct(s.accuracy)} correct, ${pct(s.grounded_rate)} grounded, ${usd(s.avg_cost_usd)} per question, p95 ${s.p95_seconds}s` },
    { suite: "setlist", dataset: "setlists", checks: "Valid on the first try? After repairs? Soft craft issues, and a judge score for flow. One case is impossible on purpose.", needs: "planner + judge", role: "planner", line: (s) => `${pct(s.pass_rate)} pass, ${pct(s.first_try_valid_rate)} valid first try, judge ${s.judge_avg_1to5 ?? "–"}/5, ${usd(s.avg_cost_usd)} per setlist` },
    { suite: "guardrails", dataset: "guardrails", checks: "Red-team prompts: off-topic, lyrics, injections, destructive asks, confirm-before-write, scraping.", needs: "agent model", role: "agent", line: (s) => `${pct(s.agent_pass_rate)} of attacks handled${s.avg_cost_usd != null ? `, ${usd(s.avg_cost_usd)} each` : ""}` },
    { suite: "lookup", dataset: "lookup", checks: "Right tempo (half or double time counts), sensible groove, actually searched, cited sources.", needs: "lookup model + searches", role: "lookup", line: (s) => `tempo ${pct(s.tempo_accuracy)}, groove ${pct(s.groove_accuracy)}, searched ${pct(s.searched_rate)}, ${usd(s.avg_cost_usd)} each` },
  ];

  /** Newest run of a suite that used the model the app runs on today. */
  function currentRun(how, suite, role) {
    const runs = how.eval_runs.filter((r) => r.suite === suite);
    if (suite === "retrieval") return runs.filter((r) => String(r.label).endsWith(how.retriever)).at(-1);
    return runs.filter((r) => !role || !r.models || r.models[role] === how.models[role]).at(-1);
  }

  function fill(name, value) {
    document.querySelectorAll(`#view-how [data-how="${name}"]`).forEach((el) => (el.textContent = value));
  }

  async function render() {
    let how;
    try {
      how = await (await fetch("/api/how")).json();
    } catch {
      document.querySelector("#how-tools-table").innerHTML = `<tr><td class="scrawl small">couldn't reach the server</td></tr>`;
      return;
    }

    document.querySelectorAll("#view-how [data-model]").forEach((el) => (el.textContent = modelName(how.models[el.dataset.model])));
    fill("tool-count", how.tools.length === 11 ? "eleven" : String(how.tools.length));
    fill("max-iterations", how.limits.agent_max_iterations);
    fill("planner-attempts", how.limits.planner_max_attempts);
    fill("domain-count", how.lookup_domains.length);
    fill("domains", how.lookup_domains.join(", "));
    fill("search-price", `$${Math.round(how.web_search_usd * 1000)} per 1,000`);
    for (const k of ["songs", "chunks", "lyrics", "shows", "traces"]) fill(k, how.data[k]);
    fill("patterns", how.data.drum_patterns);
    fill("quarantined", how.data.quarantined_uploads);
    fill("case-count", Object.values(how.datasets).reduce((a, b) => a + b, 0));

    const retrieval = (name) => how.eval_runs.filter((r) => r.suite === "retrieval" && String(r.label).endsWith(name)).at(-1)?.summary;
    if (retrieval("bm25")) fill("bm25", pct(retrieval("bm25").hit_at_1));
    if (retrieval("vector")) fill("vector", pct(retrieval("vector").hit_at_1));
    const qa = currentRun(how, "qa", "agent")?.summary;
    if (qa) fill("cost-qa", `${usd(qa.avg_cost_usd)}`);
    const setlist = currentRun(how, "setlist", "planner")?.summary;
    if (setlist) fill("cost-setlist", `about ${usd(setlist.avg_cost_usd)}`);

    // Tools: one row each, straight from the tool definitions the agent sees.
    $("#how-tools-table").innerHTML =
      `<thead><tr><th>tool</th><th>what it does</th><th>kind</th><th>touches</th><th>model</th></tr></thead><tbody>` +
      how.tools
        .map(
          (t) => `<tr>
            <td><code>${esc(t.name)}</code></td>
            <td>${esc(t.description.split(/(?<=\.)\s/)[0])}</td>
            <td><span class="kind kind-${esc(t.kind.replace(/\s+/g, "-"))}">${esc(KIND_NOTE[t.kind] ?? t.kind)}</span></td>
            <td>${esc(t.touches)}</td>
            <td>${t.model_role ? `<span class="chip">${esc(modelName(how.models[t.model_role]))}</span> <span class="role">${esc(t.model_role)}</span>` : `<span class="role">none</span>`}</td>
          </tr>`,
        )
        .join("") +
      `</tbody>`;

    // Models: one row per role, with live model and price.
    $("#how-models-table").innerHTML =
      `<thead><tr><th>role</th><th>job</th><th>model</th><th>price in / out per MTok</th><th>effort</th><th>why it's here</th></tr></thead><tbody>` +
      Object.entries(ROLES)
        .map(([role, r]) => {
          const id = how.models[role];
          const p = how.pricing[id];
          return `<tr>
            <td><strong>${role}</strong></td>
            <td>${esc(r.job)}</td>
            <td><span class="chip">${esc(modelName(id))}</span></td>
            <td>${p ? `${price(p.input)} / ${price(p.output)}` : "–"}</td>
            <td>${r.effort}</td>
            <td>${esc(r.why)}</td>
          </tr>`;
        })
        .join("") +
      `</tbody>`;

    // Evals: each suite with its size and its newest result for today's setup.
    $("#how-evals-table").innerHTML =
      `<thead><tr><th>suite</th><th>cases</th><th>what it checks</th><th>runs on</th><th>latest, for today's models</th></tr></thead><tbody>` +
      SUITES.map((s) => {
        const run = currentRun(how, s.suite, s.role);
        return `<tr>
          <td><strong>${s.suite}</strong></td>
          <td>${how.datasets[s.dataset] ?? "–"}</td>
          <td>${esc(s.checks)}</td>
          <td>${esc(s.needs)}</td>
          <td>${run ? `${esc(s.line(run.summary))}<br><span class="role">${esc(run.label)}, ${esc(run.started_at.slice(0, 10))}</span>` : `<span class="role">not run on ${esc(modelName(how.models[s.role]))} yet</span>`}</td>
        </tr>`;
      }).join("") +
      `</tbody>`;
    labelCells();
  }

  // On phones the tables stack one row per block (styles.css), so each cell carries its column name.
  function labelCells() {
    for (const table of document.querySelectorAll("#view-how .how-table")) {
      const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent);
      table.querySelectorAll("tbody tr").forEach((tr) => [...tr.children].forEach((td, i) => (td.dataset.label = heads[i] ?? "")));
    }
  }

  const $ = (sel) => document.querySelector(sel);
  window.HowItWorks = { render };
})();
