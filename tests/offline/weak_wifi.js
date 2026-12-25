// Weak Wi-Fi on board: the connection is there but nothing comes back. A saved flight must still open, and the forecast must
// be read again from the phone for a position off the route within a few seconds. Starts its own proxy in front of serve.py.
//   node tests/offline/weak_wifi.js [http://127.0.0.1:8765]
const { chromium } = require("playwright"), http = require("http"), fs = require("fs"), os = require("os"), path = require("path");
const BASE = new URL(process.argv[2] || "http://127.0.0.1:8765"), NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const ap = (code, name, lat, lon) => ({ code, icao: "X" + code, name, lat, lon, tz: 0 });
const WF = { name: "SYN1", from: ap("LHR", "London", 51.47, -0.4543), to: ap("FRA", "Frankfurt", 50.03, 8.57), depMs: NOW - 30 * 60000, dur: 90, cruise: 370, follow: true, src: "public" };
(async () => {
  let dead = false; const held = new Set();
  const proxy = http.createServer((q, s) => {
    if (dead) { held.add(q.socket); return; }
    const r = http.request({ host: BASE.hostname, port: BASE.port, path: q.url, method: q.method, headers: q.headers }, a => { s.writeHead(a.statusCode, a.headers); a.pipe(s); });
    r.on("error", () => s.destroy()); q.pipe(r);
  }); await new Promise(r => proxy.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${proxy.address().port}/WTD/`, prof = fs.mkdtempSync(path.join(os.tmpdir(), "wtd-prof-"));
  const open = async () => { const ctx = await chromium.launchPersistentContext(prof, { viewport: { width: 412, height: 860 } }); await ctx.clock.setFixedTime(NOW); const page = ctx.pages()[0];
    await page.addInitScript(`if (!localStorage.getItem("wtd:wf")) localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`); return { ctx, page }; };
  let { ctx, page } = await open(); await page.goto(url); await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }); await page.reload(); await sleep(1500);
  await page.click('nav [data-go="set"]:visible'); await page.click("#keep"); await page.waitForFunction(() => /^Saved offline|^Not ready/.test(document.getElementById("keepMsg").textContent), null, { timeout: 60000 });
  check(/^Saved offline/.test(await page.locator("#keepMsg").textContent()), "the flight is saved", await page.locator("#keepMsg").textContent()); await ctx.close();
  dead = true; ({ ctx, page } = await open()); let t = Date.now();
  await page.goto(url, { waitUntil: "commit" }); await page.waitForFunction(() => /after takeoff/.test((document.getElementById("nowDetail") || {}).textContent || ""), null, { timeout: 15000, polling: 100 }).catch(() => {});
  let took = Date.now() - t; check(took < 3000, `the saved flight opens (${took} ms)`, took);
  await page.click("#posBtn"); await page.click("#ifeMore summary"); await page.fill("#ifeXY", "52.3, 5.5"); t = Date.now(); await page.click("#ifeGo");
  await page.waitForFunction(() => /re-read/.test(document.getElementById("nowWhere").textContent), null, { timeout: 20000, polling: 100 }).catch(() => {});
  took = Date.now() - t; check(took < 11000 && /re-read/.test(await page.locator("#nowWhere").textContent()), `a position off the route: the forecast is read again (${took} ms)`, { took, where: await page.locator("#nowWhere").textContent() });
  await ctx.close(); for (const x of held) x.destroy(); proxy.close(); process.exit(bad ? 1 : 0);
})();
