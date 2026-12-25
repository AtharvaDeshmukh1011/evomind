(() => {
  const M = window.EvoMotion;
  const PAGES = [['risk', 'Ranking'], ['architecture', 'Architecture'], ['model', 'Model'], ['pull-requests', 'Pull requests'], ['review', 'AI review'], ['quality', 'Quality']];
  const EASE = 'cubic-bezier(0.3, 0.7, 0.2, 1)';
  const FLY = 460, HOT = 0.5;
  const page = document.documentElement;
  const main = document.querySelector('.main');
  const header = document.querySelector('.shell');
  const wide = document.getElementById('sheetsOpen');
  const phone = document.getElementById('menuToggle');
  const tools = document.querySelector('#sidebar .bottom');

  const box = document.createElement('div');
  box.className = 'sheets';
  box.id = 'sheets';
  box.hidden = true;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'All pages');
  box.setAttribute('data-lenis-prevent', '');
  box.innerHTML = `<p class="sheets-name" aria-hidden="true">All pages</p>
    <button class="sheets-close" type="button" aria-label="Close all pages"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    <nav class="sheets-grid" aria-label="All pages">${PAGES.map(([view, name]) => `<a class="leaf" href="#${view}" data-leaf="${view}"><span class="leaf-title">${name}</span><span class="leaf-pic"></span><span class="leaf-fact"></span></a>`).join('')}</nav>
    <div class="sheets-tools"></div>`;
  document.body.append(box);
  const grid = box.querySelector('.sheets-grid');
  const shut = box.querySelector('.sheets-close');
  const leaves = [...grid.children];
  const leafOf = (view) => leaves.find((el) => el.dataset.leaf === view);

  [...tools.children].forEach((from) => {
    const copy = from.cloneNode(true);
    copy.dataset.of = from.id;
    copy.removeAttribute('id');
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    box.querySelector('.sheets-tools').append(copy);
    if (from.tagName !== 'BUTTON') return;
    const label = copy.querySelector('.label');
    const sync = () => {
      const text = from.querySelector('.label').textContent;
      if (label.textContent !== text) label.textContent = text;
      if (from.hasAttribute('aria-pressed')) copy.setAttribute('aria-pressed', from.getAttribute('aria-pressed'));
    };
    copy.addEventListener('click', () => from.click());
    new MutationObserver(sync).observe(from, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-pressed'] });
    sync();
  });

  let state = 'shut', turn = 0, scrolled = 0, asleep = [], past = null;
  const moves = new Set();
  const ready = () => !!lastData && !scanning && !results.hidden;
  const plain = () => calm() || document.hidden || !!(window.EvoPen && window.EvoPen.covering());
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const n1 = (v) => v.toFixed(1);
  const last = (path) => displayPath(path).split('/').slice(/__init__\.py$/.test(path) ? -2 : -1).join('/');
  const words = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

  function bar(x, y, w, h, kind = '', r = Math.min(w, h) / 2) {
    return `<rect class="${kind}" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="${n1(r)}"/>`;
  }
  function clip(text, room) {
    const fits = Math.max(3, Math.floor(room / 6.7));
    return escapeHtml(text.length > fits ? `${text.slice(0, fits - 1)}…` : text);
  }

  function rankPic(w, h) {
    const seen = new Set();
    const files = [...lastData.top_risk_files, ...(lastData.city || [])]
      .filter((f) => Number.isFinite(f.risk_score) && !seen.has(f.file_path) && seen.add(f.file_path))
      .sort((a, b) => b.risk_score - a.risk_score);
    if (!files.length) return { none: 'No files were scored.' };
    const top = files.slice(0, 8), rest = files.slice(8);
    const named = w >= 240, left = named ? Math.min(150, w * 0.42) : 0, room = w - left - (named ? 36 : 0);
    const foot = rest.length ? h * 0.24 : 0, row = Math.min(30, (h - foot) / top.length), thick = M.clamp(row * 0.34, 2.5, 8);
    let out = top.map((f, i) => {
      const y = (i + 0.5) * row, hot = f.risk_score >= HOT ? 'red' : '';
      const text = named ? `<text class="code" x="0" y="${n1(y + 4)}">${clip(last(f.file_path), left - 10)}</text><text x="${n1(w)}" y="${n1(y + 4)}" text-anchor="end">${f.risk_score.toFixed(2)}</text>` : '';
      return text + bar(left, y - thick / 2, Math.max(3, f.risk_score * room), thick, hot);
    }).join('');
    const gap = Math.min(7, (w - 3) / Math.max(1, rest.length - 1)), slim = Math.min(2.5, Math.max(0.6, gap * 0.5));
    out += rest.map((f, i) => {
      const tall = 2 + f.risk_score * Math.max(4, foot - 12);
      return bar(i * gap, h - tall, slim, tall, f.risk_score >= HOT ? 'red' : 'mid');
    }).join('');
    return { out, fact: `${last(top[0].file_path)} is highest, ${top[0].risk_score.toFixed(2)}` };
  }

  function archPic(w, h) {
    const linked = (lastData.most_coupled_files || []).filter((f) => f.afferent + f.efferent > 0);
    if (!linked.length) return { none: 'No imports between files of this repository were found.' };
    const files = linked.sort((a, b) => b.afferent + b.efferent - a.afferent - a.efferent).slice(0, M.clamp(Math.floor(h / 15), 5, 16))
      .sort((a, b) => b.afferent - a.afferent || b.efferent - a.efferent);
    const mid = w >= 240 ? Math.min(150, w * 0.42) : 8, row = h / files.length;
    const x0 = (w - mid) / 2, x1 = (w + mid) / 2;
    const most = Math.max(...files.map((f) => Math.max(f.afferent, f.efferent)));
    let lines = '', knots = '';
    ['afferent', 'efferent'].forEach((side, s) => {
      const total = files.reduce((sum, f) => sum + f[side], 0);
      const unit = Math.max(1, total / 110);
      const counts = files.map((f) => (f[side] ? Math.max(1, Math.round(f[side] / unit)) : 0));
      const all = counts.reduce((a, b) => a + b, 0), pitch = Math.min(6, h / Math.max(1, all));
      const near = s ? x1 : x0, far = s ? w : 0, half = (near + far) / 2;
      let at = (h - all * pitch) / 2;
      files.forEach((f, i) => {
        const y = (i + 0.5) * row, knot = Math.max(1.5, row * 0.72 * f[side] / most);
        for (let j = 0; j < counts[i]; j++, at += pitch) {
          const yk = y + ((j + 0.5) / counts[i] - 0.5) * knot, ye = at + pitch / 2;
          lines += `M${n1(near)} ${n1(yk)}C${n1(half)} ${n1(yk)} ${n1(half)} ${n1(ye)} ${n1(far)} ${n1(ye)}`;
        }
        if (counts[i]) knots += bar(s ? near : near - 3, y - knot / 2, 3, knot, '', 1);
      });
    });
    const names = mid > 100 ? files.map((f, i) => `<text class="code" x="${n1(w / 2)}" y="${n1((i + 0.5) * row + 4)}" text-anchor="middle">${clip(last(f.file_path), mid - 16)}</text>`).join('') : '';
    const rings = (lastData.cyclic_groups || []).length;
    return { out: `<path class="strand" d="${lines}"/>${knots}${names}`, fact: `${words(lastData.dependency_edge_count, 'import')}, ${words(rings, 'circular group')}` };
  }

  function modelPic(w, h) {
    const rows = lastData.evaluation || [];
    const best = rows.find((r) => r.model_name === lastData.best_model) || rows[0];
    if (!best) return { none: 'No evaluation reported.' };
    const name = MODEL_LABEL[best.model_name] || best.model_name, auc = best.roc_auc;
    const known = Number.isFinite(auc);
    const right = !known ? 0 : auc >= 1 ? 100 : auc <= 0 ? 0 : M.clamp(Math.round(auc * 100), 1, 99);
    const cols = w > h * 1.25 ? 20 : 10, lines = 100 / cols, cell = w / cols, line = h / lines;
    const r = Math.min(cell * 0.2, line * 0.1), arm = Math.min(line * 0.28, cell * 1.1);
    let out = '';
    for (let i = 0; i < 100; i++) {
      const x = (i % cols + 0.5) * cell, y = (Math.floor(i / cols) + 0.5) * line;
      if (!known) { out += `<path class="stem" d="M${n1(x - r * 1.2)} ${n1(y)}h${n1(r * 2.4)}"/>`; continue; }
      const up = i < right ? -arm : arm;
      out += `<path class="stem" d="M${n1(x)} ${n1(y - arm)}v${n1(arm * 2)}"/><circle class="red" cx="${n1(x)}" cy="${n1(y + up)}" r="${n1(r)}"/><circle cx="${n1(x)}" cy="${n1(y - up)}" r="${n1(r * (i < right ? 0.72 : 1))}"/>`;
    }
    return { out, fact: known ? `${name}, ROC-AUC ${auc.toFixed(3)}` : `${name} could not be measured` };
  }

  function pullPic(w, h) {
    const real = document.querySelector('#prResult .pr-table, #prResult .pr-unscored');
    const scores = real ? [...document.querySelectorAll('#prResult .pr-table .pr-score')].map((el) => Number(el.textContent)).filter(Number.isFinite)
      : lastData.top_risk_files.slice(0, 3).map((f) => f.risk_score);
    const blank = real ? document.querySelectorAll('#prResult .pr-unscored li').length : 0;
    const count = scores.length + blank;
    if (!count) return { none: 'This analysis scored no files.' };
    const base = h - 8, up = base - Math.min(46, h * 0.26), a = w * 0.05, b = w * 0.21;
    const rise = (up - 20) / M.clamp(Math.max(0, ...scores) + 0.06, 0.66, 1);
    const slot = Math.min(w * 0.2, w * 0.54 / count), thick = M.clamp(slot * 0.42, 1.4, 20), from = w / 2 - slot * (count - 1) / 2;
    let out = `<path class="trunk" d="M0 ${n1(base)}H${n1(w)}"/><path class="branch" d="M${n1(a)} ${n1(base)}C${n1((a + b) / 2)} ${n1(base)} ${n1((a + b) / 2)} ${n1(up)} ${n1(b)} ${n1(up)}H${n1(w - b)}C${n1(w - (a + b) / 2)} ${n1(up)} ${n1(w - (a + b) / 2)} ${n1(base)} ${n1(w - a)} ${n1(base)}"/><circle cx="${n1(a)}" cy="${n1(base)}" r="4"/><circle cx="${n1(w - a)}" cy="${n1(base)}" r="4"/>`;
    if (scores.length) out += `<path class="half" d="M0 ${n1(up - rise * HOT)}H${n1(w)}"/>`;
    scores.forEach((v, i) => {
      const x = from + slot * i, tall = Math.max(3, v * rise), hot = v >= HOT ? 'red' : '';
      out += bar(x - thick / 2, up - tall, thick, tall, real ? hot : `outline ${hot}`, Math.min(3, thick / 2));
      if (slot >= 27) out += `<text class="${hot}" x="${n1(x)}" y="${n1(up - tall - 7)}" text-anchor="middle">${v.toFixed(2)}</text>`;
    });
    for (let i = 0; i < blank; i++) out += `<circle class="hole" cx="${n1(from + slot * (scores.length + i))}" cy="${n1(up)}" r="${n1(M.clamp(slot * 0.3, 1.5, 5))}"/>`;
    const high = scores.filter((v) => v >= HOT).length;
    return { out, fact: real ? `${words(count, 'file')} changed, ${high} high risk` : count === 1 ? 'An example with the only file scored' : `An example with the ${count} riskiest files` };
  }

  function reviewPic(w, h) {
    const marks = [...document.querySelectorAll('#reviewSieve .mark')].map((el) => ['rejected', 'unsure', 'unverified'].find((k) => el.classList.contains(k)) || 'confirmed');
    if (!marks.length) return { none: document.querySelector('#reviewSieve .sieve-none') ? 'The AI found nothing to check.' : 'No AI review of this repository yet.' };
    let pitch = Math.min(w / marks.length, h * 0.2);
    if (pitch < 9) for (pitch = 9; pitch > 2 && Math.ceil(marks.length / Math.floor(w / pitch)) * pitch > h * 0.3;) pitch -= 0.5;
    const cols = Math.max(1, Math.floor(w / pitch + 0.001)), step = w / Math.min(marks.length, cols);
    const r = Math.max(1, pitch * 0.38), line = h * 0.62, piles = {};
    let out = `<path class="half" d="M0 ${n1(line)}H${n1(w)}"/>`;
    marks.forEach((kind, i) => {
      const band = kind === 'confirmed' || kind === 'unverified' ? 'likely' : kind, key = `${band}${i % cols}`;
      const level = piles[key] = (piles[key] || 0) + 1;
      const floor = band === 'rejected' ? h * 0.3 : band === 'unsure' ? line - 1 : h - 1;
      const look = { rejected: 'hole thin', unsure: 'mid', unverified: 'hole', confirmed: '' }[kind];
      out += `<circle class="${look}" cx="${n1((i % cols + 0.5) * step)}" cy="${n1(floor - r - (level - 1) * pitch)}" r="${n1(r)}"/>`;
    });
    const likely = marks.filter((k) => k === 'confirmed' || k === 'unverified').length;
    return { out, fact: `${likely} likely of ${words(marks.length, 'finding')}` };
  }

  function qualityPic(w, h) {
    if (!past) return { none: past === false ? 'The results on past bugs could not be loaded.' : '' };
    const groups = past.repos.filter((r) => r.bugs > 0);
    if (!groups.length) return { none: 'No results on past bugs.' };
    const room = w - Math.min(18, w * 0.05) * (groups.length - 1);
    let p = 22, cols = [];
    for (; p > 2; p -= 0.5) {
      cols = groups.map((r) => {
        for (let c = 1; c <= r.bugs; c++) if ((Math.ceil((r.bugs - r.bugs_top) / c) + Math.ceil(r.bugs_top / c)) * p + 14 <= h) return c;
        return r.bugs;
      });
      if (cols.reduce((a, b) => a + b, 0) * p <= room) break;
    }
    const spare = groups.length > 1 ? (w - cols.reduce((a, b) => a + b, 0) * p) / (groups.length - 1) : 0;
    let x = 0, out = '';
    const seed = (cx, cy, i, kind) => {
      const tilt = ((i * 7919 + 37) % 997) / 997 * 46 - 23;
      out += `<path class="${kind}" transform="translate(${n1(cx)} ${n1(cy)}) rotate(${n1(tilt)}) scale(${(p * 0.92).toFixed(2)})" d="M0-.4C.1-.2.25-.04.25.14.25.29.14.38 0 .38-.14.38-.25.29-.25.14-.25-.04-.1-.2 0-.4Z"/>`;
    };
    groups.forEach((r, g) => {
      const c = cols[g];
      for (let i = 0; i < r.bugs - r.bugs_top; i++) seed(x + (i % c + 0.5) * p, (Math.floor(i / c) + 0.5) * p, i, 'dim');
      for (let i = 0; i < r.bugs_top; i++) seed(x + (i % c + 0.5) * p, h - (Math.floor(i / c) + 0.5) * p, i + 5, 'red');
      x += c * p + spare;
    });
    return { out, fact: `Riskiest files held ${past.total.bugs_top} of ${past.total.bugs} past bugs` };
  }

  const PICS = { risk: rankPic, architecture: archPic, model: modelPic, 'pull-requests': pullPic, review: reviewPic, quality: qualityPic };

  function draw() {
    if (box.hidden || !lastData) return;
    leaves.forEach((leaf) => {
      const pic = leaf.querySelector('.leaf-pic'), w = pic.clientWidth, h = pic.clientHeight;
      if (w < 20 || h < 20) return;
      let made;
      try { made = PICS[leaf.dataset.leaf](w, h); } catch (err) { console.warn(err); made = { none: '' }; }
      pic.classList.toggle('leaf-blank', !made.out);
      if (made.out) pic.innerHTML = `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">${made.out}</svg>`;
      else pic.textContent = made.none;
      leaf.querySelector('.leaf-fact').textContent = made.fact || '';
    });
  }

  async function loadPast() {
    if (past) return;
    try {
      const res = await fetch('/static/quality.json');
      if (!res.ok) throw new Error();
      past = await res.json();
    } catch (_) { past = false; }
    draw();
  }

  function play(el, frames, options) {
    const move = el.animate(frames, { fill: 'both', easing: EASE, ...options });
    moves.add(move);
    return move.finished.catch(() => {});
  }
  function settle() {
    moves.forEach((move) => move.cancel());
    moves.clear();
    main.classList.remove('sheets-fly');
    leaves.forEach((el) => el.classList.remove('leaf-up'));
  }
  const finished = (list) => Promise.race([Promise.all(list), wait(FLY + 240)]);

  function fly(leaf, out) {
    const r = main.getBoundingClientRect(), l = leaf.getBoundingClientRect();
    const top = Math.max(0, -r.top), seen = Math.max(1, Math.min(r.height - top, innerHeight - Math.max(0, r.top)));
    const s = Math.max(leaf.offsetWidth / r.width, leaf.offsetHeight / seen);
    const cw = leaf.offsetWidth / s, ch = leaf.offsetHeight / s, side = (r.width - cw) / 2;
    const mx = r.width / 2, my = top + ch / 2, turned = parseFloat(getComputedStyle(leaf).rotate) || 0;
    const cx = l.left + l.width / 2, cy = l.top + l.height / 2;
    const back = `translate(${-mx}px, ${-my}px)`;
    const small = { transform: `translate(${cx - r.left}px, ${cy - r.top}px) rotate(${turned}deg) scale(${s}) ${back}`, clipPath: `inset(${top}px ${side}px ${r.height - top - ch}px ${side}px)` };
    const full = { transform: `translate(${mx}px, ${my}px) rotate(0deg) scale(1) ${back}`, clipPath: `inset(${top}px 0px ${r.height - top - seen}px 0px)` };
    const leafSmall = { transform: 'translate(0px, 0px) scale(1)', rotate: `${turned}deg` };
    const leafFull = { transform: `translate(${r.left + mx - cx}px, ${r.top + my - cy}px) scale(${1 / s})`, rotate: '0deg' };
    const timing = { duration: FLY };
    leaf.classList.add('leaf-up');
    main.classList.add('sheets-fly');
    return out
      ? [play(main, [small, full], timing), play(leaf, [leafSmall, leafFull], timing), play(leaf, { opacity: [1, 0] }, { duration: FLY * 0.5, easing: 'ease-in' })]
      : [play(main, [full, small], timing), play(leaf, [leafFull, leafSmall], timing), play(leaf, { opacity: [0, 1] }, { duration: FLY * 0.5, delay: FLY * 0.4, easing: 'ease-out' })];
  }

  function others(leaf, out) {
    const list = leaves.filter((el) => el !== leaf).map((el, i) => {
      const x = (el.offsetLeft - leaf.offsetLeft) * 0.12, y = (el.offsetTop - leaf.offsetTop) * 0.12;
      const away = { opacity: 0, transform: `translate(${x}px, ${y}px) scale(0.96)` }, home = { opacity: 1, transform: 'none' };
      return out ? play(el, [home, away], { duration: 200 }) : play(el, [away, home], { duration: 320, delay: 110 + i * 24 });
    });
    [...box.children].filter((el) => el !== grid).forEach((el) => list.push(play(el, { opacity: out ? [1, 0] : [0, 1] }, { duration: out ? 160 : 300, delay: out ? 0 : 160 })));
    return list;
  }

  function label(open) {
    wide.setAttribute('aria-expanded', String(open));
    phone.setAttribute('aria-expanded', String(open));
  }

  function finish() {
    settle();
    delete page.dataset.sheets;
    page.classList.remove('sheets-on', 'sheets-move');
    box.hidden = true;
    asleep.forEach((el) => { el.inert = false; });
    asleep = [];
    label(false);
    state = 'shut';
    const opener = narrow.matches ? phone : wide;
    if (opener.getClientRects().length) opener.focus({ preventScroll: true });
  }

  async function open() {
    if (state !== 'shut' || !ready()) return;
    const run = ++turn, still = plain();
    state = 'open';
    try {
      scrolled = scrollY;
      hideTip();
      box.hidden = false;
      const leaf = leafOf(currentView());
      leaves.forEach((el) => { if (el === leaf) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); });
      asleep = [...document.body.children].filter((el) => el instanceof HTMLElement && el !== box && !el.inert && el.tagName !== 'SCRIPT');
      asleep.forEach((el) => { el.inert = true; });
      label(true);
      draw();
      loadPast();
      leaf.focus({ preventScroll: true });
      box.scrollTop = Math.max(0, leaf.offsetTop + leaf.offsetHeight + 84 - box.clientHeight);
      if (!still) {
        page.classList.add('sheets-move');
        await finished([...fly(leaf, false), ...others(leaf, false), play(header, { opacity: [1, 0] }, { duration: 160 })]);
      }
    } catch (err) { console.warn(err); } finally {
      if (run === turn) {
        page.classList.add('sheets-on');
        page.classList.remove('sheets-move');
        settle();
      }
    }
  }

  function landed(view) {
    return new Promise((done) => {
      const heard = () => {
        let frames = 3;
        const next = () => {
          if (--frames) { requestAnimationFrame(next); return; }
          clearTimeout(timer);
          done(true);
        };
        requestAnimationFrame(next);
      };
      const timer = setTimeout(() => { removeEventListener('hashchange', heard); done(false); }, 400);
      addEventListener('hashchange', heard, { once: true });
      location.hash = view;
    });
  }

  async function close(view) {
    if (state !== 'open') return;
    const run = ++turn, leaf = leafOf(view), moving = view !== currentView();
    const still = plain();
    state = 'closing';
    try {
      settle();
      page.classList.add('sheets-on');
      let steady = true;
      const gone = still ? [] : others(leaf, true);
      if (!still) page.classList.add('sheets-move');
      if (moving) {
        page.dataset.sheets = 'picking';
        steady = await landed(view);
      } else if (scrollY !== scrolled) scrollTo(0, scrolled);
      if (run === turn && steady && !still && !plain()) {
        page.classList.remove('sheets-on');
        await finished([...gone, ...fly(leaf, true), play(header, { opacity: [0, 1] }, { duration: 240, delay: 160 })]);
      }
    } catch (err) { console.warn(err); } finally {
      if (run === turn) finish();
    }
  }

  function offer() {
    const on = ready();
    wide.hidden = !on;
    phone.setAttribute('aria-controls', on ? 'sheets' : 'sidebar');
  }

  wide.addEventListener('click', open);
  phone.addEventListener('click', (e) => {
    if (!ready()) return;
    e.stopImmediatePropagation();
    open();
  }, true);
  shut.addEventListener('click', () => close(currentView()));
  grid.addEventListener('click', (e) => {
    const leaf = e.target.closest('.leaf');
    if (!leaf || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    close(leaf.dataset.leaf);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state === 'open') close(currentView());
  });
  addEventListener('hashchange', () => {
    if (state !== 'open') return;
    turn++;
    finish();
  });
  let queued = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(queued);
    queued = requestAnimationFrame(draw);
  }).observe(grid);
  ['evo:data', 'evo:view', 'evo:result', 'evo:error'].forEach((name) => document.addEventListener(name, () => { offer(); setTimeout(offer); }));
  offer();
})();
