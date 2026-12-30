// Temporary: why the page hangs on GitHub's machine after a reload. Not to be merged.
const { chromium } = require("playwright"), fs = require("fs"), { execSync } = require("child_process");
const [TAG, BASE, SECS] = process.argv.slice(2), NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms)), T0 = Date.now(), say = (...a) => console.log(TAG, ((Date.now() - T0) / 1000).toFixed(1), ...a);
const src = fs.readFileSync(__dirname + "/big_screen.js", "utf8"), WF = eval("(" + /const WF = (.*);\n/.exec(src)[1] + ")"), drag = eval("(" + /const drag = ([\s\S]*?\[step, n\]\));\n/.exec(src)[1] + ")");
const lim = (p, ms) => Promise.race([p.catch(e => "ERR " + e.message.slice(0, 80)), sleep(ms).then(() => "NO ANSWER")]);
const ps = () => { try { return execSync("top -b -n1 -d1 -w 200 -o %CPU | sed -n '1,14p'").toString(); } catch (e) { return "" + e; } };
(async () => { while (Date.now() - T0 < SECS * 1000) {
  const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const c = await b.newContext({ reducedMotion: "reduce", viewport: { width: 2560, height: 1300 }, deviceScaleFactor: 1.5, serviceWorkers: "block" }); await c.clock.setFixedTime(NOW); await c.route("https://**", r => r.abort());
  const p = await c.newPage(), open = new Map(); p.on("pageerror", e => say("pageerror", String(e))); p.on("request", r => open.set(r, Date.now())); for (const k of ["requestfinished", "requestfailed"]) p.on(k, r => open.delete(r));
  await p.addInitScript(w => { localStorage.setItem("wtd:wf", w); window.STEP = 16; window.GROUND = 0; let t = 1000; const raf = requestAnimationFrame.bind(window); window.requestAnimationFrame = f => raf(() => f(t)); (function k() { raf(() => { t += window.STEP; k(); }); })(); }, JSON.stringify(WF));
  const cdp = await c.newCDPSession(p); await cdp.send("Debugger.enable"); let stack = null; cdp.on("Debugger.paused", e => { stack = e.callFrames.slice(0, 9).map(f => `${f.functionName || "?"}@${f.url.split("/").pop()}:${f.location.lineNumber + 1}`).join(" < "); cdp.send("Debugger.resume").catch(() => {}); });
  let t = Date.now(); await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await p.click('[data-view="flat"]'); await sleep(2500); say("first open", Date.now() - t);
  t = Date.now(); await drag(p, 16); say("drag quick", Date.now() - t); t = Date.now(); await drag(p, 80); say("drag slow", Date.now() - t, "pending", [...open.keys()].map(r => r.url().slice(21)).slice(0, 6)); await sleep(300);
  open.clear(); t = Date.now(); let how = "waiting", came = 0; const rel = p.reload({ timeout: 100000 }).then(() => how = "loaded after " + (Date.now() - t), e => how = "ERR " + e.message.slice(0, 80)); const vis = p.waitForSelector("#stage", { state: "visible", timeout: 100000 }).then(() => came = Date.now() - t, () => {});
  await Promise.race([Promise.all([rel, vis]), sleep(9000)]);
  for (let i = 0; i < 7 && !(came && how !== "waiting"); i++) { stack = null; const ping = await lim(p.evaluate(() => document.readyState + " " + (document.querySelector("main") || {}).className + " slow " + localStorage["wtd:slow"]), 3000); await lim(cdp.send("Debugger.pause"), 1500); await sleep(500);
    say("STUCK", i, "load:", how, "| page:", ping, "| stack:", stack, "| pending:", [...open].map(([r, a]) => r.url().slice(21) + " " + (Date.now() - a)).slice(0, 12)); if (i < 2) console.log(ps()); await sleep(4000); }
  say("load:", how, "stage:", came); await lim(b.close(), 5000);
} process.exit(0); })().catch(e => { say("died", e.message.slice(0, 300)); process.exit(0); });
