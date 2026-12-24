let riskFilesData = [];
let riskSort = { key: 'risk_score', dir: 'desc' };
let riskFilter = '';

function renderReasons(reasons) {
  if (!reasons || !reasons.length) return '';
  return `<ul class="reasons">${reasons.map(r => {
    const top = Math.max(1, Math.round((1 - r.percentile) * 100));
    return `<li><span>${escapeHtml(r.label)}</span><span class="v num">${formatValue(r.value)}</span>` +
      `<span>top ${top}%</span><span class="imp num" data-tip="If this were typical for the repository,\nrisk would fall by ${r.impact.toFixed(3)}">+${r.impact.toFixed(2)} risk</span></li>`;
  }).join('')}</ul>`;
}

const applyRiskView = (() => {
  const M = window.EvoMotion;
  const table = document.getElementById('riskTable');
  const tbody = document.getElementById('riskTableBody');
  const COUNTED = new Set(['num_commits', 'num_authors', 'lines_added_total', 'lines_removed_total', 'num_prior_bug_fixes', 'recency_days', 'loc', 'sloc', 'function_count']);
  const still = () => M.reduce || M.paused;
  let source = null;
  let rows = new Map();
  let shown = [];

  const emptyRow = document.createElement('tr');
  emptyRow.innerHTML = '<td colspan="6" class="empty-cell"></td>';

  const seen = new IntersectionObserver((entries) => {
    entries.filter(e => e.isIntersecting)
      .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
      .forEach((e, i) => {
        e.target.style.setProperty('--d', still() ? '0ms' : `${Math.min(i, 12) * 45}ms`);
        e.target.classList.add('seen');
        seen.unobserve(e.target);
      });
  }, { rootMargin: '0px 0px -5% 0px' });

  function splitPath(p) {
    const path = displayPath(p);
    const cut = path.lastIndexOf('/') + 1;
    return `<i>${escapeHtml(path.slice(0, cut))}</i>${escapeHtml(path.slice(cut))}`;
  }

  function measure(r) {
    const value = `<b class="num">${formatValue(r.value)}</b>`;
    if (r.feature === 'age_days') return `${value} days old`;
    if (COUNTED.has(r.feature)) return `${value} ${escapeHtml(r.label)}`;
    return `${escapeHtml(r.label)} ${value}`;
  }

  function place(percentile) {
    return percentile < 0.5
      ? `lowest ${Math.max(1, Math.round(percentile * 100))}%`
      : `top ${Math.max(1, Math.round((1 - percentile) * 100))}%`;
  }

  function why(reasons) {
    if (!reasons || !reasons.length) return '';
    return `<button class="why" type="button" aria-expanded="false">${reasons.map(r =>
      `<span class="reason"><span class="m">${measure(r)}</span> <span class="x num">${place(r.percentile)}</span> ` +
      `<span class="x num">${r.impact < 0 ? '−' : '+'}${Math.abs(r.impact).toFixed(3)} risk</span></span> `).join('')}` +
      '<span class="x note">The last number is how far the risk would fall if that measurement were typical for this repository.</span>' +
      '<span class="toggle">More</span></button>';
  }

  function trend(points, delta, hot) {
    const known = (points || []).map((p, i) => ({ i, r: p.risk, d: p.date })).filter(p => p.r !== null && p.r !== undefined);
    if (known.length < 2 || delta === null || delta === undefined) return '<span class="new">New</span>';
    const W = 84, H = 24, n = points.length - 1;
    const x = i => 3 + (i / n) * (W - 6);
    const y = r => H - 3 - r * (H - 6);
    const last = known[known.length - 1];
    const line = known.map(p => `${x(p.i).toFixed(1)},${y(p.r).toFixed(1)}`).join(' ');
    const history = known.map(p => `${fmtDate(p.d)}   ${p.r.toFixed(2)}`).join('&#10;');
    const sign = Math.abs(delta) < 0.005 ? '' : delta > 0 ? '+' : '−';
    return `<span class="trend" tabindex="0" role="img" data-tip="${history}" aria-label="Risk went from ${known[0].r.toFixed(2)} to ${last.r.toFixed(2)}">` +
      `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">` +
      `<line x1="3" x2="${W - 3}" y1="${y(0.5)}" y2="${y(0.5)}"/>` +
      `<polyline points="${line}" pathLength="1" fill="none"/>` +
      `<circle class="${hot ? 'hot' : ''}" cx="${x(last.i).toFixed(1)}" cy="${y(last.r).toFixed(1)}" r="2.6"/></svg>` +
      `<span class="trend-delta num">${sign}${Math.abs(delta).toFixed(2)}</span></span>`;
  }

  function build(f) {
    const hot = f.risk_score >= 0.5;
    const tr = document.createElement('tr');
    tr.classList.toggle('hot', hot);
    tr.innerHTML = `<td class="rank n num">${f.originalRank}</td>
      <td class="file"><div class="path">${splitPath(f.file_path)}</div>${why(f.reasons)}</td>
      <td class="band">${bandPill(f.risk_score)}</td>
      <td class="n score-cell"><span class="score"><span class="meter"><i style="width:${Math.max(1, f.risk_score * 100)}%"></i></span><span class="num">${f.risk_score.toFixed(3)}</span></span></td>
      <td class="n trend-cell">${trend(f.trend, f.trend_delta, hot)}</td>
      <td class="ask"><button class="btn small ai-btn" type="button" data-file="${escapeHtml(f.file_path)}">Ask AI</button></td>`;
    if (M.reduce) tr.classList.add('seen'); else seen.observe(tr);
    return { tr, pos: { y: 0 }, vel: { y: 0 } };
  }

  function rebuild() {
    source = riskFilesData;
    seen.disconnect();
    rows = new Map(riskFilesData.map(f => [f, build(f)]));
    shown = [];
    tbody.replaceChildren();
    const n = riskFilesData.length;
    document.getElementById('riskListTitle').textContent = n > 1 ? `All ${n} riskiest files` : n ? 'The riskiest file' : 'Riskiest files';
    document.getElementById('statTopRisk').classList.toggle('hot', n > 0 && riskFilesData[0].risk_score >= 0.5);
  }

  function rest(row) {
    row.pos.y = 0;
    row.vel.y = 0;
    row.tr.style.transform = '';
  }

  const glide = M.loop(table, (now, dt) => {
    let moving = false;
    for (const row of shown) {
      if (!row.pos.y && !row.vel.y) continue;
      if (!still() && M.spring(row.pos, row.vel, { y: 0 }, dt) && (Math.abs(row.pos.y) > 0.2 || Math.abs(row.vel.y) > 4)) {
        row.tr.style.transform = `translateY(${row.pos.y.toFixed(2)}px)`;
        moving = true;
      } else rest(row);
    }
    return moving;
  });

  function inView() {
    const r = table.getBoundingClientRect();
    return r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  }

  function flip(change, next) {
    const animate = !still() && inView();
    const before = new Map(animate ? shown.map(row => [row, row.tr.offsetTop + row.pos.y]) : []);
    change();
    const left = new Set(next);
    shown.forEach(row => { if (!left.has(row)) rest(row); });
    shown = next;
    if (!animate) { shown.forEach(rest); return; }
    const tops = shown.map(row => row.tr.offsetTop);
    const viewTop = -table.offsetParent.getBoundingClientRect().top;
    const viewBottom = viewTop + innerHeight;
    const nearEdge = (top, height) => {
      if (top < viewTop - height) return viewTop - height - (viewTop - height - top) * 0.15;
      if (top > viewBottom) return viewBottom + (top - viewBottom) * 0.15;
      return top;
    };
    shown.forEach((row, i) => {
      if (before.has(row)) {
        row.pos.y = nearEdge(before.get(row), row.tr.offsetHeight) - tops[i];
        row.tr.style.transform = row.pos.y ? `translateY(${row.pos.y.toFixed(2)}px)` : '';
      } else {
        rest(row);
        if (before.size) row.tr.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
      }
    });
    glide.wake();
  }

  tbody.addEventListener('click', (e) => {
    const ask = e.target.closest('.ai-btn');
    if (ask) { openRecommendation(ask.dataset.file); return; }
    const button = e.target.closest('.why');
    if (!button) return;
    const open = button.getAttribute('aria-expanded') !== 'true';
    flip(() => {
      button.setAttribute('aria-expanded', String(open));
      button.querySelector('.toggle').textContent = open ? 'Less' : 'More';
    }, shown);
  });

  return function applyRiskView() {
    if (source !== riskFilesData) rebuild();
    let files = riskFilesData;
    if (riskFilter) files = files.filter(f => matches(f.file_path, riskFilter));
    files = sortRows(files, riskSort.key, riskSort.dir);
    document.getElementById('riskRowCount').textContent =
      riskFilesData.length ? (riskFilter ? `${files.length} of ${riskFilesData.length} files` : plural(riskFilesData.length, 'file')) : '';
    const next = files.map(f => rows.get(f));
    flip(() => {
      if (next.length) tbody.replaceChildren(...next.map(row => row.tr));
      else {
        emptyRow.firstElementChild.textContent = riskFilesData.length ? 'No files match that filter.' : 'No files were scored.';
        tbody.replaceChildren(emptyRow);
      }
    }, next);
  };
})();

document.getElementById('riskSearch').addEventListener('input', (e) => {
  riskFilter = e.target.value.trim().toLowerCase();
  applyRiskView();
});

wireSortableHeaders(document.getElementById('riskTableHead'), riskSort, applyRiskView);

const { openRecommendation, closeRecommendation } = (() => {
  const modal = document.getElementById('recModal');
  const body = document.getElementById('recBody');
  const filePathEl = document.getElementById('recFilePath');
  const closeBtn = document.getElementById('recClose');
  let returnFocus = null;
  let closing = 0;
  let request = 0;

  function show(filePath, html) {
    if (modal.hidden) returnFocus = document.activeElement;
    clearTimeout(closing);
    modal.classList.remove('closing');
    filePathEl.textContent = displayPath(filePath);
    body.innerHTML = html;
    modal.hidden = false;
    closeBtn.focus();
  }

  function close() {
    if (modal.hidden || modal.classList.contains('closing')) return;
    request++;
    const done = () => {
      modal.hidden = true;
      modal.classList.remove('closing');
      if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    };
    if (reduceMotion) { done(); return; }
    modal.classList.add('closing');
    closing = setTimeout(done, 150);
  }

  async function open(filePath) {
    if (!LIVE || savedOnly) {
      show(filePath, !LIVE
        ? `<p class="muted">AI recommendations need ${LIVE_ONLY}</p>`
        : '<p class="muted">This is a saved analysis, so the server has no source code to show the model. Press Analyze to scan the repository again, then ask.</p>');
      return;
    }
    const mine = ++request;
    show(filePath, '<p class="status-text"><span class="spinner" aria-hidden="true"></span>Asking the model for a recommendation…</p>');
    let html;
    try {
      const res = await fetch(`${API}/recommend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: currentRepo, file_path: filePath }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Recommendation failed.');
      const suggestions = data.suggestions.length
        ? data.suggestions.map(s => `<div class="suggestion">
            <div class="head">${escapeHtml(s.issue)}<span class="priority">${escapeHtml(s.priority)} priority</span></div>
            <p>${escapeHtml(s.recommendation)}</p>
          </div>`).join('')
        : '<p class="muted">The model did not flag any concrete issues.</p>';
      html = `<p class="summary">${escapeHtml(data.summary)}</p>${suggestions}`;
    } catch (err) {
      html = `<p class="error-text">${escapeHtml(err.message)}</p>`;
    }
    if (mine === request) body.innerHTML = html;
  }

  closeBtn.addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); closeBtn.focus(); }
  });

  return { openRecommendation: open, closeRecommendation: close };
})();
