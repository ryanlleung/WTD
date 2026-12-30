// Moving to a new address: the old one says so once the new one answers, its button takes the flights saved there along,
// and nothing is taken from anyone else's link. Two copies of the synthetic site on two ports stand in for the two addresses.
//   node tests/offline/move.js http://127.0.0.1:8765 http://127.0.0.1:8766 <folder of the first> <folder of the second>
const { chromium } = require("playwright"), fs = require("fs"), path = require("path");
const [OLD, NEW, A, B] = process.argv.slice(2), NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
for (const d of [A, B]) {
  const f = path.join(d, "WTD/app.js"), s = fs.readFileSync(f, "utf8"), t = s.replace('const HOME = "", OLD = "https://ryanlleung.github.io"', `const HOME = "${NEW}/WTD", OLD = "${OLD}"`);
  if (t === s) throw new Error("app.js: nothing to patch"); fs.writeFileSync(f, t);
}
const flight = (from, to, depMs) => ({ from: { code: from, name: from, lat: 51.5, lon: -0.5 }, to: { code: to, name: to, lat: 50, lon: 8.6 }, depMs, dur: 100, cruise: 370, flight: "" });
(async () => {
  const b = await chromium.launch(), ok = {}, errors = [];
  const visit = async (wf, extra = {}) => {   // a phone with this saved on the old address
    const ctx = await b.newContext({ viewport: { width: 360, height: 800 } }); ctx.setDefaultTimeout(15000); await ctx.clock.setFixedTime(NOW);
    const p = await ctx.newPage(); p.on("pageerror", e => errors.push(String(e)));
    await p.goto(OLD + "/WTD/manifest.webmanifest"); await p.evaluate(o => { for (const k in o) localStorage.setItem("wtd:" + k, JSON.stringify(o[k])); }, { wf, flights: [wf], state: { theme: "light", fl: 350 }, here: { x: [1] }, ghtoken: "secret", ...extra });
    return { ctx, p };
  };
  const store = p => p.evaluate(() => Object.fromEntries(Object.keys(localStorage).map(k => [k.slice(4), localStorage.getItem(k)])));
  const asks = async p => { await sleep(7000); return p.evaluate(() => { const m = document.getElementById("updMsg"); return m.hidden ? "" : m.textContent; }); };
  const far = flight("LHR", "FRA", NOW + 30 * 3600e3), near = flight("LHR", "FRA", NOW + 5 * 3600e3);
  const one = visit(far).then(async ({ ctx, p }) => {
    await p.goto(OLD + "/WTD/"); ok["the old address says so"] = /has moved/.test(await asks(p));
    if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
    await p.click("#updMsg .primary"); await p.waitForURL(NEW + "/**"); await sleep(2500);
    const s = await store(p), wf = JSON.parse(s.wf || "null");
    ok["the flight came along"] = !!wf && wf.depMs === far.depMs && JSON.parse(s.flights).length === 1 && /"x":\[1\]/.test(s.here);
    ok["settings too"] = JSON.parse(s.state).fl === 350 && await p.evaluate(() => document.documentElement.dataset.theme) === "light";
    ok["the token didn't"] = !("ghtoken" in s) && !/secret/.test(JSON.stringify(s));
    ok["the address is clean"] = p.url() === NEW + "/WTD/"; ok["the new address doesn't ask"] = !/has moved/.test(await asks(p));
    // a second time, with another flight saved on the new address meanwhile: that one stays, the old ones are added
    await p.evaluate(f => { localStorage.setItem("wtd:wf", JSON.stringify(f)); localStorage.setItem("wtd:flights", JSON.stringify([f])); }, flight("JFK", "LHR", NOW + 60 * 3600e3));
    await p.goto(OLD + "/WTD/"); await asks(p); await p.click("#updMsg .primary"); await p.waitForURL(NEW + "/**"); await sleep(2500);
    const t = await store(p); ok["nothing saved there is replaced"] = JSON.parse(t.wf).from.code === "JFK" && JSON.parse(t.flights).length === 2;
    await ctx.close();
  });
  const two = visit(near).then(async ({ ctx, p }) => { await p.goto(OLD + "/WTD/"); ok["not just before a flight"] = !/has moved/.test(await asks(p)); await ctx.close(); });
  const three = visit(far).then(async ({ ctx, p }) => { await ctx.route(NEW + "/**", r => r.abort()); await p.goto(OLD + "/WTD/"); ok["not while the new one doesn't answer"] = !/has moved/.test(await asks(p)); await ctx.close(); });
  const four = visit(far).then(async ({ ctx, p }) => {   // a link made by someone else
    await p.goto(NEW + "/WTD/#moved=" + encodeURIComponent(JSON.stringify({ wf: far, flights: [far] }))); await sleep(2500);
    const s = await store(p); ok["a link from elsewhere brings nothing"] = !JSON.parse(s.wf || "null") && p.url() === NEW + "/WTD/"; await ctx.close();
  });
  await Promise.all([one, two, three, four]); ok["no errors"] = !errors.length; if (errors.length) console.log(errors);
  await b.close(); let bad = 0; for (const k in ok) { console.log(ok[k] ? "PASS" : "FAIL", k); bad += !ok[k]; }
  process.exit(bad ? 1 : 0);
})();
