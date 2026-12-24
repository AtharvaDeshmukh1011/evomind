const RAMP = [' ', '.', ':', '-', '~', '+', '?', '!', '?', '/', '?', '{', '?', '#', '?', '%', '?', '@'];
const ERR = ['TypeError', 'undefined', 'NaN', 'null', '404', '500', 'SIGSEGV', 'panic!', 'KeyError', 'ENOENT', 'Traceback', 'segfault', 'NullPointer', 'fatal:', 'NoneType', 'IndexError', 'conflict', 'deadlock', 'timeout'];
const BIG = ['?', '?', '?', '?', '?', '¿', '?', '‽'];
const MID = ['?', '!', '#', '%', '@', '&', '?', '{', '}', '<', '>', '*', '?', '¿', '×', '?'];
const SMALL = ['?', '!', '#', '%', '@', '&', '*', '~', '$', '?', '?', '{}', '</>', '!=', '??', '?', '!', '404', 'NaN', '?!', '¿', ';', '^'];
const REDSET = new Set(['404', 'NaN']);
const THOUGHTS = ['TypeError', 'undefined', 'null', 'KeyError', 'segfault', 'conflict', 'deadlock', 'timeout', 'IndexError'];
const S = 1.8, CHIN = -0.55;
const RINGS = 8, INHALE = 620, TILE_X = 16, TILE_Y = 6;

export async function startFigure(THREE, out, { place, still = false, colors, dark, walls = () => ({ left: 0, top: 0 }), source = null }) {
  let C = colors(), isDark = dark();
  const FONT = 9, CW = FONT * 0.6, CH = FONT * 1.08;
  const ctx = out.getContext('2d');
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
  renderer.debug.checkShaderErrors = false;
  renderer.setClearColor(0x000000, 0);
  renderer.localClippingEnabled = true;
  const target = new THREE.WebGLRenderTarget(2, 2);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 300);
  scene.add(new THREE.AmbientLight(0xffffff, 0.12));
  const key = new THREE.DirectionalLight(0xffffff, 2.3);
  key.position.set(-10, 8, 12);
  const rim = new THREE.DirectionalLight(0xffffff, 0.5);
  rim.position.set(12, 2, -6);
  scene.add(key, rim);

  const ab = await (await fetch('/static/media/head.bin')).arrayBuffer();
  const dv = new DataView(ab);
  const nv = dv.getUint32(0, true), ni = dv.getUint32(4, true);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ab, 8, nv * 3), 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array(ab, 8 + nv * 12, ni), 1));
  geo.computeVertexNormals();
  const figure = new THREE.Group();
  const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  const bust = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, clippingPlanes: [clip], side: THREE.DoubleSide }));
  figure.add(bust);
  scene.add(figure);
  camera.position.set(0, 2, 34);
  camera.lookAt(0, 2, 0);

  let cols = 0, rows = 0, W = 0, H = 0, buf = null, ratio = 1, taken = null;
  let cx = 0, cy = 0, R = 0, wall = { left: 0, top: 0 };
  const head = { x: 0, y: 0, r: 0 };
  const v = new THREE.Vector3(), v2 = new THREE.Vector3();
  const glyphs = [];
  const layer = document.createElement('canvas');
  const lctx = layer.getContext('2d');
  let needRender = true, lastYaw = NaN, lastPitch = NaN, bufVersion = 0, wordsVersion = 0, layerDirty = true, lastBeat = -1;
  function resize() {
    const dpr = ratio = Math.min(devicePixelRatio || 1, 2);
    W = out.clientWidth; H = out.clientHeight;
    if (!W || !H) return;
    out.width = W * dpr; out.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    layer.width = W * dpr; layer.height = H * dpr;
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    needRender = true;
    layerDirty = true;
    C = colors();
    isDark = dark();
    cols = Math.floor(W / CW); rows = Math.floor(H / CH);
    target.setSize(cols, rows);
    buf = new Uint8Array(cols * rows * 4);
    taken = new Uint8Array(cols * rows);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    const halfH = 34 * Math.tan(THREE.MathUtils.degToRad(15)), halfW = halfH * camera.aspect;
    const p = place(W, H);
    figure.scale.setScalar(S * p.s);
    figure.position.set(halfW * p.x, halfH * p.y, 0);
    clip.constant = figure.position.y + CHIN * S * p.s;
    camera.updateMatrixWorld();
    figure.updateMatrixWorld();
    figure.localToWorld(v.set(0, 1.75, 0.3)).project(camera);
    figure.localToWorld(v2.set(0, 1.75 + 2.6, 0.3)).project(camera);
    cx = head.x = (v.x + 1) / 2 * W;
    cy = head.y = (1 - v.y) / 2 * H;
    R = head.r = cy - (1 - v2.y) / 2 * H;
    wall = walls();
    makeAtlas();
    glyphs.forEach(g => { g.stale = true; });
    thought.stale = true;
  }

  const PHASES = 10, AW = Math.ceil(CW) + 3, AH = Math.ceil(CH) + 3;
  const CHARS = [...new Set(RAMP)].filter(c => c !== ' '), CHAR_AT = RAMP.map(c => CHARS.indexOf(c));
  const atlas = document.createElement('canvas');
  const actx = atlas.getContext('2d');
  let tileW = 0, tileH = 0;
  function makeAtlas() {
    tileW = Math.ceil(AW * ratio); tileH = Math.ceil(AH * ratio);
    atlas.width = tileW * PHASES; atlas.height = tileH * CHARS.length;
    actx.textAlign = 'left';
    actx.textBaseline = 'top';
    CHARS.forEach((ch, c) => {
      actx.fillStyle = ch === '?' ? C.ink : C.body;
      for (let p = 0; p < PHASES; p++) {
        actx.setTransform(ratio, 0, 0, ratio, tileW * p + ratio + p / PHASES, tileH * c + ratio);
        actx.font = `${ch === '?' ? 700 : 500} ${FONT}px "JetBrains Mono", ui-monospace, monospace`;
        actx.fillText(ch, 0, 0);
      }
    });
  }
  function paintSprite(s, ch, size, red, halo = 0.09) {
    const face = s.face || (s.face = document.createElement('canvas'));
    const edge = s.edge || (s.edge = document.createElement('canvas'));
    const font = `${size}px "Permanent Marker", cursive`;
    let g = face.getContext('2d');
    g.font = font;
    const tw = g.measureText(ch).width;
    s.half = tw / 2;
    s.w = tw + size * 0.5;
    s.h = size * 1.8;
    [face, edge].forEach((c, i) => {
      c.width = Math.ceil(s.w * ratio);
      c.height = Math.ceil(s.h * ratio);
      g = c.getContext('2d');
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.font = font;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.lineCap = g.lineJoin = 'round';
      if (!i) {
        g.lineWidth = size * halo;
        g.strokeStyle = C.paper;
        g.strokeText(ch, s.w / 2, s.h / 2);
        g.fillStyle = red ? C.red : C.ink;
        g.fillText(ch, s.w / 2, s.h / 2);
      } else {
        g.lineWidth = Math.max(0.8, size * 0.012);
        g.strokeStyle = red ? C.red : C.ink;
        g.strokeText(ch, s.w / 2, s.h / 2);
      }
    });
    s.px = size;
    s.stale = false;
  }
  const thought = { g: null, t0: -1e9, text: '', stale: true, size: 0, last: '' };

  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const range = (a, b) => a + rnd() * (b - a);
  const hash = (x, y, k) => { let h = (x * 374761393 + y * 668265263 + k * 1274126177) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };

  const placeGlyphs = (n, minD, size, pool) => {
    for (let k = 0, tries = 0; k < n && tries < 4000; tries++) {
      const x = range(-0.85, 0.85), y = range(-0.9, 0.9);
      if (x * x / 0.75 + y * y / 0.85 > 1) continue;
      if (glyphs.some(g => Math.hypot(g.x - x, g.y - y) < minD * (g.size + size[1]) / 0.9)) continue;
      glyphs.push({ ch: pool[Math.floor(rnd() * pool.length)], x, y, z: range(-1, 1), size: range(size[0], size[1]), rot: range(-0.55, 0.55), ph: range(0, 6.28), pop: -1e9, red: false, stale: true, half: 0, w: 0, h: 0, px: 0, ox: 0, oy: 0, vx: 0, vy: 0, a: 0, va: 0, s: 0, vs: 0, X: cx, Y: cy, k: 0 });
      k++;
    }
  };
  placeGlyphs(7, 0.5, [0.55, 0.85], BIG);
  placeGlyphs(12, 0.45, [0.22, 0.38], MID);
  placeGlyphs(26, 0.4, [0.08, 0.16], SMALL);
  glyphs.sort((a, b) => a.z - b.z);
  const loopPath = (cx, cy, rx, ry, turns, wob, n) => {
    const pts = [], off = range(0, 6);
    for (let i = 0; i <= n; i++) {
      const a = i / n * Math.PI * 2 * turns;
      const f = 1 + Math.sin(a * 3 + off) * wob + range(-wob, wob) * 0.5;
      pts.push([cx + Math.cos(a) * rx * f, cy + Math.sin(a) * ry * f]);
    }
    return pts;
  };
  const scribbles = [{ pts: loopPath(0, 0, 0.8, 0.96, 1.15, 0.03, 90), w: 1.6 }, { pts: loopPath(0.02, 0.01, 0.78, 0.93, 1.05, 0.05, 90), w: 1.1 }];
  for (let i = 0; i < 4; i++) scribbles.push({ pts: loopPath(range(-0.4, 0.4), range(-0.5, 0.5), range(0.12, 0.26), range(0.1, 0.22), range(1.6, 2.6), 0.12, 70), w: 1 });

  scribbles.forEach(sc => { sc.x = Float32Array.from(sc.pts, p => p[0]); sc.y = Float32Array.from(sc.pts, p => p[1]); });
  addEventListener('resize', () => { resize(); if (still) frame(0); });

  let mx = 0, my = 0, yaw = 0, pitch = 0;
  const hand = { on: false, x: 0, y: 0, vx: 0, vy: 0, t: 0 };
  const touchAt = (x, y, fresh) => {
    mx = x / innerWidth * 2 - 1;
    my = y / innerHeight * 2 - 1;
    const now = performance.now(), dt = now - hand.t;
    if (fresh || !hand.on || dt > 120) hand.vx = hand.vy = 0;
    else if (dt > 0) {
      const q = 1000 / Math.max(dt, 8);
      hand.vx += (Math.max(-1600, Math.min(1600, (x - hand.x) * q)) - hand.vx) * 0.4;
      hand.vy += (Math.max(-1600, Math.min(1600, (y - hand.y) * q)) - hand.vy) * 0.4;
    }
    hand.x = x; hand.y = y; hand.t = now; hand.on = true;
  };
  const letGo = () => { hand.on = false; };
  if (!still) {
    addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch') touchAt(e.clientX, e.clientY, false); }, { passive: true });
    addEventListener('touchstart', (e) => touchAt(e.touches[0].clientX, e.touches[0].clientY, true), { passive: true });
    addEventListener('touchmove', (e) => touchAt(e.touches[0].clientX, e.touches[0].clientY, false), { passive: true });
    addEventListener('touchend', letGo, { passive: true });
    addEventListener('touchcancel', letGo, { passive: true });
    document.documentElement.addEventListener('pointerleave', letGo);
    addEventListener('blur', letGo);
  }

  const words = [];
  let nextSwap = 0, nextThought = 0, energy = 0, lastTouch = 0, inhaleAt = 0;
  const ringT = new Float64Array(RINGS).fill(-1e9), ringP = new Float32Array(RINGS), ringX = new Float32Array(RINGS), ringY = new Float32Array(RINGS);
  let ringAt = 0;
  const ringSpeed = () => R * 0.0032;
  function ripple(power) {
    if (still || !running || !R) return;
    const from = source && source();
    ringT[ringAt] = performance.now();
    ringP[ringAt] = power;
    ringX[ringAt] = from ? from.x : cx;
    ringY[ringAt] = from ? from.y : cy + R;
    ringAt = (ringAt + 1) % RINGS;
    lastTouch = ringT[(ringAt + RINGS - 1) % RINGS];
  }

  const pxOf = (x, z) => cx + x * R * 0.82 * (1 - Math.abs(yaw) * 0.12) + z * yaw * R * 0.35;
  const out3 = (k) => { const q = 1 - k; return 1 - q * q * q; };
  const clamp01 = (k) => (k < 0 ? 0 : k > 1 ? 1 : k);

  function step(t, dt) {
    const n = Math.max(1, Math.ceil(dt / 0.009)), h = dt / n;
    const reach = R * 0.62, push = R * 38, limit = R * 0.4;
    const live = hand.on && Math.hypot(hand.x - cx, hand.y - cy) < R * 1.9;
    const swipe = live && t - hand.t < 60 ? 1 : 0;
    if (swipe) lastTouch = t;
    energy = 0;
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i], near = (g.z + 1) / 2, mass = 0.75 + g.size * 1.1;
      const amp = R * (0.012 + 0.036 * near);
      const hx = pxOf(g.x, g.z) + (Math.sin(t * 0.00062 + g.ph) + 0.5 * Math.sin(t * 0.00113 + g.ph * 2.3)) * amp;
      const hy = cy + g.y * R + g.z * pitch * R * 0.5 + (Math.sin(t * 0.00074 + g.ph * 1.7) + 0.5 * Math.cos(t * 0.00131 + g.ph)) * amp;
      let kick = 0, kx = 0, ky = 0;
      for (let r = 0; r < RINGS; r++) {
        const age = t - ringT[r];
        if (age < 0 || age > 1400) continue;
        const dx = hx - ringX[r], dy = hy - ringY[r], d = Math.hypot(dx, dy) || 1, sp = ringSpeed();
        if (d <= age * sp && d > (age - dt * 1000) * sp) {
          const f = ringP[r] * (0.6 + 0.8 * near) * Math.max(0.4, 1 - d / (R * 4)) / mass;
          kx += dx / d * f; ky += dy / d * f; kick += f;
        }
      }
      g.vx += kx * R; g.vy += ky * R; g.vs += kick * 7;
      g.va += kx * 3;
      const stiff = 78 / mass, damp = 2 * 0.24 * Math.sqrt(stiff);
      for (let j = 0; j < n; j++) {
        let ax = -stiff * g.ox - damp * g.vx, ay = -stiff * g.oy - damp * g.vy;
        if (live) {
          const dx = hx + g.ox - hand.x, dy = hy + g.oy - hand.y, d = Math.hypot(dx, dy) || 1;
          if (d < reach) {
            const f = (1 - d / reach) * (1 - d / reach) * (0.55 + 0.75 * near) / mass;
            ax += dx / d * f * push + swipe * hand.vx * f * 7;
            ay += dy / d * f * push + swipe * hand.vy * f * 7;
          }
        }
        g.vx += ax * h; g.vy += ay * h;
        g.ox += g.vx * h; g.oy += g.vy * h;
        const o = Math.hypot(g.ox, g.oy);
        if (o > limit) { g.ox *= limit / o; g.oy *= limit / o; g.vx *= 0.6; g.vy *= 0.6; }
        g.va += (-60 * g.a - 4 * g.va + ax * 0.006) * h;
        g.a += g.va * h;
        g.vs += (-190 * g.s - 9 * g.vs) * h;
        g.s += g.vs * h;
      }
      g.a = Math.max(-0.7, Math.min(0.7, g.a));
      g.s = Math.max(-0.4, Math.min(0.4, g.s));
      const edgeX = Math.min(hx, wall.left + g.half), edgeY = Math.min(hy, wall.top + g.px * 0.5);
      g.X = Math.max(edgeX, Math.min(Math.max(hx, W - g.half - 4), hx + g.ox));
      g.Y = Math.max(edgeY, hy + g.oy);
      energy = Math.max(energy, Math.abs(g.vx), Math.abs(g.vy), Math.abs(g.vs) * 60);
    }
  }

  const clear = (c) => {
    for (let i = 0; i < glyphs.length; i++) if (glyphs[i] !== c && REDSET.has(glyphs[i].ch) && Math.abs(glyphs[i].y - c.y) < 0.32) return false;
    return true;
  };
  const pick = (g) => {
    const pool = g.size < 0.2 ? SMALL : MID;
    let ch = pool[Math.floor(rnd() * pool.length)];
    if (REDSET.has(ch) && glyphs.some(o => o !== g && REDSET.has(o.ch))) ch = '?';
    return ch;
  };
  function think(t) {
    if (t - thought.t0 < 2700 || t < nextThought) return;
    if (t - lastTouch < 1500 || energy > 30) { nextThought = t + 900; return; }
    let g = null;
    for (let i = 0; i < 12 && !g; i++) {
      const c = glyphs[Math.floor(rnd() * glyphs.length)];
      if (c.size > 0.2 && c.size < 0.4 && c !== thought.g && clear(c)) g = c;
    }
    if (!g) return;
    let text = thought.last;
    while (text === thought.last) text = THOUGHTS[Math.floor(rnd() * THOUGHTS.length)];
    thought.g = g;
    thought.t0 = t;
    thought.last = thought.text = text;
    thought.stale = true;
    nextThought = t + 2700 + range(3600, 7000);
  }

  function drawThought(t, suck) {
    const g = thought.g, el = t - thought.t0;
    if (!g || el > 2700 || el < 140) return;
    if (thought.stale) {
      thought.size = Math.min(R * 0.27, R * 1.75 / thought.text.length);
      paintSprite(thought, thought.text, thought.size, true, 0.3);
    }
    const inn = clamp01((el - 140) / 320), q = inn - 1;
    const scale = (1 + 2.6 * q * q * q + 1.6 * q * q) * (1 - suck);
    if (scale <= 0.01) return;
    const x = Math.max(Math.min(cx, wall.left + thought.half + 6), Math.min(W - thought.half - 10, g.X + (cx - g.X) * 0.4)), y = g.Y;
    const gone = clamp01((el - 1500) / 1000), wob = lastBeat;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.translate(x + (cx - x) * suck, y + (cy - y) * suck);
    ctx.rotate(g.rot * 0.35 + g.a * 0.5 + suck * 3);
    ctx.scale(scale, scale);
    if (!gone) {
      ctx.drawImage(thought.face, -thought.w / 2, -thought.h / 2, thought.w, thought.h);
      ctx.drawImage(thought.edge, -thought.w / 2 + (hash(7, 1, wob) - 0.5) * thought.size * 0.04, -thought.h / 2 + (hash(7, 2, wob) - 0.5) * thought.size * 0.04, thought.w, thought.h);
      return;
    }
    const sw = thought.face.width / TILE_X, sh = thought.face.height / TILE_Y, tw = thought.w / TILE_X, th = thought.h / TILE_Y;
    for (let i = 0; i < TILE_X; i++) {
      for (let j = 0; j < TILE_Y; j++) {
        const r1 = hash(i, j, 3), r2 = hash(i, j, 5);
        const p = clamp01(gone * 2 - r1 * 0.6 - i / TILE_X * 0.4);
        if (p >= 1) continue;
        const z = 1 - p * 0.6;
        ctx.globalAlpha = 1 - p;
        ctx.drawImage(thought.face, i * sw, j * sh, sw, sh, -thought.w / 2 + i * tw + (r2 - 0.4) * 34 * p, -thought.h / 2 + j * th - p * p * (18 + r1 * 34), tw * z, th * z);
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawCloud(t) {
    const beat = lastBeat;
    if (!still && t > nextSwap) {
      const g = glyphs[Math.floor(rnd() * glyphs.length)];
      if (g.size < 0.4 && (g !== thought.g || t - thought.t0 > 2700)) { g.ch = pick(g); g.pop = t; g.stale = true; }
      nextSwap = t + range(500, 1400);
    }
    const suckT = inhaleAt ? clamp01((t - inhaleAt) / INHALE) : 0;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = C.ink;
    ctx.globalAlpha = 0.8;
    const lineSuck = clamp01((suckT - 0.18) / 0.82), lk = 1 - lineSuck * lineSuck * lineSuck, twist = lineSuck * lineSuck * 2.6;
    const co = Math.cos(twist) * lk, si = Math.sin(twist) * lk;
    let waves = false;
    for (let r = 0; r < RINGS; r++) if (t - ringT[r] < 1400) waves = true;
    for (let s = 0; s < scribbles.length && lk > 0.01; s++) {
      const sc = scribbles[s];
      ctx.beginPath();
      for (let i = 0; i < sc.x.length; i++) {
        const j = (hash(i, s, beat) - 0.5) * R * 0.012;
        let X = pxOf(sc.x[i], 0) + j, Y = cy + sc.y[i] * R + j;
        if (waves) {
          let wx = 0, wy = 0;
          for (let r = 0; r < RINGS; r++) {
            const age = t - ringT[r];
            if (age < 0 || age > 1400) continue;
            const dx = X - ringX[r], dy = Y - ringY[r], d = Math.hypot(dx, dy) || 1, q = (d - age * ringSpeed()) / (R * 0.16);
            if (q > 3 || q < -3) continue;
            const f = Math.exp(-q * q) * ringP[r] * R * 0.16 / d;
            wx += dx * f; wy += dy * f;
          }
          X += wx; Y += wy;
        }
        if (suckT) { const dx = X - cx, dy = Y - cy; X = cx + dx * co - dy * si; Y = cy + dx * si + dy * co; }
        if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
      }
      ctx.lineWidth = sc.w;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      const red = REDSET.has(g.ch) || (t - g.pop < 300 && g.size < 0.2);
      if (g.stale || red !== g.red) { g.red = red; paintSprite(g, g.ch, g.size * R * 1.25, red); }
      let X = g.X, Y = g.Y, scale = (1 + 0.35 * Math.exp(-(t - g.pop) / 160)) * (1 + g.s), turn = g.rot + g.a + Math.sin(t * 0.0009 + g.ph) * 0.07;
      if (g === thought.g) {
        const el = t - thought.t0;
        if (el < 2700) scale *= el < 200 ? 1 - el / 200 : el < 2050 ? 0 : out3((el - 2050) / 650);
      }
      if (suckT) {
        const lag = Math.min(1, Math.hypot(X - cx, Y - cy) / (R * 1.1)) * 0.3;
        const k = clamp01((suckT - lag) / (1 - 0.3)), e = k * k * (0.35 + 0.65 * k);
        const ang = e * (2.4 + 1.6 * (1 - lag / 0.3)), q = 1 - e, dx = (X - cx) * q, dy = (Y - cy) * q;
        const c = Math.cos(ang), s = Math.sin(ang);
        X = cx + dx * c - dy * s;
        Y = cy + dx * s + dy * c;
        turn += ang;
        scale *= 1 - 0.92 * e * e;
        if (k >= 1) continue;
      }
      if (scale < 0.01) continue;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.translate(X, Y);
      ctx.rotate(turn);
      ctx.scale(scale, scale);
      ctx.drawImage(g.face, -g.w / 2, -g.h / 2, g.w, g.h);
      ctx.drawImage(g.edge, -g.w / 2 + (hash(i, 1, beat) - 0.5) * g.px * 0.03, -g.h / 2 + (hash(i, 2, beat) - 0.5) * g.px * 0.03, g.w, g.h);
    }
    drawThought(t, suckT * suckT * suckT);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  function drawBody(t) {
    if (needRender || Math.abs(yaw - lastYaw) > 1e-3 || Math.abs(pitch - lastPitch) > 1e-3) {
      bust.rotation.set(pitch * 0.3, yaw * 0.25, 0);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.readRenderTargetPixels(target, 0, 0, cols, rows, buf);
      lastYaw = yaw;
      lastPitch = pitch;
      needRender = false;
      layerDirty = true;
    }
    for (let k = words.length - 1; k >= 0; k--) if (t > words[k].until) { words.splice(k, 1); layerDirty = true; }
    for (let tries = 0; tries < 6 && words.length < 7; tries++) {
      const text = ERR[Math.floor(rnd() * ERR.length)];
      const x = Math.floor(rnd() * (cols - text.length)), y = Math.floor(rnd() * rows);
      let ok = true;
      for (let k = 0; k < words.length && ok; k++) { const w = words[k]; ok = w.y !== y || x > w.x + w.text.length + 1 || x + text.length + 1 < w.x; }
      for (let k = 0; k < text.length && ok; k++) ok = buf[((rows - 1 - y) * cols + x + k) * 4 + 3] > 0;
      if (ok) { words.push({ x, y, text, until: t + 900 + rnd() * 2400 }); layerDirty = true; }
    }
    const beat = Math.floor(t / 125);
    if (beat === lastBeat && !layerDirty) return;
    lastBeat = beat;
    layerDirty = false;
    lctx.clearRect(0, 0, W, H);
    taken.fill(0);
    for (let k = 0; k < words.length; k++) taken.fill(1, words[k].x + words[k].y * cols, words[k].x + words[k].y * cols + words[k].text.length);
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    const top = RAMP.length - 1;
    for (let y = 0; y < rows; y++) {
      const row = (rows - 1 - y) * cols, dy = Math.round(y * CH * ratio) - ratio;
      for (let x = 0; x < cols; x++) {
        const i = (row + x) * 4;
        if (!buf[i + 3] || taken[x + y * cols]) continue;
        const lum = (buf[i] + buf[i + 1]) / 510;
        const d = isDark ? Math.pow(lum, 1.25) : 1 - Math.pow(lum, 0.8) * 0.92;
        const c = CHAR_AT[Math.max(1, Math.min(top, Math.round(d * top + (hash(x, y, beat) - 0.5) * 0.9)))];
        const fx = x * CW * ratio + 0.05, ix = Math.floor(fx);
        lctx.drawImage(atlas, Math.floor((fx - ix) * PHASES) * tileW, c * tileH, tileW, tileH, ix - ratio, dy, tileW, tileH);
      }
    }
    lctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    lctx.textAlign = 'left';
    lctx.textBaseline = 'top';
    lctx.font = wordFont;
    lctx.fillStyle = C.red;
    for (let k = 0; k < words.length; k++) lctx.fillText(words[k].text, words[k].x * CW, words[k].y * CH);
  }
  const wordFont = `700 ${FONT}px "JetBrains Mono", ui-monospace, monospace`;

  let lastFrame = 0, lastBody = -1e9;
  function frame(t) {
    if (!buf) return;
    const dt = still ? 0 : Math.min(0.05, Math.max(0.001, (t - lastFrame) / 1000));
    lastFrame = t;
    if (!still) {
      const f = 1 - Math.exp(-dt / 0.3);
      yaw += (mx * 0.5 - yaw) * f;
      pitch += (my * 0.12 - pitch) * f;
    }
    if (still || t - lastBody > 30) { lastBody = t; drawBody(t); }
    if (still) {
      for (let i = 0; i < glyphs.length; i++) { const g = glyphs[i]; g.X = pxOf(g.x, g.z) + Math.sin(g.ph) * R * 0.012; g.Y = cy + g.y * R + Math.sin(g.ph) * R * 0.015; }
    } else {
      step(t, dt);
      if (!inhaleAt) think(t);
    }
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(layer, 0, 0, W, H);
    drawCloud(t);
  }

  await Promise.allSettled([document.fonts.load('40px "Permanent Marker"'), document.fonts.load('500 9px "JetBrains Mono"')]);
  let running = !still, last = 0, raf = 0;
  resize();
  nextThought = performance.now() + 5200;
  const loop = (now) => {
    raf = 0;
    if (!running || document.hidden) return;
    raf = requestAnimationFrame(loop);
    const busy = inhaleAt || energy > 14 || now - lastTouch < 300 || now - thought.t0 < 2700 || now - hand.t < 400;
    if (!busy && now - last < 28) return;
    last = now;
    frame(now);
  };
  const wake = () => { if (running && !raf && !document.hidden) raf = requestAnimationFrame(loop); };
  document.addEventListener('visibilitychange', wake);
  if (still) frame(0); else wake();
  return {
    head,
    ripple,
    resize: () => { resize(); if (still) frame(0); },
    inhale: () => { if (running) inhaleAt = performance.now(); },
    stop: () => { running = false; },
    start: () => {
      if (still) return;
      if (inhaleAt) {
        inhaleAt = 0;
        thought.t0 = -1e9;
        ringT.fill(-1e9);
        glyphs.forEach(g => { g.ox = (cx - pxOf(g.x, g.z)) * 0.5; g.oy = (-g.y * R) * 0.5; g.vx = -g.ox * 9; g.vy = -g.oy * 9; g.s = -0.4; g.vs = 0; });
        nextThought = performance.now() + 4000;
      }
      running = true;
      wake();
    },
  };
}
