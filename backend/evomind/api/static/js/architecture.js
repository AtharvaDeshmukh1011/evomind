let coupledFilesData = [];
let couplingSort = { key: 'afferent', dir: 'desc' };
let couplingFilter = '';

const archParts = (() => {
  const M = window.EvoMotion;
  const still = () => M.reduce || M.paused;
  const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

  function pathHtml(path) {
    const full = displayPath(path);
    const cut = full.lastIndexOf('/') + 1;
    const dir = escapeHtml(full.slice(0, cut)).replace(/\//g, '/<wbr>');
    return `<span class="dir">${dir}</span><span class="base">${escapeHtml(full.slice(cut))}</span>`;
  }

  const table = (() => {
    const tbody = document.getElementById('couplingTableBody');
    let source = null;
    let rows = new Map();

    function build(files) {
      source = files;
      rows = new Map();
      files.forEach((f) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td><div class="path">${pathHtml(f.file_path)}</div></td>
          <td class="n num">${f.afferent}</td>
          <td class="n num">${f.efferent}</td>
          <td class="n"><span class="score"><span class="meter"><i style="width:${M.clamp(f.instability * 100, 0, 100)}%"></i></span><span class="num">${f.instability.toFixed(2)}</span></span></td>`;
        rows.set(f, tr);
      });
      tbody.replaceChildren();
    }

    function show(files) {
      const fresh = source !== coupledFilesData;
      if (fresh) build(coupledFilesData);
      if (!files.length) {
        tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">${coupledFilesData.length ? 'No files match that filter.' : 'No imports between files of this repository were found.'}</td></tr>`;
        return;
      }
      const glide = !fresh && !still() && tbody.offsetParent;
      const before = new Map();
      if (glide) rows.forEach((tr) => { if (tr.isConnected) before.set(tr, tr.getBoundingClientRect().top); });
      const next = files.map((f) => rows.get(f));
      if (glide) next.forEach((tr) => tr.getAnimations().forEach((a) => a.cancel()));
      tbody.replaceChildren(...next);
      if (!glide) return;
      const after = next.map((tr) => tr.getBoundingClientRect().top);
      next.forEach((tr, i) => {
        if (!before.has(tr)) { tr.animate({ opacity: [0, 1] }, { duration: 260, easing: 'ease-out' }); return; }
        const delta = before.get(tr) - after[i];
        if (Math.abs(delta) > 1) tr.animate({ transform: [`translateY(${delta}px)`, 'none'] }, { duration: 520, easing: EASE });
      });
    }
    return { show };
  })();

  const loom = (() => {
    const stage = document.getElementById('archStage');
    stage.innerHTML = `<div class="loom-ends" aria-hidden="true"><span>Files that depend on it</span><span>Files it depends on</span></div>
      <div class="loom"><canvas aria-hidden="true"></canvas><ul class="loom-files"></ul></div>
      <p class="loom-say"></p>
      <p class="loom-note"></p>`;
    const frame = stage.querySelector('.loom');
    const list = stage.querySelector('.loom-files');
    const say = stage.querySelector('.loom-say');
    const note = stage.querySelector('.loom-note');
    const LIMIT = 16;
    const LAYERS = 5;
    let files = [];
    let pal = M.colors();
    let hover = null, focus = null, pinned = null;
    let start = null;
    let entering = false;
    let geo = null;
    let groups = [];
    const UNITS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

    const noise = (n) => { const v = Math.sin(n * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };
    const need = (n) => (n === 1 ? '1 file depends on it' : `${n} files depend on it`);
    const sentence = (f) => `${need(f.inn)}, it depends on ${f.out}.`;

    const box = M.canvas(stage.querySelector('canvas'), () => { measure(); if (!entering) paint(performance.now(), 0); loop.wake(); });
    const loop = M.loop(frame, paint);

    function measure() {
      const buttons = [...list.querySelectorAll('button')];
      if (!buttons.length || !box.w) { geo = null; return; }
      const origin = frame.getBoundingClientRect();
      buttons.forEach((b, i) => {
        const r = b.getBoundingClientRect();
        files[i].y = r.top - origin.top + r.height / 2;
        files[i].row = r.height;
      });
      const r = buttons[0].getBoundingClientRect();
      geo = { left: r.left - origin.left, right: r.right - origin.left };
      ['inn', 'out'].forEach((side) => {
        const total = files.reduce((s, f) => s + f[side + 'N'], 0);
        const pitch = Math.min(9, box.h / Math.max(1, total));
        let y = (box.h - total * pitch) / 2;
        files.forEach((f) => {
          const n = f[side + 'N'];
          const wide = Math.min(11, (box.h - 8) / Math.max(1, n));
          const half = n * wide / 2;
          f[side + 'At'] = { from: y, pitch, open: M.clamp(f.y, half + 4, Math.max(half + 4, box.h - half - 4)) - half, wide };
          y += n * pitch;
        });
      });
    }

    function strands(f, side, now, lit) {
      const n = f[side + 'N'];
      if (!n) return;
      const { g } = box;
      const at = f[side + 'At'];
      const inbound = side === 'inn';
      const xk = inbound ? geo.left : geo.right;
      const xe = inbound ? 0 : box.w;
      const top = Math.max(...files.map((x) => Math.max(x.inn, x.out)));
      const knot = Math.max(1.2, (f.row * 0.72) * f[side] / top);
      const gather = f.pos.on;
      const pitch = at.pitch + (at.wide - at.pitch) * gather;
      const from = at.from + (at.open - at.from) * gather;
      const base = M.clamp(0.2 + pitch * 0.13, 0.2, 0.6);
      const alpha = (base + (0.85 - base) * gather * M.clamp(pitch / 3, 0.35, 1)) * (1 - 0.86 * f.pos.dim);
      const width = M.clamp(pitch * 0.42, 1, 1.1);
      const begin = f.i * 45 + (inbound ? 0 : 620);
      g.lineWidth = width;
      g.strokeStyle = M.css(pal.ink, alpha);
      const layers = Math.min(LAYERS, n);
      for (let l = 0; l < layers; l++) {
        g.beginPath();
        for (let j = l; j < n; j += layers) {
          const ye = from + (j + 0.5) * pitch;
          const yk = f.y + ((j + 0.5) / n - 0.5) * knot;
          let k = 1, slack = 0;
          if (entering) {
            const p = M.progress(now, start + begin + noise(j + f.i * 31) * 260, 760);
            if (!p) continue;
            k = M.inOut(p);
            slack = (1 - M.outCubic(p)) * 70 * (noise(j * 3 + f.i) - 0.5);
          }
          const x0 = inbound ? xe : xk, y0 = inbound ? ye : yk;
          const x3 = inbound ? xk : xe, y3 = inbound ? yk : ye;
          const x1 = x0 + (x3 - x0) * 0.5, y1 = y0 + slack;
          const x2 = x0 + (x3 - x0) * 0.45, y2 = y3 - slack;
          g.moveTo(x0, y0);
          if (k >= 1) { g.bezierCurveTo(x1, y1, x2, y2, x3, y3); continue; }
          const ax = x0 + (x1 - x0) * k, ay = y0 + (y1 - y0) * k;
          const bx = x1 + (x2 - x1) * k, by = y1 + (y2 - y1) * k;
          const cx = x2 + (x3 - x2) * k, cy = y2 + (y3 - y2) * k;
          const dx = ax + (bx - ax) * k, dy = ay + (by - ay) * k;
          const ex = bx + (cx - bx) * k, ey = by + (cy - by) * k;
          g.bezierCurveTo(ax, ay, dx, dy, dx + (ex - dx) * k, dy + (ey - dy) * k);
        }
        g.stroke();
      }
      const grown = entering ? M.outCubic(M.progress(now, start + begin + (inbound ? 560 : -60), 420)) : 1;
      if (grown > 0) {
        const h = knot * grown + (lit ? 1 : 0);
        g.fillStyle = M.css(pal.ink, 1 - 0.8 * f.pos.dim);
        g.beginPath();
        g.roundRect(inbound ? xk - 5 : xk, f.y - h / 2, 5, h, Math.min(2.5, h / 2));
        g.fill();
      }
    }

    function paint(now, dt) {
      if (!geo) return false;
      if (still()) entering = false;
      if (entering && start === null) start = now;
      const active = hover || focus || pinned;
      let moving = false;
      files.forEach((f) => {
        const target = { on: f === active ? 1 : 0, dim: active && f !== active ? 1 : 0 };
        if (still() || !M.spring(f.pos, f.vel, target, dt)) { Object.assign(f.pos, target); f.vel.on = 0; f.vel.dim = 0; }
        else moving = true;
      });
      const { g } = box;
      g.clearRect(0, 0, box.w, box.h);
      files.forEach((f) => { if (f !== active) { strands(f, 'inn', now, false); strands(f, 'out', now, false); } });
      if (active) { strands(active, 'inn', now, true); strands(active, 'out', now, true); }
      const fade = Math.min(90, geo.left * 0.45);
      g.globalCompositeOperation = 'destination-out';
      [[0, fade], [box.w, box.w - fade]].forEach(([a, b]) => {
        const gr = g.createLinearGradient(a, 0, b, 0);
        gr.addColorStop(0, 'rgba(0,0,0,1)');
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(Math.min(a, b), 0, fade, box.h);
      });
      g.globalCompositeOperation = 'source-over';
      if (entering && now - start > (files.length - 1) * 45 + 1660) entering = false;
      return moving || entering;
    }

    function update() {
      const active = hover || focus || pinned;
      list.querySelectorAll('button').forEach((b, i) => {
        b.classList.toggle('on', files[i] === active);
        b.setAttribute('aria-pressed', String(files[i] === pinned));
      });
      list.classList.toggle('picking', !!active);
      if (active) {
        const ring = groups.findIndex((g) => g.includes(active.path));
        say.innerHTML = `<span class="mono">${pathHtml(active.path)}</span>: ${sentence(active)}${ring < 0 ? '' : ` It is in circular group ${ring + 1}.`}`;
      } else say.textContent = files.length ? 'Choose a file to gather its strands.' : '';
      loop.wake();
    }

    function strandNote(unit) {
      const size = (u) => (u === 1 ? 'one file' : `about ${u} files`);
      return unit.inn === unit.out
        ? `Each strand is ${size(unit.inn)} at the other end of an import.`
        : `Each strand on the left is ${size(unit.inn)}, on the right ${size(unit.out)}. The numbers are exact.`;
    }

    function build(data, cycles) {
      groups = cycles;
      const linked = data.filter((f) => f.afferent + f.efferent > 0);
      files = [...linked].sort((a, b) => b.afferent + b.efferent - a.afferent - a.efferent).slice(0, LIMIT)
        .sort((a, b) => b.afferent - a.afferent || b.efferent - a.efferent)
        .map((f, i) => ({ i, path: f.file_path, inn: f.afferent, out: f.efferent, y: 0, row: 32, pos: { on: 0, dim: 0 }, vel: { on: 0, dim: 0 } }));
      const unit = {};
      ['inn', 'out'].forEach((side) => {
        const total = files.reduce((s, f) => s + f[side], 0);
        unit[side] = UNITS.find((u) => total / u <= 260) || Math.ceil(total / 260);
        files.forEach((f) => { f[side + 'N'] = f[side] ? Math.max(1, Math.round(f[side] / unit[side])) : 0; });
      });
      hover = focus = pinned = null;
      entering = false;
      stage.hidden = !files.length;
      list.innerHTML = files.map((f) => `<li style="--i:${f.i}"><button type="button" aria-pressed="false" title="${escapeHtml(displayPath(f.path))}" aria-label="${escapeHtml(displayPath(f.path))}: ${sentence(f)}"><span class="num">${f.inn}</span><span class="name"><span class="dir"><bdi>${escapeHtml(displayPath(f.path).replace(/[^/]*$/, ''))}</bdi></span><span class="base">${escapeHtml(displayPath(f.path).split('/').pop())}</span></span><span class="num">${f.out}</span></button></li>`).join('');
      note.textContent = `${linked.length > files.length ? `The ${files.length} files with the most links. ` : ''}${strandNote(unit)} The scan counts those files but does not name them here, so the outer ends fade out.`;
      measure();
      update();
    }

    const fileOf = (target) => {
      const li = target.closest && target.closest('li');
      return li ? files[[...list.children].indexOf(li)] : null;
    };
    list.addEventListener('pointerover', (e) => {
      if (e.pointerType === 'touch') return;
      const f = fileOf(e.target);
      if (f && f !== hover) { hover = f; update(); }
    });
    list.addEventListener('pointerleave', () => { if (hover) { hover = null; update(); } });
    list.addEventListener('focusin', (e) => { focus = e.target.matches(':focus-visible') ? fileOf(e.target) : null; update(); });
    list.addEventListener('focusout', () => { focus = null; update(); });
    list.addEventListener('click', (e) => {
      const f = fileOf(e.target);
      if (!f) return;
      pinned = pinned === f ? null : f;
      update();
    });
    list.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pinned) { pinned = null; update(); } });

    M.onTheme(() => { pal = M.colors(); loop.wake(); });

    document.addEventListener('evo:enter', (e) => {
      if (e.detail.view !== 'architecture') return;
      pal = M.colors();
      entering = !!e.detail.first && !still();
      start = null;
      stage.classList.toggle('play', entering);
      if (entering) setTimeout(() => stage.classList.remove('play'), 1400);
      loop.wake();
    });
    if (document.fonts) document.fonts.ready.then(() => { measure(); loop.wake(); });
    return { build };
  })();

  const rings = (() => {
    const list = document.getElementById('cyclesList');
    const SHORT = 6;
    const S = 128, C = S / 2, R = 42;
    const seen = new IntersectionObserver((entries) => {
      entries.filter((e) => e.isIntersecting).forEach((e, i) => {
        seen.unobserve(e.target);
        draw(e.target, i * 90);
      });
    }, { threshold: 0.35 });

    function ring(n) {
      const numbered = n <= 12;
      const nodes = Array.from({ length: n }, (_, i) => {
        const a = -Math.PI / 2 + i * 2 * Math.PI / n;
        const x = Math.cos(a), y = Math.sin(a);
        const at = (r) => `${(C + r * x).toFixed(1)}`;
        const up = (r) => `${(C + r * y).toFixed(1)}`;
        return numbered
          ? `<g class="node" data-i="${i}"><circle cx="${at(R)}" cy="${up(R)}" r="3.5"/><text x="${at(R + 14)}" y="${(C + (R + 14) * y + 4).toFixed(1)}">${i + 1}</text></g>`
          : `<g class="node" data-i="${i}"><line x1="${at(R)}" y1="${up(R)}" x2="${at(R + 9)}" y2="${up(R + 9)}"/></g>`;
      }).join('');
      return `<svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}" aria-hidden="true">
        <circle class="hoop" cx="${C}" cy="${C}" r="${R}" pathLength="1" transform="rotate(-90 ${C} ${C})"/>
        ${nodes}
        <g class="runner"><circle cx="${C}" cy="${C - R}" r="6"/></g>
      </svg>`;
    }

    function run(card, delay = 0) {
      const dot = card.querySelector('.runner');
      if (still() || dot.getAnimations().length) return;
      dot.animate([
        { transform: 'rotate(0deg)', opacity: 0, offset: 0 },
        { transform: 'rotate(18deg)', opacity: 1, offset: 0.05 },
        { transform: 'rotate(342deg)', opacity: 1, offset: 0.95 },
        { transform: 'rotate(360deg)', opacity: 0, offset: 1 },
      ], { duration: 1900, delay, easing: 'cubic-bezier(0.45, 0, 0.3, 1)' });
    }

    function draw(card, delay) {
      if (still()) return;
      const nodes = card.querySelectorAll('.node');
      card.querySelector('.hoop').animate({ strokeDashoffset: [1, 0] }, { duration: 900, delay, easing: EASE, fill: 'backwards' });
      nodes.forEach((el, i) => el.animate({ opacity: [0, 1] }, { duration: 220, delay: delay + 100 + 600 * i / nodes.length, fill: 'backwards' }));
      run(card, delay + 850);
    }

    function render(groups) {
      seen.disconnect();
      document.getElementById('navCycleCount').textContent = groups.length || '';
      if (!groups.length) {
        list.innerHTML = '<li class="muted">No circular imports found.</li>';
        return;
      }
      list.innerHTML = groups.map((group, g) => {
        const fold = group.length > SHORT + 1;
        return `<li class="cycle-card">
          <button class="ring" type="button" aria-label="Group ${g + 1}, ${plural(group.length, 'file')}. Send the dot round the ring">${ring(group.length)}</button>
          <div class="cycle-body">
            <h3>Group ${g + 1} <span>${plural(group.length, 'file')}</span></h3>
            <ol class="cycle-files${fold ? ' folded' : ''}" id="cycleFiles${g}">${group.map((f, i) => `<li data-i="${i}"${fold && i >= SHORT ? ' hidden' : ''}><b>${i + 1}</b><span>${pathHtml(f)}</span></li>`).join('')}</ol>
            ${fold ? `<button class="cycle-more" type="button" aria-expanded="false" aria-controls="cycleFiles${g}">Show all ${group.length} files</button>` : ''}
          </div>
        </li>`;
      }).join('');
      list.querySelectorAll('.cycle-card').forEach((card) => {
        seen.observe(card);
        card.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') run(card); });
      });
    }

    list.addEventListener('focusin', (e) => { if (e.target.matches('.ring:focus-visible')) run(e.target.closest('.cycle-card')); });
    list.addEventListener('click', (e) => {
      if (e.target.closest('.ring')) { run(e.target.closest('.cycle-card')); return; }
      const more = e.target.closest('.cycle-more');
      if (!more) return;
      const open = more.getAttribute('aria-expanded') !== 'true';
      const items = [...more.previousElementSibling.children];
      items.forEach((li, i) => {
        if (i < SHORT) return;
        li.hidden = !open;
        if (open && !still()) li.animate({ opacity: [0, 1] }, { duration: 240, delay: Math.min(i - SHORT, 24) * 14, fill: 'backwards' });
      });
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? 'Show fewer files' : `Show all ${items.length} files`;
      if (!open) more.scrollIntoView({ block: 'nearest' });
    });
    list.addEventListener('mouseover', (e) => {
      const card = e.target.closest('.cycle-card');
      const hit = e.target.closest('[data-i]');
      list.querySelectorAll('.on').forEach((el) => el.classList.remove('on'));
      if (card && hit) card.querySelectorAll(`[data-i="${hit.dataset.i}"]`).forEach((el) => el.classList.add('on'));
    });
    list.addEventListener('mouseleave', () => list.querySelectorAll('.on').forEach((el) => el.classList.remove('on')));
    return { render };
  })();

  return { table, loom, rings };
})();

function applyCouplingView() {
  let rows = coupledFilesData;
  if (couplingFilter) rows = rows.filter(f => matches(f.file_path, couplingFilter));
  rows = sortRows(rows, couplingSort.key, couplingSort.dir);
  document.getElementById('couplingRowCount').textContent =
    coupledFilesData.length ? (couplingFilter ? `${rows.length} of ${coupledFilesData.length} files` : plural(coupledFilesData.length, 'file')) : '';
  archParts.table.show(rows);
}

function renderCycles(cyclicGroups) {
  const edges = document.getElementById('depEdgeCount');
  if (Number(edges.textContent) > 999) edges.textContent = Number(edges.textContent).toLocaleString('en-US');
  const groups = [...(cyclicGroups || [])].sort((a, b) => b.length - a.length);
  archParts.rings.render(groups);
  archParts.loom.build(coupledFilesData, groups);
}

document.getElementById('couplingSearch').addEventListener('input', (e) => {
  couplingFilter = e.target.value.trim().toLowerCase();
  applyCouplingView();
});

wireSortableHeaders(document.getElementById('couplingTableHead'), couplingSort, applyCouplingView);
