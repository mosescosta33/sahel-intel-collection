/* Runs batches of simulated wars off the page's main thread (Simulation tab). */
/* global SahelSim */
importScripts('./simulation-engine.js?v=1.0.0');

let board = null;
const starts = {};

function blank() {
  return { runs: 0, fates: { ML: [0, 0, 0, 0, 0, 0, 0], BF: [0, 0, 0, 0, 0, 0, 0], NE: [0, 0, 0, 0, 0, 0, 0] }, endings: {}, side: {},
    capitalFallen: 0, dealInForce: 0, wonBack: 0, allStuck: 0, coupAny: 0, deaths: [], share: { ML: [], BF: [], NE: [] } };
}
function add(agg, r) {
  agg.runs++;
  for (const c of SahelSim.CODES) { agg.fates[c][r.fates[c] - 1]++; agg.share[c].push(r.share[c]); }
  agg.endings[r.ending] = (agg.endings[r.ending] || 0) + 1;
  agg.side[r.side.number] = (agg.side[r.side.number] || 0) + 1;
  const f = Object.values(r.fates);
  if (Object.values(r.everFallen).some(Boolean) || f.some((x) => x >= 6)) agg.capitalFallen++;
  if (f.some((x) => x === 5)) agg.dealInForce++;
  if (f.some((x) => x === 1)) agg.wonBack++;
  if (f.every((x) => x >= 2 && x <= 4)) agg.allStuck++;
  if (Object.values(r.coups).some((x) => x > 0)) agg.coupAny++;
  agg.deaths.push(r.totalDeaths);
}
function finish(agg) {
  const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(p * (s.length - 1))] : null; };
  const out = { runs: agg.runs, fates: {}, endings: Object.entries(agg.endings).map(([n, k]) => ({ n: +n, p: k / agg.runs })).sort((a, b) => b.p - a.p),
    side: Object.entries(agg.side).map(([n, k]) => ({ n: +n, p: k / agg.runs })).sort((a, b) => b.p - a.p),
    capitalFallen: agg.capitalFallen / agg.runs, dealInForce: agg.dealInForce / agg.runs, wonBack: agg.wonBack / agg.runs,
    allStuck: agg.allStuck / agg.runs, coupAny: agg.coupAny / agg.runs,
    deaths: { p10: q(agg.deaths, 0.1), p50: q(agg.deaths, 0.5), p90: q(agg.deaths, 0.9) }, share: {} };
  for (const c of SahelSim.CODES) {
    out.fates[c] = agg.fates[c].map((x) => x / agg.runs);
    out.share[c] = { p10: q(agg.share[c], 0.1), p50: q(agg.share[c], 0.5), p90: q(agg.share[c], 0.9) };
  }
  return out;
}

self.onmessage = (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      board = SahelSim.prepareBoard(msg.board);
      return;
    }
    if (msg.type === 'start') {
      starts[msg.key] = msg.start;
      return;
    }
    if (msg.type === 'odds') {
      // Many independent wars from one starting picture.
      const start = starts[msg.key];
      const agg = blank();
      const every = Math.max(25, Math.floor(msg.runs / 8));
      for (let i = 0; i < msg.runs; i++) {
        add(agg, SahelSim.run(board, start, { seed: `${msg.seedPrefix || 'odds'}-${i}`, switches: msg.switches }));
        if ((i + 1) % every === 0 && i + 1 < msg.runs) self.postMessage({ type: 'progress', id: msg.id, done: i + 1, total: msg.runs, result: finish(agg) });
      }
      self.postMessage({ type: 'done', id: msg.id, result: finish(agg) });
      return;
    }
    if (msg.type === 'continue') {
      // Replay one war to month m, then branch it many times with fresh luck.
      const start = starts[msg.key];
      const W = SahelSim.create(board, start, { seed: msg.seed, switches: msg.switches });
      for (let m = 0; m < msg.month; m++) SahelSim.step(W);
      const snap = SahelSim.serialize(W);
      const agg = blank();
      for (let i = 0; i < msg.runs; i++) {
        const V = SahelSim.deserialize(board, snap);
        SahelSim.reseed(V, `${msg.seed}|branch|${msg.month}|${i}`);
        while (SahelSim.step(V)) { /* to the end */ }
        add(agg, SahelSim.summary(V));
      }
      self.postMessage({ type: 'done', id: msg.id, result: finish(agg) });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, error: String(err && err.stack || err) });
  }
};
