const modelFixed = (v, digits = 3) => (Number.isFinite(v) ? v.toFixed(digits) : 'n/a');
const modelName = (name) => MODEL_LABEL[name] || String(name || 'the model');

const METRIC_TIPS = [
  '',
  'Of the files it flagged, the share that really needed a bug fix.',
  'Of the files that needed a bug fix, the share it flagged.',
  'Precision and recall in one number. It is low when either one is low.',
  'How often a file that needed a bug fix scores above one that did not. Guessing gets 0.5.',
  'How well the files that needed a bug fix gather at the top of the list. Guessing gets about the share of files that needed one.',
];
const FEATURE_TIPS = {
  num_commits: 'How many commits touched the file.',
  num_authors: 'How many different people changed the file.',
  lines_added_total: 'All lines ever added to the file.',
  lines_removed_total: 'All lines ever removed from the file.',
  churn: 'Lines added plus lines removed.',
  num_prior_bug_fixes: 'How many bug fixes already touched the file.',
  age_days: 'Days since the file first appeared.',
  recency_days: 'Days since the last change to the file.',
  loc: 'All lines in the file.',
  sloc: 'Lines of real code, without blanks and comments.',
  avg_cyclomatic_complexity: 'Paths through a function, on average.',
  max_cyclomatic_complexity: 'Paths through the most complex function.',
  function_count: 'How many functions the file has.',
  maintainability_index: 'A 0 to 100 score for how easy the file is to change. Higher is easier.',
  halstead_volume: 'How much code there is, counted in operators and names.',
  halstead_difficulty: 'How hard the code is to write or read, counted from its operators and names.',
};

function renderHistory(data) {
  const el = document.getElementById('history');
  const cutoff = new Date(data.cutoff).getTime();
  const windowEndRaw = cutoff + data.horizon_days * 86400000;
  const head = '<h2>What it learned from</h2>';
  if (!data.history_start || !data.history_end) {
    el.innerHTML = `${head}<ul class="line-notes only"><li class="note-train"><b>Learned from history up to ${fmtDate(data.cutoff)}</b><span class="when">${data.training_files} files, labelled by bug fixes in the next ${data.horizon_days} days</span></li></ul>`;
    return;
  }
  const start = new Date(data.history_start).getTime();
  const end = new Date(data.history_end).getTime();
  const windowEnd = Math.min(windowEndRaw, end);
  const total = Math.max(end - start, 1);
  const at = (v) => Math.min(100, Math.max(0, ((v - start) / total) * 100));
  const years = (cutoff - start) / (365.25 * 86400000);
  const a = at(cutoff), b = Math.max(a, at(windowEnd));
  el.innerHTML = `${head}
    <div class="line-time" style="--a:${a}%;--b:${b}%">
      <div class="line-track" role="img" aria-label="History from ${fmtDate(start)} to ${fmtDate(end)}; trained up to ${fmtDate(cutoff)}">
        <span class="line-train"></span><span class="line-window"></span><span class="line-after"></span><span class="line-now"></span>
      </div>
      <ul class="line-notes">
        <li class="note-train"><b>Learned from ${years >= 2 ? Math.round(years) + ' years' : 'the history'} of commits</b><span class="when num">${fmtDate(start)} – ${fmtDate(cutoff)} · ${data.training_files} files</span></li>
        <li class="note-window${a > 70 ? ' flip' : ''}"><b>Labelled by fixes in the next ${data.horizon_days} days</b><span class="when num">${fmtDate(cutoff)} – ${fmtDate(windowEnd)}</span></li>
        <li class="note-after"><b>Scored at the latest commit</b><span class="when num">${fmtDate(end)} · ${data.top_risk_files.length} riskiest shown</span></li>
      </ul>
    </div>`;
}

function renderMetricTable(evaluation, bestModel) {
  document.querySelectorAll('#metricTable thead th').forEach((th, i) => {
    if (!METRIC_TIPS[i] || th.querySelector('button')) return;
    const label = th.textContent;
    th.innerHTML = `<button type="button" class="explain" data-tip="${escapeHtml(METRIC_TIPS[i])}" aria-description="${escapeHtml(METRIC_TIPS[i])}">${escapeHtml(label)}</button>`;
  });
  const rows = [...evaluation].sort((a, b) => (a.model_name === bestModel ? -1 : b.model_name === bestModel ? 1 : 0));
  document.querySelector('#metricTable tbody').innerHTML = rows.map(r => `<tr>
      <td>${escapeHtml(modelName(r.model_name))}${r.model_name === bestModel ? ' <span class="chosen">Selected</span>' : ''}</td>
      <td class="n">${modelFixed(r.precision)}</td>
      <td class="n">${modelFixed(r.recall)}</td>
      <td class="n">${modelFixed(r.f1)}</td>
      <td class="n">${modelFixed(r.roc_auc)}</td>
      <td class="n">${modelFixed(r.average_precision)}</td>
    </tr>`).join('') || '<tr><td class="empty-cell" colspan="6">No evaluation reported.</td></tr>';
}

function renderFeatureImportance(importances, kind) {
  const entries = Object.entries(importances || {}).slice(0, 8);
  document.getElementById('featureImportanceDesc').textContent =
    (kind ? `Feature importances, ${kind}.` : 'Feature importances from the selected model.') +
    (entries.length ? ' A longer bar has more say in the score. It does not show whether it raises or lowers it.' : '');
  const max = Math.max(...entries.map(([, v]) => v), 0.001);
  document.getElementById('featureImportance').innerHTML = entries.length ? entries.map(([name, val], i) => {
    const label = escapeHtml(FEATURE_LABEL[name] || name);
    const tip = escapeHtml(FEATURE_TIPS[name] || '');
    return `
    <div class="bar-row" style="--i:${i}">
      <span title="${escapeHtml(name)}">${tip ? `<button type="button" class="explain" data-tip="${tip}" aria-description="${tip}">${label}</button>` : label}</span>
      <span class="track"><i style="width:${Math.max(0.5, (val / max) * 100)}%"></i></span>
      <span class="num">${modelFixed(val)}</span>
    </div>`;
  }).join('') : '<p class="muted">No importances reported.</p>';
}

const roBtn = document.getElementById('rollingOriginBtn');
const roBtnLabel = roBtn.querySelector('.run-btn-label');
const roProgress = document.getElementById('rollingOriginProgress');
const roStatus = document.getElementById('rollingOriginStatus');
const roResults = document.getElementById('rollingOriginResults');

roBtn.addEventListener('click', () => {
  if (!LIVE) { roResults.innerHTML = `<p class="muted">Rolling-origin evaluation needs ${LIVE_ONLY}</p>`; return; }
  if (!currentRepo) return;
  const horizon_days = parseInt(document.getElementById('horizon').value, 10);

  roBtn.disabled = true;
  roBtnLabel.textContent = 'Running…';
  roResults.innerHTML = '';
  roStatus.textContent = 'Starting…';
  roProgress.hidden = false;

  const params = new URLSearchParams({ repo: currentRepo, horizon_days });
  [0.5, 0.65, 0.8].forEach(c => params.append('cutoffs', c));
  const es = new EventSource(`${API}/rolling-origin/stream?${params.toString()}`);

  es.addEventListener('progress', (ev) => {
    roStatus.textContent = JSON.parse(ev.data).message;
  });

  es.addEventListener('result', (ev) => {
    roProgress.hidden = true;
    roBtn.disabled = false;
    roBtnLabel.textContent = 'Run rolling-origin evaluation';
    renderRollingOrigin(JSON.parse(ev.data));
    es.close();
  });

  es.addEventListener('error', (ev) => {
    roProgress.hidden = true;
    roBtn.disabled = false;
    roBtnLabel.textContent = 'Run rolling-origin evaluation';
    let message = 'Rolling-origin evaluation failed: the connection to the server was lost. Check that the EvoMind server is running, then try again.';
    if (ev.data) {
      try { message = JSON.parse(ev.data).detail || message; } catch (_) {}
    }
    roResults.innerHTML = `<p class="error-text">${escapeHtml(message)}</p>`;
    es.close();
  });
});

function rollingChart(data) {
  const folds = data.folds || [];
  const models = [...new Set(folds.flatMap(f => f.evaluation.map(r => r.model_name)))];
  const main = lastData && models.includes(lastData.best_model) ? lastData.best_model : models[0];
  const points = [];
  folds.forEach((f, i) => {
    const row = f.evaluation.filter(r => Number.isFinite(r.roc_auc)).sort((a, b) => b.roc_auc - a.roc_auc);
    row.forEach((r, j) => points.push({ fold: i, time: new Date(f.test_cutoff).getTime(), name: r.model_name, value: r.roc_auc, under: j > 0 }));
  });
  if (!points.length) return '<p class="muted">No ROC-AUC could be measured in any period, so there is nothing to plot.</p>';
  const times = folds.map(f => new Date(f.test_cutoff).getTime());
  const t0 = Math.min(...times), t1 = Math.max(...times);
  const low = Math.min(0.5, Math.floor(Math.min(...points.map(p => p.value)) * 10) / 10);
  const x = (t) => (t1 > t0 ? 14 + ((t - t0) / (t1 - t0)) * 68 : 48);
  const y = (v) => ((1 - v) / (1 - low)) * 100;
  const rule = (v, text) => `<span class="fold-rule${v === 0.5 ? ' guess' : ''}" style="top:${y(v)}%"><i>${text}</i></span>`;
  const lines = models.map(m => {
    const own = points.filter(p => p.name === m).sort((a, b) => a.time - b.time);
    return own.slice(1).map((p, i) => (p.fold - own[i].fold === 1
      ? `<line class="${m === main ? 'main' : ''}" x1="${x(own[i].time)}" y1="${y(own[i].value)}" x2="${x(p.time)}" y2="${y(p.value)}"/>` : '')).join('');
  }).join('');
  const still = EvoMotion.reduce || EvoMotion.paused;
  return `<figure class="folds${still ? '' : ' rise'}">
    <figcaption><b>ROC-AUC in each later period</b><span class="fold-key"><i class="dot main"></i>${escapeHtml(modelName(main))}</span>${models.filter(m => m !== main).map(m => `<span class="fold-key"><i class="dot"></i>${escapeHtml(modelName(m))}</span>`).join('')}</figcaption>
    <div class="fold-plot" aria-hidden="true">
      ${rule(1, '1.0, perfect')}${rule(0.5, '0.5, guessing')}${low < 0.5 ? rule(low, low.toFixed(1)) : ''}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">${lines}</svg>
      ${points.map(p => `<span class="fold-point${p.name === main ? ' main' : ''}${p.under ? ' under' : ''}" style="left:${x(p.time)}%;top:${y(p.value)}%;--i:${p.fold}"><b class="num">${p.value.toFixed(3)}</b></span>`).join('')}
    </div>
    <div class="fold-dates" aria-hidden="true">${folds.map((f, i) => `<span class="num" style="left:${x(times[i])}%">tested from ${fmtDate(f.test_cutoff)}</span>`).join('')}</div>
    ${folds.length < 2 ? '<p class="muted">Only one period had enough labelled files, so this cannot show a change over time.</p>' : ''}
  </figure>`;
}

function renderRollingOrigin(data) {
  const spread = (mean, std) => (Number.isFinite(std) ? `${modelFixed(mean)} ± ${std.toFixed(3)}` : modelFixed(mean));
  const summary = Object.entries(data.summary).map(([model, s]) => `<tr>
      <td>${escapeHtml(modelName(model))}</td>
      <td class="n">${spread(s.f1_mean, s.f1_std)}</td>
      <td class="n">${spread(s.roc_auc_mean, s.roc_auc_std)}</td>
    </tr>`).join('');
  const folds = data.folds.map(f => f.evaluation.map((r, j) => `<tr>
      <td>${j === 0 ? `${fmtDate(f.train_cutoff)} → ${fmtDate(f.test_cutoff)}<span class="hint">${f.train_files} train, ${f.test_files} test files</span>` : ''}</td>
      <td>${escapeHtml(modelName(r.model_name))}</td>
      <td class="n">${modelFixed(r.f1)}</td>
      <td class="n">${modelFixed(r.roc_auc)}</td>
    </tr>`).join('')).join('');
  roResults.innerHTML = `${rollingChart(data)}
    <div class="fold-tables">
      <div class="table-wrap"><table><thead><tr><th>Model</th><th class="n">F1, mean ± sd</th><th class="n">ROC-AUC, mean ± sd</th></tr></thead><tbody>${summary}</tbody></table></div>
      <div class="table-wrap"><table><thead><tr><th>Train → test cutoff</th><th>Model</th><th class="n">F1</th><th class="n">ROC-AUC</th></tr></thead><tbody>${folds}</tbody></table></div>
    </div>`;
}

(() => {
  const M = window.EvoMotion;
  const TOTAL = 100, COLS = 20, ROWS = TOTAL / COLS, EDGE = 7;
  const stage = document.getElementById('modelStage');
  const history = document.getElementById('history');
  const bars = document.getElementById('featureImportance');
  const still = () => M.reduce || M.paused;

  stage.innerHTML = `
    <div class="pairs-say">
      <p class="pairs-ask">Pick one file that later needed a bug fix, and one that did not.</p>
      <p class="pairs-big num" aria-hidden="true"></p>
      <p class="pairs-answer"></p>
      <p class="pairs-guess"></p>
      <div class="pairs-models" role="group" aria-label="Compare the models"></div>
      <p class="pairs-used"></p>
      <p class="sr" aria-live="polite"></p>
    </div>
    <div class="pairs-show">
      <p class="pairs-key"><span><i class="dot hot"></i>Later needed a bug fix</span><span><i class="dot"></i>Did not</span><span>The higher dot got the higher score</span></p>
      <canvas class="stage-canvas" aria-hidden="true"></canvas>
      <p class="pairs-split"></p>
      <p class="pairs-note"></p>
    </div>`;
  const part = (name) => stage.querySelector(`.pairs-${name}`);
  const big = part('big'), models = part('models'), live = stage.querySelector('.sr');

  const order = (() => {
    const list = Array.from({ length: TOTAL }, (_, i) => i);
    let seed = 81;
    for (let i = TOTAL - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const j = Math.floor((seed / 2147483648) * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  })();
  const pins = order.map((_, i) => ({ i, rank: i, was: 0, aim: 0, at: 0, enter: 0, part: 0, p: { x: 0, y: 0, t: 0, a: 1 }, v: { x: 0, y: 0, t: 0, a: 0 } }));

  let data = null, rows = [], current = null, split = 0, measured = false, box = null, colors = M.colors(), placed = false, due = false;

  const shareOf = (auc) => (auc >= 1 ? 100 : auc <= 0 ? 0 : M.clamp(Math.round(auc * 100), 1, 99));

  function slot(place, missed) {
    const gap = box.h * 0.05;
    const cell = (box.w - 2 * EDGE) / COLS, line = (box.h - gap) / ROWS;
    return { x: EDGE + (place % COLS + 0.5) * cell, y: (Math.floor(place / COLS) + 0.5) * line + (missed ? gap : 0) };
  }

  function goal(pin, now) {
    const judged = now >= pin.at;
    const aim = judged ? pin.aim : pin.was;
    const parted = now >= pin.part;
    return { ...slot(parted ? pin.rank : pin.i, parted && aim < 0), t: aim, a: 1 };
  }

  function snap() {
    if (!box || !box.w) return;
    pins.forEach((pin) => {
      Object.assign(pin, { was: pin.aim, at: 0, enter: 0, part: 0 });
      Object.assign(pin.p, goal(pin, 1));
      Object.assign(pin.v, { x: 0, y: 0, t: 0, a: 0 });
    });
    placed = true;
  }

  function showNumber(now) {
    const right = measured ? pins.filter(pin => (now >= pin.at ? pin.aim : pin.was) > 0).length : 0;
    const text = measured ? String(right) : 'n/a';
    if (big.textContent !== text) big.textContent = text;
  }

  function draw(now, dt) {
    if (!box || !box.w) return false;
    if (still() || !placed) snap();
    showNumber(now);
    const { g, w, h } = box;
    const cell = (w - 2 * EDGE) / COLS, line = h / ROWS;
    const radius = Math.min(cell * 0.2, line * 0.09), arm = line * 0.28;
    let moving = false;
    g.clearRect(0, 0, w, h);
    for (const pin of pins) {
      if (now < pin.enter) { moving = true; continue; }
      if (M.spring(pin.p, pin.v, goal(pin, now), dt)) moving = true;
      if (now < pin.at || now < pin.part) moving = true;
      const { x, y, t, a } = pin.p;
      const turn = M.clamp(t, -1.15, 1.15) * Math.PI / 2;
      const reach = radius * 1.15 + (arm - radius * 1.15) * Math.min(1, Math.abs(t));
      const dx = Math.cos(turn) * reach, dy = Math.sin(turn) * reach;
      const miss = M.clamp(-t, 0, 1);
      const quiet = measured ? 1 : 0.35;
      g.globalAlpha = M.clamp(a, 0, 1) * quiet;
      g.lineWidth = 1.5;
      g.strokeStyle = M.css(colors.ink, 0.3 + miss * 0.6);
      g.beginPath(); g.moveTo(x - dx, y + dy); g.lineTo(x + dx, y - dy); g.stroke();
      g.fillStyle = M.css(measured ? colors.red : colors.soft);
      g.beginPath(); g.arc(x + dx, y - dy, radius, 0, Math.PI * 2); g.fill();
      g.fillStyle = M.css(measured ? colors.ink : colors.soft);
      g.beginPath(); g.arc(x - dx, y + dy, radius * (0.72 + miss * 0.28), 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
    return moving;
  }

  const loop = M.loop(stage, draw);
  box = M.canvas(stage.querySelector('canvas'), (b) => { box = b; if (due) entrance(); else if (placed && !pins.some(pin => performance.now() < pin.part + 900)) snap(); loop.wake(); });
  M.onTheme(() => { colors = M.colors(); loop.wake(); });

  function setSplit(row) {
    measured = Boolean(row) && Number.isFinite(row.roc_auc);
    split = measured ? shareOf(row.roc_auc) : 0;
    pins.forEach((pin) => { pin.aim = !measured ? 0 : pin.rank < split ? 1 : -1; });
  }

  function basis(row) {
    const positives = Math.round(row.positive_rate * row.n_test);
    if (!Number.isFinite(positives) || !row.n_test) return '';
    const pairs = positives * (row.n_test - positives);
    return ` The real test had ${plural(row.n_test, 'held-out file')}, and ${positives} of them later needed a bug fix${pairs ? `: ${pairs.toLocaleString('en')} real ${pairs === 1 ? 'pair' : 'pairs'}` : ''}.` +
      (pairs && Math.min(positives, row.n_test - positives) < 10 ? ' That is a small test, so take the number as rough.' : '');
  }

  function write(row) {
    const name = modelName(row.model_name);
    const best = rows.find(r => r.model_name === data.best_model);
    const auc = row.roc_auc;
    if (measured) {
      part('answer').textContent = `times out of 100, ${name} gives the buggy one the higher score.`;
      part('guess').textContent = auc < 0.5 ? 'Guessing would get 50, so this is worse than guessing.' : split <= 55 ? 'Guessing would get 50, so this is hardly better than guessing.' : 'Guessing would get 50.';
      part('split').innerHTML = `<b>${split} the right way up.</b> ${split < 100 ? `${100 - split} upside down: the file without a bug scored higher.` : 'None upside down.'}`;
      part('note').textContent = `This is what a ROC-AUC of ${auc.toFixed(3)} means. The 100 pairs are drawn to show the share, rounded; ties count as half.${basis(row)}`;
    } else {
      part('answer').textContent = `${name} could not be measured.`;
      part('guess').textContent = 'ROC-AUC needs held-out files of both kinds: some that later needed a bug fix and some that did not.';
      part('split').innerHTML = '<b>No pairs to compare.</b> The marks stay flat.';
      part('note').textContent = `There is no ROC-AUC for this model, so treat its scores with care.${basis(row)}`;
    }
    const other = rows.find(r => r !== row);
    const same = other && measured && Number.isFinite(other.roc_auc) && Math.abs(other.roc_auc - auc) < 0.0005;
    part('used').textContent = same ? `Both models get the same ROC-AUC here. ${modelName(data.best_model)} scores this repository.`
      : row === best ? `${name} scores this repository.` : best ? `Not used here. ${modelName(data.best_model)} scores this repository.` : '';
    live.textContent = measured ? `${split} ${part('answer').textContent}` : '';
    models.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.model === row.model_name)));
  }

  function choose(name) {
    const row = rows.find(r => r.model_name === name);
    if (!row || row === current) return;
    const now = performance.now();
    pins.forEach((pin) => { pin.was = now >= pin.at ? pin.aim : pin.was; });
    current = row;
    setSplit(row);
    let step = 0;
    pins.filter(pin => pin.was !== pin.aim).sort((a, b) => (a.aim < a.was ? b.rank - a.rank : a.rank - b.rank)).forEach((pin, _, all) => {
      pin.at = now + step++ * Math.min(45, 700 / all.length);
    });
    pins.forEach((pin) => { pin.part = 0; });
    write(row);
    if (still()) snap();
    showNumber(performance.now());
    loop.wake();
  }

  function build(next) {
    if (!next || next === data) return;
    data = next;
    rows = [...(data.evaluation || [])].sort((a, b) => (b.model_name === data.best_model) - (a.model_name === data.best_model));
    stage.hidden = !rows.length;
    if (!rows.length) return;
    current = rows[0];
    const share = Number.isFinite(current.roc_auc) ? shareOf(current.roc_auc) : TOTAL;
    const missed = new Set(order.slice(share));
    let good = 0, bad = share;
    pins.forEach((pin) => { pin.rank = missed.has(pin.i) ? bad++ : good++; });
    setSplit(current);
    models.innerHTML = rows.length < 2 ? '' : rows.map(r => `<button type="button" data-model="${escapeHtml(r.model_name)}"><span>${escapeHtml(modelName(r.model_name))}</span> <span class="num">${modelFixed(r.roc_auc)}</span></button>`).join('');
    write(current);
    snap();
    showNumber(performance.now());
    loop.wake();
  }

  function entrance() {
    due = !box || !box.w;
    if (due) return;
    const now = performance.now();
    pins.forEach((pin) => {
      Object.assign(pin, { was: 0, enter: now + pin.i * 5, at: now + 420 + pin.i * 9, part: now + 1420 + pin.i * 3 });
      const from = slot(pin.i, false);
      Object.assign(pin.p, { x: from.x, y: from.y - 36, t: 0, a: 0 });
      Object.assign(pin.v, { x: 0, y: 0, t: 0, a: 0 });
    });
    placed = true;
    showNumber(now);
    loop.wake();
  }

  models.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (button) choose(button.dataset.model);
  });

  const seen = new IntersectionObserver((entries) => entries.forEach((entry) => {
    if (!entry.isIntersecting) return;
    entry.target.classList.remove('waiting');
    seen.unobserve(entry.target);
  }), { threshold: 0.35 });

  document.addEventListener('evo:data', (e) => build(e.detail));
  document.addEventListener('evo:enter', (e) => {
    if (e.detail.view !== 'model') return;
    build(e.detail.data);
    if (!e.detail.first || still()) { loop.wake(); return; }
    if (rows.length) entrance();
    [history, bars].forEach((el) => { el.classList.add('waiting'); seen.observe(el); });
  });
})();
