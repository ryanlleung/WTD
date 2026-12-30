// The map moved by hand as in Google Maps and Earth, the same on the flat map, the globe and the 3D view: it glides on when let go, the
// wheel zooms smoothly and by how far it was turned, double tap, double tap held, two fingers tapped, the zoom buttons on a laptop,
// the compass, the right mouse button and the keys. The globe keeps north up: it tilts, but never turns. Synthetic flight.
//   node tests/offline/controls.js [http://127.0.0.1:8765] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "", NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LHR", icao: "EGLL", name: "London", lat: 51.47, lon: -0.45, tz: 1 }, to: { code: "IST", icao: "LTFM", name: "Istanbul", lat: 41.27, lon: 28.75, tz: 1 }, depMs: NOW + 2 * 3600e3, dur: 220, cruise: 370, follow: false, src: "public" };
// where the two airports' codes are drawn on the map: how far it has moved, turned and zoomed
const spy = () => { const C = CanvasRenderingContext2D.prototype, o = C.fillText; window.AP = {}; C.fillText = function (t, x, y, ...a) { if (this.canvas.id === "map" || this.canvas.id === "v3") for (const c of ["LHR", "IST"]) if (String(t) === c) window.AP[c] = [x, y]; return o.call(this, t, x, y, ...a); }; };
(async () => {
  if (OUT) require("fs").mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const open = async (view, width = 1440, height = 800) => {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, serviceWorkers: "block" }); await ctx.addInitScript(now => { const D0 = Date; window.Date = class extends D0 { constructor(...a) { a.length ? super(...a) : super(now); } static now() { return now; } }; }, NOW);   // not Playwright's clock: it also gives touches the time they were heard, not the time they were made
    await ctx.route("https://**", r => r.abort());
    const p = await ctx.newPage(); p.errs = []; p.on("pageerror", e => p.errs.push(String(e))); await p.addInitScript(spy); await p.addInitScript(w => localStorage.setItem("wtd:wf", w), JSON.stringify(WF));
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(1500); if (view !== "flat") await p.click(`[data-view="${view}"]`); await sleep(900);
    p.box = await p.locator("#stage").boundingBox(); p.mid = [p.box.x + p.box.width / 2, p.box.y + p.box.height / 2 + 26]; p.cdp = await ctx.newCDPSession(p); return p;
  };
  const at = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(JSON.parse(JSON.stringify(AP)))))));
  const still = async p => { let a = await at(p); for (let i = 0; i < 40; i++) { await sleep(120); const b = await at(p); if (JSON.stringify(a) === JSON.stringify(b)) return b; a = b; } return a; };
  const size = a => Math.hypot(a.IST[0] - a.LHR[0], a.IST[1] - a.LHR[1]), dir = a => Math.atan2(a.IST[1] - a.LHR[1], a.IST[0] - a.LHR[0]), mv = (a, b) => [0, 1].map(i => (b.IST[i] + b.LHR[i] - a.IST[i] - a.LHR[i]) / 2), turned = (a, b) => Math.abs(Math.atan2(Math.sin(dir(b) - dir(a)), Math.cos(dir(b) - dir(a))));
  const drag = async (p, dx, dy, o = {}) => { if (o.fling) { const t = Date.now() / 1000, ev = (type, x, k) => p.cdp.send("Input.dispatchMouseEvent", { type, x, y: p.mid[1], button: "left", buttons: 1, clickCount: 1, timestamp: t + k * 0.012 });   // with the times a hand would give: drawing here is slow
      await Promise.all([ev("mousePressed", p.mid[0], 0), ...Array.from({ length: 10 }, (_, i) => ev("mouseMoved", p.mid[0] + dx * (i + 1) / 10, i + 1)), ev("mouseReleased", p.mid[0] + dx, 11)]); return; }
    await p.mouse.move(...p.mid); await p.mouse.down(o); for (let i = 1; i <= 10; i++) { await p.mouse.move(p.mid[0] + dx * i / 10, p.mid[1] + dy * i / 10); await sleep(12); } await sleep(160); await p.mouse.up(o); };
  const touch = (p, type, q) => p.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: q.map((v, id) => ({ x: p.mid[0] + v[0], y: p.mid[1] + v[1], id })) });
  const one = async view => {
    const p = await open(view), pre = view === "3d" ? "v3" : "z", fit = view === "3d" ? "#v3Reset" : "#zFit", n = view + ": "; let a = await still(p), b;
    const home = async () => { await p.evaluate(s => document.querySelector(s).click(), fit); return still(p); };
    await drag(p, 60, 40); b = await still(p); check(Math.hypot(mv(a, b)[0] - 60, mv(a, b)[1] - 40) < 14, n + "a drag moves it by as much, and held still first it stays", mv(a, b)); a = await home();
    await drag(p, 60, 0, { fling: 1 }); b = await still(p); check(mv(a, b)[0] > 80 && mv(a, b)[0] < 900, n + "let go while moving, it glides on", mv(a, b)); a = await home();
    await p.mouse.move(...p.mid); for (let i = 0; i < 10; i++) await p.mouse.wheel(0, -10); b = await still(p); const w = size(b) / size(a); check(w > 1.15 && w < 1.35, n + "ten tenths of a wheel step zoom as one step", w); a = await home();
    await p.click(`#${pre}In`); b = await still(p); const z = size(b) / size(a); await p.click(`#${pre}Out`); const c = await still(p); check(z > 1.7 && z < 2.3 && Math.abs(size(c) / size(a) - 1) < 0.03, n + "+ and \u2212 zoom twice and back", [z, size(c) / size(a)]); a = await home();
    await p.mouse.dblclick(...p.mid); b = await still(p); check(size(b) / size(a) > 1.7 && await p.locator("#pickBox").isHidden(), n + "a double click zooms in, without a tap card", size(b) / size(a)); a = await home();
    await p.keyboard.press("ArrowRight"); b = await still(p); check(mv(a, b)[0] < -40, n + "an arrow key moves it", mv(a, b)); await p.keyboard.press("+"); const k = await still(p); check(size(k) / size(b) > 1.4, n + "+ zooms", size(k) / size(b)); await p.keyboard.press("r"); b = await still(p); check(Math.abs(size(b) / size(a) - 1) < 0.02 && Math.hypot(...mv(a, b)) < 3, n + "R: the first view again", mv(a, b));
    if (view === "globe") {
      await drag(p, 80, 0, { button: "right" }); b = await still(p); check(turned(a, b) < 0.01 && Math.hypot(...mv(a, b)) < 1, n + "the right button sideways doesn't turn it", [turned(a, b), mv(a, b)]);
      await drag(p, 0, 50, { button: "right" }); b = await still(p); check(Math.abs(b.IST[1] - b.LHR[1]) / Math.abs(a.IST[1] - a.LHR[1]) > 1.05, n + "the right button down tilts it", [a, b]); if (OUT) await p.screenshot({ path: `${OUT}/${view}.png` }); a = await home();
      await p.keyboard.press("Shift+ArrowRight"); b = await still(p); check(turned(a, b) < 0.01, n + "Shift and an arrow don't turn it", turned(a, b)); check(!await p.locator("#zNorth").count(), n + "no compass");
    } else if (view !== "flat") {
      await drag(p, 80, 0, { button: "right" }); b = await still(p); check(turned(a, b) > 0.2, n + "the right button turns it", turned(a, b));
      await p.click(`#${pre}North`); b = await still(p); const need = () => p.$eval(`#${pre}North svg`, e => e.style.transform); check(b.IST[0] > b.LHR[0] && b.IST[1] > b.LHR[1] && /\(-?0(\.0)?deg/.test(await need()), n + "the compass brings north up", [b, await need()]); if (OUT) await p.screenshot({ path: `${OUT}/${view}.png` });
      const q = await p.locator(`#${pre}North`).boundingBox(), x = q.x + 22, y = q.y + 22; await p.mouse.move(x, y - 18); await p.mouse.down(); for (let i = 1; i <= 9; i++) await p.mouse.move(x + 18 * Math.sin(i * Math.PI / 18), y - 18 * Math.cos(i * Math.PI / 18)); await p.mouse.up(); check(/\((8\d|9\d)/.test(await (await still(p), need())), n + "the compass dragged round turns it", await need());
      await home(); await p.keyboard.press("Shift+ArrowRight"); b = await still(p); check(turned(a, b) > 0.05, n + "Shift and an arrow turn it", turned(a, b));
    } else { const f = await p.$eval("#layerFl", e => (e.focus(), e.value)); await p.keyboard.press("ArrowRight"); b = await still(p); check(await p.inputValue("#layerFl") !== f && Math.hypot(...mv(a, b)) < 1, n + "a slider keeps its arrow keys", mv(a, b)); }
    check(!p.errs.length, n + "no page errors", p.errs); await p.context().close();
  };
  const phone = async late => {
    const p = await open("flat", 412, 820); let a = await still(p), b; check(await p.locator("#zIn").isHidden(), "phone: no zoom buttons");
    await touch(p, "touchStart", [[0, 0]]); await touch(p, "touchEnd", []); await sleep(600); check(await p.locator("#pickBox").isVisible(), "phone: one tap opens the card"); await p.click("#pickX");
if (late) await p.evaluate(() => document.getElementById("map").addEventListener("pointerup", () => { for (const t = performance.now(); performance.now() - t < 450;); }, { once: true }));   // a busy phone: the second tap is heard only after the first one's card was due
    { const q = [touch(p, "touchStart", [[0, -150]]), touch(p, "touchEnd", [])]; await sleep(80); q.push(touch(p, "touchStart", [[0, -150]])); for (let i = 1; i <= 10; i++) { await sleep(12); q.push(touch(p, "touchMove", [[0, 10 * i - 150]])); } q.push(touch(p, "touchEnd", [])); await Promise.all(q); } b = await still(p); check(size(b) / size(a) > 1.7 && await p.locator("#pickBox").isHidden(), "phone: double tap held and pulled down zooms in", size(b) / size(a));
    a = b; await Promise.all([touch(p, "touchStart", [[-40, 0], [40, 0]]), touch(p, "touchEnd", [])]); b = await still(p); check(size(b) / size(a) < 0.6, "phone: two fingers tapped zoom out", size(b) / size(a)); check(!p.errs.length, "phone: no page errors", p.errs); await p.context().close();
  };
  await Promise.all([one("flat"), one("globe"), one("3d"), phone(), phone(true)]); await browser.close(); process.exit(bad ? 1 : 0);
})();
