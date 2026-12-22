(() => {
  const { escapeHtml, fmtDate, plural, repoName } = window.EvoHelpers;
  const $ = (id) => document.getElementById(id);
  const pastBox = $('qualityPast');
  const reviewsBox = $('qualityReviewsBody');
  const STATIC_NOTE = 'When you run EvoMind locally, it also keeps a history of your own reviews here, with your labels.';
  const MIN_TREND = 3;
  let pastLoaded = false;
  let request = 0;

  const has = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
  const count = (v) => (has(v) ? Number(v).toLocaleString() : '—');
  const percent = (v) => (has(v) ? `${Math.round(v * 100)}%` : '—');

  function bar(label, value, total, kind, index) {
    const width = total ? Math.min(100, (value / total) * 100) : 0;
    return `<div class="bar-row" style="--i:${index}"><span>${label}</span><span class="track"><i class="${kind}" style="width:${width.toFixed(1)}%"></i></span><span class="num">${Math.round(value)}</span></div>`;
  }

  function pastRow(r, index) {
    return `<tr style="--i:${index}"><td><span class="path">${escapeHtml(r.repo)}</span></td>
      <td class="n">${count(r.files_top)} of ${count(r.files)}</td>
      <td class="n">${count(r.bugs)}</td>
      <td class="n"><b>${count(r.bugs_top)}</b></td>
      <td class="n">${count(r.bugs_random)}</td>
      <td class="n">${count(r.found)}</td>
      <td class="n">${count(r.same_bug)}</td>
      <td class="n">${has(r.invented) ? `${count(r.invented)} of ${count(r.findings)}` : '<span class="muted">Not measured</span>'}</td></tr>`;
  }

  function spread(repos) {
    const ranked = repos.filter((r) => r.bugs_random > 0).sort((a, b) => b.bugs_top / b.bugs_random - a.bugs_top / a.bugs_random);
    if (ranked.length < 2) return '';
    const best = ranked[0], worst = ranked[ranked.length - 1];
    const pair = (r) => `${count(r.bugs_top)} bugs against ${count(r.bugs_random)} for random files in ${escapeHtml(r.repo)}`;
    return `<p class="quality-gap" id="qualitySpread">The gain is uneven between projects: ${pair(best)}, but ${pair(worst)}.</p>`;
  }

  function renderPast(data) {
    const t = data.total;
    const measured = data.repos.filter((r) => has(r.invented));
    const checked = measured.reduce((sum, r) => sum + r.findings, 0);
    const invented = measured.reduce((sum, r) => sum + r.invented, 0);
    const quotes = checked ? ` Quoted code was checked where the review recorded it, which is ${count(checked)} findings: ${count(invented)} quoted a line that is not in the file.` : '';
    pastBox.innerHTML = `
      <p class="headline" id="qualityHeadline">Counting ${plural(data.repos.length, 'project')} together, the riskiest <b>${count(t.files_top)} of ${count(t.files)} files</b> held <b>${count(t.bugs_top)} of the ${count(t.bugs)} bugs</b> fixed the next year, against about ${Math.round(t.bugs_random)} for the same number of random files.</p>
      ${spread(data.repos)}
      <div class="bars quality-bars" id="qualityBars">
        ${bar('Bugs in the riskiest files', t.bugs_top, t.bugs, '', 0)}
        ${bar('Bugs in random files', t.bugs_random, t.bugs, 'soft', 1)}
        ${bar('AI review found the lines', t.found, t.bugs, '', 2)}
        ${bar('AI review described the bug', t.same_bug, t.bugs, '', 3)}
      </div>
      <p class="quality-gap" id="qualityGap">Finding the exact bug is much harder than finding the right file. The AI review pointed at the lines of ${count(t.found)} of the ${count(t.bugs)} bugs, and described the same bug for ${count(t.same_bug)}.</p>
      <div class="table-wrap"><table id="qualityPastTable">
        <thead><tr><th>Project</th><th class="n">Files picked</th><th class="n">Bugs next year</th><th class="n">In riskiest files</th><th class="n">In random files</th><th class="n">AI: right lines</th><th class="n">AI: same bug</th><th class="n">Invented code</th></tr></thead>
        <tbody>${data.repos.map(pastRow).join('')}</tbody>
      </table></div>
      <p class="foot" id="qualityFoot">The AI review raised ${count(t.findings)} findings in this test. The checker kept ${count(t.likely)} as likely bugs and dropped ${count(t.rejected)} as false alarms.${quotes} The test used ${count(t.tokens)} tokens.${data.snapshot_note ? ` ${escapeHtml(data.snapshot_note)}` : ''}</p>`;
  }

  async function loadPast() {
    if (pastLoaded) return;
    pastLoaded = true;
    try {
      const res = await fetch('/static/quality.json');
      if (!res.ok) throw new Error();
      renderPast(await res.json());
    } catch (_) {
      pastLoaded = false;
      pastBox.innerHTML = '<p class="muted">The results on past bugs could not be loaded.</p>';
    }
  }

  function trend(runs, key, name) {
    const points = runs.filter((r) => has(r.metrics[key])).reverse();
    if (points.length < MIN_TREND) return '';
    const W = 120, H = 24;
    const values = points.map((r) => Number(r.metrics[key]));
    const top = Math.max(0.1, ...values);
    const last = values.length - 1;
    const x = (i) => 3 + (i / last) * (W - 6);
    const y = (v) => H - 3 - (v / top) * (H - 6);
    const recent = points.slice(-6).map((r) => `${fmtDate(r.created)}   ${percent(r.metrics[key])}`).join('\n');
    return `<span class="trend quality-trend" tabindex="0" role="img" data-tip="${escapeHtml(recent)}" aria-label="${name} went from ${percent(values[0])} to ${percent(values[last])} over ${values.length} reviews">
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true"><line x1="3" x2="${W - 3}" y1="${H - 3}" y2="${H - 3}" stroke="var(--border)"/>
      <polyline points="${values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" pathLength="1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(last).toFixed(1)}" cy="${y(values[last]).toFixed(1)}" r="2.4" fill="currentColor"/></svg></span>`;
  }

  function kpi(label, value, below) {
    return `<div class="kpi"><div class="kpi-label">${label}</div><div class="kpi-value num">${value}</div><div class="delta">${below}</div></div>`;
  }

  function labels(real, wrong) {
    return [real ? `${count(real)} real` : '', wrong ? `${count(wrong)} false` : ''].filter(Boolean).join(', ');
  }

  function runRow(run) {
    const m = run.metrics;
    const time = new Date(run.created).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return `<tr><td class="when">${escapeHtml(fmtDate(run.created))}<span class="hint">${escapeHtml(time)}</span></td>
      <td><span class="path">${escapeHtml(repoName(run.repo))}</span>${run.kind === 'pr' ? '<span class="hint">Pull request</span>' : ''}</td>
      <td>${escapeHtml(run.review_model)}<span class="hint">checked by ${escapeHtml(run.check_model)}</span></td>
      <td>${run.routing === 'auto' ? 'Auto' : 'One model'}</td>
      <td class="n">${count(m.findings)}</td><td class="n">${percent(m.invented_rate)}</td><td class="n">${percent(m.false_alarm_rate)}</td>
      <td class="n">${count(m.tokens)}</td><td class="labels">${labels(run.labelled_real, run.labelled_false) || '<span class="muted">None</span>'}</td></tr>`;
  }

  function renderRuns(data) {
    if (!data.enabled) {
      reviewsBox.innerHTML = '<p class="muted" id="qualityOff">Review history is switched off on this server. Run EvoMind locally to keep one.</p>';
      return;
    }
    const runs = data.runs.map((r) => ({ ...r, metrics: r.metrics || {} }));
    if (!runs.length) {
      reviewsBox.innerHTML = `<div class="quality-empty" id="qualityEmpty"><p>No reviews yet. Run one and its numbers appear here. Then mark its findings as real bugs or false alarms, and the checker uses your answers in later reviews.</p>
        <a class="btn" href="#review">Go to AI review</a></div>`;
      return;
    }
    const latest = runs[0].metrics;
    const f = data.feedback;
    const missing = MIN_TREND - runs.length;
    const waiting = missing > 0 ? `Trend after ${plural(missing, 'more review')}` : 'Latest review';
    reviewsBox.innerHTML = `<div class="kpis" id="qualityKpis">
        ${kpi('Reviews', count(runs.length), `${count(runs.reduce((sum, r) => sum + (r.metrics.tokens || 0), 0))} tokens`)}
        ${kpi('Invented code, latest', percent(latest.invented_rate), trend(runs, 'invented_rate', 'Invented code') || waiting)}
        ${kpi('False alarms, latest', percent(latest.false_alarm_rate), trend(runs, 'false_alarm_rate', 'False alarms') || waiting)}
        ${kpi('Likely bugs you confirmed', percent(f.precision), labels(f.real, f.false) ? `You labelled ${labels(f.real, f.false)}` : 'No findings labelled yet')}
      </div>
      <div class="table-wrap"><table id="qualityRuns">
        <thead><tr><th>Date</th><th>Repository</th><th>Models</th><th>Routing</th><th class="n">Findings</th><th class="n">Invented code</th><th class="n">False alarms</th><th class="n">Tokens</th><th>Your labels</th></tr></thead>
        <tbody>${runs.map(runRow).join('')}</tbody>
      </table></div>`;
  }

  async function loadRuns() {
    if (!LIVE) return;
    const mine = ++request;
    try {
      const res = await fetch(`${API}/quality`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (mine === request) renderRuns(data);
    } catch (_) {
      if (mine === request) reviewsBox.innerHTML = '<p class="error-text">Your review history could not be loaded. Check that EvoMind is running, then open this page again.</p>';
    }
  }

  function open() {
    if (currentView() !== 'quality') return;
    loadPast();
    loadRuns();
  }

  if (!LIVE) {
    $('qualityReviews').hidden = true;
    $('qualityNote').textContent = STATIC_NOTE;
    $('qualityNote').hidden = false;
  }
  window.addEventListener('hashchange', open);
  document.addEventListener('evo:result', open);
  open();
})();
