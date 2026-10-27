// A tiny Web Audio drum machine with an editable step grid.
// Each kit piece plays the band's sample (public/samples/<piece>.*) when one
// exists, otherwise a synthesised stand-in, at the level set in the mix. Scheduling runs slightly ahead of
// time so it keeps steady time even when the page is busy, and it reads the
// pattern on every step, so clicking a step while it plays changes it live.
//
// window.DrumMachine.render(container, track, { onSave }) draws a card.

(function () {
  let ctx = null;
  let noiseBuffer = null;
  let playing = null; // { timer, track, ui }
  let hatVoice = null; // a new hi-hat hit chokes the one still ringing
  const samples = {}; // piece -> AudioBuffer
  const mix = { master: 1, kick: 1, snare: 1, hat: 1, open_hat: 1, crash: 1 };

  // Rows top to bottom. "fill" replaces the snare on the last bar of each phrase.
  const ROWS = [
    ["crash", "crash"],
    ["open_hat", "open hat"],
    ["hat", "hat"],
    ["snare", "snare"],
    ["kick", "kick"],
    ["fill", "fill"],
  ];
  const CYCLE = [0, 0.7, 1, 0.25]; // rest, hit, accent, ghost

  function audio() {
    if (!ctx) {
      ctx = new AudioContext();
      noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    return ctx;
  }

  async function loadSamples() {
    try {
      const [list, levels] = await Promise.all([fetch("/api/samples").then((r) => r.json()), fetch("/api/mix").then((r) => r.json())]);
      Object.assign(mix, levels);
      const ac = audio();
      await Promise.all(
        Object.entries(list).map(async ([piece, url]) => {
          if (!url) return delete samples[piece];
          const bytes = await (await fetch(`${url}?v=${Date.now()}`)).arrayBuffer();
          samples[piece] = await ac.decodeAudioData(bytes);
        }),
      );
    } catch (err) {
      console.warn("Couldn't load drum samples; using synth sounds.", err);
    }
    return Object.keys(samples);
  }

  function playSample(piece, t, v) {
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = samples[piece];
    g.gain.value = v;
    src.connect(g).connect(ctx.destination);
    src.start(t);
    return { src, g };
  }

  // Fade out over a few milliseconds instead of cutting, which would click.
  function choke(voice, t) {
    try {
      if (voice.g) {
        voice.g.gain.setValueAtTime(voice.g.gain.value, t);
        voice.g.gain.linearRampToValueAtTime(0, t + 0.015);
      }
      voice.src.stop(t + 0.02);
    } catch { /* already stopped */ }
  }

  function noise(t, v, { freq, type, decay }) {
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = noiseBuffer;
    f.type = type; f.frequency.value = freq;
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + decay);
    src.connect(f).connect(g).connect(ctx.destination);
    src.start(t); src.stop(t + decay + 0.02);
    return { src };
  }

  const SYNTH = {
    kick(t, v) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.setValueAtTime(150, t);
      o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      g.gain.setValueAtTime(v, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      o.connect(g).connect(ctx.destination);
      o.start(t); o.stop(t + 0.4);
    },
    snare(t, v) {
      noise(t, v * 0.8, { freq: 1500, type: "bandpass", decay: 0.18 });
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 190;
      g.gain.setValueAtTime(v * 0.5, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      o.connect(g).connect(ctx.destination);
      o.start(t); o.stop(t + 0.12);
    },
    hat: (t, v) => noise(t, v * 0.35, { freq: 7000, type: "highpass", decay: 0.05 }),
    open_hat: (t, v) => noise(t, v * 0.3, { freq: 6500, type: "highpass", decay: 0.35 }),
    crash: (t, v) => noise(t, v * 0.35, { freq: 4500, type: "highpass", decay: 1.4 }),
  };

  function hit(piece, t, v) {
    const isHat = piece === "hat" || piece === "open_hat";
    if (isHat && hatVoice) choke(hatVoice, t);
    const level = v * (mix[piece] ?? 1) * mix.master;
    if (level <= 0) return;
    const voice = samples[piece] ? playSample(piece, t, level) : SYNTH[piece](t, level);
    if (isHat) hatVoice = voice ?? null;
  }

  /** Change levels live; returns the current mix. */
  function setMix(levels) {
    Object.assign(mix, levels);
    return { ...mix };
  }

  /** Play one hit now, for auditioning a level. */
  function audition(piece) {
    const ac = audio();
    if (ac.state === "suspended") ac.resume();
    hit(piece, ac.currentTime + 0.01, 0.7);
  }

  function stop() {
    if (!playing) return;
    clearInterval(playing.timer);
    playing.ui.button.textContent = "PLAY";
    playing.ui.cells.forEach((c) => c.classList.remove("now"));
    playing = null;
  }

  function start(track, ui) {
    stop();
    const ac = audio();
    if (ac.state === "suspended") ac.resume();
    let step = 0;
    let nextTime = ac.currentTime + 0.08;
    const state = { track, ui, timer: 0 };
    state.timer = setInterval(() => {
      // Read tempo and pattern every tick so edits apply immediately.
      const stepsPerBar = track.beats_per_bar * track.steps_per_beat;
      const stepDur = 60 / track.bpm / track.steps_per_beat;
      while (nextTime < ac.currentTime + 0.12) {
        const bar = Math.floor(step / stepsPerBar) % track.bars;
        const i = step % stepsPerBar;
        const isFillBar = track.fill_every > 0 && (bar + 1) % track.fill_every === 0;
        const r = track.tracks;
        if (r.kick[i]) hit("kick", nextTime, r.kick[i]);
        const snare = isFillBar ? r.fill[i] : r.snare[i];
        if (snare) hit("snare", nextTime, snare);
        if (r.hat[i]) hit("hat", nextTime, r.hat[i]);
        if (r.open_hat?.[i]) hit("open_hat", nextTime, r.open_hat[i]);
        if (r.crash?.[i]) hit("crash", nextTime, r.crash[i]);
        const delay = Math.max(0, (nextTime - ac.currentTime) * 1000);
        setTimeout(() => {
          if (playing !== state) return;
          ui.cells.forEach((c) => c.classList.toggle("now", Number(c.dataset.step) === i));
        }, delay);
        nextTime += stepDur;
        step++;
      }
    }, 25);
    playing = state;
    ui.button.textContent = "STOP";
  }

  const cellClass = (v) => (v >= 1 ? "step accent" : v >= 0.5 ? "step on" : v > 0 ? "step ghost" : "step");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function render(container, track, opts = {}) {
    // Older saved tracks may predate the crash/open-hat rows.
    const stepsPerBar = track.beats_per_bar * track.steps_per_beat;
    for (const [piece] of ROWS) track.tracks[piece] ??= new Array(stepsPerBar).fill(0);

    const root = document.createElement("div");
    root.className = "drum inked";
    const title = track.name ?? (track.song?.title ? `${track.song.title}, ${track.style}` : track.style);
    root.innerHTML = `
      <div class="drum-top">
        <button type="button" class="stamp play">PLAY</button>
        <strong>${esc(title)}</strong>
        <label class="tempo">at <input type="number" min="40" max="240" value="${track.bpm}" aria-label="Tempo in BPM"> bpm</label>
        <span>${track.beats_per_bar}/4</span>
        <label class="fill-toggle"><input type="checkbox"${track.fill_every > 0 ? " checked" : ""}> fill every <span class="fill-n">${track.fill_every || 4}</span> bars</label>
      </div>
      ${track.source ? `<p class="drum-source">${esc(track.source)}</p>` : ""}
      <div class="drum-grid" role="grid" aria-label="Drum pattern. Click a step to cycle: hit, accent, ghost, rest."></div>
      <form class="drum-save">
        <span class="hint">click steps to change them</span>
        <input type="text" maxlength="80" placeholder="name this pattern" aria-label="Pattern name" value="${esc(track.name ?? (track.song?.title ? `${track.song.title} groove` : ""))}">
        <button type="submit">save pattern</button>
        <span class="saved" aria-live="polite"></span>
      </form>`;

    const grid = root.querySelector(".drum-grid");
    const cells = [];
    for (const [piece, label] of ROWS) {
      const row = track.tracks[piece];
      const r = document.createElement("div");
      r.className = "drum-row";
      r.setAttribute("role", "row");
      const steps = document.createElement("div");
      steps.className = "drum-steps";
      steps.style.gridTemplateColumns = `repeat(${stepsPerBar}, 1fr)`;
      row.forEach((v, i) => {
        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = cellClass(v) + (i % track.steps_per_beat === 0 ? " beat" : "");
        cell.dataset.step = String(i);
        cell.setAttribute("aria-label", `${label} step ${i + 1}`);
        cell.addEventListener("click", () => {
          const next = CYCLE[(CYCLE.indexOf(row[i]) + 1) % CYCLE.length] ?? 0.7;
          row[i] = next;
          cell.className = cellClass(next) + (i % track.steps_per_beat === 0 ? " beat" : "") + (cell.classList.contains("now") ? " now" : "");
          if (next && ctx) hit(piece === "fill" ? "snare" : piece, ctx.currentTime, next); // audition the hit
        });
        steps.appendChild(cell);
        cells.push(cell);
      });
      r.innerHTML = `<span>${label}</span>`;
      r.appendChild(steps);
      grid.appendChild(r);
    }

    const button = root.querySelector(".play");
    const ui = { button, cells };
    button.addEventListener("click", () => {
      audio();
      return playing && playing.ui === ui ? stop() : start(track, ui);
    });
    // Fills on or off, live while playing. Off saves as fill_every 0; on brings back the last spacing.
    let fillEvery = track.fill_every || 4;
    const fillRow = grid.lastElementChild;
    const showFill = () => fillRow.classList.toggle("off", !(track.fill_every > 0));
    showFill();
    root.querySelector(".fill-toggle input").addEventListener("change", (e) => {
      if (track.fill_every > 0) fillEvery = track.fill_every;
      track.fill_every = e.target.checked ? fillEvery : 0;
      showFill();
    });
    root.querySelector(".tempo input").addEventListener("change", (e) => {
      track.bpm = Math.min(240, Math.max(40, Number(e.target.value) || track.bpm));
      e.target.value = track.bpm;
    });
    root.querySelector(".drum-save").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = root.querySelector(".drum-save input").value.trim();
      const status = root.querySelector(".saved");
      if (!name) return (status.textContent = "give it a name first");
      const res = await fetch("/api/drum-patterns", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, song_id: track.song?.id || null, track: { ...track, name } }),
      }).then((r) => r.json());
      status.textContent = res.error ? res.error : track.song?.id ? `saved, and it's now ${track.song.title}'s groove` : "saved";
      opts.onSave?.(res);
    });
    container.appendChild(root);
    return root;
  }

  window.DrumMachine = { render, stop, setMix, audition, getMix: () => ({ ...mix }), ready: loadSamples(), PIECES: ["kick", "snare", "hat", "open_hat", "crash"] };
})();
