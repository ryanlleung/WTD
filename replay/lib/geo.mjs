// Small, deterministic geometry and noise for building synthetic flights.
const rad = Math.PI / 180, RE = 6371;
const xyz = p => { const a = p.lat * rad, b = p.lon * rad; return [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), Math.sin(a)]; };
const ang = (A, B) => Math.acos(Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2])));
export const wrap = lon => ((lon + 540) % 360) - 180;
export const gcKm = (a, b) => RE * ang(xyz(a), xyz(b));
export function gcPoint(a, b, f) {
  const A = xyz(a), B = xyz(b), w = ang(A, B);
  if (w < 1e-12) return { lat: a.lat, lon: a.lon };
  const k0 = Math.sin((1 - f) * w) / Math.sin(w), k1 = Math.sin(f * w) / Math.sin(w), v = [0, 1, 2].map(i => k0 * A[i] + k1 * B[i]);
  return { lat: Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad, lon: Math.atan2(v[1], v[0]) / rad };
}
// Initial bearing from a to b, degrees clockwise from north.
export function bearing(a, b) {
  const p1 = a.lat * rad, p2 = b.lat * rad, dl = (b.lon - a.lon) * rad;
  return Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / rad;
}
// The point `km` from p on bearing `brg`.
export function destination(p, brg, km) {
  const d = km / RE, b = brg * rad, p1 = p.lat * rad, l1 = p.lon * rad;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: p2 / rad, lon: wrap(l2 / rad) };
}
// Shift p sideways from the direction a->b by `km` (positive = right of track).
export function offsetRight(p, a, b, km) {
  if (!km) return p;
  return destination(p, bearing(a, b) + (km > 0 ? 90 : -90), Math.abs(km));
}
// splitmix32: the same numbers in every JavaScript engine, from a fixture's seed.
export function prng(seed) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x9e3779b9) >>> 0; let z = s; z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0; z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0; return ((z ^ (z >>> 16)) >>> 0) / 4294967296; };
  return { next, gauss: () => { const u = Math.max(next(), 1e-12), v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); } };
}
