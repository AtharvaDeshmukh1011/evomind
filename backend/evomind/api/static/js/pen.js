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
})();
