// Reproduces a forecast refresh cut off after the new index.json arrives, then reopens the saved
// flight with the network off, in a fresh browser start each time (all tabs closed, worker restarted).
// Synthetic data only (make_fixture.py). Needs serve.py running.
//   node tests/offline/refresh_interrupt.js [http://127.0.0.1:8765] [out-dir]
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), os = require("os");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "/tmp/wtd-offline-out";
const KEEP = +(process.env.KEEP || 3), [FROM, TO] = (process.env.PAIR || "LHR-FRA").split("-");
const NOW = new Date("2030-01-15T07:00:00Z");   // fixed clock: run A copied 00Z, run B 06Z (synthetic)
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "wtd-prof-"));
fs.mkdirSync(OUT, { recursive: true });
const ctl = q => fetch(`${BASE}/__ctl?${q}`).then(r => r.text());
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function open(offline) {
  const ctx = await chromium.launchPersistentContext(PROFILE, { viewport: { width: 412, height: 915 }, offline, serviceWorkers: "allow" });
  await ctx.clock.setFixedTime(NOW);
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(BASE + "/WTD/").catch(e => errors.push("goto: " + e.message));
  return { ctx, page, errors };
}
async function state(page, label, errors) {
  const s = await page.evaluate(async () => {
    const t = id => { const e = document.getElementById(id); return e ? (e.hidden ? "(hidden) " : "") + e.textContent.trim().replace(/\s+/g, " ").slice(0, 300) : null; };
    const keys = await caches.keys(), files = {};
    for (const k of keys) { const c = await caches.open(k); files[k] = (await c.keys()).map(r => r.url.replace(location.origin, "")); }
    const data = files["wtd-data"] || [];
    let cachedIndex = null; try { const r = await caches.match(new URL("data/wafs/index.json", location.href).href, { ignoreSearch: true }); if (r) cachedIndex = (await r.json()).generated_utc; } catch (e) {}
    const wx = JSON.parse(localStorage.getItem("wtd:wx") || "null"), d = JSON.parse(localStorage.getItem("wtd:data") || "null");
    return {
      title: t("title"), route: t("route"), qMsg: t("qMsg"), dataMsg: t("dataMsg"), keepMsg: t("keepMsg"), nowCat: t("nowCat"),
      flightCardHidden: document.getElementById("flightCard").hidden, mainEmpty: document.querySelector("main") && document.querySelector("main").classList.contains("empty"),
      caches: keys, cachedIndex, savedIndex: wx && wx.generated_utc, savedFlightBuiltFrom: d && d.generated_utc,
      wafsFiles: { runA: data.filter(u => /_2030011418s\.gz/.test(u)).length, runB: data.filter(u => /_2030011500s\.gz/.test(u)).length },
      controlled: !!navigator.serviceWorker.controller, online: navigator.onLine,
    };
  });
  s.errors = errors.slice(); s.label = label;
  await page.screenshot({ path: path.join(OUT, label + ".png"), fullPage: false });
  for (const id of ["map", "xs"]) try { const el = page.locator("#" + id); if (await page.locator("main").getAttribute("data-sheet")) await page.locator(".sheet:not([hidden]) [data-close]").click(); if (id === "xs") await page.click('nav [data-go="prof"]', { timeout: 3000 }); await sleep(600); await el.screenshot({ path: path.join(OUT, `${label}-${id}.png`) }); } catch (e) {}
  await page.click('nav [data-go=""]', { timeout: 3000 }).catch(() => {});
  console.log(JSON.stringify(s, null, 1));
  return s;
}

// Share of the map's pixels painted as turbulence (blue for light, orange for moderate), not grey land or sea.
const shaded = page => page.evaluate(() => {
  const c = document.getElementById("map"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 2] - d[i] > 40 || d[i] - d[i + 2] > 60) n++;
  return +(n / (d.length / 4)).toFixed(3);
});
// Offline, what still works beyond the first screen: the All times map at its last time, then a delayed departure.
async function probe(page, label) {
  const out = {};
  try {
    await page.click("#tabAll"); await sleep(400);
    await page.$eval("#mapT", el => { el.value = el.max; el.dispatchEvent(new Event("input", { bubbles: true })); }); await sleep(1500);
    await page.locator("#map").screenshot({ path: path.join(OUT, label + "-alltimes-end.png") });
    out.allTimesLabel = await page.$eval("#mapTOut", e => e.textContent);
    out.allTimesShaded = await shaded(page);
    await page.click("#tabFlight"); await sleep(300);
  } catch (e) { out.allTimesError = e.message; }
  try {
    await page.$eval("#fDep", el => { const t = new Date(el.value + "Z"); t.setUTCHours(t.getUTCHours() + 3); el.value = t.toISOString().slice(0, 16); el.dispatchEvent(new Event("change", { bubbles: true })); });
    await sleep(4000);
    out.afterDelay = await page.evaluate(() => ({ route: document.getElementById("route").textContent.trim().replace(/\s+/g, " "), qMsg: document.getElementById("qMsg").textContent.trim(), nowCat: document.getElementById("nowCat").textContent.trim() }));
    await page.locator("#map").screenshot({ path: path.join(OUT, label + "-delayed-map.png") });
    out.delayedShaded = await shaded(page);
  } catch (e) { out.delayError = e.message; }
  console.log(label, JSON.stringify(out, null, 1));
  return out;
}

(async () => {
  const res = [];
  await ctl("phase=A");
  // 1. Online, run A live: load a flight, then Download for offline
  let { ctx, page, errors } = await open(false);
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(() => {});
  await page.reload(); await sleep(1500);
  await page.click("#findGo"); await page.fill("#qFrom", FROM); await page.press("#qFrom", "Enter"); await page.fill("#qTo", TO); await page.press("#qTo", "Enter"); await page.click("#qAny");
  await page.waitForFunction(() => /Route|path/.test(document.getElementById("qMsg").textContent), null, { timeout: 20000 }).catch(() => {});
  await sleep(2500);
  await page.click('nav [data-go="set"]:visible'); await page.click("#keep");
  await page.waitForFunction(() => /Saved offline|didn't save|can't|isn't running/.test(document.getElementById("keepMsg").textContent), null, { timeout: 60000 }).catch(() => {});
  res.push(await state(page, "1-online-run-A-saved", errors));
  await ctx.close();

  // 2. Control: cold start offline with run A saved
  ({ ctx, page, errors } = await open(true)); await sleep(5000);
  res.push(await state(page, "2-offline-before-refresh", errors));
  res.push(await probe(page, "2-offline-before-refresh"));
  await ctx.close();

  // 3. Online again, run B published, but the connection drops after 3 of its files
  await ctl("phase=cut&keep=" + KEEP);
  ({ ctx, page, errors } = await open(false)); await sleep(8000);
  res.push(await state(page, "3-refresh-cut-off", errors));
  console.log("server:", await ctl(""));
  await ctx.close();

  // 4. Cold start offline after the cut-off refresh
  ({ ctx, page, errors } = await open(true)); await sleep(5000);
  res.push(await state(page, "4-offline-after-cut-refresh", errors));
  res.push(await probe(page, "4-offline-after-cut-refresh"));
  await ctx.close();
  // 5. Online with run B whole: it replaces run A, and run A's files go once B's are in
  await ctl("phase=B");
  ({ ctx, page, errors } = await open(false)); await sleep(8000);
  res.push(await state(page, "5-refresh-complete", errors));
  await ctx.close();
  fs.writeFileSync(path.join(OUT, "refresh_interrupt.json"), JSON.stringify(res, null, 1));
  // What must hold (T1): the saved run survives a cut-off refresh and the flight still works offline.
  const [s1, s2, p2, s3, s4, p4, s5] = res, checks = [
    ["download says saved offline", /^Saved offline/.test(s1.keepMsg)],
    ["offline before refresh: map shaded at the last time", p2.allTimesShaded > 0.01],
    ["offline before refresh: delay rebuilds", p2.afterDelay && !/Failed/.test(p2.afterDelay.qMsg) && p2.delayedShaded > 0.01],
    ["cut-off refresh keeps all run A files", s3.wafsFiles.runA === 17 && s4.wafsFiles.runA === 17],
    ["cut-off refresh keeps run A in use", s4.savedIndex === "2030-01-15T00:00:00Z"],
    ["cut-off refresh is reported", /didn't finish/.test(s3.dataMsg + s4.dataMsg)],
    ["offline after cut: map shaded at the last time", p4.allTimesShaded > 0.01],
    ["offline after cut: delay rebuilds", p4.afterDelay && !/Failed/.test(p4.afterDelay.qMsg) && p4.delayedShaded > 0.01],
    ["complete refresh switches to run B", s5.savedIndex === "2030-01-15T06:00:00Z" && /Saved offline/.test(s5.dataMsg)],
    ["complete refresh drops run A's files", s5.wafsFiles.runA === 0 && s5.wafsFiles.runB > 0],
  ];
  for (const [n, ok] of checks) console.log((ok ? "PASS " : "FAIL ") + n);
  process.exitCode = checks.every(c => c[1]) ? 0 : 1;
  fs.rmSync(PROFILE, { recursive: true, force: true });
})();
