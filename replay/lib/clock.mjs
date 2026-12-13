// An injectable clock. The replay never reads the real time: every Date.now() and
// new Date() inside the page code it runs answers from this clock instead.
export class FakeClock {
  constructor(ms) { this.ms = ms; }
  now() { return this.ms; }
  set(ms) { if (ms < this.ms) throw new Error("the replay clock only moves forward"); this.ms = ms; }
  advance(ms) { this.set(this.ms + ms); }
}

// A Date class for a vm context whose "now" is the clock. Dates built from a value
// behave exactly like the real Date.
export function fakeDate(clock) {
  const Real = Date;
  class FDate extends Real {
    constructor(...a) { if (a.length) super(...a); else super(clock.now()); }
    static now() { return clock.now(); }
  }
  FDate.parse = Real.parse; FDate.UTC = Real.UTC;
  return FDate;
}
