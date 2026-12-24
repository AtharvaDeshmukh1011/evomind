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
  const stage = $('reviewStage');
  const sieveEl = $('reviewSieve');
  const Motion = window.EvoMotion;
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
  const verdictOf = (f) => f.verdict || 'confirmed';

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

  const sieve = (() => {
    const GRAVITY = 2600, FALL_FROM = 0.34, CHECK = 0.13, PITCH = 240, TIGHT = 14, ROOM = 70;
    const LEVEL = { rejected: 150, line: 240, floor: 352 };
    let marks = [], field = null, numbers = {}, state = 'empty', clock = 0, width = 0, loop = null;

    const kindOf = (f) => (['rejected', 'unsure', 'unverified'].includes(f.verdict) ? f.verdict : f.verdict ? 'confirmed' : 'unverified');
    const WORDS = { confirmed: 'confirmed by the checker', unverified: 'not checked', unsure: 'the checker is not sure', rejected: 'dropped as a false alarm' };
    const bandOf = (kind) => (kind === 'rejected' ? 'rejected' : kind === 'unsure' ? 'unsure' : 'likely');

    function measure() {
      const w = field ? field.clientWidth : 0;
      if (!w || !marks.length) return false;
      width = w;
      let pitch = Math.min(PITCH, w / marks.length);
      if (pitch < TIGHT) {
        pitch = TIGHT;
        while (pitch > 3 && Math.ceil(marks.length / Math.floor(w / pitch)) * pitch > ROOM) pitch -= 0.5;
      }
      const columns = Math.max(1, Math.floor(w / pitch + 0.001));
      const r = Motion.clamp(pitch * 0.36, 1.5, 13);
      const piles = {};
      marks.forEach((m, i) => {
        const column = i % columns;
        const key = `${bandOf(m.kind)}:${column}`;
        const level = piles[key] || 0;
        piles[key] = level + 1;
        const base = m.kind === 'rejected' ? LEVEL.rejected : m.kind === 'unsure' ? LEVEL.line : LEVEL.floor;
        Object.assign(m, { r, x: r + 2 + column * pitch, top: r + 2 + Math.floor(i / columns) * pitch, stop: LEVEL.line - r - 1, end: base - r - 1 - level * pitch });
        m.el.style.width = m.el.style.height = `${r * 2}px`;
        if (m.gap) { m.gap.style.width = `${r * 2 + 10}px`; m.gap.style.left = `${m.x - r - 5}px`; }
      });
      return true;
    }

    function paint(m) {
      m.el.style.transform = `translate(${m.x - m.r}px, ${m.y - m.r}px) scale(${m.size})`;
      m.el.style.opacity = m.size;
      m.el.classList.toggle('decided', m.phase === 'done' || m.phase === 'decide');
      if (m.gap) m.gap.style.transform = `scaleX(${m.open})`;
    }

    function tally() {
      const seen = { rejected: 0, unsure: 0, likely: 0 };
      marks.forEach((m) => { if (m.phase === 'done') seen[bandOf(m.kind)]++; });
      for (const k in seen) numbers[k].textContent = seen[k];
    }

    function settle() {
      marks.forEach((m) => { Object.assign(m, { y: m.end, v: 0, size: 1, open: 0, phase: 'done' }); paint(m); });
      if (field) tally();
      state = 'done';
    }

    function step(m, dt) {
      m.size = Motion.outCubic(Motion.progress(clock, m.born, 0.3));
      if (m.phase === 'wait') {
        m.y = m.top;
        if (clock >= m.fall) m.phase = 'fall';
      } else if (m.phase === 'fall') {
        m.v += GRAVITY * dt;
        m.y += m.v * dt;
        const stop = m.kind === 'unsure' ? Math.min(m.stop, m.end) : m.stop;
        if (m.y >= stop) Object.assign(m, { y: stop, v: 0, phase: 'check', held: 0 });
      } else if (m.phase === 'check') {
        m.held += dt;
        if (bandOf(m.kind) === 'likely') m.open = Motion.progress(m.held, 0, CHECK);
        if (m.held >= CHECK) m.phase = 'decide';
      } else if (m.phase === 'decide') {
        if (bandOf(m.kind) === 'likely') {
          m.v += GRAVITY * dt;
          m.y += m.v * dt;
          if (m.y >= m.end) {
            m.y = m.end;
            m.v = m.v > 260 ? -m.v * 0.22 : 0;
            if (!m.v) m.phase = 'done';
          }
        } else {
          const pos = { y: m.y }, vel = { y: m.v };
          const moving = Motion.spring(pos, vel, { y: m.end }, dt);
          m.y = pos.y;
          m.v = vel.y;
          if (!moving || (Math.abs(m.y - m.end) < 0.4 && Math.abs(m.v) < 4)) Object.assign(m, { y: m.end, v: 0, phase: 'done' });
        }
      }
      if (m.gap && (m.phase === 'done' || (m.phase === 'decide' && m.y > LEVEL.line + m.r + 6))) m.open = Math.max(0, m.open - dt / 0.18);
    }

    function draw(now, dt) {
      if (state !== 'playing') return false;
      if (Motion.paused) { settle(); return false; }
      clock += dt;
      marks.forEach((m) => { step(m, dt); paint(m); });
      tally();
      if (marks.every((m) => m.phase === 'done' && !m.open)) { state = 'done'; return false; }
      return true;
    }

    function play() {
      if (state !== 'ready' || !measure()) return;
      if (Motion.reduce || Motion.paused) { settle(); return; }
      state = 'playing';
      clock = 0;
      const gap = Math.min(0.07, 0.75 / marks.length);
      marks.forEach((m, i) => { Object.assign(m, { y: m.top, v: 0, size: 0, open: 0, phase: 'wait', born: i * gap * 0.5, fall: FALL_FROM + i * gap }); paint(m); });
      tally();
      loop = loop || Motion.loop(sieveEl, draw);
      loop.wake();
    }

    function onScreen() {
      return !stage.closest('[data-view-panel]').hidden && !document.body.classList.contains('locked');
    }

    function resize() {
      if (!field || field.clientWidth === width || state === 'empty') return;
      if (measure() && state !== 'ready') settle();
    }
    new ResizeObserver(resize).observe(sieveEl);

    function clear() {
      marks = [];
      field = null;
      state = 'empty';
      width = 0;
      sieveEl.innerHTML = '';
      sieveEl.hidden = true;
      stage.hidden = steps.hidden;
    }

    function goTo(index) {
      const target = resultsEl.querySelector(`[data-index="${index}"]`);
      if (!target) return;
      const fold = target.closest('details');
      if (fold && !fold.open) {
        fold.classList.add('jump');
        fold.open = true;
        setTimeout(() => fold.classList.remove('jump'), 100);
      }
      target.focus({ preventScroll: true });
      target.scrollIntoView({ behavior: Motion.reduce ? 'auto' : 'smooth', block: 'start' });
    }

    function show(list, data) {
      clear();
      const total = { rejected: 0, unsure: 0, likely: 0 };
      const kinds = list.map(kindOf);
      kinds.forEach((k) => { total[bandOf(k)]++; });
      const unchecked = kinds.filter((k) => k === 'unverified').length;
      const files = `${data.files_reviewed} of ${plural(data.files_total, 'file')}`;
      sieveEl.classList.toggle('none', !list.length);
      sieveEl.innerHTML = list.length ? `
        <dl class="sieve-facts">
          <div class="at-found"><dt>found by the AI <span>${escapeHtml(files)} read</span></dt><dd>${list.length}</dd></div>
          <div class="at-rejected"><dt>dropped as false alarms</dt><dd data-band="rejected">${total.rejected}</dd></div>
          <div class="at-unsure"><dt>possible, not certain</dt><dd data-band="unsure">${total.unsure}</dd></div>
          <div class="at-likely"><dt>${total.likely === 1 ? 'likely bug' : 'likely bugs'}${unchecked ? ` <span>${unchecked} not checked</span>` : ''}</dt><dd data-band="likely">${total.likely}</dd></div>
        </dl>
        <p class="sieve-checker">Checked by ${escapeHtml(data.check_model || 'a stronger model')}</p>
        <div class="sieve-line" aria-hidden="true"></div>
        <div class="sieve-field" role="group" aria-label="Findings. Use the arrow keys to move, Enter to read one."></div>`
        : `<p class="sieve-none">The AI found nothing to check.</p><p class="sieve-read">${escapeHtml(files)} read</p>`;
      sieveEl.hidden = false;
      stage.hidden = false;
      if (!list.length) return;
      field = sieveEl.querySelector('.sieve-field');
      numbers = {};
      sieveEl.querySelectorAll('[data-band]').forEach((el) => { numbers[el.dataset.band] = el; });
      marks = list.map((f, i) => {
        const kind = kinds[i];
        const el = document.createElement('button');
        el.type = 'button';
        el.className = `mark ${kind}`;
        el.tabIndex = i ? -1 : 0;
        el.dataset.mark = i;
        el.dataset.tip = `${f.title}\n${displayPath(f.path)}:${f.line}`;
        el.setAttribute('aria-label', `${f.title}, ${WORDS[kind]}`);
        let gap = null;
        if (bandOf(kind) === 'likely') {
          gap = document.createElement('i');
          gap.className = 'sieve-gap';
          gap.setAttribute('aria-hidden', 'true');
          field.append(gap);
        }
        return { kind, el, gap, y: 0, v: 0, size: 1, open: 0, phase: 'done' };
      });
      field.append(...marks.map((m) => m.el));
      state = 'ready';
      if (onScreen()) play();
    }

    sieveEl.addEventListener('click', (e) => {
      const mark = e.target.closest('[data-mark]');
      if (mark) goTo(Number(mark.dataset.mark));
    });
    sieveEl.addEventListener('keydown', (e) => {
      const mark = e.target.closest('[data-mark]');
      if (!mark) return;
      const from = Number(mark.dataset.mark);
      const to = { ArrowRight: from + 1, ArrowDown: from + 1, ArrowLeft: from - 1, ArrowUp: from - 1, Home: 0, End: marks.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      if (!marks[to]) return;
      mark.tabIndex = -1;
      marks[to].el.tabIndex = 0;
      marks[to].el.focus();
    });
    document.addEventListener('evo:enter', (e) => { if (e.detail.view === 'review') play(); });

    return { show, clear };
  })();

  const diffWatch = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (!e.isIntersecting) return;
    diffWatch.unobserve(e.target);
    e.target.classList.replace('armed', 'play');
  }), { rootMargin: '0px 0px -12% 0px' });

  function armDiffs(root) {
    if (Motion.reduce || Motion.paused) return;
    root.querySelectorAll('.diff').forEach((pre) => {
      let wait = 150, last = '';
      const added = pre.querySelectorAll('.add').length;
      const gap = Math.min(70, 900 / Math.max(1, added));
      pre.querySelectorAll('.ln').forEach((line) => {
        const kind = line.classList.contains('del') ? 'del' : line.classList.contains('add') ? 'add' : '';
        if (!kind) return;
        if (kind === 'add' && last === 'del') wait += 260;
        line.style.setProperty('--wait', `${Math.round(wait)}ms`);
        wait += kind === 'del' ? 90 : gap;
        last = kind;
      });
      pre.classList.add('armed');
      diffWatch.observe(pre);
    });
  }

  function addStep(message) {
    stage.hidden = false;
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
    sieve.clear();
  }

  function codeBlock(context, line) {
    if (!context || !context.lines || !context.lines.length) return '';
    const rows = context.lines.map((text, i) => {
      const n = context.start + i;
      return `<span class="ln${n === line ? ' hit' : ''}"><i>${n}</i>${escapeHtml(text) || ' '}</span>`;
    });
    return `<pre class="code" tabindex="0" aria-label="The code around line ${escapeHtml(line)}">${rows.join('')}</pre>`;
  }

  function diffBlock(diff) {
    const rows = String(diff).split('\n').map((text) => {
      const kind = text.startsWith('+') && !text.startsWith('+++') ? ' add' : text.startsWith('-') && !text.startsWith('---') ? ' del' : '';
      if (kind === ' del') {
        const [, lead, body] = text.match(/^(-\s*)(.*)$/);
        return `<span class="ln del">${escapeHtml(lead)}<span class="gone">${escapeHtml(body)}</span></span>`;
      }
      return `<span class="ln${kind}">${escapeHtml(text) || ' '}</span>`;
    });
    return `<pre class="code diff" tabindex="0" aria-label="The fix as a diff">${rows.join('')}</pre>`;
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

  const INVENTED = 'quotes code that is not in the file';
  const SEVERITY = { high: 'High severity', medium: 'Medium severity', low: 'Low severity' };

  function verdictLine(f) {
    const words = [SEVERITY[f.severity] || f.severity];
    if (f.verdict === 'confirmed') words.push('the checker confirmed it');
    else if (LIKELY.includes(verdictOf(f))) words.push('not checked');
    if (f.in_changes) words.push('changed in this PR');
    if (f.invented) words.push(INVENTED);
    return `<p class="verdict">${words.map((w) => escapeHtml(w)).join(', ')}</p>`;
  }

  function card(f, index, canFix) {
    const fix = f.fix ? fixHtml(f.fix)
      : canFix ? `<div class="fix-row"><button class="btn small" type="button" data-fix="${index}">Write a fix</button><span class="muted fix-status" role="status"></span></div>` : '';
    return `<article class="finding" data-index="${index}" tabindex="-1">
      <div class="finding-words">
        <header><h3>${escapeHtml(f.title)}</h3>
        <span class="loc mono">${escapeHtml(displayPath(f.path))}:${escapeHtml(f.line)}</span>${verdictLine(f)}</header>
        <p>${escapeHtml(f.explanation)}</p>
        <dl>${f.trigger ? `<dt>When it happens</dt><dd>${escapeHtml(f.trigger)}</dd>` : ''}<dt>Suggested fix</dt><dd>${escapeHtml(f.fix_hint)}</dd></dl>
        ${labelButtons(f)}
      </div>
      <div class="finding-code">
        ${codeBlock(f.context, f.line)}
        <div class="fix-area">${fix}</div>
      </div>
    </article>`;
  }

  function listItems(items) {
    return items.map((f) => `<li data-index="${findings.indexOf(f)}" tabindex="-1"><span class="mono">${escapeHtml(displayPath(f.path))}:${escapeHtml(f.line)}</span><div><b>${escapeHtml(f.title)}</b>${f.invented ? ` <span class="muted">(${INVENTED})</span>` : ''}
      <p class="muted">${escapeHtml(f.verdict_reason || f.explanation)}</p>${labelButtons(f)}</div></li>`).join('');
  }

  function renderReview(data, saved) {
    findings = data.findings || [];
    const likely = findings.filter((f) => LIKELY.includes(verdictOf(f)));
    const possible = findings.filter((f) => f.verdict === 'unsure');
    const dropped = findings.filter((f) => f.verdict === 'rejected');
    const canFix = config.fixes && !saved;
    navCount.textContent = likely.length || '';
    const tokens = (data.tokens || 0) + (data.verify_tokens || 0);
    const errors = (data.errors || []).map((e) => `<li><code>${escapeHtml(displayPath(e.path))}</code> · ${escapeHtml(e.error)}</li>`).join('');
    const unchecked = likely.filter((f) => f.verdict !== 'confirmed').length;
    steps.innerHTML = '';
    steps.hidden = true;
    sieve.show(findings, data);
    resultsEl.innerHTML = `
      <section class="section">
        <div class="section-head"><div><h2>Likely bugs to check</h2>
          <p class="meta">The checker (${escapeHtml(data.check_model || 'a stronger model')}) found a realistic way to trigger each one${unchecked ? ` it checked, but it could not check ${unchecked} of them` : ''}. Treat them as leads, not verdicts: in a small test on one project, about 1 in 4 turned out to be real. This review used ${tokens.toLocaleString()} tokens.${saved ? ` This is a saved example review${data.commit ? ` of commit <code>${escapeHtml(data.commit.slice(0, 7))}</code>` : ''}${data.with_fixes ? ', with fixes checked against the repository’s tests' : ''}.` : ''}</p>${data.learned_examples > 0 ? `<p class="meta" id="reviewLearned">The checker had ${plural(data.learned_examples, 'past answer')} of yours to learn from.</p>` : ''}</div></div>
        <div class="findings">${likely.map((f) => card(f, findings.indexOf(f), canFix)).join('') || '<p class="muted">No likely bugs in the files reviewed.</p>'}</div>
        ${possible.length ? `<details class="more"><summary>Possible issues (${possible.length})</summary><ul>${listItems(possible)}</ul></details>` : ''}
        ${dropped.length ? `<details class="more"><summary>Dropped as false alarms (${dropped.length})</summary><ul>${listItems(dropped)}</ul></details>` : ''}
        ${errors ? `<details class="more"><summary>Not reviewed (${(data.errors || []).length})</summary><ul>${errors}</ul></details>` : ''}
      </section>`;
    armDiffs(resultsEl);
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
      armDiffs(area);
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
      armDiffs(prResult);
    } catch (err) {
      say(prStatus, err.message);
    } finally {
      prBtn.disabled = !config.enabled;
    }
  });
})();
