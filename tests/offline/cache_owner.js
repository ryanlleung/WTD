// Does a new app version keep the saved flight, and leave caches that aren't WTD's alone?
// Synthetic data only (make_fixture.py). Needs serve.py running with phase A. Edits the served
// copy's sw.js and index.html (in the fixture folder, not the repository) to publish version "next".
//   node tests/offline/cache_owner.js [http://127.0.0.1:8765] [fixture-dir] [out-dir]
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), os = require("os");
const BASE = process.argv[2] || "http://127.0.0.1:8765", FIX = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4] || "/tmp/wtd-offline-out";
const NOW = new Date("2030-01-15T07:00:00Z"), PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "wtd-prof-"));
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
async function open(offline) {
  const ctx = await chromium.launchPersistentContext(PROFILE, { viewport: { width: 412, height: 915 }, offline });
  await ctx.clock.setFixedTime(NOW);
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(BASE + "/WTD/").catch(() => {});
  return { ctx, page };
}
const look = page => page.evaluate(async () => {
  const out = {};
  for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).length;
  return { caches: out, title: document.getElementById("title").textContent.replace(/\u00a0/g, " "), qMsg: document.getElementById("qMsg").textContent.trim(),
           app: document.getElementById("appjs").getAttribute("src") };
});
(async () => {
  await fetch(BASE + "/__ctl?phase=A");
  let { ctx, page } = await open(false);
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(() => {});
  await page.reload(); await sleep(1500);
  await page.click("#findGo"); await page.fill("#qFrom", "LHR"); await page.press("#qFrom", "Enter"); await page.fill("#qTo", "FRA"); await page.press("#qTo", "Enter"); await page.click("#qAny");
  await page.waitForFunction(() => /Route|path/.test(document.getElementById("qMsg").textContent), null, { timeout: 20000 }).catch(() => {});
  await page.click('nav [data-go="set"]:visible'); await page.click("#keep"); // the Setup sheet
  await page.waitForFunction(() => /Saved offline|didn't save/.test(document.getElementById("keepMsg").textContent), null, { timeout: 60000 }).catch(() => {});
  // another app on the same origin (e.g. https://<user>.github.io/OtherRepo/) keeps its own cache
  await page.evaluate(async () => { const c = await caches.open("other-app-v1"); await c.put(new URL("/OtherRepo/data.json", location.origin).href, new Response("{}")); });
  console.log("before update", JSON.stringify(await look(page)));
  // publish version "next" of the page
  const swp = path.join(FIX, "WTD", "sw.js"), ixp = path.join(FIX, "WTD", "index.html");
  const sw0 = fs.readFileSync(swp, "utf8"), ix0 = fs.readFileSync(ixp, "utf8");
  fs.writeFileSync(swp, sw0.replace(/const V = "\w+"/, `const V = "next"`));
  fs.writeFileSync(ixp, ix0.replace(/app\.js\?v=\w+/, "app.js?v=next"));
  try {
    await page.reload(); await sleep(8000);   // the old page opens, the new worker takes over, the page reloads into it
    console.log("after update", JSON.stringify(await look(page)));
    await ctx.close();
    ({ ctx, page } = await open(true)); await sleep(5000);
    const s = await look(page); console.log("offline after update", JSON.stringify(s));
    const ok = { "unrelated cache kept": "other-app-v1" in s.caches, "old app cache gone": !(/^wtd-app-v(?!next)/.test(Object.keys(s.caches).join(" "))), "flight reopens offline": s.title === "LHR → FRA" && !/Failed/.test(s.qMsg), "forecast files kept": s.caches["wtd-data"] >= 18 };
    for (const [n, v] of Object.entries(ok)) console.log((v ? "PASS " : "FAIL ") + n);
    process.exitCode = Object.values(ok).every(Boolean) ? 0 : 1;
    await page.locator("#map").screenshot({ path: path.join(OUT, "update-offline-map.png") });
    await ctx.close();
  } finally { fs.writeFileSync(swp, sw0); fs.writeFileSync(ixp, ix0); fs.rmSync(PROFILE, { recursive: true, force: true }); }
})();
