(() => {
  const { escapeHtml, displayPath, plural, savedFile } = window.EvoHelpers;
  const $ = (id) => document.getElementById(id);
  const form = $('reviewForm');
  const planBox = $('reviewPlan');
  const planText = $('reviewPlanText');
  const startBtn = $('reviewStart');
  const planBtn = $('reviewPlanBtn');
  const statusEl = $('reviewStatus');
  const steps = $('reviewSteps');
  const resultsEl = $('reviewResults');
  const navCount = $('navReviewCount');
  const prBtn = $('prReviewBtn');
  const prStatus = $('prReviewStatus');
  const prResult = $('prReviewResult');
  const routingSelect = $('reviewRouting');
  const routingNote = $('reviewRoutingNote');
  const SEVERITY_PILL = { high: 'neg', medium: 'warn', low: 'pos' };
  const LIKELY = ['confirmed', 'unverified'];
  const FIX_TEXT = {
    fixed: 'Fix verified: EvoMind wrote a test that fails before the fix and passes after it, and the existing tests still pass.',
    no_regression: 'Fix written and the existing tests still pass, but EvoMind’s test did not prove the bug.',
    breaks_tests: 'The fix EvoMind wrote made existing tests fail, so it is not suggested.',
    not_applied: 'EvoMind could not apply its fix to the code.',
    tests_unavailable: 'The repository’s tests could not run here, so the fix was not checked.',
    failed: 'Writing the fix failed.',
  };
  let config = { enabled: LIVE, fixes: !STATIC };
  let shownRepo = null;
  let findings = [];

  function say(el, text) {
    el.hidden = !text;
    el.textContent = text || '';
  }

  function syncRouting() {
    const routing = config.routing || {};
    const providers = [...$('reviewProvider').options];
    const strong = routing[$('reviewProvider').value];
    const supported = providers.filter((o) => routing[o.value]).map((o) => o.textContent);
    if (!strong) routingSelect.value = 'fixed';
    routingSelect.disabled = !strong || !config.enabled;
    let text = '';
    if (!strong) text = supported.length ? `Auto model choice works with ${supported.join(' and ')} only.` : 'Auto model choice is not available on this server.';
    else if (routingSelect.value === 'auto') text = `${strong} reads the riskiest files and the usual model reads the rest. This costs more.`;
    say(routingNote, text);
  }

  function resetRouting() {
    routingSelect.value = (config.routing_default || []).includes($('reviewProvider').value) ? 'auto' : 'fixed';
    syncRouting();
  }

  function applyConfig() {
    resetRouting();
    if (config.enabled) return;
    [planBtn, startBtn, prBtn].forEach((b) => { b.disabled = true; });
    say(statusEl, 'AI review is switched off on this public server. Run EvoMind locally to review with your own API key.');
  }

  const STATIC_NOTE = 'Live AI review runs on your own API key when you run EvoMind locally, or on every pull request through the EvoMind GitHub Action.';
  if (!LIVE) {
    form.hidden = true;
    $('prReviewSection').hidden = true;
    say(statusEl, STATIC_NOTE);
  } else {
    fetch(`${API}/review/config`).then((r) => (r.ok ? r.json() : null)).then((c) => { if (c) { config = c; applyConfig(); } }).catch(() => {});
  }

  function settings(extra) {
    return { repo: currentRepo, provider: $('reviewProvider').value, ...extra };
  }

  function reviewSettings(extra) {
    return settings({ fraction: parseFloat($('reviewFraction').value), routing: routingSelect.value, ...extra });
  }

  function apiKey() {
    return $('reviewKey').value.trim();
  }

  async function streamPost(url, payload, onProgress) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!res.ok) {
      let detail = null;
      try { detail = (await res.json()).detail; } catch (_) {}
      throw new Error(typeof detail === 'string' ? detail : 'The request failed.');
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const kind = (block.match(/^event: (.*)$/m) || [])[1];
        const raw = (block.match(/^data: (.*)$/m) || [])[1];
        if (!kind || raw === undefined) continue;
        const data = JSON.parse(raw);
        if (kind === 'progress' || kind === 'queue') onProgress(data.message);
        else if (kind === 'result') return data;
        else if (kind === 'error') throw new Error(data.detail || 'The review failed.');
      }
    }
    throw new Error('The connection to the server was lost. Check that EvoMind is running, then try again.');
  }

  function addStep(message) {
    steps.hidden = false;
    finishSteps();
    const li = document.createElement('li');
    li.className = 'active';
    li.innerHTML = '<span class="state"><span class="spinner" aria-hidden="true"></span></span><span></span>';
    li.lastElementChild.textContent = message;
    steps.appendChild(li);
    while (steps.children.length > 6) steps.removeChild(steps.firstChild);
  }

  function finishSteps() {
    steps.querySelectorAll('li.active').forEach((li) => {
      li.classList.remove('active');
      li.classList.add('done');
      li.querySelector('.state').textContent = '✓';
    });
  }

  function resetSteps() {
    steps.innerHTML = '';
    steps.hidden = true;
  }

  function codeBlock(context, line) {
    if (!context || !context.lines || !context.lines.length) return '';
    const rows = context.lines.map((text, i) => {
      const n = context.start + i;
      return `<span class="ln${n === line ? ' hit' : ''}"><i>${n}</i>${escapeHtml(text) || ' '}</span>`;
    });
    return `<pre class="code">${rows.join('')}</pre>`;
  }

  function diffBlock(diff) {
    const rows = String(diff).split('\n').map((text) => {
      const kind = text.startsWith('+') && !text.startsWith('+++') ? ' add' : text.startsWith('-') && !text.startsWith('---') ? ' del' : '';
      return `<span class="ln${kind}">${escapeHtml(text) || ' '}</span>`;
    });
    return `<pre class="code">${rows.join('')}</pre>`;
  }

  function fixHtml(fix) {
    const text = FIX_TEXT[fix.status] || fix.status;
    const showDiff = (fix.status === 'fixed' || fix.status === 'no_regression') && fix.diff;
    return `<p class="${fix.status === 'fixed' ? '' : 'muted'}">${escapeHtml(text)}${fix.summary ? ` ${escapeHtml(fix.summary)}` : ''}</p>${showDiff ? diffBlock(fix.diff) : ''}`;
  }

  function labelButtons(f) {
    if (f.id === null || f.id === undefined) return '';
    const button = (label, text) => `<button class="btn small" type="button" data-label="${label}" aria-pressed="${f.label === label}">${text}</button>`;
    return `<div class="label-row" role="group" aria-label="Your answer for this finding" data-finding-id="${escapeHtml(f.id)}">${button('real', 'Real bug')}${button('false', 'False alarm')}<span class="error-text" role="status"></span></div>`;
  }

  function inventedPill(f) {
    return f.invented ? '<span class="pill warn">quotes code that is not in the file</span>' : '';
  }

  function card(f, index, canFix) {
    const sev = escapeHtml(f.severity);
    const tag = f.in_changes ? '<span class="pill">changed in this PR</span>' : '';
    const fix = f.fix ? fixHtml(f.fix)
      : canFix ? `<div class="fix-row"><button class="btn small" type="button" data-fix="${index}">Write a fix</button><span class="muted fix-status"></span></div>` : '';
    return `<article class="finding" data-index="${index}">
      <header><span class="pill ${SEVERITY_PILL[f.severity] || ''}">${sev}</span><h3>${escapeHtml(f.title)}</h3>${tag}${inventedPill(f)}
      <span class="loc mono">${escapeHtml(displayPath(f.path))}:${f.line}</span></header>
      <p>${escapeHtml(f.explanation)}</p>
      ${codeBlock(f.context, f.line)}
      <dl>${f.trigger ? `<dt>When it happens</dt><dd>${escapeHtml(f.trigger)}</dd>` : ''}<dt>Suggested fix</dt><dd>${escapeHtml(f.fix_hint)}</dd></dl>
      <div class="fix-area">${fix}</div>
      ${labelButtons(f)}
    </article>`;
  }

  function listItems(items) {
    return items.map((f) => `<li><span class="mono">${escapeHtml(displayPath(f.path))}:${f.line}</span><b>${escapeHtml(f.title)} ${inventedPill(f)}</b>
      <span class="muted">${escapeHtml(f.verdict_reason || f.explanation)}</span>${labelButtons(f)}</li>`).join('');
  }

  function kpi(label, value, small = '') {
    return `<div class="kpi"><div class="kpi-label">${label}</div><div class="kpi-value">${value}${small ? `<small>${small}</small>` : ''}</div></div>`;
  }

  function renderReview(data, saved) {
    findings = data.findings || [];
    const likely = findings.filter((f) => LIKELY.includes(f.verdict || 'confirmed'));
    const possible = findings.filter((f) => f.verdict === 'unsure');
    const dropped = findings.filter((f) => f.verdict === 'rejected');
    const canFix = config.fixes && !saved;
    navCount.textContent = likely.length || '';
    const tokens = (data.tokens || 0) + (data.verify_tokens || 0);
    const errors = (data.errors || []).map((e) => `<li><code>${escapeHtml(displayPath(e.path))}</code> · ${escapeHtml(e.error)}</li>`).join('');
    resultsEl.innerHTML = `
      <section class="section"><div class="kpis">
        ${kpi('Files reviewed', data.files_reviewed, `of ${data.files_total}`)}${kpi('Likely bugs', likely.length)}
        ${kpi('Possible issues', possible.length)}${kpi('Dropped as false alarms', dropped.length)}
      </div></section>
      <section class="section">
        <div class="section-head"><div><h2>Likely bugs to check</h2>
          <p class="meta">The checker (${escapeHtml(data.check_model || 'a stronger model')}) found a realistic way to trigger each one. Treat them as leads, not verdicts: in a small test on one project, about 1 in 4 turned out to be real. This review used ${tokens.toLocaleString()} tokens.${saved ? ` This is a saved example review${data.commit ? ` of commit <code>${escapeHtml(data.commit.slice(0, 7))}</code>` : ''}${data.with_fixes ? ', with fixes checked against the repository’s tests' : ''}.` : ''}</p>${data.learned_examples > 0 ? `<p class="meta" id="reviewLearned">The checker had ${plural(data.learned_examples, 'past answer')} of yours to learn from.</p>` : ''}</div></div>
        <div class="findings">${likely.map((f) => card(f, findings.indexOf(f), canFix)).join('') || '<p class="muted">No likely bugs in the files reviewed.</p>'}</div>
        ${possible.length ? `<details class="more"><summary>Possible issues (${possible.length})</summary><ul>${listItems(possible)}</ul></details>` : ''}
        ${dropped.length ? `<details class="more"><summary>Dropped as false alarms (${dropped.length})</summary><ul>${listItems(dropped)}</ul></details>` : ''}
        ${errors ? `<details class="more"><summary>Not reviewed (${(data.errors || []).length})</summary><ul>${errors}</ul></details>` : ''}
      </section>`;
  }

  async function loadSaved(repo) {
    const file = savedFile(repo);
    const reviewFile = file && file.replace(/\.json$/, '.review.json');
    let data = null;
    if (reviewFile) {
      try { const res = await fetch(reviewFile); if (res.ok) data = await res.json(); } catch (_) {}
    }
    if (data) renderReview(data, true);
    if (!LIVE) say(statusEl, data ? `Showing a saved example review. ${STATIC_NOTE}` : STATIC_NOTE);
    else if (data) say(statusEl, 'Showing a saved example review. Paste your own API key above to run a fresh one.');
  }

  document.addEventListener('evo:result', () => {
    if (shownRepo === currentRepo) return;
    shownRepo = currentRepo;
    resultsEl.innerHTML = '';
    navCount.textContent = '';
    planBox.hidden = true;
    resetSteps();
    say(statusEl, LIVE ? '' : STATIC_NOTE);
    if (!LIVE || savedFile(currentRepo)) loadSaved(currentRepo);
  });

  function planModels(plan) {
    const routes = plan.routes;
    const strong = routes && routes.routing === 'auto' ? (routes.strong_paths || []).length : 0;
    if (!strong) return escapeHtml(plan.review_model);
    const rest = plan.files.length - strong;
    const first = `<b>${escapeHtml(routes.strong_model)} for the ${strong === 1 ? 'riskiest file' : `${strong} riskiest`}</b>`;
    return rest > 0 ? `${first} and ${escapeHtml(routes.cheap_model)} for the other ${rest}` : first;
  }

  routingSelect.addEventListener('change', () => {
    syncRouting();
    planBox.hidden = true;
  });
  $('reviewProvider').addEventListener('change', () => {
    resetRouting();
    planBox.hidden = true;
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentRepo) { say(statusEl, 'Analyze a repository first. The review starts from its risk ranking.'); return; }
    planBtn.disabled = true;
    say(statusEl, 'Working out which files to read…');
    try {
      const res = await fetch(`${API}/review/plan`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reviewSettings()) });
      const plan = await res.json();
      if (!res.ok) throw new Error(typeof plan.detail === 'string' ? plan.detail : 'Could not plan the review.');
      planText.innerHTML = `Review <b>${plan.files.length} of ${plan.files_total} files</b> with ${planModels(plan)}, double-check findings with ${escapeHtml(plan.check_model)}: about <b>${plan.estimate_tokens.toLocaleString()} tokens</b> on your key.`;
      planBox.hidden = false;
      say(statusEl, '');
    } catch (err) {
      say(statusEl, err.message);
    } finally {
      planBtn.disabled = !config.enabled;
    }
  });

  startBtn.addEventListener('click', async () => {
    const key = apiKey();
    if (!key) { say(statusEl, 'Paste your API key first.'); $('reviewKey').focus(); return; }
    startBtn.disabled = true;
    planBtn.disabled = true;
    resetSteps();
    resultsEl.innerHTML = '';
    say(statusEl, '');
    try {
      const data = await streamPost(`${API}/review/stream`, reviewSettings({ api_key: key }), addStep);
      finishSteps();
      renderReview(data, false);
      planBox.hidden = true;
    } catch (err) {
      finishSteps();
      say(statusEl, err.message);
    } finally {
      startBtn.disabled = !config.enabled;
      planBtn.disabled = !config.enabled;
    }
  });

  resultsEl.addEventListener('click', async (e) => {
    const button = e.target.closest('[data-fix]');
    if (!button) return;
    const key = apiKey();
    const area = button.closest('.fix-area');
    const status = area.querySelector('.fix-status');
    if (!key) { status.textContent = 'Paste your API key above first.'; return; }
    const f = findings[Number(button.dataset.fix)];
    button.disabled = true;
    status.textContent = 'Starting…';
    const finding = { path: f.path, line: f.line, severity: f.severity, category: f.category, title: f.title,
      explanation: f.explanation, fix_hint: f.fix_hint, trigger: f.trigger || '' };
    try {
      const fix = await streamPost(`${API}/review/fix`, settings({ api_key: key, finding }), (m) => { status.textContent = m; });
      f.fix = fix;
      area.innerHTML = fixHtml(fix);
    } catch (err) {
      status.textContent = err.message;
      button.disabled = false;
    }
  });

  document.querySelector('[data-view-panel="review"]').addEventListener('click', async (e) => {
    const button = e.target.closest('[data-label]');
    if (!button) return;
    const row = button.closest('[data-finding-id]');
    const buttons = [...row.querySelectorAll('[data-label]')];
    const error = row.querySelector('.error-text');
    const label = button.getAttribute('aria-pressed') === 'true' ? null : button.dataset.label;
    buttons.forEach((b) => { b.disabled = true; });
    error.textContent = '';
    try {
      const res = await fetch(`${API}/quality/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ finding_id: Number(row.dataset.findingId), label }) });
      if (!res.ok) {
        const { detail } = await res.json().catch(() => ({}));
        throw new Error(typeof detail === 'string' ? detail : 'Your answer was not saved.');
      }
      buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.label === label)));
    } catch (err) {
      error.textContent = err instanceof TypeError ? 'Your answer was not saved. Check that EvoMind is running.' : err.message;
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
      button.focus();
    }
  });

  prBtn.addEventListener('click', async () => {
    if (!LIVE) { say(prStatus, `Reviewing a pull request needs ${LIVE_ONLY}`); return; }
    const number = parseInt($('prReviewNumber').value, 10);
    if (!currentRepo) { say(prStatus, 'Analyze a repository first.'); return; }
    if (!number || number < 1) { say(prStatus, 'Enter a pull request number.'); return; }
    const key = apiKey();
    if (!key) { say(prStatus, 'Paste your API key in the AI review form above first.'); return; }
    prBtn.disabled = true;
    prResult.innerHTML = '';
    try {
      const data = await streamPost(`${API}/pr-review/stream`,
        settings({ pr_number: number, api_key: key, post_comment: $('prReviewPost').checked }), (m) => say(prStatus, m));
      const onChanges = data.findings.filter((f) => f.in_changes && LIKELY.includes(f.verdict || 'confirmed'));
      say(prStatus, `#${number} at ${data.head_sha.slice(0, 7)}: ${plural(data.files_reviewed, 'changed file')} reviewed, ${plural(onChanges.length, 'likely bug')} on the changed lines.`);
      const link = data.comment_url ? `<p class="foot">Comment posted: <a href="${escapeHtml(data.comment_url)}" target="_blank" rel="noopener">view on GitHub</a></p>` : '';
      prResult.innerHTML = `<div class="findings">${onChanges.map((f) => card(f, -1, false)).join('')}</div>${link}`;
    } catch (err) {
      say(prStatus, err.message);
    } finally {
      prBtn.disabled = !config.enabled;
    }
  });
})();
