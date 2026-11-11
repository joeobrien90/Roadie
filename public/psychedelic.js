// Psychedelic mode: the flower in the bottom-right corner. Behind the page,
// liquid blots in three contrasting colors drift and merge; every 8 seconds the
// three slide over to the next set. The swelling grain and the swaying flower
// are in styles.css under "psychedelic mode". With reduced motion on, the swirl
// is drawn once and nothing moves.

(function () {
  // Three colors at a time, far apart on the wheel so they read as contrast, not a rainbow.
  const SETS = [
    ["#ff4fa3", "#22c7c0", "#ffc93c"], // magenta, teal, gold
    ["#8b5cf6", "#9fdc2e", "#ff7a59"], // violet, lime, coral
    ["#2f7cf6", "#ff9f1c", "#ff5ca8"], // blue, orange, pink
    ["#1fb866", "#b14ff7", "#f5d01a"], // green, purple, yellow
  ];
  const STEP_S = 8; // each set holds for half its step, then slides into the next
  const CYCLE_S = STEP_S * SETS.length;

  const root = document.documentElement;
  const button = document.getElementById("psyche");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

  // ---- the swirl ----
  const canvas = document.createElement("canvas");
  canvas.id = "psyche-swirl";
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d");

  // Small 3D value noise: x and y across the page, z is time.
  const perm = new Uint8Array(512);
  const order = [...Array(256).keys()].sort(() => Math.random() - 0.5);
  for (let i = 0; i < 512; i++) perm[i] = order[i & 255];
  const hash = (x, y, z) => perm[(perm[(perm[x & 255] + y) & 255] + z) & 255] / 255;
  const fade = (t) => t * t * (3 - 2 * t);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => fade(Math.min(1, Math.max(0, (x - a) / (b - a))));
  function noise(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const u = fade(x - xi), v = fade(y - yi), w = fade(z - zi);
    const c = (dx, dy, dz) => hash(xi + dx, yi + dy, zi + dz);
    return lerp(
      lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
      lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
      w,
    );
  }
  // Warped so the blots swirl and stretch instead of sitting round.
  function swirl(x, y, z) {
    const wx = x + 1.8 * (noise(x * 0.5 + 11, y * 0.5, z) - 0.5);
    const wy = y + 1.8 * (noise(x * 0.5, y * 0.5 + 7, z) - 0.5);
    return (noise(wx, wy, z) + 0.5 * noise(wx * 2.2, wy * 2.2, z + 5)) / 1.5;
  }

  /** The three colors right now: a set holds for half a step, then slides into the next, as the halos do. */
  function colorsAt(seconds) {
    const pos = (seconds % CYCLE_S) / STEP_S;
    const k = Math.floor(pos);
    const slide = smoothstep(0.5, 1, pos - k);
    const from = SETS[k].map(rgb);
    const to = SETS[(k + 1) % SETS.length].map(rgb);
    return from.map((c, i) => c.map((v, j) => lerp(v, to[i][j], slide)));
  }

  // The softening happens here, on the 72-pixel-wide picture, before the browser
  // stretches it over the page. A CSS blur on the full-screen canvas did the same
  // job far more expensively, 24 times a second.
  let scratch = new Float32Array(0);
  function soften(d) {
    if (scratch.length !== d.length) scratch = new Float32Array(d.length);
    for (let pass = 0; pass < 2; pass++) {
      // Across, then down: a 5-pixel box blur each way.
      for (const [step, span, lines, lineStep] of [[4, W, H, W * 4], [W * 4, H, W, 4]]) {
        for (let line = 0; line < lines; line++) {
          const base = line * lineStep;
          for (let i = 0; i < span; i++) {
            for (let ch = 0; ch < 4; ch++) {
              let sum = 0;
              for (let k = -2; k <= 2; k++) sum += d[base + Math.min(span - 1, Math.max(0, i + k)) * step + ch];
              scratch[base + i * step + ch] = sum / 5;
            }
          }
        }
        d.set(scratch);
      }
    }
  }

  let W = 0, H = 0, img = null;
  function size() {
    W = 72;
    H = Math.max(32, Math.round((W * innerHeight) / innerWidth));
    canvas.width = W;
    canvas.height = H;
    img = ctx.createImageData(W, H);
  }

  let started = 0;
  function draw(now) {
    // A frame's timestamp can be a moment before the click that started the mode.
    const t = Math.max(0, now - started) / 1000;
    const z = t * 0.12;
    const [c0, c1, c2] = colorsAt(t);
    const d = img.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        // About 1.7 noise cells across the page: a few big pools of color rather than many pockets.
        const fx = (x / W) * 1.7, fy = (y / H) * 1.7 * (H / W) * 1.6;
        const n = swirl(fx, fy, z);
        // Three bands of the noise, one color each, feathered where they meet.
        // Wide bands, so neighboring colors blend over a long stretch.
        const w0 = 1 - smoothstep(0.28, 0.48, n);
        const w2 = smoothstep(0.52, 0.72, n);
        const w1 = Math.max(0, 1 - w0 - w2);
        const strength = 0.3 + 0.4 * noise(fx * 0.7 + 30, fy * 0.7, z * 0.6);
        const i = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) d[i + ch] = c0[ch] * w0 + c1[ch] * w1 + c2[ch] * w2;
        d[i + 3] = strength * 255;
      }
    }
    soften(d);
    ctx.putImageData(img, 0, 0);
  }

  let on = false;
  let frame = 0;
  let last = 0;
  function loop(now) {
    // About 24 frames a second is plenty for something this soft.
    if (now - last > 40) {
      draw(now);
      last = now;
    }
    frame = requestAnimationFrame(loop);
  }

  function setMode(next) {
    on = next;
    root.classList.toggle("psyche", on);
    button.setAttribute("aria-pressed", String(on));
    cancelAnimationFrame(frame);
    if (!on) return void canvas.remove();
    started = performance.now();
    size();
    document.body.prepend(canvas);
    if (still.matches) draw(started + STEP_S * 500);
    else frame = requestAnimationFrame(loop);
  }

  button.addEventListener("click", () => setMode(!on));
  addEventListener("resize", () => on && size());
})();
