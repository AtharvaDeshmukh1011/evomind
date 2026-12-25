window.EvoPen = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const COVER = 380, REVEAL = 420, TILT = -0.2;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const calm = () => reduced.matches || document.hidden || !!(window.EvoMotion && window.EvoMotion.paused);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  let cover = null;

  function rowSpan(corners, low, high) {
    let from = Infinity, to = -Infinity;
    const add = (u) => { from = Math.min(from, u); to = Math.max(to, u); };
    corners.forEach(([u, v], i) => {
      if (v >= low && v <= high) add(u);
      const [u2, v2] = corners[(i + 1) % corners.length];
      [low, high].forEach((edge) => {
        if ((v - edge) * (v2 - edge) < 0) add(u + ((edge - v) / (v2 - v)) * (u2 - u));
      });
    });
    return [from, to];
  }

  function knots(w, h) {
    const cos = Math.cos(TILT), sin = Math.sin(TILT);
    const corners = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => [x * cos + y * sin, y * cos - x * sin]);
    const top = Math.min(...corners.map((c) => c[1]));
    const tall = Math.max(...corners.map((c) => c[1])) - top;
    const rows = Math.max(6, Math.min(9, Math.round(tall / 150)));
    const gap = tall / rows;
    const width = gap * 1.75;
    const pts = [];
    for (let i = 0; i < rows; i++) {
      const mid = top + gap * (i + 0.5);
      const [from, to] = rowSpan(corners, mid - gap, mid + gap);
      const ltr = i % 2 === 0;
      const a = ltr ? from : to, b = ltr ? to : from;
      const dir = ltr ? 1 : -1;
      const steps = Math.max(2, Math.round((to - from) / 260));
      if (i === 0) pts.push([a - dir * width, mid]);
      for (let s = 0; s <= steps; s++) {
        const k = s / steps;
        pts.push([a + (b - a) * k, mid + gap * ((k - 0.5) * 0.3 + rand(-0.09, 0.09))]);
      }
      if (i < rows - 1) pts.push([b + dir * gap * rand(0.3, 0.6), mid + gap * rand(0.45, 0.6)]);
      else pts.push([b + dir * width, mid + gap * 0.2]);
    }
    return { width, pts: pts.map(([u, v]) => [u * cos - v * sin, u * sin + v * cos]) };
  }

  function smooth(pts) {
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      for (let s = 0; s < 10; s++) {
        const t = s / 10;
        out.push([0, 1].map((d) => 0.5 * (2 * p1[d] + (p2[d] - p0[d]) * t
          + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t * t
          + (3 * p1[d] - p0[d] - 3 * p2[d] + p3[d]) * t * t * t)));
      }
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  function trace(line, shift, wobble) {
    const phase = rand(0, 6);
    return 'M' + line.map(([x, y], i) => {
      const [ax, ay] = line[Math.max(0, i - 1)], [bx, by] = line[Math.min(line.length - 1, i + 1)];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const off = shift + wobble * (Math.sin(i * 0.37 + phase) + Math.sin(i * 0.91 + phase * 2)) / 2;
      return `${(x - ((by - ay) / len) * off).toFixed(1)} ${(y + ((bx - ax) / len) * off).toFixed(1)}`;
    }).join('L');
  }

  function draw() {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'pen-sweep');
    svg.setAttribute('aria-hidden', 'true');
    document.body.append(svg);
    const box = svg.getBoundingClientRect();
    const w = box.width || innerWidth, h = box.height || innerHeight;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const { width, pts } = knots(w, h);
    const line = smooth(pts);
    [
      ['', 1, 0, 0],
      ['', 0.62, 0.19, 0.09],
      ['', 0.62, -0.19, 0.09],
      ['pen-dry', 0.018, 0.2, 0.05],
      ['pen-dry', 0.01, -0.1, 0.07],
    ].forEach(([name, size, shift, wobble]) => {
      const path = document.createElementNS(NS, 'path');
      if (name) path.setAttribute('class', name);
      path.setAttribute('pathLength', '1');
      path.setAttribute('stroke-width', (width * size).toFixed(1));
      path.setAttribute('d', trace(line, width * shift, width * wobble));
      svg.append(path);
    });
    return svg;
  }

  function slide(svg, from, to, duration, easing) {
    const moves = [...svg.children].map((path) => path.animate(
      { strokeDashoffset: [from, to] },
      { duration, easing, fill: 'forwards' },
    ).finished);
    return Promise.race([Promise.all(moves).catch(() => {}), wait(duration + 200)]);
  }

  const painted = () => Promise.race([
    new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    wait(120),
  ]);

  async function run(job) {
    const flush = () => {
      if (cover === job) cover = null;
      job.swaps.splice(0).forEach((swap) => { try { swap(); } catch (err) { setTimeout(() => { throw err; }); } });
    };
    try {
      job.svg = draw();
      job.svg.classList.toggle('red', job.red);
      await slide(job.svg, 1, 0, COVER, 'cubic-bezier(0.45, 0.1, 0.6, 0.95)');
      job.svg.classList.add('full');
      flush();
      await painted();
      job.svg.classList.remove('full');
      await slide(job.svg, 0, -1, REVEAL, 'cubic-bezier(0.4, 0.05, 0.55, 0.95)');
    } catch (err) {
      console.warn(err);
    } finally {
      if (job.svg) job.svg.remove();
      flush();
    }
  }

  function sweep(swap, { red = false } = {}) {
    if (calm()) {
      try { swap(); return Promise.resolve(); } catch (err) { return Promise.reject(err); }
    }
    if (cover) {
      cover.swaps.push(swap);
      cover.red = red;
      if (cover.svg) cover.svg.classList.toggle('red', red);
      return cover.done;
    }
    const job = { swaps: [swap], red, svg: null, done: null };
    cover = job;
    job.done = run(job);
    return job.done;
  }

  return { sweep, covering: () => !!cover };
})();
