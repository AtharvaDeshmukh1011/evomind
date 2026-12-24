(() => {
  const { escapeHtml, fmtDate, plural, repoName } = window.EvoHelpers;
  const $ = (id) => document.getElementById(id);
  const pastBox = $('qualityPast');
  const reviewsBox = $('qualityReviewsBody');
  const STATIC_NOTE = 'When you run EvoMind locally, it also keeps a history of your own reviews here, with your labels.';
  const MIN_TREND = 3;
  const M = window.EvoMotion;
  const STAGES = ['all', 'picked', 'flagged', 'same'];
  const LIFT = 140;
  let pastLoaded = false;
  let field = null;
  let pendingFirst = null;
  let runsDrawn = false;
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
      ${stageMarkup(data)}
      <div class="quality-words">
      <p class="headline" id="qualityHeadline">Counting ${plural(data.repos.length, 'project')} together, the riskiest <b>${count(t.files_top)} of ${count(t.files)} files</b> held <b>${count(t.bugs_top)} of the ${count(t.bugs)} bugs</b> fixed the next year, against about ${Math.round(t.bugs_random)} for the same number of random files.</p>
      ${spread(data.repos)}
      <p class="quality-gap" id="qualityGap">Finding the exact bug is much harder than finding the right file. The AI review pointed at the lines of ${count(t.found)} of the ${count(t.bugs)} bugs, and described the same bug for ${count(t.same_bug)}.</p>
      </div>
      <div class="bars quality-bars" id="qualityBars">
        ${bar('Bugs in the riskiest files', t.bugs_top, t.bugs, '', 0)}
        ${bar('Bugs in random files', t.bugs_random, t.bugs, 'soft', 1)}
        ${bar('AI review found the lines', t.found, t.bugs, '', 2)}
        ${bar('AI review described the bug', t.same_bug, t.bugs, '', 3)}
      </div>
      <div class="table-wrap"><table id="qualityPastTable">
        <thead><tr><th>Project</th><th class="n">Files picked</th><th class="n">Bugs next year</th><th class="n">In riskiest files</th><th class="n">In random files</th><th class="n">AI: right lines</th><th class="n">AI: same bug</th><th class="n">Invented code</th></tr></thead>
        <tbody>${data.repos.map(pastRow).join('')}</tbody>
      </table></div>
      <p class="foot" id="qualityFoot">The AI review raised ${count(t.findings)} findings in this test. The checker kept ${count(t.likely)} as likely bugs and dropped ${count(t.rejected)} as false alarms.${quotes} The test used ${count(t.tokens)} tokens.${data.snapshot_note ? ` ${escapeHtml(data.snapshot_note)}` : ''}</p>`;
    field = makeField(data);
    enter();
  }

  function stageMarkup(data) {
    const names = ['bugs were fixed the next year', 'were in the files EvoMind picked', 'had their lines flagged by the AI review', 'were described by it as the same bug'];
    const scopes = data.repos.map((r, i) => `<button type="button" data-scope="${i}" aria-pressed="false">${escapeHtml(r.repo)}</button>`).join('');
    return `<div class="seed-scope" role="group" aria-label="Project"><button type="button" data-scope="all" aria-pressed="true">All projects</button>${scopes}</div>
      <div class="seed-steps" role="group" aria-label="What to count">${STAGES.map((k, i) => `<button type="button" data-stage="${k}" aria-pressed="false"><b class="num"></b><span>${names[i]}</span></button>`).join('')}</div>
      <div class="seed-field" id="qualitySeeds"><canvas aria-hidden="true"></canvas><div class="seed-labels" aria-hidden="true"></div></div>
      <div class="seed-says"><p id="qualitySays"></p><p class="seed-note">Each mark is one bug, grouped by project. Only the counts are recorded, so which mark moves is illustrative.</p></div>`;
  }

  function shuffled(n, seed) {
    const list = Array.from({ length: n }, (_, i) => i);
    let v = seed;
    for (let i = n - 1; i > 0; i--) {
      v = (v * 48271) % 2147483647;
      const j = v % (i + 1);
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  function makeField(data) {
    const box = $('qualitySeeds');
    const says = $('qualitySays');
    const labelBox = box.querySelector('.seed-labels');
    const whole = (v, top) => Math.min(top, Math.max(0, Math.round(Number(v) || 0)));
    const groups = data.repos.map((r, g) => {
      const n = whole(r.bugs, 5000), found = whole(r.found, n);
      const one = shuffled(n, 7919 + g * 101), two = shuffled(n, 104729 + g * 211);
      return { r, n, top: whole(r.bugs_top, n), found, same: whole(r.same_bug, found), pickedAt: new Map(one.map((m, i) => [m, i])), flaggedAt: new Map(two.map((m, i) => [m, i])) };
    });
    const marks = groups.flatMap((group, g) => Array.from({ length: group.n }, (_, i) => {
      const chance = ((i * 7919 + g * 1301 + 37) % 997) / 997;
      return { g, i, chance, tilt: (chance - 0.5) * 0.8, at: 0, set: false, pos: {}, vel: {}, to: {} };
    }));
    const labels = groups.map((group) => {
      const el = document.createElement('span');
      el.innerHTML = `<b>${escapeHtml(group.r.repo)}</b><i></i>`;
      labelBox.append(el);
      return el;
    });
    const rest = document.createElement('span');
    labelBox.append(rest);
    let stage = 'all', shown = 'all', scope = 'all', width = 0, timers = [], tint = M.colors(), touched = false;

    const chosen = (m, k) => {
      const group = groups[m.g];
      if (k === 'all') return true;
      if (k === 'picked') return group.pickedAt.get(m.i) < group.top;
      return group.flaggedAt.get(m.i) < group.found;
    };
    const isSame = (m) => groups[m.g].flaggedAt.get(m.i) < groups[m.g].same;
    const front = (group) => Math.max(group.top, group.found);
    const lines = (n, cols) => Math.ceil(n / cols);

    function columns(group, p, height) {
      for (let c = 1; c <= Math.max(1, group.n); c++) if ((lines(group.n, c) + lines(front(group), c)) * p + 26 <= height) return c;
      return Math.max(1, group.n);
    }

    function arrange() {
      const narrow = width < 760;
      const places = new Map();
      const phoneP = width / 20;
      const bandHeight = (group, p, cols) => 26 + (lines(group.n, cols) + lines(front(group), cols)) * p + 10;
      const phoneHeight = groups.reduce((sum, group) => sum + bandHeight(group, phoneP, 20) + 22, 0);
      const height = narrow ? phoneHeight : 326;
      box.style.height = `${Math.ceil(height)}px`;
      if (scope !== 'all') {
        const group = groups[scope];
        const room = height - 100;
        let p = narrow ? 34 : 60, cols = 1;
        for (; p > 4; p--) {
          cols = Math.max(1, Math.floor(width / p));
          if ((lines(group.n, cols) + lines(front(group), cols)) * p + 26 <= room) break;
        }
        places.set(scope, { x: 0, top: 0, floor: room, p, cols, label: room + 8 });
      } else if (narrow) {
        let y = 0;
        groups.forEach((group, g) => {
          const h = bandHeight(group, phoneP, 20);
          places.set(g, { x: 0, top: y + 26, floor: y + h, p: phoneP, cols: 20, label: y });
          y += h + 22;
        });
      } else {
        const floor = height - 52;
        let p = 40, sizes = [];
        for (; p > 4; p--) {
          sizes = groups.map((group) => { const cols = columns(group, p, floor); return { cols, w: Math.max(cols * p, 132) }; });
          if (sizes.reduce((sum, s) => sum + s.w, 0) + 28 * (groups.length - 1) <= width) break;
        }
        const gap = groups.length > 1 ? (width - sizes.reduce((sum, s) => sum + s.w, 0)) / (groups.length - 1) : 0;
        let x = 0;
        groups.forEach((group, g) => {
          places.set(g, { x, top: 0, floor, p, cols: sizes[g].cols, label: floor + 8 });
          x += sizes[g].w + gap;
        });
      }
      return { places, height };
    }

    function aim() {
      const { places, height } = arrange();
      groups.forEach((group, g) => {
        const place = places.get(g);
        labels[g].classList.toggle('off', !place);
        if (!place) return;
        const { x, top, floor, p, cols } = place;
        const mine = marks.filter((m) => m.g === g);
        const inFront = shown === 'all' ? [] : mine.filter((m) => chosen(m, shown));
        const column = (m) => Math.floor(m.i / lines(group.n, cols));
        inFront.sort((a, b) => (shown === 'picked' ? 0 : isSame(b) - isSame(a)) || column(a) - column(b) || a.i - b.i);
        const deep = Math.max(1, lines(inFront.length, cols));
        const rows = Math.max(1, lines(group.n, cols));
        const drop = shown === 'all' ? floor - top - rows * p : 0;
        mine.forEach((m) => Object.assign(m.to, { x: x + (column(m) + 0.5) * p, y: top + drop + (m.i % rows + 0.5) * p, s: p * (shown === 'all' ? 0.94 : 0.74), a: shown === 'all' ? 0.92 : 0.3, c: 0, h: 0 }));
        inFront.forEach((m, i) => Object.assign(m.to, { x: x + (Math.floor(i / deep) + 0.5) * p, y: floor - (i % deep + 0.5) * p, s: p, a: 1, c: shown === 'picked' ? 1 : 0, h: shown === 'same' && !isSame(m) ? 1 : 0 }));
        labels[g].style.transform = `translate(${Math.round(x)}px, ${Math.round(place.label)}px)`;
        labels[g].lastChild.textContent = shown === 'all' ? plural(group.n, 'bug') : `${shown === 'same' ? group.same : inFront.length} of ${group.n}`;
      });
      const others = marks.filter((m) => !places.has(m.g));
      const pitch = others.length ? Math.min(10, width / others.length) : 0;
      others.forEach((m, i) => Object.assign(m.to, { x: (i + 0.5) * pitch, y: height - 34, s: Math.min(11, pitch * 1.9), a: 0.3, c: 0, h: 0 }));
      rest.classList.toggle('off', !others.length);
      rest.textContent = `${plural(others.length, 'bug')} in the other ${groups.length === 2 ? 'project' : 'projects'}`;
      rest.style.transform = `translate(0, ${Math.round(height - 24)}px)`;
    }

    const still = () => M.reduce || M.paused;
    function snap() {
      marks.forEach((m) => {
        m.pos = { ...m.to };
        m.vel = { x: 0, y: 0, s: 0, a: 0, c: 0, h: 0 };
        m.at = 0;
        m.set = true;
      });
    }
    function settle(delay) {
      aim();
      if (still() || marks.some((m) => !m.set)) snap();
      else { const now = performance.now(); marks.forEach((m) => { m.at = now + delay(m); }); }
      loop.wake();
    }

    function seed(g, m) {
      const { x, y, s, c, h } = m.pos;
      const a = M.clamp(m.pos.a, 0, 1);
      if (a < 0.01 || s < 0.5) return;
      const color = M.mix(tint.ink, tint.red, M.clamp(c, 0, 1));
      const hollow = M.clamp(h, 0, 1);
      g.save();
      g.translate(x, y + LIFT);
      g.rotate(m.tilt + M.clamp(m.vel.x * 0.0012, -0.7, 0.7));
      g.beginPath();
      g.moveTo(0, -0.4 * s);
      g.bezierCurveTo(0.1 * s, -0.2 * s, 0.25 * s, -0.04 * s, 0.25 * s, 0.14 * s);
      g.bezierCurveTo(0.25 * s, 0.29 * s, 0.14 * s, 0.38 * s, 0, 0.38 * s);
      g.bezierCurveTo(-0.14 * s, 0.38 * s, -0.25 * s, 0.29 * s, -0.25 * s, 0.14 * s);
      g.bezierCurveTo(-0.25 * s, -0.04 * s, -0.1 * s, -0.2 * s, 0, -0.4 * s);
      g.closePath();
      if (hollow < 0.99) { g.fillStyle = M.css(color, a * (1 - hollow)); g.fill(); }
      if (hollow > 0.01) { g.strokeStyle = M.css(color, a * hollow); g.lineWidth = Math.max(1.2, s * 0.05); g.stroke(); }
      g.restore();
    }

    const surface = box.querySelector('canvas');
    let view = null;
    const loop = M.loop(surface, (now, dt) => {
      if (!view || !width) return false;
      let moving = false;
      view.g.clearRect(0, 0, view.w, view.h);
      if (still()) snap();
      marks.forEach((m) => {
        if (!m.set) return;
        if (now < m.at) moving = true;
        else if (M.spring(m.pos, m.vel, m.to, dt)) moving = true;
        seed(view.g, m);
      });
      return moving;
    });
    const resized = (b) => {
      view = b;
      if (b.w === width) { loop.wake(); return; }
      width = b.w;
      aim();
      if (!marks.some((m) => m.at > performance.now())) snap();
      loop.wake();
    };
    view = M.canvas(surface, resized);
    M.onTheme(() => { tint = M.colors(); loop.wake(); });

    function sentence() {
      const all = scope === 'all';
      const d = all ? data.total : groups[scope].r;
      const where = all ? '' : ` in ${escapeHtml(d.repo)}`;
      if (stage === 'all') return `<b>${plural(d.bugs, 'bug')}</b>${all ? ` from ${plural(data.repos.length, 'project')}` : where}, all fixed in the year after the commit EvoMind was given.`;
      if (stage === 'picked') {
        const random = d.bugs_random >= 10 ? Math.round(d.bugs_random) : count(d.bugs_random);
        return `EvoMind picked ${count(d.files_top)} of ${count(d.files)} files${where} as the riskiest. They held <b>${count(d.bugs_top)} of the ${count(d.bugs)} bugs</b>, against about ${random} for the same number of random files. The other ${count(d.bugs - d.bugs_top)} were in files it did not pick.`;
      }
      if (stage === 'flagged') return `This is a separate count. The AI read every file${where}, picked or not, and pointed at the lines of <b>${count(d.found)} of the ${count(d.bugs)} bugs</b>. It missed the other ${count(d.bugs - d.found)}.`;
      if (!d.found) return `The AI pointed at the lines of <b>0 of the ${count(d.bugs)} bugs</b>${where}, so there is no same bug to count.`;
      const off = d.found - d.same_bug;
      return `The AI had the right lines for ${plural(d.found, 'bug')}${where}, but described the same bug for only <b>${count(d.same_bug)}</b>.${off > 0 ? ` The other ${count(off)}, drawn as ${off === 1 ? 'an outline' : 'outlines'}, had the right place but a different problem.` : ''}`;
    }
    function tell() {
      const d = scope === 'all' ? data.total : groups[scope].r;
      const values = [d.bugs, d.bugs_top, d.found, d.same_bug];
      pastBox.querySelectorAll('[data-stage]').forEach((b, i) => {
        b.setAttribute('aria-pressed', String(b.dataset.stage === stage));
        b.firstChild.textContent = count(values[i]);
      });
      pastBox.querySelectorAll('[data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === String(scope))));
      if (touched) says.setAttribute('aria-live', 'polite');
      says.innerHTML = sentence();
    }

    const cancel = () => { timers.forEach(clearTimeout); timers = []; };
    const later = (ms, fn) => timers.push(setTimeout(() => { timers.shift(); fn(); }, ms));
    const ripple = (m) => (chosen(m, shown) ? 40 + m.chance * 260 : 0);
    const isReview = (k) => k === 'flagged' || k === 'same';
    function show(next) {
      const apart = (shown === 'picked' && isReview(next)) || (isReview(shown) && next === 'picked');
      stage = next;
      tell();
      if (apart && !still()) {
        shown = 'all';
        settle(() => 0);
        later(520, () => { shown = next; settle(ripple); });
      } else {
        shown = next;
        settle(ripple);
      }
    }
    pastBox.onclick = (e) => {
      const button = e.target.closest('[data-stage], [data-scope]');
      if (!button) return;
      cancel();
      touched = true;
      if (button.dataset.stage) { show(button.dataset.stage); return; }
      scope = button.dataset.scope === 'all' ? 'all' : Number(button.dataset.scope);
      shown = stage;
      tell();
      settle((m) => m.chance * 160);
    };

    function finish() {
      if (!timers.length) return;
      cancel();
      if (!touched) stage = 'same';
      shown = stage;
      tell();
      aim();
      snap();
      loop.wake();
    }
    function play() {
      cancel();
      touched = false;
      scope = 'all';
      if (still()) { stage = shown = 'same'; tell(); settle(() => 0); return; }
      stage = shown = 'all';
      tell();
      aim();
      const now = performance.now();
      marks.forEach((m) => {
        m.pos = { ...m.to, x: m.to.x + (m.chance - 0.5) * 90, y: -LIFT - 20 - m.chance * 60, a: 0 };
        m.vel = { x: 0, y: 0, s: 0, a: 0, c: 0, h: 0 };
        m.set = true;
        m.at = now + m.chance * 420 + (m.to.x / Math.max(1, width)) * 260;
      });
      loop.wake();
      later(1450, () => show('picked'));
      later(4600, () => show('flagged'));
      later(7900, () => show('same'));
    }
    stage = shown = 'same';
    tell();
    if (width) settle(() => 0);
    return { play, finish };
  }

  function enter() {
    if (pendingFirst === null || !field || currentView() !== 'quality') return;
    if (pendingFirst) field.play();
    pendingFirst = null;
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
    const W = 260, H = 56;
    const values = points.map((r) => Number(r.metrics[key]));
    const top = Math.max(0.1, ...values);
    const last = values.length - 1;
    const x = (i) => 3 + (i / last) * (W - 6);
    const y = (v) => H - 3 - (v / top) * (H - 6);
    const recent = points.slice(-6).map((r) => `${fmtDate(r.created)}   ${percent(r.metrics[key])}`).join('\n');
    return `<span class="trend quality-trend" tabindex="0" role="img" data-tip="${escapeHtml(recent)}" aria-label="${name} went from ${percent(values[0])} to ${percent(values[last])} over ${values.length} reviews">
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true"><line x1="3" x2="${W - 3}" y1="${H - 3}" y2="${H - 3}" stroke="var(--hair)"/>
      <polyline points="${values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" pathLength="1" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(last).toFixed(1)}" cy="${y(values[last]).toFixed(1)}" r="3" fill="currentColor"/></svg></span>`;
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
    if (!runsDrawn && !M.reduce && !M.paused) reviewsBox.firstElementChild.classList.add('draw');
    runsDrawn = true;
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
  document.addEventListener('evo:enter', (e) => {
    if (e.detail.view !== 'quality') { if (field) field.finish(); return; }
    pendingFirst = e.detail.first;
    enter();
  });
  window.addEventListener('hashchange', open);
  document.addEventListener('evo:result', open);
  open();
})();
