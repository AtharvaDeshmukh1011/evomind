const prStatus = document.getElementById('prStatus');
const prResult = document.getElementById('prResult');

(() => {
  const M = window.EvoMotion;
  const $ = (id) => document.getElementById(id);
  const input = $('prNumber'), button = $('prBtn'), label = button.querySelector('.pr-btn-label');
  const say = $('prSay'), sub = $('prSub'), canvas = $('prCanvas');
  const HIGH = 0.5, SKY = 90, FALL = 280, ERASE = 420, MERGE = 460;
  const isScored = (f) => f.risk_score !== null && f.risk_score !== undefined;
  const slashed = (p) => escapeHtml(displayPath(p)).replace(/\//g, '/<wbr>');
  const splitPath = (p) => {
    const full = displayPath(p), cut = full.lastIndexOf('/') + 1;
    return `<span class="dir">${slashed(full.slice(0, cut))}</span>${escapeHtml(full.slice(cut))}`;
  };

  let colors = M.colors();
  let built = null, ticket = 0;
  let mode = 'example', marks = [], ghosts = [], hover = -1;
  let head = 0, tail = 0, eraseAt = 0, runAt = 0, runFrom = 0, mergeAt = 0, lastDrop = 0;
  const geo = { ready: false };
  const knot = { r: 0 }, knotV = { r: 0 };
  const still = () => M.reduce || M.paused;

  function layout(box) {
    const { w, h } = box;
    const inset = Math.max(8, w * 0.035), curve = Math.min(160, w * 0.14);
    const mainY = h - 22, branchY = mainY - (w < 600 ? 74 : 92);
    Object.assign(geo, { ready: true, w, h, mainY, branchY, fork: inset, a: inset + curve, b: w - inset - curve, end: w - inset });
    geo.room = branchY - SKY - (w < 600 ? 34 : 44);
    geo.hold = geo.a + (geo.b - geo.a) * 0.3;
    place();
    if (geo.width !== w) {
      const settled = head > 0;
      if (settled && mode !== 'loading' && !runAt) head = w;
      geo.width = w;
    }
  }

  function place() {
    if (!geo.ready) return;
    const span = geo.b - geo.a, n = marks.length;
    const slot = n ? Math.min(geo.w < 600 ? 90 : 250, span / n) : span;
    const from = (geo.a + geo.b) / 2 - (slot * (n - 1)) / 2;
    geo.slot = slot;
    geo.rise = geo.room / M.clamp(Math.max(0, ...marks.map((m) => m.risk || 0)) + 0.06, 0.66, 1);
    marks.forEach((m, i) => {
      m.x = from + slot * i;
      m.w = M.clamp(slot * 0.42, 1.4, geo.w < 600 ? 14 : 26);
      m.h = m.scored ? Math.max(3, m.risk * geo.rise) : 0;
    });
  }

  const box = M.canvas(canvas, (b) => { layout(b); if (loop) loop.wake(); });
  let loop = null;

  function toMarks(files, outline) {
    return files.map((f, i) => ({
      path: displayPath(f.path), risk: f.risk_score, scored: isScored(f), hot: isScored(f) && f.risk_score >= HIGH,
      outline, i, x: 0, w: 0, h: 0, at: 0, landed: 0, s: { y: 0 }, v: { y: 0 }, look: { a: 1 }, lookV: { a: 0 },
    }));
  }

  function settle() {
    ghosts = [];
    tail = 0;
    eraseAt = runAt = mergeAt = 0;
    marks.forEach((m) => { m.at = m.landed = -1e6; m.s.y = m.v.y = 0; });
    head = mode === 'loading' ? geo.hold : geo.w;
    knot.r = mode === 'loading' ? 0 : 1;
    knotV.r = 0;
  }

  function run(now) {
    marks.forEach((m) => { m.at = m.landed = 0; });
    runAt = now;
    runFrom = Math.max(geo.fork || 0, head >= (geo.w || 1) ? 0 : head);
    mergeAt = 0;
    lastDrop = 0;
    knot.r = knotV.r = 0;
  }

  function advance(now, dt) {
    if (still()) { settle(); return false; }
    let busy = false;
    if (eraseAt) {
      const k = M.progress(now, eraseAt, ERASE);
      tail = geo.w * M.inOut(k);
      if (k < 1) busy = true;
      else { eraseAt = 0; tail = 0; head = geo.fork; knot.r = 0; if (runAt) run(now); }
    }
    if (!eraseAt && mode === 'loading') {
      head += (geo.hold - head) * (1 - Math.exp(-dt / 0.9));
      if (geo.hold - head > 0.3) busy = true;
    }
    if (!eraseAt && runAt) {
      busy = true;
      const n = marks.length, gap = Math.min(110, 950 / Math.max(1, n));
      const k = M.progress(now, runAt, M.clamp(n * 90 + 350, 550, 1150));
      if (!mergeAt) head = runFrom + (geo.b - runFrom) * M.inOut(k);
      for (const m of marks) {
        if (m.at || head < m.x) continue;
        m.at = Math.max(now, lastDrop ? lastDrop + gap : now);
        lastDrop = m.at;
      }
      if (!mergeAt && k === 1 && marks.every((m) => m.landed)) mergeAt = now;
      if (mergeAt) {
        const q = M.progress(now, mergeAt, MERGE);
        head = geo.b + (geo.w - geo.b) * M.inOut(q);
        if (q === 1) { runAt = 0; head = geo.w; }
      }
    }
    if (head >= geo.end && !eraseAt && mode !== 'loading' && M.spring(knot, knotV, { r: 1 }, dt, 260, 18)) busy = true;
    const weight = Math.min(1, 7 / Math.max(1, marks.length));
    for (const m of marks) {
      if (m.at && !m.landed && now >= m.at + FALL) { m.landed = now; m.v.y += (m.scored ? 130 + m.risk * 420 : 70) * weight; }
      if (m.landed && M.spring(m.s, m.v, { y: 0 }, dt, 250, 12)) busy = true;
      if (m.landed && now - m.landed < 320) busy = true;
      if (M.spring(m.look, m.lookV, { a: hover < 0 || hover === m.i ? 1 : 0.22 }, dt, 260, 32)) busy = true;
    }
    ghosts = ghosts.filter((m) => now - m.gone < 380);
    if (ghosts.length) busy = true;
    return busy;
  }

  function lineY(x) {
    const { fork, a, b, end, mainY, branchY } = geo;
    const ease = (k) => k * k * (3 - 2 * k);
    let k = 1;
    if (x < a) k = ease(M.clamp((x - fork) / (a - fork), 0, 1));
    else if (x > b) k = ease(M.clamp((end - x) / (end - b), 0, 1));
    let y = mainY + (branchY - mainY) * k;
    for (const m of marks) if (Math.abs(m.s.y) > 0.05) y += m.s.y * k * Math.exp(-(((x - m.x) / 75) ** 2));
    return y;
  }

  function fit(g, text, max) {
    if (g.measureText(text).width <= max) return text;
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (g.measureText(`…${text.slice(-mid)}`).width <= max) lo = mid; else hi = mid - 1;
    }
    return `…${text.slice(-Math.max(1, lo))}`;
  }

  function drawMark(g, m, now, lift = 0, fade = 1) {
    const k = m.at ? M.progress(now, m.at, FALL) : 0;
    if (!m.at || now < m.at || fade <= 0) return;
    const drop = -(1 - k * k) * 130 - lift;
    const y = lineY(m.x) + drop;
    const alpha = Math.min(1, k * 2.2) * fade * m.look.a;
    const tone = m.hot ? colors.red : colors.ink;
    if (!m.scored) {
      const r = M.clamp(geo.slot * 0.3, 1.5, 7);
      g.globalAlpha = alpha;
      g.beginPath();
      g.arc(m.x, y, r, 0, Math.PI * 2);
      g.fillStyle = M.css(colors.paper);
      g.fill();
      g.lineWidth = Math.min(2, r * 0.6);
      g.strokeStyle = M.css(colors.ink);
      g.stroke();
    } else {
      const radius = Math.min(4, m.w / 2);
      g.globalAlpha = alpha;
      g.beginPath();
      if (m.outline) {
        g.roundRect(m.x - m.w / 2 + 0.75, y - m.h, m.w - 1.5, m.h - 1.5, radius);
        g.lineWidth = 1.5;
        g.strokeStyle = M.css(tone);
        g.stroke();
      } else {
        g.roundRect(m.x - m.w / 2, y - m.h, m.w, m.h, [radius, radius, 0, 0]);
        g.fillStyle = M.css(tone, m.hot ? 1 : 0.86);
        g.fill();
      }
    }
    if (!m.landed) return;
    const shown = M.progress(now, m.landed, 300) * fade * m.look.a;
    const slot = geo.slot, own = hover === m.i;
    g.textAlign = 'center';
    g.globalAlpha = shown;
    if (m.scored && (slot >= 34 || own)) {
      g.font = `500 ${slot >= 64 || own ? 20 : 13}px Inter, sans-serif`;
      g.fillStyle = M.css(tone);
      g.fillText(m.risk.toFixed(2), m.x, y - m.h - 12);
    }
    if (own && slot < 150) return;
    if (slot >= 150) {
      g.font = '500 14px "JetBrains Mono", monospace';
      const short = m.path.split('/').slice(-2).join('/');
      const name = g.measureText(short).width <= slot - 22 ? short : m.path.split('/').pop();
      g.fillStyle = M.css(colors.ink);
      g.fillText(fit(g, name, slot - 22), m.x, geo.branchY + 32);
    } else if (slot >= 20) {
      g.font = '400 13px Inter, sans-serif';
      g.fillStyle = M.css(colors.soft);
      g.fillText(String(m.i + 1), m.x, geo.branchY + 30);
    }
  }

  function draw(now, dt) {
    if (!geo.ready) return false;
    const busy = advance(now, dt);
    const { g, w, h } = box;
    const { fork, a, b, end, mainY, branchY, rise } = geo;
    g.clearRect(0, 0, w, h);
    g.lineCap = 'round';
    g.lineJoin = 'round';

    g.globalAlpha = 1;
    g.lineWidth = 2;
    g.strokeStyle = M.css(colors.ink, 0.24);
    g.beginPath();
    g.moveTo(1, mainY);
    g.lineTo(w - 1, mainY);
    g.stroke();

    const seen = marks.some((m) => m.scored) ? Math.max(0, ...marks.map((m) => (m.landed ? M.progress(now, m.landed, 300) : 0))) : 0;
    if (seen) {
      const y = branchY - rise * HIGH;
      g.globalAlpha = seen;
      g.lineWidth = 1;
      g.setLineDash([2, 6]);
      g.strokeStyle = M.css(colors.ink, 0.42);
      g.beginPath();
      g.moveTo(1, y);
      g.lineTo(w - 1, y);
      g.stroke();
      g.setLineDash([]);
      g.font = '400 13px Inter, sans-serif';
      g.fillStyle = M.css(colors.soft);
      g.textAlign = 'left';
      g.fillText(w < 600 ? '0.50' : '0.50 and above is high risk', 1, y - 9);
    }

    const from = Math.max(fork, tail), to = Math.min(end, head);
    if (to > from) {
      g.globalAlpha = 1;
      g.lineWidth = 3;
      g.strokeStyle = M.css(colors.ink);
      if (mode === 'example') g.lineWidth = 2;
      g.beginPath();
      g.moveTo(from, lineY(from));
      for (let x = from + 4; x < to; x += 4) g.lineTo(x, lineY(x));
      g.lineTo(to, lineY(to));
      g.stroke();
    }
    const dot = (x, y, r) => { if (r > 0.1) { g.globalAlpha = 1; g.fillStyle = M.css(colors.ink); g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); } };
    dot(fork, mainY, 5.5);
    if (to > fork && to < end) dot(to, lineY(to), 4.5);
    dot(end, mainY, 5.5 * Math.max(0, knot.r));

    for (const m of ghosts) {
      const k = M.outCubic(M.progress(now, m.gone, 360));
      drawMark(g, m, now, k * 46, 1 - k);
    }
    for (const m of marks) drawMark(g, m, now);

    const own = marks[hover];
    if (own && own.landed && geo.slot < 150) {
      g.font = '500 14px "JetBrains Mono", monospace';
      g.textAlign = 'center';
      const name = fit(g, own.path, w - 24), half = g.measureText(name).width / 2;
      const x = M.clamp(own.x, half + 4, w - half - 4);
      g.globalAlpha = own.look.a;
      g.fillStyle = M.css(colors.paper);
      g.fillRect(x - half - 10, branchY + 14, half * 2 + 20, 26);
      g.fillStyle = M.css(colors.ink);
      g.fillText(name, x, branchY + 32);
    }
    g.globalAlpha = 1;
    return busy;
  }

  loop = M.loop(canvas, draw);

  function show(files, nextMode, play) {
    const now = performance.now();
    if (marks.length && mode !== 'loading') ghosts = marks.map((m) => ({ ...m, gone: now }));
    mode = nextMode;
    marks = toMarks(files, nextMode === 'example');
    hover = -1;
    canvas.classList.toggle('flat', !marks.some((m) => m.scored));
    place();
    if (play && !still()) {
      if (head >= (geo.w || Infinity) && !eraseAt) eraseAt = now;
      run(now);
    } else settle();
    loop.wake();
  }

  function wait() {
    const now = performance.now();
    ghosts = marks.map((m) => ({ ...m, gone: now }));
    marks = [];
    mode = 'loading';
    hover = -1;
    canvas.classList.remove('flat');
    runAt = mergeAt = 0;
    if (still()) settle();
    else eraseAt = now;
    loop.wake();
  }

  const WORDS = { 1: 'this file', 2: 'these two files', 3: 'these three files' };
  const RIDER = { 1: 'the only file scored', 2: 'the two files scored', 3: 'the three riskiest files' };
  function showExample(data, play) {
    built = data;
    const top = (data.top_risk_files || []).slice(0, 3).map((f) => ({ path: f.file_path, risk_score: f.risk_score }));
    say.textContent = top.length ? `If a pull request touched ${WORDS[top.length]}` : 'No example to draw';
    sub.textContent = top.length
      ? `An example, not a real pull request. It uses ${RIDER[top.length]} in this analysis.`
      : 'This analysis scored no files.';
    prResult.innerHTML = top.length
      ? `<ol class="pr-example">${top.map((f, i) => `<li data-mark="${i}"><span class="n num">${i + 1}</span><span class="pr-path">${splitPath(f.path)}</span><span class="pr-score num${f.risk_score >= HIGH ? ' high' : ''}">${f.risk_score.toFixed(3)}</span></li>`).join('')}</ol>`
      : '';
    show(top, 'example', play);
  }

  function reasonList(reasons) {
    if (!reasons || !reasons.length) return '';
    return `<ul class="pr-why">${reasons.map((r) => {
      const top = Math.max(1, Math.round((1 - r.percentile) * 100));
      return `<li>${escapeHtml(r.label)} <b class="num">${formatValue(r.value)}</b>, top ${top}%, <span class="num" data-tip="If this were typical for the repository,\nrisk would fall by ${r.impact.toFixed(3)}">+${r.impact.toFixed(2)} risk</span></li>`;
    }).join('')}</ul>`;
  }

  function trendWords(delta) {
    if (delta === null || delta === undefined) return 'No trend yet';
    if (delta > 0.02) return `+${delta.toFixed(2)}`;
    if (delta < -0.02) return `−${Math.abs(delta).toFixed(2)}`;
    return 'Steady';
  }

  const fileNote = (f) => escapeHtml(String(f.note || '').replace(/\s*—\s*/g, ', '));
  const change = (f) => (f.status && f.status !== 'modified' ? ` <span class="pr-change">${escapeHtml(f.status)}</span>` : '');

  function showReport(data) {
    const scored = data.files.filter(isScored);
    const unscored = data.files.filter((f) => !isScored(f));
    const files = [...scored, ...unscored];
    const high = data.high_risk_count;
    say.innerHTML = high
      ? `This pull request touches <b>${plural(high, 'high-risk file')}</b> (Serious or above). Worth a careful review.`
      : scored.length ? 'No high-risk files touched.'
        : files.length ? 'None of the changed files could be scored.' : 'This pull request changes no files.';
    const url = /^https?:\/\//i.test(data.comment_url || '') ? data.comment_url : '';
    sub.innerHTML = url ? `Comment posted: <a href="${escapeHtml(url)}" target="_blank" rel="noopener">view on GitHub</a>` : '';

    const rows = scored.map((f, i) => `<tr data-mark="${i}">
        <td class="n num">${i + 1}</td>
        <td class="file"><span class="pr-path">${splitPath(f.path)}</span>${change(f)}${reasonList(f.reasons)}</td>
        <td class="band">${escapeHtml(bandFor(f.risk_score).label)}</td>
        <td class="trend num">${trendWords(f.trend_delta)}</td>
        <td class="pr-score num${f.risk_score >= HIGH ? ' high' : ''}">${f.risk_score.toFixed(3)}</td>
      </tr>`).join('');
    const table = scored.length
      ? `<table class="pr-table"><thead><tr><th><span class="sr-only">Number</span></th><th>Changed file</th><th>Band</th><th>Trend</th><th>Risk</th></tr></thead><tbody>${rows}</tbody></table>` : '';
    const rest = unscored.length
      ? `<section class="pr-unscored"><h3>Not scored</h3><ol>${unscored.map((f, i) => `<li data-mark="${scored.length + i}"><span class="n num">${scored.length + i + 1}</span><span><span class="pr-path">${splitPath(f.path)}</span>${change(f)}</span><span class="pr-note">${fileNote(f)}</span></li>`).join('')}</ol></section>` : '';
    const model = MODEL_LABEL[data.model_name] || data.model_name;
    const auc = Number.isFinite(data.roc_auc) ? `, ROC-AUC ${data.roc_auc.toFixed(2)}` : '';
    const foot = scored.length
      ? `<p class="pr-foot">Risk is the predicted chance that a file needs a bug fix${model ? `. Model: ${escapeHtml(model)}${auc}` : ''}. It says where to look first. It is not a verdict.</p>` : '';
    prResult.innerHTML = table + rest + foot;
    show(files, 'result', true);
  }

  function status(text) {
    prStatus.hidden = false;
    prStatus.textContent = text;
  }

  function release() {
    button.disabled = false;
    label.textContent = 'Run the check';
  }

  async function check() {
    if (!LIVE) { status(`The pull-request check needs ${LIVE_ONLY}`); return; }
    const number = parseInt(input.value, 10);
    if (!currentRepo) { status('Run an analysis first. The check reuses it.'); return; }
    if (!number || number < 1) { status('Enter a pull request number.'); input.focus(); return; }
    const mine = ++ticket;
    button.disabled = true;
    label.textContent = 'Checking…';
    status(`Fetching the files changed in #${number}…`);
    say.textContent = '';
    sub.textContent = '';
    prResult.innerHTML = '';
    wait();
    try {
      const res = await fetch(`${API}/pr-risk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: currentRepo, pr_number: number, post_comment: $('prPost').checked }),
      });
      const data = await res.json();
      if (mine !== ticket) return;
      if (!res.ok) throw new Error(data.detail || 'Pull request check failed.');
      status(`#${number}: ${plural(data.files.length, 'changed file')}.`);
      showReport(data);
    } catch (err) {
      if (mine !== ticket) return;
      status(err.message);
      if (lastData) showExample(lastData, true);
    } finally {
      if (mine === ticket) release();
    }
  }

  function sizeInput() { input.style.setProperty('--digits', Math.max(4, input.value.length)); }

  button.addEventListener('click', check);
  input.addEventListener('input', sizeInput);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) check(); });

  function setHover(i) {
    if (i === hover) return;
    hover = i;
    prResult.querySelectorAll('[data-mark]').forEach((el) => el.classList.toggle('on', Number(el.dataset.mark) === i));
    loop.wake();
  }
  canvas.addEventListener('pointermove', (e) => {
    const x = e.clientX - canvas.getBoundingClientRect().left;
    let best = -1, near = Math.max(8, Math.min(geo.slot / 2, 60));
    marks.forEach((m, i) => { const d = Math.abs(m.x - x); if (d < near) { near = d; best = i; } });
    setHover(best);
  });
  canvas.addEventListener('pointerleave', () => setHover(-1));
  prResult.addEventListener('pointerover', (e) => { const row = e.target.closest('[data-mark]'); setHover(row ? Number(row.dataset.mark) : -1); });
  prResult.addEventListener('pointerleave', () => setHover(-1));

  function adopt(data, play) {
    ticket++;
    release();
    prStatus.hidden = true;
    showExample(data, play);
  }
  document.addEventListener('evo:data', (e) => { if (e.detail !== built) adopt(e.detail, false); });
  document.addEventListener('evo:enter', (e) => {
    const { view, first, data } = e.detail;
    if (view !== 'pull-requests' || !data) return;
    if (data !== built) adopt(data, false);
    if (first && mode === 'example' && !still()) {
      ghosts = [];
      head = tail = eraseAt = 0;
      run(performance.now());
    }
    loop.wake();
  });
  M.onTheme(() => { colors = M.colors(); loop.wake(); });
  document.fonts.ready.then(() => loop.wake());
})();
