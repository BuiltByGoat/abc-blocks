// Browser glue: WebGL, Web Audio, speech and pointer events. Physics, rules, drawing and synthesis live in Blood.
const $ = (id) => document.getElementById(id);
const canvas = $("view");
let X, H = 0n;
const mem = {
  u8: (p, n) => new Uint8Array(X.memory.buffer, p >>> 0, Number(n)),
  f32: (p, n) => new Float32Array(X.memory.buffer, p >>> 0, Number(n)),
  u32: (p, n) => new Uint32Array(X.memory.buffer, p >>> 0, Number(n)),
};
const utf8 = new TextDecoder();
const text = (p, n) => utf8.decode(mem.u8(p, n));
const fail = (why) => { $("fail").textContent = why; $("fail").hidden = false; };

const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
const table = [null];
const keep = (o) => table.push(o) - 1;
let prog = null;

// Sound: mono buffers baked by Blood; speech from the browser or the embedded voice bank.
const pcm = [];
let ac = null, out = null, buffers = [], muted = false;
const spoken = [];
function wake() {
  if (!ac) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    ac = new Audio();
    out = ac.createDynamicsCompressor();
    out.connect(ac.destination);
    buffers = pcm.map((s) => { const b = ac.createBuffer(1, s.length, 44100); b.copyToChannel(s, 0); return b; });
  }
  if (ac.state === "suspended") ac.resume().catch(() => {});
  loadBank();
}
function sfx(id, gain, rate, pan) {
  if (muted || !ac || !buffers[id]) return;
  const s = ac.createBufferSource(), g = ac.createGain();
  s.buffer = buffers[id];
  s.playbackRate.value = rate;
  g.gain.value = gain;
  s.connect(g);
  if (ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = pan; g.connect(p); p.connect(out); }
  else g.connect(out);
  s.start();
}
// Speech: the browser's own voice when it has one and actually starts talking; otherwise the
// embedded Piper voice bank (VOICE sprite + VOICE_CUES [startMs, lengthMs]), played as clip sequences.
let bank = null, bankTried = false, voiceNodes = [], turn = 0, nativeOk = false;
const synth = "speechSynthesis" in window && !!window.SpeechSynthesisUtterance;
function loadBank() {
  if (bankTried || !ac) return;
  bankTried = true;
  const bytes = Uint8Array.from(atob(VOICE), (c) => c.charCodeAt(0));
  ac.decodeAudioData(bytes.buffer).then((b) => { bank = b; }, () => {});
}
function spellClip(w) {
  const t = w[0] + w.slice(1).toLowerCase();
  return VOICE_CUES["S" + w] ? "S" + w : "W" + t;
}
// Splits a spoken line from Blood into voice-bank clips.
function clipsFor(line) {
  let m;
  if ((m = /^([A-Z]) is for (\w+)$/.exec(line))) return ["L" + m[1], "P_isfor", "W" + m[2]];
  if ((m = /^Yes! ([A-Z]) is for (\w+)$/.exec(line))) return ["P_yes", "L" + m[1], "P_isfor", "W" + m[2]];
  if ((m = /^Find the letter ([A-Z])$/.exec(line))) return ["P_findletter", "L" + m[1]];
  if ((m = /^That is ([A-Z])\. Find ([A-Z])$/.exec(line))) return ["P_thatis", "L" + m[1], "P_find", "L" + m[2]];
  if ((m = /^Spell ([A-Z]+)$/.exec(line))) return ["P_spell", spellClip(m[1])];
  if ((m = /^([A-Z]+)! You spelled \1!$/.exec(line))) return [spellClip(m[1]), "P_youspelled", spellClip(m[1])];
  if (/^[A-Z]$/.test(line)) return ["L" + line];
  return [];
}
function stopVoice() {
  turn++;
  for (const n of voiceNodes) { try { n.stop(); } catch { /* already ended */ } }
  voiceNodes = [];
  if (synth) try { speechSynthesis.cancel(); } catch { /* ignore */ }
}
function playBank(line, mine, tries = 0) {
  if (mine !== turn || muted) return;
  wake();
  loadBank();
  if (!ac) return;
  if (!bank) {
    // Decoding takes a moment on first use; retry briefly.
    if (tries < 40) setTimeout(() => playBank(line, mine, tries + 1), 50);
    return;
  }
  let t = ac.currentTime + 0.02;
  for (const k of clipsFor(line)) {
    const cue = VOICE_CUES[k];
    if (!cue) continue;
    const n = ac.createBufferSource();
    n.buffer = bank;
    n.connect(out);
    n.onended = () => { voiceNodes = voiceNodes.filter((x) => x !== n); };
    n.start(t, cue[0] / 1000, cue[1] / 1000);
    voiceNodes.push(n);
    t += cue[1] / 1000 + 0.08;
  }
}
function say(line) {
  spoken.push(line);
  if (spoken.length > 20) spoken.shift();
  stopVoice();
  if (muted) return;
  const mine = turn;
  let voices = [];
  if (synth) try { voices = speechSynthesis.getVoices(); } catch { /* no voices */ }
  if (!voices.length) return playBank(line, mine);
  let started = false;
  const fallback = () => {
    if (started || mine !== turn) return;
    started = true;
    try { speechSynthesis.cancel(); } catch { /* ignore */ }
    playBank(line, mine);
  };
  try {
    // Lone capitals are read as letter names; words are lowered so they are not spelled out.
    const u = new SpeechSynthesisUtterance(line.replace(/\b[A-Z]{2,}\b/g, (w) => w.toLowerCase()));
    u.rate = 0.9;
    u.pitch = 1.1;
    u.onstart = () => { if (mine === turn) { started = true; nativeOk = true; } };
    u.onerror = fallback;
    speechSynthesis.speak(u);
    // A voice list that never speaks (or a stuck queue) falls back to the embedded bank.
    setTimeout(() => { if (!nativeOk || !started) fallback(); }, 150);
  } catch { fallback(); }
}

// Heads-up display, redrawn only when Blood reports a change.
const COLORS = ["#dc3833", "#2663db", "#d99800", "#0a9966", "#f26e0f", "#8045d1"];
const letterOf = (i) => String.fromCharCode(65 + i);
const state = { mode: 0, score: 0, stars: 0, words: 0, target: 0, filled: 0, done: 0, count: 0, word: "", clue: "" };
let shown = "";
function paintHud() {
  const s = state, key = JSON.stringify(s);
  if (key === shown) return;
  shown = key;
  document.querySelectorAll(".mode").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.mode) === s.mode)));
  $("stack").hidden = s.mode !== 0;
  $("find").hidden = s.mode !== 1;
  $("spell").hidden = s.mode !== 2;
  $("score").textContent = s.mode === 1 ? `\u2B50 ${s.stars}  \u00B7  Found ${s.score}` : s.mode === 2 ? `\u2B50 ${s.stars}  \u00B7  Words ${s.words}` : "";
  $("target").textContent = letterOf(s.target);
  $("findname").textContent = `Find the letter ${letterOf(s.target)}`;
  $("clue").textContent = s.clue;
  $("word").replaceChildren(...[...s.word].map((c, i) => Object.assign(document.createElement("span"), { textContent: c, className: s.filled >> i & 1 ? "on" : "" })));
  const banner = $("banner");
  banner.classList.toggle("yay", !!s.done);
  banner.textContent = s.mode === 0 ? "Drag, stack and toss the blocks!"
    : s.mode === 1 ? (s.done ? `\u{1F389} You found ${letterOf(s.target)}!` : `Find the letter ${letterOf(s.target)}`)
    : (s.done ? `\u{1F31F} ${s.word}! Great spelling!` : `Spell ${s.word}  \u00B7  ${s.word.length} letters`);
}

const env = {
  gl_program(vp, vn, fp, fn) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, text(vp, vn)], [gl.FRAGMENT_SHADER, text(fp, fn)]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return keep({ p, at: {} });
  },
  gl_use(i) { prog = table[i]; gl.useProgram(prog.p); },
  gl_floats(np, nn, kind, xp, xn) {
    const name = text(np, nn);
    const l = prog.at[name] !== undefined ? prog.at[name] : (prog.at[name] = gl.getUniformLocation(prog.p, name));
    if (!l) return;
    const xs = mem.f32(xp, xn);
    if (kind === 16) gl.uniformMatrix4fv(l, false, xs);
    else gl[`uniform${kind}fv`](l, xs);
  },
  gl_mesh(vp, vn, ip, inn, layout) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, mem.f32(vp, vn), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mem.u32(ip, inn), gl.STATIC_DRAW);
    const sizes = layout === 0 ? [3, 3] : [2];
    const stride = sizes.reduce((a, b) => a + b) * 4;
    sizes.reduce((off, size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, off);
      return off + size * 4;
    }, 0);
    gl.bindVertexArray(null);
    return keep({ vao, n: Number(inn) });
  },
  gl_draw(m) { const mesh = table[m]; gl.bindVertexArray(mesh.vao); gl.drawElements(gl.TRIANGLES, mesh.n, gl.UNSIGNED_INT, 0); },
  gl_image(w, h, p, n) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, mem.u8(p, n));
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return keep(t);
  },
  gl_begin() { gl.viewport(0, 0, canvas.width, canvas.height); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); },
  gl_state(test, write, blend) {
    test ? gl.enable(gl.DEPTH_TEST) : gl.disable(gl.DEPTH_TEST);
    gl.depthMask(!!write);
    blend ? gl.enable(gl.BLEND) : gl.disable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  },
  host_sfx: sfx,
  host_say: (p, n) => say(text(p, n)),
  host_pcm: (id, p, n) => { pcm[id] = mem.f32(p, n).slice(); },
  host_hud: (mode, score, stars, words, target, filled, done, count) => Object.assign(state, { mode, score, stars, words, target, filled, done, count }),
  host_word: (wp, wn, cp, cn) => { state.word = text(wp, wn); state.clue = text(cp, cn); },
};

async function main() {
  if (!gl) return fail("This game needs WebGL2. Please try a newer browser.");
  const bytes = Uint8Array.from(atob(WASM), (c) => c.charCodeAt(0));
  const module = await WebAssembly.compile(bytes);
  // The Blood runtime imports some symbols this page never reaches.
  const imports = {};
  for (const i of WebAssembly.Module.imports(module)) (imports[i.module] ??= {})[i.name] = env[i.name] ?? (() => 0);
  X = (await WebAssembly.instantiate(module, imports)).exports;
  X.__wasm_call_ctors?.();
  for (let i = 0; i < 8; i++) X.abc_sound(i);
  H = X.abc_open((Date.now() & 0x7fffffff) | 1);

  const resize = () => {
    const r = canvas.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(2, Math.round(r.width * d));
    canvas.height = Math.max(2, Math.round(r.height * d));
    X.abc_resize(H, r.width / Math.max(1, r.height));
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  const command = (what, arg = 0) => { wake(); X.abc_command(H, what, arg); };
  const point = (kind, e) => {
    const r = canvas.getBoundingClientRect();
    X.abc_pointer(H, kind, (e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2);
  };
  let finger = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (finger !== null) return;
    finger = e.pointerId;
    wake();
    canvas.setPointerCapture(e.pointerId);
    point(0, e);
    point(1, e);
  });
  canvas.addEventListener("pointermove", (e) => { if (e.pointerId === finger) point(0, e); });
  const up = (e) => { if (e.pointerId !== finger) return; finger = null; point(2, e); };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);

  for (let i = 0; i < 26; i++) {
    const b = Object.assign(document.createElement("button"), { textContent: letterOf(i) });
    b.style.background = COLORS[i % COLORS.length];
    b.addEventListener("click", () => command(1, i));
    $("tray").append(b);
  }
  document.querySelectorAll(".mode").forEach((b) => b.addEventListener("click", () => command(0, Number(b.dataset.mode))));
  $("shake").addEventListener("click", () => command(2));
  $("clear").addEventListener("click", () => command(3));
  $("next").addEventListener("click", () => command(4));
  $("again").addEventListener("click", () => command(5));
  $("hear").addEventListener("click", () => command(5));
  $("sound").addEventListener("click", () => {
    muted = !muted;
    wake();
    if (muted) stopVoice();
    $("sound").textContent = muted ? "\u{1F507} Sound Off" : "\u{1F50A} Sound On";
    $("sound").setAttribute("aria-pressed", String(!muted));
    sfx(4, 0.6, 1, 0);
  });
  document.addEventListener("visibilitychange", () => { if (ac) document.hidden ? ac.suspend() : ac.resume(); });

  let last = performance.now();
  const tick = (now) => {
    X.abc_frame(H, Math.max(0, (now - last) / 1000));
    last = now;
    paintHud();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  // Read-only hook for automated checks.
  const toPage = (nx, ny) => { const r = canvas.getBoundingClientRect(); return { px: r.left + (nx + 1) / 2 * r.width, py: r.top + (1 - ny) / 2 * r.height }; };
  window.abc = {
    state, spoken,
    get muted() { return muted; },
    get audio() { return { context: ac?.state ?? "none", buffers: buffers.length }; },
    get voice() { return { bank: bank ? { seconds: bank.duration, rate: bank.sampleRate } : null, playing: voiceNodes.length, clips: clipsFor }; },
    blocks: () => Array.from({ length: state.count }, (_, i) => {
      const f = (k) => X.abc_probe(H, i, k, 0);
      return { letter: letterOf(f(2)), x: f(3), y: f(4), ghost: !!f(5), ...toPage(f(0), f(1)) };
    }),
    slot: (i) => toPage(X.abc_probe(H, i, 0, 1), X.abc_probe(H, i, 1, 1)),
  };
}
main().catch((e) => { console.error(e); fail("The blocks could not start in this browser."); });
