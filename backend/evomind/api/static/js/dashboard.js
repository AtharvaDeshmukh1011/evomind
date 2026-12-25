const {
  bandFor, bandPill, escapeHtml, displayPath, fmtDate, repoName, formatValue, plural, shortPath,
  SAVED_REPOS, savedFile, MODEL_LABEL, FEATURE_LABEL, sortRows, matches, trendText,
} = window.EvoHelpers;

const form = document.getElementById('analyzeForm');
const btn = document.getElementById('analyzeBtn');
const btnLabel = btn.querySelector('.btn-label');
const statusLine = document.getElementById('statusLine');
const results = document.getElementById('results');
const emptyState = document.getElementById('emptyState');
const sidebar = document.getElementById('sidebar');
let currentRepo = null;
let lastData = null;
let savedOnly = false;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const arrived = new Set();
const root = document.documentElement;
const sheet = document.getElementById('sheet');
let shownView = null;
let scanning = false;
const calm = () => reduceMotion || EvoMotion.paused;

const VIEW_SUB = {
  risk: (d) => `The files most likely to need a bug fix in the next ${d.horizon_days === 365 ? 'year' : `${d.horizon_days} days`}.`,
  architecture: () => 'How the files lean on each other, and where they go in circles.',
  model: () => 'What the model learned from, and how well it guesses.',
  'pull-requests': () => 'What a pull request touches, scored before you merge it.',
  review: () => 'An AI reads the riskiest files. A stronger one checks what it finds.',
  quality: () => 'How often EvoMind is right, measured on real past bugs.',
};
const VIEWS = ['risk', 'architecture', 'model', 'pull-requests', 'review', 'quality'];
function currentView() {
  const v = location.hash.slice(1);
  if (VIEWS.includes(v)) return v;
  return v && shownView ? shownView : 'risk';
}
function showView() {
  const view = currentView();
  shownView = view;
  document.querySelectorAll('[data-view-panel]').forEach(el => { el.hidden = el.dataset.viewPanel !== view; });
  document.querySelectorAll('.nav-item[data-view]').forEach(a => {
    if (a.dataset.view === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  moveNavLine();
  if (lastData && !scanning) document.getElementById('pageSub').textContent = VIEW_SUB[view](lastData);
}

const viewNav = sidebar.querySelector('nav');
const navLine = viewNav.querySelector('.nav-line');
const linePos = { x: 0, w: 0 }, lineVel = { x: 0, w: 0 };
let lineGoal = null, lineMoving = false;
function paintNavLine() {
  navLine.style.transform = `translateX(${linePos.x}px) scaleX(${linePos.w})`;
}
const lineLoop = EvoMotion.loop(viewNav, (now, dt) => {
  lineMoving = !!lineGoal && EvoMotion.spring(linePos, lineVel, lineGoal, dt);
  if (!lineMoving) Object.assign(linePos, lineGoal);
  paintNavLine();
  return lineMoving;
});
function moveNavLine(snap) {
  const item = viewNav.querySelector('[aria-current="page"]');
  if (!item || !viewNav.offsetWidth) return;
  lineGoal = { x: item.offsetLeft, w: item.offsetWidth };
  if (snap || calm() || !linePos.w) {
    Object.assign(linePos, lineGoal);
    Object.assign(lineVel, { x: 0, w: 0 });
    lineMoving = false;
    paintNavLine();
  } else {
    lineMoving = true;
    lineLoop.wake();
  }
}
new ResizeObserver(() => moveNavLine(!lineMoving)).observe(viewNav);

function playArrival(view) {
  if (calm()) return;
  const panel = document.querySelector(`[data-view-panel="${view}"]`);
  panel.classList.add('arrive');
  setTimeout(() => panel.classList.remove('arrive'), 2200);
  if (view === 'risk') countUpKpis();
}

function enterView(detail) {
  if (!lastData || scanning || document.body.classList.contains('locked')) return;
  const view = shownView;
  const first = !arrived.has(view);
  arrived.add(view);
  if (first) playArrival(view);
  document.dispatchEvent(new CustomEvent('evo:enter', { detail: { view, first, data: lastData, ...detail } }));
}

function countUp(el, to, format, duration = 900) {
  if (calm() || !Number.isFinite(to)) return;
  const start = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - start) / duration);
    el.firstChild.nodeValue = format(to * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function countUpKpis() {
  document.querySelectorAll('[data-count]').forEach(el => {
    const digits = Number(el.dataset.digits || 0);
    const suffix = el.dataset.suffix || '';
    if (el.firstChild && el.firstChild.nodeType === 3) countUp(el, Number(el.dataset.count), v => v.toFixed(digits) + suffix);
  });
}
document.addEventListener('evo:shown', (e) => {
  moveNavLine(true);
  enterView(e.detail || {});
});

function changeView() {
  if (currentView() === shownView) return;
  window.scrollTo(0, 0);
  document.dispatchEvent(new CustomEvent('evo:view'));
  showView();
  enterView();
}
window.addEventListener('hashchange', () => {
  closeMenu();
  const pen = window.EvoPen;
  const next = currentView();
  if (next === shownView && !(pen && pen.covering())) return;
  if (root.dataset.sheets === 'picking' || document.body.classList.contains('locked')) { changeView(); return; }
  if (pen) { pen.sweep(changeView, { red: next === 'review' }); return; }
  if (!document.startViewTransition || calm()) { changeView(); return; }
  root.classList.toggle('swap-far', scrollY > 0);
  const swap = document.startViewTransition(changeView);
  swap.ready.catch(() => {});
  swap.finished.catch(() => {}).finally(() => root.classList.remove('swap-far'));
});

const narrow = matchMedia('(max-width: 860px)');
const menuToggle = document.getElementById('menuToggle');
const behindMenu = [document.querySelector('.skip-link'), document.querySelector('.shell-brand'), menuToggle, document.querySelector('.main'), document.getElementById('toTop')];
function openMenu() {
  sidebar.classList.add('open');
  sidebar.setAttribute('role', 'dialog');
  sidebar.setAttribute('aria-modal', 'true');
  sidebar.setAttribute('aria-label', 'Menu');
  root.classList.add('menu-open');
  menuToggle.setAttribute('aria-expanded', 'true');
  behindMenu.forEach(el => { el.inert = true; });
  document.getElementById('menuClose').focus();
}
function closeMenu(focusToggle) {
  if (!sidebar.classList.contains('open')) return;
  sidebar.classList.remove('open');
  ['role', 'aria-modal', 'aria-label'].forEach(name => sidebar.removeAttribute(name));
  root.classList.remove('menu-open');
  menuToggle.setAttribute('aria-expanded', 'false');
  behindMenu.forEach(el => { el.inert = false; });
  if (focusToggle) menuToggle.focus();
}
menuToggle.addEventListener('click', openMenu);
document.getElementById('menuClose').addEventListener('click', () => closeMenu(true));
viewNav.addEventListener('click', (e) => { if (e.target.closest('a')) closeMenu(true); });
narrow.addEventListener('change', () => closeMenu());

const scanAgain = document.getElementById('scanAgain');
const scanOpen = document.getElementById('scanOpen');
const repoInput = document.getElementById('repo');
function setScanForm(open, focusInput) {
  scanAgain.classList.toggle('open', open);
  scanOpen.setAttribute('aria-expanded', String(open));
  if (open && focusInput) repoInput.focus({ preventScroll: true });
}
scanOpen.addEventListener('click', () => {
  const open = !scanAgain.classList.contains('open');
  if (!open) clearError();
  setScanForm(open, true);
});
repoInput.addEventListener('input', () => { if (!statusLine.hidden) clearError(); });

const motionToggle = document.getElementById('motionToggle');
function syncMotion() {
  const paused = motionToggle.getAttribute('aria-pressed') === 'true';
  const label = paused ? 'Play motion' : 'Pause motion';
  const labelEl = document.getElementById('motionLabel');
  if (labelEl.textContent !== label) labelEl.textContent = label;
  if (paused === EvoMotion.paused) return;
  EvoMotion.setPaused(paused);
  root.classList.toggle('motion-paused', paused);
  if (paused) moveNavLine(true);
}
new MutationObserver(syncMotion).observe(motionToggle, { attributes: true, attributeFilter: ['aria-pressed'] });
motionToggle.addEventListener('click', () => setTimeout(syncMotion));
showView();

const themeLabel = document.getElementById('themeLabel');
function effectiveTheme() {
  return document.documentElement.getAttribute('data-theme') || 'light';
}
const frontTheme = document.getElementById('frontTheme');
function syncThemeLabel() {
  const next = effectiveTheme() === 'dark' ? 'Light theme' : 'Dark theme';
  themeLabel.textContent = next;
  frontTheme.setAttribute('aria-label', `Switch to ${next.toLowerCase()}`);
}
function flipTheme(e) {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
  const apply = () => {
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('evomind-theme', next); } catch {}
    syncThemeLabel();
  };
  const origin = e && e.currentTarget && e.currentTarget.getBoundingClientRect();
  if (!document.startViewTransition || calm() || !origin) { apply(); return; }
  const x = origin.left + origin.width / 2, y = origin.top + origin.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.classList.add('theme-wipe');
  const wipe = document.startViewTransition(apply);
  wipe.ready.then(() => root.animate(
    { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
    { duration: 650, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
  )).catch(() => {});
  wipe.finished.finally(() => root.classList.remove('theme-wipe'));
}
document.getElementById('themeToggle').addEventListener('click', flipTheme);
frontTheme.addEventListener('click', flipTheme);
syncThemeLabel();

const optionsBtn = document.getElementById('optionsBtn');
const optionsPanel = document.getElementById('optionsPanel');
function setOptions(open) {
  optionsPanel.hidden = !open;
  optionsBtn.setAttribute('aria-expanded', String(open));
}
optionsBtn.addEventListener('click', () => setOptions(optionsPanel.hidden));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  setOptions(false);
  closeRecommendation();
  hideTip();
  closeMenu(true);
  if (scanAgain.contains(document.activeElement) && lastData) {
    clearError();
    setScanForm(false);
    scanOpen.focus();
  }
});

function selectAllOnFocus(el) {
  el.addEventListener('focus', () => el.select());
  el.addEventListener('mouseup', (e) => {
    if (document.activeElement === el) e.preventDefault();
  });
}
['repo', 'horizon', 'trainFraction'].forEach(id => selectAllOnFocus(document.getElementById(id)));

document.querySelectorAll('[data-repo]').forEach(b => b.addEventListener('click', () => {
  const input = document.getElementById('repo');
  input.value = b.dataset.repo;
  setScanForm(true);
  input.focus();
}));

function setCount(el, value, digits, suffix = '') {
  el.textContent = value.toFixed(digits) + suffix;
  el.dataset.count = value;
  el.dataset.digits = digits;
  el.dataset.suffix = suffix;
}

const tip = document.createElement('div');
tip.className = 'tip';
tip.setAttribute('role', 'tooltip');
document.body.appendChild(tip);
let tipFor = null;
function showTip(el) {
  const text = el.dataset.tip || (narrow.matches ? '' : el.textContent.trim());
  if (!text) return;
  tipFor = el;
  tip.textContent = text;
  tip.classList.add('show');
  const r = el.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const x = Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2));
  const above = r.top - t.height - 8;
  tip.style.left = `${x}px`;
  tip.style.top = `${above < 8 ? r.bottom + 8 : above}px`;
}
function hideTip() {
  tipFor = null;
  tip.classList.remove('show');
}
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest('[data-tip]');
  if (el && el !== tipFor) showTip(el);
  else if (!el && tipFor) hideTip();
});
document.addEventListener('focusin', (e) => { const el = e.target.closest('[data-tip]'); if (el) showTip(el); });
document.addEventListener('focusout', hideTip);
addEventListener('scroll', hideTip, { passive: true });
document.addEventListener('click', () => setTimeout(() => { if (tipFor && tipFor.isConnected) showTip(tipFor); }, 60));

const progressPanel = document.getElementById('progressPanel');
const progressSteps = document.getElementById('progressSteps');
const progressElapsedEl = document.getElementById('progressElapsed');
let progressStartTime = null;
let progressTimerId = null;

function resetProgress() {
  progressSteps.innerHTML = '';
  progressStartTime = Date.now();
  updateElapsed();
  if (progressTimerId) clearInterval(progressTimerId);
  progressTimerId = setInterval(updateElapsed, 1000);
  progressPanel.hidden = false;
}
function updateElapsed() {
  const secs = Math.floor((Date.now() - progressStartTime) / 1000);
  progressElapsedEl.textContent = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
}
function markLastStepDone() {
  const prev = progressSteps.lastElementChild;
  if (prev && prev.classList.contains('active')) {
    prev.classList.remove('active');
    prev.classList.add('done');
    prev.querySelector('.state').textContent = '✓';
  }
}
function addProgressStep(message) {
  markLastStepDone();
  const li = document.createElement('li');
  li.className = 'active';
  li.innerHTML = '<span class="state"><span class="spinner" aria-hidden="true"></span></span><span></span>';
  li.lastElementChild.textContent = message;
  progressSteps.appendChild(li);
}
function finishProgress() {
  if (progressTimerId) { clearInterval(progressTimerId); progressTimerId = null; }
  markLastStepDone();
  progressPanel.hidden = true;
}

function showError(message) {
  statusLine.textContent = message;
  statusLine.hidden = false;
  repoInput.setAttribute('aria-invalid', 'true');
  repoInput.setAttribute('aria-describedby', 'statusLine');
}
function clearError() {
  statusLine.hidden = true;
  repoInput.removeAttribute('aria-invalid');
  repoInput.removeAttribute('aria-describedby');
}

const STATIC = !!window.EVOMIND_STATIC;
const API = String(window.EVOMIND_API || '').replace(/\/$/, '');
const LIVE = !STATIC || !!API;
const REPLAY_STEPS = [
  'Cloning repository…', 'Mining commit history…', 'Reading code at the training cutoff…',
  "Reading the repository's current state…", 'Computing code metrics and building features…',
  'Tracing bug-inducing commits (SZZ)…', 'Reading earlier snapshots for risk trends…',
  'Training Random Forest and Logistic Regression models…', "Scoring the repository's current files…",
  'Computing risk trends…', 'Building the dependency graph…', 'Done.',
];
const LIVE_ONLY = 'the live version of EvoMind. Run it locally to use this.';
const SERVER_DOWN = API
  ? 'Could not reach the live EvoMind server. It sleeps when nobody has used it for a while and takes about a minute to wake up, so please try again shortly.'
  : 'Analysis failed: the connection to the server was lost. Check that the EvoMind server is running, then try again.';

function replaySaved(repo) {
  const handlers = {};
  const fake = { closed: false, addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); }, close() { fake.closed = true; } };
  const emit = (type, payload) => { if (!fake.closed) (handlers[type] || []).forEach(fn => fn({ data: JSON.stringify(payload) })); };
  setTimeout(async () => {
    const file = savedFile(repo);
    if (!file) {
      emit('error', { detail: `This online demo shows saved analyses only (${SAVED_REPOS.join(', ')}). Run EvoMind locally to scan any repository.` });
      return;
    }
    let data;
    try { data = await (await fetch(file)).json(); } catch (_) { emit('error', { detail: 'The saved analysis could not be loaded.' }); return; }
    for (const step of REPLAY_STEPS) {
      emit('progress', { message: step });
      await new Promise(r => setTimeout(r, 900));
    }
    emit('result', data);
  }, 300);
  return fake;
}

if (STATIC) {
  const docs = document.querySelector('a[href="/docs"]');
  if (docs) docs.hidden = true;
  const note = document.getElementById('staticNote');
  if (note) {
    if (API) note.textContent = 'pick a saved repo for an instant demo, or paste any public GitHub repo to scan it live.';
    note.hidden = false;
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const repo = document.getElementById('repo').value.trim();
  const horizon_days = parseInt(document.getElementById('horizon').value, 10);
  const train_fraction = parseFloat(document.getElementById('trainFraction').value);
  const use_llm_szz = document.getElementById('useLlmSzz').checked;
  if (!repo || scanning) return;

  const stamp = document.getElementById('stamp');
  const lastStamp = stamp.textContent;
  scanning = true;
  sheet.classList.add('scanning');
  setScanForm(false);
  clearError();
  if (currentView() !== 'risk') history.replaceState(null, '', '#risk');
  showView();
  window.scrollTo(0, 0);
  document.dispatchEvent(new CustomEvent('evo:view'));
  setOptions(false);
  btn.disabled = true;
  btnLabel.textContent = 'Analyzing…';
  results.hidden = true;
  emptyState.hidden = true;
  document.getElementById('pageTitle').textContent = repoName(repo);
  document.title = `${repoName(repo)} · EvoMind`;
  document.getElementById('pageSub').textContent = 'Analysis in progress.';
  stamp.textContent = '';
  resetProgress();

  const params = new URLSearchParams({ repo, horizon_days, train_fraction, top_n: 30, use_llm_szz });
  const replay = STATIC && (!API || !!savedFile(repo));
  const es = replay ? replaySaved(repo) : new EventSource(`${API}/analyze/stream?${params.toString()}`);

  es.addEventListener('progress', (ev) => {
    const message = JSON.parse(ev.data).message;
    addProgressStep(message);
    document.dispatchEvent(new CustomEvent('evo:progress', { detail: message }));
  });

  es.addEventListener('queue', (ev) => {
    const message = JSON.parse(ev.data).message;
    document.getElementById('pageSub').textContent = message;
    document.dispatchEvent(new CustomEvent('evo:queue', { detail: message }));
  });

  es.addEventListener('result', (ev) => {
    const data = JSON.parse(ev.data);
    finishProgress();
    currentRepo = repo;
    savedOnly = replay;
    endScan();
    render(data);
    document.dispatchEvent(new CustomEvent('evo:result', { detail: data }));
    stamp.textContent = replay ? 'Saved analysis' : `Analysed ${new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    btn.disabled = false;
    btnLabel.textContent = 'Analyze';
    es.close();
  });

  es.addEventListener('error', (ev) => {
    finishProgress();
    endScan();
    let message = SERVER_DOWN;
    if (ev.data) {
      try { message = JSON.parse(ev.data).detail || message; } catch (_) {}
    }
    showError(message);
    document.dispatchEvent(new CustomEvent('evo:error', { detail: message }));
    results.hidden = !lastData;
    emptyState.hidden = !!lastData;
    stamp.textContent = lastStamp;
    if (lastData) {
      renderTitle(lastData);
      showView();
      enterView();
    }
    setScanForm(true, !document.body.classList.contains('locked'));
    btn.disabled = false;
    btnLabel.textContent = 'Analyze';
    es.close();
  });
});

function endScan() {
  scanning = false;
  sheet.classList.remove('scanning');
}

function renderTitle(data) {
  document.getElementById('pageTitle').textContent = repoName(data.repo || currentRepo || '');
  document.title = `${repoName(data.repo || currentRepo || '')} · EvoMind`;
}

function render(data) {
  lastData = data;
  arrived.clear();
  emptyState.hidden = true;
  clearError();
  results.hidden = false;
  renderTitle(data);
  renderHistory(data);

  const top = data.top_risk_files[0];
  if (top) setCount(document.getElementById('statTopRisk'), top.risk_score, 2);
  else { document.getElementById('statTopRisk').textContent = '—'; delete document.getElementById('statTopRisk').dataset.count; }
  document.getElementById('statTopRisk').style.color = !top ? '' : top.risk_score >= 0.66 ? 'var(--negative)' : top.risk_score >= 0.5 ? 'var(--warning)' : 'var(--positive)';
  document.getElementById('statTopRiskFile').textContent = top ? shortPath(top.file_path).replace(/\//g, '/\u200b') : 'No files scored';
  document.getElementById('statTopRiskFile').title = top ? displayPath(top.file_path) : '';

  const withTrend = data.top_risk_files.filter(f => f.trend_delta !== null && f.trend_delta !== undefined);
  const rising = withTrend.filter(f => f.trend_delta > 0.02).length;
  const risingEl = document.getElementById('statRising');
  risingEl.innerHTML = withTrend.length ? `${rising}<small>of ${withTrend.length}</small>` : '—';
  if (withTrend.length) { risingEl.dataset.count = rising; risingEl.dataset.digits = 0; risingEl.dataset.suffix = ''; } else delete risingEl.dataset.count;
  document.getElementById('statRising').style.color = rising ? 'var(--warning)' : 'var(--positive)';
  document.getElementById('statRisingSub').textContent = withTrend.length ? 'up more than 0.02 since first scored' : 'Not enough history for a trend';

  setCount(document.getElementById('statPositiveRate'), data.training_positive_rate * 100, 1, '%');
  document.getElementById('statFiles').textContent = `of ${data.training_files} files, cutoff ${fmtDate(data.cutoff)}`;

  const best = data.evaluation.find(r => r.model_name === data.best_model) || data.evaluation[0];
  if (best && Number.isFinite(best.roc_auc)) setCount(document.getElementById('statBestScore'), best.roc_auc, 3);
  else { document.getElementById('statBestScore').textContent = 'n/a'; delete document.getElementById('statBestScore').dataset.count; }
  document.getElementById('statBestScore').style.color = !best || !Number.isFinite(best.roc_auc) ? '' : best.roc_auc >= 0.8 ? 'var(--positive)' : best.roc_auc >= 0.7 ? 'var(--accent-2)' : 'var(--warning)';
  document.getElementById('statBestModel').textContent = MODEL_LABEL[data.best_model] || data.best_model;

  const llmSzzNote = document.getElementById('llmSzzNote');
  if (data.llm_szz_assessed !== null && data.llm_szz_assessed !== undefined) {
    const total = data.llm_szz_assessed + data.llm_szz_fallback;
    llmSzzNote.hidden = false;
    if (data.llm_szz_assessed === 0 && data.llm_szz_fallback > 0) {
      llmSzzNote.textContent = `LLM-assisted SZZ was requested, but all ${plural(data.llm_szz_fallback, 'candidate')} fell back to plain SZZ. Check that GROQ_API_KEY is set on the server.`;
    } else {
      llmSzzNote.textContent = `LLM-assisted SZZ assessed ${data.llm_szz_assessed} of ${plural(total, 'candidate')}` +
        (data.llm_szz_fallback ? `; ${data.llm_szz_fallback} fell back to plain SZZ.` : '.');
    }
  } else {
    llmSzzNote.hidden = true;
  }

  renderMetricTable(data.evaluation, data.best_model);
  renderFeatureImportance(data.feature_importances, data.feature_importance_kind);

  riskFilesData = data.top_risk_files.map((f, i) => ({ ...f, originalRank: i + 1 }));
  riskFilter = '';
  document.getElementById('riskSearch').value = '';
  applyRiskView();
  document.getElementById('navRiskCount').textContent = riskFilesData.length || '';

  coupledFilesData = data.most_coupled_files;
  couplingFilter = '';
  document.getElementById('couplingSearch').value = '';
  document.getElementById('depEdgeCount').textContent = data.dependency_edge_count;
  applyCouplingView();
  renderCycles(data.cyclic_groups);

  roResults.innerHTML = '';
  prResult.innerHTML = '';
  prStatus.hidden = true;
  showView();
  document.dispatchEvent(new CustomEvent('evo:data', { detail: data }));
  enterView();
}

function wireSortableHeaders(theadEl, state, applyFn) {
  theadEl.querySelectorAll('th[data-sort]').forEach(th => {
    th.querySelector('.sort').addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.key === key) {
        state.dir = state.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.key = key;
        state.dir = th.dataset.sortDefault || 'desc';
      }
      theadEl.querySelectorAll('th[data-sort]').forEach(h => h.removeAttribute('aria-sort'));
      th.setAttribute('aria-sort', state.dir === 'asc' ? 'ascending' : 'descending');
      applyFn();
    });
  });
}
