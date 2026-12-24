(() => {
  const M = window.EvoMotion;
  const stage = document.getElementById('rankStage');
  const aside = document.getElementById('titleAside');
  const titleRow = aside.closest('.title-row');
  const recModal = document.getElementById('recModal');
  const HOT = 0.5, CITY_CAP = 200, MAX_ROWS = 8, BLEED = 20, SHADES = 24;
  const DAY = 86400000;
  const PLAY = '<path d="M8 5.5v17l14-8.5z"/>', PAUSE = '<path d="M8 6h4v16H8zM16 6h4v16h-4z"/>';
  const COUNTED = {
    loc: ['line of code', 'lines of code'], sloc: ['source line', 'source lines'], function_count: ['function', 'functions'],
    num_commits: ['commit', 'commits'], num_authors: ['author', 'authors'], num_prior_bug_fixes: ['past bug fix', 'past bug fixes'],
    lines_added_total: ['line added', 'lines added'], lines_removed_total: ['line removed', 'lines removed'],
    age_days: ['day old', 'days old'], recency_days: ['day since last change', 'days since last change'],
  };

  stage.innerHTML = `<canvas class="rk-canvas" aria-hidden="true"></canvas>
    <div class="rk-folders" aria-hidden="true"></div>
    <p class="rk-status"></p>
    <div class="rk-rows"></div>
    <p class="rk-rest"></p>
    <p class="rk-key">Arrows show the change since a file was first scored</p>
    <div class="rk-detail">
      <div class="rk-left">
        <button class="rk-back" type="button">← Back to the ranking</button>
        <h2 class="rk-name"></h2>
        <p class="rk-big"><span aria-hidden="true"></span><span class="sr-only"></span></p>
        <p class="rk-about"></p>
        <button class="rk-ask" type="button">Ask AI</button>
      </div>
      <div class="rk-right"><ul class="rk-whys"></ul><p class="rk-hint">Lowest file on the left, highest on the right. This file is red.</p></div>
    </div>`;
  aside.innerHTML = `<div class="rk-time">
      <button class="rk-play" type="button" aria-label="Replay the risk history"><svg viewBox="0 0 28 28" fill="currentColor" aria-hidden="true">${PLAY}</svg></button>
      <div class="rk-track" role="slider" tabindex="0" aria-label="Date of the ranking" aria-valuemin="0" aria-valuemax="100"><i class="rk-line"></i><span class="rk-marks"></span><i class="rk-knob"></i></div>
    </div>
    <p class="rk-note"></p>`;

  const $ = (c, root = stage) => root.querySelector('.rk-' + c);
  const canvas = $('canvas'), foldersEl = $('folders'), statusEl = $('status'), rowsEl = $('rows'), restEl = $('rest'), keyEl = $('key');
  const detailEl = $('detail'), backEl = $('back'), nameEl = $('name'), bigEl = $('big'), aboutEl = $('about'), askEl = $('ask'), whysEl = $('whys'), hintEl = $('hint');
  const playEl = $('play', aside), trackEl = $('track', aside), marksEl = $('marks', aside), knobEl = $('knob', aside), noteEl = $('note', aside);

  let data = null, files = [], rows = [], groups = [], capped = false, hasSize = true;
  let dates = [], T0 = 0, T1 = 0, now = 0;
  let scene = 'empty', hover = null, current = null, scales = [], detailAt = 0;
  let W = 0, H = 0, fieldH = 0, lift = 0, pitch = 66, compact = false, trackW = 0;
  let intro = null, playing = false, dragging = false, stepTimer = 0, scan = null, countAt = 0, dirty = false, returnY = 0;
  let overlay = null, shades = [], ink = '', red = '';

  const still = () => M.reduce || M.paused;
  const isLatest = () => !dates.length || now >= T1;
  const setText = (el, text) => { if (el._t !== text) { el._t = text; el.textContent = text; } };
  const span = (days) => (days === 365 ? 'year' : days === 1 ? 'day' : `${days} days`);
  const month = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const pathHtml = (p) => {
    const i = p.lastIndexOf('/') + 1;
    return `<span class="rk-dir">${escapeHtml(p.slice(0, i))}</span><span class="rk-base">${escapeHtml(p.slice(i))}</span>`;
  };

  function readColors() {
    const c = M.colors();
    shades = Array.from({ length: SHADES + 1 }, (_, i) => M.css(M.mix(c.ink, c.red, i / SHADES)));
    ink = shades[0];
    red = shades[SHADES];
  }

  function groupKeys(paths) {
    const parts = paths.map((p) => p.split('/'));
    const tally = (keys) => keys.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map());
    let keys = parts.map((p) => (p.length > 1 ? p[0] : ''));
    for (let depth = 1; depth < 4; depth++) {
      const big = [...tally(keys)].find(([k, n]) => k && n > paths.length * 0.6);
      if (!big || (depth === 1 && tally(keys).size > 2 && big[1] < paths.length * 0.8)) break;
      const next = keys.map((k, i) => (k === big[0] && parts[i].length > depth + 1 ? parts[i].slice(0, depth + 1).join('/') : k));
      if (tally(next).size === tally(keys).size && next.every((k, i) => k === keys[i])) break;
      keys = next;
    }
    const kept = new Set([...tally(keys)].sort((a, b) => b[1] - a[1]).slice(0, tally(keys).size > 7 ? 6 : 7).map((x) => x[0]));
    return keys.map((k) => (kept.has(k) ? k : null));
  }

  function packGroup(list) {
    const gap = 0.045 * list[0].unit + 0.6;
    const placed = [];
    const pairs = [];
    const free = (x, y, r) => {
      for (let i = placed.length - 1; i >= 0; i--) {
        const b = placed[i], dx = x - b.lx, dy = y - b.ly, d = r + b.unit + gap;
        if (dx * dx + dy * dy < d * d - 0.001) return false;
      }
      return true;
    };
    for (const f of list) {
      const r = f.unit;
      if (!placed.length) { f.lx = 0; f.ly = 0; }
      else if (placed.length === 1) {
        const d = placed[0].unit + r + gap;
        f.lx = Math.cos(0.7) * d;
        f.ly = Math.sin(0.7) * d;
      } else {
        let best = Infinity;
        for (let n = pairs.length - 1; n >= 0; n--) {
          const { a, b, d, ux, uy } = pairs[n];
          const ra = a.unit + r + gap, rb = b.unit + r + gap;
          if (d > ra + rb) continue;
          const along = (ra * ra - rb * rb + d * d) / (2 * d);
          const side = Math.sqrt(Math.max(0, ra * ra - along * along));
          for (const s of [side, -side]) {
            const x = a.lx + ux * along - uy * s, y = a.ly + uy * along + ux * s, score = x * x + y * y;
            if (score < best && free(x, y, r)) { best = score; f.lx = x; f.ly = y; }
          }
        }
      }
      for (const b of placed) {
        const dx = f.lx - b.lx, dy = f.ly - b.ly, d = Math.hypot(dx, dy);
        if (d < f.unit + b.unit + 2 * (r + gap)) pairs.push({ a: b, b: f, d, ux: dx / d, uy: dy / d });
      }
      placed.push(f);
    }
    const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    for (const f of list) {
      box.x0 = Math.min(box.x0, f.lx - f.unit); box.x1 = Math.max(box.x1, f.lx + f.unit);
      box.y0 = Math.min(box.y0, f.ly - f.unit); box.y1 = Math.max(box.y1, f.ly + f.unit);
    }
    return box;
  }

  function pack() {
    const most = Math.sqrt(Math.max(1, ...files.map((f) => f.loc)));
    files.forEach((f) => { f.unit = 100 * Math.max(0.07, Math.sqrt(f.loc) / most); });
    const keys = groupKeys(files.map((f) => f.path));
    const map = new Map();
    files.forEach((f, i) => { if (!map.has(keys[i])) map.set(keys[i], []); map.get(keys[i]).push(f); });
    groups = [...map].map(([key, list]) => {
      list.sort((a, b) => b.unit - a.unit);
      const box = packGroup(list);
      const label = key === null ? 'other folders' : key === '' ? 'top level' : key + '/';
      return { list, box, w: box.x1 - box.x0, h: box.y1 - box.y0, label };
    }).sort((a, b) => b.w * b.h - a.w * a.h);
    foldersEl.innerHTML = groups.map((g) => `<span><b>${escapeHtml(g.label)}</b> ${plural(g.list.length, 'file')}</span>`).join('');
    groups.forEach((g, i) => { g.el = foldersEl.children[i]; });
  }

  function placeField() {
    if (!groups.length || !W) return;
    const GX = compact ? 18 : 44, GY = compact ? 14 : 20, LABEL = 28, FH = fieldH - 78;
    const brief = compact || groups.length > 4;
    groups.forEach((g) => {
      g.el.lastChild.nodeValue = brief ? ` ${g.list.length}` : ` ${plural(g.list.length, 'file')}`;
      g.min = g.label.length * 7.9 + String(g.list.length).length * 8 + (brief ? 8 : 34);
    });
    const cell = (g, scale) => Math.max(g.w * scale, g.min);
    const across = (l, scale) => l.items.reduce((s, g) => s + cell(g, scale), GX * (l.items.length - 1));
    let best = null;
    for (let count = 1; count <= Math.min(5, groups.length); count++) {
      const lines = Array.from({ length: count }, () => ({ items: [], w: 0, h: 0 }));
      for (const g of groups) {
        const line = lines.reduce((a, b) => (b.w < a.w ? b : a));
        line.items.push(g);
        line.w += g.w;
        line.h = Math.max(line.h, g.h);
      }
      let scale = Math.min((FH - count * LABEL - GY * (count - 1)) / lines.reduce((s, l) => s + l.h, 0), (compact ? 64 : 112) / 100);
      for (let z = 0; z < 60 && lines.some((l) => across(l, scale) > W); z++) scale *= 0.95;
      if (!best || scale > best.scale) best = { lines, scale };
    }
    const { lines, scale } = best;
    const total = lines.reduce((s, l) => s + l.h * scale + LABEL, 0) + GY * (lines.length - 1);
    let y = Math.max(0, (FH - total) / 2);
    for (const line of lines) {
      const order = line.items.filter((_, i) => i % 2).reverse().concat(line.items.filter((_, i) => i % 2 === 0));
      let x = (W - across(line, scale)) / 2;
      for (const g of order) {
        const wide = cell(g, scale), left = x + (wide - g.w * scale) / 2, top = y + (line.h - g.h) * scale / 2;
        for (const f of g.list) {
          f.fx = left + (f.lx - g.box.x0) * scale;
          f.fy = top + (f.ly - g.box.y0) * scale;
          f.fr = Math.max(1.5, f.unit * scale);
        }
        const mid = x + wide / 2;
        g.el.style.transform = `translate(${mid.toFixed(1)}px,${(top + g.h * scale + 6).toFixed(1)}px) translateX(-50%)`;
        x += wide + GX;
      }
      y += line.h * scale + LABEL + GY;
    }
  }

  function build(d) {
    stopIntro();
    stopPlay();
    dropOverlay();
    data = d;
    hover = current = null;
    scene = 'empty';
    stage.classList.remove('rk-open', 'rk-ranked', 'rk-field');
    const city = d.city || [], top = d.top_risk_files || [];
    capped = city.length >= CITY_CAP;
    hasSize = city.length > 0;
    const seen = new Map();
    const add = (raw, loc, risk) => {
      if (seen.has(raw)) return;
      const f = {
        raw, path: displayPath(raw), loc: Math.max(1, loc || 1), risk: Number.isFinite(risk) ? risk : 0, top: null, hot: 0, at: 0, i: seen.size,
        p: { x: 0, y: 0, w: 0, h: 0, q: 0 }, pv: { x: 0, y: 0, w: 0, h: 0, q: 0 }, pg: { x: 0, y: 0, w: 0, h: 0, q: 0 },
        c: { a: 0, m: 0 }, cv: { a: 0, m: 0 }, cg: { a: 0, m: 0 },
      };
      seen.set(raw, f);
    };
    city.forEach((c) => add(c.file_path, c.loc, c.risk_score));
    top.forEach((t) => {
      const lines = (t.reasons || []).find((r) => r.feature === 'loc');
      add(t.file_path, lines && lines.value, t.risk_score);
      seen.get(t.file_path).top = t;
    });
    files = [...seen.values()];
    buildDates(top);
    rowsEl.innerHTML = '';
    rows = [...new Map(top.map((t) => [t.file_path, t])).values()].map((t, i) => {
      const f = seen.get(t.file_path), el = document.createElement('button');
      el.type = 'button';
      el.className = 'rk-row';
      el.title = f.path;
      el.innerHTML = `<span class="rk-n"></span><span class="rk-path">${pathHtml(f.path)}</span><span class="rk-gap"></span><span class="rk-v"></span><span class="rk-d"></span>`;
      rowsEl.append(el);
      const first = (t.trend || []).find((p) => p.risk !== null && p.risk !== undefined);
      const r = { f, el, i, t, first: first ? { at: Date.parse(first.date), risk: first.risk } : null, value: f.risk, rank: i, y: 0, v: 0, goal: 0, wrote: null, on: false, onAt: 0,
        n: el.children[0], score: el.children[3], delta: el.children[4] };
      r.series = dates.map((x) => { const p = (t.trend || []).find((q) => Date.parse(q.date) === x); return p && Number.isFinite(p.risk) ? p.risk : null; });
      el.addEventListener('click', () => open(r));
      el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') setHover(r); });
      el.addEventListener('pointerleave', () => { if (hover === r) setHover(null); });
      el.addEventListener('focus', () => { if (el.matches(':focus-visible')) setHover(r); });
      el.addEventListener('blur', () => { if (hover === r) setHover(null); });
      return r;
    });
    if (files.length) pack(); else { foldersEl.innerHTML = ''; groups = []; }
    aside.classList.toggle('rk-none', dates.length < 2);
    stage.classList.toggle('rk-blank', !files.length);
    if (!files.length) statusEl.textContent = 'No files were scored.';
    W = 0;
    measure();
  }

  function buildDates(top) {
    const counts = new Map();
    top.forEach((t) => (t.trend || []).forEach((p) => { if (Number.isFinite(p.risk)) counts.set(p.date, (counts.get(p.date) || 0) + 1); }));
    const need = Math.max(Math.min(MAX_ROWS, Math.ceil(top.length / 2)), Math.ceil(top.length * 0.4));
    const all = [...counts.keys()].sort((a, b) => Date.parse(a) - Date.parse(b));
    const from = all.findIndex((x) => counts.get(x) >= need);
    dates = from < 0 ? [] : all.slice(from).map((x) => Date.parse(x));
    if (dates.length < 2) dates = [];
    T0 = dates[0] || 0;
    T1 = now = dates[dates.length - 1] || 0;
    marksEl.innerHTML = '';
    if (!dates.length) return;
    const years = dates.map((x) => new Date(x).getUTCFullYear());
    const unique = new Set(years.slice(0, -1)).size === years.length - 1;
    let edge = -1;
    marksEl.innerHTML = dates.map((x, i) => {
      const k = (x - T0) / (T1 - T0), last = i === dates.length - 1;
      const room = last || (k - edge >= 0.13 && k <= 0.86);
      if (room) edge = k;
      return `<i style="left:${(k * 100).toFixed(2)}%"></i>${room ? `<span${last ? ' class="rk-last"' : ''} style="left:${(k * 100).toFixed(2)}%">${last ? 'Latest' : unique ? years[i] : month(x)}</span>` : ''}`;
    }).join('');
  }

  function riskAt(r) {
    if (isLatest()) return r.f.risk;
    let i = 0;
    while (i < dates.length - 2 && now >= dates[i + 1]) i++;
    const a = r.series[i], b = r.series[i + 1], k = M.clamp((now - dates[i]) / (dates[i + 1] - dates[i]), 0, 1);
    if (a === null) return null;
    return k === 0 || b === null ? a : a + (b - a) * k;
  }

  const offset = (el) => { let x = 0, y = 0; for (let e = el; e; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; } return { x, y }; };

  function measure() {
    const w = stage.clientWidth;
    if (!w || !data) return;
    const here = offset(stage), title = offset(titleRow);
    const notice = document.getElementById('statusLine');
    const nextLift = notice && !notice.hidden ? 0 : Math.max(0, here.y - title.y);
    const small = w < 720, count = Math.min(MAX_ROWS, rows.length);
    const room = innerHeight - here.y - 24 - 112;
    const nextPitch = small ? 58 : count === MAX_ROWS ? M.clamp(room / count, 50, 78) : 66;
    const plain = files.length ? Math.max(260, count * nextPitch + (files.length > count ? 112 : 30)) : 120;
    trackW = trackEl.clientWidth;
    compact = small;
    stage.classList.toggle('rk-compact', small);
    let height = plain;
    if (scene === 'detail') height = Math.max(plain, detailEl.offsetHeight - nextLift);
    const nextField = Math.min(height, Math.max(320, innerHeight - here.y - 16));
    const changed = nextField !== fieldH || w !== W || height !== H || nextLift !== lift || nextPitch !== pitch;
    W = w; H = height; fieldH = nextField; lift = nextLift; pitch = nextPitch;
    if (!changed) { knob(); return; }
    stage.style.height = `${H}px`;
    stage.style.setProperty('--rk-field', `${fieldH}px`);
    stage.style.setProperty('--rk-lift', `${-lift}px`);
    canvas.style.cssText = `left:${-BLEED}px;top:${-lift}px;width:${W + BLEED * 2}px;height:${H + lift}px`;
    placeField();
    readScales();
    layout();
    knob();
    if (!intro) snap();
    fit();
    loop.wake();
  }

  function readScales() {
    if (scene !== 'detail') return;
    scales = [...whysEl.querySelectorAll('.rk-scale')].map((el) => {
      let x = 0, y = 0;
      for (let e = el; e && e !== detailEl; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; }
      return { x, y: y - lift + el.offsetHeight, w: el.offsetWidth, h: el.offsetHeight };
    });
  }

  const paint = (f, x, y, w, h, q, a, m) => {
    const p = f.pg;
    p.x = x; p.y = y; p.w = w; p.h = h; p.q = q;
    f.cg.a = a; f.cg.m = m;
  };
  const heat = (v) => M.clamp((v - 0.22) / 0.28, 0, 1);

  function layout() {
    dirty = false;
    if (!W) return;
    if (scene === 'field') files.forEach((f) => paint(f, f.fx, f.fy, f.fr * 2, f.fr * 2, f.fr, 1, f.hot));
    if (scene === 'rank') layoutRank();
    if (scene === 'detail') layoutDetail();
    rows.forEach((r) => {
      const show = scene === 'rank' && r.rank < MAX_ROWS;
      if (!show) { r.on = false; r.el.classList.remove('rk-on'); }
      r.show = show;
    });
  }

  function layoutRank() {
    const live = rows.map((r) => { r.value = riskAt(r); return r; }).filter((r) => r.value !== null).sort((a, b) => b.value - a.value || a.i - b.i);
    rows.forEach((r) => { r.rank = 99; });
    const latest = isLatest();
    const x0 = compact ? 0 : 44 + Math.min(420, W * 0.325), barW = compact ? W : (W - 144 - x0) * 0.98;
    live.slice(0, MAX_ROWS).forEach((r, i) => {
      r.rank = i;
      r.goal = i * pitch;
      const thick = hover === r ? 16 : 8, len = Math.max(4, r.value * barW);
      paint(r.f, x0 + len / 2, r.goal + (compact ? 45 : 29), len, thick, thick / 2, hover && hover !== r ? 0.3 : 1, r.value >= HOT ? 1 : 0);
      setText(r.n, String(i + 1));
      if (!countAt) setText(r.score, r.value.toFixed(2));
      const d = r.first && (latest || r.first.at <= now) ? r.value - r.first.risk : 0;
      const text = Math.abs(d) < 0.005 ? '' : `${d > 0 ? '↑' : '↓'} ${Math.abs(d).toFixed(2)}`;
      setText(r.delta, text);
      if (!playing && !dragging) {
        const label = `${i + 1}, ${r.f.path}, risk ${r.value.toFixed(2)}${text ? `, ${d > 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(2)} since first scored` : ''}. Show why`;
        if (r.label !== label) { r.label = label; r.el.setAttribute('aria-label', label); }
      }
      r.el.classList.toggle('rk-dim', !!hover && hover !== r);
    });
    keyEl.classList.toggle('rk-off', !rows.some((r) => r.t.trend_delta !== null && r.t.trend_delta !== undefined && (r.t.trend || []).length > 1));
    const best = new Set(live.slice(0, MAX_ROWS).map((r) => r.f));
    const value = new Map(rows.map((r) => [r.f, r.value]));
    const rest = files.filter((f) => !best.has(f));
    const scoreOf = (f) => (latest ? f.risk : value.get(f) ?? null);
    const known = rest.filter((f) => scoreOf(f) !== null).sort((a, b) => scoreOf(b) - scoreOf(a) || a.i - b.i);
    const unknown = rest.filter((f) => scoreOf(f) === null);
    const gap = Math.min(15.7, (W - 4) / Math.max(1, rest.length - 1)), width = Math.min(3, Math.max(1, gap * 0.5));
    const base = H - 34, dim = hover ? 0.25 : 0.75;
    known.concat(unknown).forEach((f, i) => {
      const v = scoreOf(f), x = 2 + i * gap;
      if (v === null) paint(f, x, base - 1.5, width, 3, width / 2, value.has(f) ? 0 : hover ? 0.2 : 0.5, 0);
      else { const h = 4 + v * 68; paint(f, x, base - h / 2, width, h, width / 2, dim, v >= HOT ? 1 : 0); }
    });
    const left = known.length;
    let note = '';
    if (rest.length && latest) note = capped ? `The next ${left} riskiest files` : left === 1 ? 'The other file' : `The other ${left} files`;
    else if (rest.length) note = `${left ? `${plural(left, 'more file')} scored then. ` : ''}Dots: past not measured`;
    setText(restEl, note);
    if (!playing && !dragging && !rowsEl.contains(document.activeElement)) {
      const order = live.slice(0, MAX_ROWS);
      const shown = [...rowsEl.children].slice(0, order.length);
      if (order.some((r, i) => shown[i] !== r.el)) order.slice().reverse().forEach((r) => rowsEl.prepend(r.el));
    }
  }

  function layoutDetail() {
    const reasons = current.t.reasons || [];
    const own = capped || !hasSize ? -1 : reasons.findIndex((r) => r.feature === 'loc');
    current.host = Math.max(0, own);
    const s = scales[current.host];
    if (!s) { files.forEach((f) => { f.cg.a = 0; }); return; }
    const n = files.length, gap = s.w / Math.max(1, n - 1), width = Math.min(3, Math.max(1, gap * 0.45));
    const me = current.f;
    let order;
    if (own >= 0) order = [...files].sort((a, b) => a.loc - b.loc || (a === me ? 1 : b === me ? -1 : a.i - b.i));
    else { order = files.filter((f) => f !== me); order.splice(slot(reasons[0], n), 0, me); }
    const most = order[n - 1].loc;
    order.forEach((f, i) => {
      const h = own >= 0 ? 6 + Math.sqrt(f.loc / most) * (s.h - 8) : f === me ? 46 : 14;
      paint(f, s.x + (n > 1 ? i * gap : 0), s.y - h / 2, f === me ? 6 : width, h, width / 2, f === me ? 1 : 0.42, f === me ? 1 : 0);
    });
  }

  const slot = (reason, n) => M.clamp(Math.round((n - 1) * reason.percentile), 0, n - 1);

  function snapFile(f) {
    Object.assign(f.p, f.pg);
    Object.assign(f.c, f.cg);
    for (const k in f.pv) f.pv[k] = 0;
    f.cv.a = f.cv.m = 0;
    f.at = 0;
  }
  function snap() {
    files.forEach(snapFile);
    countAt = 0;
    rows.forEach((r) => {
      r.v = 0;
      if (r.show) { r.y = r.goal; r.onAt = 0; setText(r.score, r.value.toFixed(2)); }
    });
    detailAt = -1e9;
  }

  function fit() {
    if (!box || !W) return;
    draw(performance.now());
  }

  function drawScales(g, t) {
    if (scene !== 'detail') return false;
    const reasons = current.t.reasons || [], n = Math.min(files.length, 120);
    let moving = false;
    scales.forEach((s, j) => {
      if (j === current.host) return;
      const k = M.progress(t, detailAt + 300 + j * 140, 700), gap = s.w / Math.max(1, n - 1), width = Math.min(3, Math.max(1, gap * 0.45)), me = slot(reasons[j], n);
      if (k < 1) moving = true;
      g.fillStyle = ink;
      g.globalAlpha = 0.42;
      for (let i = 0; i < n; i++) {
        const h = 14 * M.clamp(k * 2.2 - i / n * 1.2, 0, 1);
        if (i !== me && h) g.fillRect(s.x + i * gap - width / 2, s.y - h, width, h);
      }
      const h = 46 * M.outCubic(M.clamp(k * 2.2 - me / n * 1.2, 0, 1));
      g.fillStyle = red;
      g.globalAlpha = 1;
      g.fillRect(s.x + (n > 1 ? me * gap : 0) - 3, s.y - h, 6, h);
    });
    return moving;
  }

  function draw(t) {
    let g = box.g, moving = false;
    g.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
    g.clearRect(0, 0, box.w, box.h);
    g.translate(BLEED, lift);
    if (overlay) {
      g = overlay.g;
      g.setTransform(overlay.dpr, 0, 0, overlay.dpr, 0, 0);
      g.clearRect(0, 0, overlay.w, overlay.h);
      g.translate(overlay.x, overlay.y);
    }
    for (const f of files) {
      const a = f.c.a;
      if (a < 0.01) continue;
      const { x, y, q } = f.p, w = Math.max(0.5, f.p.w), h = Math.max(0.5, f.p.h), m = M.clamp(f.c.m, 0, 1);
      g.globalAlpha = Math.min(1, a) * (0.86 + 0.14 * m);
      g.fillStyle = shades[Math.round(m * SHADES)];
      g.beginPath();
      g.roundRect(x - w / 2, y - h / 2, w, h, M.clamp(q, 0, Math.min(w, h) / 2));
      g.fill();
    }
    if (scan) {
      g.globalAlpha = 1;
      g.fillStyle = ink;
      g.fillRect(scan.x, 0, 1.5, fieldH - 84);
    }
    moving = drawScales(g, t);
    g.globalAlpha = 1;
    return moving;
  }

  function tick(t, dt) {
    if (!W || !data) return false;
    if (intro) runIntro(t);
    if (playing && !still()) {
      now = Math.min(T1, now + dt * (T1 - T0) / 8);
      if (now >= T1) stopPlay();
      dirty = true;
      knob();
    }
    if (dirty) layout();
    if (still()) snap();
    let moving = playing || !!intro;
    for (const f of files) {
      if (t < f.at) { moving = true; continue; }
      if (M.spring(f.p, f.pv, f.pg, dt)) moving = true;
      if (M.spring(f.c, f.cv, f.cg, dt, 90, 19)) moving = true;
    }
    if (countAt) {
      const k = M.outCubic(M.progress(t, countAt, 800));
      rows.forEach((r) => { if (r.show) setText(r.score, (r.value * k).toFixed(2)); });
      if (k >= 1) countAt = 0; else moving = true;
    }
    for (const r of rows) {
      if (!r.show) continue;
      if (!r.on) {
        if (t < r.onAt) { moving = true; continue; }
        r.on = true;
        r.y = r.goal;
        r.v = 0;
        r.el.classList.add('rk-on');
      }
      for (let z = 0; z < 2; z++) { r.v += ((r.goal - r.y) * 150 - r.v * 21) * dt / 2; r.y += r.v * dt / 2; }
      if (Math.abs(r.goal - r.y) < 0.05 && Math.abs(r.v) < 0.05) r.y = r.goal; else moving = true;
      const y = Math.round(r.y * 10) / 10;
      if (y !== r.wrote) { r.wrote = y; r.el.style.transform = `translateY(${y}px)`; }
    }
    if (overlay && t > overlay.until && files.every((f) => f.p.y - f.p.h / 2 > -lift && f.p.y + f.p.h / 2 < H + 4 && f.p.x - f.p.w / 2 > -BLEED && f.p.x + f.p.w / 2 < W + BLEED)) dropOverlay();
    if (draw(t)) moving = true;
    return moving || !!overlay;
  }

  function go(name, delay) {
    scene = name;
    const t = performance.now();
    files.forEach((f, i) => { f.at = delay ? t + delay(f, i) : 0; });
    stage.classList.toggle('rk-field', name === 'field');
    stage.classList.toggle('rk-ranked', name === 'rank');
    stage.classList.toggle('rk-open', name === 'detail');
    aside.classList.toggle('rk-ready', name === 'rank');
    layout();
    if (still()) { snap(); fit(); }
    loop.wake();
  }

  function toRank(first) {
    current = null;
    const t = performance.now(), place = new Map(rows.map((r) => [r.f, r.i]));
    countAt = first && !still() ? t + 450 : 0;
    rows.forEach((r) => { r.onAt = still() ? 0 : t + (first ? 420 : 220) + Math.min(r.i, 8) * (first ? 65 : 30); });
    const step = Math.min(6, 420 / Math.max(1, files.length));
    go('rank', still() ? null : (f, i) => (place.has(f) && place.get(f) < MAX_ROWS ? place.get(f) * (first ? 70 : 20) : (first ? 220 : 60) + i * step));
    measure();
    knob();
  }

  const SKIP = ['pointerdown', 'keydown', 'wheel', 'touchmove'];
  const skip = () => { if (intro) finishIntro(); };
  const skipScroll = () => { if (intro && Math.abs(scrollY - intro.y) > 8) { dropOverlay(); finishIntro(); } };

  function startIntro(shapes) {
    stopIntro();
    stopPlay();
    dropOverlay();
    now = T1;
    knob();
    const from = new Map((shapes || []).filter((s) => s && Number.isFinite(s.x) && Number.isFinite(s.y)).map((s) => [displayPath(s.file_path), s]));
    const handed = from.size > 0;
    const at = offset(stage), ox = at.x - scrollX, oy = at.y - scrollY;
    files.forEach((f) => {
      const s = from.get(f.path);
      for (const k in f.pv) f.pv[k] = 0;
      f.cv.a = f.cv.m = 0;
      if (s) {
        Object.assign(f.p, { x: s.x - ox, y: s.y - oy, w: s.w, h: s.h, q: Math.min(s.w, s.h) * 0.16 });
        f.c.a = 1;
        f.c.m = M.clamp(Number(s.hot) || 0, 0, 1);
      } else {
        Object.assign(f.p, { x: f.fx, y: f.fy + 24, w: 0, h: 0, q: 0 });
        f.c.a = f.c.m = 0;
      }
      f.hot = handed ? heat(f.risk) : 0;
    });
    if (handed) openOverlay(ox, oy);
    intro = { start: 0, handed, step: 0, y: scrollY };
    setStatus(capped ? `The ${files.length} riskiest files` : plural(files.length, 'file'), hasSize ? `Bigger circle, more code.${handed ? ' Redder means riskier.' : ''}` : handed ? 'Redder means riskier.' : '');
    const cx = W / 2, cy = fieldH / 2, far = Math.hypot(cx, cy) || 1;
    go('field', (f) => Math.hypot(f.fx - cx, f.fy - cy) / far * (handed ? 260 : 620));
    fit();
    SKIP.forEach((type) => addEventListener(type, skip, { passive: true, capture: true }));
    addEventListener('scroll', skipScroll, { passive: true });
  }
  function setStatus(head, sub) {
    statusEl.innerHTML = `<b>${escapeHtml(head)}</b><span>${escapeHtml(sub)}</span>`;
  }
  function stopIntro() {
    intro = null;
    scan = null;
    SKIP.forEach((type) => removeEventListener(type, skip, { capture: true }));
    removeEventListener('scroll', skipScroll);
  }
  function finishIntro() {
    stopIntro();
    toRank(true);
  }
  function runIntro(t) {
    if (!intro.start) intro.start = t;
    const e = t - intro.start;
    if (intro.handed) { if (e > 1750) finishIntro(); return; }
    if (e > 1450 && !intro.step) { intro.step = 1; setStatus('Looking for the next bug', 'Redder means riskier.'); }
    if (e > 1500 && e < 3250) {
      const x0 = Math.min(...files.map((f) => f.fx - f.fr)) - 16, x1 = Math.max(...files.map((f) => f.fx + f.fr)) + 16;
      if (!intro.x1) { intro.x0 = x0; intro.x1 = x1; }
      const x = intro.x0 + (intro.x1 - intro.x0) * M.inOut(M.progress(e, 1500, 1750));
      scan = { x };
      files.forEach((f) => { if (!f.hot && f.fx < x) f.hot = heat(f.risk); });
      dirty = true;
    } else if (e >= 3250 && scan) {
      scan = null;
      files.forEach((f) => { f.hot = heat(f.risk); });
      dirty = true;
    }
    if (e > 3850) finishIntro();
  }

  function openOverlay(x, y) {
    const el = document.createElement('canvas'), dpr = Math.min(2, Math.max(1, devicePixelRatio || 1));
    el.className = 'rk-overlay';
    el.setAttribute('aria-hidden', 'true');
    el.width = Math.round(innerWidth * dpr);
    el.height = Math.round(innerHeight * dpr);
    document.body.append(el);
    overlay = { el, g: el.getContext('2d'), dpr, w: innerWidth, h: innerHeight, x, y, until: performance.now() + 1300 };
  }
  function dropOverlay() {
    if (!overlay) return;
    overlay.el.remove();
    overlay = null;
  }

  function setHover(r) {
    if (hover === r || scene !== 'rank') return;
    hover = r;
    dirty = true;
    loop.wake();
  }

  let lastKnob = -1;
  function knob() {
    if (!dates.length) return;
    const k = M.clamp((now - T0) / (T1 - T0), 0, 1), x = Math.round(k * trackW * 10) / 10;
    if (x !== lastKnob) { lastKnob = x; knobEl.style.transform = `translateX(${x}px)`; }
    const latest = isLatest(), marked = dates.some((d) => Math.abs(d - now) < 2 * DAY);
    const word = month(now);
    setText(noteEl, latest ? `Drag back to ${new Date(T0).getUTCFullYear()}. Values between the marks are interpolated.`
      : `${word}. How ${rows.length === 1 ? 'today’s riskiest file' : `today’s ${rows.length} riskiest files`} ranked then${marked ? '.' : ', interpolated.'}`);
    const value = String(Math.round(k * 100)), text = latest ? `${word}, latest` : marked ? word : `${word}, interpolated`;
    if (trackEl._v !== value + text) { trackEl._v = value + text; trackEl.setAttribute('aria-valuenow', value); trackEl.setAttribute('aria-valuetext', text); }
  }
  function setNow(t) {
    now = M.clamp(t, T0, T1);
    dirty = true;
    knob();
    loop.wake();
  }
  function showPlaying(on) {
    playEl.firstElementChild.innerHTML = on ? PAUSE : PLAY;
    playEl.setAttribute('aria-label', on ? 'Pause the replay' : 'Replay the risk history');
  }
  function stopPlay() {
    clearTimeout(stepTimer);
    if (!playing) return;
    playing = false;
    dirty = true;
    showPlaying(false);
  }
  function stepPlay() {
    if (!playing) return;
    if (!still()) { loop.wake(); return; }
    const next = dates.find((d) => d > now + DAY);
    if (next === undefined) { stopPlay(); loop.wake(); return; }
    setNow(next);
    stepTimer = setTimeout(stepPlay, 1100);
  }
  playEl.addEventListener('click', () => {
    if (scene !== 'rank' || !dates.length) return;
    if (playing) { stopPlay(); loop.wake(); return; }
    hover = null;
    if (now >= T1) setNow(T0);
    playing = true;
    showPlaying(true);
    if (still()) stepTimer = setTimeout(stepPlay, 1100); else loop.wake();
  });

  let trackLeft = 0;
  const dragTo = (e) => setNow(T0 + M.clamp((e.clientX - trackLeft) / (trackW || 1), 0, 1) * (T1 - T0));
  trackEl.addEventListener('pointerdown', (e) => {
    if (scene !== 'rank' || e.button) return;
    stopPlay();
    trackLeft = trackEl.getBoundingClientRect().left;
    trackEl.setPointerCapture(e.pointerId);
    dragging = true;
    hover = null;
    dragTo(e);
  });
  trackEl.addEventListener('pointermove', (e) => { if (dragging) dragTo(e); });
  const endDrag = () => { if (dragging) { dragging = false; dirty = true; loop.wake(); } };
  trackEl.addEventListener('pointerup', endDrag);
  trackEl.addEventListener('pointercancel', endDrag);
  trackEl.addEventListener('keydown', (e) => {
    const unit = (T1 - T0) / 40;
    const to = { ArrowLeft: now - unit, ArrowDown: now - unit, ArrowRight: now + unit, ArrowUp: now + unit, Home: T0, End: T1,
      PageUp: dates.find((d) => d > now + DAY) ?? T1, PageDown: [...dates].reverse().find((d) => d < now - DAY) ?? T0 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    stopPlay();
    setNow(to);
  });

  function reasonText(r) {
    const v = r.value, shown = v >= 100 || Number.isInteger(v) ? Math.round(v).toLocaleString('en') : String(Number(v.toFixed(1)));
    if (COUNTED[r.feature]) return `${shown} ${COUNTED[r.feature][shown === '1' ? 0 : 1]}`;
    const label = String(r.label);
    return `${label[0].toUpperCase()}${label.slice(1)} ${shown}`;
  }
  function standing(r) {
    const n = capped || !hasSize ? 0 : files.length;
    const above = n > 1 ? M.clamp((r.percentile * n - 1) / (n - 1), 0, 1) : r.percentile;
    if (above >= 0.995) return 'highest of all files';
    if (above >= 0.5) return `higher than ${Math.floor(above * 100 + 1e-6)}% of files`;
    if (above <= 0.005) return 'lowest of all files';
    return `lower than ${Math.floor((1 - above) * 100 + 1e-6)}% of files`;
  }

  function open(r) {
    if (scene !== 'rank' || !r) return;
    stopPlay();
    hover = null;
    now = T1;
    knob();
    layout();
    countAt = 0;
    current = r;
    returnY = scrollY;
    const reasons = r.t.reasons || [], n = reasons.length;
    nameEl.innerHTML = pathHtml(r.f.path);
    nameEl.title = r.f.path;
    bigEl.lastElementChild.textContent = `Risk ${r.f.risk.toFixed(2)}`;
    bigEl.classList.toggle('rk-hot', r.f.risk >= HOT);
    aboutEl.textContent = `Chance that this file needs a bug fix in the next ${span(data.horizon_days)}. ` +
      (n > 1 ? `These ${n === 2 ? 'two' : n === 3 ? 'three' : n} things raise it the most.` : n ? 'This raises it the most.' : 'No single measurement raises it much.');
    whysEl.innerHTML = reasons.map((x) => `<li><p><b>${escapeHtml(reasonText(x))}</b> <span>${standing(x)}</span></p><div class="rk-scale"></div></li>`).join('');
    hintEl.hidden = !n;
    detailAt = performance.now();
    const t = detailAt, big = bigEl.firstElementChild;
    scene = 'detail';
    stage.classList.add('rk-open');
    readScales();
    go('detail', still() ? null : (f) => (f === r.f ? 0 : 60 + f.i * Math.min(4, 360 / files.length)));
    measure();
    if (still()) big.textContent = r.f.risk.toFixed(2);
    else (function step(at) {
      if (current !== r) return;
      const k = M.progress(at, t, 900);
      setText(big, (r.f.risk * M.outQuart(k)).toFixed(2));
      if (k < 1) requestAnimationFrame(step);
    })(t);
    if (returnY > 40) scrollTo({ top: 0, behavior: 'instant' });
    backEl.focus({ preventScroll: true });
  }
  function back() {
    if (scene !== 'detail') return;
    const r = current;
    toRank(false);
    r.el.classList.add('rk-on');
    if (returnY > 40) scrollTo({ top: returnY, behavior: 'instant' });
    r.el.focus({ preventScroll: true });
    if (hover) { hover = null; dirty = true; }
  }
  backEl.addEventListener('click', back);
  askEl.addEventListener('click', () => { if (current) openRecommendation(current.f.raw); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || scene !== 'detail' || !stage.offsetParent || !recModal.hidden || document.getElementById('sidebar').classList.contains('open')) return;
    back();
  }, true);

  readColors();
  const loop = M.loop(stage, tick);
  const box = M.canvas(canvas, () => requestAnimationFrame(fit));
  const watch = new ResizeObserver(measure);
  watch.observe(stage);
  watch.observe(titleRow);
  addEventListener('resize', measure);
  M.onTheme(() => { readColors(); fit(); loop.wake(); });

  document.addEventListener('evo:data', (e) => { if (e.detail && e.detail !== data) build(e.detail); });
  document.addEventListener('evo:view', () => { stopPlay(); dropOverlay(); if (intro) finishIntro(); });
  document.addEventListener('evo:enter', (e) => {
    const d = e.detail || {};
    if (d.view !== 'risk') { stopPlay(); dropOverlay(); if (intro) { stopIntro(); toRank(false); } return; }
    if (d.data && d.data !== data) build(d.data);
    if (!data || !files.length) return;
    measure();
    const shapes = Array.isArray(d.shapes) && d.shapes.length ? d.shapes : null;
    if (intro && !d.first && !shapes) return;
    if ((d.first || shapes) && !still()) { startIntro(shapes); return; }
    now = T1;
    toRank(false);
    snap();
    rows.forEach((r) => { r.onAt = 0; });
    fit();
    loop.wake();
  });

  window.EvoRanking = {
    HOT,
    isRisky: (risk) => risk >= HOT,
    open: (path) => { if (intro) finishIntro(); open(rows.find((r) => r.f.raw === path || r.f.path === displayPath(path))); },
    back,
  };
})();
