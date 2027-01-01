import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
const $ = id => document.getElementById(id);
const C = 299792458;
const state = { freqMHz: 2400, power: 10, ant: 'yagi', autoOrbit: false,
  array: { n: 6, spacing: 0.4, beam: 0, elev: 0, rows: 3, cols: 4 } };
const lambda = () => C / (state.freqMHz * 1e6);
// Clock in the visitor's own time zone, e.g. "19:56:03 PST"
const clockTime = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const zoneName = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' });
const localTime = () => clockTime.format(new Date());
const showClock = () => { $('clock').textContent = `${localTime()} ${zoneName.formatToParts(new Date()).find(p => p.type === 'timeZoneName').value}`; };
showClock(); setInterval(showClock, 1000);

// Scrolling past a slider with a finger must not change it: put the value back when the touch becomes a scroll.
document.querySelectorAll('input[type=range]').forEach(s => {
  let before = null;
  s.addEventListener('pointerdown', e => { before = e.pointerType === 'touch' ? s.value : null; });
  s.addEventListener('pointercancel', () => {
    if (before === null) return;
    const v = before; before = null;
    requestAnimationFrame(() => { if (s.value !== v) { s.value = v; s.dispatchEvent(new Event('input', { bubbles: true })); } });
  });
});

/* ---------- rendering budget ----------
   One loop drives every scene. A scene only draws while it is on screen, animated scenes
   draw about 30 times a second, and resolution steps down if the machine cannot keep up. */
const RATIOS = [1.5, 1.25, 1, 0.8, 0.65], FRAME_GAP = 25, SCREEN_GAP = 38; // ms; 30 and 20 fps on a 60 Hz display
let quality = (navigator.hardwareConcurrency || 4) <= 4 || (navigator.deviceMemory || 8) <= 4 ? 2 : 0;
const views = [];
function makeView(cv, renderer, camera, frame, onSize, watch = cv) {
  const v = { cv, visible: true, dirty: true, frame, resize() {
    const w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, RATIOS[quality])); renderer.setSize(w, h, false);
    camera.aspect = w / h; if (onSize) onSize(camera, v); camera.updateProjectionMatrix(); v.dirty = true;
  } };
  new ResizeObserver(v.resize).observe(cv); v.resize();
  new IntersectionObserver(es => { v.visible = es[es.length - 1].isIntersecting; v.dirty = true; }, { rootMargin: '60px' }).observe(watch);
  cv.addEventListener('webglcontextrestored', () => { v.dirty = v.sized = v.stale = true; }); // phones can drop a scene to save memory; redraw it when it comes back
  views.push(v); slow.skip = 30; return v; // ignore start-up hitches when judging speed
}
const slow = { n: 0, sum: 0, skip: 30, last: 0, drew: false };
requestAnimationFrame(function tick(now) {
  requestAnimationFrame(tick);
  const gap = now - slow.last; slow.last = now;
  if (slow.skip > 0) slow.skip--;
  else if (slow.drew && gap < 250) {
    slow.sum += gap;
    if (++slow.n === 45 || (slow.sum > 1000 && slow.n >= 8)) {
      const avg = slow.sum / slow.n;
      if (avg > 32 && quality < RATIOS.length - 1) {
        quality = Math.min(RATIOS.length - 1, quality + (avg > 60 ? 2 : 1)); slow.skip = 10;
        views.forEach(v => v.resize());
      }
      slow.n = slow.sum = 0;
    }
  }
  slow.drew = false;
  for (const v of views) if (v.visible && v.frame(now, v)) slow.drew = true;
});
// Build a scene only when the reader gets close to it.
function whenNear(el, init) {
  const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); init(); } }, { rootMargin: '700px' });
  io.observe(el);
}
/* A phone may refuse to start a 3D scene, or drop it and never give it back. Rebuild it on a
   fresh canvas a few times, then offer a button, so nobody has to reload the page. */
function scene3D(id, init) {
  let tries = 0;
  const rebuild = () => {
    const old = $(id), i = views.findIndex(v => v.cv === old), fresh = old.cloneNode();
    if (i >= 0) views.splice(i, 1);
    old.replaceWith(fresh);
    if (tries < 4) { setTimeout(() => whenNear(fresh, start), 500 * 2 ** tries++); return; }
    const b = document.createElement('button'); b.className = 'btn retry'; b.textContent = '3D view did not load. Tap to try again';
    b.onclick = () => { b.remove(); tries = 0; whenNear(fresh, start); };
    fresh.parentElement.append(b);
  };
  const start = async () => {
    const cv = $(id);
    try { await init(); } catch (e) { console.warn(id, 'did not start', e); rebuild(); return; }
    const calm = setTimeout(() => { tries = 0; }, 15000);
    let wait;
    cv.addEventListener('webglcontextlost', () => { clearTimeout(calm); clearTimeout(wait); wait = setTimeout(rebuild, 1500); });
    cv.addEventListener('webglcontextrestored', () => clearTimeout(wait));
  };
  whenNear($(id), start);
}
// Collapse the static meshes under `root` into one mesh per material, so they cost one draw call each.
function mergeStatic(root, keep = []) {
  root.updateWorldMatrix(true, true);
  const inv = root.matrixWorld.clone().invert(), groups = new Map(), old = [];
  (function walk(o) {
    if (keep.includes(o)) return;
    if (o.isMesh) {
      const m = o.material, k = [m.type, m.color.getHex(), m.roughness, m.metalness, m.emissive?.getHex(), m.map?.uuid].join();
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(inv.clone().multiply(o.matrixWorld));
      if (!groups.has(k)) groups.set(k, { m, geos: [], shadow: o.castShadow });
      groups.get(k).geos.push(g); old.push(o);
    }
    o.children.forEach(walk);
  })(root);
  old.forEach(o => { o.removeFromParent(); o.geometry.dispose(); });
  for (const { m, geos, shadow } of groups.values()) {
    const mesh = new THREE.Mesh(mergeGeometries(geos), m); mesh.castShadow = mesh.receiveShadow = shadow; root.add(mesh);
  }
}

/* ---------- antenna scene ---------- */
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
const scene = new THREE.Scene();
const SCREEN = 0x0b1d24; // matches --screen in styles.css
scene.background = new THREE.Color(SCREEN); scene.fog = new THREE.Fog(SCREEN, 12, 34);
const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 200);
camera.position.set(5.2, 4.3, 4.9);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 2.2, 0); controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.rotateSpeed = 0.6; controls.maxPolarAngle = Math.PI * 0.52; controls.autoRotateSpeed = 0.7;
controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE; // pinch zooms without dragging the model away
scene.add(new THREE.AmbientLight(0x889999, 1.4));
const key = new THREE.DirectionalLight(0xbfffe8, 1.8); key.position.set(6, 12, 4); scene.add(key);
const rim = new THREE.PointLight(0x39ff9a, 35, 30); rim.position.set(-6, 3, -6); scene.add(rim);

const matMetal = new THREE.MeshStandardMaterial({ color: 0xcfe0e2, metalness: 0.35, roughness: 0.35 });
const matDark  = new THREE.MeshStandardMaterial({ color: 0x5f8795, metalness: 0.2, roughness: 0.55 });
const matPlate = new THREE.MeshStandardMaterial({ color: 0x34667a, metalness: 0.3, roughness: 0.5 });
const matGlow  = new THREE.MeshStandardMaterial({ color: 0x39ff9a, emissive: 0x39ff9a, emissiveIntensity: 0.7 });
const matCyan  = new THREE.MeshStandardMaterial({ color: 0x3ee6ff, emissive: 0x3ee6ff, emissiveIntensity: 0.6 });
const matRed   = new THREE.MeshStandardMaterial({ color: 0xff5d5d, emissive: 0xff5d5d, emissiveIntensity: 0.6 });

const grid = new THREE.GridHelper(60, 60, 0x2a5a52, 0x143238);
grid.position.y = 0.01; grid.material.transparent = true; grid.material.opacity = 0.22; scene.add(grid);
const ground = new THREE.Mesh(new THREE.CircleGeometry(60, 48), new THREE.MeshStandardMaterial({ color: 0x08141a, roughness: 1 }));
ground.rotation.x = -Math.PI / 2; scene.add(ground);
const pedestal = new THREE.Group();
const column = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.42, 2.4, 20), matDark); column.position.y = 1.2; pedestal.add(column);
const base = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.3, 0.25, 28), matDark); base.position.y = 0.12; pedestal.add(base);
const feed = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.5), matGlow); feed.position.y = 2.55; pedestal.add(feed);
scene.add(pedestal);

const antGroup = new THREE.Group(); antGroup.position.y = 2.7; scene.add(antGroup);
// Every rod is an instance of one unit cylinder, so moving a slider allocates nothing.
const ROD = new THREE.CylinderGeometry(1, 1, 1, 12), rodPools = new Map(), rodDummy = new THREE.Object3D();
function rod(parent, x, y, z, len, r, axis = 'x', mat = matMetal) {
  let pool = rodPools.get(mat);
  if (!pool) {
    pool = new THREE.InstancedMesh(ROD, mat, 160); pool.count = 0; pool.frustumCulled = false;
    rodPools.set(mat, pool); parent.add(pool);
  }
  rodDummy.position.set(x, y, z); rodDummy.scale.set(r, len, r);
  rodDummy.rotation.set(axis === 'z' ? Math.PI / 2 : 0, 0, axis === 'x' ? Math.PI / 2 : 0);
  rodDummy.updateMatrix(); pool.setMatrixAt(pool.count++, rodDummy.matrix); pool.instanceMatrix.needsUpdate = true;
}
const labels = new Map();
function labelSprite(text, color = '#d9f6ef') {
  if (labels.has(text)) { const s = labels.get(text); s.scale.set(1.6, 0.3, 1); return s; }
  const c = document.createElement('canvas'); c.width = 256; c.height = 48;
  const g = c.getContext('2d'); g.fillStyle = 'rgba(5,9,12,.75)'; g.fillRect(0, 0, 256, 48);
  g.fillStyle = color; g.font = 'bold 22px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 26);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  s.scale.set(1.6, 0.3, 1); labels.set(text, s); return s;
}
const panel = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matPlate); antGroup.add(panel); // planar ground plane
function clearAntenna() { rodPools.forEach(p => { p.count = 0; }); labels.forEach(s => antGroup.remove(s)); panel.visible = false; }
const showLabels = () => $('showLabels').checked;

function buildAntenna(type) {
  clearAntenna(); antGroup.scale.setScalar(1); antGroup.position.set(0, 2.7, 0);
  const { n, spacing, rows, cols } = state.array;
  const gap = THREE.MathUtils.clamp(spacing * 1.6, 0.35, 2.2);
  if (type === 'yagi') {
    // END-FIRE: reflector (back, longest, passive, red) → driven (fed, glow) → directors (forward, +Z, shorter, passive, cyan)
    const directors = Math.max(1, n - 2);
    const zR = -1.7, zD = -0.7, z0 = 0.2;
    const zF = z0 + (directors - 1) * gap;
    rod(antGroup, 0, 0, (zR + zF) / 2, zF - zR + 0.5, 0.06, 'z'); // boom along Z
    rod(antGroup, 0, 0, zR, 2.0, 0.06, 'x', matRed);
    rod(antGroup, 0, 0, zD, 1.75, 0.06, 'x', matGlow);
    for (let i = 0; i < directors; i++) rod(antGroup, 0, 0, z0 + i * gap, Math.max(0.7, 1.55 - i * 0.16), 0.05, 'x', matCyan);
    if (showLabels()) {
      const mk = (txt, z, col, y = 0.6) => { const s = labelSprite(txt, col); s.position.set(0, y, z); antGroup.add(s); };
      mk('◀ REFLECTOR', zR, '#ff5d5d'); mk('DRIVEN', zD, '#39ff9a', 1.0); mk('DIRECTOR ▶', zF, '#3ee6ff');
    }
  } else if (type === 'linear') {
    const start = -(n - 1) * gap / 2;
    for (let i = 0; i < n; i++) {
      const z = start + i * gap;
      rod(antGroup, 0, 0, z, 1.7, 0.055, 'x', i === 0 ? matGlow : matMetal);
      if (showLabels() && (i === 0 || i === n - 1)) { const s = labelSprite('dipole ' + (i + 1)); s.position.set(0, 1.0, z); antGroup.add(s); }
    }
    if (n > 1) rod(antGroup, 0, 0, 0, (n - 1) * gap + gap, 0.04, 'z');
  } else { // planar: vertical dipoles in the Y-Z plane, so the panel faces ±X (broadside)
    const g = spacing * 1.6, H = (rows - 1) * g, Wz = (cols - 1) * g; // 1 λ = 1.6 units
    const len = Math.min(0.75, g * 0.86); // half-wave dipoles, kept clear of their neighbours
    for (let r = 0; r < rows; r++) for (let cI = 0; cI < cols; cI++) {
      const y = r * g - H / 2, z = cI * g - Wz / 2;
      rod(antGroup, 0, y, z, len, 0.05, 'y');
      rod(antGroup, 0, y, z, 0.09, 0.075, 'y', matGlow); // every element is fed
      rod(antGroup, -0.2, y, z, 0.4, 0.022, 'x'); // feed post through the ground plane
    }
    // Ground plane λ/4 (0.4 units) behind the dipoles, so the panel fires along +X only.
    const gh = H + len + 0.4, gw = Wz + 0.8;
    panel.visible = true; panel.scale.set(0.05, gh, gw); panel.position.x = -0.425;
    rod(antGroup, -0.52, -0.3, 0, gh + 0.5, 0.08, 'y', matDark);
    const fit = Math.min(1, 3.2 / Math.max(gh, gw)); // keep big panels in view
    antGroup.scale.setScalar(fit); antGroup.position.set(0.45 * fit, 2.75 + gh / 2 * fit, 0);
    if (showLabels()) { const s = labelSprite(rows + ' × ' + cols + ' = ' + rows * cols + ' elements'); s.scale.multiplyScalar(1 / fit); s.position.set(0, gh / 2 + 0.2 / fit, 0); antGroup.add(s); }
  }
}
buildAntenna('yagi');

/* ---------- radiation pattern ----------
   theta_z: angle from +Z (boom / array axis). phi: azimuth in X-Y plane from +X.
   Yagi/linear: dipoles along X ⇒ element factor = sqrt(1 − ux²).
   Planar: dipoles along Y in the Y-Z plane ⇒ sqrt(1 − uy²), full strength at broadside (+X). An ideal ground plane λ/4 behind adds an image of each
   dipole ⇒ × sin(π/2 · ux) in front of the panel and nothing behind it. */
const D2R = Math.PI / 180;
function arrayFactor(N, psi) {
  if (N <= 1) return 1;
  const s = Math.sin(psi / 2); if (Math.abs(s) < 1e-6) return 1; // limit ψ→0: sin(Nψ/2)/sin(ψ/2) → N
  return Math.abs(Math.sin(N * psi / 2) / s) / N;
}
let excitation = null; // refreshed by patternStats
function yagiExcitation() {
  // Positions in λ. End-fire toward +Z needs director phase stepping by −360°·spacing
  // per element so all contributions arrive in phase at θ=0°; reflector (back,
  // strongest, ~180° phase) cancels radiation behind the array → high front-to-back.
  const { n, spacing } = state.array, dirs = Math.max(1, n - 2), ex = [{ z: -1.05 * spacing, a: 1.2, p: Math.PI }];
  ex.push({ z: 0, a: 1, p: 0 });
  for (let i = 1; i <= dirs; i++) ex.push({ z: i * spacing, a: Math.max(0.35, 0.95 - 0.06 * i), p: -360 * spacing * i * D2R });
  return ex;
}
/* The pattern splits into a part that depends only on uz (the array axis) and a part for
   ux, uy, which lets whole rings of directions share one array sum. */
function axialFactor(uz) {
  const { n, spacing, beam, elev, cols } = state.array, kd = 2 * Math.PI * spacing;
  if (state.ant === 'yagi') {
    let re = 0, im = 0;
    for (const e of excitation) { const a = kd * e.z / spacing * uz + e.p; re += e.a * Math.cos(a); im += e.a * Math.sin(a); }
    return Math.hypot(re, im);
  }
  if (state.ant === 'linear') return arrayFactor(n, kd * (uz - Math.sin(beam * D2R)));
  // Planar: phase the columns (Z) and rows (Y) for a beam at azimuth `beam`, elevation `elev`.
  return arrayFactor(cols, kd * (uz - Math.sin(beam * D2R) * Math.cos(elev * D2R)));
}
function crossFactor(ux, uy) {
  if (state.ant !== 'planar') return Math.sqrt(Math.max(0, 1 - ux * ux));
  if (ux <= 1e-12) return 0; // shadowed by the ground plane
  const afY = arrayFactor(state.array.rows, 2 * Math.PI * state.array.spacing * (uy - Math.sin(state.array.elev * D2R)));
  return Math.sqrt(Math.max(0, 1 - uy * uy)) * Math.sin(Math.PI / 2 * ux) * afY;
}
function pattern3D(thetaDeg, phiDeg) {
  const th = thetaDeg * D2R, ph = phiDeg * D2R;
  return axialFactor(Math.cos(th)) * crossFactor(Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph));
}
/* Full sphere, 1.25° along the array axis (where lobes are narrow) by 3° around it: used for the gain integral and for the 3D lobe. */
const NT = 145, NP = 121, DT = 1.25 * D2R, DP = 3 * D2R, sphereDirs = new Float32Array(NT * NP * 3), sphereAmp = new Float32Array(NT * NP);
for (let i = 0, k = 0; i < NT; i++) for (let j = 0; j < NP; j++, k += 3) {
  const th = i * DT, ph = j * DP;
  sphereDirs[k] = Math.sin(th) * Math.cos(ph); sphereDirs[k + 1] = Math.sin(th) * Math.sin(ph); sphereDirs[k + 2] = Math.cos(th);
}
function samplePattern() {
  let peak = 0, sum = 0;
  for (let i = 0, q = 0; i < NT; i++) {
    const ax = axialFactor(sphereDirs[q * 3 + 2]), w = Math.sin(i * DT) * DT * DP;
    for (let j = 0; j < NP; j++, q++) {
      const a = sphereAmp[q] = ax * crossFactor(sphereDirs[q * 3], sphereDirs[q * 3 + 1]);
      if (a > peak) peak = a; if (j < NP - 1) sum += a * a * w;
    }
  }
  return { peak, sum };
}
/* The slice shown in the round graph, as directions in the antenna's own axes.
   `a` = degrees clockwise from the commanded beam.
   Yagi and planar: seen from above. Linear: seen from the side, since it steers up and over. */
function cutDir(a) {
  const { beam, elev } = state.array;
  if (state.ant === 'yagi') return [-Math.sin(a * D2R), 0, Math.cos(a * D2R)]; // the boom itself turns to `beam`
  const s = (a + beam) * D2R, el = elev * D2R;
  if (state.ant === 'linear') return [0, Math.cos(s), Math.sin(s)];
  return [Math.cos(s) * Math.cos(el), Math.sin(el), Math.sin(s) * Math.cos(el)];
}
function cutAmp(a) { const [x, y, z] = cutDir(a); return axialFactor(z) * crossFactor(x, y); }
function patternStats() {
  excitation = state.ant === 'yagi' ? yagiExcitation() : null;
  const step = 0.5, N = Math.round(360 / step), vals = [];
  for (let i = 0; i < N; i++) vals.push(cutAmp(-180 + i * step));
  // Peak nearest the intended beam (deviation 0): a linear array also radiates a
  // mirror lobe symmetric about its axis, so a global argmax can centre on that.
  let peakVal = -1; for (let i = Math.round(90 / step); i <= Math.round(270 / step); i++) peakVal = Math.max(peakVal, vals[i]);
  const mid = Math.round(180 / step); let peakIdx = -1;
  for (let i = Math.round(90 / step); i <= Math.round(270 / step); i++)
    if (vals[i] >= peakVal * (1 - 1e-9) && (peakIdx < 0 || Math.abs(i - mid) < Math.abs(peakIdx - mid))) peakIdx = i;
  const peak = vals[peakIdx], peakAng = -180 + peakIdx * step;
  // Re-centre on the peak: dev[C + k] = cut at k·step from the peak. The cut is
  // periodic, so this keeps a symmetric array's duplicate ±180° peak from
  // clamping the HPBW/null walks at an array edge. dev[0] (dev −180°) is the back lobe.
  const C = N / 2, dev = [];
  for (let k = -C; k < N - C; k++) dev[C + k] = vals[((peakIdx + k) % N + N) % N];
  const half = peak * Math.SQRT1_2; // −3 dB power level (amplitude × 1/√2)
  let lo = C, hi = C;
  while (lo > 0 && dev[lo] > half) lo--; while (hi < N - 1 && dev[hi] > half) hi++;
  const cross = (o, i) => (dev[i] - half) / (dev[i] - dev[o]); // interpolate the −3 dB crossing
  const hpbw = (hi - lo - (dev[hi] < half ? 1 - cross(hi, hi - 1) : 0) - (dev[lo] < half ? 1 - cross(lo, lo + 1) : 0)) * step;
  const back = dev[0];
  const ftbDb = back > 1e-6 ? 20 * Math.log10(peak / back) : 60;
  // first nulls on either side of the peak
  let nullLo = null, nullHi = null;
  for (let i = C; i > 0; i--) if (dev[i] < peak * 0.02) { nullLo = i; break; }
  for (let i = C; i < N - 1; i++) if (dev[i] < peak * 0.02) { nullHi = i; break; }
  // Sidelobes: beyond the first null, in the half-space the beam points into. A linear
  // array repeats its main lobe behind itself; that mirror is not a sidelobe.
  const front = d => state.ant === 'yagi' ? Math.abs(d) <= 90 : Math.cos((d + peakAng + state.array.beam) * D2R) >= 0;
  let sll = 0; dev.forEach((v, i) => {
    if (front((i - C) * step) && ((nullLo !== null && i < nullLo) || (nullHi !== null && i > nullHi))) sll = Math.max(sll, v);
  });
  // gain: directivity by integrating the 3D pattern over the sphere
  const full = samplePattern(), peak3 = Math.max(full.peak, peak);
  const gainDb = 10 * Math.log10(4 * Math.PI * peak3 * peak3 / full.sum);
  return { vals, peakAng, peak3, hpbw, ftbDb: state.ant === 'planar' ? Infinity : Math.min(60, ftbDb), sllDb: sll > peak * 0.001 ? 20 * Math.log10(sll / peak) : -Infinity, gainDb };
}
/* Free-space range along the beam (Friis): how far away a 0 dBi receiver still gets -80 dBm. */
const RX_DBM = -80; let peakGainDb = 0;
function updateRange() {
  const txDbm = 10 * Math.log10(state.power * 1000), km = lambda() / (4 * Math.PI) * 10 ** ((txDbm + peakGainDb - RX_DBM) / 20) / 1000;
  $('statRange').textContent = km >= 100 ? Math.round(km).toLocaleString('en-US') : km.toFixed(1);
}
function drawPattern() {
  const c = $('patternCanvas'), ctx = c.getContext('2d'), W = 320, H = 320, cx = W / 2, cy = H / 2, R = W / 2 - 18;
  const st = patternStats(); ctx.setTransform(c.width / W, 0, 0, c.height / H, 0, 0); ctx.lineWidth = 1;
  ctx.fillStyle = '#0b1d24'; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(57,255,154,.18)';
  for (const f of [0.25, 0.5, 0.75, 1]) { ctx.beginPath(); ctx.arc(cx, cy, R * f, 0, Math.PI * 2); ctx.stroke(); }
  for (let a = 0; a < 12; a++) { const r = a * Math.PI / 6; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(r) * R, cy + Math.sin(r) * R); ctx.stroke(); }
  ctx.fillStyle = '#c3d6da'; ctx.font = '500 14px Barlow, sans-serif';
  const beam = state.array.beam, zero = state.ant === 'linear' ? -90 : 0; // 0° points right, or up for the linear array
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const d of [0, 90, 180, 270]) { const r = (d + zero + 9) * D2R; ctx.fillText(d + '°', cx + Math.cos(r) * (R - 16), cy + Math.sin(r) * (R - 12)); }
  ctx.beginPath();
  for (let i = 0; i < st.vals.length; i++) { // vals: -180° to 180° from the beam, in half degrees
    const rad = (i / 2 - 180 + beam + zero) * D2R, r = Math.min(1, st.vals[i] / st.peak3) * R;
    i ? ctx.lineTo(cx + Math.cos(rad) * r, cy + Math.sin(rad) * r) : ctx.moveTo(cx + Math.cos(rad) * r, cy + Math.sin(rad) * r);
  }
  ctx.closePath(); ctx.fillStyle = 'rgba(57,255,154,.14)'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.75; ctx.stroke();
  ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(cx + Math.cos((beam + zero) * D2R) * R, cy + Math.sin((beam + zero) * D2R) * R, 4, 0, Math.PI * 2); ctx.fill();
  peakGainDb = st.gainDb; updateRange();
  $('statGain').textContent = '+' + st.gainDb.toFixed(1) + ' dBi';
  $('statHpbw').textContent = st.hpbw.toFixed(1) + '°';
  $('statFtb').textContent = isFinite(st.ftbDb) ? st.ftbDb.toFixed(1) + ' dB' : '∞ (ideal)';
  $('statSll').textContent = isFinite(st.sllDb) ? (Math.min(0, st.sllDb).toFixed(1) + ' dB').replace('-0.0', '0.0') : '— (none)';
  updateLobe(st);
  const a = state.array;
  $('patternMeta').textContent = state.ant === 'yagi'
    ? `Yagi-Uda · ${a.n} elements (1 reflector + 1 driven + ${a.n - 2} directors) · ${a.spacing.toFixed(2)} λ · end-fire, pointing ${a.beam}° · seen from above`
    : state.ant === 'linear' ? `Linear · ${a.n} elements · ${a.spacing.toFixed(2)} λ · steer ${a.beam}° · seen from the side`
    : `Planar · ${a.rows} × ${a.cols} = ${a.rows * a.cols} elements · ${a.spacing.toFixed(2)} λ · az ${a.beam}° / el ${a.elev}° · seen from above`;
}

/* ---------- 3D radiation pattern, drawn on the array ----------
   Same data as the polar plot: distance from the array = relative field strength. */
const lobePivot = new THREE.Group(), lobeGeo = new THREE.BufferGeometry(); scene.add(lobePivot);
{
  const idx = [];
  for (let i = 0; i < NT - 1; i++) for (let j = 0; j < NP - 1; j++) { const a = i * NP + j, b = a + NP; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  lobeGeo.setIndex(idx);
  for (const k of ['position', 'color', 'normal']) lobeGeo.setAttribute(k, new THREE.BufferAttribute(new Float32Array(NT * NP * 3), 3).setUsage(THREE.DynamicDrawUsage));
}
const lobe = new THREE.Mesh(lobeGeo, new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
lobe.frustumCulled = false; lobePivot.add(lobe);
const sliceGeo = new THREE.BufferGeometry(); sliceGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(720 * 3), 3));
const slice = new THREE.LineLoop(sliceGeo, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
slice.frustumCulled = false; lobe.add(slice);
const RAMP = ['#2a8fb0', '#39ff9a', '#ffd166', '#ff6a3d'].map(c => new THREE.Color(c));
const LOBE_SIZE = { yagi: 4, linear: 2.5, planar: 3.6 };
function gridNormals(p, attr) { // cross product of the neighbours along each grid direction
  const n = attr.array;
  for (let i = 0, k = 0; i < NT; i++) for (let j = 0; j < NP; j++, k += 3) {
    const a = (Math.min(NT - 1, i + 1) * NP + j) * 3, b = (Math.max(0, i - 1) * NP + j) * 3;
    const c = (i * NP + (j + 1 < NP ? j + 1 : 1)) * 3, d = (i * NP + (j > 0 ? j - 1 : NP - 2)) * 3;
    const ux = p[a] - p[b], uy = p[a + 1] - p[b + 1], uz = p[a + 2] - p[b + 2], vx = p[c] - p[d], vy = p[c + 1] - p[d + 1], vz = p[c + 2] - p[d + 2];
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx; const l = Math.sqrt(x * x + y * y + z * z);
    if (l > 1e-9) { x /= l; y /= l; z /= l; } else { x = sphereDirs[k]; y = sphereDirs[k + 1]; z = sphereDirs[k + 2]; } // poles and nulls
    n[k] = x; n[k + 1] = y; n[k + 2] = z;
  }
  attr.needsUpdate = true;
}
function updateLobe({ vals, peak3: peak }) {
  lobe.visible = $('showLobe').checked; if (!lobe.visible) return;
  const pos = lobeGeo.attributes.position, col = lobeGeo.attributes.color, R = LOBE_SIZE[state.ant];
  for (let q = 0, k = 0; q < sphereAmp.length; q++, k += 3) {
    const a = Math.min(1, sphereAmp[q] / peak), t = a * 2.999, s = t | 0, f = t - s, c0 = RAMP[s], c1 = RAMP[s + 1];
    pos.array[k] = sphereDirs[k] * a * R; pos.array[k + 1] = sphereDirs[k + 1] * a * R; pos.array[k + 2] = sphereDirs[k + 2] * a * R;
    col.array[k] = c0.r + (c1.r - c0.r) * f; col.array[k + 1] = c0.g + (c1.g - c0.g) * f; col.array[k + 2] = c0.b + (c1.b - c0.b) * f;
  }
  pos.needsUpdate = col.needsUpdate = true; gridNormals(pos.array, lobeGeo.attributes.normal);
  vals.forEach((v, i) => { const [x, y, z] = cutDir(i / 2 - 180), r = Math.min(1, v / peak) * R; sliceGeo.attributes.position.setXYZ(i, x * r, y * r, z * r); });
  sliceGeo.attributes.position.needsUpdate = true;
  lobePivot.position.copy(antGroup.position); lobe.position.z = state.ant === 'yagi' ? -0.7 : 0; // from the driven element
}
// Slider events can outrun the screen: recompute at most once per frame.
let queued = false, rebuild = false;
function refresh(build) {
  rebuild = rebuild || build; if (queued) return; queued = true;
  requestAnimationFrame(() => { queued = false; if (rebuild) buildAntenna(state.ant); rebuild = false; drawPattern(); antView.dirty = true; });
}

/* ---------- UI ---------- */
function sync() {
  const f = state.freqMHz >= 1000 ? (state.freqMHz / 1000).toFixed(2) + ' GHz' : state.freqMHz + ' MHz';
  $('outFreq').textContent = f; $('statFreq').textContent = state.freqMHz >= 1000 ? (state.freqMHz / 1000).toFixed(2) : state.freqMHz;
  $('statFreq').nextElementSibling.textContent = state.freqMHz >= 1000 ? 'GHz' : 'MHz';
  $('statLambda').textContent = lambda() >= 1 ? lambda().toFixed(2) : (lambda() * 100).toFixed(1);
  $('statLambda').nextElementSibling.textContent = lambda() >= 1 ? 'm λ' : 'cm λ';
  $('outPower').textContent = state.power.toFixed(1) + ' W'; $('statPower').textContent = state.power.toFixed(1);
  updateRange();
}
function syncArrayUI() {
  const a = state.array;
  $('elements').value = a.n; $('outElements').textContent = a.n;
  $('spacing').value = a.spacing; $('outSpacing').textContent = a.spacing.toFixed(2) + ' λ';
  $('beam').value = a.beam; $('outBeam').textContent = a.beam + '°';
  $('rows').value = a.rows; $('outRows').textContent = a.rows;
  $('cols').value = a.cols; $('outCols').textContent = a.cols;
  $('elev').value = a.elev; $('outElev').textContent = a.elev + '°';
  const planar = state.ant === 'planar';
  $('planarControls').hidden = !planar;
  $('lblElements').hidden = planar; // planar size comes from rows × columns
  const el = $('elements');
  if (state.ant === 'yagi') { el.min = 3; el.max = 10; $('lblElements').firstChild.textContent = 'Total elements '; $('elementsScale').innerHTML = '<i>3 · 1 director</i><i>10 · 8 directors</i>'; $('lblBeam').firstChild.textContent = 'Boom pointing angle '; $('beamScale').innerHTML = '<i>-75°</i><i>forward (+Z)</i><i>+75°</i>'; }
  else { el.min = 1; el.max = 12; $('lblElements').firstChild.textContent = 'Elements '; $('elementsScale').innerHTML = '<i>1 · single</i><i>12</i>'; $('lblBeam').firstChild.textContent = 'Beam angle (steer) '; $('beamScale').innerHTML = '<i>-75°</i><i>broadside</i><i>+75°</i>'; }
  $('antLegend').innerHTML = state.ant === 'yagi'
    ? 'Yagi-Uda · end-fire. Back element = <b style="color:var(--red)">Reflector</b> (longest, passive) · <b style="color:var(--grn)">Driven</b> (fed) · <b style="color:var(--cyan)">Directors</b> (shorter, passive, forward). It cannot steer by phase — rotate the boom.'
    : state.ant === 'linear' ? 'Linear array · dipoles on a boom, steered by phase. More elements / wider spacing = narrower beam, higher gain, until grating lobes appear.'
    : 'Planar array · rows × columns of vertical dipoles, steered in azimuth and elevation by phase. The ground plane λ/4 behind them reflects the back lobe forward: one beam, about 3 dB more gain. It is modeled as infinite, so nothing leaks behind; a real panel leaks a little.';
}
const paintRange = r => r.style.setProperty('--fill', ((+r.value - +r.min) / (+r.max - +r.min) * 100) + '%');
const paintRanges = () => document.querySelectorAll('input[type=range]').forEach(paintRange);
document.addEventListener('input', e => { if (e.target.type === 'range') paintRange(e.target); });
document.addEventListener('click', paintRanges); // presets and auto setup move sliders from code
$('freq').addEventListener('input', e => { state.freqMHz = +e.target.value; sync(); });
$('power').addEventListener('input', e => { state.power = +e.target.value; sync(); });
$('showGrid').addEventListener('change', e => { grid.visible = e.target.checked; antView.dirty = true; });
$('btnRotate').addEventListener('click', e => { state.autoOrbit = !state.autoOrbit; controls.autoRotate = state.autoOrbit; e.target.textContent = state.autoOrbit ? 'Stop orbit' : 'Slow orbit'; });
function resetView() { // the planar panel stands taller, so frame it from further back
  if (state.ant === 'planar') { camera.position.set(6.2, 5.4, 8.2); controls.target.set(1.2, 2.9, 0); }
  else if (state.ant === 'yagi') { camera.position.set(-6.6, 5.6, 6.2); controls.target.set(0, 2.2, 0.9); }
  else { camera.position.set(-7.6, 4.2, 4.2); controls.target.set(0, 2.5, 0); }
}
$('btnResetView').addEventListener('click', resetView);
const PRESETS = { yagi: { n: 6, spacing: 0.4, beam: 0 }, linear: { n: 6, spacing: 0.5, beam: 0 }, planar: { rows: 3, cols: 4, spacing: 0.5, beam: 0, elev: 0 } };
function setActive(sel, btn) { document.querySelectorAll(sel).forEach(x => x.classList.remove('active')); btn.classList.add('active'); }
document.querySelectorAll('.antenna-pick button').forEach(b => b.addEventListener('click', () => {
  setActive('.antenna-pick button', b); state.ant = b.dataset.ant;
  document.querySelectorAll('[data-intro]').forEach(p => p.classList.toggle('active', p.dataset.intro === state.ant));
  Object.assign(state.array, PRESETS[state.ant]); syncArrayUI(); refresh(true); resetView();
}));
$('elements').addEventListener('input', e => { state.array.n = +e.target.value; syncArrayUI(); refresh(true); });
$('spacing').addEventListener('input', e => { state.array.spacing = +e.target.value; syncArrayUI(); refresh(true); });
$('beam').addEventListener('input', e => { state.array.beam = +e.target.value; syncArrayUI(); refresh(false); });
$('rows').addEventListener('input', e => { state.array.rows = +e.target.value; syncArrayUI(); refresh(true); });
$('cols').addEventListener('input', e => { state.array.cols = +e.target.value; syncArrayUI(); refresh(true); });
$('elev').addEventListener('input', e => { state.array.elev = +e.target.value; syncArrayUI(); refresh(false); });
$('showLabels').addEventListener('change', () => refresh(true));
$('showLobe').addEventListener('change', () => refresh(false));
sync(); syncArrayUI(); paintRanges();

drawPattern(); resetView();
document.fonts.ready.then(() => { drawPattern(); antView.dirty = true; });

// The antenna scene is still unless something moves, so it only redraws on change.
let antLast = 0;
const antView = makeView(canvas, renderer, camera, (now, v) => {
  const dt = Math.min((now - antLast) / 1000, 0.05); antLast = now;
  // Yagi: rotate the whole boom to its pointing angle (end-fire, no phase steering).
  const turn = (state.ant === 'yagi' ? -state.array.beam * D2R : 0) - antGroup.rotation.y, turning = Math.abs(turn) > 1e-3;
  if (turning) antGroup.rotation.y += turn * Math.min(1, dt * 4);
  const moved = controls.update();
  if (!(moved || turning || v.dirty)) return false;
  lobePivot.rotation.y = antGroup.rotation.y;
  v.dirty = false; renderer.render(scene, camera); return true;
});

/* ================= 02 — OSCILLOSCOPE PROBING A CIRCUIT BOARD =================
   The 3D bench is a still: it is drawn once, then again only when its size or a knob changes.
   The live screen is a small 2D canvas laid over the scope's glass, so running it is cheap. */
scene3D('scope3d', async () => {
  const cv = $('scope3d'), live = $('scopeScreen'), zoom = $('scopeZoom'), zctx = zoom.getContext('2d');
  await Promise.race([Promise.all(['600', '700'].map(w => document.fonts.load(w + ' 20px "Barlow Semi Condensed"'))).catch(() => {}), new Promise(r => setTimeout(r, 1500))]); // panel lettering is painted to canvas
  const r3 = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
  r3.shadowMap.enabled = true; r3.shadowMap.type = THREE.PCFSoftShadowMap;
  const sc3 = new THREE.Scene(); sc3.background = new THREE.Color(SCREEN);
  const cam3 = new THREE.PerspectiveCamera(45, 1, 0.1, 100); cam3.position.set(0.25, 3.15, 7.3);
  cam3.lookAt(-0.34, 1.33, 0.1); // fixed view: this scene does not orbit
  sc3.add(new THREE.AmbientLight(0xffffff, 1.35));
  const sun = new THREE.DirectionalLight(0xfff4e2, 2.1); sun.position.set(3.5, 7, 5); sc3.add(sun);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 5, bottom: -5, near: 1, far: 18 });

  const mat = color => new THREE.MeshLambertMaterial({ color });
  const glowing = color => new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.5 });
  const add = (parent, geo, material, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, material); m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
    m.castShadow = m.receiveShadow = true; parent.add(m); return m;
  };
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d), cyl = (r1, r2, h, n = 24) => new THREE.CylinderGeometry(r1, r2, h, n);
  const round = (w, h, d, r) => new RoundedBoxGeometry(w, h, d, 4, r);
  const HALF = Math.PI / 2, V = (...p) => new THREE.Vector3(...p);
  const decal = (w, h, res, draw) => { // flat canvas-textured panel
    const c = document.createElement('canvas'); c.width = w * res; c.height = h * res; draw(c.getContext('2d'), v => v * res);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return new THREE.MeshLambertMaterial({ map: t });
  };
  const blue = mat(0x4d93aa), cream = mat(0xe7eae7), dark = mat(0x1a2226), rubber = mat(0x12181b), steel = mat(0xc9d0d2), gold = mat(0xe0b558), green = mat(0x2fd985), orange = mat(0xff6a3d);

  const TOP = 0.36; // table surface
  add(sc3, round(9.4, 0.28, 5.8, 0.06), mat(0x8a6543), 0, TOP - 0.14, 0);
  for (const x of [-4.2, 4.2]) add(sc3, box(0.32, 1.6, 0.32), dark, x, -0.7, 2.4);
  add(sc3, round(1.95, 0.03, 1.5, 0.014), mat(0x235f75), 1.72, TOP + 0.015, 1.45); // mat under the board

  /* scope: a rounded box, a big screen, three knobs and one socket */
  const body = new THREE.Group(); body.position.set(-1.5, TOP + 0.16, -0.5); body.rotation.set(-0.07, 0.14, 0); sc3.add(body);
  const PW = 4.92, PH = 2.4, px = x => x - PW / 2, py = y => y + 0.1, ZF = 0.8; // panel units, from its lower-left corner
  add(body, round(5.34, 2.82, 1.6, 0.3), blue, 0, 1.3, 0);
  add(body, round(PW, PH, 0.14, 0.065), cream, 0, 1.3, ZF - 0.03);
  for (const x of [-1.9, 1.9]) for (const z of [-0.45, 0.45]) add(body, cyl(0.17, 0.13, 0.16), rubber, x, -0.1, z);
  const handle = new THREE.CatmullRomCurve3([V(-1.1, 2.62, 0), V(-1.02, 2.98, 0), V(-0.7, 3.06, 0), V(0.7, 3.06, 0), V(1.02, 2.98, 0), V(1.1, 2.62, 0)], false, 'centripetal');
  add(body, new THREE.TubeGeometry(handle, 48, 0.075, 12), mat(0x2b434d), 0, 0, 0);
  const KX = 4.2, KNOBS = { v: [KX, 1.98, 0.23], h: [KX, 1.34, 0.23], t: [KX, 0.79, 0.16] }, JACK = [KX + 0.12, 0.27];
  add(body, new THREE.PlaneGeometry(4.7, 2.2), decal(4.7, 2.2, 380, (g, u) => {
    g.fillStyle = '#e7eae7'; g.fillRect(0, 0, u(4.7), u(2.2)); g.textAlign = 'center'; g.textBaseline = 'middle';
    const t = (s, x, y, size) => { g.fillStyle = '#10242c'; g.font = `600 ${u(size)}px "Barlow Semi Condensed", Arial, sans-serif`; g.fillText(s, u(x - 0.11), u(2.3 - y)); };
    t('Vertical', KX, 1.66, 0.11); t('Horizontal', KX, 1.02, 0.11); t('Trigger', KX, 0.545, 0.11); t('CH 1', KX - 0.24, 0.27, 0.12);
  }), 0, 1.3, ZF + 0.042);
  const GW = 3.06, GH = 2.04, GX = 1.8, GY = 1.2; // glass
  add(body, round(GW + 0.16, GH + 0.14, 0.1, 0.045), dark, px(GX), py(GY), ZF + 0.03);
  const makeKnob = ([x, y, r], m) => {
    const k = new THREE.Group(); k.position.set(px(x), py(y), ZF + 0.04); body.add(k);
    add(k, cyl(r * 0.86, r, 0.2, 32), m, 0, 0, 0.1, HALF);
    const tick = new THREE.Mesh(box(0.035, r * 0.6, 0.012), new THREE.MeshBasicMaterial({ color: 0xffffff })); tick.position.set(0, r * 0.45, 0.203); k.add(tick); return k;
  };
  const kV = makeKnob(KNOBS.v, mat(0x1f9d60)), kH = makeKnob(KNOBS.h, mat(0x2b434d)), kTrig = makeKnob(KNOBS.t, orange);
  add(body, cyl(0.1, 0.1, 0.2), steel, px(JACK[0]), py(JACK[1]), ZF + 0.12, HALF);

  /* circuit board: one chip, a few parts, and the output test point */
  const pcb = new THREE.Group(); pcb.scale.setScalar(0.48); pcb.position.set(1.75, TOP + 0.11, 1.45); pcb.rotation.y = -0.1; sc3.add(pcb);
  const BW = 2.8, BD = 1.9, S = 0.035, at = (x, z) => [x - BW / 2, z - BD / 2], TP = at(0.38, 1.1), GND = at(0.38, 1.55); // S: top surface
  add(pcb, box(BW, 0.06, BD), mat(0x14603f), 0, 0, 0);
  add(pcb, new THREE.PlaneGeometry(BW, BD), decal(BW, BD, 300, (g, u) => {
    g.fillStyle = '#17704a'; g.fillRect(0, 0, u(BW), u(BD)); g.lineCap = g.lineJoin = 'round';
    const tr = (pts, w, c) => { g.strokeStyle = c; g.lineWidth = u(w); g.beginPath(); pts.forEach(([x, z], i) => i ? g.lineTo(u(x), u(z)) : g.moveTo(u(x), u(z))); g.stroke(); };
    for (let i = 0; i < 4; i++) { tr([[1.7, 0.75 + i * 0.13], [2.1, 0.75 + i * 0.13], [2.3, 0.55 + i * 0.22], [2.6, 0.55 + i * 0.22]], 0.035, '#3a9a6c'); tr([[1.2 + i * 0.13, 1.2], [1.2 + i * 0.13, 1.4 + i * 0.06], [1.6 + i * 0.2, 1.7]], 0.035, '#3a9a6c'); }
    tr([[1.1, 0.95], [0.7, 0.95], [0.38, 1.1]], 0.055, '#ffd166'); // signal path to the test point
    for (const [x, z] of [[0.14, 0.14], [2.66, 0.14], [0.14, 1.76], [2.66, 1.76]]) { g.fillStyle = '#e0b558'; g.beginPath(); g.arc(u(x), u(z), u(0.09), 0, 7); g.fill(); }
    g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.font = `600 ${u(0.16)}px "Barlow Semi Condensed", Arial, sans-serif`; g.fillText('OUT', u(0.52), u(1.18)); g.fillText('GND', u(0.52), u(1.56));
  }), 0, 0.031, 0, -HALF);
  const on = (x, z, geo, m, h) => { const [X, Z] = at(x, z); return add(pcb, geo, m, X, S + h, Z); };
  for (const [x, z] of [[0.14, 0.14], [2.66, 0.14], [0.14, 1.76], [2.66, 1.76]]) on(x, z, cyl(0.06, 0.06, 0.16, 8), gold, -0.12);
  on(1.4, 0.95, round(0.6, 0.12, 0.5, 0.02), dark, 0.06); // chip
  for (const x of [0.95, 1.95, 2.25]) { on(x, 0.3, cyl(0.12, 0.12, 0.3), mat(0x24384a), 0.15); on(x, 0.3, cyl(0.1, 0.1, 0.01), steel, 0.302); }
  on(2.6, 0.88, box(0.14, 0.2, 0.9), dark, 0.1); on(1.95, 1.35, round(0.3, 0.12, 0.14, 0.05), steel, 0.06);
  on(0.42, 0.22, round(0.36, 0.15, 0.36, 0.03), steel, 0.075); on(0.75, 0.2, round(0.1, 0.07, 0.1, 0.02), glowing(0xff6a3d), 0.035); // USB power and its light
  for (const [p, m] of [[TP, orange], [GND, dark]]) add(pcb, cyl(0.055, 0.07, 0.16), m, p[0], S + 0.08, p[1]);

  /* probe on OUT, clip on GND, cable to CH 1 */
  sc3.updateMatrixWorld(true);
  const world = (o, x, y, z) => o.localToWorld(V(x, y, z)), along = (p, d, s) => p.clone().addScaledVector(d, s), lie = TOP + 0.04;
  const wire = (pts, r, m) => add(sc3, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'centripetal'), 80, r, 10), m, 0, 0, 0);
  const tip = world(pcb, TP[0], S + 0.16, TP[1]), dir = V(-0.5, 0.78, 0.38).normalize();
  const probe = new THREE.Group(); probe.position.copy(tip); probe.quaternion.setFromUnitVectors(V(0, 1, 0), dir); probe.scale.setScalar(0.72); sc3.add(probe);
  add(probe, cyl(0.07, 0.015, 0.32), steel, 0, 0.16, 0); add(probe, cyl(0.085, 0.085, 0.6), mat(0x46545a), 0, 0.6, 0); add(probe, cyl(0.1, 0.1, 0.09), green, 0, 0.92, 0);
  const jack = world(body, px(JACK[0]), py(JACK[1]), ZF + 0.22), out = V(0, 0, 1).applyQuaternion(body.quaternion);
  const plug = new THREE.Group(); plug.position.copy(jack); plug.quaternion.setFromUnitVectors(V(0, 1, 0), out); sc3.add(plug);
  add(plug, cyl(0.12, 0.12, 0.16), green, 0, 0.04, 0);
  wire([along(tip, dir, 0.68), along(tip, dir, 0.9), V(0.45, 0.95, 2.3), V(0.05, lie, 2.3), V(-0.25, lie, 1.9), V(-0.05, lie, 1.35), along(jack, out, 0.4), along(jack, out, 0.1)], 0.036, rubber);
  const gnd = world(pcb, GND[0], S + 0.16, GND[1]);
  wire([along(tip, dir, 0.3), along(tip, dir, 0.34).add(V(0.02, -0.04, 0.14)), V(gnd.x - 0.12, gnd.y + 0.16, gnd.z + 0.12), gnd], 0.015, rubber);
  const usb = world(pcb, ...[at(0.42, 0)[0], S + 0.075, at(0, 0)[1]]);
  wire([usb, usb.clone().add(V(0, 0, -0.25)), V(1.75, lie, -0.3), V(2.3, lie, -1.6), V(2.6, lie, -2.86), V(2.65, -0.3, -2.98)], 0.03, rubber);
  mergeStatic(sc3, [kV, kH, kTrig]);

  /* ---- live screen ---- */
  const W = 720, H = 480, sctx = live.getContext('2d'), TAU2 = Math.PI * 2;
  let big = false; // phones: a copy of the screen sits under the scene, with larger lettering
  function placeScreen() { // pin the flat canvas to the four corners of the glass
    const w = cv.clientWidth, h = cv.clientHeight;
    const [a, b, c, d] = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => {
      const p = world(body, px(GX) + sx * GW / 2, py(GY) + sy * GH / 2, ZF + 0.082).project(cam3); return [(p.x + 1) / 2 * w, (1 - p.y) / 2 * h];
    });
    const dx1 = b[0] - c[0], dx2 = d[0] - c[0], sx = a[0] - b[0] + c[0] - d[0], dy1 = b[1] - c[1], dy2 = d[1] - c[1], sy = a[1] - b[1] + c[1] - d[1];
    const det = dx1 * dy2 - dx2 * dy1, g = (sx * dy2 - dx2 * sy) / det, k = (dx1 * sy - sx * dy1) / det;
    live.style.transform = `matrix3d(${[(b[0] - a[0] + g * b[0]) / W, (b[1] - a[1] + g * b[1]) / W, 0, g / W, (d[0] - a[0] + k * d[0]) / H, (d[1] - a[1] + k * d[1]) / H, 0, k / H, 0, 0, 1, 0, a[0], a[1], 0, 1].join()})`;
    big = zoom.clientWidth > 0;
    const res = Math.min(1.5, Math.max(0.6, (big ? zoom.clientWidth : b[0] - a[0]) * Math.min(devicePixelRatio, 2) / W * 1.15)); // as many pixels as it covers, no more
    live.width = Math.round(W * res); live.height = Math.round(H * res); sctx.setTransform(live.width / W, 0, 0, live.height / H, 0, 0);
    if (big) { zoom.width = live.width; zoom.height = live.height; }
  }
  // Phosphor glow from two wide faint strokes: far cheaper than canvas shadowBlur.
  const glowStroke = (rgb, w) => { for (const [k, a] of [[4, 0.1], [2.2, 0.22], [1, 1]]) { sctx.strokeStyle = `rgba(${rgb},${a})`; sctx.lineWidth = w * k; sctx.stroke(); } };
  let lastSpec = '', spec;
  function drawScreen(dt) {
    const S = window.Scope; if (!S || !window.waveAt) return;
    if (S.running) S.phase = (S.phase || 0) + 0.72 * dt;
    const splitY = 292;
    if (!S.persist || !S.running) { sctx.fillStyle = '#020805'; sctx.fillRect(0, 0, W, H); }
    else { sctx.fillStyle = 'rgba(2,8,5,.30)'; sctx.fillRect(0, 0, W, H); }
    const vpx = splitY / 10 / window.VDIV[S.vdiv - 1], span = window.spanSec();
    if (S.grid) {
      sctx.strokeStyle = 'rgba(57,255,154,.22)'; sctx.lineWidth = 1;
      for (let i = 0; i <= 10; i++) {
        sctx.beginPath(); sctx.moveTo(W * i / 10, 0); sctx.lineTo(W * i / 10, splitY); sctx.stroke();
        sctx.beginPath(); sctx.moveTo(0, splitY * i / 10); sctx.lineTo(W, splitY * i / 10); sctx.stroke();
      }
    }
    sctx.strokeStyle = 'rgba(255,209,102,.7)'; sctx.setLineDash([5, 4]); sctx.beginPath();
    sctx.moveTo(0, splitY / 2 - S.trig * vpx); sctx.lineTo(W, splitY / 2 - S.trig * vpx); sctx.stroke(); sctx.setLineDash([]);
    sctx.strokeStyle = 'rgba(255,93,93,.6)'; sctx.beginPath(); sctx.moveTo(W / 2, 0); sctx.lineTo(W / 2, splitY); sctx.stroke();
    // TIME-DOMAIN trace, physically on the screen
    sctx.beginPath();
    for (let i = 0; i <= 360; i++) {
      const tt = (i / 360 - 0.5) * span + S.phase / (TAU2 * S.freq);
      const yy = Math.max(2, Math.min(splitY - 2, splitY / 2 - window.waveAt(TAU2 * S.freq * tt, tt) * vpx));
      i ? sctx.lineTo(i / 360 * W, yy) : sctx.moveTo(0, yy);
    }
    glowStroke('57,255,154', 3);
    sctx.fillStyle = '#7fa8a0'; sctx.font = big ? '30px monospace' : '20px monospace';
    if (big) sctx.fillText(`${window.VDIV[S.vdiv - 1]} V/div · ${window.SDIV[S.sdiv - 1]} ms/div`, 12, 32);
    else sctx.fillText(`TIME  CH1 ${S.type.toUpperCase()} · ${(S.freq / 1000).toFixed(2)} kHz · ${window.VDIV[S.vdiv - 1]} V/div · ${window.SDIV[S.sdiv - 1]} ms/div`, 12, 22);
    sctx.fillText(`${(2 * S.amp).toFixed(2)} Vpp`, 12, splitY - 10);
    // SPECTRUM (FFT) on the lower half of the same screen
    const base = H - 34, top = splitY + (big ? 38 : 26);
    sctx.strokeStyle = 'rgba(62,230,255,.18)';
    for (let i = 1; i < 5; i++) { sctx.beginPath(); sctx.moveTo(0, top + (base - top) * i / 5); sctx.lineTo(W, top + (base - top) * i / 5); sctx.stroke(); }
    if (window.spectrum) {
      const specKey = [S.type, S.freq, S.amp, S.mod, S.depth, S.duty].join();
      if (specKey !== lastSpec) { lastSpec = specKey; spec = window.spectrum(241); } // only when the signal changes
      const { f0, f1, mags } = spec, max = Math.max(0.01, ...mags);
      sctx.beginPath();
      for (let x = 0; x <= W; x += 3) {
        const m = mags[x / 3] / max;
        const y = base - Math.pow(m, 0.7) * (base - top - 6);
        x ? sctx.lineTo(x, y) : sctx.moveTo(x, y);
      }
      sctx.lineTo(W, base); sctx.lineTo(0, base); sctx.closePath();
      sctx.fillStyle = 'rgba(62,230,255,.16)'; sctx.fill();
      glowStroke('62,230,255', 2);
      sctx.fillText(`FFT · fc ${(S.freq / 1000).toFixed(2)} kHz · fm ${S.mod} Hz`, 12, splitY + (big ? 28 : 18));
      sctx.fillText(f0 ? (f0 / 1000).toFixed(2) + ' kHz' : '0', 8, H - 10); sctx.textAlign = 'right'; sctx.fillText((f1 / 1000).toFixed(2) + ' kHz', W - 12, H - 10); sctx.textAlign = 'left';
      if (!big) sctx.fillText(S.type === 'am' ? 'sidebands: fc ± fm' : S.type === 'fm' ? 'Bessel sidebands — wider with depth' : S.type === 'square' ? (S.duty === 0.5 ? 'odd harmonics 1/n' : 'harmonics of fc') : 'single carrier peak', 130, H - 10);
    }
    if (big) zctx.drawImage(live, 0, 0);
  }
  let drawn = 0, lastKey = '', lastKnobs = '';
  makeView(cv, r3, cam3, (now, v) => {
    const S = window.Scope, key = Object.values(S).join(), knobs = [S.vdiv, S.sdiv, S.trig].join();
    if (v.sized) { placeScreen(); v.sized = false; lastKey = ''; }
    if (v.stale || knobs !== lastKnobs) {
      kV.rotation.z = (3 - S.vdiv) * 0.6; kH.rotation.z = (3 - S.sdiv) * 0.6; kTrig.rotation.z = -S.trig * 2; // knobs follow the sliders
      r3.shadowMap.autoUpdate = false; r3.shadowMap.needsUpdate = v.stale; r3.render(sc3, cam3); v.stale = false; lastKnobs = knobs;
    }
    if (now - drawn >= SCREEN_GAP && (S.running || key !== lastKey)) { drawScreen(Math.min((now - drawn) / 1000, 0.1)); drawn = now; lastKey = key; }
    return false; // too light to count towards the speed check
  }, (cam, v) => { cam.fov = Math.min(70, 45 * Math.max(1, 1.35 / cam.aspect)); v.sized = v.stale = true; }, cv.closest('.scope-col')); // keep the whole scope in frame on phones
});

/* ================= 03 — 3D MISSILE DETECTION RADAR ================= */
scene3D('radar3d', () => {
  const cv = $('radar3d');
  const r4 = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true });
  const sc4 = new THREE.Scene(); sc4.background = new THREE.Color(SCREEN); sc4.fog = new THREE.Fog(SCREEN, 18, 46);
  const cam4 = new THREE.PerspectiveCamera(48, 1, 0.1, 200); cam4.position.set(9, 7, 9.5);
  const ctl4 = new OrbitControls(cam4, cv); ctl4.target.set(0, 1.5, 0); ctl4.enableDamping = true; ctl4.maxPolarAngle = Math.PI * 0.55; ctl4.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
  sc4.add(new THREE.AmbientLight(0x889999, 1.3));
  const kl4 = new THREE.DirectionalLight(0xbfffe8, 1.8); kl4.position.set(6, 12, 4); sc4.add(kl4);
  const ground4 = new THREE.Mesh(new THREE.CircleGeometry(70, 48), new THREE.MeshStandardMaterial({ color: 0x08141a, roughness: 1 }));
  ground4.rotation.x = -Math.PI / 2; sc4.add(ground4);
  const grid4 = new THREE.GridHelper(80, 40, 0x2a5a52, 0x143238); grid4.material.transparent = true; grid4.material.opacity = 0.35; grid4.position.y = 0.01; sc4.add(grid4);
  // tower + rotating radar dish
  const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.5, 3, 16), matDark); tower.position.y = 1.5; sc4.add(tower);
  const sweepGroup = new THREE.Group(); sweepGroup.position.y = 3.1; sc4.add(sweepGroup);
  const dish = new THREE.Mesh(new THREE.SphereGeometry(2.0, 32, 16, 0, Math.PI * 2, 0, 0.85),
    new THREE.MeshStandardMaterial({ color: 0xd5e4e6, metalness: 0.15, roughness: 0.5, side: THREE.DoubleSide }));
  dish.rotation.x = -Math.PI / 2; dish.position.z = 2.5; sweepGroup.add(dish);
  const yoke = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.9), matDark); yoke.position.z = 0.15; sweepGroup.add(yoke);
  const feedArm = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.0, 10), matCyan);
  feedArm.rotation.x = Math.PI / 2; feedArm.position.set(0, 0, 1.0); sweepGroup.add(feedArm);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), matGlow); lamp.position.z = 1.55; sweepGroup.add(lamp);
  // sweep beam cone (translucent, so illumination is visible)
  const beamMat = new THREE.MeshBasicMaterial({ color: 0x39ff9a, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
  const beamCone = new THREE.Mesh(new THREE.ConeGeometry(3.2, 12, 24, 1, true), beamMat);
  beamCone.rotation.x = -Math.PI / 2; sweepGroup.add(beamCone); // apex at the dish

  function dotSprite() {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'); const gr = g.createRadialGradient(32, 32, 2, 32, 32, 30);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(57,255,154,.9)'); gr.addColorStop(1, 'rgba(57,255,154,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    s.scale.set(1.1, 1.1, 1); return s;
  }
  function missileModel() {
    const m = new THREE.Group();
    const bodyM = new THREE.MeshStandardMaterial({ color: 0xd9d9d9, metalness: 0.7, roughness: 0.35 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 2.2, 14), bodyM); m.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.6, 14), matRed); nose.position.y = 1.4; m.add(nose);
    for (let i = 0; i < 4; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 0.04), matCyan);
      fin.position.y = -0.9; fin.rotation.y = i * Math.PI / 2; fin.translateX(0.35); m.add(fin);
    }
    const exhaust = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.5, 12), new THREE.MeshBasicMaterial({ color: 0xffa640 }));
    exhaust.rotation.x = Math.PI; exhaust.position.y = -1.35; m.add(exhaust);
    return m;
  }
  const radar = { yaw: 0, missiles: [], nextId: 1, spawnIn: 2, score: 0, detected: 0, undetected: 0 };
  function logRadar(msg) { $('trackLog').innerHTML = '<span>Track log</span> ' + localTime() + '  ' + msg; }
  const setText = (id, t) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
  const TRAIL = 30, trailMat = new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.6 });
  function addTrail(m, x, y, z) { // one line per missile, updated in place
    if (!m.line) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
      m.line = new THREE.Line(g, trailMat); m.line.frustumCulled = false; m.points = 0; sc4.add(m.line);
    }
    const p = m.line.geometry.attributes.position;
    if (m.points === TRAIL) { p.array.copyWithin(0, 3); m.points--; }
    p.setXYZ(m.points++, x, y, z); p.needsUpdate = true; m.line.geometry.setDrawRange(0, m.points);
  }
  function removeMissile(m) { sc4.remove(m.dot, m.model); if (m.line) { sc4.remove(m.line); m.line.geometry.dispose(); } }
  const dotProto = dotSprite(), modelProto = missileModel(); mergeStatic(modelProto); // clones share geometry and materials
  function launch(manual) {
    const az = Math.random() * Math.PI * 2, rangeKm = +$('rangeKm').value;
    const dist = rangeKm * (0.7 + Math.random() * 0.3) / 10; // world units
    const m = {
      id: radar.nextId++, az, dist, detected: false, trail: [],
      alt: 2.2 + Math.random() * 2.2,
      speed: (1 + Math.random() * 0.8) * (Math.max(1, +$('missileSpeed').value) / 2.3),
    };
    const dot = dotProto.clone(); dot.position.set(Math.cos(az) * dist, m.alt, Math.sin(az) * dist); sc4.add(dot); m.dot = dot;
    const model = modelProto.clone(); model.visible = false; sc4.add(model); m.model = model;
    radar.missiles.push(m);
    logRadar(`Inbound (${manual ? 'manual' : 'auto'}) · track #${m.id} · bearing ${Math.round(az * 180 / Math.PI)}° · range ${(dist * 10).toFixed(0)} km — dot only until illuminated`);
  }
  $('btnLaunch').onclick = () => launch(true);
  $('btnClearRadar').onclick = () => { radar.missiles.forEach(removeMissile); radar.missiles = []; logRadar('All tracks cleared by operator.'); };
  $('spawn').oninput = e => $('outSpawn').textContent = `Every ${e.target.value} s`;
  $('rangeKm').oninput = e => $('outRange').textContent = e.target.value + ' km';
  $('beamwidth').oninput = e => $('outBeamwidth').textContent = e.target.value + '°';
  $('sweepSpeed').oninput = e => { $('outSweep').textContent = e.target.value + ' rev/min'; $('radarSweep').textContent = e.target.value + '.0 rev/min'; };
  $('missileSpeed').oninput = e => $('outSpeed2').textContent = 'Mach ' + (+e.target.value).toFixed(1);
  $('radarTrails').onchange = e => radar.trails = e.target.checked; radar.trails = $('radarTrails').checked;
  let lastT = performance.now();
  makeView(cv, r4, cam4, now => {
    if (now - lastT < FRAME_GAP) return false;
    const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
    const sweepRate = (+$('sweepSpeed').value) * Math.PI * 2 / 60, bw = +$('beamwidth').value * D2R;
    if (!$('radarPaused').checked) radar.yaw += sweepRate * dt;
    // +Z turned to bearing yaw, so the drawn beam is the one that detects
    sweepGroup.rotation.y = Math.PI / 2 - radar.yaw;
    const reach = +$('rangeKm').value / 10; // cone drawn to true range and beamwidth
    beamCone.scale.set(reach * Math.tan(bw / 2) / 3.2, reach / 12, 0.8); beamCone.position.z = reach / 2;
    lamp.material.emissiveIntensity = 0.7 + Math.sin(now / 150) * 0.3;
    radar.spawnIn -= dt;
    if (radar.spawnIn <= 0) { launch(false); radar.spawnIn = +$('spawn').value; }
    const maxDist = +$('rangeKm').value / 10;
    radar.missiles = radar.missiles.filter(m => {
      m.dist -= m.speed * dt * 1.6; // fly toward the radar (origin)
      const x = Math.cos(m.az) * m.dist, z = Math.sin(m.az) * m.dist, y = Math.max(0.5, m.alt * (m.dist / maxDist) + 0.4);
      let dAng = Math.abs(((radar.yaw - m.az) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI);
      if (!m.detected && dAng < bw / 2 && m.dist <= maxDist) {
        m.detected = true; m.dot.visible = false; m.model.visible = true; radar.score++;
        $('radarScore').textContent = radar.score;
        $('radarLock').textContent = `Locked #${m.id} · ${(m.dist * 10).toFixed(1)} km · ${Math.round(m.az * 180 / Math.PI)}°`;
        logRadar(`Detected #${m.id} at ${(m.dist * 10).toFixed(1)} km — full model on screen`);
      }
      if (!m.detected) { m.dot.position.set(x, y, z); }
      else {
        m.model.position.set(x, y, z);
        m.model.lookAt(0, 0.8, 0); m.model.rotateX(Math.PI / 2); // nose toward radar
        if (radar.trails) addTrail(m, x, y, z); else if (m.line) { sc4.remove(m.line); m.line.geometry.dispose(); m.line = null; }
      }
      if (m.dist <= 0.4) {
        removeMissile(m);
        logRadar(m.detected ? `Impact #${m.id} — detected, but too late!` : `Impact #${m.id} — never detected (only ever a dot!)`);
        return false;
      }
      return true;
    });
    radar.detected = radar.missiles.filter(m => m.detected).length;
    radar.undetected = radar.missiles.length - radar.detected;
    setText('radarCount', String(radar.detected));
    setText('radarUndetected', String(radar.undetected));
    setText('radarHud', `Sweep ${Math.round(((radar.yaw % (Math.PI * 2)) * 180 / Math.PI + 360) % 360)}° · detected ${radar.detected} · undetected ${radar.undetected}`);
    ctl4.update(); r4.render(sc4, cam4); return true;
  });
});
