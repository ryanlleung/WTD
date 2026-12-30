// Force reload button: loads the newest page even when the open page was touched (no auto reload),
// keeps the saved forecast, refuses offline. Synthetic data only (make_fixture.py); serve.py with phase A.
// Edits the fixture copy's sw.js and index.html to publish version "next" and restores them after.
//   node tests/offline/hard_reload.js [http://127.0.0.1:8765] [fixture-dir]
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), os = require("os");
const BASE = process.argv[2] || "http://127.0.0.1:8765", FIX = process.argv[3] || "/tmp/wtd-offline";
const NOW = new Date("2030-01-15T07:00:00Z"), PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "wtd-prof-"));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function open(offline) {
  const ctx = await chromium.launchPersistentContext(PROFILE, { viewport: { width: 360, height: 800 }, offline });
  await ctx.clock.setFixedTime(NOW);
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(BASE + "/WTD/").catch(() => {});
  return { ctx, page };
}
const look = page => page.evaluate(async () => {
  const out = {}; for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).length;
  return { caches: out, title: document.getElementById("title").textContent.replace(/\u00a0/g, " "), app: document.getElementById("appjs").getAttribute("src"), url: location.href,
           upd: document.getElementById("updMsg").textContent, wide: document.documentElement.scrollWidth > innerWidth };
});
(async () => {
  await fetch(BASE + "/__ctl?phase=A");
  let { ctx, page } = await open(false); const ok = {};
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(() => {});
  await page.reload(); await sleep(1500);
  await page.click("#findGo"); await page.fill("#qFrom", "LHR"); await page.press("#qFrom", "Enter"); await page.fill("#qTo", "FRA"); await page.press("#qTo", "Enter"); await page.click("#qAny");
  await page.waitForFunction(() => /Route|path/.test(document.getElementById("qMsg").textContent), null, { timeout: 20000 }).catch(() => {});
  await page.click('nav [data-go="set"]:visible'); await page.click("#keep");   // the Setup sheet
  await page.waitForFunction(() => /Saved offline|didn't save/.test(document.getElementById("keepMsg").textContent), null, { timeout: 60000 }).catch(() => {});
  const s0 = await look(page); console.log("before", JSON.stringify(s0)); ok["header fits 360 px"] = !s0.wide;
  // the header's refresh button: nothing new, then offline (a new page version is tried at the end)
  await page.click('nav [data-go=""]:visible'); await page.click("#fresh"); await page.waitForFunction(() => /Up to date/.test(document.getElementById("updMsg").textContent), null, { timeout: 15000 }).catch(() => {});
  const sr = await look(page); ok["refresh: nothing new, says so"] = /Up to date/.test(sr.upd) && sr.url === s0.url && !sr.wide;
  ok["refresh: names the run"] = /\d\dZ run/.test(sr.upd);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace(/\.png$/, "-x.png") });
  await page.click("#updMsg .nx"); ok["notice closes with its ×"] = await page.evaluate(() => document.getElementById("updMsg").hidden);
  await page.waitForFunction(() => !document.getElementById("fresh").dataset.busy, null, { timeout: 5000 }).catch(() => {});
  // the site doesn't answer: never "up to date"
  await page.route("**/data/wafs/index.json?check=*", r => r.abort());
  await page.click("#fresh"); await page.waitForFunction(() => /check/.test(document.getElementById("updMsg").textContent), null, { timeout: 15000 }).catch(() => {});
  const sf = await look(page); ok["refresh, site down: couldn't check"] = /Couldn't check/.test(sf.upd) && !/Up to date/.test(sf.upd);
  await page.unroute("**/data/wafs/index.json?check=*");
  await page.waitForFunction(() => !document.getElementById("fresh").dataset.busy, null, { timeout: 5000 }).catch(() => {});
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await ctx.setOffline(true); await page.click("#fresh"); await sleep(300); ok["refresh offline: says so"] = /offline/i.test((await look(page)).upd); await ctx.setOffline(false);
  await page.click('nav [data-go="set"]:visible');
  // offline: the button must not leave the page
  await ctx.setOffline(true); await page.click("#hardReload"); await sleep(1500);
  const so = await look(page); ok["offline: stays, says so"] = so.url === s0.url && /offline/i.test(so.upd);
  await ctx.setOffline(false);
  const swp = path.join(FIX, "WTD", "sw.js"), ixp = path.join(FIX, "WTD", "index.html");
  const sw0 = fs.readFileSync(swp, "utf8"), ix0 = fs.readFileSync(ixp, "utf8");
  fs.writeFileSync(swp, sw0.replace(/const V = "\w+"/, `const V = "next"`));
  fs.writeFileSync(ixp, ix0.replace(/app\.js\?v=\w+/, "app.js?v=next"));
  try {
    await page.click(process.env.HARD ? "#hardReload" : "#fresh");   // both load a new version of the page; HARD=1 tries Setup's
    await page.waitForFunction(() => /v=next/.test(document.getElementById("appjs").getAttribute("src")), null, { timeout: 15000 }).catch(() => {});
    await sleep(6000);
    const s1 = await look(page); console.log("after", JSON.stringify(s1));
    ok["newest page loaded"] = /v=next/.test(s1.app); ok["address clean"] = !/[?&]r=/.test(s1.url);
    ok["forecast kept"] = s1.caches["wtd-data"] >= 18; ok["flight still there"] = s1.title === "LHR → FRA";
    await ctx.close();
    ({ ctx, page } = await open(true)); await sleep(5000);
    const s2 = await look(page); console.log("offline", JSON.stringify(s2));
    ok["reopens offline"] = /v=next/.test(s2.app) && s2.title === "LHR → FRA";
    await ctx.close();
  } finally { fs.writeFileSync(swp, sw0); fs.writeFileSync(ixp, ix0); fs.rmSync(PROFILE, { recursive: true, force: true }); }
  for (const [n, v] of Object.entries(ok)) console.log((v ? "PASS " : "FAIL ") + n);
  process.exitCode = Object.values(ok).every(Boolean) ? 0 : 1;
})();
