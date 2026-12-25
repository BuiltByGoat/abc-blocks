// Checks the embedded voice bank: decodes it, and confirms Hear it / Say it again / taps
// play non-silent speech when the browser has no speechSynthesis voices.
// Run after ./build.sh:  PLAYWRIGHT=/path/to/node_modules/playwright node tests/audio.mjs
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT ?? "playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [], checks = [];
const ok = (name) => { checks.push(name); console.log("ok -", name); };

const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));
// Spy on voice playback: every AudioBufferSourceNode start/stop, and the signal reaching the speakers.
await page.addInitScript(() => {
  const P = AudioBufferSourceNode.prototype, start = P.start, stop = P.stop;
  window.__starts = [];
  P.start = function (when = 0, offset = 0, duration) {
    window.__starts.push({ when, offset, duration, len: this.buffer?.duration ?? 0, node: this, stopped: false });
    return start.call(this, when, offset, duration);
  };
  P.stop = function (...a) {
    for (const s of window.__starts) if (s.node === this) s.stopped = true;
    return stop.apply(this, a);
  };
  const connect = AudioNode.prototype.connect;
  window.__analyser = null;
  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = connect.call(this, dest, ...rest);
    if (dest instanceof AudioDestinationNode && !window.__analyser) {
      const a = this.context.createAnalyser();
      a.fftSize = 2048;
      connect.call(this, a);
      window.__analyser = a;
    }
    return r;
  };
  window.__rms = () => {
    const a = window.__analyser;
    if (!a) return 0;
    const buf = new Float32Array(a.fftSize);
    a.getFloatTimeDomainData(buf);
    return Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
  };
});
await page.goto(pathToFileURL(root + "dist/index.html").href);
await page.waitForFunction(() => window.abc?.state.count > 0);

const voices = await page.evaluate(() => ("speechSynthesis" in window ? speechSynthesis.getVoices().length : -1));
console.log("speechSynthesis voices:", voices);
assert.equal(voices, 0, "expected a browser with no speech voices");
ok("headless Chromium reports zero speechSynthesis voices");

// A real click unlocks audio, as a child's first tap would.
await page.click("#sound");
await page.click("#sound");
await page.waitForFunction(() => window.abc.voice.bank, null, { timeout: 5000 });
const bank = await page.evaluate(() => window.abc.voice.bank);
assert.equal(await page.evaluate(() => window.abc.muted), false);
console.log("voice bank:", bank, "context:", await page.evaluate(() => window.abc.audio.context));
assert.ok(bank.seconds > 30);
ok(`embedded MP3 sprite decodes via decodeAudioData (${bank.seconds.toFixed(1)} s @ ${bank.rate} Hz)`);

const coverage = await page.evaluate(() => {
  const L = "ABCDEFGHIJKLMNOPQRSTUVWXYZ", words = ["Apple","Bear","Cat","Dog","Elephant","Fish","Goat","Hat","Igloo","Jump","Kite","Lion","Moon","Nest","Owl","Pig","Queen","Rocket","Sun","Train","Umbrella","Van","Whale","Xylophone","Yarn","Zebra"];
  const spell = ["CAT","DOG","SUN","BUS","HAT","PIG","CAR","FOX","GOAT","STAR","FISH","BEAR"];
  const lines = [];
  for (let i = 0; i < 26; i++) {
    lines.push(L[i], `${L[i]} is for ${words[i]}`, `Find the letter ${L[i]}`, `Yes! ${L[i]} is for ${words[i]}`);
    for (let j = 0; j < 26; j++) if (i !== j) lines.push(`That is ${L[i]}. Find ${L[j]}`);
  }
  for (const w of spell) lines.push(`Spell ${w}`, `${w}! You spelled ${w}!`);
  const cues = JSON.parse(document.querySelector("script").textContent.match(/const VOICE_CUES = (\{.*?\});/)[1]);
  const bad = lines.filter((l) => { const c = window.abc.voice.clips(l); return !c.length || c.some((k) => !cues[k] || (cues[k][0] + cues[k][1]) / 1000 > window.abc.voice.bank.seconds + 0.05); });
  return { total: lines.length, bad };
});
assert.deepEqual(coverage.bad, []);
ok(`all ${coverage.total} possible spoken lines map to clips inside the sprite`);

const bankLen = bank.seconds;
const mark = () => page.evaluate(() => window.__starts.length);
const voiceStartsSince = (n) => page.evaluate(([n, len]) => window.__starts.slice(n).filter((s) => Math.abs(s.len - len) < 0.05).map((s) => ({ offset: +s.offset.toFixed(3), duration: +s.duration.toFixed(3), stopped: s.stopped })), [n, bankLen]);
async function loudest(ms) {
  let peak = 0;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    peak = Math.max(peak, await page.evaluate(() => window.__rms()));
    await page.waitForTimeout(40);
  }
  return peak;
}
async function expectSpeech(label, action) {
  const n = await mark();
  await action();
  // Speech can come a moment later (a tapped letter is spoken when it lands in its box).
  for (let i = 0; i < 30 && !(await voiceStartsSince(n)).length; i++) await page.waitForTimeout(100);
  await page.waitForTimeout(100);
  const starts = await voiceStartsSince(n);
  const rms = await loudest(900);
  const line = await page.evaluate(() => window.abc.spoken.at(-1));
  console.log(`${label}: "${line}" clips=${starts.length} peak rms=${rms.toFixed(4)}`);
  assert.ok(starts.length > 0, `${label}: no voice clip started`);
  assert.ok(rms > 0.01, `${label}: output silent (rms ${rms})`);
  await page.waitForTimeout(2600);
}
const blocks = () => page.evaluate(() => window.abc.blocks());
const tap = async (b) => { await page.mouse.move(b.px, b.py); await page.mouse.down(); await page.mouse.up(); };

// Explore (Stack & Play): tray letter and tapping a block.
await expectSpeech("explore tray A", () => page.locator("#tray button", { hasText: /^A$/ }).click());
await page.waitForTimeout(1500);
const some = (await blocks()).find((b) => !b.ghost);
await expectSpeech("explore tap block", () => tap(some));

// Find Letter: Say it again, wrong tap, right tap.
await page.click('[data-mode="1"]');
await page.waitForFunction(() => window.abc.state.mode === 1 && window.abc.state.count === 6);
await page.waitForTimeout(2500);
await expectSpeech("find Say it again", () => page.click("#again"));
let st = await page.evaluate(() => ({ ...window.abc.state }));
let target = String.fromCharCode(65 + st.target);
await expectSpeech("find wrong tap", async () => tap((await blocks()).find((b) => b.letter !== target && !b.ghost)));
await expectSpeech("find right tap", async () => tap((await blocks()).find((b) => b.letter === target && !b.ghost)));
await page.waitForFunction(() => window.abc.state.done === 0);

// Re-clicking Say it again stops the clip in progress and replays without overlap.
await page.click("#again");
await page.waitForTimeout(300);
let n = await mark();
await page.click("#again");
await page.waitForTimeout(200);
const replay = await voiceStartsSince(n);
const live = await page.evaluate(() => window.abc.voice.playing);
console.log("re-click: new clips", replay.length, "live voice nodes", live, "stopped earlier:", replay.every((s) => !s.stopped));
assert.ok(replay.length > 0 && replay.every((s) => !s.stopped), "replay did not start cleanly");
assert.equal(live, replay.length, "old voice clips still scheduled alongside the replay");
await page.waitForTimeout(3000);
assert.equal(await page.evaluate(() => window.abc.voice.playing), 0, "voice nodes linger after playback");
ok("Say it again re-click stops the current clip and replays without overlap");

// Spell Words: Hear it, letter tap, completion.
await page.click('[data-mode="2"]');
await page.waitForFunction(() => window.abc.state.mode === 2 && window.abc.state.filled === 0);
await page.waitForTimeout(2500);
await expectSpeech("spell Hear it", () => page.click("#hear"));
const word = (await page.evaluate(() => window.abc.state.word));
await expectSpeech("spell letter tap", async () => tap((await blocks()).find((b) => b.letter === word[0] && !b.ghost)));
await page.waitForFunction(() => window.abc.state.filled & 1);
for (let i = 1; i < word.length; i++) {
  await page.waitForTimeout(400);
  const b = (await blocks()).find((b) => b.letter === word[i] && !b.ghost);
  if (i === word.length - 1) await expectSpeech("spell completion", () => tap(b));
  else { await tap(b); await page.waitForFunction((i) => window.abc.state.filled >> i & 1, i); }
}

// Muted: no voice.
n = await mark();
await page.click("#sound");
await page.click('[data-mode="1"]');
await page.waitForTimeout(400);
await page.click("#again");
await page.waitForTimeout(500);
assert.equal((await voiceStartsSince(n)).length, 0, "voice played while muted");
ok("Sound Off keeps the voice silent");

await browser.close();
assert.deepEqual(errors, []);
ok("no console errors, warnings or page errors");
console.log(`${checks.length} checks passed`);
