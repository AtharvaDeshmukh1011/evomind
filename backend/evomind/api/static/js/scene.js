import { reduce, clamp, smooth, flags } from './shared.js?v=1';
import { play, loop } from './sound.js?v=2';
import { dive, restore } from './front.js?v=9';
const app = document.getElementById('app');
const canvas = document.getElementById('city');
const hero = document.getElementById('hero');
const scanLog = document.getElementById('scanLog');
const scanHeadline = document.getElementById('scanHeadline');
const scanSteps = document.getElementById('scanSteps');
const scanTime = document.getElementById('scanTime');
const focusCard = document.getElementById('focusCard');
const toTop = document.getElementById('toTop');
const motionToggle = document.getElementById('motionToggle');
const stage = canvas.parentElement;
const sample = location.search.includes('sample');
const FALL_MS = 1900, SINK_MS = 260, RISE_MS = 900, RISE_SPREAD_MS = 450;
const GROW_MS = 900, ZOOM_MS = 1500, HOLD_MS = 650, SWING_MS = 1500, REST_MS = 120, PLAIN_MS = 1500;

let state = 'idle';
let lenis = null;
let scanStart = 0, timer = null, watchdog = null;
let city3d = null, cityData = null, lastMessage = '';
let landed = Promise.resolve(), frontUp = !sample, fallAt = 0;
motionToggle.addEventListener('click', () => {
  flags.paused = !flags.paused;
  motionToggle.setAttribute('aria-pressed', String(flags.paused));
});

function bandName(score) {
  return score >= 0.66 ? 'Critical' : score >= 0.5 ? 'Serious' : score >= 0.33 ? 'Watch' : 'Low';
}
function addDoneStep(text) {
  const li = document.createElement('li');
  li.innerHTML = '<span></span><span>✓</span>';
  li.firstChild.textContent = text.replace(/…$/, '');
  scanSteps.appendChild(li);
  while (scanSteps.children.length > 3) scanSteps.firstElementChild.remove();
}
function clearStage() {
  stage.hidden = true;
  if (city3d) city3d.stop();
  city3d = null;
}
function showResults(animated, shapes) {
  if (state === 'done') return;
  state = 'done';
  frontUp = false;
  clearTimeout(watchdog);
  loop('scan', 0);
  if (animated) play('chime', { gain: 0.55 });
  hero.hidden = true;
  scanLog.hidden = true;
  if (!animated || reduce) clearStage();
  else {
    if (shapes) requestAnimationFrame(clearStage);
    else {
      stage.classList.add('leave');
      setTimeout(clearStage, 420);
    }
    const how = shapes ? 'from-city' : 'quick';
    app.classList.add(how);
    setTimeout(() => app.classList.remove(how), 1400);
  }
  document.body.classList.remove('locked');
  if (lenis) lenis.resize();
  document.dispatchEvent(new CustomEvent('evo:shown', { detail: shapes ? { from: 'city', shapes } : null }));
}

if (sample) showResults(false);

document.querySelectorAll('[data-example]').forEach(b => b.addEventListener('click', () => {
  const input = document.getElementById('introRepo');
  input.value = b.dataset.example;
  input.dispatchEvent(new Event('input'));
  input.focus();
}));

const busy = () => state === 'scanning' || state === 'diving';
document.getElementById('introForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('introRepo');
  const value = input.value.trim();
  if (!value) { input.focus(); return; }
  if (busy()) return;
  document.getElementById('repo').value = value;
  document.getElementById('scanRepo').textContent = value.replace(/^https?:\/\/(www\.)?github\.com\//, '').replace(/\.git$/, '');
  scanHeadline.textContent = 'Starting the scan…';
  scanSteps.innerHTML = '';
  scanTime.textContent = '0s';
  cityData = null;
  lastMessage = '';
  if (city3d) city3d.reset();
  state = 'diving';
  landed = dive(() => {
    frontUp = false;
    fallAt = performance.now();
    if (city3d) city3d.rise();
  }).then(() => {
    if (state !== 'diving') return;
    state = 'scanning';
    scanStart = performance.now();
    scanLog.hidden = false;
    scanLog.classList.remove('out');
    clearInterval(timer);
    timer = setInterval(() => {
      const s = Math.floor((performance.now() - scanStart) / 1000);
      scanTime.textContent = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
    }, 1000);
  });
  document.getElementById('analyzeForm').requestSubmit();
});

document.addEventListener('evo:progress', (e) => {
  if (!busy()) return;
  if (scanHeadline.textContent !== 'Starting the scan…') addDoneStep(scanHeadline.textContent);
  scanHeadline.textContent = lastMessage = e.detail;
  landed.then(() => {
    if (state !== 'scanning') return;
    play('tick', { gain: 0.5, gap: 120 });
    if (!city3d) return;
    city3d.answer();
    if (lastMessage === e.detail) city3d.signal(e.detail);
  });
});

document.addEventListener('evo:queue', (e) => {
  if (busy()) scanHeadline.textContent = e.detail;
});

document.addEventListener('evo:error', (e) => {
  if (!busy()) return;
  landed.then(() => {
    clearInterval(timer);
    state = 'idle';
    loop('scan', 0);
    if (city3d) city3d.reset();
    scanLog.hidden = true;
    frontUp = true;
    restore(e.detail);
  });
});

document.addEventListener('evo:data', (e) => {
  cityData = e.detail.city && e.detail.city.length ? e.detail.city : null;
});

document.addEventListener('evo:result', (e) => {
  if (busy()) landed.then(() => onResult(e.detail));
});
function onResult(detail) {
  if (state !== 'scanning') return;
  clearInterval(timer);
  loop('scan', 0);
  play('whoosh', { gain: 0.3, rate: 1.35 });
  const files = detail.top_risk_files || [];
  const top = files[0];
  if (top) {
    document.getElementById('focusPath').textContent = String(top.file_path).replace(/\\/g, '/').replace(/\//g, '/\u200b');
    const r = top.reasons && top.reasons[0];
    const why = r ? ` · ${r.label} in the top ${Math.max(1, Math.round((1 - r.percentile) * 100))}%` : '';
    document.getElementById('focusMeta').textContent = `Risk ${top.risk_score.toFixed(2)} · ${bandName(top.risk_score)}${why}`;
  }
  scanLog.classList.add('out');
  state = 'zooming';
  if (reduce) { showResults(true); return; }
  setTimeout(() => focusCard.classList.add('in'), city3d ? 550 : 150);
  if (!city3d || document.hidden) {
    watchdog = setTimeout(() => showResults(true), PLAIN_MS);
    return;
  }
  watchdog = setTimeout(() => showResults(true), SINK_MS + GROW_MS + ZOOM_MS + HOLD_MS + SWING_MS + REST_MS + 900);
  city3d.finish(cityData, files.filter(f => f.risk_score >= 0.5).length);
}

addEventListener('scroll', () => {
  toTop.classList.toggle('show', !document.body.classList.contains('locked') && scrollY > 600);
}, { passive: true });
document.addEventListener('evo:view', () => { if (lenis) lenis.scrollTo(0, { immediate: true, force: true }); });
toTop.addEventListener('click', () => {
  if (lenis) lenis.scrollTo(0, { duration: 0.9, easing: (x) => 1 - Math.pow(1 - x, 4) });
  else scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
});

const hasWebGL = (() => {
  try {
    const probe = document.createElement('canvas');
    return !!(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch (_) {
    return false;
  }
})();

const [LenisMod, THREE] = reduce ? [null, null] : (await Promise.allSettled([
  import('/static/vendor/lenis.mjs'),
  sample ? null : import('/static/vendor/three.module.js'),
])).map(r => r.status === 'fulfilled' ? r.value : null);
if (LenisMod) {
  lenis = new LenisMod.default({ lerp: 0.09, smoothWheel: true, wheelMultiplier: 0.9 });
  const lenisRaf = (t) => { lenis.raf(t); requestAnimationFrame(lenisRaf); };
  requestAnimationFrame(lenisRaf);
}

if (!THREE || !hasWebGL) {
  canvas.hidden = true;
} else if (state !== 'done') {
  await document.fonts.load('80px "Permanent Marker"').catch(() => {});
  const small = innerWidth < 700;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.debug.checkShaderErrors = false;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1500);
  const PALETTES = {
    light: { paper: 0xeeeae2, ink: 0x16161a, pencil: 0x9a948a, red: 0xc8322b, tick: '#1f7a45', grid: [0xa9a297, 0xcfc8bb], beam: 0xff5a4a, beamA: 0.2 },
    dark: { paper: 0x151412, ink: 0xece6d9, pencil: 0x5f5a52, red: 0xff5d50, tick: '#6cc58a', grid: [0x4a463e, 0x2c2a25], beam: 0xff5d50, beamA: 0.16 },
  };
  const themeName = () => (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  let pal = PALETTES[themeName()];
  const col = { ink: new THREE.Color(), pencil: new THREE.Color(), red: new THREE.Color(), paper: new THREE.Color() };
  const css = (c) => `#${new THREE.Color(c).getHexString()}`;
  const uniforms = { uTime: { value: 0 }, uPaper: { value: col.paper }, uLight: { value: new THREE.Vector3(-0.5, 0.8, 0.35) }, uFog: { value: new THREE.Vector2(55, 135) }, uFlat: { value: 0 } };

  const gap = 2.2;
  let N = small ? 12 : 18, half = (N - 1) * gap / 2, span = 2 * half + 6;
  let seed = 1 + Math.floor(Math.random() * 2147483645);
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const geo = new THREE.BoxGeometry(1.5, 1, 1.5);
  geo.translate(0, 0.5, 0);
  const cityMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec3 vN; varying vec3 vInk; varying float vDepth;
      void main() {
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix * instanceMatrix) * normal);
        vInk = instanceColor;
        vec4 mv = viewMatrix * wp;
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 uPaper; uniform vec3 uLight; uniform float uTime; uniform vec2 uFog; uniform float uFlat;
      varying vec3 vN; varying vec3 vInk; varying float vDepth;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float hatch(float x, float s) { float d = abs(fract(x / s) - 0.5) * s; return 1.0 - smoothstep(0.35, 1.1, d); }
      void main() {
        float l = dot(normalize(vN), normalize(uLight)) * 0.5 + 0.5;
        float boil = floor(uTime * 8.0);
        vec2 p = gl_FragCoord.xy + vec2(hash(vec2(boil, 1.0)), hash(vec2(boil, 2.0))) * 2.0;
        float ink = 0.0;
        if (l < 0.64) ink = max(ink, hatch(p.x + p.y, 8.5) * 0.55);
        if (l < 0.42) ink = max(ink, hatch(p.x - p.y, 8.5) * 0.6);
        vec3 fill = mix(uPaper * 1.03, vInk, 0.06);
        vec3 c = mix(mix(fill, vInk, ink), vInk, uFlat);
        gl_FragColor = vec4(mix(c, uPaper, smoothstep(uFog.x, uFog.y, vDepth)), 1.0);
      }`,
  });
  let city = new THREE.InstancedMesh(geo, cityMat, N * N);
  city.frustumCulled = false;
  const towers = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const x = i * gap - half, z = j * gap - half;
      const centre = 1 - Math.hypot(x, z) / (half * 1.6);
      const h = 0.4 + Math.pow(rand(), 2.2) * 11 * clamp(centre, 0.15, 1);
      m.compose(p.set(x, 0, z), q, sc.set(1, h, 1));
      city.setMatrixAt(towers.length, m);
      city.setColorAt(towers.length, col.pencil);
      towers.push({ x, z, h, cur: 0.01, dx: 0, risky: h > 3.5 && rand() < 0.22, seen: false, traced: false, hopAt: -1e9, shakeAt: -1e9, inkAt: -1e9 });
    }
  }
  let grid = towers.slice(), realCity = false;
  scene.add(city);

  const EDGES = [[0,0,0,1,0,0],[1,0,0,1,0,1],[1,0,1,0,0,1],[0,0,1,0,0,0],[0,1,0,1,1,0],[1,1,0,1,1,1],[1,1,1,0,1,1],[0,1,1,0,1,0],[0,0,0,0,1,0],[1,0,0,1,1,0],[1,0,1,1,1,1],[0,0,1,0,1,1]];
  const lineMat = (k) => new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uSeed: { value: k } },
    transparent: true,
    vertexShader: `
      uniform float uTime; uniform float uSeed; attribute vec3 color; varying vec3 vC; varying float vDepth;
      float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
      void main() {
        float boil = floor(uTime * 8.0) + uSeed * 17.0;
        vec3 j = vec3(hash(position + boil), hash(position.yzx + boil), hash(position.zxy + boil)) - 0.5;
        vec4 mv = viewMatrix * modelMatrix * vec4(position + j * 0.09, 1.0);
        vC = color; vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 uPaper; uniform vec2 uFog; uniform float uFlat; varying vec3 vC; varying float vDepth;
      void main() { gl_FragColor = vec4(mix(vC, uPaper, smoothstep(uFog.x, uFog.y, vDepth)), 0.9 * (1.0 - uFlat)); }`,
  });
  const lineMats = [lineMat(1), lineMat(2)];
  let edgeGeo = null, edgeLines = [];
  function makeEdges() {
    edgeLines.forEach(l => scene.remove(l));
    if (edgeGeo) edgeGeo.dispose();
    edgeGeo = new THREE.BufferGeometry();
    edgeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(towers.length * 72), 3));
    edgeGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(towers.length * 72), 3));
    edgeLines = lineMats.map(mt => new THREE.LineSegments(edgeGeo, mt));
    edgeLines.forEach(l => { l.frustumCulled = false; scene.add(l); });
  }
  makeEdges();
  let inkClock = 0;
  const tintOf = (tw) => (!tw.seen ? (inkClock - tw.inkAt < 650 ? col.ink : col.pencil) : tw.risky && tw.traced ? col.red : col.ink);
  function syncEdges() {
    const pos = edgeGeo.attributes.position.array, cl = edgeGeo.attributes.color.array;
    let o = 0;
    towers.forEach(tw => {
      const c = tintOf(tw);
      EDGES.forEach(e => {
        for (const k of [0, 3]) {
          pos[o] = tw.x + tw.dx - 0.75 + e[k] * 1.5; pos[o + 1] = e[k + 1] * tw.cur; pos[o + 2] = tw.z - 0.75 + e[k + 2] * 1.5;
          cl[o] = c.r; cl[o + 1] = c.g; cl[o + 2] = c.b;
          o += 3;
        }
      });
    });
    edgeGeo.attributes.position.needsUpdate = true;
    edgeGeo.attributes.color.needsUpdate = true;
  }

  let gridHelper = null;
  function makeGrid() {
    if (gridHelper) scene.remove(gridHelper);
    gridHelper = new THREE.GridHelper(N * gap + 10, N + 5, pal.grid[0], pal.grid[1]);
    gridHelper.position.y = -0.01;
    gridHelper.material.transparent = true;
    scene.add(gridHelper);
  }

  const beamMat = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const beamLineMat = new THREE.MeshBasicMaterial();
  const beam = new THREE.Group();
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 16), beamMat);
  sheet.rotation.y = Math.PI / 2;
  sheet.position.y = 8;
  const beamLine = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 1), beamLineMat);
  beam.add(sheet, beamLine);
  beam.visible = false;
  scene.add(beam);
  const sizeBeam = () => { sheet.scale.x = N * gap + 6; beamLine.scale.z = N * gap + 6; };
  sizeBeam();

  const mastH = 15;
  const mastMat = new THREE.MeshBasicMaterial(), lampMat = new THREE.MeshBasicMaterial();
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.26, mastH, 12), mastMat);
  mast.position.y = mastH / 2;
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.55, 20, 16), lampMat);
  lamp.position.y = mastH;
  scene.add(mast, lamp);
  const siren = new THREE.Group();
  siren.position.y = mastH;
  const tilt = 0.32;
  const coneGeo = new THREE.ConeGeometry(7, 46, 40, 1, true);
  coneGeo.translate(0, -23, 0);
  coneGeo.rotateZ(Math.PI / 2 - tilt);
  const coneMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
  [0, Math.PI].forEach(a => {
    const arm = new THREE.Group();
    arm.rotation.y = a;
    arm.add(new THREE.Mesh(coneGeo, coneMat));
    siren.add(arm);
  });
  scene.add(siren);

  const signCanvas = document.createElement('canvas');
  signCanvas.width = signCanvas.height = 128;
  const signTex = new THREE.CanvasTexture(signCanvas);
  signTex.colorSpace = THREE.SRGBColorSpace;
  function drawSign() {
    const g = signCanvas.getContext('2d');
    g.clearRect(0, 0, 128, 128);
    g.strokeStyle = css(pal.red); g.lineWidth = 7; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(64, 10); g.lineTo(118, 112); g.lineTo(10, 110); g.closePath(); g.stroke();
    g.fillStyle = css(pal.red); g.font = '72px "Permanent Marker", cursive'; g.textAlign = 'center'; g.fillText('!', 64, 104);
    signTex.needsUpdate = true;
  }
  const signMat = new THREE.SpriteMaterial({ map: signTex, transparent: true, depthWrite: false, fog: false });
  const signs = [];
  const addSign = (tw) => {
    const sg = { tw, k: towers.indexOf(tw), sprite: new THREE.Sprite(signMat), shownAt: -1 };
    sg.sprite.visible = false;
    scene.add(sg.sprite);
    signs.push(sg);
  };
  towers.filter(tw => tw.risky).forEach(addSign);

  const SYMBOLS = [['?', 'ink'], ['!', 'ink'], ['‽', 'ink'], ['?', 'ink'], ['⚠', 'red'], ['#', 'ink'], ['?', 'ink'], ['?!', 'ink'], ['{ }', 'ink'], ['404', 'red'], ['?', 'ink'], ['!', 'red'], ['?', 'ink'], ['¿', 'ink']];
  const isQuestion = (t) => /[?‽¿]/.test(t);
  const symbols = SYMBOLS.map(([text, tone], k) => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
    const s = (small ? 5 : 7) + rand() * (small ? 5 : 8);
    sp.scale.set(s, s, 1);
    scene.add(sp);
    return { text, tone, c, tex, sp, mark: '', a: -2 + 4 * k / (SYMBOLS.length - 1) + (rand() - 0.5) * 0.2, r: 36 + rand() * 18, y: -2 + rand() * 12, ph: rand() * 6 };
  });
  function drawSymbol(s) {
    const g = s.c.getContext('2d');
    g.clearRect(0, 0, 256, 256);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${s.text.length > 2 ? 110 : 200}px "Permanent Marker", cursive`;
    g.lineWidth = 14;
    g.strokeStyle = css(pal.paper);
    if (s.mark !== 'tick') {
      g.strokeText(s.text, 128, 136);
      g.fillStyle = css(s.tone === 'red' ? pal.red : pal.ink);
      g.fillText(s.text, 128, 136);
    }
    g.lineCap = g.lineJoin = 'round';
    if (s.mark === 'cross') {
      g.strokeStyle = css(pal.red);
      g.lineWidth = 9;
      g.beginPath(); g.moveTo(40, 70); g.bezierCurveTo(100, 110, 160, 150, 220, 200); g.stroke();
      g.beginPath(); g.moveTo(215, 60); g.bezierCurveTo(160, 110, 110, 160, 45, 205); g.stroke();
    }
    if (s.mark === 'tick') {
      g.strokeStyle = pal.tick;
      g.lineWidth = 16;
      g.beginPath(); g.moveTo(60, 140); g.lineTo(110, 195); g.lineTo(205, 60); g.stroke();
    }
    s.tex.needsUpdate = true;
  }
  const answer = () => {
    const open = symbols.filter(s => isQuestion(s.text) && !s.mark);
    if (open.length <= 1) return;
    const s = open[Math.floor(rand() * open.length)];
    s.mark = rand() < 0.5 ? 'cross' : 'tick';
    drawSymbol(s);
  };

  const inkMat = new THREE.MeshBasicMaterial();
  let flatInk = [0, 0, 0], flatRed = [0, 0, 0];
  const PULSES = small ? 22 : 40, DOTS = 14, TRAIL = 8;
  const dots = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.05, 1), inkMat, PULSES * DOTS);
  dots.frustumCulled = false;
  dots.count = 0;
  scene.add(dots);
  let pulses = [], waves = [];
  const street = (n) => (n - 0.5) * gap - half;
  const near = (n) => n + (rand() < 0.5 ? 0 : 1);
  const someTower = () => {
    for (let n = 0; n < 20; n++) {
      const k = Math.floor(rand() * grid.length);
      if (grid[k]) return { tw: grid[k], i: Math.floor(k / N), j: k % N };
    }
    return { tw: towers[0], i: 0, j: 0 };
  };
  function addPulse(now, linked) {
    if (pulses.length >= PULSES) return;
    const to = someTower(), flip = rand() < 0.5;
    const ti = flip ? to.j : to.i, tj = flip ? to.i : to.j;
    const lane = street(near(tj)), end = ti * gap - half;
    let path;
    if (linked) {
      const from = someTower();
      const fi = flip ? from.j : from.i, fj = flip ? from.i : from.j;
      const cross = street(near(fi));
      path = [[cross, fj * gap - half], [cross, lane], [end, lane]];
    } else {
      const cross = street(Math.floor(rand() * (N + 1)));
      path = [[cross, (rand() < 0.5 ? -1 : 1) * (half + 5)], [cross, lane], [end, lane]];
    }
    if (flip) path = path.map(([a, b]) => [b, a]);
    const legs = [Math.hypot(path[1][0] - path[0][0], path[1][1] - path[0][1]), Math.hypot(path[2][0] - path[1][0], path[2][1] - path[1][1])];
    pulses.push({ path, legs, length: legs[0] + legs[1], at: now, speed: 17 + rand() * 9, tw: to.tw, landed: false });
  }
  const burst = (now, count, linked) => { for (let n = 0; n < count; n++) addPulse(now + n * 55, linked); };
  const brush = (x, z, along, now) => {
    for (const side of [-1.1, 1.1]) {
      const tw = along ? towerAt(x, z + side) : towerAt(x + side, z);
      if (!tw || now - tw.inkAt < 700) continue;
      tw.inkAt = now;
      if (now - tw.hopAt > 700) tw.hopAt = now;
    }
  };
  function drawPulses(now, boil) {
    let n = 0;
    pulses = pulses.filter(pl => {
      const head = (now - pl.at) / 1000 * pl.speed;
      if (head < 0) return true;
      if (head >= pl.length && !pl.landed) { pl.landed = true; pl.tw.hopAt = now; }
      const step = TRAIL / DOTS;
      for (let k = 0; k < DOTS; k++) {
        const s = head - k * step;
        if (s < 0 || s > pl.length) continue;
        const leg = s <= pl.legs[0] ? 0 : 1;
        const a = pl.path[leg], b = pl.path[leg + 1];
        const f = pl.legs[leg] ? (leg ? s - pl.legs[0] : s) / pl.legs[leg] : 0;
        const wide = 0.42 * (1 - k / DOTS) ** 0.7 + 0.05, wob = Math.sin((boil + k) * 12.9 + pl.speed) * 0.05;
        const along = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]);
        if (k === 0) brush(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, along, now);
        m.compose(p.set(a[0] + (b[0] - a[0]) * f + (along ? 0 : wob), 0.04, a[1] + (b[1] - a[1]) * f + (along ? wob : 0)), q, along ? sc.set(step * 1.15, 1, wide) : sc.set(wide, 1, step * 1.15));
        dots.setMatrixAt(n++, m);
      }
      return head < pl.length + TRAIL;
    });
    dots.count = n;
    dots.instanceMatrix.needsUpdate = true;
  }

  const sweepWave = (now, dir, amp = 1) => waves.push({ at: now, dir, amp });
  function waveLift(tw, now) {
    let lift = 0;
    for (const w of waves) {
      const front = (now - w.at) / 1000 * (w.dir === 'ring' ? 17 : 26) - 4;
      const place = w.dir === 'ring' ? Math.hypot(tw.x, tw.z) : half + tw[w.dir];
      lift += w.amp * Math.exp(-(((place - front) / 2.6) ** 2));
    }
    return lift * (0.7 + tw.h * 0.2);
  }
  const ACTS = {
    clone: { go: (now) => burst(now, 12), again: 700, small: (now) => burst(now, 2) },
    history: { go: (now) => burst(now, 24), again: 260, small: (now) => addPulse(now) },
    read: { go: (now) => sweepWave(now, 'x'), again: 3200, small: (now) => sweepWave(now, 'x', 0.7) },
    measure: { go: (now) => { sweepWave(now, 'z'); sweepWave(now + 380, 'z', 0.7); }, again: 3200, small: (now) => sweepWave(now, 'z', 0.7) },
    trace: { go: () => { tracing = true; beamU = 0; }, again: 0 },
    train: { go: (now) => { sweepWave(now, 'ring', 1.6); sweepWave(now + 420, 'ring', 1.1); }, again: 1900, small: (now) => sweepWave(now, 'ring', 1.2) },
    score: { go: (now) => { sweepWave(now, 'x', 1.2); sweepWave(now, 'z', 1.2); }, again: 2600, small: (now) => sweepWave(now, 'x', 0.8) },
    graph: { go: (now) => burst(now, 24, true), again: 300, small: (now) => addPulse(now, true) },
    done: { go: (now) => sweepWave(now, 'ring', 1), again: 0 },
    other: { go: (now) => burst(now, 8), again: 900, small: (now) => addPulse(now) },
  };
  const actOf = (text) => (
    /^cloning/i.test(text) ? ACTS.clone
      : /^mining|snapshot|trends/i.test(text) ? ACTS.history
        : /^reading/i.test(text) ? ACTS.read
          : /^computing code/i.test(text) ? ACTS.measure
            : /^tracing|szz/i.test(text) ? ACTS.trace
              : /^training/i.test(text) ? ACTS.train
                : /^scoring/i.test(text) ? ACTS.score
                  : /dependency graph/i.test(text) ? ACTS.graph
                    : /^done/i.test(text) ? ACTS.done : ACTS.other);

  function applyTheme() {
    pal = PALETTES[themeName()];
    col.ink.set(pal.ink); col.pencil.set(pal.pencil); col.red.set(pal.red); col.paper.set(pal.paper);
    beamMat.color.set(pal.beam); beamMat.opacity = pal.beamA;
    beamLineMat.color.set(pal.red);
    mastMat.color.set(pal.ink); lampMat.color.set(pal.red); coneMat.color.set(pal.red);
    makeGrid();
    drawSign();
    symbols.forEach(drawSymbol);
    inkMat.color.set(pal.ink);
    const flat = window.EvoMotion.colors();
    flatInk = flat.ink.map(v => v / 255);
    flatRed = flat.red.map(v => v / 255);
  }
  applyTheme();
  const themeWatch = new MutationObserver(applyTheme);
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  const towerAt = (x, z) => {
    const i = Math.round((x + half) / gap), j = Math.round((z + half) / gap);
    return i < 0 || j < 0 || i >= N || j >= N ? null : grid[i * N + j];
  };
  const hits = (x, y, z, skipTw, pad) => {
    if (Math.hypot(x, z) < 0.6 + pad && y < mastH + 1) return true;
    const tw = towerAt(x, z);
    return !!tw && tw !== skipTw && Math.abs(x - tw.x) < 0.75 + pad && Math.abs(z - tw.z) < 0.75 + pad && y < tw.h + pad;
  };
  const sightClear = (cam, tw) => {
    for (const aimY of [tw.h * 0.6, tw.h + 0.5]) {
      for (let n = 0; n < 32; n++) {
        const f = n / 32;
        if (hits(cam.x + (tw.x - cam.x) * f, cam.y + (aimY - cam.y) * f, cam.z + (tw.z - cam.z) * f, tw, 0.3)) return false;
      }
    }
    return true;
  };
  const pathClear = (from, cam, tw) => {
    for (let n = 0; n <= 24; n++) {
      const f = 0.4 + 0.6 * n / 24;
      if (hits(from.x + (cam.x - from.x) * f, from.y + (cam.y - from.y) * f, from.z + (cam.z - from.z) * f, tw, 0.8)) return false;
    }
    return true;
  };

  let orbitA = 0.75;
  let pick = null;
  let act = null, actAt = 0, tracing = false, beamU = 0, riseAt = Infinity, end = null;
  let R = small ? 50 : 55, orbitY = small ? 38 : 33;
  const pickTarget = (pool) => {
    const from = { x: Math.cos(orbitA) * R, y: orbitY, z: Math.sin(orbitA) * R };
    const choices = [];
    pool.forEach(tw => {
      const baseAng = Math.atan2(from.z - tw.z, from.x - tw.x);
      for (const k of [0, 1, -1, 2, -2, 3, -3]) {
        const ang = baseAng + k * 0.25;
        const cam = { x: tw.x + Math.cos(ang) * 10, y: tw.h + 3.5, z: tw.z + Math.sin(ang) * 10 };
        if (sightClear(cam, tw) && pathClear(from, cam, tw)) { choices.push({ tw, ang, cost: Math.abs(k) }); break; }
      }
    });
    if (!choices.length) {
      const tw = [...pool].sort((a, b) => b.h - a.h)[0] || towers[0];
      return { tw, ang: Math.atan2(from.z - tw.z, from.x - tw.x), lift: 6 };
    }
    const easy = choices.filter(c => c.cost <= 1);
    const list = easy.length ? easy : choices;
    return { ...list[Math.floor(Math.random() * list.length)], lift: 0 };
  };

  const choosePlaceholder = (highRisk) => {
    towers.forEach(tw => { tw.seen = tw.traced = true; });
    const reds = towers.filter(tw => tw.risky);
    pick = pickTarget(reds.length ? reds : [...towers].sort((a, b) => b.h - a.h).slice(0, 25));
    if (!pick.tw.risky) { pick.tw.risky = true; addSign(pick.tw); }
    reds.filter(tw => tw !== pick.tw).sort(() => Math.random() - 0.5).slice(Math.max(0, highRisk - 1)).forEach(tw => { tw.risky = false; });
  };
  const buildCity = (files, now) => {
    const list = [...files].sort((a, b) => a.file_path.localeCompare(b.file_path));
    N = Math.max(4, Math.ceil(Math.sqrt(list.length)));
    half = (N - 1) * gap / 2;
    span = 2 * half + 6;
    R = Math.max(30, half * 2.2 + 22);
    orbitY = R * 0.62;
    scene.remove(city);
    city.dispose();
    city = new THREE.InstancedMesh(geo, cityMat, list.length);
    city.frustumCulled = false;
    towers.length = 0;
    grid = new Array(N * N).fill(null);
    pulses = [];
    waves = [];
    list.forEach((f, idx) => {
      const i = Math.floor(idx / N), j = idx % N;
      const tw = { x: i * gap - half, z: j * gap - half, h: 0.6 + Math.log10(f.loc + 1) * 3.2, cur: 0.01, dx: 0, risky: f.risk_score >= 0.5, seen: true, traced: true, hopAt: -1e9, shakeAt: -1e9, inkAt: -1e9, file: f, hot: clamp((f.risk_score - 0.22) / 0.28, 0, 1) };
      towers.push(tw);
      grid[i * N + j] = tw;
      city.setColorAt(idx, tintOf(tw));
    });
    scene.add(city);
    makeEdges();
    makeGrid();
    sizeBeam();
    signs.forEach(sg => scene.remove(sg.sprite));
    signs.length = 0;
    towers.filter(tw => tw.risky).forEach(addSign);
    realCity = true;
    riseAt = now;
    pick = pickTarget([towers.reduce((a, b) => (b.file.risk_score > a.file.risk_score ? b : a), towers[0])]);
    play('rumble', { gain: 0.55 });
  };

  const centre = new THREE.Vector3(0, 2, 0), look = new THREE.Vector3(), orbit = new THREE.Vector3(), close = new THREE.Vector3(), aim = new THREE.Vector3();
  const field = new THREE.Vector3(), tint = new THREE.Color(), hot = new THREE.Color();
  let viewW = 1, viewH = 1, shiftX = 0, shiftY = 0;
  function resize() {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    viewW = canvas.clientWidth;
    viewH = canvas.clientHeight;
    renderer.setSize(viewW, viewH, false);
    shiftX = viewW < 700 ? 0 : viewW * 0.12;
    shiftY = viewW < 700 ? viewH * 0.14 : 0;
  }
  addEventListener('resize', resize);
  resize();
  if (renderer.compileAsync) renderer.compileAsync(scene, camera).catch(() => {});

  const outBack = (k) => 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2;
  const decay = (now, at, ms) => (now - at < ms ? 1 - (now - at) / ms : 0);
  const fieldBox = () => {
    const xs = towers.map(tw => tw.x), zs = towers.map(tw => tw.z);
    return { x0: Math.min(...xs) - 0.75, x1: Math.max(...xs) + 0.75, z0: Math.min(...zs) - 0.75, z1: Math.max(...zs) + 0.75 };
  };
  function swingCamera(k) {
    const box = fieldBox();
    const quarter = Math.round(pick.ang / (Math.PI / 2)) * (Math.PI / 2);
    const upright = Math.abs(Math.cos(quarter)) > 0.5;
    const down = upright ? box.x1 - box.x0 : box.z1 - box.z0, across = upright ? box.z1 - box.z0 : box.x1 - box.x0;
    const tall0 = 2 * Math.hypot(10, close.y - aim.y) * Math.tan(20 * Math.PI / 180);
    const tall1 = Math.max(down / 0.66, across / (0.84 * viewW / viewH));
    const fov = 40 - 26 * k;
    const dist = (tall0 + (tall1 - tall0) * k) / (2 * Math.tan(fov * Math.PI / 360));
    const rise0 = Math.atan2(close.y - aim.y, 10);
    const e = rise0 + (Math.PI / 2 - rise0) * k, a = pick.ang + (quarter - pick.ang) * k;
    field.set((box.x0 + box.x1) / 2, 0, (box.z0 + box.z1) / 2);
    look.lerpVectors(aim, field, k);
    camera.position.set(look.x + Math.cos(a) * Math.cos(e) * dist, look.y + Math.sin(e) * dist, look.z + Math.sin(a) * Math.cos(e) * dist);
    camera.up.set(-Math.cos(a) * Math.sin(e), Math.cos(e), -Math.sin(a) * Math.sin(e));
    camera.fov = fov;
  }
  function footprints() {
    const r = canvas.getBoundingClientRect();
    const spot = (x, z) => {
      p.set(x, 0.01, z).project(camera);
      return [r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height];
    };
    return towers.map(tw => {
      const [ax, ay] = spot(tw.x - 0.75, tw.z - 0.75), [bx, by] = spot(tw.x + 0.75, tw.z + 0.75);
      return { file_path: tw.file.file_path, x: (ax + bx) / 2, y: (ay + by) / 2, w: Math.abs(bx - ax), h: Math.abs(by - ay), hot: tw.hot };
    });
  }

  let alarm = 0, last = performance.now(), frameId = 0, stopped = false;
  function frame(now) {
    if (stopped) return;
    frameId = requestAnimationFrame(frame);
    if (flags.paused || frontUp) { last = now; return; }
    loop('scan', state === 'scanning' ? 0.22 : 0);
    const fall = fallAt ? smooth(0, 1, (now - fallAt) / FALL_MS) : 1;
    const dt = Math.min((now - last) / 1000, 0.25);
    last = now;
    const t = now / 1000, boil = Math.floor(t * 8);
    uniforms.uTime.value = t;
    inkClock = now;

    if (end && !end.zoomAt && now - end.at >= (end.files ? SINK_MS : 0)) {
      if (end.files) buildCity(end.files, now);
      else choosePlaceholder(end.highRisk);
      end.zoomAt = now + (end.files ? GROW_MS : 0);
    }
    const d = end && end.zoomAt ? smooth(0, 1, (now - end.zoomAt) / ZOOM_MS) : 0;
    const swingAt = end && end.zoomAt ? end.zoomAt + ZOOM_MS + HOLD_MS : Infinity;
    if (now >= swingAt && !end.leaving) {
      end.leaving = true;
      focusCard.classList.add('out');
      if (!realCity || currentView() !== 'risk') { showResults(true); return; }
      stage.classList.add('flat');
    }
    const k = window.EvoMotion.inOut(clamp((now - swingAt) / SWING_MS, 0, 1));
    const sinking = clamp((now - swingAt) / SWING_MS, 0, 1);
    const flat = smooth(0.4, 0.85, sinking);
    const waiting = 1 - d;

    if (state === 'scanning' && act && act.again && now - actAt > act.again) { actAt = now; act.small(now); }
    waves = waves.filter(w => now - w.at < 4500);

    let beamX = null;
    if (state === 'scanning') {
      beamU += dt / (tracing ? 4.2 : 14);
      if (beamU >= 1) beamU = 0;
      beamX = -half - 3 + beamU * span;
      towers.forEach(tw => {
        const crossed = Math.abs(tw.x - beamX) < 0.9;
        if (tw.x <= beamX) tw.seen = true;
        if (!tracing || tw.x > beamX) return;
        if (crossed && now - tw.shakeAt > 900) tw.shakeAt = now;
        if (!tw.traced) { tw.traced = true; if (tw.risky) tw.hopAt = now; }
      });
    }
    beam.visible = beamX !== null;
    if (beamX !== null) {
      beam.position.x = beamX;
      beamMat.opacity = pal.beamA * (tracing ? 1 : 0.4) * smooth(0, 0.05, beamU) * (1 - smooth(0.95, 1, beamU));
    }

    let reds = 0;
    towers.forEach((tw, n) => {
      const far = Math.hypot(tw.x, tw.z);
      const u = clamp((now - riseAt - far / (half * 1.42 + 1) * RISE_SPREAD_MS) / RISE_MS, 0, 1);
      const g = u > 0 ? outBack(u) : 0;
      const hop = decay(now, tw.hopAt, 700), shake = decay(now, tw.shakeAt, 650);
      let h = tw.h * g * (1 + 0.035 * waiting * Math.sin(t * 1.3 + tw.x * 0.22 + tw.z * 0.16));
      h += (waveLift(tw, now) * waiting + Math.sin((1 - hop) * 9) * hop * hop * (tw.risky && tw.traced ? 1.9 : 0.9)) * Math.min(g, 1);
      if (end && !end.zoomAt) h *= 1 - smooth(0, 1, (now - end.at) / SINK_MS);
      if (sinking) h *= 1 - smooth(0, 1, (sinking - Math.min(0.3, Math.hypot(tw.x - pick.tw.x, tw.z - pick.tw.z) / (half * 9))) / 0.55);
      tw.cur = Math.max(0.01, h);
      tw.dx = Math.sin(t * 62 + n * 1.7) * 0.13 * shake;
      m.compose(p.set(tw.x + tw.dx, 0, tw.z), q, sc.set(1, tw.cur, 1));
      city.setMatrixAt(n, m);
      const c = tintOf(tw);
      if (c === col.red) reds++;
      if (flat && tw.file) {
        hot.r = flatInk[0] + (flatRed[0] - flatInk[0]) * tw.hot;
        hot.g = flatInk[1] + (flatRed[1] - flatInk[1]) * tw.hot;
        hot.b = flatInk[2] + (flatRed[2] - flatInk[2]) * tw.hot;
        city.setColorAt(n, tint.copy(c).lerp(hot, flat));
      } else city.setColorAt(n, c);
    });
    city.instanceMatrix.needsUpdate = true;
    city.instanceColor.needsUpdate = true;
    uniforms.uFlat.value = flat;
    uniforms.uFog.value.set(55 + k * 900, 135 + k * 900);
    edgeLines.forEach(l => { l.visible = flat < 1; });
    if (flat < 1) syncEdges();
    drawPulses(now, boil);
    gridHelper.material.opacity = 1 - flat;
    gridHelper.visible = flat < 1;

    const leave = 1 - smooth(0, 0.4, sinking);
    alarm += ((reds && !sinking ? 1 : 0) - alarm) * 0.05;
    siren.rotation.y = t * 1.4;
    coneMat.opacity = 0.08 * alarm * leave;
    siren.visible = mast.visible = lamp.visible = leave > 0.01;
    mast.scale.y = Math.max(0.01, leave);
    mast.position.y = mastH / 2 * leave;
    lamp.position.y = siren.position.y = mastH * leave;
    lamp.scale.setScalar(leave * (1 + 0.25 * alarm * Math.abs(Math.sin(t * 6))) + 0.001);

    signs.forEach(sg => {
      const on = tintOf(sg.tw) === col.red && sg.tw.cur > sg.tw.h * 0.6;
      if (on && sg.shownAt < 0) sg.shownAt = t;
      if (!on) sg.shownAt = -1;
      sg.sprite.visible = on && leave > 0.01;
      if (!on) return;
      const x = Math.min(1, (t - sg.shownAt) / 0.45) - 1;
      const size = 1.6 * (1 + 2.70158 * x * x * x + 1.70158 * x * x) * leave + 0.001;
      sg.sprite.scale.set(size, size, 1);
      sg.sprite.position.set(sg.tw.x, sg.tw.cur + 1.7 + Math.sin(t * 2.2 + sg.k) * 0.3, sg.tw.z);
      if (pick && sg.tw !== pick.tw && (d > 0.3 || camera.position.distanceTo(sg.sprite.position) < 7)) sg.sprite.visible = false;
    });

    if (!end || !end.zoomAt) orbitA += dt * (0.045 + (1 - fall) * 1.1);
    symbols.forEach(s => {
      const a = orbitA + Math.PI + s.a + Math.sin(t * 0.1 + s.ph) * 0.05;
      s.sp.position.set(Math.cos(a) * s.r * R / 50, s.y + Math.sin(t * 0.6 + s.ph) * 1.2, Math.sin(a) * s.r * R / 50);
      s.sp.material.rotation = Math.sin(t * 0.4 + s.ph) * 0.12;
      s.sp.visible = d < 0.5;
    });

    orbit.set(Math.cos(orbitA) * R, orbitY, Math.sin(orbitA) * R);
    if (pick) {
      close.set(pick.tw.x + Math.cos(pick.ang) * 10, pick.tw.h + 3.5 + pick.lift, pick.tw.z + Math.sin(pick.ang) * 10);
      aim.set(pick.tw.x, pick.tw.h * 0.6, pick.tw.z);
    }
    if (k > 0) swingCamera(k);
    else {
      camera.up.set(0, 1, 0);
      camera.fov = 40;
      camera.position.lerpVectors(orbit, close, d);
      if (fall < 1) {
        const f = 1 - fall;
        camera.position.x *= 1 - 0.5 * f;
        camera.position.z *= 1 - 0.5 * f;
        camera.position.y += f * 75;
      }
      look.lerpVectors(centre, aim, d);
    }
    camera.setViewOffset(viewW, viewH, -shiftX * fall * (1 - k), shiftY * fall * (1 - k), viewW, viewH);
    camera.lookAt(look);
    renderer.render(scene, camera);
    if (now >= swingAt + SWING_MS + REST_MS) showResults(true, footprints());
  }

  city3d = {
    answer,
    rise: () => { riseAt = performance.now() + 150; },
    signal: (text) => { act = actOf(text); actAt = performance.now(); tracing = act === ACTS.trace; act.go(actAt); },
    finish: (files, highRisk) => { end = { files, highRisk, at: performance.now(), zoomAt: 0, leaving: false }; },
    reset: () => {
      towers.forEach(tw => { tw.seen = tw.traced = false; tw.hopAt = tw.shakeAt = tw.inkAt = -1e9; });
      pick = act = end = null;
      tracing = false;
      beamU = 0;
      riseAt = Infinity;
      pulses = [];
      waves = [];
      symbols.forEach(s => { if (s.mark) { s.mark = ''; drawSymbol(s); } });
    },
    stop: () => {
      stopped = true;
      cancelAnimationFrame(frameId);
      themeWatch.disconnect();
      removeEventListener('resize', resize);
      renderer.dispose();
      const gone = renderer.getContext().getExtension('WEBGL_lose_context');
      if (gone) gone.loseContext();
    },
  };
  if (state === 'done') { city3d.stop(); city3d = null; }
  else {
    if (!frontUp) city3d.rise();
    frameId = requestAnimationFrame(frame);
  }
}
