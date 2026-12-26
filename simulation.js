/* Simulation tab: a simulated war in Mali, Burkina Faso and Niger to the end of 2031.
 * Loads its data and engine the first time the tab is opened. Reads SICA's data only
 * through the starting picture built by scripts/build_simulation.py; never writes it. */
(() => {
  'use strict';
  const root = () => document.querySelector('#simulationRoot');
  const esc = (s) => String(s ?? '').replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
  const pct = (x, d = 0) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
  const fmt = (v) => (v == null ? '—' : Math.round(v).toLocaleString('en-US'));
  const DATA = './data/simulation/';
  const V = '1.0.0';
  const COL = { state: [231, 173, 83], JNIM: [239, 98, 98], IS: [180, 124, 255], RUSSIA: [72, 213, 162] };
  const SIDE_NAME = { JNIM: 'JNIM', IS: 'Islamic State', STATE: 'Army column', RUSSIA: 'Russian unit' };
  // The endings book's odds for each fate (share of 2,000,000 runs, p. 3).
  const BOOK = { ML: [1.9, 28, 27, 19, 11, 9.5, 3.2], BF: [1.8, 28, 28, 25, 6.9, 7.7, 2.5], NE: [12, 35, 37, 8.6, 3.3, 2.2, 0.9] };
  const BOOK_HEADLINE = { capitalFallen: 0.22, dealInForce: 0.19, wonBack: 0.15, allStuck: 0.51 };
  const THEORY = {
    abuse: 'Collective punishment pushes people toward the insurgents and dries up tips, with the cost arriving months later (Crisis Group; Thurston; Kalyvas). Zhukov adds that repression crushes a rebellion only at the extreme.',
    bases: 'A lost base costs ground and feeds the next coup (endings book: about one a year in Mali and Burkina Faso, 0.7 in Niger).',
    coup: 'Coups follow military disasters, and rulers who fear them keep their best units at the palace, which weakens the front (Powell and Thyne coup data; Byman; David).',
    blockade: 'JNIM blockades starve garrison towns and raise prices in the capital. In this model a capital blockade needs JNIM fighters near the roads and skill level 4, which fixes the endings book\'s 2017 error.',
    talks: 'New rulers are likelier to sign, a deal next door makes one likelier, and deals often break (endings book; Crisis Group; Pezard and Shurkin).',
    collapse: 'Capitals fall more often from the inside than by assault (CSIS; endings book: two to three times as often).',
    outsiders: 'Russian forces and new partners can help or hurt; the sources disagree, so each run draws its own value.',
    rivals: 'JNIM and the Islamic State have fought since 2020. Their war helps the governments and kills civilians on the wrong side (ACLED).',
    north: 'Kidal has changed hands again and again since 2012 (Boussel).',
    fog: 'Each side acts on what it believes. With few tips, strikes hit the wrong people.',
    ladder: 'Armed groups climb a skill ladder from raids to large battles, and a truce holds only if leaders can stop their fighters (Worsnop).',
    militias: 'Militias bring warnings and patrols, but undisciplined ones take revenge on whole communities (Nsaibia; Harsch).',
    'insurgent-violence': 'Violence against villages that side with the state or militias silences people but builds anger at the jihadists (Kalyvas).',
  };
  const FATE_SHORT = ['Won back', 'Stuck, same rulers', 'Stuck, new rulers', 'Shrunken state', 'Deal in force', 'Jihadist rule', 'No government'];
  const FATE_COLOR = ['#2f9e5b', '#8a9aa8', '#5f7486', '#b7791f', '#3b82c4', '#c0392b', '#5b2a86'];
  const ui = {
    loaded: false, loading: false, board: null, B: null, endings: null, start: null, starts: {}, startKey: null, index: null, backtest: null, history: null,
    seed: null, switches: null, W: null, frames: [], logAll: [], month: 0, playing: false, speed: 1, timer: null,
    worker: null, jobs: {}, nextJob: 1, odds: null, oddsWeek: null, likely: {}, selected: null, highlight: null, proj: null,
  };

  // ------------------------------------------------------------------ loading
  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error(`could not load ${src}`));
      document.head.appendChild(s);
    });
  }
  async function getJSON(path) {
    const r = await fetch(`${DATA}${path}?v=${Date.now() >> 16}`, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json();
  }
  async function load() {
    if (ui.loaded || ui.loading) return;
    ui.loading = true;
    root().innerHTML = '<section class="panel sim-loading">Loading the simulation…</section>';
    try {
      if (!window.SahelSim) await loadScript(`./simulation-engine.js?v=${V}`);
      const [board, endings, latest, index, backtest, history] = await Promise.all([
        getJSON('board.json'), getJSON('endings.json'), getJSON('start-latest.json'),
        getJSON('snapshots/index.json').catch(() => ({ snapshots: [] })), getJSON('backtest.json').catch(() => null),
        getJSON('history.json').catch(() => null)]);
      ui.board = board; ui.B = SahelSim.prepareBoard(board); ui.endings = endings; ui.index = index; ui.backtest = backtest; ui.history = history;
      ui.starts.latest = latest;
      const params = readHash();
      ui.startKey = 'latest';
      if (params.start && params.start !== latest.id) {
        const snap = (index.snapshots || []).find((s) => s.id === params.start);
        if (snap) {
          try { ui.starts[snap.id] = await getJSON(`snapshots/${snap.file}`); ui.startKey = snap.id; } catch (e) { /* fall back to latest */ }
        }
      }
      ui.start = ui.starts[ui.startKey];
      ui.seed = params.seed || newSeed();
      ui.switches = Object.assign(SahelSim.defaultSwitches(), params.switches || {});
      startWorker();
      ui.loaded = true;
      render();
      newWar(ui.seed, false);
      runOdds();
    } catch (err) {
      root().innerHTML = `<section class="panel sim-loading">The simulation could not load: ${esc(err.message)}</section>`;
    } finally {
      ui.loading = false;
    }
  }
  function newSeed() { return Math.random().toString(36).slice(2, 8); }

  // ------------------------------------------------------------------ links
  function readHash() {
    const h = location.hash.replace(/^#/, '');
    if (!h.startsWith('simulation')) return {};
    const q = new URLSearchParams(h.split('?')[1] || '');
    const switches = {};
    (q.get('sw') || '').split(',').filter(Boolean).forEach((kv) => { const [k, v] = kv.split(':'); if (k && v) switches[k] = v; });
    return { seed: q.get('seed'), start: q.get('start'), switches };
  }
  function shareLink() {
    const sw = Object.entries(ui.switches).filter(([, v]) => v !== 'default').map(([k, v]) => `${k}:${v}`).join(',');
    const q = new URLSearchParams({ seed: ui.seed, start: ui.start.id });
    if (sw) q.set('sw', sw);
    return `${location.origin}${location.pathname}#simulation?${q.toString()}`;
  }
  function writeHash() {
    const url = shareLink();
    try { window.history.replaceState(null, '', url.slice(url.indexOf('#'))); } catch (e) { /* file:// or sandboxed */ }
  }

  // ------------------------------------------------------------------ worker
  function startWorker() {
    try {
      ui.worker = new Worker(`./simulation-worker.js?v=${V}`);
      ui.worker.onmessage = (ev) => {
        const m = ev.data, job = ui.jobs[m.id];
        if (!job) return;
        if (m.type === 'progress') job.progress && job.progress(m.result, m.done, m.total);
        if (m.type === 'done') { delete ui.jobs[m.id]; job.done(m.result); }
        if (m.type === 'error') { delete ui.jobs[m.id]; console.warn('simulation worker', m.error); job.fail && job.fail(m.error); }
      };
      ui.worker.postMessage({ type: 'init', board: ui.board });
      for (const [k, s] of Object.entries(ui.starts)) ui.worker.postMessage({ type: 'start', key: k, start: s });
    } catch (e) {
      ui.worker = null;
    }
  }
  function job(msg, done, progress) {
    if (!ui.worker) return;
    const id = ui.nextJob++;
    ui.jobs[id] = { done, progress };
    ui.worker.postMessage(Object.assign({ id }, msg));
  }
  function runOdds() {
    const box = document.querySelector('#simOdds');
    if (box) box.innerHTML = '<p class="sim-muted">Running wars in your browser…</p>';
    const key = ui.startKey;
    job({ type: 'odds', key, runs: 400, switches: ui.switches, seedPrefix: 'odds' }, (r) => { ui.odds = r; renderOdds(); }, (r, d, t) => { ui.odds = Object.assign(r, { partial: `${d} of ${t}` }); renderOdds(); });
    // A week-old starting picture, to show how the odds moved with the news.
    const latestT = Date.parse(ui.start.built_at || '');
    const older = (ui.index.snapshots || []).filter((s) => s.built_at && latestT - Date.parse(s.built_at) >= 6.5 * 864e5).pop();
    if (older && ui.startKey === 'latest') {
      getJSON(`snapshots/${older.file}`).then((s) => {
        ui.starts.week = s;
        ui.worker && ui.worker.postMessage({ type: 'start', key: 'week', start: s });
        job({ type: 'odds', key: 'week', runs: 400, switches: SahelSim.defaultSwitches(), seedPrefix: 'odds' }, (r) => { ui.oddsWeek = Object.assign(r, { built_at: s.built_at }); renderOdds(); });
      }).catch(() => {});
    }
  }

  // ------------------------------------------------------------------ the war being watched
  function newWar(seed, keepMonth) {
    ui.seed = seed || newSeed();
    const W = SahelSim.create(ui.B, ui.start, { seed: ui.seed, switches: ui.switches });
    ui.frames = [SahelSim.frame(W)];
    while (SahelSim.step(W)) ui.frames.push(SahelSim.frame(W));
    ui.W = W;
    ui.logAll = W.log;
    ui.likely = {};
    ui.month = keepMonth ? Math.min(ui.month, ui.frames.length - 1) : 0;
    writeHash();
    const s = document.querySelector('#simSeed');
    if (s) s.textContent = ui.seed;
    drawFrame();
  }

  function play() {
    if (ui.playing) return stop();
    if (ui.month >= ui.frames.length - 1) ui.month = 0;
    ui.playing = true;
    const btn = document.querySelector('#simPlay');
    if (btn) btn.textContent = '❚❚ Pause';
    const tick = () => {
      if (!ui.playing) return;
      if (ui.month >= ui.frames.length - 1) { stop(); return; }
      ui.month++;
      drawFrame();
      ui.timer = setTimeout(tick, 900 / ui.speed);
    };
    ui.timer = setTimeout(tick, 300);
  }
  function stop() {
    ui.playing = false;
    clearTimeout(ui.timer);
    const btn = document.querySelector('#simPlay');
    if (btn) btn.textContent = '▶ Play';
    requestLikely();
  }

  // ------------------------------------------------------------------ layout
  function render() {
    const s = ui.start;
    const built = s.built_at ? new Date(s.built_at) : null;
    const builtTxt = built ? built.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : s.as_of;
    const sw = Object.entries(SahelSim.SWITCHES).map(([k, def]) => `<label class="sim-switch"><span>${esc(def.label)}</span><select data-switch="${k}">${Object.entries(def.options).map(([v, l]) => `<option value="${v}"${ui.switches[k] === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`).join('');
    root().innerHTML = `
      <section class="panel sim-banner">
        <div class="sim-banner-flag">SIMULATED, NOT REAL EVENTS</div>
        <div class="panelhead"><div><span class="eyebrow">Simulation · Mali, Burkina Faso and Niger to December ${+s.start_month.slice(0, 4) + 4}</span><h2>How the war could go from here</h2></div><span class="methodpill" title="Starting picture id ${esc(s.id)}">Start: ${esc(builtTxt)}</span></div>
        <p class="sim-lead">Groups move month by month on a map of about 140 districts and every run ends on one of the 343 numbered endings in <em>Every Way the Sahel War Can End</em>. The start moves with each SICA collection. The war you see is one plausible war, not a forecast of where any group will be.</p>
        <div id="simStartNote" class="sim-muted"></div>
      </section>
      <section class="panel sim-controls">
        <button id="simPlay" class="primary" type="button">▶ Play</button>
        <button id="simBack" type="button" title="One month back">◀ Month</button>
        <button id="simFwd" type="button" title="One month forward">Month ▶</button>
        <label class="sim-speed">Speed <select id="simSpeed"><option value="0.5">Slow</option><option value="1" selected>Normal</option><option value="2">Fast</option><option value="4">Very fast</option></select></label>
        <input id="simSlider" type="range" min="0" max="${ui.frames.length ? ui.frames.length - 1 : 60}" value="0" aria-label="Month" />
        <strong id="simMonth" class="sim-month">—</strong>
        <button id="simNew" type="button">New war</button>
        <span class="sim-seed">War code <code id="simSeed">${esc(ui.seed)}</code></span>
        <button id="simCopy" type="button" title="Copy a link that replays this exact war">Copy link</button>
      </section>
      <div class="sim-grid">
        <section class="panel sim-map-panel">
          <div class="sim-map" id="simMap"></div>
          <div class="sim-legend">
            <span><i class="sim-sw" style="background:rgb(${COL.state})"></i>State control</span>
            <span><i class="sim-sw" style="background:rgb(${COL.JNIM})"></i>JNIM</span>
            <span><i class="sim-sw" style="background:rgb(${COL.IS})"></i>Islamic State</span>
            <span><i class="sim-dot jnim"></i>JNIM band</span><span><i class="sim-dot is"></i>IS band</span>
            <span><i class="sim-dot state"></i>Army column</span><span><i class="sim-dot russia"></i>Russian unit</span>
            <span><i class="sim-road"></i>Road cut</span>
          </div>
          <div id="simDistrict" class="sim-district sim-muted">Click a district to see who holds it and why.</div>
        </section>
        <aside class="sim-side">
          <section class="panel"><span class="eyebrow">THE THREE STATES</span><div id="simNations"></div></section>
          <section class="panel"><span class="eyebrow">ENDINGS STILL LIKELY</span><div id="simLikely" class="sim-muted">Pause the war to see which endings are still likely from this month.</div></section>
        </aside>
      </div>
      <section class="panel" id="simEndingPanel"><span class="eyebrow">HOW THIS WAR ENDS</span><div id="simEnding"></div></section>
      <section class="panel"><div class="panelhead"><div><span class="eyebrow">WHAT HAPPENED AND WHY</span><h2>War log</h2></div><label class="sim-filter"><input type="checkbox" id="simBigOnly" /> Big events only</label></div><div id="simLog" class="sim-log"></div></section>
      <section class="panel"><div class="panelhead"><div><span class="eyebrow">WHAT IF</span><h2>Change one thing and replay the same war</h2></div></div>
        <div class="sim-switches">${sw}</div>
        <p class="sim-muted">The war code stays the same, so any difference comes from the change. The odds below rerun 400 wars with your settings.</p>
        <div class="sim-switch-buttons"><button id="simApply" class="primary" type="button">Replay with these settings</button><button id="simReset" type="button">Back to the war as it stands</button></div>
      </section>
      <section class="panel"><div class="panelhead"><div><span class="eyebrow">ODDS FROM THIS START</span><h2>400 wars run in your browser</h2></div></div><div id="simOdds"></div></section>
      <section class="panel"><span class="eyebrow">WHAT MOVED THE START</span><h2>News that changed the starting map</h2><div id="simChanges"></div></section>
      <section class="panel"><span class="eyebrow">TESTED ON THE PAST</span><h2>Started in 2017 and 2022, compared with what happened</h2><div id="simPast"></div></section>
      <details class="panel sim-method"><summary>How it works, what is estimated, sources</summary><div id="simMethod"></div></details>`;
    bind();
    buildMap();
    renderStartNote();
    renderChanges();
    renderPast();
    renderMethod();
  }

  function bind() {
    const q = (s) => document.querySelector(s);
    q('#simPlay').onclick = play;
    q('#simBack').onclick = () => { stop(); ui.month = Math.max(0, ui.month - 1); drawFrame(); requestLikely(); };
    q('#simFwd').onclick = () => { stop(); ui.month = Math.min(ui.frames.length - 1, ui.month + 1); drawFrame(); requestLikely(); };
    q('#simSpeed').onchange = (e) => { ui.speed = +e.target.value; };
    q('#simSlider').oninput = (e) => { stop(); ui.month = +e.target.value; drawFrame(); };
    q('#simSlider').onchange = () => requestLikely();
    q('#simNew').onclick = () => { stop(); newWar(newSeed(), false); };
    q('#simCopy').onclick = async () => {
      const link = shareLink();
      try { await navigator.clipboard.writeText(link); q('#simCopy').textContent = 'Copied'; } catch (e) { prompt('Copy this link', link); }
      setTimeout(() => { q('#simCopy').textContent = 'Copy link'; }, 1500);
    };
    q('#simBigOnly').onchange = renderLog;
    q('#simApply').onclick = () => {
      document.querySelectorAll('[data-switch]').forEach((el) => { ui.switches[el.dataset.switch] = el.value; });
      stop(); newWar(ui.seed, true); runOdds();
    };
    q('#simReset').onclick = () => {
      ui.switches = SahelSim.defaultSwitches();
      document.querySelectorAll('[data-switch]').forEach((el) => { el.value = 'default'; });
      stop(); newWar(ui.seed, true); runOdds();
    };
  }

  // ------------------------------------------------------------------ map
  function buildMap() {
    const b = ui.board;
    const [x0, y0, x1, y1] = b.bbox;
    const k = Math.cos((15 * Math.PI) / 180);
    const W = 1000, scale = W / ((x1 - x0) * k), H = Math.round((y1 - y0) * scale);
    const P = (x, y) => [((x - x0) * k * scale).toFixed(1), ((y1 - y) * scale).toFixed(1)];
    ui.proj = P;
    const path = (polys) => polys.map((poly) => 'M' + poly.map((p) => P(p[0], p[1]).join(',')).join('L') + 'Z').join('');
    let g = '';
    for (const polys of Object.values(b.context)) g += `<path class="sim-context" d="${path(polys)}"/>`;
    b.districts.forEach((d) => { g += `<path class="sim-d" data-d="${d.id}" d="${path(d.poly)}"><title>${esc(d.name)}</title></path>`; });
    for (const polys of Object.values(b.countries)) g += `<path class="sim-country" d="${path(polys)}"/>`;
    for (const r of b.rivers) g += `<polyline class="sim-river" points="${r.p.map((p) => P(p[0], p[1]).join(',')).join(' ')}"/>`;
    for (const r of b.roads) g += `<polyline class="sim-roadline ${r.t}" points="${r.p.map((p) => P(p[0], p[1]).join(',')).join(' ')}"/>`;
    g += '<g id="simBlocks"></g>';
    const towns = b.towns.filter((t) => t.pop >= 60000 || ['Kidal', 'Ménaka', 'Djibo', 'Dori', 'Niono', 'Douentza', 'Tillabéri', 'Diffa', 'Timbuktu', 'Gao', 'Mopti'].includes(t.n));
    for (const t of towns) {
      const [x, y] = P(t.x, t.y);
      const cap = ['Bamako', 'Ouagadougou', 'Niamey'].includes(t.n);
      g += `<g class="sim-town${cap ? ' cap' : ''}"><circle cx="${x}" cy="${y}" r="${cap ? 4 : 2.4}"/><text x="${+x + 6}" y="${+y + 4}">${esc(t.n)}</text></g>`;
    }
    g += '<g id="simFlashes"></g><g id="simBands"></g><g id="simHighlight"></g>';
    document.querySelector('#simMap').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Simulated control of districts and moving groups">${g}</svg>`;
    document.querySelectorAll('#simMap .sim-d').forEach((el) => {
      el.addEventListener('click', () => { ui.selected = +el.dataset.d; renderDistrict(); drawHighlight(); });
    });
    // Positions for each district's markers (its main town).
    ui.pos = b.districts.map((d) => P(d.tx, d.ty).map(Number));
  }

  function mix(s, j, i) {
    const r = s * COL.state[0] + j * COL.JNIM[0] + i * COL.IS[0];
    const g = s * COL.state[1] + j * COL.JNIM[1] + i * COL.IS[1];
    const b = s * COL.state[2] + j * COL.JNIM[2] + i * COL.IS[2];
    // Contested districts look paler.
    const top = Math.max(s, j, i);
    const pale = 1 - Math.min(1, (top - 0.34) / 0.5);
    const lift = (v) => Math.round(v + (225 - v) * pale * 0.55);
    return `rgb(${lift(r)},${lift(g)},${lift(b)})`;
  }

  function drawFrame() {
    const f = ui.frames[ui.month];
    if (!f) return;
    document.querySelectorAll('#simMap .sim-d').forEach((el) => {
      const d = +el.dataset.d;
      el.style.fill = mix(f.S[d], f.J[d], f.I[d]);
    });
    // Cut roads.
    let blocks = '';
    f.block.forEach((v, d) => { if (v) { const [x, y] = ui.pos[d]; blocks += `<circle class="sim-block" cx="${x}" cy="${y}" r="11"/>`; } });
    document.querySelector('#simBlocks').innerHTML = blocks;
    // Bands: a dot per group, sized by fighters, moving from where it was.
    const host = document.querySelector('#simBands');
    const existing = new Map([...host.children].map((el) => [el.dataset.id, el]));
    const seen = new Set();
    const offsets = {};
    for (const b of f.bands) {
      const k = `${b.d}`;
      offsets[k] = (offsets[k] || 0) + 1;
      const n = offsets[k] - 1;
      const ang = n * 2.4, rad = n ? 7 + 2.2 * Math.sqrt(n) : 0;
      const [x, y] = ui.pos[b.d];
      const tx = x + rad * Math.cos(ang), ty = y + rad * Math.sin(ang);
      const r = Math.max(2.5, Math.min(11, Math.sqrt(b.str) / 2.4));
      const id = String(b.id);
      seen.add(id);
      let el = existing.get(id);
      if (!el) {
        el = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        el.dataset.id = id;
        el.setAttribute('class', `sim-band ${b.side.toLowerCase()}`);
        el.innerHTML = '<circle/>';
        const [px, py] = ui.pos[b.prev != null ? b.prev : b.d];
        el.style.transform = `translate(${px}px,${py}px)`;
        host.appendChild(el);
        el.getBoundingClientRect();
      }
      el.firstChild.setAttribute('r', r.toFixed(1));
      el.style.transform = `translate(${tx.toFixed(1)}px,${ty.toFixed(1)}px)`;
      el.style.transitionDuration = `${Math.min(800, 700 / ui.speed)}ms`;
      el.setAttribute('data-tip', `${SIDE_NAME[b.side]}: about ${b.str} fighters, ${b.act}`);
    }
    for (const [id, el] of existing) if (!seen.has(id)) el.remove();
    // Flashes for this month's fighting.
    let fl = '';
    if (ui.month > 0) for (const x of f.flashes) {
      if (x.kind === 'move') continue;
      const [cx, cy] = ui.pos[x.d];
      fl += `<circle class="sim-flash ${x.kind} ${String(x.side).toLowerCase()}" cx="${cx}" cy="${cy}" r="6"/>`;
    }
    document.querySelector('#simFlashes').innerHTML = fl;
    const slider = document.querySelector('#simSlider');
    slider.max = ui.frames.length - 1;
    slider.value = ui.month;
    document.querySelector('#simMonth').textContent = SahelSim.monthLabel(ui.start.start_month, Math.max(0, ui.month - 1)) + (ui.month === 0 ? ' (start)' : '');
    renderNations();
    renderLog();
    renderEnding();
    if (ui.selected != null) renderDistrict();
    renderLikely();
  }

  function drawHighlight() {
    const g = document.querySelector('#simHighlight');
    if (!g) return;
    const ids = [ui.selected, ui.highlight].filter((x) => x != null && x >= 0);
    g.innerHTML = ids.map((d) => { const [x, y] = ui.pos[d]; return `<circle class="sim-hl" cx="${x}" cy="${y}" r="16"/>`; }).join('');
  }

  // ------------------------------------------------------------------ panels
  function renderStartNote() {
    const s = ui.start, src = s.sources || {};
    const parts = [];
    if (src.ucdp_last_month_used) parts.push(`UCDP events with places to ${esc(src.ucdp_last_month_used)}`);
    if (src.candidate_months && src.candidate_months.length) parts.push(`UCDP preliminary data to ${esc(src.candidate_months[src.candidate_months.length - 1])}${src.candidate_rows_with_place ? '' : ' (counts only, places arriving)'}`);
    if (src.sica_events_read != null) parts.push(`${fmt(src.sica_events_read)} SICA events from the last 60 days, ${fmt(src.sica_changes)} of which moved the map`);
    const shares = SahelSim.CODES.map((c) => `${SahelSim.CNAME[c]} ${pct(s.start_share[c])}`).join(' · ');
    const pend = ((s.big_events || {}).pending || []).length;
    document.querySelector('#simStartNote').innerHTML = `The state runs about: <strong>${shares}</strong>. Built from ${parts.join('; ')}.${pend ? ` ${pend} big event${pend > 1 ? 's' : ''} reported by fewer than three sources ${pend > 1 ? 'are' : 'is'} waiting (see below).` : ''}${ui.startKey !== 'latest' ? ' <strong>You are replaying an older starting picture from a shared link.</strong>' : ''}`;
  }

  function renderNations() {
    const f = ui.frames[ui.month];
    document.querySelector('#simNations').innerHTML = SahelSim.CODES.map((c) => {
      const n = f.nat.countries[c];
      const status = n.status === 'jihadist' ? 'Jihadists govern from the capital' : n.status === 'nogov' ? 'No working government' : n.deal ? 'Deal with JNIM in force' : 'At war';
      const fate = f.fates[c];
      const flags = [];
      if (n.capital_blockade) flags.push(`${SahelSim.CAPITAL[c]} blockaded`);
      if (n.russia) flags.push('Russians present');
      if (n.partner) flags.push('New partner');
      if (!n.alliance) flags.push('Out of the alliance');
      return `<div class="sim-nation">
        <div class="sim-nation-top"><strong>${SahelSim.CNAME[c]}</strong><span>${pct(f.share[c])} run by the state</span></div>
        <div class="sim-bar"><i style="width:${(f.share[c] * 100).toFixed(1)}%"></i><b style="left:85%"></b><b style="left:25%"></b></div>
        <div class="sim-nation-meta">${esc(n.ruler || '')} · ${status}${flags.length ? ' · ' + flags.join(' · ') : ''}</div>
        <div class="sim-nation-meta">Right now this counts as: <span class="sim-fate" style="--fc:${FATE_COLOR[fate - 1]}">${FATE_SHORT[fate - 1]}</span> · ${f.deaths[c] > 0 ? 'about ' + fmt(f.deaths[c]) + ' killed so far' : 'no one killed yet in this run'}</div>
      </div>`;
    }).join('') + `<p class="sim-muted">JNIM skill ${f.skill.JNIM} of 5 · Islamic State ${f.skill.IS} of 5 · Kidal: ${({ bamako: 'under Bamako', out: 'out of Bamako\'s hands', self: 'self-ruled' })[f.nat.region.kidal]} · JNIM and IS: ${f.nat.region.is_broken ? 'IS broken' : f.nat.region.jihadists === 'truce' ? 'truce' : 'at war'}</p>`;
  }

  function logItem(e) {
    const D = ui.board.districts;
    const place = e.d != null && e.d >= 0 ? D[e.d].name : '';
    const label = SahelSim.monthLabel(ui.start.start_month, e.m);
    return `<li class="sim-log-item${e.big ? ' big' : ''}" data-log="${e.id}" data-d="${e.d}">
      <div class="sim-log-head"><span class="sim-log-month">${esc(label)}</span><span class="sim-log-kind k-${esc(e.kind)}">${esc(e.kind.replace(/-/g, ' '))}</span>${place ? `<span class="sim-muted">${esc(place)}</span>` : ''}</div>
      <div>${esc(e.text)}</div>
      <div class="sim-why" hidden>
        ${(e.why || []).length ? `<strong>Why:</strong><ul>${e.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
        ${(e.refs || []).length ? `<strong>Caused partly by:</strong> ${e.refs.map((r) => { const x = ui.logAll.find((y) => y.id === r); return x ? `<a href="#" data-jump="${r}">${esc(SahelSim.monthLabel(ui.start.start_month, x.m))}: ${esc(x.text.slice(0, 80))}</a>` : ''; }).join('; ')}` : ''}
        ${e.theory && THEORY[e.theory] ? `<p class="sim-theory"><strong>The idea behind it:</strong> ${esc(THEORY[e.theory])}</p>` : ''}
      </div></li>`;
  }
  function renderLog() {
    const f = ui.frames[ui.month];
    const big = document.querySelector('#simBigOnly')?.checked;
    const items = ui.logAll.slice(0, f.logEnd).filter((e) => !big || e.big).slice(-80).reverse();
    const box = document.querySelector('#simLog');
    box.innerHTML = items.length ? `<ul>${items.map(logItem).join('')}</ul>` : '<p class="sim-muted">Nothing yet. Press Play.</p>';
    box.querySelectorAll('.sim-log-item').forEach((li) => {
      li.onclick = (ev) => {
        const jump = ev.target.closest('[data-jump]');
        if (jump) {
          ev.preventDefault();
          const t = box.querySelector(`[data-log="${jump.dataset.jump}"]`);
          if (t) { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); t.classList.add('flash'); t.querySelector('.sim-why').hidden = false; setTimeout(() => t.classList.remove('flash'), 1500); }
          else {
            const e = ui.logAll.find((x) => x.id === +jump.dataset.jump);
            if (e) { ui.month = Math.min(ui.frames.length - 1, e.m + 1); drawFrame(); }
          }
          return;
        }
        const why = li.querySelector('.sim-why');
        why.hidden = !why.hidden;
        const d = +li.dataset.d;
        ui.highlight = d >= 0 ? d : null;
        drawHighlight();
      };
    });
  }

  function endingInfo(n) { return ui.endings.endings[n - 1]; }
  function endingTitle(f) {
    return SahelSim.CODES.map((c) => `${SahelSim.CNAME[c]}: ${FATE_SHORT[f[c] - 1].toLowerCase()}`).join(' · ');
  }
  function renderEnding() {
    const box = document.querySelector('#simEnding');
    const last = ui.month >= ui.frames.length - 1;
    const f = ui.frames[ui.month].fates;
    const n = SahelSim.endingNumber(f);
    const e = endingInfo(n);
    const group = ui.endings.groups.find((g) => n >= g.from && n <= g.to);
    const side = last ? SahelSim.sideSettings(ui.W) : null;
    box.innerHTML = `<div class="sim-ending ${last ? 'final' : ''}">
      <div class="sim-ending-no">No. ${n}</div>
      <div><h3>${last ? 'This war ends on' : 'If the war stopped this month it would be'} ending No. ${n}</h3>
      <p class="sim-ending-fates">${esc(endingTitle(f))}</p>
      ${group ? `<p>${esc(group.text)}</p>` : ''}
      <p>${esc(e.text)}</p>
      <p class="sim-muted">In the endings book: ${esc(e.odds || '—')}${e.rank ? `, ${e.rank} of 343` : ''}${e.killed ? `, about ${fmt(e.killed)} killed in its middle run` : ''}.${side ? ` Side setting ${String(side.number).padStart(3, '0')}, full address ${n}-${String(side.number).padStart(3, '0')}.` : ''}</p></div></div>`;
  }

  function requestLikely() {
    if (!ui.worker || ui.playing) return;
    const m = ui.month;
    const key = `${ui.seed}|${m}|${JSON.stringify(ui.switches)}`;
    if (ui.likely[key] || m >= ui.frames.length - 1) { renderLikely(); return; }
    ui.likely[key] = 'pending';
    renderLikely();
    job({ type: 'continue', key: ui.startKey, seed: ui.seed, switches: ui.switches, month: m, runs: 150 }, (r) => { ui.likely[key] = r; renderLikely(); });
  }
  function renderLikely() {
    const box = document.querySelector('#simLikely');
    if (!box) return;
    const m = ui.month;
    if (m >= ui.frames.length - 1) { box.innerHTML = '<p class="sim-muted">The war is over. See how it ends below.</p>'; return; }
    const key = `${ui.seed}|${m}|${JSON.stringify(ui.switches)}`;
    const r = ui.likely[key];
    if (!r) { box.innerHTML = `<p class="sim-muted">${ui.playing ? 'Pause to see which endings are still likely from this month.' : 'Working…'}</p>`; return; }
    if (r === 'pending') { box.innerHTML = '<p class="sim-muted">Running 150 continuations of this war from this month…</p>'; return; }
    box.innerHTML = `<p class="sim-muted">From ${esc(SahelSim.monthLabel(ui.start.start_month, Math.max(0, m - 1)))}, 150 continuations of this same war with fresh luck:</p>
      <ol class="sim-likely">${r.endings.slice(0, 6).map((x) => `<li><span class="sim-likely-n">No. ${x.n}</span><span class="sim-likely-bar"><i style="width:${Math.min(100, x.p * 250)}%"></i></span><span>${pct(x.p)}</span><div class="sim-muted">${esc(endingTitle({ ML: Math.floor((x.n - 1) / 49) + 1, BF: Math.floor(((x.n - 1) % 49) / 7) + 1, NE: ((x.n - 1) % 7) + 1 }))}</div></li>`).join('')}</ol>
      ${fateBars(r, false)}`;
  }

  function fateBars(r, withBook) {
    return `<div class="sim-fates">${SahelSim.CODES.map((c) => `<div class="sim-fate-row"><strong>${SahelSim.CNAME[c]}</strong>
      <div class="sim-stack">${r.fates[c].map((p, i) => p > 0 ? `<i style="width:${(p * 100).toFixed(1)}%;background:${FATE_COLOR[i]}" title="${FATE_SHORT[i]}: ${pct(p, 1)}"></i>` : '').join('')}</div>
      ${withBook ? `<div class="sim-stack book">${BOOK[c].map((p, i) => `<i style="width:${p}%;background:${FATE_COLOR[i]}" title="Book: ${FATE_SHORT[i]} ${p}%"></i>`).join('')}</div>` : ''}</div>`).join('')}
      <div class="sim-fate-key">${FATE_SHORT.map((n, i) => `<span><i style="background:${FATE_COLOR[i]}"></i>${n}</span>`).join('')}</div></div>`;
  }

  function renderOdds() {
    const box = document.querySelector('#simOdds');
    const r = ui.odds;
    if (!box || !r) return;
    const changed = Object.values(ui.switches).some((v) => v !== 'default');
    const wk = ui.oddsWeek && !changed ? ui.oddsWeek : null;
    const delta = (k) => (wk ? ` <span class="sim-delta">${(r[k] - wk[k] >= 0 ? '+' : '')}${((r[k] - wk[k]) * 100).toFixed(0)} pts since ${new Date(wk.built_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>` : '');
    const card = (label, k) => `<div class="sim-oddcard"><span>${label}</span><strong>${pct(r[k])}</strong><em>Book: ${pct(BOOK_HEADLINE[k])}</em>${delta(k)}</div>`;
    box.innerHTML = `${r.partial ? `<p class="sim-muted">Still running (${esc(r.partial)})…</p>` : ''}${changed ? '<p class="sim-warn">These odds use your "what if" settings.</p>' : ''}
      <div class="sim-oddcards">${card('A capital falls', 'capitalFallen')}${card('A deal in force at the end', 'dealInForce')}${card('A country won back', 'wonBack')}${card('All three still at war', 'allStuck')}
      <div class="sim-oddcard"><span>People killed (middle run)</span><strong>${fmt(r.deaths.p50)}</strong><em>9 in 10 between ${fmt(r.deaths.p10)} and ${fmt(r.deaths.p90)}</em></div></div>
      <h3 class="sim-h3">Each country at the end (top bar: these runs, bottom bar: the endings book)</h3>
      ${fateBars(r, true)}
      <h3 class="sim-h3">Likeliest endings</h3>
      <ol class="sim-topends">${r.endings.slice(0, 10).map((x) => { const e = endingInfo(x.n); return `<li><strong>No. ${x.n}</strong> ${pct(x.p, 1)} <span class="sim-muted">(book: ${esc(e.odds ? e.odds.split(',')[0] : '—')})</span><div class="sim-muted">${esc(endingTitle({ ML: e.f[0], BF: e.f[1], NE: e.f[2] }))}</div></li>`; }).join('')}</ol>
      <p class="sim-muted">400 runs give rough odds: a share near 10% can move by about 3 points from one batch to the next. The book ran 2,000,000.</p>`;
  }

  function renderDistrict() {
    const d = ui.selected;
    const f = ui.frames[ui.month];
    const D = ui.board.districts[d];
    const zone = f.S[d] >= 0.8 ? 1 : f.S[d] >= 0.6 ? 2 : f.S[d] >= 0.4 ? 3 : f.S[d] >= 0.2 ? 4 : 5;
    const zoneTxt = ['', 'state rules', 'state mostly rules', 'contested', 'insurgents mostly rule', 'insurgents rule'][zone];
    const here = f.bands.filter((b) => b.d === d);
    document.querySelector('#simDistrict').innerHTML = `<strong>${esc(D.name)}</strong> (${SahelSim.CNAME[D.c]}${D.region && D.region !== D.name ? `, ${esc(D.region)}` : ''}) · zone ${zone} of 5: ${zoneTxt}
      <div>State ${pct(f.S[d])} · JNIM ${pct(f.J[d])} · Islamic State ${pct(f.I[d])} · anger at the army ${Math.round(f.G[d] * 100)} of 100 · garrison about ${fmt(f.gar[d])}${f.block[d] ? ' · <strong>road cut</strong>' : ''}</div>
      <div>${here.length ? here.map((b) => `${SIDE_NAME[b.side]} (${b.str})`).join(', ') : 'No moving groups here this month.'}</div>
      <div class="sim-muted">Tips to the army follow control (Kalyvas): many in zones 1-2, few in contested zone 3. Control and anger are estimates from UCDP and SICA events.</div>`;
  }

  function renderChanges() {
    const s = ui.start;
    const ch = s.changes || [];
    const be = s.big_events || { confirmed: [], pending: [] };
    const big = [...(be.confirmed || []).map((x) => ({ ...x, st: 'Confirmed' })), ...(be.pending || []).map((x) => ({ ...x, st: 'Waiting for more sources' }))];
    const KIND = { coup: 'Coup', capital_fall: 'Capital fallen', deal: 'National deal with JNIM', blockade_lifted: 'Capital blockade lifted' };
    document.querySelector('#simChanges').innerHTML = `
      <p class="sim-muted">The base map comes from UCDP's record of violence, with the last months counting most. SICA's events from the last 60 days then nudge it: one source moves a district a little, three or more independent sources move it more. Each country is compared with its own usual level of reporting. Big events (a coup, a fallen capital, a national deal) change the national picture only when at least three independent sources agree.</p>
      ${big.length ? `<h3 class="sim-h3">Big events</h3><ul class="sim-changes">${big.map((x) => `<li><strong>${esc(KIND[x.kind] || x.kind)}, ${esc(SahelSim.CNAME[x.c])}</strong>: ${esc(x.st)} (${x.sources} source${x.sources === 1 ? '' : 's'})${(x.reports || []).slice(0, 2).map((r) => ` · ${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a>` : esc(r.title)}`).join('')}</li>`).join('')}</ul>` : ''}
      ${ch.length ? `<h3 class="sim-h3">Latest nudges from SICA (${ch.length})</h3><ul class="sim-changes">${ch.slice(0, 25).map((x) => `<li><span class="sim-muted">${esc(x.date || '')}</span> <strong>${esc(x.name)}</strong>: ${esc(x.kind)} (${x.sources} source${x.sources === 1 ? '' : 's'}) · ${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)}</li>`).join('')}</ul>` : '<p class="sim-muted">No SICA events moved this starting picture.</p>'}
      ${(ui.index.snapshots || []).length > 1 ? `<p class="sim-muted">${ui.index.snapshots.length} starting pictures are kept, so a shared war always replays from the start it began with.</p>` : ''}`;
  }

  function renderPast() {
    const b = ui.backtest;
    const box = document.querySelector('#simPast');
    if (!b) { box.innerHTML = '<p class="sim-muted">Past tests not available.</p>'; return; }
    const rows = b.tests.map((t) => {
      const e = endingInfo(t.actual_ending);
      const c = t.countries;
      const yrs = t.key === '2017-01' ? '2017 to 2021' : '2022 to 2026';
      return `<div class="sim-past">
        <h3 class="sim-h3">Start January ${t.key.slice(0, 4)}, run to December ${+t.key.slice(0, 4) + 4}${t.key === '2017-01' ? ' (used to set how fast groups grow and spread)' : ' (kept for checking)'}</h3>
        <p>What happened: ending <strong>No. ${t.actual_ending}</strong>, ${esc(t.note)} The simulation gave it <strong>${pct(t.p_actual, 1)}</strong> and ranked it <strong>${t.rank_actual || '—'} of ${t.distinct_endings}</strong> endings that came up. A blind guess gives 0.3%.${t.key === '2017-01' ? ' The book\'s model ranked it 11th.' : ' The book\'s model ranked it 13th.'}</p>
        <table class="sim-table"><thead><tr><th>Country</th><th>Killed ${yrs}, recorded</th><th>Simulated (middle, 8 in 10 between)</th><th>Recorded is higher than</th><th>Its real fate got</th></tr></thead><tbody>
        ${SahelSim.CODES.map((k) => `<tr><td>${SahelSim.CNAME[k]}</td><td>${fmt(c[k].real_deaths)}</td><td>${fmt(c[k].sim_deaths_p50)} (${fmt(c[k].sim_deaths_p10)}–${fmt(c[k].sim_deaths_p90)})</td><td>${pct(c[k].real_deaths_percentile)} of runs</td><td>${pct(c[k].p_actual_fate)} (${FATE_SHORT[c[k].actual_fate - 1].toLowerCase()})</td></tr>`).join('')}
        </tbody></table>
        ${t.mopti ? `<p class="sim-muted">Central Mali (Mopti region), events a year: recorded ${t.mopti.real.join(', ')}; simulated middle run ${t.mopti.sim_p50.join(', ')} (1 run in 10 above ${t.mopti.sim_p90.join(', ')}).</p>` : ''}
        ${e ? '' : ''}</div>`;
    }).join('');
    box.innerHTML = `${rows}<p class="sim-muted"><strong>What this says.</strong> Like the book's model, it is better at who ends up in charge than at how many die. Starting from the quiet of 2016 it still grows the war too slowly and underestimates the killing; from 2022 the recorded toll sits near the top of its range. Treat its death figures as a floor. ${b.runs} runs per test, built ${esc(b.built)}.</p>`;
  }

  function renderMethod() {
    const R = SahelSim.RULES;
    document.querySelector('#simMethod').innerHTML = `
      <h3 class="sim-h3">Two layers, one month at a time</h3>
      <p><strong>The national layer</strong> uses the rules and rates printed in the endings book (pp. 58-59): coups (Mali ${R.coup.ML[0]} a year, Burkina Faso ${R.coup.BF[0]}, Niger ${R.coup.NE[0]}; half succeed), breaks from the inside, storms, capital blockades, national deals with JNIM and their breakdown, Russian forces, new partners, the alliance, Kidal, the war between JNIM and the Islamic State, and the coast. Each run draws its own strength for every rule inside the book's range, so the odds include uncertainty about the rules.</p>
      <p><strong>The map layer</strong> splits the three countries into ${ui.board.districts.length} districts (Burkina Faso's provinces; cells around Mali's cercles and Niger's departments). Each district has a state, JNIM and Islamic State share of control, anger at the army and at the jihadists, militias and a garrison. JNIM and Islamic State bands, army columns and Russian units each score their options every month (attack a garrison, recruit, tax, cut a road, fight the rival group, punish villages, sweep, escort convoys, reinforce, strike by drone) and usually pick the best one. Clashes are settled by numbers, surprise, air power and tips from locals. Abuse turns into anger over several months, which feeds recruitment and dries up tips. New cells appear next to active districts at the rate UCDP records (about 9% of months per active neighbour).</p>
      <p><strong>The layers talk to each other.</strong> Lost bases on the map raise coup and collapse risk; coups pull units back to the palace; deals stop JNIM attacks; blockades need JNIM fighters near the capital's roads. "Runs X% of the country" is the state's share of the map, weighted by area. At the end each country is sorted with the book's seven questions, which gives a number from 1 to 343.</p>
      <h3 class="sim-h3">Calibration</h3>
      <p>The map layer's constants were fitted so that, from December 2026, the state loses ground in each country (about 3 points a year in the middle run), Mali and Burkina Faso lose about one significant base a year and Niger fewer, killing matches UCDP's 2024-2026 level, and coup and deal frequencies match the book. How fast groups grow and spread was fitted on 2017-2021 and checked on 2022-2026.</p>
      <h3 class="sim-h3">What is estimated</h3>
      <ul><li>District control, anger and militia strength come from UCDP and SICA events. Nobody measures them directly.</li><li>Fighter numbers (JNIM about 7,500 and the Islamic State about 2,500 in 2026, from UN monitors and CSIS) and troop numbers are rough.</li><li>How much abuse, drones and militias help or hurt: the sources disagree, so they are switches.</li><li>One-off shocks (a leader's death aside from JNIM's, a secret deal, a foreign landing) are not modeled.</li></ul>
      <h3 class="sim-h3">Sources</h3>
      <p>Violence: Uppsala Conflict Data Program, GED 26.1 and Candidate events (CC BY 4.0). Borders, towns, roads, rivers: Natural Earth (public domain). Rules and endings: <em>Every Way the Sahel War Can End</em> (December 2026). Recent events: SICA's own collection. No ACLED data is used on this page.</p>`;
  }

  // ------------------------------------------------------------------ tab hook
  function hook() {
    const tab = document.querySelector('.tab[data-view="simulation"]');
    if (!tab) return;
    tab.addEventListener('click', () => load());
    if (location.hash.replace(/^#/, '').startsWith('simulation')) tab.click();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hook);
  else hook();
})();
