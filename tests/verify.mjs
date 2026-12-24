// Plays all three modes in headless Chromium and captures the preview screenshots.
// Run after ./build.sh:  node tests/verify.mjs   (set PLAYWRIGHT to a module path if it is not installed here)
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT ?? "playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [], requests = [], checks = [];
const ok = (name) => { checks.push(name); console.log("ok -", name); };

async function open(options) {
  const page = await browser.newPage(options);
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => { if (!/^(file|data|blob):/.test(r.url())) requests.push(r.url()); });
  await page.goto(pathToFileURL(root + "dist/index.html").href);
  await page.waitForFunction(() => window.abc?.state.count > 0);
  return page;
}

const page = await open({ viewport: { width: 1280, height: 720 } });
const blocks = () => page.evaluate(() => window.abc.blocks());
const state = () => page.evaluate(() => ({ ...window.abc.state }));
const rest = async () => {
  let before = "";
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(250);
    const now = (await blocks()).map((b) => `${b.x.toFixed(1)},${b.y.toFixed(1)}`).join();
    if (now === before) return;
    before = now;
  }
};
const free = async (letter) => (await blocks()).find((b) => b.letter === letter && !b.ghost);
const tap = async (b) => { await page.mouse.move(b.px, b.py); await page.mouse.down(); await page.mouse.up(); };
const drag = async (from, to) => {
  await page.mouse.move(from.px, from.py);
  await page.mouse.down();
  await page.mouse.move(to.px, to.py, { steps: 12 });
  await page.waitForTimeout(600);
  await page.mouse.up();
};
const tray = (letter) => page.locator("#tray button", { hasText: letter }).click();

// Stack & Play
await rest();
assert.equal((await blocks()).length, 7);
ok("starts with a seven-block stack");
for (const l of ["D", "Z", "K"]) await tray(l);
await page.waitForFunction(() => window.abc.state.count === 10);
await rest();
ok("letter tray spawns blocks");
const before = await blocks();
await page.click("#shake");
await page.waitForTimeout(350);
const shaken = await blocks();
assert.ok(shaken.filter((b, i) => Math.hypot(b.x - before[i].x, b.y - before[i].y) > 0.5).length >= 7);
ok("shake and tumble throws the blocks");
await rest();
const grabbed = (await blocks()).sort((a, b) => b.y - a.y)[0];
await drag(grabbed, { px: 200, py: 250 });
await rest();
assert.ok((await blocks()).some((b) => b.letter === grabbed.letter && Math.abs(b.x - grabbed.x) > 1));
ok("a block can be dragged and dropped");
await page.click("#clear");
await page.waitForFunction(() => window.abc.state.count === 0);
ok("clear mat empties the mat");

// A tidy scene for the preview: the welcome stack plus a few dropped from the tray.
await page.click('[data-mode="0"]');
await page.waitForFunction(() => window.abc.state.count === 7);
for (const l of ["S", "M", "E"]) await tray(l);
await page.waitForFunction(() => window.abc.state.count === 10);
await rest();
await page.screenshot({ path: root + "preview-stack.png" });
assert.equal((await page.evaluate(() => window.abc.audio)).context, "running");
assert.equal((await page.evaluate(() => window.abc.audio)).buffers, 8);
ok("audio context runs with eight synthesized buffers");

// Find Letter
await page.click('[data-mode="1"]');
await page.waitForFunction(() => window.abc.state.mode === 1 && window.abc.state.count === 6);
await rest();
let s = await state();
const target = String.fromCharCode(65 + s.target);
await tap((await blocks()).find((b) => b.letter !== target));
await page.waitForTimeout(300);
assert.equal((await state()).score, 0);
ok("a wrong letter does not score");
await rest();
await tap(await free(target));
await page.waitForFunction(() => window.abc.state.score === 1 && window.abc.state.done === 1);
await page.waitForTimeout(250);
await page.screenshot({ path: root + "preview-find.png" });
await page.waitForFunction(() => window.abc.state.done === 0);
assert.equal((await blocks()).length, 6);
ok("finding the target scores and deals the next one");

// Spell Words: all twelve, by tap, with one drag into its box.
await page.click('[data-mode="2"]');
for (let n = 0; n < 12; n++) {
  await page.waitForFunction((n) => window.abc.state.mode === 2 && window.abc.state.words === n && window.abc.state.done === 0 && window.abc.state.filled === 0, n);
  await rest();
  const { word } = await state();
  for (let i = 0; i < word.length; i++) {
    if (n === 0 && i === 2) {
      await page.waitForTimeout(900);
      await page.screenshot({ path: root + "preview-spell.png" });
      await drag(await free(word[i]), await page.evaluate((i) => window.abc.slot(i), i));
    } else {
      // A block can start hidden behind another, so retry until its box fills.
      for (let tries = 0; tries < 4 && !((await state()).filled >> i & 1); tries++) {
        const block = await free(word[i]);
        assert.ok(block, `no free ${word[i]} block for ${word}`);
        await tap(block);
        await page.waitForFunction((i) => window.abc.state.filled >> i & 1, i, { timeout: 3000 }).catch(() => {});
      }
    }
    await page.waitForFunction((i) => window.abc.state.filled >> i & 1, i);
  }
  await page.waitForFunction(() => window.abc.state.done === 1);
  if (n === 0) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: root + "preview-spell-done.png" });
    ok("spelling a word celebrates (tap and drag both fill boxes)");
  }
  await page.click("#next");
}
ok("all twelve words can be spelled");

await page.click("#sound");
assert.equal(await page.evaluate(() => window.abc.muted), true);
assert.match(await page.textContent("#sound"), /Sound Off/);
ok("sound toggle mutes");

// Phone, touch.
const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
await phone.waitForTimeout(1500);
const top = (await phone.evaluate(() => window.abc.blocks())).sort((a, b) => b.y - a.y)[0];
await phone.touchscreen.tap(top.px, top.py);
await phone.locator("#tray button", { hasText: "Q" }).tap();
await phone.waitForFunction(() => window.abc.state.count === 8);
await phone.waitForTimeout(2000);
await phone.screenshot({ path: root + "preview-phone.png" });
for (const b of await phone.evaluate(() => window.abc.blocks())) assert.ok(b.px > 0 && b.px < 390, "block off screen");
ok("touch works on a phone-sized screen");

await browser.close();
assert.deepEqual(errors, []);
assert.deepEqual(requests, []);
ok("no console errors, page errors or network requests");
console.log(`${checks.length} checks passed`);
