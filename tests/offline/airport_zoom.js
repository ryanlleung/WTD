// Photographs the Airports sheet's map at the same ground widths for several airports, side by side, to judge how it zooms in:
//   node tests/offline/airport_zoom.js OUT LHR,JFK,HND [1600x900] [dark|light]        KM=34,21,15 for other widths, SITE=folder for other code, AT=-20,5 for a view 20 km west and 5 north
// OUT/zoom.png has a row an airport, the widths from left to right. It also prints how much there is to see at each width (the share of
// points where the picture changes) and marks a width that has much less than the one before: that is what looked wrong on 31 Dec 2026,
// when nothing between the country roads and the streets had been read. Not a pass or fail check: it uses the live site's forecasts with
// this checkout's code, so it needs the network. Coasts and deserts have dips of their own: look at the picture.
const { chromium } = require("playwright"), fs = require("fs"), path = require("path");
const [,, OUT, APS = "LHR,JFK,HND,HKG,SIN,DXB,CDG,LAX", WH = "1600x900", theme = "dark"] = process.argv, [W, HH] = WH.split("x").map(Number), SITE = process.env.SITE || path.join(__dirname, "../../site");
const AT = (process.env.AT || "0,0").split(",").map(Number), KM = (process.env.KM || "150,90,55,34,21,15,11,8,5.5,3.5,2").split(",").map(Number), URL0 = "https://ryanlleung.github.io/WTD/", NOW = Date.now(), wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const J = JSON.parse(fs.readFileSync(SITE + "/airports.json")), list = c => { const [code, icao, name, lat, lon, z] = J.airports.find(a => a[0] === c); return { code, icao, name, lat, lon, tz: J.tz[z] }; };
  const b = await chromium.launch({ proxy: process.env.HTTPS_PROXY && { server: process.env.HTTPS_PROXY }, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] }), rows = {};
  const js = fs.readFileSync(SITE + "/app.js", "utf8").replace("const APM = {", "const APM = window.APM = {");
  const one = async AP => {
    const ctx = await b.newContext({ viewport: { width: W, height: HH }, deviceScaleFactor: 2, colorScheme: theme, serviceWorkers: "block", reducedMotion: "reduce" });
    await ctx.route(URL0 + "**", r => { const n = new URL(r.request().url()).pathname.replace(/^\/WTD\//, "") || "index.html", f = path.join(SITE, n); return n === "app.js" ? r.fulfill({ body: js, contentType: "text/javascript" }) : fs.existsSync(f) && fs.statSync(f).isFile() ? r.fulfill({ path: f }) : /^(places|ground|layout|streets)\//.test(n) ? r.fulfill({ status: 404 }) : r.continue(); });
    const p = await ctx.newPage(); p.on("pageerror", e => console.log("ERROR", AP, String(e.stack)));
    await p.addInitScript(w => localStorage.setItem("wtd:wf", w), JSON.stringify({ name: "TST123", from: list(AP), to: list(AP === "FRA" ? "LHR" : "FRA"), depMs: NOW + 3 * 3600e3, dur: 600, cruise: 370, follow: true }));
    await p.goto(URL0); await p.waitForSelector("#stage", { state: "visible", timeout: 90000 }); await wait(2500);
    await p.click('nav [data-go="air"]').catch(() => {}); await wait(500); await p.click('#apBox [data-end="0"]'); await wait(1500);
    const clip = await p.locator("#apBox canvas").first().boundingBox(), shots = [];
    for (const km of KM) {
      const go = () => p.evaluate(([km, at]) => { const a = APM.at; APM.z = Math.max(a.z0, a.W / km / 1000) / a.s0; [APM.x, APM.y] = at.map(v => v * 1000); APM.draw(); }, [km, AT]);
      await go(); await wait(km < 60 && !shots.length ? 900 : 350); await go(); await wait(350);
      const much = await p.evaluate(() => { const c = document.querySelector("#apBox canvas"), w = c.width, d = c.getContext("2d").getImageData(0, 0, w, c.height).data, l = i => d[i] + d[i + 1] + d[i + 2]; let n = 0, m = 0; for (let y = 2; y < c.height - 2; y += 2) for (let x = 2; x < w - 2; x += 2) { const i = (y * w + x) * 4; m++; if (Math.abs(l(i) - l(i + 8)) + Math.abs(l(i) - l(i + 8 * w)) > 24) n++; } return n / m * 100; });
      const f = path.join(OUT, `${AP}-${String(km).padStart(5, "0")}.png`); await p.screenshot({ path: f, clip }); shots.push([km, much, f]);
    }
    rows[AP] = shots; await ctx.close();
  };
  const all = APS.split(","), q = [...all]; await Promise.all([0, 1, 2, 3].map(async () => { for (let a; a = q.shift();) await one(a).catch(e => console.log("FAILED", a, String(e).slice(0, 200))); }));
  for (const a of all) if (rows[a]) console.log(a, rows[a].map(([km, m], i) => `${km}: ${m.toFixed(0)}${i && m < 0.65 * rows[a][i - 1][1] ? " <-- less" : ""}`).join("  "));
  const w = 300, p = await b.newPage({ viewport: { width: (w + 6) * KM.length, height: 100 } });
  await p.setContent(`<body style="margin:0;font:bold 13px sans-serif"><table cellpadding=0 cellspacing=3>${all.filter(a => rows[a]).map(a => `<tr>${rows[a].map(([km, , f]) => `<td>${a} ${km} km<br><img width=${w} src="data:image/png;base64,${fs.readFileSync(f).toString("base64")}">`).join("")}`).join("")}</table>`);
  await p.screenshot({ path: path.join(OUT, "zoom.png"), fullPage: true }); await b.close();
})();
