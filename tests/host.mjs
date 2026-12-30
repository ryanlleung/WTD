// The part of the site that runs on Cloudflare (host/worker.mjs), with made-up answers from NOAA, GitHub and adsb.lol.
//   node tests/host.mjs
import assert from "node:assert/strict";
import worker, { lacking, watch } from "../host/worker.mjs";

const H = 3600e3, Z = s => Date.parse(s), stamp = t => new Date(t).toISOString().slice(0, 19) + "Z";
const copy = (run, storms = true, end = 48) => ({ times: Array.from({ length: end / 3 - 1 }, (_, i) => ({ utc: stamp(run + (6 + 3 * i) * H), run: new Date(run).toISOString().slice(0, 13) + "Z", storms })) });
const R0 = Z("2030-01-15T00:00:00Z"), R6 = R0 + 6 * H;

// what a run could improve: nothing in its own copy, all but the end in an older one, times without storm cover, no copy at all
assert.equal(lacking(copy(R0), R0), 0);
assert.equal(lacking(copy(R0), R6), 14);                        // 13 times of the old run it reaches, and the hours past its end
assert.equal(lacking(copy(R0, false), R0), 15);
assert.equal(lacking(null, R0), 1);

// one look, with what NOAA has (`out`), the site's copy, the age of its lists and GitHub's newest run
const calls = [], real = globalThis.fetch;
async function look({ now, out, index, listsMin = 5, last, token = "t" }) {
  calls.length = 0;
  globalThis.fetch = async (u, o = {}) => {
    u = String(u); calls.push((o.method || "GET") + " " + u);
    if (u.includes("aviationweather.gov")) return new Response(null, { status: out.some(r => u.includes(`/${stamp(r).slice(0, 10).replace(/-/g, "")}/${stamp(r).slice(11, 13)}/`)) ? 200 : 404 });
    if (u.endsWith("/dispatches")) return new Response(null, { status: 204 });
    return Response.json({ workflow_runs: last ? [last] : [] });
  };
  const files = { "/data/wafs/index.json": index, "/data/sigmet/latest.json": { fetched: (now - listsMin * 60e3) / 1000 } };
  const env = { REPO: "o/r", GITHUB_TOKEN: token, ASSETS: { fetch: async r => files[new URL(r.url).pathname] ? Response.json(files[new URL(r.url).pathname]) : new Response("", { status: 404 }) } };
  const said = await watch(env, now); globalThis.fetch = real;
  return { said, asked: calls.some(c => c.startsWith("POST")), noaa: calls.filter(c => c.startsWith("HEAD")).length };
}
const T = m => R6 + m * 60e3, ran = (min, now, status = "completed", conclusion = "success") => ({ created_at: stamp(now - min * 60e3), status, conclusion });
let r = await look({ now: T(200), out: [R0], index: copy(R0) });
assert.ok(!r.asked && r.noaa === 0, "up to date: NOAA isn't even asked");
r = await look({ now: T(276), out: [R0], index: copy(R0) });
assert.ok(!r.asked && r.noaa === 1, "due but not out yet");
r = await look({ now: T(280), out: [R0, R6], index: copy(R0) });
assert.ok(r.asked, "out: asked for");
r = await look({ now: T(280), out: [R0], index: copy(R0 - 6 * H) });
assert.ok(r.asked && r.noaa === 2, "behind by two runs, and the newest isn't out: the one before it");
for (const [last, want] of [[ran(3, T(285), "in_progress", null), false], [ran(5, T(285)), false], [ran(13, T(285)), true], [ran(13, T(285), "completed", "failure"), false], [ran(26, T(285), "completed", "failure"), true], [ran(90, T(285), "queued", null), true]])
  assert.equal((await look({ now: T(285), out: [R6], index: copy(R0), last })).asked, want, JSON.stringify(last));
assert.ok((await look({ now: T(200), out: [R0], index: copy(R0), listsMin: 55 })).asked, "old warnings");
r = await look({ now: T(280), out: [R6], index: copy(R0), token: "" });
assert.ok(!r.asked && /no token/.test(r.said));

// addresses
const env = { ASSETS: { fetch: async q => new Response("file " + new URL(q.url).pathname) } }, ctx = { waitUntil() {} };
const get = (p, headers = {}, method = "GET") => worker.fetch(new Request("https://site" + p, { headers, method }), env, ctx);
assert.equal(await (await get("/?r=1")).text(), "file /index.html");
assert.equal((await get("/data/tracks/none.bin")).status, 404);
assert.equal((await get("/", {}, "POST")).status, 405);
for (const q of ["", "?lat=1", "?lat=91&lon=0", "?lat=1&lon=0/../../x", "?lat=1e1&lon=2", "?lat=&lon="]) assert.equal((await get("/api/near" + q)).status, 400, q);
assert.equal((await get("/api/near?lat=1&lon=2", { "Sec-Fetch-Site": "cross-site" })).status, 403);
let asked = "";
globalThis.fetch = async u => { asked = String(u); return Response.json({ ac: [{ hex: "abc123", flight: "TST123", r: "X-TEST", lat: 1, lon: 2, alt_baro: "ground", gs: 5 }, { hex: "nowhere" }] }); };
r = await (await get("/api/near?lat=51.4775&lon=-0.4614", { "Sec-Fetch-Site": "same-origin" })).json();
assert.equal(asked, "https://api.adsb.lol/v2/point/51.48/-0.46/8");
assert.deepEqual(r.ac, [{ hex: "abc123", lat: 1, lon: 2, alt_baro: "ground", gs: 5 }]);   // no flight number or registration
globalThis.fetch = async () => { throw new Error("down"); };
assert.equal((await get("/api/near?lat=1&lon=2")).status, 502);
globalThis.fetch = real;
console.log("host: ok");
