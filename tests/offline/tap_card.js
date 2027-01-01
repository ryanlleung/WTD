// The card that a tap on the map opens: clear of the spot and of the buttons, whole, on every screen size and both maps. On a phone it is
// always at one place, the foot of the map; on a laptop beside the spot, going with it when the map is dragged, away while it is off the screen.
// Synthetic only (make_fixture.py's copy, served by serve.py). Prints PASS/FAIL lines.
//   node tests/offline/tap_card.js [http://127.0.0.1:8765] [out dir]
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3];
const NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 },
  to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: NOW - 2 * 3600e3, dur: 640, cruise: 370, follow: false };
(async () => {
  if (OUT) require("fs").mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });   // a computer's scroll bars take room, a phone's don't
  await Promise.all([[2560, 1300, "light"], [1280, 800, "dark"], [412, 820, "dark"], [360, 640, "light"], [800, 360, "light"]].map(async ([w, h, colorScheme]) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme, serviceWorkers: "block", reducedMotion: "reduce" }); await ctx.clock.setFixedTime(NOW);
    const p = await ctx.newPage(), errs = [], tag = `${w}×${h} `, phone = w < 900; p.on("pageerror", e => errs.push(String(e)));
    await p.addInitScript(f => { if (!localStorage.getItem("wtd:wf")) localStorage.setItem("wtd:wf", f); }, JSON.stringify(WF));
    await p.addInitScript(() => { const C = CanvasRenderingContext2D.prototype, o = C.arc; C.arc = function (...a) { if (this.canvas.id === "map" && (a[2] === 9 || a[2] === 13)) window.MARK = [a[0], a[1]]; return o.apply(this, a); }; });
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#status", { state: "visible", timeout: 60000 }); await sleep(2500);
    // the card against a spot on the screen: how far off, what it covers, whether all of it shows
    const look = (x, y) => p.evaluate(([x, y]) => { const r = e => e.getBoundingClientRect(), b = document.getElementById("pickBox"), s = r(document.getElementById("stage")); if (b.hidden) return null;
      const q = r(b), t = r(document.getElementById("pickX")), hit = (a, c) => a.left < c.right - .5 && a.right > c.left + .5 && a.top < c.bottom - .5 && a.bottom > c.top + .5;
      return { foot: [q.left - s.left, q.width, s.bottom - q.bottom, r(document.getElementById("zMe")).left - q.right].map(Math.round), at: [q.left, q.top, q.width, q.height].map(Math.round), far: Math.hypot(Math.max(0, q.left - x, x - q.right), Math.max(0, q.top - y, y - q.bottom)), dx: q.left - x, dy: q.top - y,
        whole: b.scrollHeight <= b.clientHeight && b.scrollWidth <= b.clientWidth && t.top >= q.top && t.bottom <= q.bottom && t.right <= q.right && t.height >= 44 && t.width >= 44,
        inside: q.left >= s.left + 11 && q.right <= s.right - 11 && q.top >= s.top + 7 && q.bottom <= s.bottom - 7,
        over: [...document.querySelectorAll("#stage>.ctl>*,#pops>*:not(#pickBox)")].filter(e => r(e).width && hit(q, r(e))).map(e => e.id || e.dataset.view) }; }, [x, y]);
    const tap = async (x, y) => { await p.mouse.click(x, y); await p.waitForFunction(() => !document.getElementById("pickBox").hidden, null, { timeout: 2500 }).catch(() => {}); await sleep(120); };
    for (const v of ["flat", "globe"]) {
      await p.click(`[data-view="${v}"]`); await sleep(1500); const m = await p.locator("#map").boundingBox(), wrong = [], foot = new Set(); let n = 0;
      for (const fy of [.02, .3, .6, .98]) for (const fx of [.01, .25, .5, .75, .99]) {
        const x = m.x + m.width * fx, y = m.y + m.height * fy; if (!await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id === "map", [x, y])) continue;
        await tap(x, y); if (phone) await p.waitForFunction(l => window.MARK && (window.MARK[0] >= l || window.MARK[1] + 9 <= document.getElementById("pickBox").getBoundingClientRect().top - document.getElementById("stage").getBoundingClientRect().top), m.width - 70, { timeout: 4000 }).catch(() => {}); const c = await look(x, y); if (!c) continue; n++;
        if (phone) {                         // one place, one width, and the mark not under it (the map has moved up if it was)
          const k = await p.evaluate(() => window.MARK); foot.add(c.foot.join()); if (!c.whole || !c.inside || c.over.length || !k || (v === "flat" || fx > .1) && k[0] < m.width - 70 && k[1] + 9 > c.at[1] - m.y) wrong.push([[x, y].map(Math.round), c, k]); await p.click("#pickX"); await sleep(60); continue; }
        const near = x > m.x + m.width - 130 ? 110 : y < m.y + 60 ? 60 : 30;   // beside the column of buttons on the right, and under the row along the top
        if (c.far > near || c.far < 12 || !c.whole || !c.inside || c.over.length) wrong.push([[x, y].map(Math.round), c]); await p.click("#pickX"); await sleep(60); }
      check(n >= (v === "flat" ? 9 : 4) && !wrong.length, tag + v + (phone ? ": the card shows whole, clear of the buttons and its spot" : ": the card stands beside the spot, whole, clear of the buttons"), [n, wrong]);
      if (phone) check(foot.size === 1 && /^12,\d+,8,8$/.test([...foot][0]), tag + v + ": always at the foot of the map, as wide as it can be", [...foot]);
    }
    // dragged: it goes with the spot, away off the screen, back with it
    await p.click('[data-view="flat"]'); await sleep(800); const m = await p.locator("#map").boundingBox(), x = m.x + m.width / 2, y = m.y + m.height * .55;
    await tap(x, y); const a = await look(x, y), d = Math.min(60, m.width / 8); if (OUT) await p.screenshot({ path: `${OUT}/tap_${w}.png` });
    await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x - 8, y); await p.mouse.move(x - d, y); await sleep(250); const b = await look(x - d, y);
    await p.mouse.move(m.x - 300 < 0 ? 0 : m.x - 300, y); await sleep(250); let off = await look(x, y); for (let i = 0; i < 2 && off; i++) { await p.mouse.up(); await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x - 8, y); await p.mouse.move(Math.max(0, m.x - 100), y); await sleep(250); off = await look(x, y); }
    await p.mouse.up(); if (phone) check(a && b && off && a.foot.join() === off.foot.join() && a.foot.join() === b.foot.join(), tag + "dragged, the card stays where it is", [a, b, off]); else check(a && b && Math.abs(a.dx - b.dx) < 14 && Math.abs(a.dy - b.dy) < 2 && !off, tag + "dragged, the card goes with its spot and leaves the screen with it", [a, b, off]);
    // an entered position's card, with Delete
    await p.click("#zFit").catch(() => {}); await sleep(500); await p.click("#posBtn"); await p.click("#hereMap"); await sleep(300); await p.mouse.click(x, y); await sleep(1500);
    const hx = await p.evaluate(() => { const e = Object.values(JSON.parse(localStorage.getItem("wtd:here") || "{}"))[0]; return e && e.length; }); check(hx === 1, tag + "a position is set from the map", hx);
    if (w === 1280) { await p.click("#zIn"); await sleep(400); if (await p.locator("#zMe").isVisible()) await p.click("#zMe"); await sleep(700); await tap(x, m.y + m.height / 2 + 26); const c = await look(x, m.y + m.height / 2 + 26), r = await p.evaluate(() => { const b = document.getElementById("pickBox").getBoundingClientRect(), d = document.getElementById("pickDel").getBoundingClientRect(); return [d.height, b.bottom - d.bottom, d.left - b.left, b.right - d.right].map(Math.round); });
      check(c && c.whole && c.inside && c.far < 30 && r[0] === 44 && r.slice(1).every(v => v > 10 && v < 15), tag + "the card of an entered position holds its Delete button", [c, r]); if (OUT) await p.screenshot({ path: `${OUT}/here_${w}.png` });
      await p.click("#pickDel"); await sleep(400); check(!await p.locator("#pickBox").isVisible(), tag + "deleted, its card closes"); }
    check(!errs.length, tag + "no page errors", errs); await ctx.close();
  }));
  // zoomed out to the whole world, a wide screen shows places twice: the mark and the card are where the tap was
  { const ctx = await browser.newContext({ viewport: { width: 2000, height: 700 }, serviceWorkers: "block", reducedMotion: "reduce" }); await ctx.clock.setFixedTime(NOW);
    const p = await ctx.newPage(); await p.addInitScript(f => localStorage.setItem("wtd:wf", f), JSON.stringify(WF)); await p.goto(BASE + "/WTD/"); await p.waitForSelector("#status", { state: "visible", timeout: 60000 }); await sleep(2000);
    await p.click('[data-view="flat"]'); await sleep(500); await p.click("#zWorld"); await sleep(1200); const m = await p.locator("#map").boundingBox(), far = [];
    for (const f of [.02, .12, .88]) { const x = m.x + m.width * f, y = m.y + m.height * .5; await p.mouse.click(x, y); await sleep(700); const q = await p.locator("#pickBox").boundingBox(); far.push(q ? Math.round(Math.max(0, q.x - x, x - q.x - q.width)) : "none"); }
    check(far.every(d => d <= 60), "the whole world: the card is at the copy that was tapped", far); await ctx.close(); }
  await browser.close(); process.exit(bad ? 1 : 0);
})();
