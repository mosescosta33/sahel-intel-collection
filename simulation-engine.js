/* Sahel war simulation engine (Simulation tab).
 *
 * Runs in the browser (window.SahelSim), in a Web Worker and in Node (require).
 * Two layers, one month at a time, 60 months to December of the fifth year:
 *
 *  - National layer: the rules and rates of the endings book ("Every Way the Sahel
 *    War Can End", Dec 2026, pp. 58-59): coups, breaks from inside, storms,
 *    blockades, deals, Russia, partners, the alliance, Kidal, JNIM vs Islamic State,
 *    the coast. Each run draws its own strength for every rule inside the book's range.
 *  - Map layer: about 140 districts with control shares (state / JNIM / Islamic State),
 *    anger at the state and at the jihadists, local militias and garrisons, and moving
 *    groups (JNIM and Islamic State bands, army columns, Russian units). Groups score
 *    their options and usually pick the best; clashes are settled by numbers, surprise,
 *    air power and local information; people react to abuse and protection.
 *
 * The layers are linked both ways: lost bases on the map raise coup and collapse risk,
 * and national events (coups, deals, blockades) change what groups do on the map.
 * National control ("runs X% of the country") is the area-weighted state share.
 *
 * Every run has a seed: the same seed, start and switches replay the same war.
 * Nothing here is a forecast of where a group will be on a given day.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SahelSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CODES = ['ML', 'BF', 'NE'];
  const CNAME = { ML: 'Mali', BF: 'Burkina Faso', NE: 'Niger' };
  const CAPITAL = { ML: 'Bamako', BF: 'Ouagadougou', NE: 'Niamey' };
  const FATES = ['Won back', 'Stuck, same rulers', 'Stuck, new rulers', 'A shrunken state', 'A deal', 'Jihadist rule', 'No government'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const KIDAL_NAMES = ['Kidal', 'Abeïbara', 'Tessalit', 'Tin-Essako', 'Aguelhok'];

  // ------------------------------------------------------------------ random numbers
  function hashSeed(str) {
    let h = 1779033703 ^ String(str).length;
    for (let i = 0; i < String(str).length; i++) {
      h = Math.imul(h ^ String(str).charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    const out = [];
    for (let k = 0; k < 4; k++) {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      out.push((h ^= h >>> 16) >>> 0);
    }
    return out;
  }
  function makeRng(state) {
    const s = state.slice();
    const next = () => {
      // sfc32
      s[0] >>>= 0; s[1] >>>= 0; s[2] >>>= 0; s[3] >>>= 0;
      let t = (s[0] + s[1]) | 0;
      s[0] = s[1] ^ (s[1] >>> 9);
      s[1] = (s[2] + (s[2] << 3)) | 0;
      s[2] = (s[2] << 21) | (s[2] >>> 11);
      s[3] = (s[3] + 1) | 0;
      t = (t + s[3]) | 0;
      s[2] = (s[2] + t) | 0;
      return (t >>> 0) / 4294967296;
    };
    const r = {
      s,
      next,
      chance: (p) => next() < p,
      range: (a, b) => a + (b - a) * next(),
      int: (n) => Math.floor(next() * n),
      normal: () => {
        let u = 0, v = 0;
        while (u === 0) u = next();
        while (v === 0) v = next();
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      },
      poisson: (lam) => {
        if (lam <= 0) return 0;
        if (lam > 30) return Math.max(0, Math.round(lam + Math.sqrt(lam) * r.normal()));
        const L = Math.exp(-lam);
        let k = 0, p = 1;
        do { k++; p *= next(); } while (p > L);
        return k - 1;
      },
      pick: (arr) => arr[Math.floor(next() * arr.length)],
    };
    return r;
  }

  // ------------------------------------------------------------------ rules (endings book pp. 58-59)
  // [centre, low, high, scale]; 'log' = drawn on a log scale (rates), 'lin' = linear.
  const RULES = {
    slope: { ML: [-2, -7, 3, 'lin'], BF: [-2, -8, 4, 'lin'], NE: [-2, -7, 2, 'lin'] },
    luck: [9, 6, 12, 'lin'],
    bases: { ML: [1, 0.5, 2], BF: [1, 0.5, 2], NE: [0.7, 0.35, 1.4] },
    baseCost: [2.5, 1.2, 5.0],
    killTrend: [0.03, -0.17, 0.23, 'lin'],
    coup: { ML: [0.13, 0.06, 0.28], BF: [0.15, 0.07, 0.32], NE: [0.19, 0.09, 0.38] },
    coupWorks: [0.5, 0.32, 0.68, 'lin'],
    coupAfterDisaster: [1.5, 1.2, 1.9],
    handover: [0.013, 0.005, 0.035],
    handoverAfterCoup: [4, 2, 8],
    breakMali: [0.01, 0.004, 0.025],
    afterBreakJihadist: [0.30, 0.15, 0.48, 'lin'],
    afterBreakNobody: [0.22, 0.10, 0.38, 'lin'],
    afterBreakDeal: [0.10, 0.03, 0.22, 'lin'],
    storm: [0.0012, 0.0004, 0.0036],
    blockade: { ML: [0.6, 0.3, 1.2], BF: [0.2, 0.08, 0.5], NE: [0.04, 0.015, 0.11] },
    blockadeLift: [0.55, 0.28, 1.1],
    deal: { ML: [0.022, 0.008, 0.062], BF: [0.013, 0.005, 0.038], NE: [0.007, 0.0025, 0.02] },
    dealNewRuler: [2.4, 1.4, 4.2],
    dealNeighbour: [1.7, 1.1, 2.7],
    dealBreak: [0.18, 0.08, 0.38],
    swallow: [0.035, 0.012, 0.1],
    jihadistsOut: [0.08, 0.03, 0.2],
    chaosEnds: [0.3, 0.14, 0.6],
    neighbourFall: [1.7, 1.1, 2.8],
    russiaLeave: [0.07, 0.03, 0.16],
    russiaWorth: [1, -2, 4, 'lin'],
    partner: { ML: [0.1, 0.04, 0.25], BF: [0.05, 0.02, 0.14], NE: [0.15, 0.06, 0.35] },
    partnerWorth: [2, -1, 5, 'lin'],
    allianceQuit: [0.03, 0.01, 0.08],
    truce: [0.12, 0.05, 0.28],
    truceBreak: [0.35, 0.15, 0.8],
    isBroken: [0.03, 0.01, 0.08],
    jnimSplit: [0.02, 0.007, 0.055],
    recover: [0.08, 0.03, 0.2],
    iyadDies: [0.08, 0.04, 0.16],
    kidalLose: [0.25, 0.12, 0.52],
    kidalRetake: [0.35, 0.16, 0.75],
    selfRule: [0.03, 0.01, 0.085],
    selfRuleEnds: [0.12, 0.05, 0.28],
    coastGrowth: [0.13, -0.14, 0.48, 'lin'],
    // Map-layer strengths: my estimates, marked as such on the page.
    abuseScale: [1, 0.6, 1.6],
    recruitScale: [1, 0.7, 1.4],
  };

  // Calibration constants for the map layer (set by scripts/simulation/calibrate.cjs
  // so the baseline matches the book's ground war and UCDP's recent killing).
  const K = {
    momentum: 0.1199,      // how strongly the national ground-war slope tilts local fights
    attack: 1.282,         // insurgent appetite for attacking garrisons
    recruit: 0.03403,      // monthly recruitment rate of a band in an angry, insurgent-held district
    spread: 0.01625,        // chance per month per active neighbour that a new cell appears
    cap: { JNIM: 15400, IS: 6100 }, // most fighters each group can sustain in the region (estimate)
    recruitAct: 1.52,     // size of a deliberate recruitment drive
    bias: { ML: 3.85, BF: 1.61, NE: 5.61 }, // per-country ground-war adjustment (points a year), from calibration
    attrition: 0.002483,    // monthly loss of fighters to desertion, sickness and arrests
    control: 0.1084,        // monthly pull of control shares toward local force balance
    fort: 1.693,          // garrison defensive advantage
    disasterMin: 191.2,    // garrison size whose loss counts as a disaster (a lost base)
    death: 0.034,        // deaths per engagement per sqrt(fighters on both sides)
    civDeath: 1.0,       // scale of deaths in attacks on civilians
    events: 2.2,         // UCDP-style recorded events per engagement
    deathCountry: { ML: 1.04, BF: 2.179, NE: 2.024 },
    eventsCountry: { ML: 1.652, BF: 1.164, NE: 0.713 },
    coupScale: { ML: 1.484, BF: 1.313, NE: 1.136 }, // matches the book's share of runs with a successful coup
    dealScale: { ML: 0.928, BF: 1.1, NE: 0.957 }, // matches the book's share of runs where a deal is signed
  };

  // Switches: the "what if" changes from the endings book, plus contested settings.
  const SWITCHES = {
    punish: { label: 'Collective punishment', options: { none: 'Stopped', default: 'As now', more: 'More' } },
    bases: { label: 'Lost bases', options: { default: 'As now', half: 'Half as many' } },
    talks: { label: 'Talks with JNIM', options: { default: 'As now', early: 'Opened early' } },
    deals: { label: 'Deals', options: { default: 'As now', hold: 'Deals that hold' } },
    armies: { label: 'Armies', options: { default: 'As now', united: 'United (fewer coups and splits)' } },
    russia: { label: 'Russian forces', options: { default: 'As now', gone: 'Gone by end of 2027' } },
    drones: { label: 'Drone strikes', options: { careful: 'Careful', default: 'As now', reckless: 'Reckless' } },
    militias: { label: 'Militias (VDP, Dozo)', options: { disciplined: 'Disciplined', default: 'As now', unchecked: 'Unchecked' } },
  };
  function defaultSwitches() {
    const s = {};
    for (const k of Object.keys(SWITCHES)) s[k] = 'default';
    return s;
  }

  function draw(rng, spec) {
    const [mid, lo, hi, scale] = spec;
    // Triangular draw between low and high with the mode at the centre.
    const u = rng.next();
    const tri = (a, m, b) => {
      const f = (m - a) / (b - a);
      return u < f ? a + Math.sqrt(u * (b - a) * (m - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - m));
    };
    if (scale === 'lin') return tri(lo, mid, hi);
    return Math.exp(tri(Math.log(lo), Math.log(mid), Math.log(hi)));
  }

  function drawParams(rng) {
    const p = {};
    for (const [k, spec] of Object.entries(RULES)) {
      if (Array.isArray(spec)) p[k] = draw(rng, spec);
      else {
        p[k] = {};
        for (const c of CODES) p[k][c] = draw(rng, spec[c]);
      }
    }
    return p;
  }

  const perMonth = (rate) => 1 - Math.exp(-Math.max(0, rate) / 12);

  // ------------------------------------------------------------------ board
  function prepareBoard(board) {
    const D = board.districts;
    const n = D.length;
    const b = {
      raw: board, n, D,
      cidx: new Int8Array(n), area: new Float64Array(n), pop: new Float64Array(n), value: new Float64Array(n),
      nb: D.map((d) => d.nb), roadNb: D.map((d) => d.roadNb || []),
      capital: {}, countryArea: { ML: 0, BF: 0, NE: 0 }, byCountry: { ML: [], BF: [], NE: [] },
      hops2: [], capRing: { ML: [], BF: [], NE: [] }, onRing: new Uint8Array(n), isKidal: new Uint8Array(n), kidal: [], kidalMain: -1, nameIndex: {},
    };
    D.forEach((d, i) => {
      b.cidx[i] = CODES.indexOf(d.c);
      b.area[i] = d.area;
      b.pop[i] = d.pop;
      b.countryArea[d.c] += d.area;
      b.byCountry[d.c].push(i);
      if (d.capital) b.capital[d.c] = i;
      b.nameIndex[d.name] = i;
      const capProx = Math.exp(-d.capDist / 260);
      b.value[i] = 0.25 + (d.roadKm > 30 ? 0.3 : 0) + 0.55 * capProx + (d.mines && d.mines.length ? 0.35 : 0) +
        (d.border && d.border.length ? 0.15 : 0) + 0.12 * Math.max(0, Math.log10(Math.max(d.pop, 10)) - 4);
      if (d.c === 'ML' && KIDAL_NAMES.includes(d.name)) { b.kidal.push(i); b.isKidal[i] = 1; }
      if (d.c === 'ML' && d.name === 'Kidal') b.kidalMain = i;
    });
    for (let i = 0; i < n; i++) {
      const seen = new Set([i]);
      const one = b.nb[i];
      one.forEach((j) => seen.add(j));
      one.forEach((j) => b.nb[j].forEach((k) => seen.add(k)));
      b.hops2.push([...seen].filter((j) => b.cidx[j] === b.cidx[i]));
    }
    for (const c of CODES) {
      const cap = b.capital[c];
      if (cap == null) continue;
      // Districts on the roads into the capital, up to three steps out.
      const ring = new Set();
      let frontier = [cap];
      for (let step = 0; step < 3; step++) {
        const nxt = [];
        for (const i of frontier) for (const j of (b.roadNb[i].length ? b.roadNb[i] : b.nb[i])) {
          if (j !== cap && !ring.has(j) && b.cidx[j] === CODES.indexOf(c)) { ring.add(j); nxt.push(j); }
        }
        frontier = nxt;
      }
      b.capRing[c] = [...ring];
      for (const i of ring) b.onRing[i] = 1;
    }
    return b;
  }

  // ------------------------------------------------------------------ world
  function monthLabel(startMonth, m) {
    const [y, mm] = startMonth.split('-').map(Number);
    const t = y * 12 + (mm - 1) + m;
    return `${MONTHS[t % 12]} ${Math.floor(t / 12)}`;
  }
  function monthKey(startMonth, m) {
    const [y, mm] = startMonth.split('-').map(Number);
    const t = y * 12 + (mm - 1) + m;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  }
  const monthsBetween = (a, b) => {
    if (!a || !b) return 999;
    const [ya, ma] = a.split('-').map(Number);
    const [yb, mb] = b.split('-').map(Number);
    return (yb * 12 + mb) - (ya * 12 + ma);
  };

  function create(board, start, opts) {
    opts = opts || {};
    const B = board.n ? board : prepareBoard(board);
    const seed = String(opts.seed || 'sahel');
    const switches = Object.assign(defaultSwitches(), opts.switches || {});
    const rng = makeRng(hashSeed(`${seed}|${start.id || ''}`));
    const params = drawParams(rng);
    const n = B.n;
    const W = {
      B, seed, switches, params, rng, startId: start.id, startMonth: start.start_month,
      months: opts.months || 60, m: 0,
      S: new Float64Array(n), J: new Float64Array(n), I: new Float64Array(n),
      G: new Float64Array(n), Gp: new Float64Array(n), Gi: new Float64Array(n),
      gar: new Float64Array(n), garBase: new Float64Array(n), mil: new Float64Array(n), block: new Uint8Array(n),
      lastAbuse: new Int32Array(n).fill(-1), lastAbuseM: new Int32Array(n).fill(-99), heat: new Float64Array(n),
      bands: [], nextBand: 1, log: [], nextLog: 1, flashes: [],
      abuseRate: start.abuse_rate, skill: Object.assign({}, start.skill), cohesion: 1,
      strength0: Object.assign({}, start.strength),
      nat: JSON.parse(JSON.stringify(start.national)),
      countriesCfg: start.countries,
      disasters: [], luck: { ML: 0, BF: 0, NE: 0 },
      stats: { deaths: { ML: [0, 0, 0, 0, 0, 0], BF: [0, 0, 0, 0, 0, 0], NE: [0, 0, 0, 0, 0, 0] },
        events: { ML: [0, 0, 0, 0, 0, 0], BF: [0, 0, 0, 0, 0, 0], NE: [0, 0, 0, 0, 0, 0] },
        civ: { ML: 0, BF: 0, NE: 0 }, lostBases: { ML: 0, BF: 0, NE: 0 }, active: [], mopti: [0, 0, 0, 0, 0, 0],
        coups: { ML: 0, BF: 0, NE: 0 }, everFallen: { ML: false, BF: false, NE: false },
        everDeal: { ML: false, BF: false, NE: false }, everBlockade: { ML: false, BF: false, NE: false },
        share: { ML: [], BF: [], NE: [] } },
      active: new Uint8Array(n),
      yearActive: [],
    };
    start.districts.forEach((row, i) => {
      const [s, j, ii, g, gi, gar, mil, block, heat] = row;
      const tot = s + j + ii || 1;
      W.S[i] = s / tot; W.J[i] = j / tot; W.I[i] = ii / tot;
      W.G[i] = g; W.Gi[i] = gi; W.gar[i] = gar; W.garBase[i] = gar; W.mil[i] = mil; W.block[i] = block; W.heat[i] = heat;
    });
    start.bands.forEach((b) => addBand(W, b.side, b.d, b.str, b.c));
    for (const c of CODES) {
      const nc = W.nat.countries[c];
      nc.ruler_original = !nc.rulers_changed;
      nc.coup_month = null; nc.failed_coup_month = nc.last_failed_coup ? -monthsBetween(nc.last_failed_coup, start.start_month) : null;
      nc.disaster_months = nc.last_disaster ? [-monthsBetween(nc.last_disaster, start.start_month)] : [];
      nc.new_ruler_month = nc.ruler_since ? -monthsBetween(nc.ruler_since, start.start_month) : -999;
      nc.deal_month = nc.deal ? 0 : null;
      nc.status_month = 0;
      nc.blockade_effort = 0;
      W.stats.everBlockade[c] = !!nc.capital_blockade;
      if (nc.capital_blockade) markBlockade(W, c, true);
    }
    W.nat.region.coast_deaths = W.nat.region.coast_deaths || 0;
    W.nat.region.coast_max = W.nat.region.coast_deaths;
    W.mopti = B.D.map((d) => d.c === 'ML' && d.region === 'Mopti');
    initControlBias(W);
    W.start0 = {};
    for (const c of CODES) W.start0[c] = { russia: !!W.nat.countries[c].russia, partner: !!W.nat.countries[c].partner };
    recordShares(W);
    W.share0 = {};
    for (const c of CODES) W.share0[c] = W.stats.share[c][0];
    return W;
  }

  function addBand(W, side, d, str, c) {
    const b = { id: W.nextBand++, side, d, prev: d, str, morale: 0.7, supply: 0.7, c: c || W.B.D[d].c, act: 'start', home: d };
    W.bands.push(b);
    return b;
  }

  function log(W, kind, d, text, extra) {
    const e = Object.assign({ id: W.nextLog++, m: W.m, kind, d, text }, extra || {});
    if (e.c == null && d != null && d >= 0) e.c = W.B.D[d].c;
    W.log.push(e);
    return e.id;
  }

  // ------------------------------------------------------------------ helpers
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const sig = (x) => 1 / (1 + Math.exp(-x));
  function pWin(att, def, mod) {
    return sig(1.6 * Math.log(Math.max(att, 1) / Math.max(def, 1)) + (mod || 0));
  }
  function zone(W, d) {
    const s = W.S[d];
    return s >= 0.8 ? 1 : s >= 0.6 ? 2 : s >= 0.4 ? 3 : s >= 0.2 ? 4 : 5;
  }
  // Tips to the army depend on who controls the district (Kalyvas), then on anger.
  const TIPS = [0, 0.85, 0.6, 0.2, 0.12, 0.05];
  function info(W, d) {
    return clamp(TIPS[zone(W, d)] * (1 - 0.6 * W.G[d]) + 0.25 * W.Gi[d] + militiaInfo(W, d), 0.02, 0.95);
  }
  function militiaInfo(W, d) {
    const k = W.switches.militias === 'disciplined' ? 0.12 : W.switches.militias === 'unchecked' ? 0.04 : 0.07;
    return k * Math.min(1, W.mil[d] / 500);
  }
  function countryOf(W, d) { return W.B.D[d].c; }
  // Forces per district, refreshed at the start of each phase (decisions use this picture).
  function refreshPresence(W) {
    const n = W.B.n;
    if (!W.pres) W.pres = { JNIM: new Float64Array(n), IS: new Float64Array(n), STATE: new Float64Array(n) };
    W.pres.JNIM.fill(0); W.pres.IS.fill(0); W.pres.STATE.fill(0);
    for (const b of W.bands) {
      if (b.side === 'JNIM') W.pres.JNIM[b.d] += b.str;
      else if (b.side === 'IS') W.pres.IS[b.d] += b.str;
      else W.pres.STATE[b.d] += b.str;
    }
  }
  function bandsIn(W, d, side) { return W.pres[side === 'RUSSIA' ? 'STATE' : side][d]; }
  function insurgentsIn(W, d) { return W.pres.JNIM[d] + W.pres.IS[d]; }
  function stateForceIn(W, d) { return W.gar[d] + W.pres.STATE[d]; }
  function natShare(W, c) {
    let s = 0;
    for (const i of W.B.byCountry[c]) s += W.S[i] * W.B.area[i];
    return s / W.B.countryArea[c];
  }
  function statusOk(W, c) { return W.nat.countries[c].status === 'ok'; }
  function dealWithJnim(W, c) { return !!W.nat.countries[c].deal && statusOk(W, c); }
  function momentum(W, c) {
    const p = W.params, nc = W.nat.countries[c];
    let pts = p.slope[c] + W.luck[c] + K.bias[c];
    if (nc.russia) pts += p.russiaWorth;
    if (nc.partner) pts += p.partnerWorth;
    // Cities are easier to hold: losses slow down below about 37% of the country.
    const sh = natShare(W, c);
    if (sh < 0.37) pts += (0.37 - sh) * 12;
    return K.momentum * pts;
  }
  function abuseChance(W, c, side) {
    const sw = W.switches.punish === 'none' ? 0.15 : W.switches.punish === 'more' ? 2.0 : 1;
    const base = (W.abuseRate && W.abuseRate[c]) || 0.15;
    return clamp(base * W.params.abuseScale * sw * (side === 'RUSSIA' ? 1.7 : 1), 0, 0.85);
  }
  function addDeaths(W, d, total, civ) {
    const c = countryOf(W, d);
    const y = Math.min(5, Math.floor(W.m / 12));
    const kill = Math.exp(W.params.killTrend * (W.m / 12));
    const dd = Math.max(0, Math.round(total * kill * K.deathCountry[c]));
    const cc = Math.max(0, Math.round((civ || 0) * kill));
    W.stats.deaths[c][y] += dd + cc;
    W.stats.civ[c] += cc;
    W.heat[d] += dd + cc;
    if (dd + cc > 0) {
      W.active[d] = 1;
      const ev = Math.max(1, W.rng.poisson(K.events * K.eventsCountry[c] * Math.min(3, 0.6 + Math.sqrt(dd + cc) / 6)));
      W.stats.events[c][y] += ev;
      if (W.mopti[d]) W.stats.mopti[y] += ev;
    }
    return dd + cc;
  }
  function flash(W, d, kind, side, from) { W.flashes.push({ d, kind, side, from: from == null ? d : from }); }

  function softmaxPick(W, opts, temp) {
    let best = -Infinity;
    for (const o of opts) if (o.s > best) best = o.s;
    let tot = 0;
    for (const o of opts) { o.w = Math.exp((o.s - best) / temp); tot += o.w; }
    let r = W.rng.next() * tot;
    for (const o of opts) { r -= o.w; if (r <= 0) return o; }
    return opts[opts.length - 1];
  }

  function markBlockade(W, c, on) {
    for (const i of W.B.capRing[c]) {
      if (W.B.roadNb[W.B.capital[c]].includes(i) || W.B.D[i].capDist < 260) W.block[i] = on ? 1 : 0;
    }
  }

  // ------------------------------------------------------------------ national layer
  function disastersRecent(W, c) {
    return W.nat.countries[c].disaster_months.filter((m) => W.m - m < 12 && W.m - m >= 0).length;
  }
  function anyNeighbourFallen(W, c) {
    return CODES.some((k) => k !== c && W.nat.countries[k].status !== 'ok');
  }

  function nationalStep(W) {
    const p = W.params, sw = W.switches, rng = W.rng, R = W.nat.region;
    const united = sw.armies === 'united' ? 0.45 : 1;
    // Yearly luck on the ground, partly shared by the three countries.
    if (W.m % 12 === 0) {
      const shared = rng.normal();
      for (const c of CODES) W.luck[c] = p.luck * (0.5 * shared + 0.87 * rng.normal());
    }
    for (const c of CODES) {
      const nc = W.nat.countries[c];
      const share = natShare(W, c);
      const dis = disastersRecent(W, c);
      const neighbourMult = anyNeighbourFallen(W, c) ? p.neighbourFall : 1;
      if (nc.status === 'ok') {
        // Coups.
        let coupRate = p.coup[c] * K.coupScale[c] * Math.pow(p.coupAfterDisaster, Math.min(2, dis)) * united;
        if (nc.capital_blockade) coupRate *= 1.2;
        if (rng.chance(perMonth(coupRate))) {
          const why = coupWhy(W, c);
          if (rng.chance(p.coupWorks)) {
            nc.rulers_changed = true; nc.ruler_original = false; nc.coup_month = W.m; nc.new_ruler_month = W.m;
            nc.ruler = 'Military rulers (coup ' + monthLabel(W.startMonth, W.m) + ')'; nc.civilian = false;
            W.stats.coups[c]++;
            log(W, 'coup', W.B.capital[c], `Coup in ${CAPITAL[c]}. Officers remove the rulers.`, { c, why: why.text, refs: why.refs, theory: 'coup', big: true });
          } else {
            nc.failed_coup_month = W.m;
            log(W, 'coup-failed', W.B.capital[c], `Coup attempt in ${CAPITAL[c]} fails. The rulers purge the army.`, { c, why: why.text, refs: why.refs, theory: 'coup' });
          }
        }
        // Hand-over to civilians.
        const recentCoup = nc.coup_month != null && W.m - nc.coup_month < 48;
        if (!nc.civilian && rng.chance(perMonth(p.handover * (recentCoup ? p.handoverAfterCoup : 1)))) {
          nc.civilian = true; nc.rulers_changed = true; nc.ruler_original = false; nc.new_ruler_month = W.m;
          nc.ruler = 'Civilian government (' + monthLabel(W.startMonth, W.m) + ')';
          log(W, 'handover', W.B.capital[c], `Soldiers in ${CAPITAL[c]} hand power to civilians.`, { c, theory: 'coup', big: true });
        }
        // Breaking from the inside.
        let br = p.breakMali * (c === 'ML' ? 1 : 0.7) * united * neighbourMult;
        br *= Math.pow(0.45 / Math.max(share, 0.08), 1.5) * Math.pow(1.35, dis);
        if (nc.failed_coup_month != null && W.m - nc.failed_coup_month < 12) br *= 3;
        if (nc.capital_blockade) br *= 1.3;
        if (rng.chance(perMonth(br))) breakFromInside(W, c);
        // Storming the capital.
        else {
          const near = jnimNearCapital(W, c);
          let st = p.storm * (nc.capital_blockade ? 3 : 1) * (share < 0.3 ? 3 : 1) * neighbourMult * clamp(near / 1500, 0.2, 4);
          if (W.skill.JNIM >= 5) st *= 2;
          if (!dealWithJnim(W, c) && rng.chance(perMonth(st))) {
            fall(W, c, 'jihadist', 'stormed');
            log(W, 'capital-falls', W.B.capital[c], `JNIM storms ${CAPITAL[c]} and takes the city.`, { c, why: [`${Math.round(near)} JNIM fighters within reach of the capital`, nc.capital_blockade ? 'The city was blockaded' : 'No blockade'], theory: 'collapse', big: true });
          }
        }
        // Capital blockade: needs JNIM able to do it (skill and fighters near the roads).
        if (!nc.capital_blockade && !dealWithJnim(W, c)) {
          const cap = clamp((jnimNearCapital(W, c) / 1200) * (W.skill.JNIM >= 4 ? 1 : W.skill.JNIM >= 3 ? 0.25 : 0.03), 0, 2.5);
          if (rng.chance(perMonth(p.blockade[c] * cap))) {
            nc.capital_blockade = true; W.stats.everBlockade[c] = true; markBlockade(W, c, true);
            log(W, 'blockade', W.B.capital[c], `JNIM declares the roads into ${CAPITAL[c]} closed. Fuel and food move by escorted convoy.`, { c, why: [`${Math.round(jnimNearCapital(W, c))} JNIM fighters near the capital's roads`, `JNIM skill level ${W.skill.JNIM} of 5`], theory: 'blockade', big: true });
          }
        } else if (nc.capital_blockade) {
          const effort = 1 + 0.35 * nc.blockade_effort;
          const weak = clamp(1200 / Math.max(300, jnimNearCapital(W, c)), 0.4, 2.5);
          if (rng.chance(perMonth(p.blockadeLift * effort * weak)) || dealWithJnim(W, c)) {
            nc.capital_blockade = false; markBlockade(W, c, false);
            log(W, 'blockade-lifted', W.B.capital[c], `The blockade of ${CAPITAL[c]} is lifted.`, { c, why: [nc.blockade_effort ? `${nc.blockade_effort} army columns escorted convoys` : 'JNIM moved its fighters elsewhere'], theory: 'blockade', big: true });
          }
        }
        nc.blockade_effort = 0;
        // National deal with JNIM.
        if (!nc.deal && !(R.jnim_split && W.cohesion < 0.6 && rng.chance(0.5))) {
          let dr = p.deal[c] * K.dealScale[c];
          if (W.m - nc.new_ruler_month < 24) dr *= p.dealNewRuler;
          if (CODES.some((k) => k !== c && W.nat.countries[k].deal)) dr *= p.dealNeighbour;
          if (sw.talks === 'early') dr *= 3.2;
          if (nc.capital_blockade) dr *= 1.3;
          if (rng.chance(perMonth(dr))) {
            nc.deal = true; nc.deal_month = W.m; W.stats.everDeal[c] = true;
            log(W, 'deal', W.B.capital[c], `${CNAME[c]} signs a national agreement with JNIM.`, { c, why: dealWhy(W, c), theory: 'talks', big: true });
          }
        } else if (nc.deal) {
          const hold = sw.deals === 'hold' ? 0.4 : 1;
          const loose = 1 + 2 * (1 - W.cohesion);
          if (rng.chance(perMonth(p.swallow * hold))) {
            fall(W, c, 'jihadist', 'swallowed');
            log(W, 'capital-falls', W.B.capital[c], `JNIM swallows the government it signed with in ${CAPITAL[c]}.`, { c, theory: 'talks', big: true });
          } else if (rng.chance(perMonth(p.dealBreak * hold * loose))) {
            nc.deal = false; nc.deal_month = null;
            log(W, 'deal-breaks', W.B.capital[c], `The deal between ${CNAME[c]} and JNIM breaks down. Fighting resumes.`, { c, why: [W.cohesion < 1 ? 'JNIM commanders could not hold all their fighters to it' : 'Neither side kept its side of the bargain'], theory: 'talks', big: true });
          }
        }
        // Outsiders.
        if (nc.russia) {
          const forced = sw.russia === 'gone' && W.m >= 12;
          if (forced || rng.chance(perMonth(p.russiaLeave))) {
            nc.russia = false;
            W.bands = W.bands.filter((b) => !(b.side === 'RUSSIA' && b.c === c));
            log(W, 'russia-leaves', W.B.capital[c], `Russian forces leave ${CNAME[c]}.`, { c, theory: 'outsiders', big: true });
          }
        }
        if (!nc.partner && rng.chance(perMonth(p.partner[c]))) {
          nc.partner = true;
          log(W, 'partner', W.B.capital[c], `${CNAME[c]} gains a new military partner.`, { c, theory: 'outsiders' });
        }
        if (nc.alliance) {
          let q = p.allianceQuit * (W.m - nc.new_ruler_month < 12 ? 2 : 1);
          if (rng.chance(perMonth(q))) {
            nc.alliance = false;
            log(W, 'alliance', W.B.capital[c], `${CNAME[c]} leaves the Alliance of Sahel States.`, { c, theory: 'outsiders' });
          }
        }
      } else if (nc.status === 'jihadist') {
        nc.alliance = false;
        if (rng.chance(perMonth(p.jihadistsOut))) {
          nc.status = 'ok'; nc.status_month = W.m; nc.rulers_changed = true; nc.new_ruler_month = W.m; nc.deal = false;
          nc.ruler = 'Restored government (' + monthLabel(W.startMonth, W.m) + ')';
          restoreState(W, c);
          log(W, 'jihadists-out', W.B.capital[c], `Jihadist rulers are driven out of ${CAPITAL[c]}.`, { c, theory: 'collapse', big: true });
        }
      } else if (nc.status === 'nogov') {
        nc.alliance = false;
        if (rng.chance(perMonth(p.chaosEnds))) {
          if (rng.chance(0.35)) {
            fall(W, c, 'jihadist', 'empty capital');
            log(W, 'capital-falls', W.B.capital[c], `JNIM wins the fight over an empty ${CAPITAL[c]}.`, { c, theory: 'collapse', big: true });
          } else {
            nc.status = 'ok'; nc.status_month = W.m; nc.rulers_changed = true; nc.new_ruler_month = W.m;
            nc.ruler = 'Military strongman (' + monthLabel(W.startMonth, W.m) + ')';
            restoreState(W, c);
            log(W, 'order-restored', W.B.capital[c], `A military faction ends the chaos in ${CAPITAL[c]}.`, { c, theory: 'collapse', big: true });
          }
        }
      }
    }
    // The jihadists among themselves.
    if (R.jihadists === 'war' && !R.is_broken && rng.chance(perMonth(p.truce))) {
      R.jihadists = 'truce';
      log(W, 'truce', -1, 'JNIM and the Islamic State agree a truce.', { theory: 'rivals' });
    } else if (R.jihadists === 'truce' && rng.chance(perMonth(p.truceBreak))) {
      R.jihadists = 'war';
      log(W, 'truce-ends', -1, 'The truce between JNIM and the Islamic State collapses. They fight again.', { theory: 'rivals' });
    }
    if (!R.is_broken && (rng.chance(perMonth(p.isBroken)) || totalStrength(W, 'IS') < 0.22 * W.strength0.IS)) {
      R.is_broken = true; R.broken = 'IS';
      W.bands.forEach((b) => { if (b.side === 'IS') b.str = Math.min(b.str, 70); });
      log(W, 'is-broken', -1, 'The Islamic State in the Sahel is broken as a fighting force.', { theory: 'rivals', big: true });
    } else if (R.is_broken && R.broken === 'IS' && rng.chance(perMonth(p.recover))) {
      R.is_broken = false; R.broken = null;
      log(W, 'recovers', -1, 'The Islamic State in the Sahel rebuilds.', { theory: 'rivals' });
    }
    if (!R.jnim_split) {
      let sr = p.jnimSplit * (CODES.some((c) => W.nat.countries[c].deal) ? 3 : 1) * (R.iyad_alive ? 1 : 3);
      if (rng.chance(perMonth(sr))) {
        R.jnim_split = true; W.cohesion = 0.5; W.skill.JNIM = Math.max(2, W.skill.JNIM - 1);
        log(W, 'jnim-splits', -1, 'JNIM splits. Some commanders refuse the leadership.', { theory: 'rivals', why: [R.iyad_alive ? 'Quarrels over deals and money' : 'The leader is dead'], big: true });
      }
    } else if (rng.chance(perMonth(p.recover))) {
      R.jnim_split = false; W.cohesion = 1;
      log(W, 'recovers', -1, 'JNIM reunites under one command.', { theory: 'rivals' });
    }
    if (R.iyad_alive && rng.chance(perMonth(p.iyadDies))) {
      R.iyad_alive = false;
      log(W, 'leader-dies', -1, "JNIM's leader, Iyad ag Ghali, dies.", { theory: 'rivals', big: true });
    }
    // Kidal.
    if (R.kidal === 'bamako' && rng.chance(perMonth(p.kidalLose))) {
      R.kidal = 'out';
      log(W, 'kidal', W.B.kidalMain, 'Bamako loses Kidal to the Tuareg-led FLA and JNIM.', { c: 'ML', theory: 'north' });
    } else if (R.kidal === 'out' && statusOk(W, 'ML')) {
      if (rng.chance(perMonth(p.kidalRetake))) {
        R.kidal = 'bamako';
        log(W, 'kidal', W.B.kidalMain, 'The army retakes Kidal.', { c: 'ML', theory: 'north' });
      } else if (rng.chance(perMonth(p.selfRule))) {
        R.kidal = 'self';
        log(W, 'kidal', W.B.kidalMain, 'Bamako agrees self-rule for Kidal.', { c: 'ML', theory: 'north' });
      }
    } else if (R.kidal === 'self' && rng.chance(perMonth(p.selfRuleEnds))) {
      R.kidal = 'out';
      log(W, 'kidal', W.B.kidalMain, 'Self-rule in Kidal breaks down.', { c: 'ML', theory: 'north' });
    }
    // The coast: yearly growth with wide swings.
    if (W.m % 12 === 11) {
      R.coast_deaths = Math.max(0, R.coast_deaths * Math.exp(p.coastGrowth + 0.35 * rng.normal()) + rng.range(-5, 15));
      R.coast_max = Math.max(R.coast_max, R.coast_deaths);
    }
  }

  function totalStrength(W, side) {
    let s = 0;
    for (const b of W.bands) if (b.side === side) s += b.str;
    return s;
  }
  function jnimNearCapital(W, c) {
    const ring = new Set(W.B.capRing[c]);
    let s = 0;
    for (const b of W.bands) if (b.side === 'JNIM' && (ring.has(b.d) || b.d === W.B.capital[c])) s += b.str;
    return s;
  }
  function coupWhy(W, c) {
    const nc = W.nat.countries[c];
    const text = [], refs = [];
    const recent = W.log.filter((e) => e.c === c && e.kind === 'base-lost' && W.m - e.m < 12);
    if (recent.length) {
      text.push(`${recent.length} lost base${recent.length > 1 ? 's' : ''} in the last 12 months`);
      recent.slice(-3).forEach((e) => refs.push(e.id));
    }
    if (nc.capital_blockade) text.push(`${CAPITAL[c]} is blockaded`);
    const sh = natShare(W, c);
    text.push(`The state runs about ${Math.round(sh * 100)}% of the country`);
    if (!text.length) text.push('Background coup risk');
    return { text, refs };
  }
  function dealWhy(W, c) {
    const nc = W.nat.countries[c], out = [];
    if (W.m - nc.new_ruler_month < 24) out.push('New rulers can blame the war on the old ones');
    if (CODES.some((k) => k !== c && W.nat.countries[k].deal)) out.push('A deal next door');
    if (nc.capital_blockade) out.push(`${CAPITAL[c]} is blockaded`);
    if (W.switches.talks === 'early') out.push('Talks were opened early (switch)');
    if (!out.length) out.push('Background chance of talks');
    return out;
  }
  function breakFromInside(W, c) {
    const p = W.params, r = W.rng.next();
    const why = coupWhy(W, c);
    if (r < p.afterBreakJihadist) {
      fall(W, c, 'jihadist', 'broke');
      log(W, 'capital-falls', W.B.capital[c], `The government in ${CAPITAL[c]} breaks from the inside and JNIM walks in.`, { c, why: why.text, refs: why.refs, theory: 'collapse', big: true });
    } else if (r < p.afterBreakJihadist + p.afterBreakNobody) {
      fall(W, c, 'nogov', 'broke');
      log(W, 'no-government', W.B.capital[c], `The army in ${CNAME[c]} splits. Nobody governs from ${CAPITAL[c]}.`, { c, why: why.text, refs: why.refs, theory: 'collapse', big: true });
    } else if (r < p.afterBreakJihadist + p.afterBreakNobody + p.afterBreakDeal) {
      const nc = W.nat.countries[c];
      nc.deal = true; nc.deal_month = W.m; nc.rulers_changed = true; nc.new_ruler_month = W.m; W.stats.everDeal[c] = true;
      nc.ruler = 'Emergency government (' + monthLabel(W.startMonth, W.m) + ')';
      log(W, 'deal', W.B.capital[c], `The government in ${CAPITAL[c]} cracks and its successors sign with JNIM.`, { c, why: why.text, refs: why.refs, theory: 'collapse', big: true });
    } else {
      const nc = W.nat.countries[c];
      nc.rulers_changed = true; nc.ruler_original = false; nc.new_ruler_month = W.m; nc.coup_month = W.m;
      nc.ruler = 'Military rulers (' + monthLabel(W.startMonth, W.m) + ')';
      log(W, 'coup', W.B.capital[c], `The state in ${CNAME[c]} nearly breaks. Soldiers restore order under new rulers.`, { c, why: why.text, refs: why.refs, theory: 'collapse', big: true });
    }
  }
  function fall(W, c, status) {
    const nc = W.nat.countries[c];
    nc.status = status; nc.status_month = W.m; nc.deal = false; nc.capital_blockade = false; nc.alliance = false;
    nc.rulers_changed = true;
    nc.ruler = status === 'jihadist' ? 'JNIM governs (' + monthLabel(W.startMonth, W.m) + ')' : 'Nobody governs (' + monthLabel(W.startMonth, W.m) + ')';
    if (nc.russia) { nc.russia = false; W.bands = W.bands.filter((b) => !(b.side === 'RUSSIA' && b.c === c)); }
    W.stats.everFallen[c] = true;
    markBlockade(W, c, false);
    const cap = W.B.capital[c];
    if (status === 'jihadist') { W.S[cap] = 0.1; W.J[cap] = 0.85; W.I[cap] = 0.05; }
    else { W.S[cap] = 0.35; }
    // Army columns scatter.
    W.bands.forEach((b) => { if ((b.side === 'STATE' || b.side === 'RUSSIA') && b.c === c) b.str *= 0.4; });
    for (const i of W.B.byCountry[c]) W.gar[i] *= 0.5;
  }
  function restoreState(W, c) {
    const cap = W.B.capital[c];
    W.S[cap] = 0.9; W.J[cap] = 0.08; W.I[cap] = 0.02;
    for (const i of W.B.byCountry[c]) W.gar[i] = Math.max(W.gar[i], W.garBase[i] * 0.5);
  }

  // ------------------------------------------------------------------ map layer
  function insurgentStep(W) {
    const R = W.nat.region;
    refreshPresence(W);
    const mom = {};
    for (const c of CODES) mom[c] = momentum(W, c);
    const order = W.bands.filter((b) => b.side === 'JNIM' || b.side === 'IS');
    for (const b of order) {
      if (b.str <= 0) continue;
      b.prev = b.d;
      const here = b.d;
      const c = countryOf(W, here);
      const opts = [];
      const rival = b.side === 'JNIM' ? 'IS' : 'JNIM';
      const skill = W.skill[b.side];
      const share = b.side === 'JNIM' ? W.J : W.I;
      const cand = [here, ...W.B.nb[here]];
      for (const t of cand) {
        const tc = countryOf(W, t);
        if (W.nat.countries[tc].status === 'jihadist' && t === W.B.capital[tc]) continue;
        const peace = b.side === 'JNIM' && dealWithJnim(W, tc);
        const momT = mom[tc];
        const stateHere = stateForceIn(W, t);
        // Attack the garrison or column in t.
        if (!peace && stateHere > 20 && statusOk(W, tc)) {
          const friends = (skill >= 4 ? 0.6 : 0.25) * (bandsIn(W, t, b.side) - (t === here ? b.str : 0));
          const att = b.str * (1 + 0.15 * (skill - 3)) + Math.max(0, friends);
          const def = W.gar[t] * K.fort * (W.switches.bases === 'half' ? 1.45 : 1) * (1 + 0.35 * info(W, t)) + (stateHere - W.gar[t]);
          const pw = pWin(att, def, 0.35 - momT - (t === W.B.capital[tc] ? 2.5 : 0));
          opts.push({ a: 'attack', t, s: K.attack * (pw * (0.8 + W.B.value[t]) - (1 - pw) * 0.55) + (t === here ? 0 : -0.05), pw, att, def });
        }
        if (t === here) {
          opts.push({ a: 'recruit', t, s: 0.12 + 1.1 * W.G[t] * (1 - W.S[t]) + (b.str < 180 ? 0.35 : 0) + 0.25 * share[t] });
          opts.push({ a: 'govern', t, s: 0.1 + 0.45 * (1 - W.S[t]) * (0.5 + share[t]) + (b.supply < 0.4 ? 0.3 : 0) });
          opts.push({ a: 'rest', t, s: 0.05 + (b.morale < 0.45 ? 0.45 : 0) + (b.supply < 0.3 ? 0.3 : 0) });
        } else {
          const crowd = bandsIn(W, t, b.side) / 600;
          const danger = stateHere / Math.max(150, b.str * 2);
          opts.push({ a: 'move', t, s: 0.06 + 0.4 * (1 - W.S[t]) + 0.35 * W.G[t] + 0.25 * W.B.value[t] - 0.35 * Math.min(2, danger) - 0.25 * crowd + (W.nat.countries[tc].capital_blockade && W.B.onRing[t] && b.side === 'JNIM' ? 0.3 : 0) + momT * -0.5 });
        }
        if (b.side === 'JNIM' && skill >= 3 && W.B.D[t].roadKm > 30 && !peace && statusOk(W, tc)) {
          const onRing = W.B.onRing[t];
          const campaign = W.nat.countries[tc].capital_blockade;
          opts.push({ a: 'blockade', t, s: (campaign && onRing ? 0.65 : 0.08 * (skill - 2)) + 0.1 * W.B.value[t] - (W.block[t] ? 0.25 : 0) });
        }
        const rivalHere = bandsIn(W, t, rival);
        if (rivalHere > 0 && R.jihadists === 'war' && !R.is_broken) {
          const pw = pWin(b.str, rivalHere, 0);
          opts.push({ a: 'rival', t, s: 0.65 * pw * (0.6 + share[t]) - 0.15, pw, rivalHere });
        }
        // Punishing villages seen as siding with the state or militias.
        const punish = (b.side === 'IS' ? 0.18 : 0.04) + (W.mil[t] / 700) * (b.side === 'IS' ? 0.45 : 0.3) + (W.S[t] > 0.55 && b.side === 'IS' ? 0.1 : 0);
        opts.push({ a: 'punish', t, s: punish - 0.15 });
      }
      const o = softmaxPick(W, opts, 0.22);
      doInsurgent(W, b, o);
    }
  }

  function doInsurgent(W, b, o) {
    const rng = W.rng, t = o.t, c = countryOf(W, t), D = W.B.D;
    b.act = o.a;
    const share = b.side === 'JNIM' ? W.J : W.I;
    const name = D[t].name;
    const gname = b.side === 'JNIM' ? 'JNIM' : 'Islamic State';
    if (o.a === 'move') { b.d = t; flash(W, t, 'move', b.side, b.prev); return; }
    if (o.a === 'rest') { b.morale = Math.min(1, b.morale + 0.15); b.supply = Math.min(1, b.supply + 0.1); return; }
    if (o.a === 'govern') {
      const g = 0.03 * (0.5 + b.str / 400);
      shift(W, t, b.side, g);
      b.supply = Math.min(1, b.supply + 0.2 * (1 - W.S[t]) + (D[t].mines.length ? 0.1 : 0));
      return;
    }
    if (o.a === 'recruit') {
      const pool = Math.max(1, W.B.pop[t] * 0.004);
      const room = clamp(1 - W.pres[b.side][t] / pool, 0, 1) * clamp(1 - totalStrength(W, b.side) / K.cap[b.side], 0, 1);
      const gain = K.recruitAct * W.params.recruitScale * (25 + 160 * W.G[t] * (1 - W.S[t]) + 60 * share[t]) * (1 - momentum(W, c)) * room;
      const add = Math.max(0, Math.round(gain * rng.range(0.6, 1.3)));
      b.str += add;
      if (W.G[t] > 0.3 && W.lastAbuse[t] > 0 && W.m - W.lastAbuseM[t] <= 18 && add > 40) {
        log(W, 'recruit', t, `${gname} recruits about ${add} young men around ${name}.`, { why: [`Anger at the army is high here (${Math.round(W.G[t] * 100)} of 100)`, 'Abuse pushes people toward the insurgents'], refs: [W.lastAbuse[t]], theory: 'abuse' });
      }
      return;
    }
    if (o.a === 'blockade') {
      if (b.d !== t) { b.d = t; flash(W, t, 'move', b.side, b.prev); }
      if (!W.block[t]) {
        W.block[t] = 1;
        shift(W, t, 'JNIM', 0.02);
        if (W.B.onRing[t]) log(W, 'road-cut', t, `JNIM cuts the road through ${name}.`, { why: ['Blockades starve garrison towns and raise prices in the capital'], theory: 'blockade' });
      }
      b.supply = Math.min(1, b.supply + 0.15);
      flash(W, t, 'block', 'JNIM');
      return;
    }
    if (o.a === 'rival') {
      if (b.d !== t) b.d = t;
      const enemy = W.bands.filter((x) => x.d === t && x.side === (b.side === 'JNIM' ? 'IS' : 'JNIM'));
      if (!enemy.length) return;
      const win = rng.chance(o.pw);
      const tot = b.str + o.rivalHere;
      const deaths = Math.round(K.death * 1.4 * Math.sqrt(b.str * o.rivalHere) * rng.range(0.5, 1.6));
      addDeaths(W, t, deaths, Math.round(deaths * 0.25));
      if (win) {
        enemy.forEach((x) => { x.str *= rng.range(0.65, 0.85); x.morale -= 0.2; });
        b.str *= rng.range(0.88, 0.97); shift(W, t, b.side, 0.06);
      } else {
        b.str *= rng.range(0.7, 0.88); b.morale -= 0.25;
        enemy.forEach((x) => { x.str *= rng.range(0.85, 0.96); });
        shift(W, t, b.side === 'JNIM' ? 'IS' : 'JNIM', 0.05);
      }
      flash(W, t, 'clash', b.side);
      if (deaths >= 30 || tot > 900) log(W, 'rivals', t, `JNIM and the Islamic State fight near ${name}. ${win ? gname + ' wins' : gname + ' is pushed back'} (about ${deaths} killed).`, { why: ['The two groups are at war over territory and recruits', 'Civilians are punished for living on the wrong side'], theory: 'rivals' });
      return;
    }
    if (o.a === 'punish') {
      if (b.d !== t && rng.chance(0.5)) { b.d = t; }
      const base = b.side === 'IS' ? rng.range(6, 45) : rng.range(3, 20);
      const mult = (W.switches.militias === 'unchecked' ? 1.4 : 1) * (W.mil[t] > 200 ? 1.3 : 1);
      const civ = Math.round(base * mult * K.civDeath);
      const total = addDeaths(W, t, 0, civ);
      W.Gi[t] = Math.min(0.95, W.Gi[t] + 0.05 + civ / 400);
      W.S[t] = Math.max(0.02, W.S[t] - 0.01);
      W.mil[t] *= 0.92;
      shift(W, t, b.side, 0.015);
      flash(W, t, 'massacre', b.side);
      if (total >= 25) log(W, 'massacre', t, `${gname} fighters kill about ${total} villagers around ${name}.`, { why: [W.mil[t] > 150 ? 'The villages were accused of backing the militias' : 'Punishment for cooperating with the state', 'Fear silences people, but anger at the jihadists grows'], theory: 'insurgent-violence' });
      return;
    }
    if (o.a === 'attack') {
      if (b.d !== t) { b.d = t; }
      const win = rng.chance(o.pw);
      const deaths = Math.round(K.death * Math.sqrt(o.att * o.def) * rng.range(0.6, 1.8));
      const columns = W.bands.filter((x) => x.d === t && (x.side === 'STATE' || x.side === 'RUSSIA'));
      flash(W, t, 'attack', b.side, b.prev);
      if (win) {
        const garBefore = W.gar[t];
        const overrun = garBefore > 0 && rng.chance(clamp(0.18 + 0.5 * (o.pw - 0.5) + (W.switches.bases === 'half' ? -0.2 : 0), 0.05, 0.75));
        const civ = Math.round(deaths * rng.range(0.05, 0.3));
        const total = addDeaths(W, t, deaths, civ);
        columns.forEach((x) => { x.str *= rng.range(0.7, 0.9); });
        b.str *= rng.range(0.93, 1.0) * (1 + 0.04 * rng.next()); // victories bring recruits and weapons
        b.morale = Math.min(1, b.morale + 0.15);
        b.supply = Math.min(1, b.supply + 0.25);
        if (overrun) {
          W.gar[t] = 0;
          W.S[t] = Math.max(0.03, W.S[t] - (0.18 + 0.02 * W.params.baseCost));
          shift(W, t, b.side, 0);
          const disaster = garBefore >= K.disasterMin;
          if (disaster) {
            W.nat.countries[c].disaster_months.push(W.m);
            W.stats.lostBases[c]++;
          }
          log(W, disaster ? 'base-lost' : 'post-lost', t, `${gname} overruns the army ${disaster ? 'base' : 'post'} at ${D[t].town || name}${disaster ? ` (about ${total} killed)` : ''}.`, {
            why: [`${Math.round(o.att)} attackers against about ${Math.round(o.def)} defenders`, `Tips to the army here: ${Math.round(info(W, t) * 100)} of 100`, W.G[t] > 0.3 ? 'Locals are angry at the army and warned nobody' : 'The garrison was isolated'],
            refs: W.lastAbuse[t] > 0 && W.m - W.lastAbuseM[t] < 18 ? [W.lastAbuse[t]] : [], theory: 'bases', big: disaster,
          });
        } else {
          W.gar[t] *= rng.range(0.6, 0.85);
          W.S[t] = Math.max(0.03, W.S[t] - 0.03);
          if (total >= 40) log(W, 'attack', t, `${gname} attacks the army at ${D[t].town || name} (about ${total} killed). The garrison holds.`, { why: [`${Math.round(o.att)} attackers against about ${Math.round(o.def)} defenders`], theory: 'bases' });
        }
      } else {
        addDeaths(W, t, deaths * 0.8, 0);
        b.str *= rng.range(0.75, 0.92);
        b.morale = Math.max(0.05, b.morale - 0.25);
        W.gar[t] *= rng.range(0.88, 0.98);
      }
    }
  }

  function shift(W, d, side, amount) {
    // Move `amount` of control in district d toward side.
    if (amount <= 0) return;
    const take = (arr, a) => { const x = Math.min(arr[d], a); arr[d] -= x; return x; };
    let got = 0;
    if (side === 'JNIM') { got += take(W.S, amount * 0.7); got += take(W.I, amount * 0.3); W.J[d] += got; }
    else if (side === 'IS') { got += take(W.S, amount * 0.7); got += take(W.J, amount * 0.3); W.I[d] += got; }
    else { got += take(W.J, amount * (W.J[d] / Math.max(1e-6, W.J[d] + W.I[d]))); got += take(W.I, amount - got); W.S[d] += got; }
  }

  function stateStep(W) {
    const rng = W.rng;
    refreshPresence(W);
    for (const col of W.bands.filter((x) => x.side === 'STATE' || x.side === 'RUSSIA')) {
      const c = col.c;
      const nc = W.nat.countries[c];
      col.prev = col.d;
      if (!statusOk(W, c)) { col.act = 'idle'; continue; }
      // Rulers who fear a coup keep their best units at the palace.
      const coupFear = (nc.coup_month != null && W.m - nc.coup_month < 6) || (nc.failed_coup_month != null && W.m - nc.failed_coup_month < 6);
      if (coupFear && col.side === 'STATE' && rng.chance(0.45)) {
        col.d = W.B.capital[c]; col.act = 'guard'; flash(W, col.d, 'move', col.side, col.prev); continue;
      }
      if (col.str < 120) { col.act = 'refit'; col.d = W.B.capital[c]; continue; }
      const opts = [];
      const mom = momentum(W, c);
      for (const t of W.B.hops2[col.d]) {
        const hops = t === col.d ? 0 : W.B.nb[col.d].includes(t) ? 1 : 2;
        const ins = insurgentsIn(W, t);
        const inf = info(W, t);
        const air = W.nat.countries[c].russia || true ? 0.35 : 0;
        if (ins > 0) {
          const pw = pWin(col.str * (1 + air) * (1 + 0.6 * inf) + W.gar[t] * 0.3, ins, mom + 0.1);
          opts.push({ a: 'sweep', t, s: pw * Math.min(2, ins / 300) * (0.6 + W.B.value[t]) - (1 - pw) * 0.5 - 0.12 * hops, pw, ins });
        } else if (W.S[t] < 0.6) {
          opts.push({ a: 'clear', t, s: 0.25 * (1 - W.S[t]) * (0.5 + W.B.value[t]) - 0.12 * hops });
        }
        if (W.block[t]) opts.push({ a: 'escort', t, s: (nc.capital_blockade && W.B.onRing[t] ? 0.95 : 0.35) - 0.08 * hops });
        // Defend a threatened garrison.
        let threat = 0;
        for (const j of W.B.nb[t]) threat += insurgentsIn(W, j);
        threat += ins;
        if (W.gar[t] > 0 && threat > W.gar[t]) opts.push({ a: 'reinforce', t, s: 0.4 * Math.min(2, threat / (W.gar[t] + 100)) * (0.5 + W.B.value[t]) - 0.1 * hops });
      }
      opts.push({ a: 'hold', t: col.d, s: 0.05 });
      const o = softmaxPick(W, opts, 0.2);
      doState(W, col, o);
    }
    // Drone strikes.
    for (const c of CODES) {
      if (!statusOk(W, c)) continue;
      const nStrikes = c === 'ML' ? 3 : 2;
      const targets = W.bands.filter((b) => (b.side === 'JNIM' || b.side === 'IS') && countryOf(W, b.d) === c && !(b.side === 'JNIM' && dealWithJnim(W, c)));
      if (!targets.length) continue;
      for (let k = 0; k < nStrikes; k++) {
        const ws = targets.map((b) => info(W, b.d) * b.str);
        let tot = ws.reduce((a, x) => a + x, 0);
        if (tot <= 0) break;
        let r = rng.next() * tot, tgt = targets[0];
        for (let i = 0; i < targets.length; i++) { r -= ws[i]; if (r <= 0) { tgt = targets[i]; break; } }
        const inf = info(W, tgt.d);
        const care = W.switches.drones === 'careful' ? 0.5 : W.switches.drones === 'reckless' ? 1.8 : 1;
        if (rng.chance(0.3 + 0.5 * inf)) {
          const killed = Math.round(tgt.str * rng.range(0.02, 0.07));
          tgt.str -= killed; tgt.morale -= 0.08;
          addDeaths(W, tgt.d, killed, 0);
          flash(W, tgt.d, 'strike', 'STATE');
        } else if (rng.chance((1 - inf) * 0.22 * care)) {
          const civ = Math.round(rng.range(5, 35));
          addDeaths(W, tgt.d, 0, civ);
          W.Gp[tgt.d] += 0.12 * care;
          const id = log(W, 'strike-civilians', tgt.d, `A drone strike near ${W.B.D[tgt.d].name} hits the wrong target and kills about ${civ} civilians.`, { why: [`The army had few tips here (${Math.round(inf * 100)} of 100), so it struck on bad information`], theory: 'fog' });
          W.lastAbuse[tgt.d] = id; W.lastAbuseM[tgt.d] = W.m;
          flash(W, tgt.d, 'strike', 'STATE');
        }
      }
    }
  }

  function doState(W, col, o) {
    const rng = W.rng, t = o.t, c = col.c, D = W.B.D;
    col.act = o.a;
    if (col.d !== t) { col.d = t; flash(W, t, 'move', col.side, col.prev); }
    const nc = W.nat.countries[c];
    if (o.a === 'escort') {
      if (rng.chance(0.55)) W.block[t] = 0;
      if (nc.capital_blockade && W.B.onRing[t]) nc.blockade_effort++;
      return;
    }
    if (o.a === 'hold' || o.a === 'reinforce') { W.S[t] = Math.min(0.98, W.S[t] + 0.005); return; }
    // Sweep or clearing operation: this is where abuse happens.
    const isSweep = o.a === 'sweep';
    let deaths = 0;
    if (isSweep) {
      const enemies = W.bands.filter((x) => x.d === t && (x.side === 'JNIM' || x.side === 'IS'));
      const win = rng.chance(o.pw);
      deaths = Math.round(K.death * Math.sqrt(col.str * o.ins) * rng.range(0.6, 1.7));
      flash(W, t, 'sweep', col.side);
      if (win) {
        enemies.forEach((x) => { x.str *= rng.range(0.72, 0.9); x.morale -= 0.2; });
        col.str *= rng.range(0.93, 0.99);
        shift(W, t, 'STATE', 0.06);
        addDeaths(W, t, deaths, 0);
      } else {
        col.str *= rng.range(0.6, 0.85);
        col.morale = Math.max(0.1, col.morale - 0.2);
        enemies.forEach((x) => { x.str *= rng.range(0.85, 0.97); x.morale += 0.1; });
        addDeaths(W, t, deaths, 0);
        if (col.str < 150) {
          W.nat.countries[c].disaster_months.push(W.m);
          W.stats.lostBases[c]++;
          log(W, 'base-lost', t, `An army column is routed near ${D[t].name} (about ${deaths} killed).`, { why: [`${Math.round(o.ins)} insurgents waiting, tips to the army ${Math.round(info(W, t) * 100)} of 100`], theory: 'bases', big: true });
        }
      }
    } else {
      shift(W, t, 'STATE', 0.025);
      flash(W, t, 'sweep', col.side);
    }
    // Collective punishment: killings of civilians during operations.
    const pAbuse = abuseChance(W, c, col.side) * (1 - 0.5 * info(W, t)) * (isSweep ? 1 : 0.7);
    if (rng.chance(pAbuse)) {
      const scale = col.side === 'RUSSIA' ? rng.range(15, 90) : rng.range(6, 45);
      const tail = rng.chance(0.03) ? rng.range(3, 8) : 1; // rare mass killings (Moura, Karma)
      const civ = Math.round(scale * tail * K.civDeath);
      addDeaths(W, t, 0, civ);
      W.Gp[t] += 0.12 + civ / 250;
      for (const j of W.B.nb[t]) W.Gp[j] += 0.03 + civ / 1500;
      const who = col.side === 'RUSSIA' ? 'Russian and Malian soldiers' : `${CNAME[c]}'s soldiers`;
      const id = log(W, 'abuse', t, `${who} kill about ${civ} civilians in villages around ${D[t].name} during an operation.`, {
        why: ['The army treats villages in insurgent areas as enemies', 'Anger rises and tips dry up; recruitment follows months later'], theory: 'abuse', big: civ >= 100,
      });
      W.lastAbuse[t] = id; W.lastAbuseM[t] = W.m;
      flash(W, t, 'massacre', col.side);
    }
  }

  function garrisonStep(W) {
    const rng = W.rng;
    for (let i = 0; i < W.B.n; i++) {
      const c = countryOf(W, i);
      if (!statusOk(W, c)) { W.gar[i] *= 0.97; continue; }
      const target = W.garBase[i] * (0.4 + 0.6 * clamp(W.S[i] + 0.2, 0, 1));
      const connected = W.B.nb[i].some((j) => W.S[j] > 0.45) || W.B.D[i].capital;
      if (W.gar[i] < target && (connected || W.S[i] > 0.35)) W.gar[i] += (target - W.gar[i]) * 0.06;
      // Abandoning an isolated base.
      if (!W.B.D[i].capital && W.gar[i] > 0 && W.gar[i] < 90 && W.S[i] < 0.22 && !connected && rng.chance(0.08)) {
        W.gar[i] = 0;
        W.S[i] = Math.max(0.02, W.S[i] - 0.06);
        log(W, 'withdraw', i, `The army abandons its last post around ${W.B.D[i].town || W.B.D[i].name}.`, { why: ['The post was cut off and could not be supplied'], theory: 'bases' });
      }
    }
  }

  function civilStep(W) {
    const protectedBonus = W.switches.punish === 'none' ? 0.02 : 0.01;
    for (let i = 0; i < W.B.n; i++) {
      // Abuse turns into anger over a few months (the delayed cost).
      const move = W.Gp[i] / 3;
      W.Gp[i] -= move;
      W.G[i] = clamp(W.G[i] + move, 0, 0.95);
      W.G[i] *= 0.975;
      const z = zone(W, i);
      if (z <= 2 && W.gar[i] > 0 && W.m - W.lastAbuseM[i] > 6) W.G[i] = Math.max(0, W.G[i] - protectedBonus);
      W.Gi[i] *= 0.96;
      // Militias: armed civilians where the state is present but threatened.
      const c = countryOf(W, i);
      if (statusOk(W, c) && W.S[i] > 0.3 && W.S[i] < 0.9) W.mil[i] = Math.min(1500, W.mil[i] * 1.004 + 1);
      if (W.switches.militias === 'unchecked' && W.mil[i] > 200 && W.rng.chance(0.01)) {
        const civ = Math.round(W.rng.range(8, 40));
        addDeaths(W, i, 0, civ);
        W.Gp[i] += 0.1;
        const id = log(W, 'militia-abuse', i, `Militiamen kill about ${civ} herders around ${W.B.D[i].name} in a revenge raid.`, { why: ['Militias without discipline settle scores with communities they suspect'], theory: 'militias' });
        W.lastAbuse[i] = id; W.lastAbuseM[i] = W.m;
      }
    }
  }

  // Control follows the local balance of force. Each district starts in balance
  // (a bias fixed at the start absorbs what the data says but forces cannot show,
  // such as networks of informers or fear), so control moves only when forces
  // change: a base overrun, a band moving in or out, recruitment, a sweep.
  function presenceArrays(W) {
    const n = W.B.n;
    const sP = new Float64Array(n), iP = new Float64Array(n), jP = new Float64Array(n);
    for (const b of W.bands) {
      if (b.side === 'JNIM') jP[b.d] += b.str;
      else if (b.side === 'IS') iP[b.d] += b.str;
      else sP[b.d] += b.str;
    }
    const milEff = W.switches.militias === 'disciplined' ? 0.6 : W.switches.militias === 'unchecked' ? 0.35 : 0.45;
    for (let i = 0; i < n; i++) {
      const ok = statusOk(W, countryOf(W, i));
      sP[i] = ok ? W.gar[i] + sP[i] + W.mil[i] * milEff : 0;
    }
    return { sP, jP, iP };
  }
  function balanceZ(sp, ins) { return 0.9 * Math.log((sp + 80) / (ins + 80)); }
  function initControlBias(W) {
    const { sP, jP, iP } = presenceArrays(W);
    W.cbias = new Float64Array(W.B.n);
    for (let i = 0; i < W.B.n; i++) {
      const s = clamp(W.S[i], 0.01, 0.99);
      W.cbias[i] = Math.log(s / (1 - s)) - balanceZ(sP[i], jP[i] + iP[i]);
    }
    // Insurgent "reach": a band's influence spreads one district beyond where it stands.
  }
  // The run's own ground-war luck. The map is calibrated to the book's central slope;
  // this tide adds each run's departure from it (its drawn slope, the yearly luck,
  // Russians and partners coming or going), spread over contested districts.
  function tideStep(W) {
    const p = W.params;
    for (const c of CODES) {
      if (!statusOk(W, c)) continue;
      const nc = W.nat.countries[c], s0 = W.start0[c];
      const extra = (nc.russia ? p.russiaWorth : 0) - (s0.russia ? RULES.russiaWorth[0] : 0) +
        (nc.partner ? p.partnerWorth : 0) - (s0.partner ? RULES.partnerWorth[0] : 0);
      let pts = (p.slope[c] - RULES.slope[c][0]) + W.luck[c] + extra;
      const sh = natShare(W, c);
      if (pts < 0 && sh < 0.37) pts *= 0.6; // cities are easier to hold
      const tide = pts / 100 / 12;
      let wsum = 0;
      const ids = W.B.byCountry[c];
      for (const i of ids) wsum += (W.S[i] * (1 - W.S[i]) + 0.03) * W.B.area[i];
      if (wsum <= 0) continue;
      const k = tide * W.B.countryArea[c] / wsum;
      for (const i of ids) {
        if (i === W.B.capital[c]) continue;
        const d = k * (W.S[i] * (1 - W.S[i]) + 0.03);
        const s = clamp(W.S[i] + d, 0.01, 0.99);
        const real = s - W.S[i];
        const rest = W.J[i] + W.I[i];
        if (rest > 0) { W.J[i] -= real * W.J[i] / rest; W.I[i] -= real * W.I[i] / rest; }
        else if (real < 0) W.J[i] -= real;
        W.S[i] = s;
        W.cbias[i] += real / Math.max(0.05, s * (1 - s));
      }
    }
  }

  function controlStep(W) {
    const n = W.B.n, R = W.nat.region;
    const { sP, jP, iP } = presenceArrays(W);
    const reachJ = new Float64Array(n), reachI = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let rj = jP[i], ri = iP[i];
      for (const k of W.B.nb[i]) { rj += 0.25 * jP[k]; ri += 0.25 * iP[k]; }
      reachJ[i] = rj; reachI[i] = ri;
    }
    const nS = new Float64Array(n), nJ = new Float64Array(n), nI = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const c = countryOf(W, i);
      const ins = reachJ[i] + reachI[i];
      const target = sig(balanceZ(sP[i], ins) + W.cbias[i]);
      const rate = K.control * (dealWithJnim(W, c) ? 0.3 : 1);
      let s = W.S[i] + rate * (target - W.S[i]);
      if (W.block[i]) s -= 0.004;
      // Diffusion from neighbours.
      const nb = W.B.nb[i];
      let avg = 0;
      for (const k of nb) avg += W.S[k];
      if (nb.length) s += 0.01 * (avg / nb.length - W.S[i]);
      s = clamp(s, 0.005, 0.995);
      // Split the rest between JNIM and IS by their local reach (and what they held).
      const restOld = W.J[i] + W.I[i];
      const jw = reachJ[i] + 150 * W.J[i], iw = reachI[i] + 150 * W.I[i];
      const jshare = jw + iw > 0 ? jw / (jw + iw) : (restOld > 0 ? W.J[i] / restOld : 0.7);
      const prevJ = restOld > 0 ? W.J[i] / restOld : jshare;
      const js = prevJ + 0.15 * (jshare - prevJ);
      nS[i] = s; nJ[i] = (1 - s) * js; nI[i] = (1 - s) * (1 - js);
    }
    for (let i = 0; i < n; i++) {
      let s = nS[i], j = nJ[i], ii = nI[i];
      const c = countryOf(W, i), nc = W.nat.countries[c];
      if (i === W.B.capital[c]) {
        if (nc.status === 'ok') s = Math.max(s, 0.88 * (j + ii + s));
        else if (nc.status === 'jihadist') { s = 0.08; j = 0.88; ii = 0.04; }
        else s = Math.min(s, 0.35);
      }
      if (nc.status === 'jihadist') s *= 0.93;
      if (R.is_broken) { j += ii * 0.03; ii *= 0.97; }
      if (W.B.isKidal[i]) {
        const tot0 = s + j + ii;
        if (R.kidal === 'out') s = Math.min(s, 0.12 * tot0);
        else if (R.kidal === 'bamako' && i === W.B.kidalMain) s = Math.max(s, 0.55 * tot0);
        else if (R.kidal === 'self') s = Math.max(Math.min(s, 0.5 * tot0), 0.35 * tot0);
      }
      const tot = s + j + ii;
      W.S[i] = s / tot; W.J[i] = j / tot; W.I[i] = ii / tot;
    }
  }

  function upkeep(W) {
    const rng = W.rng;
    const keep = [];
    refreshPresence(W);
    const totals = { JNIM: totalStrength(W, 'JNIM'), IS: totalStrength(W, 'IS') };
    const mom = {};
    for (const c of CODES) mom[c] = momentum(W, c);
    for (const b of W.bands) {
      if (b.side === 'JNIM' || b.side === 'IS') {
        const t = b.d;
        const c = countryOf(W, t);
        // Natural growth where people are angry and the group governs; attrition everywhere.
        // Recruits come from the local population (a district saturates) and the group's
        // overall pull, which levels off as it nears the most the region can feed (K.cap).
        const pool = Math.max(1, W.B.pop[t] * 0.004);
        const local = clamp(1 - W.pres[b.side][t] / pool, 0, 1);
        const overall = clamp(1 - totals[b.side] / K.cap[b.side], 0, 1);
        const g = K.recruit * W.params.recruitScale * (0.15 + W.G[t] + 0.6 * (b.side === 'JNIM' ? W.J[t] : W.I[t])) * (1 - 0.9 * mom[c]) * local * overall;
        b.str *= 1 + g - K.attrition - (b.supply < 0.2 ? 0.02 : 0);
        if (W.nat.region.is_broken && b.side === 'IS') b.str = Math.min(b.str, 90);
        b.supply = Math.max(0, b.supply - 0.06 + (b.side === 'JNIM' ? W.J[t] : W.I[t]) * 0.08);
        b.morale = clamp(b.morale + 0.03, 0.05, 1);
        if (b.str > 2.3 * (b.side === 'JNIM' ? 300 : 250)) {
          const half = b.str / 2;
          b.str = half;
          const nb = W.B.nb[t];
          const to = nb.length ? nb[rng.int(nb.length)] : t;
          const nbnd = addBand(W, b.side, to, half, countryOf(W, to));
          nbnd.prev = t;
          keep.push(nbnd);
        }
        if (b.str >= 40) keep.push(b);
        else {
          // Survivors join the nearest friendly band.
          const f = W.bands.find((x) => x !== b && x.side === b.side && (x.d === t || W.B.nb[t].includes(x.d)) && x.str >= 40);
          if (f) f.str += b.str;
        }
      } else {
        const cfg = W.countriesCfg[b.c] || {};
        const target = b.side === 'RUSSIA' ? cfg.russian_column_size || 600 : cfg.column_size || 500;
        if (statusOk(W, b.c)) b.str += (target - b.str) * (b.d === W.B.capital[b.c] ? 0.25 : 0.05);
        b.morale = clamp(b.morale + 0.05, 0.1, 1);
        keep.push(b);
      }
    }
    // dedupe (split bands were pushed directly)
    W.bands = [...new Set(keep)];
    // Skill ladder (Worsnop): grows with size, falls after splits and losses.
    for (const side of ['JNIM', 'IS']) {
      const tot = totalStrength(W, side);
      const need = [0, 0, 400, 1200, 3500, 9000][Math.min(5, W.skill[side] + 1)] || 1e9;
      const floor = [0, 0, 200, 700, 2200, 6000][W.skill[side]] || 0;
      if (W.skill[side] < 5 && tot > need && rng.chance(0.04)) {
        W.skill[side]++;
        log(W, 'skill', -1, `${side === 'JNIM' ? 'JNIM' : 'The Islamic State'} climbs to skill level ${W.skill[side]} of 5.`, { why: [`About ${Math.round(tot)} fighters`, ['', '', 'small raids', 'coordinated attacks on outposts', 'offensives on several towns at once and blockades', 'large battles and attacks on cities'][W.skill[side]]], theory: 'ladder' });
      } else if (W.skill[side] > 1 && tot < floor && rng.chance(0.05)) {
        W.skill[side]--;
        log(W, 'skill', -1, `${side === 'JNIM' ? 'JNIM' : 'The Islamic State'} drops to skill level ${W.skill[side]} of 5.`, { why: [`Only about ${Math.round(tot)} fighters left`], theory: 'ladder' });
      }
    }
    // Spread: new cells appear next to districts where a group is active (UCDP: a quiet
    // district next to an active one turns active in about 9% of months per active
    // neighbour). Locals do the recruiting, so the parent band does not shrink.
    for (const side of ['JNIM', 'IS']) {
      if (side === 'IS' && W.nat.region.is_broken) continue;
      const room = clamp(1 - totals[side] / K.cap[side], 0, 1);
      if (room <= 0) continue;
      const here = W.pres[side];
      for (let d = 0; d < W.B.n; d++) {
        if (here[d] > 0) continue;
        let k = 0;
        for (const j of W.B.nb[d]) if (here[j] >= 100) k++;
        if (!k) continue;
        const c = countryOf(W, d);
        if (side === 'JNIM' && dealWithJnim(W, c)) continue;
        const pr = K.spread * k * (0.3 + W.G[d] + (1 - W.S[d])) * (W.skill[side] >= 3 ? 1 : 0.5) * room * (1 - 0.8 * mom[c]);
        if (rng.chance(pr)) {
          const nb = addBand(W, side, d, 50 + 60 * rng.next(), c);
          nb.prev = W.B.nb[d].find((j) => here[j] >= 100);
          here[d] += nb.str;
        }
      }
    }
    // Groups that held their ground can spawn new bands where they are strongest.
    if (W.m % 6 === 0) {
      for (const side of ['JNIM', 'IS']) {
        if (side === 'IS' && W.nat.region.is_broken) continue;
        const arr = side === 'JNIM' ? W.J : W.I;
        let best = -1, bv = 0;
        for (let i = 0; i < W.B.n; i++) if (arr[i] > bv && W.G[i] + arr[i] > 0.6) { bv = arr[i]; best = i; }
        if (best >= 0 && rng.chance(0.5)) addBand(W, side, best, 120 + 120 * rng.next());
      }
    }
  }

  function recordShares(W) {
    for (const c of CODES) W.stats.share[c].push(natShare(W, c));
  }

  function step(W) {
    if (W.m >= W.months) return false;
    W.flashes = [];
    W.active.fill(0);
    refreshPresence(W);
    nationalStep(W);
    insurgentStep(W);
    stateStep(W);
    garrisonStep(W);
    civilStep(W);
    controlStep(W);
    tideStep(W);
    upkeep(W);
    for (let i = 0; i < W.B.n; i++) W.heat[i] *= 0.85;
    let act = 0;
    for (let i = 0; i < W.B.n; i++) act += W.active[i];
    W.stats.active.push(act);
    W.m++;
    recordShares(W);
    return true;
  }

  // ------------------------------------------------------------------ endings
  function fates(W) {
    const out = {};
    for (const c of CODES) {
      const nc = W.nat.countries[c];
      const sh = natShare(W, c);
      let f;
      if (nc.status === 'nogov') f = 7;
      else if (nc.status === 'jihadist') f = 6;
      else if (nc.deal) f = 5;
      else if (sh >= 0.85 && (c !== 'ML' || W.nat.region.kidal !== 'out')) f = 1;
      else if (sh < 0.25) f = 4;
      else if (nc.rulers_changed) f = 3;
      else f = 2;
      out[c] = f;
    }
    return out;
  }
  function endingNumber(f) { return (f.ML - 1) * 49 + (f.BF - 1) * 7 + f.NE; }
  function sideSettings(W) {
    const R = W.nat.region;
    const out = CODES.filter((c) => !W.nat.countries[c].alliance).length;
    const alliance = out === 0 ? 0 : out === 1 ? 1 : 2;
    const russia = CODES.some((c) => W.nat.countries[c].russia) ? 0 : 1;
    const kidal = R.kidal === 'bamako' ? 0 : R.kidal === 'out' ? 1 : 2;
    const jih = R.is_broken || R.jnim_broken ? 2 : R.jihadists === 'truce' ? 1 : 0;
    const coast = R.coast_max >= 1000 ? 1 : 0;
    return { alliance, russia, kidal, jihadists: jih, coast, number: alliance * 36 + russia * 18 + kidal * 6 + jih * 2 + coast + 1 };
  }
  function summary(W) {
    const f = fates(W);
    const deaths = {};
    let total = 0;
    for (const c of CODES) { deaths[c] = W.stats.deaths[c].reduce((a, x) => a + x, 0); total += deaths[c]; }
    return {
      fates: f, ending: endingNumber(f), side: sideSettings(W), deaths, totalDeaths: total,
      share: Object.fromEntries(CODES.map((c) => [c, natShare(W, c)])),
      lostBases: Object.assign({}, W.stats.lostBases), coups: Object.assign({}, W.stats.coups),
      everFallen: Object.assign({}, W.stats.everFallen), everDeal: Object.assign({}, W.stats.everDeal),
      everBlockade: Object.assign({}, W.stats.everBlockade),
      yearly: { deaths: W.stats.deaths, events: W.stats.events, mopti: W.stats.mopti },
      jnim: totalStrength(W, 'JNIM'), is: totalStrength(W, 'IS'),
      activeMean: W.stats.active.reduce((a, x) => a + x, 0) / Math.max(1, W.stats.active.length),
      activeFirstYear: W.stats.active.slice(0, 12).reduce((a, x) => a + x, 0) / Math.max(1, Math.min(12, W.stats.active.length)),
    };
  }

  function run(board, start, opts) {
    const W = create(board, start, opts);
    while (step(W)) { /* month by month */ }
    return summary(W);
  }

  // Continue many wars from the current state of W, with fresh luck each time.
  function serialize(W) {
    const o = {};
    for (const [k, v] of Object.entries(W)) {
      if (k === 'B' || k === 'rng' || k === 'pres') continue;
      o[k] = v instanceof Float64Array || v instanceof Uint8Array || v instanceof Int32Array ? { __t: v.constructor.name, a: Array.from(v) } : v;
    }
    o.rngState = W.rng.s.slice();
    return JSON.parse(JSON.stringify(o));
  }
  function deserialize(board, o) {
    const B = board.n ? board : prepareBoard(board);
    const W = { B };
    for (const [k, v] of Object.entries(o)) {
      if (v && v.__t) W[k] = new ({ Float64Array, Uint8Array, Int32Array }[v.__t])(v.a);
      else W[k] = v;
    }
    W.rng = makeRng(o.rngState);
    return W;
  }
  function clone(W) { return deserialize(W.B, serialize(W)); }
  function reseed(W, seed) {
    W.rng = makeRng(hashSeed(seed));
  }
  // A light copy for rewinding the map.
  function frame(W) {
    return {
      m: W.m, S: Array.from(W.S, (x) => Math.round(x * 1000) / 1000), J: Array.from(W.J, (x) => Math.round(x * 1000) / 1000),
      I: Array.from(W.I, (x) => Math.round(x * 1000) / 1000), G: Array.from(W.G, (x) => Math.round(x * 100) / 100),
      block: Array.from(W.block), gar: Array.from(W.gar, Math.round), heat: Array.from(W.heat, Math.round),
      bands: W.bands.map((b) => ({ id: b.id, side: b.side, d: b.d, prev: b.prev, str: Math.round(b.str), act: b.act })),
      flashes: W.flashes.slice(), nat: JSON.parse(JSON.stringify(W.nat)), skill: Object.assign({}, W.skill),
      share: Object.fromEntries(CODES.map((c) => [c, natShare(W, c)])), logEnd: W.log.length,
      deaths: Object.fromEntries(CODES.map((c) => [c, W.stats.deaths[c].reduce((a, x) => a + x, 0)])),
      fates: fates(W),
    };
  }

  return {
    CODES, CNAME, CAPITAL, FATES, RULES, K, SWITCHES, defaultSwitches,
    prepareBoard, create, step, run, summary, fates, endingNumber, sideSettings, serialize, deserialize, clone, reseed,
    frame, monthLabel, monthKey, natShare, info, zone, hashSeed,
  };
});
