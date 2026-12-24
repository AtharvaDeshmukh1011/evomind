window.EvoMotion = (() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const outCubic = (k) => 1 - (1 - k) ** 3;
  const outQuart = (k) => 1 - (1 - k) ** 4;
  const inOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
  const progress = (now, start, duration) => clamp((now - start) / duration, 0, 1);
  const loops = new Set();
  let paused = false;

  function setPaused(value) {
    paused = value;
    if (!paused) loops.forEach((l) => l.wake());
  }

  function spring(pos, vel, target, dt, stiffness = 150, damping = 21) {
    const step = dt / 2;
    let moving = false;
    for (let z = 0; z < 2; z++) {
      for (const k in target) {
        vel[k] += ((target[k] - pos[k]) * stiffness - vel[k] * damping) * step;
        pos[k] += vel[k] * step;
      }
    }
    for (const k in target) if (Math.abs(target[k] - pos[k]) > 0.01 || Math.abs(vel[k]) > 0.01) moving = true;
    return moving;
  }

  function loop(el, draw) {
    let id = 0, last = 0, onScreen = true;
    const tick = (now) => {
      id = 0;
      const dt = Math.min(0.034, (now - (last || now - 16)) / 1000);
      last = now;
      if (draw(now, dt) !== false && !paused && onScreen) id = requestAnimationFrame(tick);
      else last = 0;
    };
    const wake = () => { if (!id && onScreen && el.isConnected) id = requestAnimationFrame(tick); };
    const stop = () => { cancelAnimationFrame(id); id = 0; last = 0; };
    const api = { wake, stop };
    new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; if (onScreen) wake(); else stop(); }).observe(el);
    loops.add(api);
    return api;
  }

  function canvas(el, onResize) {
    const g = el.getContext('2d');
    const box = { g, w: 0, h: 0, dpr: 1 };
    const size = () => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const dpr = Math.min(2, Math.max(1, devicePixelRatio || 1));
      if (r.width === box.w && r.height === box.h && dpr === box.dpr) return;
      Object.assign(box, { w: r.width, h: r.height, dpr });
      el.width = Math.round(r.width * dpr);
      el.height = Math.round(r.height * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (onResize) onResize(box);
    };
    new ResizeObserver(() => requestAnimationFrame(size)).observe(el);
    size();
    return box;
  }

  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function rgb(color) {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = color;
    probe.fillRect(0, 0, 1, 1);
    return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }
  function colors() {
    const s = getComputedStyle(document.documentElement);
    const read = (n) => rgb(s.getPropertyValue(n).trim());
    return { paper: read('--ground'), ink: read('--text'), soft: read('--muted'), red: read('--negative') };
  }
  const css = (c, a = 1) => `rgba(${c.map(Math.round).join(',')},${a})`;
  const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

  function onTheme(fn) {
    new MutationObserver(fn).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  function count(el, to, digits = 0, suffix = '', duration = 900) {
    if (reduce || !Number.isFinite(to)) { el.textContent = Number.isFinite(to) ? to.toFixed(digits) + suffix : 'n/a'; return; }
    const start = performance.now();
    const step = (now) => {
      const k = progress(now, start, duration);
      el.textContent = (to * outCubic(k)).toFixed(digits) + suffix;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  return { reduce, clamp, outCubic, outQuart, inOut, progress, spring, loop, canvas, colors, css, mix, rgb, onTheme, count, setPaused, get paused() { return paused; } };
})();
