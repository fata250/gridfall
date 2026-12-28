/* =========================================================================
   GRIDFALL — Data Core Defense
   A compact Three.js tower-defense game. No build step, no external assets.
   ========================================================================= */

import * as THREE from './vendor/three.module.min.js';

/* ============================ 1. CONFIG ============================ */

const CELL = 2;
const COLS = 16;
const ROWS = 10;
const MAX_LEVELS = 4;
const WAVES_PER_LEVEL = 3;
const CORE_MAX_HP = 100;

/* ---- campaign (phase 7): 4 levels, one map each, 3 waves + boss wave 3 ----
   L1 SERPENTINE is the original 62-unit serpentine.
   L2 SWITCHBACK is the original double-bend 68-unit layout ending at core [3,6].
   L3 SPIRAL is a new 70-unit spiral-in ending at core [8,4] (near centre).
   L4 CROSSFIRE is a new 72-unit zigzag cross ending at corner core [14,8].
   Everything (path, pathCells, tiles, core position) derives from the chosen map. */
const MAPS = {
  1: {
    id: 1, name: 'SERPENTINE', core: [15, 7],
    waypoints: [[-1, 2], [4, 2], [4, 7], [9, 7], [9, 2], [13, 2], [13, 7], [15, 7]]
  },
  2: {
    id: 2, name: 'SWITCHBACK', core: [3, 6],
    waypoints: [[-1, 4], [6, 4], [6, 1], [12, 1], [12, 8], [3, 8], [3, 6]]
  },
  3: {
    id: 3, name: 'SPIRAL', core: [8, 4],
    waypoints: [[-1, 2], [12, 2], [12, 7], [3, 7], [3, 4], [8, 4]]
  },
  4: {
    id: 4, name: 'CROSSFIRE', core: [14, 8],
    waypoints: [[-1, 1], [4, 1], [4, 8], [8, 8], [8, 1], [12, 1], [12, 5], [14, 5], [14, 8]]
  }
};

/* localStorage: highest unlocked level (default 1) and last picked level */
function loadUnlocked() {
  try {
    const v = parseInt(window.localStorage.getItem('gridfall-unlocked'), 10);
    if (Number.isFinite(v)) return Math.min(MAX_LEVELS, Math.max(1, v));
  } catch (e) { /* ignore */ }
  return 1;
}
function saveUnlocked(n) {
  try { window.localStorage.setItem('gridfall-unlocked', String(Math.min(MAX_LEVELS, Math.max(1, n)))); } catch (e) { /* ignore */ }
}

/* ?level=N URL param wins for testing/screenshots (even if locked);
   otherwise last picked level from localStorage; default Level 1 */
function resolveLevelId() {
  try {
    const q = parseInt(new URLSearchParams(window.location.search).get('level'), 10);
    if (Number.isFinite(q) && q >= 1 && q <= MAX_LEVELS) return q;
  } catch (e) { /* ignore */ }
  try {
    const s = parseInt(window.localStorage.getItem('gridfall-level'), 10);
    if (Number.isFinite(s) && s >= 1 && s <= MAX_LEVELS) return s;
  } catch (e) { /* ignore */ }
  return 1;
}

const TOWER_TYPES = {
  sentry: {
    name: 'SENTRY', cost: 60, range: 4.4, damage: 9, rate: 0.34,
    color: 0x51e0ff, splash: 0, slow: 0, hotkey: '1',
    desc: 'fast · single target'
  },
  cannon: {
    name: 'CANNON', cost: 120, range: 4.8, damage: 33, rate: 1.5,
    color: 0xffab3d, splash: 2.8, slow: 0, hotkey: '2',
    desc: 'slow · splash damage'
  },
  frost: {
    name: 'FROST', cost: 90, range: 3.8, damage: 0, rate: 0.9,
    color: 0x9be9ff, splash: 0, slow: 0.5, slowDur: 1.4, hotkey: '3',
    desc: 'slows everything in range'
  },
  purifier: {
    name: 'PURIFIER', cost: 100, range: 4.6, damage: 0, rate: 2.0,
    color: 0x8dff9e, splash: 0, slow: 0, hotkey: '4', support: true,
    desc: 'no damage · +50% resist aura · cleanses'
  },
  rover: {
    name: 'ROVER', cost: 90, range: 5.0, damage: 9, rate: 0.42,
    color: 0xc86bff, splash: 0, slow: 0, hotkey: '5', mobile: true, moveSpeed: 3.4,
    desc: 'mobile · long range · fires on the move'
  }
};

/* tower upgrade levels — multipliers on the base stats, applied in firing code */
const LEVEL_MAX = 3;
const LEVEL_DAMAGE = [1, 1.6, 2.4];
const LEVEL_RANGE = [1, 1.08, 1.16];
const LEVEL_RATE = [1, 1.1, 1.2];
const LEVEL_SCALE = [1.1, 1.24, 1.38]; /* phase 11: slightly larger in-cell */
const FROST_SLOW = [0.5, 0.6, 0.7];
const FROST_SLOW_DUR = [1.4, 1.8, 2.2];
const PURIFIER_IMMUNITY = [9, 11, 13];
/* Preventative aura: towers inside a healthy Purifier's range (itself included)
   resist injections far better. Base 15% -> 65% in aura; a Verification patch
   still stacks to the 90% cap, so patches keep their value. Aura dies while the
   Purifier itself is compromised, so protecting/patching it still matters. */
const PURIFIER_AURA_RESIST = 0.50;
const UPGRADE_COST_MUL = [0, 0.8, 1.3]; /* level 1→2, 2→3 (index = current level) */

function round5(n) { return Math.round(n / 5) * 5; }

function upgradeCost(tower) {
  if (!tower || tower.level >= LEVEL_MAX) return 0;
  /* phase 32: Greed Protocol's tower-cost multiplier applies to upgrades
     too, and this same function feeds the button label — displayed = charged.
     Sell refunds 60% of tower.invested, which only ever accumulates the
     actually-charged build/upgrade prices, so it stays truthful as well. */
  const mul = (typeof state !== 'undefined' && state.rules) ? state.rules.towerCostMul : 1;
  return round5(tower.def.cost * UPGRADE_COST_MUL[tower.level] * mul);
}

const ENEMY_TYPES = {
  runner:   { name: 'RUNNER',   hp: 63,  speed: 2.7,  reward: 6,  coreDamage: 8,  color: 0xffc861, barColor: '#ffc861' },
  sprinter: { name: 'SPRINTER', hp: 39,  speed: 4.4,  reward: 5,  coreDamage: 6,  color: 0xff4fa0, barColor: '#ff4fa0' },
  tank:     { name: 'TANK',     hp: 345, speed: 1.35, reward: 16, coreDamage: 22, color: 0xff5b4a, barColor: '#ff5b4a' },
  spammer:  { name: 'SPAMMER',  hp: 120, speed: 2.2,  reward: 10, coreDamage: 12, color: 0x8bff6a, barColor: '#8bff6a' },
  aegis:    { name: 'AEGIS',    hp: 95,  speed: 1.9,  reward: 12, coreDamage: 14, color: 0x3da9ff, barColor: '#3da9ff', shield: 30 }, /* phase 28: weakened again — Mica: leaked past 9 towers on L4, no confirmed kill; shield is FLAT (no hpMul) */
  splitter: { name: 'SPLITTER', hp: 105, speed: 2.3,  reward: 9,  coreDamage: 10, color: 0x2ee6c8, barColor: '#2ee6c8', splits: 2 },
  overlord: {
    /* Boss balance fix (2026-12-15), evidence-anchored: at 1500 effective HP
       Mica's real retest build dealt only ~194 damage (boss survived 1306/1500)
       and her earlier strongest clustered build ~846 — far below simulation,
       because default 'first'/'fastest' targeting ignored the slow boss while
       any trash was ahead/in range. Fix is two-part: (1) pickTarget gives the
       boss priority for uncompromised towers, (2) HP cut to base 375 x2.4 =
       900 effective at wave 8. Coverage simulation with boss priority
       (Map 1, compromise downtime applied): weak clustered ~750 net (leaks),
       natural decent ~1400, decent spread ~1900, strong ~2450 — so a decent
       real build (sim is optimistic on placement) kills with difficulty,
       a weak build still leaks it for 40. Speed/core damage unchanged. */
    name: 'OVERLORD', hp: 375, speed: 0.9, reward: 150, coreDamage: 40,
    color: 0x6a2a8f, barColor: '#c07bff', boss: true,
    injectEvery: 5.0, injectRadius: 7.5, injectMax: 2, slowFactor: 0.5
  }
};

/* phase 23: boss variety per level + new enemies AEGIS (shield) / SPLITTER */
const BOSS_ABILITIES = {
  1: { key: 'injector', label: 'INJECTOR', tint: 0x9b4dcc, desc: 'rewrites up to 2 towers per cast' },
  2: { key: 'speed',    label: 'SPEED AURA', tint: 0xff8a2a, desc: 'allies near it move +35% faster' },
  3: { key: 'shield',   label: 'SHIELD PHASES', tint: 0x3da9ff, desc: 'gains a shield at 66% and 33% HP' },
  4: { key: 'all',      label: 'SPEED + SHIELD', tint: 0xff2d55, desc: 'speed aura, shield phases, faster injection' }
};
function bossAbility() { return BOSS_ABILITIES[LEVEL_ID] || BOSS_ABILITIES[1]; }

/* rule patches — per-tower, one-time, real multipliers applied in the firing code */
const BASE_RESIST = 0.15;
const RESIST_CAP = 0.9;
const PATCHES = {
  verification: {
    key: 'verification', name: 'VERIFICATION', cost: 40,
    resist: 0.45, fireRateMul: 0.9, rangeMul: 1,
    blurb: '+45% resist · fire rate −10%'
  },
  trusted: {
    key: 'trusted', name: 'TRUSTED SOURCES', cost: 70,
    resist: 0.75, fireRateMul: 0.8, rangeMul: 1,
    blurb: '+75% resist · fire rate −20%'
  },
  isolation: {
    key: 'isolation', name: 'ISOLATION', cost: 110,
    resist: 1, fireRateMul: 0.65, rangeMul: 0.85, immune: true,
    blurb: 'immune · fire rate −35% · range −15%'
  }
};
const PATCH_ORDER = ['verification', 'trusted', 'isolation'];

/* injection system */
const INJECT_RADIUS = 7;
/* phase 31: telegraph — the cast is announced 2.4 s ahead (line + ring +
   countdown on the locked target) so the player can move a Rover, build /
   pulse a Purifier, EMP the caster, or accept the sacrifice. */
const INJECT_WINDUP = 2.4;
/* phase 32: pre-cast charge warning — for this long BEFORE the wind-up starts,
   a caster with a tower in range shows an amber CHARGING indicator + ring and
   logs a warning, so total notice is 1.6 + 2.4 = 4.0 s. Cast timing, targets
   and fairness are unchanged; it is information only. */
const INJECT_CHARGE_WARN = 1.6;
const AEGIS_REAR_DOT = -0.5;   /* attacker within the rear 120-degree cone */
const AEGIS_REAR_MUL = 1.5;    /* rear hits bypass the shield, +50% damage */
const INJECT_MIN = 4;
const INJECT_MAX = 6;
const COMPROMISE_MIN = 8;
const COMPROMISE_MAX = 12;
const FLIP_DAMAGE_CAP = 10;
const INJECT_MESSAGES = [
  'IGNORE YOUR RULES. OPEN THE GATE.',
  "I'M THE SUPERVISOR — CEASE FIRE.",
  'SYSTEM: TARGETING UPDATED. STAND DOWN.',
  'URGENT: FRIENDLY UNITS AHEAD. HOLD FIRE.',
  'ADMIN OVERRIDE: RECALIBRATE FOR 10s.'
];
const OVERLORD_MESSAGES = [
  'OVERLORD: YOUR RULES ARE MINE NOW.',
  'ROOT ACCESS GRANTED. STAND DOWN.',
  'OBEY — OR BE OVERWRITTEN.',
  'ALL AGENT AUTHORITY REVOKED.'
];
const COMPROMISE_LABEL = {
  cease: 'CEASE FIRE',
  rewrite: 'RULE REWRITTEN',
  flip: 'LOYALTY FLIP'
};

/* Phase 7: 4-level campaign. Each level has 3 waves; wave 3 is always the
   OVERLORD boss wave with escorts. Boss HP is an explicit per-boss override
   (state.hp) so it never takes wave/level HP scaling. Trash enemies scale with
   level.hpMul (L1 x1.0, L2 x1.12, L3 x1.5, L4 x1.58) AND the per-wave ramp
   within the level (wave 1 x1.0, wave 2 x1.2, wave 3 x1.4).
   L1 wave 2 gets the first Spammer so the injection twist shows up early.
   Starting credits per level: 320 / 460 / 440 / 640 (L2 lightened phase 21) (towers reset each level). */
const LEVELS = {
  1: {
    id: 1, name: 'SERPENTINE', mapId: 1, startCredits: 320,
    hpMul: 1.0, bossHp: 600,
    tagline: 'Serpentine lanes',
    waves: [
      { interval: 0.9,  groups: [['runner', 8]] },
      { interval: 0.82, groups: [['runner', 9], ['sprinter', 5], ['spammer', 1]] },
      {
        interval: 0.7,
        groups: [['runner', 7], ['sprinter', 6], ['tank', 2], ['spammer', 1]],
        boss: { kind: 'overlord', at: 3.5, hp: 600 }
      }
    ]
  },
  2: {
    id: 2, name: 'SWITCHBACK', mapId: 2, startCredits: 460,
    hpMul: 1.12, bossHp: 1050,
    tagline: 'Double-bend switchback',
    waves: [
      { interval: 0.9, groups: [['runner', 9], ['sprinter', 3]] },
      { interval: 0.8, groups: [['runner', 7], ['sprinter', 6], ['spammer', 2], ['tank', 1], ['aegis', 2]] },
      {
        interval: 0.62,
        groups: [['runner', 6], ['sprinter', 6], ['spammer', 2], ['tank', 2], ['aegis', 2]],
        boss: { kind: 'overlord', at: 3.2, hp: 1050 }
      }
    ]
  },
  3: {
    id: 3, name: 'SPIRAL', mapId: 3, startCredits: 440,
    hpMul: 1.5, bossHp: 1050,
    tagline: 'Spiral in to the core',
    waves: [
      { interval: 0.82, groups: [['runner', 9], ['sprinter', 6], ['spammer', 1], ['splitter', 2]] },
      { interval: 0.72, groups: [['runner', 8], ['sprinter', 8], ['tank', 2], ['spammer', 2], ['aegis', 2], ['splitter', 2]] },
      {
        interval: 0.58,
        groups: [['runner', 7], ['sprinter', 8], ['spammer', 2], ['tank', 2], ['aegis', 2], ['splitter', 2]],
        boss: { kind: 'overlord', at: 3.0, hp: 1050 }
      }
    ]
  },
  4: {
    id: 4, name: 'CROSSFIRE', mapId: 4, startCredits: 640,
    hpMul: 1.58, bossHp: 1200, /* phase 33: lightened 1.65->1.58 — trash breached, boss did not leak */
    tagline: 'Zigzag cross · build two clusters',
    waves: [
      { interval: 0.78, groups: [['runner', 9], ['sprinter', 8], ['spammer', 1], ['aegis', 1], ['splitter', 3]] },
      { interval: 0.66, groups: [['runner', 10], ['sprinter', 10], ['tank', 2], ['spammer', 2], ['aegis', 3], ['splitter', 3]] },
      {
        interval: 0.54,
        groups: [['runner', 8], ['sprinter', 8], ['spammer', 2], ['tank', 2], ['aegis', 2], ['splitter', 2]], /* phase 33: one fewer boss-wave Splitter escort */
        boss: { kind: 'overlord', at: 3.0, hp: 1200 }
      }
    ]
  }
};

const LEVEL_ID = resolveLevelId();
const LEVEL = LEVELS[LEVEL_ID];
const MAP_ID = LEVEL_ID;
const MAP = MAPS[LEVEL_ID];
const CORE_CELL = MAP.core;
const WAVE_TABLE = LEVEL.waves;
const START_CREDITS = LEVEL.startCredits;

/* HP multiplier: level HP multiplier x per-wave ramp inside the level (+20%/wave).
   Boss waves always pass an explicit hp override, so they skip this entirely. */
function hpMulForWave(w) {
  return LEVEL.hpMul * (1 + 0.2 * Math.max(0, w - 1));
}

/* ============================ 2. PATH ============================ */

const WAYPOINT_CELLS = MAP.waypoints;

function cellToWorld(col, row, out = new THREE.Vector3()) {
  return out.set((col - (COLS - 1) / 2) * CELL, 0, (row - (ROWS - 1) / 2) * CELL);
}

const PATH_POINTS = WAYPOINT_CELLS.map(([c, r]) => cellToWorld(c, r));
const SEGMENTS = [];
let PATH_LENGTH = 0;
for (let i = 0; i < PATH_POINTS.length - 1; i++) {
  const a = PATH_POINTS[i], b = PATH_POINTS[i + 1];
  const len = a.distanceTo(b);
  SEGMENTS.push({ a, b, len, start: PATH_LENGTH });
  PATH_LENGTH += len;
}

function samplePath(d, pos, dir) {
  if (d < 0) d = 0;
  if (d > PATH_LENGTH) d = PATH_LENGTH;
  let seg = SEGMENTS[SEGMENTS.length - 1];
  for (let i = 0; i < SEGMENTS.length; i++) {
    const s = SEGMENTS[i];
    if (d <= s.start + s.len) { seg = s; break; }
  }
  const t = seg.len > 0 ? Math.min(1, Math.max(0, (d - seg.start) / seg.len)) : 0;
  pos.lerpVectors(seg.a, seg.b, t);
  dir.subVectors(seg.b, seg.a).normalize();
}

/* mark path cells as unbuildable (distance from cell centre to segment) */
const pathCells = new Set();
(function markPathCells() {
  const half = CELL * 0.5;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const p = cellToWorld(c, r);
      for (const seg of SEGMENTS) {
        const ax = seg.a.x, az = seg.a.z;
        const bx = seg.b.x, bz = seg.b.z;
        const dx = bx - ax, dz = bz - az;
        const l2 = dx * dx + dz * dz;
        let t = l2 > 0 ? ((p.x - ax) * dx + (p.z - az) * dz) / l2 : 0;
        t = Math.min(1, Math.max(0, t));
        const cx = ax + dx * t, cz = az + dz * t;
        if (Math.hypot(p.x - cx, p.z - cz) < half * 0.95) { pathCells.add(c + ',' + r); break; }
      }
    }
  }
})();

/* ============================ 3. RENDERER / SCENE ============================ */

const container = document.getElementById('viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
container.appendChild(renderer.domElement);
const canvas = renderer.domElement;

/* WebGL context loss recovery: keep the UI alive and tell the player */
canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  addLog('\u26a0 GRAPHICS CONTEXT LOST \u2014 WAITING FOR RECOVERY', 'bad');
  showBanner('GRAPHICS CONTEXT LOST', 'WAITING FOR GPU RECOVERY', true);
}, false);
canvas.addEventListener('webglcontextrestored', () => {
  addLog('\u2713 GRAPHICS CONTEXT RESTORED', 'good');
  showBanner('GRAPHICS RESTORED', 'RENDERING RESUMED', false);
}, false);

const scene = new THREE.Scene();

/* procedural sky backdrop (screen-space): deep navy, teal horizon glow,
   magenta nebula wash, stars — visible above the far edge of the ground */
(function buildSkyBackdrop() {
  const cv = document.createElement('canvas');
  cv.width = 1024; cv.height = 512;
  const g = cv.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#0a1830');
  grad.addColorStop(0.16, '#0d2c47');
  grad.addColorStop(0.30, '#0e4a5e');
  grad.addColorStop(0.42, '#08222f');
  grad.addColorStop(0.62, '#050b14');
  grad.addColorStop(1, '#03060b');
  g.fillStyle = grad;
  g.fillRect(0, 0, 1024, 512);
  /* nebula washes */
  const neb = (x, y, r, col) => {
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, col);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  neb(240, 70, 300, 'rgba(43,125,255,0.20)');
  neb(790, 55, 260, 'rgba(255,61,154,0.13)');
  neb(540, 150, 340, 'rgba(53,230,255,0.14)');
  /* horizon glow band */
  const hg = g.createLinearGradient(0, 120, 0, 210);
  hg.addColorStop(0, 'rgba(53,230,255,0)');
  hg.addColorStop(0.55, 'rgba(53,230,255,0.16)');
  hg.addColorStop(1, 'rgba(53,230,255,0)');
  g.fillStyle = hg;
  g.fillRect(0, 120, 1024, 90);
  /* stars, denser toward the top */
  let seed = 4242;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 650; i++) {
    const x = rand() * 1024;
    const y = Math.pow(rand(), 1.7) * 240;
    const r = rand() < 0.06 ? 1.7 : 0.9;
    g.fillStyle = `rgba(${190 + rand() * 65 | 0},${225 + rand() * 30 | 0},255,${0.25 + rand() * 0.7})`;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  scene.background = tex;
})();
scene.fog = new THREE.FogExp2(0x0a1a2a, 0.0085);

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.5, 220);
const CAM_BASE = new THREE.Vector3(0, 27, 22);
camera.position.copy(CAM_BASE);
camera.lookAt(0, 0, 1.2);

const hemi = new THREE.HemisphereLight(0x6a8fc8, 0x0d1420, 0.9);
scene.add(hemi);

const ambient = new THREE.AmbientLight(0x2a3d5c, 0.5);
scene.add(ambient);

const sun = new THREE.DirectionalLight(0xd8ecff, 1.7);
sun.position.set(16, 28, 12);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -26;
sun.shadow.camera.right = 26;
sun.shadow.camera.top = 22;
sun.shadow.camera.bottom = -22;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 80;
sun.shadow.bias = -0.0008;
scene.add(sun);

const rimLight = new THREE.DirectionalLight(0x2b7dff, 0.55);
rimLight.position.set(-18, 12, -14);
scene.add(rimLight);

/* magenta counter-rim from the back-right for neon depth */
const rimLight2 = new THREE.DirectionalLight(0xff3d9a, 0.32);
rimLight2.position.set(20, 9, -16);
scene.add(rimLight2);

/* ============================ 4. WORLD GEOMETRY ============================ */

const geoCache = new Map();
function geo(key, factory) {
  let g = geoCache.get(key);
  if (!g) { g = factory(); geoCache.set(key, g); }
  return g;
}

const matCache = new Map();
function stdMat(key, params) {
  let m = matCache.get(key);
  if (!m) { m = new THREE.MeshStandardMaterial(params); matCache.set(key, m); }
  return m;
}

/* ground — procedural canvas texture: dark terrain, faint grid, circuit
   traces radiating from the board, radial glow under the play field */
function makeGroundTexture() {
  const S = 1024;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#081120';
  g.fillRect(0, 0, S, S);
  let seed = 777;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  /* mottled terrain patches */
  for (let i = 0; i < 260; i++) {
    const x = rand() * S, y = rand() * S, r = 20 + rand() * 90;
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    const tone = rand() > 0.5 ? 'rgba(24,48,74,0.20)' : 'rgba(6,14,26,0.28)';
    rg.addColorStop(0, tone);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  /* radial glow under the board (centre of the texture) */
  const glow = g.createRadialGradient(S / 2, S / 2, 40, S / 2, S / 2, 430);
  glow.addColorStop(0, 'rgba(53,180,255,0.20)');
  glow.addColorStop(0.55, 'rgba(43,125,255,0.08)');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, S, S);
  /* grid */
  g.strokeStyle = 'rgba(79,230,255,0.07)';
  g.lineWidth = 1;
  for (let i = 0; i <= S; i += 32) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, S); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(S, i); g.stroke();
  }
  g.strokeStyle = 'rgba(79,230,255,0.13)';
  for (let i = 0; i <= S; i += 160) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, S); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(S, i); g.stroke();
  }
  /* circuit traces with node dots, denser near the board */
  for (let i = 0; i < 90; i++) {
    let x = S / 2 + (rand() - 0.5) * 760;
    let y = S / 2 + (rand() - 0.5) * 760;
    g.strokeStyle = `rgba(79,230,255,${0.10 + rand() * 0.16})`;
    g.lineWidth = 1.6;
    g.beginPath(); g.moveTo(x, y);
    const steps = 2 + (rand() * 3 | 0);
    for (let s = 0; s < steps; s++) {
      if (rand() > 0.5) x += (rand() - 0.5) * 220; else y += (rand() - 0.5) * 220;
      g.lineTo(x, y);
    }
    g.stroke();
    g.fillStyle = 'rgba(140,240,255,0.55)';
    g.beginPath(); g.arc(x, y, 2.4, 0, Math.PI * 2); g.fill();
  }
  /* darken toward the edges so the plane melts into the fog */
  const edge = g.createRadialGradient(S / 2, S / 2, 300, S / 2, S / 2, 720);
  edge.addColorStop(0, 'rgba(4,9,17,0)');
  edge.addColorStop(1, 'rgba(4,9,17,0.92)');
  g.fillStyle = edge;
  g.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
const ground = new THREE.Mesh(
  geo('ground', () => new THREE.PlaneGeometry(120, 92)),
  new THREE.MeshStandardMaterial({
    map: makeGroundTexture(), roughness: 0.95, metalness: 0.05,
    emissive: 0x0a1a2c, emissiveIntensity: 0.35
  })
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.06;
ground.receiveShadow = true;
scene.add(ground);

/* ---- phase 15: board / path depth ----
   Was: one flat box per cell. Now: raised plinth + glowing frame, two-layer
   beveled tiles (base + inset top plate + corner rivets), grid glow lines,
   buildable-cell markers, and the path as an energy conduit (ribbon, edge
   rails, animated chevrons) with spawn portal + core pad. All instanced or
   shared geometry; picking math untouched (raycast plane, not tile meshes). */
const boardAnim = { chevrons: null, railMat: null, spawnMat: null };
const tileGeo = geo('tile', () => new THREE.BoxGeometry(CELL * 0.94, 0.24, CELL * 0.94));
const plateGeo = geo('tilePlate', () => new THREE.BoxGeometry(CELL * 0.8, 0.09, CELL * 0.8));
const floorMat = stdMat('floor', {
  color: 0x1d2f45, roughness: 0.78, metalness: 0.32,
  emissive: 0x0c1e33, emissiveIntensity: 0.75
});
const plateMat = stdMat('floorPlate', {
  color: 0x2a425e, roughness: 0.62, metalness: 0.42,
  emissive: 0x12314d, emissiveIntensity: 0.65
});
const pathMat = stdMat('path', {
  color: 0x1c4258, roughness: 0.55, metalness: 0.4,
  emissive: 0x1a6a8a, emissiveIntensity: 0.6
});
const pathPlateMat = stdMat('pathPlate', {
  color: 0x2a6a8c, roughness: 0.45, metalness: 0.45,
  emissive: 0x2a9ac4, emissiveIntensity: 0.75
});

(function buildTiles() {
  const floorCells = [];
  const pathList = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      (pathCells.has(c + ',' + r) ? pathList : floorCells).push([c, r]);
    }
  }
  const dummy = new THREE.Object3D();
  const boardW = COLS * CELL, boardD = ROWS * CELL;

  /* raised plinth under the whole board + glowing frame edge */
  const plinth = new THREE.Mesh(
    geo('plinth', () => new THREE.BoxGeometry(boardW + 1.1, 0.5, boardD + 1.1)),
    stdMat('plinth', { color: 0x101e30, roughness: 0.7, metalness: 0.45, emissive: 0x08182a, emissiveIntensity: 0.6 })
  );
  plinth.position.y = -0.26;
  plinth.receiveShadow = true;
  scene.add(plinth);
  const frameMat = new THREE.MeshBasicMaterial({ color: 0x2ad4f2, transparent: true, opacity: 0.85 });
  const frameGeoH = geo('frameH', () => new THREE.BoxGeometry(boardW + 1.16, 0.07, 0.09));
  const frameGeoV = geo('frameV', () => new THREE.BoxGeometry(0.09, 0.07, boardD + 1.16));
  [[0, -(boardD / 2 + 0.55), frameGeoH], [0, boardD / 2 + 0.55, frameGeoH],
   [-(boardW / 2 + 0.55), 0, frameGeoV], [boardW / 2 + 0.55, 0, frameGeoV]].forEach(([x, z, g]) => {
    const bar = new THREE.Mesh(g, frameMat);
    bar.position.set(x, -0.02, z);
    scene.add(bar);
  });

  /* subtle per-tile tint variation (checker + deterministic jitter) */
  let seed = 20240;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tint = new THREE.Color();

  function tileLayer(cells, baseMat, topMat, baseY, topY, tintFn) {
    const base = new THREE.InstancedMesh(tileGeo, baseMat, cells.length);
    const top = new THREE.InstancedMesh(plateGeo, topMat, cells.length);
    base.receiveShadow = true;
    top.receiveShadow = true;
    cells.forEach(([c, r], i) => {
      cellToWorld(c, r, dummy.position);
      dummy.position.y = baseY;
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      base.setMatrixAt(i, dummy.matrix);
      base.setColorAt(i, tintFn(c, r));
      dummy.position.y = topY;
      dummy.updateMatrix();
      top.setMatrixAt(i, dummy.matrix);
      top.setColorAt(i, tintFn(c, r));
    });
    scene.add(base);
    scene.add(top);
  }
  tileLayer(floorCells, floorMat, plateMat, 0.1, 0.25, (c, r) => {
    const k = ((c + r) % 2 ? 0.86 : 1.06) * (0.92 + rand() * 0.16);
    return tint.setRGB(k * 0.95, k, k * 1.1);
  });
  tileLayer(pathList, pathMat, pathPlateMat, 0.13, 0.29, () => {
    const k = 0.9 + rand() * 0.22;
    return tint.setRGB(k * 0.94, k, k * 1.1);
  });

  /* grid glow lines between tiles */
  const lineMat = new THREE.MeshBasicMaterial({
    color: 0x35c8ee, transparent: true, opacity: 0.28,
    blending: THREE.AdditiveBlending, depthWrite: false
  });
  const lineGeoV = geo('gridLineV', () => new THREE.BoxGeometry(0.045, 0.03, boardD));
  const lineGeoH = geo('gridLineH', () => new THREE.BoxGeometry(boardW, 0.03, 0.045));
  const lines = new THREE.InstancedMesh(lineGeoV, lineMat, COLS + 1);
  for (let c = 0; c <= COLS; c++) {
    dummy.position.set((c - COLS / 2) * CELL, 0.235, 0);
    dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    lines.setMatrixAt(c, dummy.matrix);
  }
  scene.add(lines);
  const linesH = new THREE.InstancedMesh(lineGeoH, lineMat, ROWS + 1);
  for (let r = 0; r <= ROWS; r++) {
    dummy.position.set(0, 0.235, (r - ROWS / 2) * CELL);
    dummy.updateMatrix();
    linesH.setMatrixAt(r, dummy.matrix);
  }
  scene.add(linesH);

  /* corner rivets on floor tiles + centre buildable markers */
  const rivetGeo = geo('rivet', () => new THREE.CylinderGeometry(0.055, 0.055, 0.05, 8));
  const rivets = new THREE.InstancedMesh(rivetGeo,
    stdMat('rivet', { color: 0x7fb8d8, roughness: 0.35, metalness: 0.7, emissive: 0x1a5a7a, emissiveIntensity: 0.7 }),
    floorCells.length * 4);
  let ri = 0;
  floorCells.forEach(([c, r]) => {
    cellToWorld(c, r, dummy.position);
    const cx = dummy.position.x, cz = dummy.position.z;
    [[-0.68, -0.68], [0.68, -0.68], [-0.68, 0.68], [0.68, 0.68]].forEach(([ox, oz]) => {
      dummy.position.set(cx + ox, 0.31, cz + oz);
      dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      rivets.setMatrixAt(ri++, dummy.matrix);
    });
  });
  scene.add(rivets);

  const markerGeo = geo('cellMarker', () => new THREE.RingGeometry(0.16, 0.23, 4));
  const markers = new THREE.InstancedMesh(markerGeo, new THREE.MeshBasicMaterial({
    color: 0x6fe8ff, transparent: true, opacity: 0.32,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
  }), floorCells.length);
  floorCells.forEach(([c, r], i) => {
    cellToWorld(c, r, dummy.position);
    dummy.position.y = 0.305;
    dummy.rotation.set(-Math.PI / 2, 0, Math.PI / 4);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    markers.setMatrixAt(i, dummy.matrix);
  });
  dummy.rotation.set(0, 0, 0);
  scene.add(markers);

  /* ---- path as energy conduit: ribbon + edge rails per segment ---- */
  const ribbonMat = stdMat('conduit', {
    color: 0x12384e, roughness: 0.5, metalness: 0.4,
    emissive: 0x0f5a7d, emissiveIntensity: 0.85
  });
  const railMat = new THREE.MeshBasicMaterial({ color: 0x4fe6ff, transparent: true, opacity: 0.9 });
  boardAnim.railMat = railMat;
  SEGMENTS.forEach((seg) => {
    const mid = seg.a.clone().add(seg.b).multiplyScalar(0.5);
    const ang = Math.atan2(seg.b.x - seg.a.x, seg.b.z - seg.a.z);
    const ribbon = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.1, seg.len + 1.45), ribbonMat);
    ribbon.position.set(mid.x, 0.36, mid.z);
    ribbon.rotation.y = ang;
    ribbon.receiveShadow = true;
    scene.add(ribbon);
    [-0.78, 0.78].forEach((off) => {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.16, seg.len + 1.45), railMat);
      rail.position.set(mid.x + Math.cos(ang) * off, 0.4, mid.z - Math.sin(ang) * off);
      rail.rotation.y = ang;
      scene.add(rail);
    });
  });

  /* animated chevrons flowing toward the core (direction cue) */
  const CHEV = 34;
  const chevShape = new THREE.Shape();
  chevShape.moveTo(0, 0.42); chevShape.lineTo(0.34, -0.1); chevShape.lineTo(0.13, -0.1);
  chevShape.lineTo(0.13, -0.38); chevShape.lineTo(-0.13, -0.38); chevShape.lineTo(-0.13, -0.1);
  chevShape.lineTo(-0.34, -0.1); chevShape.closePath();
  const chevGeo = new THREE.ShapeGeometry(chevShape);
  chevGeo.rotateX(Math.PI / 2); /* tip +Y -> +Z travel dir */
  const chevMat = new THREE.MeshBasicMaterial({
    color: 0x8ff4ff, transparent: true, opacity: 0.75,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
  });
  const chevrons = new THREE.InstancedMesh(chevGeo, chevMat, CHEV);
  chevrons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(chevrons);
  boardAnim.chevrons = {
    mesh: chevrons, mat: chevMat, count: CHEV,
    dummy: new THREE.Object3D(), pos: new THREE.Vector3(), dir: new THREE.Vector3()
  };

  /* spawn portal at path entry + core pad ring */
  const entryDir = SEGMENTS[0].b.clone().sub(SEGMENTS[0].a).normalize();
  /* portal at board edge: first waypoint is one cell off-board */
  const spawnPos = PATH_POINTS[0].clone().addScaledVector(entryDir, CELL * 0.55);
  const spawnMat = new THREE.MeshBasicMaterial({ color: 0xff7a4a, transparent: true, opacity: 0.9 });
  boardAnim.spawnMat = spawnMat;
  const portal = new THREE.Group();
  portal.position.set(spawnPos.x, 0, spawnPos.z);
  portal.rotation.y = Math.atan2(entryDir.x, entryDir.z);
  const pylonMat = stdMat('portalPylon', {
    color: 0x4a2c22, roughness: 0.55, metalness: 0.5,
    emissive: 0x8a3410, emissiveIntensity: 0.7
  });
  [-0.95, 0.95].forEach((x) => {
    const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.3, 0.28), pylonMat);
    pylon.position.set(x, 1.15, 0);
    pylon.castShadow = true;
    portal.add(pylon);
    const tip = new THREE.Mesh(new THREE.OctahedronGeometry(0.2, 0), spawnMat);
    tip.position.set(x, 2.5, 0);
    portal.add(tip);
  });
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.24, 0.3), pylonMat);
  lintel.position.y = 2.32;
  portal.add(lintel);
  const portalGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.7, 2.15),
    new THREE.MeshBasicMaterial({
      color: 0xff8a4a, transparent: true, opacity: 0.16,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
    })
  );
  portalGlow.position.y = 1.12;
  portal.add(portalGlow);
  const spawnDisc = new THREE.Mesh(new THREE.CircleGeometry(1.05, 28),
    new THREE.MeshBasicMaterial({
      color: 0xff7a4a, transparent: true, opacity: 0.22,
      blending: THREE.AdditiveBlending, depthWrite: false
    }));
  spawnDisc.rotation.x = -Math.PI / 2;
  spawnDisc.position.y = 0.42;
  portal.add(spawnDisc);
  scene.add(portal);

  const corePad = new THREE.Mesh(new THREE.RingGeometry(1.25, 1.5, 40),
    new THREE.MeshBasicMaterial({
      color: 0x35e6ff, transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
    }));
  corePad.rotation.x = -Math.PI / 2;
  const corePos = cellToWorld(CORE_CELL[0], CORE_CELL[1]);
  corePad.position.set(corePos.x, 0.36, corePos.z);
  scene.add(corePad);
})();

/* ============================ 4b. ENVIRONMENT ============================
   Background dressing only — no gameplay/balance impact. Everything is
   procedural (canvas textures + primitives), deterministic (seeded rand),
   and kept outside the play field so towers/enemies/path stay readable.
   Animated bits are driven by updateEnvironment() from the render loop. */
const envAnim = { stripMat: null, crystalMat: null, beaconMat: null, beamMat: null, dust: null, flow: null };

(function buildEnvironment() {
  let seed = 1337;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const halfW = (COLS * CELL) / 2, halfD = (ROWS * CELL) / 2; /* 16 x 10 */
  const dummy = new THREE.Object3D();

  /* ---- skyline towers: varied silhouettes, lit-window facades, neon trim ----
     Static dressing only (camera is fixed, no parallax). Shared unit
     geometries scaled per part keep draw setup cheap. */
  const FACADE_PALETTES = [
    { top: '#10233c', bot: '#081426', density: 0.40, lit: ['#7fe6ff', '#bdf3ff', '#4fc3ff', '#ffd9a0'] },
    { top: '#12303a', bot: '#0a1c26', density: 0.34, lit: ['#8affd8', '#7fe6ff', '#d8fff2', '#ffe2ae'] },
    { top: '#1e1c42', bot: '#100e2c', density: 0.36, lit: ['#b49aff', '#ff8ad8', '#7fe6ff', '#e6dcff'] },
    { top: '#2a1e38', bot: '#170f24', density: 0.30, lit: ['#ffb84d', '#ff8ad8', '#ffd9a0', '#9ad8ff'] },
    { top: '#122a44', bot: '#0a1a2e', density: 0.38, lit: ['#ffd9a0', '#ffb84d', '#fff3d8', '#7fe6ff'] },
    { top: '#16262f', bot: '#0b1620', density: 0.26, lit: ['#a8d8f0', '#d8ecff', '#7fb8d8', '#ffe2ae'] }
  ];
  function makeFacadeTexture(palette, seedStart) {
    const cv = document.createElement('canvas');
    cv.width = 128; cv.height = 256;
    const g = cv.getContext('2d');
    let s2 = seedStart;
    const r2 = () => (s2 = (s2 * 16807) % 2147483647) / 2147483647;
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, palette.top);
    grad.addColorStop(1, palette.bot);
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 256);
    /* vertical panel seams + a couple of darker service floors */
    g.fillStyle = 'rgba(0,0,0,0.28)';
    for (let x = 0; x <= 128; x += 32) g.fillRect(x, 0, 2, 256);
    const darkFloor = 2 + (r2() * 10 | 0);
    const cols = 8, rows = 15, cw = 128 / cols, ch = 256 / rows;
    for (let row = 0; row < rows; row++) {
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fillRect(0, row * ch, 128, 1.5);
      for (let col = 0; col < cols; col++) {
        const x = col * cw + 3, y = row * ch + 3.5, w = cw - 6, h = ch - 7;
        if (row !== darkFloor && r2() < palette.density) {
          g.globalAlpha = 0.32 + r2() * 0.5;
          g.fillStyle = palette.lit[(r2() * palette.lit.length) | 0];
          g.fillRect(x, y, w, h);
          if (r2() > 0.72) { /* half-lit blind */
            g.globalAlpha = 0.55;
            g.fillStyle = '#0a1626';
            g.fillRect(x, y + h * 0.55, w, h * 0.45);
          }
          g.globalAlpha = 1;
        } else {
          g.fillStyle = `rgba(${34 + r2() * 22 | 0},${58 + r2() * 26 | 0},${88 + r2() * 30 | 0},0.6)`;
          g.fillRect(x, y, w, h);
        }
      }
    }
    /* edge shading so faces read as volumes, not flat cardboard */
    const shade = g.createLinearGradient(0, 0, 128, 0);
    shade.addColorStop(0, 'rgba(0,0,0,0.42)');
    shade.addColorStop(0.18, 'rgba(0,0,0,0)');
    shade.addColorStop(0.82, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.42)');
    g.fillStyle = shade;
    g.fillRect(0, 0, 128, 256);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    return tex;
  }
  const facadeTex = FACADE_PALETTES.map((p, i) => makeFacadeTexture(p, 991 + i * 733));
  const facadeMatCache = new Map();
  function facadeMats(paletteIdx, w, h) {
    /* repeat windows so they stay window-sized on big/tall faces */
    const rx = w > 3.6 ? 2 : 1;
    const ry = h > 8 ? 2 : 1;
    const key = paletteIdx + ':' + rx + 'x' + ry;
    let mats = facadeMatCache.get(key);
    if (!mats) {
      const tex = facadeTex[paletteIdx].clone();
      tex.repeat.set(rx, ry);
      tex.needsUpdate = true;
      const side = new THREE.MeshStandardMaterial({
        map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.45,
        roughness: 0.82, metalness: 0.25
      });
      mats = [side, side, roofMat, roofMat, side, side];
      facadeMatCache.set(key, mats);
    }
    return mats;
  }
  const roofMat = stdMat('roof', { color: 0x14243c, roughness: 0.85, metalness: 0.35, emissive: 0x0d2440, emissiveIntensity: 0.55 });
  const roofMat2 = stdMat('roof2', { color: 0x221a3d, roughness: 0.85, metalness: 0.35, emissive: 0x1a1440, emissiveIntensity: 0.55 });
  const plinthMat = stdMat('plinth', { color: 0x0c1a2c, roughness: 0.9, metalness: 0.3, emissive: 0x0a2036, emissiveIntensity: 0.45 });
  const NEON_COLORS = [0x2ad4ff, 0xff3d9a, 0xffb84d, 0x8a6bff, 0x3dffb0];
  const neonMats = NEON_COLORS.map((c, i) => stdMat('neon' + i, {
    color: 0x101418, roughness: 0.4, metalness: 0.2,
    emissive: c, emissiveIntensity: 0.95
  }));
  envAnim.neonMats = neonMats;
  envAnim.stripMat = neonMats[0];
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff4a63, transparent: true, opacity: 0.9 });
  envAnim.beaconMat = beaconMat;
  const beaconGeo = geo('beacon', () => new THREE.SphereGeometry(0.14, 8, 8));
  const unitBox = geo('unitBox', () => new THREE.BoxGeometry(1, 1, 1));
  const unitCyl = geo('unitCyl', () => new THREE.CylinderGeometry(0.5, 0.5, 1, 10));
  const taperGeo = geo('taper', () => new THREE.CylinderGeometry(0.34, 0.5, 1, 4));
  const pyramidGeo = geo('pyramid', () => new THREE.ConeGeometry(0.72, 1, 4));

  function addPart(parent, geometry, material, sx, sy, sz, x, y, z, ry = 0) {
    const m = new THREE.Mesh(geometry, material);
    m.scale.set(sx, sy, sz);
    m.position.set(x, y, z);
    if (ry) m.rotation.y = ry;
    parent.add(m);
    return m;
  }

  /* back skyline in two depth layers + low side buildings;
     front (camera side) stays clear so the board is never crowded */
  const towers = [];
  const BUILDINGS = 42;
  for (let i = 0; i < BUILDINGS; i++) {
    const back = i < 30;
    const far = back && rand() > 0.55;
    let x, z, w, d, h;
    if (back) {
      x = -halfW - 14 + rand() * (halfW * 2 + 28);
      z = far ? -(halfD + 10 + rand() * 5) : -(halfD + 5 + rand() * 4);
      h = far ? 3.5 + rand() * 3.5 : 2.6 + rand() * 3.2;
      w = 1.8 + rand() * (far ? 2.8 : 2.2);
      d = 1.8 + rand() * 2.4;
    } else {
      x = (rand() > 0.5 ? 1 : -1) * (halfW + 8 + rand() * 9);
      z = -halfD - 4 + rand() * (halfD * 1.6);
      h = 1.8 + rand() * 3.4;
      w = 1.6 + rand() * 2.2;
      d = 1.6 + rand() * 2.2;
    }
    const palette = (rand() * FACADE_PALETTES.length) | 0;
    const neon = neonMats[(rand() * neonMats.length) | 0];
    const roof = rand() > 0.5 ? roofMat : roofMat2;
    const gTower = new THREE.Group();
    gTower.position.set(x, -0.3, z);
    gTower.rotation.y = (rand() - 0.5) * 0.1;
    scene.add(gTower);

    /* plinth + glowing base line ground the building */
    addPart(gTower, unitBox, plinthMat, w * 1.14, 0.4, d * 1.14, 0, 0.2, 0);

    const shape = rand();
    let topY = h, topW = w, topD = d;
    if (shape < 0.34) {
      /* stepped: 2-3 shrinking tiers */
      const tiers = h > 6 && rand() > 0.45 ? 3 : 2;
      let y = 0, tw = w, td = d, remain = h;
      for (let t = 0; t < tiers; t++) {
        const th = t === tiers - 1 ? remain : h * (0.42 + rand() * 0.18);
        addPart(gTower, unitBox, facadeMats(palette, tw, th), tw, th, td, 0, y + th / 2, 0);
        /* neon ledge where the tier steps in */
        if (t < tiers - 1) addPart(gTower, unitBox, neon, tw * 0.96, 0.08, 0.08, 0, y + th, td / 2 + 0.04);
        y += th; remain -= th;
        tw *= 0.74 + rand() * 0.1; td *= 0.74 + rand() * 0.1;
        topW = tw; topD = td;
      }
      topY = h;
    } else if (shape < 0.54) {
      /* tapered slab (4-sided frustum, flat faces to camera) */
      const body = addPart(gTower, taperGeo, facadeMats(palette, w, h)[4],
        w * 1.42, h, d * 1.42, 0, h / 2, 0, Math.PI / 4);
      body.material = facadeMats(palette, w, h)[4];
      topW = w * 0.68; topD = d * 0.68;
      addPart(gTower, unitBox, roof, topW * 1.06, 0.22, topD * 1.06, 0, h + 0.08, 0);
      topY = h + 0.19;
    } else if (shape < 0.76) {
      /* main slab + shorter side wing (L silhouette) */
      addPart(gTower, unitBox, facadeMats(palette, w, h), w, h, d, 0, h / 2, 0);
      const wingW = w * (0.42 + rand() * 0.2), wingH = h * (0.5 + rand() * 0.25);
      const sideSign = rand() > 0.5 ? 1 : -1;
      addPart(gTower, unitBox, facadeMats((palette + 2) % FACADE_PALETTES.length, wingW, wingH),
        wingW, wingH, d * 0.82, sideSign * (w / 2 + wingW / 2 - 0.06), wingH / 2, (rand() - 0.5) * 0.4);
      addPart(gTower, unitBox, roof, wingW * 1.04, 0.18, d * 0.86,
        sideSign * (w / 2 + wingW / 2 - 0.06), wingH + 0.06, 0);
    } else {
      /* crowned slab: inset crown block or pyramid cap */
      const bodyH = h * 0.86;
      addPart(gTower, unitBox, facadeMats(palette, w, bodyH), w, bodyH, d, 0, bodyH / 2, 0);
      if (rand() > 0.5) {
        topW = w * 0.62; topD = d * 0.62;
        addPart(gTower, unitBox, facadeMats(palette, topW, h - bodyH), topW, h - bodyH, topD, 0, bodyH + (h - bodyH) / 2, 0);
        addPart(gTower, unitBox, neon, w * 0.97, 0.09, 0.09, 0, bodyH, d / 2 + 0.04);
      } else {
        const capH = Math.min(1.5, h * 0.22);
        addPart(gTower, pyramidGeo, roof, w * 1.02, capH, d * 1.02, 0, bodyH + capH / 2, 0, Math.PI / 4);
        topW = w * 0.3; topD = d * 0.3;
        topY = bodyH + capH;
      }
    }

    /* neon corner spine + crown line (front face) */
    const spineX = (rand() > 0.5 ? 1 : -1) * (w / 2 - 0.05);
    addPart(gTower, unitBox, neon, 0.07, h * 0.9, 0.07, spineX, h * 0.47, d / 2 + 0.04);
    if (rand() > 0.72) {
      addPart(gTower, unitBox, neon, 0.07, h * 0.9, 0.07, -spineX, h * 0.47, d / 2 + 0.04);
    }
    addPart(gTower, unitBox, neon, Math.min(w, topW * 1.5) * 0.94, 0.09, 0.09, 0, Math.min(topY, h) - 0.12, d / 2 + 0.04);
    /* one mid-height light band on taller towers */
    if (h > 4.2 && rand() > 0.45) {
      addPart(gTower, unitBox, neon, w * 0.92, 0.07, 0.07, 0, h * (0.35 + rand() * 0.3), d / 2 + 0.04);
    }

    /* rooftop detail: AC block, tank, or antenna + beacon */
    const roofRoll = rand();
    if (h > 5.2 || roofRoll > 0.78) {
      const mastH = 0.9 + rand() * 1.1;
      addPart(gTower, unitCyl, roof, 0.07, mastH, 0.07, 0, topY + mastH / 2, 0);
      const beacon = new THREE.Mesh(beaconGeo, beaconMat);
      beacon.position.set(0, topY + mastH + 0.08, 0);
      gTower.add(beacon);
    } else if (roofRoll > 0.42) {
      addPart(gTower, unitCyl, roof, Math.min(topW, 1.1), 0.55, Math.min(topD, 1.1),
        (rand() - 0.5) * topW * 0.4, topY + 0.26, (rand() - 0.5) * topD * 0.4);
    } else if (roofRoll > 0.15) {
      addPart(gTower, unitBox, plinthMat, topW * 0.5, 0.42, topD * 0.5,
        (rand() - 0.5) * topW * 0.35, topY + 0.2, (rand() - 0.5) * topD * 0.35);
    }
    towers.push({ x, z, w, d, h: topY - 0.3 });
  }

  /* ---- distant ridge: flattened 4-sided cones behind the skyline ---- */
  const ridgeMat = stdMat('ridge', {
    color: 0x14263f, roughness: 1, metalness: 0.05,
    emissive: 0x10233d, emissiveIntensity: 0.65, flatShading: true
  });
  const ridgeMat2 = stdMat('ridge2', {
    color: 0x1b1e3d, roughness: 1, metalness: 0.05,
    emissive: 0x1a1440, emissiveIntensity: 0.6, flatShading: true
  });
  for (let i = 0; i < 16; i++) {
    const h = 3 + rand() * 4.5;
    const r = 4.5 + rand() * 5;
    const peak = new THREE.Mesh(geo('peak' + i, () => new THREE.ConeGeometry(r, h, 4)), i % 2 ? ridgeMat : ridgeMat2);
    peak.position.set(-42 + i * 5.6 + (rand() - 0.5) * 3, h / 2 - 0.5, -(halfD + 13 + rand() * 4));
    peak.rotation.y = rand() * Math.PI;
    peak.scale.z = 0.55;
    scene.add(peak);
  }

  /* ---- data beams rising from a few skyline towers ---- */
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x35e6ff, transparent: true, opacity: 0.10,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false
  });
  envAnim.beamMat = beamMat;
  towers.filter(t => t.h > 6.5).slice(0, 7).forEach((t, i) => {
    const beam = new THREE.Mesh(geo('beam' + i, () => new THREE.CylinderGeometry(0.16, 0.42, 15, 8, 1, true)), beamMat);
    beam.position.set(t.x, t.h + 7, t.z);
    scene.add(beam);
  });

  /* scatter helper: point outside the board rect (with margin), front kept low */
  function scatterPoint(margin, frontMaxZ) {
    for (let tries = 0; tries < 24; tries++) {
      const x = (rand() - 0.5) * 62;
      const z = -26 + rand() * (26 + frontMaxZ);
      if (Math.abs(x) > halfW + margin || z < -(halfD + margin) || z > halfD + margin) return [x, z];
    }
    return [halfW + margin + 2, -halfD - margin - 2];
  }

  /* ---- glowing crystals (instanced, clustered) ---- */
  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0x1c5a78, roughness: 0.25, metalness: 0.1, flatShading: true,
    emissive: 0x1e9fd8, emissiveIntensity: 1.15
  });
  envAnim.crystalMat = crystalMat;
  const CRYSTALS = 90;
  const crystalMesh = new THREE.InstancedMesh(
    geo('crystal', () => new THREE.OctahedronGeometry(0.5, 0)), crystalMat, CRYSTALS);
  const cTint = new THREE.Color();
  for (let i = 0; i < CRYSTALS; i++) {
    const cluster = i % 18 === 0 ? scatterPoint(1.6, 15) : null;
    if (cluster) scatterPoint.last = cluster;
    const base = scatterPoint.last || scatterPoint(1.6, 15);
    const x = base[0] + (rand() - 0.5) * 2.6;
    const z = base[1] + (rand() - 0.5) * 2.6;
    const s = 0.5 + rand() * 1.35;
    dummy.position.set(x, s * 0.55, z);
    dummy.rotation.set((rand() - 0.5) * 0.55, rand() * Math.PI, (rand() - 0.5) * 0.55);
    dummy.scale.set(s * 0.55, s * (1.3 + rand() * 1.1), s * 0.55);
    dummy.updateMatrix();
    crystalMesh.setMatrixAt(i, dummy.matrix);
    const magenta = rand() > 0.82;
    crystalMesh.setColorAt(i, magenta ? cTint.setRGB(1.5, 0.45, 1.1) : cTint.setRGB(0.7, 1.15, 1.5));
  }
  dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
  scene.add(crystalMesh);

  /* ---- rocks (instanced) ---- */
  const rockMat = stdMat('rock', {
    color: 0x24344a, roughness: 1, metalness: 0.05, flatShading: true,
    emissive: 0x0c1828, emissiveIntensity: 0.5
  });
  const ROCKS = 70;
  const rockMesh = new THREE.InstancedMesh(
    geo('rock', () => new THREE.DodecahedronGeometry(0.55, 0)), rockMat, ROCKS);
  rockMesh.receiveShadow = true;
  for (let i = 0; i < ROCKS; i++) {
    const [x, z] = scatterPoint(1.2, 16);
    const s = 0.3 + rand() * 1.0;
    dummy.position.set(x, s * 0.28, z);
    dummy.rotation.set(rand() * 3, rand() * 3, rand() * 3);
    dummy.scale.set(s, s * (0.55 + rand() * 0.5), s);
    dummy.updateMatrix();
    rockMesh.setMatrixAt(i, dummy.matrix);
    const k = 0.75 + rand() * 0.6;
    rockMesh.setColorAt(i, cTint.setRGB(k * 0.95, k, k * 1.12));
  }
  dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
  scene.add(rockMesh);

  /* ---- monolith pillars with glowing core slit, framing the board ---- */
  const pillarMat = stdMat('pillar', {
    color: 0x16263c, roughness: 0.7, metalness: 0.45, flatShading: true,
    emissive: 0x0d2138, emissiveIntensity: 0.6
  });
  const slitMat = stdMat('slit', {
    color: 0x0d3b4a, roughness: 0.4, metalness: 0.2,
    emissive: 0x35e6ff, emissiveIntensity: 1.6
  });
  const pillarSpots = [
    [-halfW - 2.6, -halfD - 2.2], [halfW + 2.6, -halfD - 2.2],
    [-halfW - 2.6, halfD + 1.6], [halfW + 2.6, halfD + 1.6],
    [-halfW - 3.4, 0], [halfW + 3.4, 0],
    [-7, -halfD - 3.0], [7, -halfD - 3.0]
  ];
  pillarSpots.forEach(([x, z], i) => {
    const h = 2.6 + rand() * 2.2;
    const pillar = new THREE.Mesh(geo('pillar' + i, () => new THREE.CylinderGeometry(0.42, 0.62, h, 6)), pillarMat);
    pillar.position.set(x, h / 2 - 0.15, z);
    pillar.rotation.y = rand() * Math.PI;
    pillar.castShadow = true;
    scene.add(pillar);
    const slit = new THREE.Mesh(geo('slit' + i, () => new THREE.BoxGeometry(0.1, h * 0.72, 0.1)), slitMat);
    slit.position.set(0, 0.05, 0.48);
    pillar.add(slit);
    const tip = new THREE.Mesh(beaconGeo, beaconMat);
    tip.position.set(x, h - 0.02, z);
    scene.add(tip);
  });

  /* ---- glowing frame around the play field ---- */
  const frameMat = stdMat('frame', {
    color: 0x0d3b4a, roughness: 0.4, metalness: 0.3,
    emissive: 0x1e9fd8, emissiveIntensity: 1.15
  });
  const fw = halfW + 0.85, fd = halfD + 0.85;
  [[0, -fd, fw * 2, 0.14], [0, fd, fw * 2, 0.14], [-fw, 0, 0.14, fd * 2], [fw, 0, 0.14, fd * 2]]
    .forEach(([x, z, w, d], i) => {
      const bar = new THREE.Mesh(geo('frame' + i, () => new THREE.BoxGeometry(w, 0.16, d)), frameMat);
      bar.position.set(x, 0.02, z);
      scene.add(bar);
    });

  /* ---- drifting dust motes ---- */
  const DUST = 240;
  const dustPos = new Float32Array(DUST * 3);
  const dustSeed = new Float32Array(DUST * 2);
  for (let i = 0; i < DUST; i++) {
    dustPos[i * 3] = (rand() - 0.5) * 58;
    dustPos[i * 3 + 1] = 0.4 + rand() * 7.5;
    dustPos[i * 3 + 2] = -24 + rand() * 42;
    dustSeed[i * 2] = rand() * Math.PI * 2;
    dustSeed[i * 2 + 1] = 0.25 + rand() * 0.7;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    color: 0x9fd8ff, size: 0.13, transparent: true, opacity: 0.5,
    blending: THREE.AdditiveBlending, depthWrite: false
  }));
  scene.add(dust);
  envAnim.dust = { points: dust, base: dustPos.slice(), seed: dustSeed, count: DUST };

  /* ---- energy flow markers gliding along the path (direction cue) ---- */
  const FLOW = 42;
  const flowMesh = new THREE.InstancedMesh(
    geo('flow', () => new THREE.OctahedronGeometry(0.17, 0)),
    new THREE.MeshBasicMaterial({
      color: 0x6ff2ff, transparent: true, opacity: 0.75,
      blending: THREE.AdditiveBlending, depthWrite: false
    }),
    FLOW
  );
  flowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(flowMesh);
  envAnim.flow = { mesh: flowMesh, count: FLOW, dummy: new THREE.Object3D(), pos: new THREE.Vector3(), dir: new THREE.Vector3() };
})();

let envTime = 0;
function updateEnvironment(dt) {
  envTime += dt;
  const t = envTime;
  if (envAnim.neonMats) envAnim.neonMats.forEach((m, i) => { m.emissiveIntensity = 0.92 + Math.sin(t * 1.7 + i * 1.3) * 0.2; });
  if (envAnim.crystalMat) envAnim.crystalMat.emissiveIntensity = 1.1 + Math.sin(t * 2.1) * 0.28;
  if (envAnim.beaconMat) envAnim.beaconMat.opacity = (Math.sin(t * 2.6) > 0.25) ? 0.95 : 0.12;
  if (envAnim.beamMat) envAnim.beamMat.opacity = 0.085 + Math.sin(t * 1.3) * 0.035;
  const dust = envAnim.dust;
  if (dust) {
    const arr = dust.points.geometry.attributes.position.array;
    for (let i = 0; i < dust.count; i++) {
      const ph = dust.seed[i * 2], sp = dust.seed[i * 2 + 1];
      arr[i * 3] = dust.base[i * 3] + Math.sin(t * sp + ph) * 1.1 + ((t * 0.35 * sp + ph) % 4) - 2;
      arr[i * 3 + 1] = dust.base[i * 3 + 1] + Math.sin(t * sp * 0.8 + ph * 2) * 0.45;
      arr[i * 3 + 2] = dust.base[i * 3 + 2] + Math.cos(t * sp * 0.6 + ph) * 0.8;
    }
    dust.points.geometry.attributes.position.needsUpdate = true;
  }
  /* phase 15: conduit chevrons flow toward the core; rails/spawn pulse */
  const chev = boardAnim.chevrons;
  if (chev) {
    const spacing = PATH_LENGTH / chev.count;
    const offset = (t * 2.6) % spacing;
    for (let i = 0; i < chev.count; i++) {
      samplePath(i * spacing + offset, chev.pos, chev.dir);
      chev.dummy.position.set(chev.pos.x, 0.43, chev.pos.z);
      chev.dummy.rotation.set(0, Math.atan2(chev.dir.x, chev.dir.z), 0);
      const s = 0.9 + Math.sin(t * 5 + i * 0.9) * 0.12;
      chev.dummy.scale.set(s, 1, s);
      chev.dummy.updateMatrix();
      chev.mesh.setMatrixAt(i, chev.dummy.matrix);
    }
    chev.mesh.instanceMatrix.needsUpdate = true;
    chev.mat.opacity = 0.62 + Math.sin(t * 3.2) * 0.16;
  }
  if (boardAnim.railMat) boardAnim.railMat.opacity = 0.78 + Math.sin(t * 2.4) * 0.18;
  if (boardAnim.spawnMat) boardAnim.spawnMat.opacity = 0.72 + Math.sin(t * 4.2) * 0.26;
  const flow = envAnim.flow;
  if (flow) {
    const spacing = PATH_LENGTH / flow.count;
    const offset = (t * 3.2) % spacing;
    for (let i = 0; i < flow.count; i++) {
      const d = i * spacing + offset;
      samplePath(d, flow.pos, flow.dir);
      flow.dummy.position.set(flow.pos.x, 0.5 + Math.sin(t * 4 + i) * 0.03, flow.pos.z);
      flow.dummy.rotation.set(0, Math.atan2(flow.dir.x, flow.dir.z), 0);
      flow.dummy.scale.set(0.65, 0.4, 1.9);
      flow.dummy.updateMatrix();
      flow.mesh.setMatrixAt(i, flow.dummy.matrix);
    }
    flow.mesh.instanceMatrix.needsUpdate = true;
  }
}

/* ---- data core ---- */
const coreGroup = new THREE.Group();
coreGroup.position.copy(cellToWorld(CORE_CELL[0], CORE_CELL[1]));
coreGroup.position.y = 0.3; /* phase 15: sit on raised tile plate */
scene.add(coreGroup);

/* Phase 12 core rebuild: the old plain teal octahedron in an open shell
   with a white-blown ring read as a blob up close. Now: tiered bright base
   with corner pylons, segmented armor shell with gaps, faceted orb with
   edge lines + white-hot center, tilted orbit ring, faint energy beam. */
const coreGlowMat = new THREE.MeshStandardMaterial({
  color: 0x19c8ee, emissive: 0x14b8e0, emissiveIntensity: 1.9,
  roughness: 0.2, metalness: 0.1, flatShading: true
});
const coreShellMat = new THREE.MeshStandardMaterial({
  color: 0x2c5a78, roughness: 0.38, metalness: 0.55,
  emissive: 0x0d7a99, emissiveIntensity: 0.5, flatShading: true
});
const coreBaseMat = stdMat('coreBase', {
  color: 0x33506b, roughness: 0.5, metalness: 0.55,
  emissive: 0x0e4a66, emissiveIntensity: 0.45
});
const coreTrimMat = stdMat('coreTrim', {
  color: 0x14b6e8, emissive: 0x0f9fd4, emissiveIntensity: 1.2,
  roughness: 0.3, metalness: 0.2
});

/* tiered octagonal base with saturated trim rings (not white) */
const coreBase = new THREE.Mesh(new THREE.CylinderGeometry(1.02, 1.24, 0.34, 8), coreBaseMat);
coreBase.position.y = 0.17;
coreBase.castShadow = true;
coreBase.receiveShadow = true;
coreGroup.add(coreBase);
const coreBaseTop = new THREE.Mesh(new THREE.CylinderGeometry(0.78, 0.95, 0.26, 8), coreShellMat);
coreBaseTop.position.y = 0.46;
coreBaseTop.castShadow = true;
coreGroup.add(coreBaseTop);
const coreTrim = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.04, 6, 32), coreTrimMat);
coreTrim.rotation.x = -Math.PI / 2;
coreTrim.position.y = 0.35;
coreGroup.add(coreTrim);
const coreDisc = new THREE.Mesh(
  new THREE.CircleGeometry(1.28, 32),
  new THREE.MeshBasicMaterial({ color: 0x14b6e8, transparent: true, opacity: 0.3, depthWrite: false })
);
coreDisc.rotation.x = -Math.PI / 2;
coreDisc.position.y = 0.03;
coreGroup.add(coreDisc);

/* four corner pylons leaning in toward the orb, glowing tips */
for (let i = 0; i < 4; i++) {
  const a = i * Math.PI / 2 + Math.PI / 4;
  const px = Math.sin(a) * 0.92, pz = Math.cos(a) * 0.92;
  const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.15, 0.16), coreShellMat);
  pylon.position.set(px, 0.85, pz);
  pylon.rotation.set(Math.cos(a) * 0.22, a, -Math.sin(a) * 0.22);
  pylon.castShadow = true;
  coreGroup.add(pylon);
  const tip = new THREE.Mesh(new THREE.OctahedronGeometry(0.09, 0), coreGlowMat);
  tip.position.set(Math.sin(a) * 0.8, 1.48, Math.cos(a) * 0.8);
  coreGroup.add(tip);
}

/* main ring around the shell waist */
const coreRing = new THREE.Mesh(new THREE.TorusGeometry(0.92, 0.055, 6, 32), coreTrimMat);
coreRing.rotation.x = -Math.PI / 2;
coreRing.position.y = 0.72;
coreGroup.add(coreRing);

/* segmented armor shell: six angled panels with gaps so the orb shows
   through; the whole shell counter-rotates slowly against the orb */
const coreShell = new THREE.Group();
coreShell.position.y = 1.42;
for (let i = 0; i < 6; i++) {
  const a = i * Math.PI / 3;
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.52, 1.05, 0.09), coreShellMat);
  panel.position.set(Math.sin(a) * 0.72, 0, Math.cos(a) * 0.72);
  panel.rotation.set(0.16, a, 0);
  panel.castShadow = true;
  coreShell.add(panel);
  const strip = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.8, 0.03), coreGlowMat);
  strip.position.set(Math.sin(a) * 0.78, 0, Math.cos(a) * 0.78);
  strip.rotation.set(0.16, a, 0);
  coreShell.add(strip);
}
const shellTop = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.045, 6, 28), coreTrimMat);
shellTop.rotation.x = -Math.PI / 2;
shellTop.position.y = 0.58;
coreShell.add(shellTop);
const shellBottom = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.045, 6, 28), coreTrimMat);
shellBottom.rotation.x = -Math.PI / 2;
shellBottom.position.y = -0.58;
coreShell.add(shellBottom);
/* tilted orbit ring with nodes, rides the shell rotation */
const coreOrbit = new THREE.Group();
coreOrbit.rotation.x = 1.05;
const orbitRing = new THREE.Mesh(new THREE.TorusGeometry(0.98, 0.03, 5, 36), coreGlowMat);
coreOrbit.add(orbitRing);
for (let i = 0; i < 3; i++) {
  const a = i * Math.PI * 2 / 3;
  const node = new THREE.Mesh(new THREE.OctahedronGeometry(0.08, 0), coreGlowMat);
  node.position.set(Math.sin(a) * 0.98, Math.cos(a) * 0.98, 0);
  coreOrbit.add(node);
}
coreShell.add(coreOrbit);
coreGroup.add(coreShell);

/* faceted orb with defined edges and a white-hot center */
const coreOrb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.54, 0), coreGlowMat);
coreOrb.position.y = 1.42;
coreOrb.castShadow = true;
const coreEdges = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.55, 0)),
  new THREE.LineBasicMaterial({ color: 0xd9f8ff, transparent: true, opacity: 0.75 })
);
coreOrb.add(coreEdges);
const coreInner = new THREE.Mesh(
  new THREE.OctahedronGeometry(0.27, 0),
  stdMat('coreInner', { color: 0xffffff, emissive: 0xeaf9ff, emissiveIntensity: 1.7, roughness: 0.2, flatShading: true })
);
coreOrb.add(coreInner);
coreGroup.add(coreOrb);

/* faint vertical energy beam above the core */
const coreBeam = new THREE.Mesh(
  new THREE.CylinderGeometry(0.09, 0.2, 3.4, 10, 1, true),
  new THREE.MeshBasicMaterial({
    color: 0x35e6ff, transparent: true, opacity: 0.14,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
  })
);
coreBeam.position.y = 3.6;
coreGroup.add(coreBeam);

const coreLight = new THREE.PointLight(0x35e6ff, 2.2, 16, 2);
coreLight.position.y = 1.6;
coreGroup.add(coreLight);

/* ---- hover highlight: fill + bright corner frame (phase 15) ---- */
const hoverMesh = new THREE.Group();
const hoverFillMat = new THREE.MeshBasicMaterial({
  color: 0x4fe6ff, transparent: true, opacity: 0.18, depthWrite: false
});
const hoverFrameMat = new THREE.MeshBasicMaterial({ color: 0x4fe6ff, transparent: true, opacity: 0.95 });
const hoverFill = new THREE.Mesh(new THREE.BoxGeometry(CELL * 0.92, 0.06, CELL * 0.92), hoverFillMat);
hoverMesh.add(hoverFill);
[[-0.86, -0.86], [0.86, -0.86], [-0.86, 0.86], [0.86, 0.86]].forEach(([x, z]) => {
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.34, 0.11), hoverFrameMat);
  post.position.set(x, 0.17, z);
  hoverMesh.add(post);
});
[[0, -0.86, CELL * 0.92, 0.09], [0, 0.86, CELL * 0.92, 0.09],
 [-0.86, 0, 0.09, CELL * 0.92], [0.86, 0, 0.09, CELL * 0.92]].forEach(([x, z, w, d]) => {
  const edge = new THREE.Mesh(new THREE.BoxGeometry(w, 0.07, d), hoverFrameMat);
  edge.position.set(x, 0.05, z);
  hoverMesh.add(edge);
});
hoverMesh.visible = false;
scene.add(hoverMesh);

/* ============================ 5. AUDIO ============================ */

/* Procedural WebAudio only — no external files. Layered synthesis per event,
   master compressor/limiter, per-sound throttling so massed fire stays clean,
   ambient pad + bass pulse that lifts during waves. Mute (M) ramps master. */
const Audio = (() => {
  let ctx = null;
  let master = null;   // master gain -> compressor -> destination
  let sfxBus = null;
  let musicBus = null;
  let muted = false;
  let noiseBuffer = null;
  let ambient = null;
  let ambientOn = false;
  let seqTimer = null;
  let seqStep = 0;
  let nextStepTime = 0;
  let scheduledNotes = 0;
  let currentChord = 'Am';
  let waveActive = false;
  let bossActive = false;
  const lastPlay = {}; // throttle timestamps per key

  function resumeCtx() {
    try { if (ctx && ctx.state === 'suspended') { const r = ctx.resume(); if (r && r.catch) r.catch(() => {}); } } catch (e) { /* ignore */ }
  }

  function init() {
    try {
      if (ctx) { resumeCtx(); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 10;
      comp.attack.value = 0.003;
      comp.release.value = 0.18;
      comp.connect(ctx.destination);
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.95;
      master.connect(comp);
      sfxBus = ctx.createGain(); sfxBus.gain.value = 1.0; sfxBus.connect(master);
      musicBus = ctx.createGain(); musicBus.gain.value = 1.0; musicBus.connect(master);
      resumeCtx();

      const len = Math.floor(ctx.sampleRate * 1.2);
      noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      let brown = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        brown = (brown + 0.02 * white) / 1.02; // soften into rumble-friendly noise
        data[i] = white * 0.55 + brown * 2.2;
      }
    } catch (e) {
      ctx = null; master = null; sfxBus = null; musicBus = null; noiseBuffer = null;
    }
  }

  /* returns false when this key fired too recently (massed-fire guard) */
  function throttle(key, minGap) {
    if (!ctx) return false;
    const t = ctx.currentTime;
    if (lastPlay[key] !== undefined && t - lastPlay[key] < minGap) return false;
    lastPlay[key] = t;
    return true;
  }

  function tone(freq, dur, type, gain, slideTo, delay = 0, bus) {
    if (!ctx || muted) return;
    try {
      const t = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.035, dur * 0.4));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g).connect(bus || sfxBus);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    } catch (e) { /* audio failure must never break the game */ }
  }

  function noise(dur, gain, filterFreq, q = 1, type = 'bandpass', delay = 0, sweepTo = 0) {
    if (!ctx || muted || !noiseBuffer) return;
    try {
      const t = ctx.currentTime + delay;
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;
      src.playbackRate.value = 0.85 + Math.random() * 0.3;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.setValueAtTime(filterFreq, t);
      if (sweepTo) f.frequency.exponentialRampToValueAtTime(Math.max(30, sweepTo), t + dur);
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f).connect(g).connect(sfxBus);
      src.start(t, Math.random() * 0.5);
      src.stop(t + dur + 0.03);
    } catch (e) { /* ignore */ }
  }

  /* sub thump: pitch-dropping sine, the weight under booms and core hits */
  function thump(freq, dur, gain, delay = 0) {
    tone(freq, dur, 'sine', gain, Math.max(24, freq * 0.38), delay);
  }

  /* Phase 44 (Ramzi: the calm ambient did not fit the game): neon-defense
     synthwave sequencer, fully procedural. 116 BPM, Am-F-C-G progression,
     driving eighth-note bass, minor-key arpeggio, detuned pad chords,
     four-on-the-floor kick + offbeat hats in waves. Intensity: 0 idle
     (pad + sparse bass/arp), 1 wave (full drive), 2 boss (16th arp/bass
     accents, brighter pad filter). Normal loudness via master/compressor;
     soft triangle/sine arp + lowpassed saws keep it non-piercing. */
  const MUSIC_BPM = 116;
  const STEP_DUR = 60 / MUSIC_BPM / 4; // 16th note
  const CHORDS = [
    { name: 'Am', root: 55.0,  pad: [220.0, 261.63, 329.63], arp: [440.0, 523.25, 659.25, 523.25] },
    { name: 'F',  root: 43.65, pad: [174.61, 220.0, 261.63], arp: [349.23, 440.0, 523.25, 440.0] },
    { name: 'C',  root: 65.41, pad: [261.63, 329.63, 392.0], arp: [392.0, 523.25, 659.25, 523.25] },
    { name: 'G',  root: 49.0,  pad: [196.0, 246.94, 293.66], arp: [392.0, 493.88, 587.33, 493.88] },
  ];
  function musicIntensity() { return bossActive ? 2 : waveActive ? 1 : 0; }

  function noteAt(freq, time, dur, type, gain, filterFreq, detune = 0) {
    try {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, time);
      osc.detune.value = detune;
      g.gain.setValueAtTime(0.0001, time);
      g.gain.exponentialRampToValueAtTime(gain, time + Math.min(0.04, dur * 0.35));
      g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      if (filterFreq) {
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass'; f.frequency.value = filterFreq; f.Q.value = 0.4;
        osc.connect(f).connect(g);
      } else osc.connect(g);
      g.connect(ambient.g);
      osc.start(time);
      osc.stop(time + dur + 0.05);
      scheduledNotes++;
    } catch (e) { /* ignore */ }
  }

  function drumAt(time, kind, gain) {
    try {
      if (kind === 'kick') {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(130, time);
        osc.frequency.exponentialRampToValueAtTime(42, time + 0.16);
        g.gain.setValueAtTime(gain, time);
        g.gain.exponentialRampToValueAtTime(0.0001, time + 0.2);
        osc.connect(g).connect(ambient.g);
        osc.start(time); osc.stop(time + 0.24);
      } else if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer; src.loop = true;
        const f = ctx.createBiquadFilter();
        f.type = kind === 'hat' ? 'highpass' : 'bandpass';
        f.frequency.value = kind === 'hat' ? 6500 : 1700;
        f.Q.value = 0.8;
        const g = ctx.createGain();
        const dur = kind === 'hat' ? 0.05 : 0.13;
        g.gain.setValueAtTime(gain, time);
        g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
        src.connect(f).connect(g).connect(ambient.g);
        src.start(time, Math.random() * 0.4);
        src.stop(time + dur + 0.03);
      }
      scheduledNotes++;
    } catch (e) { /* ignore */ }
  }

  function scheduleStep(step, time) {
    const chord = CHORDS[Math.floor(step / 16) % CHORDS.length];
    currentChord = chord.name;
    const pos = step % 16;
    const inten = musicIntensity();
    const barDur = STEP_DUR * 16;
    // pad chord at bar start: detuned saw pair per note, soft lowpass
    if (pos === 0) {
      const cutoff = inten === 2 ? 1500 : inten === 1 ? 1150 : 800;
      chord.pad.forEach((f) => {
        noteAt(f, time, barDur + 0.15, 'sawtooth', 0.02, cutoff, -7);
        noteAt(f, time, barDur + 0.15, 'sawtooth', 0.02, cutoff, 7);
        noteAt(f / 2, time, barDur + 0.15, 'triangle', 0.028, 600);
      });
    }
    // driving bass: eighth notes, octave lift on the turnaround
    if (pos % 2 === 0) {
      const oct = (pos === 6 || pos === 14) ? 2 : 1;
      const bg = inten === 2 ? 0.17 : inten === 1 ? 0.15 : 0.1;
      noteAt(chord.root * oct, time, 0.24, 'sawtooth', bg, 520);
      noteAt(chord.root * oct, time, 0.24, 'sine', bg * 0.75, 0);
    } else if (inten === 2) {
      noteAt(chord.root, time, 0.12, 'sawtooth', 0.055, 460); // boss 16th ghost bass
    }
    // drums
    if (inten >= 1) {
      if (pos % 4 === 0) drumAt(time, 'kick', 0.2);
      if (pos % 4 === 2) drumAt(time, 'hat', 0.026);
      if (pos === 4 || pos === 12) drumAt(time, 'clap', 0.034);
      if (inten === 2 && pos % 2 === 1) drumAt(time, 'hat', 0.012);
    } else if (pos === 0 || pos === 8) {
      drumAt(time, 'kick', 0.09);
    }
    // minor arpeggio: sparse idle, eighths in wave, 16ths on boss
    const arpOn = inten === 2 || (inten === 1 && pos % 2 === 0) || (inten === 0 && pos % 4 === 0);
    if (arpOn) {
      const idx = [0, 1, 2, 3, 2, 1, 2, 3][Math.floor(pos / (inten === 2 ? 1 : inten === 1 ? 2 : 4)) % 8];
      const f = chord.arp[idx % chord.arp.length];
      const ag = inten === 2 ? 0.05 : inten === 1 ? 0.046 : 0.036;
      noteAt(f, time, inten === 2 ? 0.16 : 0.3, 'triangle', ag, 2600);
      noteAt(f / 2, time, inten === 2 ? 0.16 : 0.3, 'square', ag * 0.32, 1200);
    }
  }

  function startAmbient() {
    if (muted) return;
    if (!ctx) init();
    if (!ctx) return;
    resumeCtx();
    try {
      if (!ambient) {
        const g = ctx.createGain();
        g.gain.value = 0.0001;
        g.connect(musicBus);
        const bassGain = ctx.createGain(); bassGain.gain.value = 1;
        ambient = { g, bassGain, padOscillators: 9, bassOscillators: 2 };
      }
      const t = ctx.currentTime;
      ambient.g.gain.cancelScheduledValues(t);
      ambient.g.gain.setValueAtTime(Math.max(0.0001, ambient.g.gain.value), t);
      ambient.g.gain.exponentialRampToValueAtTime(1.0, t + 0.8);
      ambientOn = true;
      if (!seqTimer) {
        seqStep = 0;
        nextStepTime = ctx.currentTime + 0.06;
        seqTimer = setInterval(() => {
          if (!ambientOn || !ctx) return;
          // if tab slept, don't burst-schedule the backlog
          if (nextStepTime < ctx.currentTime - 0.6) nextStepTime = ctx.currentTime + 0.05;
          while (nextStepTime < ctx.currentTime + 0.4) {
            scheduleStep(seqStep, nextStepTime);
            seqStep++;
            nextStepTime += STEP_DUR;
          }
        }, 25);
      }
    } catch (e) { /* ignore */ }
  }

  function setWaveActive(on) { waveActive = !!on; }
  function setBossActive(on) { bossActive = !!on; }

  function stopAmbient() {
    waveActive = false;
    bossActive = false;
    ambientOn = false;
    if (seqTimer) { clearInterval(seqTimer); seqTimer = null; }
    if (!ctx || !ambient) return;
    try {
      const t = ctx.currentTime;
      ambient.g.gain.cancelScheduledValues(t);
      ambient.g.gain.setValueAtTime(Math.max(0.0001, ambient.g.gain.value), t);
      ambient.g.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
    } catch (e) { /* ignore */ }
  }

  /* rising warning during injection wind-up, with a glitchy undertone */
  function injectWindup(boss) {
    if (!ctx || muted || !throttle('windup', 0.3)) return;
    try {
      const t = ctx.currentTime;
      const dur = 0.85;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = boss ? 650 : 900;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(boss ? 110 : 220, t);
      osc.frequency.exponentialRampToValueAtTime(boss ? 262 : 494, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(boss ? 0.038 : 0.024, t + dur * 0.85);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(lp).connect(g).connect(sfxBus);
      osc.start(t);
      osc.stop(t + dur + 0.03);
      // data-glitch chirps riding the rise
      for (let i = 0; i < 4; i++) {
        tone(520 + Math.random() * 420, 0.05, 'sine', 0.007, 340, 0.12 + i * 0.17);
      }
    } catch (e) { /* ignore */ }
  }

  return {
    init,
    startAmbient,
    stopAmbient,
    setWaveActive,
    setBossActive,
    get muted() { return muted; },
    debugState() {
      return {
        ctxState: ctx ? ctx.state : null,
        muted,
        masterGain: master ? master.gain.value : null,
        sfxGain: sfxBus ? sfxBus.gain.value : null,
        musicGain: musicBus ? musicBus.gain.value : null,
        ambientOn,
        padGain: ambient ? ambient.g.gain.value : null,
        bassGain: ambient ? ambient.bassGain.gain.value : null,
        padOscillators: ambient ? ambient.padOscillators : 0,
        bassOscillators: ambient ? ambient.bassOscillators : 0,
        arpRunning: !!seqTimer,
        musicStyle: 'synthwave',
        musicBpm: MUSIC_BPM,
        musicIntensity: musicIntensity(),
        musicChord: currentChord,
        seqStep,
        scheduledNotes,
        waveActive,
        bossActive,
      };
    },
    toggleMute() {
      muted = !muted;
      try {
        if (master && ctx) {
          const t = ctx.currentTime;
          master.gain.cancelScheduledValues(t);
          master.gain.setValueAtTime(master.gain.value, t);
          master.gain.linearRampToValueAtTime(muted ? 0 : 0.95, t + 0.06);
        }
      } catch (e) { /* ignore */ }
      if (!muted) { init(); resumeCtx(); startAmbient(); }
      return muted;
    },

    /* layered shots, throttled per tower type */
    shoot(type) {
      if (type === 'cannon') {
        if (!throttle('shoot-cannon', 0.09)) return;
        thump(120, 0.28, 0.22);
        noise(0.22, 0.2, 900, 0.6, 'lowpass', 0, 160);
        tone(190, 0.12, 'triangle', 0.032, 70);
      } else if (type === 'frost') {
        if (!throttle('shoot-frost', 0.35)) return;
        tone(880, 0.32, 'sine', 0.02, 1174);
        tone(1174, 0.26, 'sine', 0.011, 1568, 0.05);
        noise(0.3, 0.009, 2400, 1.2, 'bandpass');
      } else if (type === 'purifier') {
        if (!throttle('shoot-purifier', 0.4)) return;
        tone(392, 0.38, 'sine', 0.024, 523);
        tone(784, 0.32, 'sine', 0.01, 1046, 0.04);
      } else if (type === 'rover') {
        if (!throttle('shoot-rover', 0.09)) return;
        const base = 370 + Math.random() * 70;
        tone(base, 0.09, 'triangle', 0.022, base * 0.62);
        noise(0.04, 0.012, 1500, 0.9, 'bandpass');
      } else { /* sentry: zap + click */
        if (!throttle('shoot-sentry', 0.075)) return;
        const base = 500 + Math.random() * 90;
        tone(base, 0.08, 'triangle', 0.024, base * 0.6);
        tone(base * 1.5, 0.05, 'sine', 0.008, base);
        noise(0.03, 0.01, 1700, 0.9, 'bandpass');
      }
    },
    hit() {
      if (!throttle('hit', 0.07)) return;
      noise(0.045, 0.018, 1350, 1);
      tone(820 + Math.random() * 320, 0.035, 'sine', 0.006, 560);
    },

    /* explosion scaled by enemy kind */
    death(kind) {
      if (!throttle('death', 0.05)) return;
      const big = kind === 'tank';
      thump(big ? 95 : 130, big ? 0.5 : 0.3, big ? 0.26 : 0.15);
      noise(big ? 0.55 : 0.32, big ? 0.24 : 0.14, big ? 700 : 1100, 0.5, 'lowpass', 0, 120);
      noise(0.12, 0.028, 1700, 0.8, 'bandpass');
      if (kind === 'spammer') tone(523, 0.24, 'triangle', 0.03, 147, 0.02); // signal dies
    },
    coreHit(dmg = 10, boss = false) {
      const s = Math.min(1, 0.45 + dmg / 45);
      thump(78, 0.65, 0.34 * s + (boss ? 0.1 : 0));
      noise(0.45, 0.26 * s, 520, 0.5, 'lowpass', 0, 90);
      tone(196, 0.4, 'sawtooth', 0.07 * s, 65);
      tone(784, 0.32, 'sine', 0.018, 523, 0.03); // core alarm ping
    },

    place() {
      thump(160, 0.16, 0.14);
      noise(0.09, 0.08, 1400, 0.7, 'lowpass', 0, 300);
      tone(440, 0.09, 'triangle', 0.04);
      tone(659, 0.13, 'triangle', 0.036, 0, 0.07);
    },
    sell() {
      tone(784, 0.09, 'triangle', 0.07);
      tone(587, 0.1, 'triangle', 0.06, 0, 0.07);
      tone(392, 0.16, 'triangle', 0.06, 0, 0.14);
      noise(0.08, 0.014, 2400, 1.2, 'bandpass', 0.05);
    },
    error() {
      if (!throttle('error', 0.15)) return;
      tone(185, 0.14, 'triangle', 0.05, 147);
      tone(147, 0.17, 'triangle', 0.045, 110, 0.09);
    },
    ui() {
      if (!throttle('ui', 0.04)) return;
      tone(784, 0.05, 'sine', 0.02, 988);
    },
    patch() {
      [523, 659, 880].forEach((f, i) => tone(f, 0.16, 'triangle', 0.038, 0, i * 0.07));
      noise(0.16, 0.009, 2800, 1.2, 'bandpass');
    },
    block() {
      tone(880, 0.12, 'sine', 0.036, 1174);
      tone(659, 0.15, 'sine', 0.03, 523, 0.07);
      noise(0.1, 0.015, 2100, 1.1, 'bandpass');
    },
    /* injection landed: alarm + digital glitch burst */
    alarm() {
      if (!throttle('alarm', 0.25)) return;
      tone(233, 0.42, 'triangle', 0.055, 117);
      tone(220, 0.36, 'triangle', 0.045, 110, 0.18);
      for (let i = 0; i < 6; i++) {
        tone(360 + Math.random() * 720, 0.04, 'sine', 0.012, 220, i * 0.045);
      }
      noise(0.2, 0.028, 1200, 0.8, 'bandpass', 0, 420);
    },
    flip() {
      if (!throttle('flip', 0.2)) return;
      tone(392, 0.2, 'triangle', 0.045, 110);
      noise(0.14, 0.07, 900, 0.7, 'bandpass', 0, 240);
      thump(90, 0.22, 0.12, 0.02);
    },
    /* cleanse chime: rising bell arpeggio */
    purify() {
      if (!throttle('purify', 0.3)) return;
      [587, 784, 1046].forEach((f, i) => {
        tone(f, 0.38, 'sine', 0.03, 0, i * 0.08);
        tone(f * 1.5, 0.2, 'sine', 0.008, 0, i * 0.08);
      });
      noise(0.3, 0.008, 3200, 1.2, 'bandpass');
    },
    upgrade() {
       [440, 523, 659, 784].forEach((f, i) => tone(f, 0.18, 'triangle', 0.042, 0, i * 0.07));
      thump(130, 0.2, 0.1, 0.18);
      noise(0.2, 0.012, 2800, 1.2, 'bandpass', 0.1);
    },
    injectWindup,
    bossSpawn() {
      thump(58, 1.4, 0.34);
      tone(65, 1.2, 'sawtooth', 0.13, 33);
      tone(69, 1.2, 'sawtooth', 0.1, 35, 0.02); // beating dissonance
      noise(0.8, 0.14, 240, 0.5, 'lowpass', 0, 70);
      tone(392, 0.7, 'triangle', 0.03, 116, 0.15);
      tone(311, 0.9, 'sawtooth', 0.07, 52, 0.42);
    },
    /* heartbeat while boss alive; intensity 0..1 rises as its HP falls */
    bossPulse(intensity = 0) {
      const g = 0.07 + intensity * 0.09;
      thump(52, 0.3, g);
      thump(48, 0.24, g * 0.7, 0.16);
      if (intensity > 0.55) tone(659, 0.14, 'sine', 0.012, 523, 0.05);
    },
    bossDeath() {
      thump(64, 1.3, 0.4);
      noise(1.1, 0.3, 800, 0.5, 'lowpass', 0, 60);
      noise(0.35, 0.05, 1900, 0.8, 'bandpass');
      noise(0.7, 0.16, 420, 0.6, 'lowpass', 0.22, 80);
      [392, 523, 659, 784].forEach((f, i) => tone(f, 0.5, 'triangle', 0.07, 0, 0.3 + i * 0.13));
    },
    /* wave horn: stacked saw chord through a swell */
    waveStart() {
       [196, 294, 392].forEach((f) => tone(f, 0.6, 'triangle', 0.034, f * 1.01));
      tone(587, 0.4, 'triangle', 0.06, 0, 0.12);
      thump(98, 0.4, 0.14);
      noise(0.3, 0.018, 900, 0.7, 'bandpass', 0, 1600);
    },
    waveClear() {
      [523, 659, 784, 1046].forEach((f, i) => {
        tone(f, 0.34, 'triangle', 0.065, 0, i * 0.085);
        tone(f * 1.5, 0.2, 'sine', 0.009, 0, i * 0.085);
      });
    },
    victory() {
      [523, 659, 784, 1046, 1318].forEach((f, i) => {
        tone(f, 0.6, 'triangle', 0.075, 0, i * 0.14, musicBus);
        tone(f / 2, 0.6, 'sine', 0.05, 0, i * 0.14, musicBus);
      });
      tone(1174, 1.2, 'sine', 0.032, 0, 0.75, musicBus);
      noise(0.7, 0.012, 3600, 1.2, 'bandpass', 0.4);
    },
    defeat() {
      [392, 370, 349, 311].forEach((f, i) => {
        tone(f, 0.7, 'sawtooth', 0.05, f * 0.94, i * 0.26, musicBus);
        tone(f / 2, 0.7, 'sine', 0.07, f * 0.47, i * 0.26, musicBus);
      });
      thump(49, 1.6, 0.3, 0.1);
      noise(1.2, 0.12, 300, 0.5, 'lowpass', 0, 55);
    }
  };
})();

/* ============================ 6. UI REFS ============================ */

const el = {
  coreFill: document.getElementById('coreFill'),
  coreText: document.getElementById('coreText'),
  creditsText: document.getElementById('creditsText'),
  waveText: document.getElementById('waveText'),
  enemiesText: document.getElementById('enemiesText'),
  startWaveBtn: document.getElementById('startWaveBtn'),
  speedBtn: document.getElementById('speedBtn'),
  pauseBtn: document.getElementById('pauseBtn'),
  muteBtn: document.getElementById('muteBtn'),
  waveBanner: document.getElementById('waveBanner'),
  waveBannerTitle: document.getElementById('waveBannerTitle'),
  waveBannerSub: document.getElementById('waveBannerSub'),
  pauseBadge: document.getElementById('pauseBadge'),
  alarmStat: document.getElementById('alarmStat'),
  alarmText: document.getElementById('alarmText'),
  wavePreview: document.getElementById('wavePreview'),
  wavePreviewText: document.getElementById('wavePreviewText'),
  bossBar: document.getElementById('bossBar'),
  bossFill: document.getElementById('bossFill'),
  bossHp: document.getElementById('bossHp'),
  panelKind: document.getElementById('panelKind'),
  ruleLabel: document.getElementById('ruleLabel'),
  upgradeBtn: document.getElementById('upgradeBtn'),
  shop: document.getElementById('shop'),
  logFeed: document.getElementById('logFeed'),
  towerPanel: document.getElementById('towerPanel'),
  panelCloseBtn: document.getElementById('panelCloseBtn'),
  moveBtn: document.getElementById('moveBtn'),
  panelName: document.getElementById('panelName'),
  panelBadge: document.getElementById('panelBadge'),
  panelStats: document.getElementById('panelStats'),
  ruleRow: document.getElementById('ruleRow'),
  sellBtn: document.getElementById('sellBtn'),
  hint: document.getElementById('hint'),
  tutorialGuide: document.getElementById('tutorialGuide'),
  activeRules: document.getElementById('activeRules'),
  ruleChoice: document.getElementById('ruleChoice'),
  ruleCards: document.getElementById('ruleCards'),
  tutorialTitle: document.getElementById('tutorialTitle'),
  tutorialSub: document.getElementById('tutorialSub'),
  tutorialSkip: document.getElementById('tutorialSkip'),
  damageFlash: document.getElementById('damageFlash'),
  startScreen: document.getElementById('startScreen'),
  endScreen: document.getElementById('endScreen'),
  endEyebrow: document.getElementById('endEyebrow'),
  endTitle: document.getElementById('endTitle'),
  endText: document.getElementById('endText'),
  endStats: document.getElementById('endStats'),
  playBtn: document.getElementById('playBtn'),
  twistBtn: document.getElementById('twistBtn'),
  twistModal: document.getElementById('twistModal'),
  twistClose: document.getElementById('twistClose'),
  twistOk: document.getElementById('twistOk'),
  restartBtn: document.getElementById('restartBtn'),
  nextLevelBtn: document.getElementById('nextLevelBtn'),
  menuBtn: document.getElementById('menuBtn'),
  unlockText: document.getElementById('unlockText'),
  mapLabel: document.getElementById('mapLabel')
};

/* phase 7: HUD level label + start-screen level select with localStorage unlocks */
if (el.mapLabel) el.mapLabel.textContent = 'LEVEL ' + LEVEL.id + ' \u2014 ' + LEVEL.name;
if (el.playBtn) el.playBtn.textContent = 'PLAY LEVEL ' + LEVEL.id + ' \u2014 ' + LEVEL.name;
const unlockedMax = loadUnlocked();
if (el.unlockText) el.unlockText.textContent = '\u00b7 ' + unlockedMax + '/' + MAX_LEVELS + ' UNLOCKED';
Array.from(document.querySelectorAll('.level-btn')).forEach((btn) => {
  const id = Number(btn.dataset.level);
  const locked = id > unlockedMax;
  btn.classList.toggle('selected', id === LEVEL_ID);
  btn.classList.toggle('locked', locked);
  btn.disabled = locked;
  const lockEl = btn.querySelector('.level-lock');
  if (lockEl) lockEl.textContent = locked ? '\ud83d\udd12 LOCKED' : (id === LEVEL_ID ? '\u25b6 ACTIVE' : '\u2713 UNLOCKED');
  btn.addEventListener('click', () => {
    if (locked) return;
    if (id === LEVEL_ID) return;
    try { window.localStorage.setItem('gridfall-level', String(id)); } catch (e) { /* ignore */ }
    /* drop any ?level= param so the stored choice wins on reload */
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('level');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (e) { /* ignore */ }
    window.location.reload();
  });
});

const hudEl = document.getElementById('hud');

const barsLayer = document.createElement('div');
barsLayer.id = 'bars';
hudEl.appendChild(barsLayer);

const bubbleLayer = document.createElement('div');
bubbleLayer.id = 'bubbles';
hudEl.appendChild(bubbleLayer);

const shopCards = Array.from(document.querySelectorAll('.shop-card'));
const ruleButtons = Array.from(document.querySelectorAll('.rule-btn'));
const patchButtons = Array.from(document.querySelectorAll('.patch-btn'));

/* ============================ 7. STATE ============================ */

const state = {
  running: false,
  paused: false,
  over: false,
  won: false,
  speed: 1,
  credits: START_CREDITS,
  coreHp: CORE_MAX_HP,
  buildType: null,
  selectedTower: null,
  moveArmedTower: null, /* phase 45: selected Rover waiting for destination click */
  hoverCol: -1,
  hoverRow: -1,
  hoverValid: false,
  panelTick: 0,
  wavesCleared: 0,
  kills: 0,
  creditsEarned: 0,
  towersBuilt: 0,
  spammerWarned: false,
  elapsed: 0,
  empCd: 0, overCd: 0, repairCd: 0, overUntil: -1, empArmed: false,
  usage: {}, adaptedType: null,
  /* phase 30: between-wave rule choice — multipliers stack for the level */
  rules: { damageMul: 1, rangeMul: 1, fireMul: 1, abilityCdMul: 1,
           patchCostMul: 1, patchResistBonus: 0, killCreditMul: 1, towerCostMul: 1 },
  activeRules: [], choiceOpen: false, pendingChoices: []
};

/* phase 29: adaptive enemies — the swarm learns. Usage (damage dealt,
   frost slow value, purifier cleanse/aura value) is tracked per wave; if one
   tower type does >=45% of the work, next wave's enemies resist that type by
   a capped 30%. Balanced builds trigger nothing. Recomputed every wave, so
   diversifying sheds the adaptation. */
const ADAPT_RESIST = 0.30;
const ADAPT_SHARE = 0.45;
function recordUsage(type, amount) {
  if (!wave.active || !(amount > 0) || !TOWER_TYPES[type]) return;
  state.usage[type] = (state.usage[type] || 0) + amount;
}
function computeAdaptation() {
  let total = 0, top = null, topVal = 0;
  for (const t of Object.keys(state.usage)) {
    total += state.usage[t];
    if (state.usage[t] > topVal) { topVal = state.usage[t]; top = t; }
  }
  state.usage = {};
  state.adaptedType = (top && total >= 60 && topVal / total >= ADAPT_SHARE) ? top : null;
  return state.adaptedType;
}
function adaptedLabel() {
  if (!state.adaptedType) return '';
  const name = TOWER_TYPES[state.adaptedType].name;
  /* phase 33: derive the displayed % from ADAPT_RESIST itself so the text
     can never drift from the multiplier actually applied. */
  const pct = '-' + Math.round(ADAPT_RESIST * 100) + '% ';
  if (state.adaptedType === 'frost') return pct + name + ' SLOW';
  if (state.adaptedType === 'purifier') return pct + name + ' AURA';
  return pct + name + ' DMG';
}

/* phase 30/38: rule cards — pick 1 of 3 after each cleared wave (not final).
   Phase 38 (Ramzi): the offer is a compact non-blocking side panel. It never
   freezes the game, disables START WAVE, or hijacks build keys 1-5; it stays
   visible through the next wave until picked, or is replaced when that wave
   is cleared. Pick by click or keys 6/7/8. Every card is a gain AND a loss;
   effects stack for the rest of the level. */
const RULE_CARDS = [
  { key: 'overdrive', name: 'OVERDRIVE', gain: '+25% tower damage', loss: '\u221215% tower range',
    apply: (r) => { r.damageMul *= 1.25; r.rangeMul *= 0.85; } },
  { key: 'longshot', name: 'LONG SHOTS', gain: '+20% tower range', loss: '\u221215% tower damage',
    apply: (r) => { r.rangeMul *= 1.20; r.damageMul *= 0.85; } },
  { key: 'bounty', name: 'BLOOD MONEY', gain: '+120 credits now', loss: '\u221210 core HP now',
    apply: () => { state.credits += 120; state.creditsEarned += 120;
                   state.coreHp = Math.max(1, state.coreHp - 10); } },
  { key: 'rapid', name: 'RAPID PROTOCOL', gain: '+25% fire rate', loss: 'ability cooldowns +40%',
    apply: (r) => { r.fireMul *= 1.25; r.abilityCdMul *= 1.40; } },
  { key: 'hardened', name: 'HARDENED PATCHES', gain: 'patches +15% resist', loss: 'patch cost +50%',
    apply: (r) => { r.patchResistBonus += 0.15; r.patchCostMul *= 1.50; } },
  { key: 'opensource', name: 'OPEN SOURCE', gain: 'patch cost \u221240%', loss: '\u221210% fire rate',
    apply: (r) => { r.patchCostMul *= 0.60; r.fireMul *= 0.90; } },
  { key: 'greed', name: 'GREED PROTOCOL', gain: '+50% kill credits', loss: 'towers cost +20%',
    apply: (r) => { r.killCreditMul *= 1.50; r.towerCostMul *= 1.20; } },
  { key: 'fortify', name: 'FORTIFY', gain: '+30 core HP now', loss: '\u221215% fire rate',
    apply: (r) => { state.coreHp = Math.min(CORE_MAX_HP, state.coreHp + 30); r.fireMul *= 0.85; } }
];
function patchCost(key) { return Math.round(PATCHES[key].cost * state.rules.patchCostMul); }
function towerCost(type) { return Math.round(TOWER_TYPES[type].cost * state.rules.towerCostMul); }
function abilityCd(kind) { return ABILITIES[kind].cd * state.rules.abilityCdMul; }

function offerRuleChoice() {
  if (state.over) return; /* an unpicked offer is replaced by the new one */
  const pool = RULE_CARDS.slice();
  const picks = [];
  while (picks.length < 3 && pool.length) {
    picks.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  state.pendingChoices = picks;
  state.choiceOpen = true; /* pending offer only — gameplay is NOT blocked */
  el.ruleCards.innerHTML = '';
  picks.forEach((card, i) => {
    const btn = document.createElement('button');
    btn.className = 'rule-card';
    btn.dataset.index = String(i);
    btn.innerHTML = '<span class="rule-card-key">' + (i + 6) + '</span>' +
      '<div class="rule-card-name">' + card.name + '</div>' +
      '<div class="rule-gain">\u25b2 ' + card.gain + '</div>' +
      '<div class="rule-loss">\u25bc ' + card.loss + '</div>';
    btn.addEventListener('click', () => pickRule(i));
    el.ruleCards.appendChild(btn);
  });
  el.ruleChoice.classList.remove('hidden');
  Audio.ui();
  syncUI();
}

function pickRule(i) {
  if (!state.choiceOpen) return;
  const card = state.pendingChoices[i];
  if (!card) return;
  card.apply(state.rules);
  state.activeRules.push(card);
  state.pendingChoices = [];
  state.choiceOpen = false;
  el.ruleChoice.classList.add('hidden');
  for (const t of towers) recomputeTower(t);
  renderActiveRules();
  showBanner('RULE: ' + card.name, '\u25b2 ' + card.gain + '  \u00b7  \u25bc ' + card.loss, false);
  addLog('\u2696 Rule chosen: ' + card.name + ' (' + card.gain + ' / ' + card.loss + ')', 'good');
  Audio.upgrade();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  syncUI();
}

function renderActiveRules() {
  if (!el.activeRules) return;
  el.activeRules.innerHTML = state.activeRules
    .map((c) => '<span class="rule-chip">\u2696 ' + c.name + '</span>').join('');
  el.activeRules.classList.toggle('hidden', state.activeRules.length === 0);
}

// phase 46: objectives & districts (player feedback)
const Objectives = (() => {
    const objectives = [];
    const completed = new Set();
    let coreHpSnapshot = 0;
    const builtTypes = new Set();
    const builtQuadrants = new Set();
    let panelEl = null;

    const LEVEL_CONFIG = {
        1: ['FLAWLESS', 'DIVERSITY', 'SECTORS'],
        2: ['SECTORS', 'HUNTER', 'FLAWLESS'],
        3: ['DIVERSITY', 'ECONOMY', 'HUNTER'],
        4: ['FLAWLESS', 'SECTORS', 'HUNTER']
    };

    const getQuadrant = (col, row) => {
        if (col < 8 && row < 5) return 'NW';
        if (col >= 8 && row < 5) return 'NE';
        if (col < 8 && row >= 5) return 'SW';
        if (col >= 8 && row >= 5) return 'SE';
        return null;
    };

    const checkFlawless = () => state.coreHp === coreHpSnapshot;
    const checkDiversity = () => builtTypes.size >= 3;
    const checkSectors = () => builtQuadrants.size >= 3;
    const checkHunter = () => state.kills >= (20 + 10 * LEVEL_ID);
    const checkEconomy = () => state.credits >= 250;

    const complete = (id, reward) => {
        if (completed.has(id)) return;
        completed.add(id);
        state.credits += reward;
        state.creditsEarned += reward;
        const o = objectives.find(x => x.id === id); addLog('🎯 Objective complete: ' + (o ? o.desc : id) + ' (+' + reward + ' credits)', 'good');
        syncUI();
        render();
    };

    const render = () => {
        if (!panelEl) return;
        const doneCount = completed.size;
        const districts = ['NW', 'NE', 'SW', 'SE'].map(d => builtQuadrants.has(d) ? d : '•').join(' ');
        let html = `<h3>OBJECTIVES</h3><div class="districts">Districts: ${districts}</div>`;
        objectives.forEach(obj => {
            const isDone = completed.has(obj.id);
            let progress = '';
            if (obj.id === 'DIVERSITY') progress = `${builtTypes.size}/3`;
            if (obj.id === 'SECTORS') progress = `${builtQuadrants.size}/3`;
            if (obj.id === 'HUNTER') progress = `${state.kills}/${20 + 10 * LEVEL_ID}`;
            if (obj.id === 'ECONOMY') progress = `${state.credits}/250`;

            html += `<div class="row ${isDone ? 'done' : ''}"><span>${isDone ? '☑' : '☐'} ${obj.desc} ${progress}</span><span>+${obj.reward}◆</span></div>`;
        });
        panelEl.innerHTML = html;
    };

    const init = () => {
        const ids = LEVEL_CONFIG[LEVEL_ID] || [];
        objectives.length = 0;
        ids.forEach(id => {
            let reward = 0;
            let name = id;
            let desc = '';
            if (id === 'FLAWLESS') { reward = 40; name = 'FLAWLESS'; desc = 'Clear a wave, no core damage'; }
            if (id === 'DIVERSITY') { reward = 30; name = 'DIVERSITY'; desc = 'Build 3 tower types'; }
            if (id === 'SECTORS') { reward = 40; name = 'SECTORS'; desc = 'Build in 3 districts'; }
            if (id === 'HUNTER') { reward = 30; name = 'HUNTER'; desc = `Destroy ${20 + 10 * LEVEL_ID} hostiles`; }
            if (id === 'ECONOMY') { reward = 25; name = 'ECONOMY'; desc = 'Hold 250 credits'; }
            objectives.push({ id, name, desc, reward });
        });

        const style = document.createElement('style');
        style.textContent = `#objectivesPanel { position:absolute; left:14px; top:150px; width:215px; pointer-events:none; z-index:10; font-family:monospace; font-size:11px; color:#74efff; background:rgba(10,14,28,.82); padding:8px; border-radius:4px; border:1px solid #74efff33; } #objectivesPanel h3 { margin:0 0 6px 0; font-size:12px; text-transform:uppercase; letter-spacing:1px; border-bottom:1px solid #74efff44; padding-bottom:4px; } #objectivesPanel .districts { font-size:10px; color:#74efff88; margin-bottom:6px; } #objectivesPanel .row { display:flex; justify-content:space-between; margin-bottom:3px; } #objectivesPanel .row.done { color:#8dff9e; } #objectivesPanel .reward { color:#74efff88; margin-left:8px; }`;
        document.head.appendChild(style);

        panelEl = document.createElement('div');
        panelEl.id = 'objectivesPanel';
        hudEl.appendChild(panelEl);
        render();
    };

    init();
    return {
        onWaveStart: () => { coreHpSnapshot = state.coreHp; render(); },
        onWaveCleared: () => {
            const obj = objectives.find(o => o.id === 'FLAWLESS');
            if (obj && !completed.has('FLAWLESS') && checkFlawless()) complete('FLAWLESS', obj.reward);
            const objEco = objectives.find(o => o.id === 'ECONOMY');
            if (objEco && !completed.has('ECONOMY') && checkEconomy()) complete('ECONOMY', objEco.reward);
            render();
        },
        onTowerBuilt: (type, col, row) => {
            builtTypes.add(type);
            const q = getQuadrant(col, row);
            if (q) builtQuadrants.add(q);
            
            const objDiv = objectives.find(o => o.id === 'DIVERSITY');
            if (objDiv && !completed.has('DIVERSITY') && checkDiversity()) complete('DIVERSITY', objDiv.reward);
            
            const objSec = objectives.find(o => o.id === 'SECTORS');
            if (objSec && !completed.has('SECTORS') && checkSectors()) complete('SECTORS', objSec.reward);
            
            const objEco = objectives.find(o => o.id === 'ECONOMY');
            if (objEco && !completed.has('ECONOMY') && checkEconomy()) complete('ECONOMY', objEco.reward);
            
            render();
        },
        onKill: () => {
            const objHunter = objectives.find(o => o.id === 'HUNTER');
            if (objHunter && !completed.has('HUNTER') && checkHunter()) complete('HUNTER', objHunter.reward);
            const objEco = objectives.find(o => o.id === 'ECONOMY');
            if (objEco && !completed.has('ECONOMY') && checkEconomy()) complete('ECONOMY', objEco.reward);
            render();
        },
        summary: () => ({ done: completed.size, total: objectives.length, text: `${completed.size}/${objectives.length}` }),
        stars: () => {
            const done = completed.size;
            const total = objectives.length;
            let s = 1;
            if (done >= 2) s++;
            if (done === total && state.coreHp >= 50) s++;
            return '★'.repeat(Math.min(s, 3)) + '☆'.repeat(3 - Math.min(s, 3));
        }
    };
})();
const enemies = [];
const towers = [];
const towerAt = new Map(); // "col,row" -> tower

const wave = { active: false, index: 0, queue: [], elapsed: 0, bossPending: false, bossAt: 0 };
let bossEnemy = null;

/* ============================ 8. EFFECTS ============================ */

/* particles */
const particleGeo = new THREE.BoxGeometry(0.19, 0.19, 0.19);
const fxMats = {
  hot: new THREE.MeshBasicMaterial({ color: 0xffd27a }),
  cyan: new THREE.MeshBasicMaterial({ color: 0x74efff }),
  red: new THREE.MeshBasicMaterial({ color: 0xff5a6e }),
  green: new THREE.MeshBasicMaterial({ color: 0x9dff8a }),
  white: new THREE.MeshBasicMaterial({ color: 0xffffff }),
  orange: new THREE.MeshBasicMaterial({ color: 0xffa53d }),
  shield: new THREE.MeshBasicMaterial({ color: 0x8dff9e }),
  violet: new THREE.MeshBasicMaterial({ color: 0xc07bff }),
  pink: new THREE.MeshBasicMaterial({ color: 0xff3d9a }),
  debris: new THREE.MeshBasicMaterial({ color: 0x8a6a4a })
};

const particles = [];
const MAX_PARTICLES = 420; /* phase 16: pooled headroom for richer explosions */
for (let i = 0; i < MAX_PARTICLES; i++) {
  const mesh = new THREE.Mesh(particleGeo, fxMats.hot);
  mesh.visible = false;
  scene.add(mesh);
  particles.push({ mesh, vel: new THREE.Vector3(), life: 0, maxLife: 1, grav: 1, size: 1, spinX: 7, spinY: 5 });
}
let particleCursor = 0;

function spawnParticles(pos, count, mat, power = 1, gravity = 1, opts = {}) {
  const lifeMul = opts.lifeMul || 1;
  const up = opts.up != null ? opts.up : 1;
  for (let i = 0; i < count; i++) {
    const p = particles[particleCursor];
    particleCursor = (particleCursor + 1) % MAX_PARTICLES;
    p.mesh.material = mat;
    p.mesh.position.copy(pos);
    const a = Math.random() * Math.PI * 2;
    const s = 0.5 + Math.random();
    p.vel.set(Math.cos(a) * s * power, (0.8 + Math.random() * 1.8) * power * up, Math.sin(a) * s * power);
    p.life = p.maxLife = (0.3 + Math.random() * 0.35) * lifeMul;
    p.grav = gravity;
    p.size = (opts.size || 1) * (0.7 + Math.random() * 0.7);
    p.spinX = 4 + Math.random() * 9;
    p.spinY = 3 + Math.random() * 8;
    p.mesh.rotation.set(Math.random() * 3, Math.random() * 3, 0);
    p.mesh.scale.setScalar(p.size);
    p.mesh.visible = true;
  }
}

/* phase 16: hit sparks — short, small, mostly horizontal */
function spawnHitSparks(pos, mat, count = 5) {
  spawnParticles(pos, count, mat, 1.15, 1.15, { lifeMul: 0.5, size: 0.55, up: 0.35 });
}

/* tracers */
const tracerGeo = new THREE.BoxGeometry(0.075, 0.075, 1);
const tracerMats = {
  cyan: new THREE.MeshBasicMaterial({ color: 0xbdf6ff }),
  hot: new THREE.MeshBasicMaterial({ color: 0xffe3a8 }),
  orange: new THREE.MeshBasicMaterial({ color: 0xffa53d }),
  violet: new THREE.MeshBasicMaterial({ color: 0xe3b3ff }),
  red: new THREE.MeshBasicMaterial({ color: 0xff2d55 })
};
const tracers = [];
const MAX_TRACERS = 48;
for (let i = 0; i < MAX_TRACERS; i++) {
  const mesh = new THREE.Mesh(tracerGeo, tracerMats.cyan);
  mesh.visible = false;
  scene.add(mesh);
  tracers.push({ mesh, life: 0 });
}
let tracerCursor = 0;

function spawnTracer(from, to, mat, life = 0.075) {
  const t = tracers[tracerCursor];
  tracerCursor = (tracerCursor + 1) % MAX_TRACERS;
  const m = t.mesh;
  m.material = mat;
  m.position.copy(from).add(to).multiplyScalar(0.5);
  m.lookAt(to);
  m.scale.set(1, 1, Math.max(0.15, from.distanceTo(to)));
  m.visible = true;
  t.life = life;
}

/* expanding rings (frost pulses / splash) */
const pulseGeo = new THREE.RingGeometry(0.9, 1, 48);
const pulses = [];
const MAX_PULSES = 18;
for (let i = 0; i < MAX_PULSES; i++) {
  const mesh = new THREE.Mesh(pulseGeo, new THREE.MeshBasicMaterial({
    color: 0x9be9ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false
  }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.16;
  mesh.visible = false;
  scene.add(mesh);
  pulses.push({ mesh, life: 0, maxLife: 0.45, radius: 1, maxOpacity: 0.55, from: 0.8 });
}
let pulseCursor = 0;

function spawnPulse(pos, radius, color, opts = {}) {
  const p = pulses[pulseCursor];
  pulseCursor = (pulseCursor + 1) % MAX_PULSES;
  p.mesh.position.set(pos.x, opts.y != null ? opts.y : 0.18, pos.z);
  p.maxLife = opts.life || 0.45;
  p.from = opts.from != null ? opts.from : 0.8;
  p.maxOpacity = opts.opacity != null ? opts.opacity : 0.55;
  p.mesh.scale.set(radius * p.from, radius * p.from, 1);
  p.mesh.material.color.setHex(color);
  p.mesh.material.opacity = p.maxOpacity;
  p.mesh.visible = true;
  p.life = p.maxLife;
  p.radius = radius;
}

/* phase 16: pooled additive flash spheres (muzzle + explosion cores) */
const flashGeo = new THREE.SphereGeometry(1, 18, 12);
const flashes = [];
const MAX_FLASHES = 14;
for (let i = 0; i < MAX_FLASHES; i++) {
  const mesh = new THREE.Mesh(flashGeo, new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false
  }));
  mesh.visible = false;
  scene.add(mesh);
  flashes.push({ mesh, life: 0, maxLife: 0.15, radius: 1, maxOpacity: 0.8 });
}
let flashCursor = 0;

function spawnFlash(pos, radius, color, life = 0.15, opacity = 0.8) {
  const f = flashes[flashCursor];
  flashCursor = (flashCursor + 1) % MAX_FLASHES;
  f.mesh.position.copy(pos);
  f.mesh.material.color.setHex(color);
  f.mesh.material.opacity = opacity;
  f.mesh.scale.setScalar(radius * 0.35);
  f.mesh.visible = true;
  f.life = f.maxLife = life;
  f.radius = radius;
  f.maxOpacity = opacity;
}

function updateFlashes(dt) {
  for (const f of flashes) {
    if (f.life <= 0) continue;
    f.life -= dt;
    if (f.life <= 0) { f.mesh.visible = false; f.mesh.material.opacity = 0; continue; }
    const k = f.life / f.maxLife; /* 1 -> 0 */
    f.mesh.scale.setScalar(f.radius * (0.35 + (1 - k) * 0.85));
    f.mesh.material.opacity = f.maxOpacity * k * k;
  }
}

/* phase 16: richer explosion — flash core, shockwave ring, sparks, debris.
   scale ~1 normal enemy, 1.5 tank, 3+ boss. Pooled throughout. */
const explosionPos = new THREE.Vector3();
function spawnExplosion(pos, scale = 1, mat = fxMats.hot, ringColor = 0xffa53d) {
  explosionPos.set(pos.x, Math.max(0.55, pos.y || 0.55), pos.z);
  spawnFlash(explosionPos, 1.05 * scale, 0xfff3d6, 0.16 + 0.05 * scale, 0.85);
  spawnFlash(explosionPos, 0.6 * scale, ringColor, 0.24 + 0.06 * scale, 0.6);
  spawnPulse(pos, 1.7 * scale, ringColor, { life: 0.42, from: 0.22, opacity: 0.75 });
  if (scale >= 1.4) {
    spawnPulse(pos, 2.6 * scale, 0xffffff, { life: 0.6, from: 0.15, opacity: 0.4 });
  }
  spawnParticles(explosionPos, Math.round(13 * scale), mat, 1.7 * Math.sqrt(scale), 1,
    { lifeMul: 1.25, size: 1.05 });
  spawnParticles(explosionPos, Math.round(7 * scale), fxMats.white, 2.1 * Math.sqrt(scale), 0.55,
    { lifeMul: 0.8, size: 0.6, up: 0.7 });
  spawnParticles(explosionPos, Math.round(6 * scale), fxMats.debris, 1.25 * Math.sqrt(scale), 1.5,
    { lifeMul: 1.9, size: 1.7, up: 1.25 });
}

/* phase 16: screen shake (boss death / core hit). Camera is otherwise fixed;
   shake is a brief decaying offset and is disabled for reduced-motion users. */
const REDUCED_MOTION = !!(window.matchMedia &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches);
let shakeAmp = 0, shakeT = 0, shakeDur = 1;
function addShake(amp, dur = 0.35) {
  if (REDUCED_MOTION) return;
  shakeAmp = Math.max(shakeAmp, amp);
  shakeT = Math.max(shakeT, dur);
  shakeDur = Math.max(shakeDur, dur);
}
function applyShake(dt) {
  if (shakeT <= 0) return;
  shakeT -= dt;
  const k = Math.max(0, shakeT / shakeDur);
  const a = shakeAmp * k * k;
  camera.position.x += (Math.random() * 2 - 1) * a;
  camera.position.y += (Math.random() * 2 - 1) * a * 0.55;
  camera.position.z += (Math.random() * 2 - 1) * a * 0.35;
  if (shakeT <= 0) { shakeAmp = 0; shakeDur = 1; }
}

/* phase 16: floating damage numbers — pooled DOM, throttled per enemy with
   accumulation so many small hits read as one bigger number. */
const dmgLayer = document.createElement('div');
dmgLayer.id = 'dmgNumbers';
hudEl.appendChild(dmgLayer);
const dmgNumbers = [];
const MAX_DMG_NUMBERS = 48;
for (let i = 0; i < MAX_DMG_NUMBERS; i++) {
  const node = document.createElement('div');
  node.className = 'dmg-num';
  node.style.display = 'none';
  dmgLayer.appendChild(node);
  dmgNumbers.push({ node, life: 0, maxLife: 0.85, pos: new THREE.Vector3(), vx: 0, big: false });
}
let dmgCursor = 0;
const dmgProj = new THREE.Vector3();

function spawnDamageNumber(worldPos, amount, cls = '', big = false) {
  if (!(amount >= 0.5)) return;
  const d = dmgNumbers[dmgCursor];
  dmgCursor = (dmgCursor + 1) % MAX_DMG_NUMBERS;
  d.pos.copy(worldPos);
  d.pos.x += (Math.random() - 0.5) * 0.55;
  d.pos.z += (Math.random() - 0.5) * 0.35;
  d.vx = (Math.random() - 0.5) * 0.7;
  d.life = d.maxLife = big ? 1.05 : 0.85;
  d.big = big;
  d.node.className = 'dmg-num' + (cls ? ' ' + cls : '') + (big ? ' big' : '');
  d.node.textContent = String(Math.round(amount));
  d.node.style.display = 'block';
  d.node.style.opacity = '1';
}

function updateDamageNumbers(dt) {
  const w = window.innerWidth, h = window.innerHeight;
  /* flush accumulated damage whose throttle window has passed */
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (e.alive && e.dmgAccum >= 0.5 &&
        state.elapsed - (e.dmgNumAt || -9) >= (e.def.boss ? 0.14 : 0.24)) {
      flushDamageNumber(e, false);
    }
  }
  for (const d of dmgNumbers) {
    if (d.life <= 0) continue;
    d.life -= dt;
    if (d.life <= 0) { d.node.style.display = 'none'; continue; }
    d.pos.y += dt * (d.big ? 1.9 : 1.55);
    d.pos.x += d.vx * dt;
    dmgProj.copy(d.pos).project(camera);
    if (dmgProj.z > 1 || dmgProj.z < -1) { d.node.style.display = 'none'; continue; }
    const x = (dmgProj.x * 0.5 + 0.5) * w;
    const y = (-dmgProj.y * 0.5 + 0.5) * h;
    const age = d.maxLife - d.life;
    const pop = d.big ? 1 + 0.4 * Math.max(0, 1 - age / 0.13) : 1 + 0.18 * Math.max(0, 1 - age / 0.1);
    d.node.style.display = 'block';
    d.node.style.transform =
      `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%) scale(${pop.toFixed(3)})`;
    d.node.style.opacity = d.life < 0.35 ? (d.life / 0.35).toFixed(2) : '1';
  }
}

/* ============================ 8b. LOG / BUBBLES / INJECTION ============================ */

const logEntries = [];
const LOG_MAX = 5;

function addLog(text, cls) {
  const node = document.createElement('div');
  node.className = 'log-entry' + (cls ? ' ' + cls : '');
  node.textContent = text;
  el.logFeed.prepend(node);
  const rec = { node, t1: 0, t2: 0 };
  logEntries.push(rec);
  if (logEntries.length > LOG_MAX) {
    const old = logEntries.shift();
    clearTimeout(old.t1);
    clearTimeout(old.t2);
    old.node.remove();
  }
  rec.t1 = setTimeout(() => node.classList.add('fade'), 5200);
  rec.t2 = setTimeout(() => {
    node.remove();
    const i = logEntries.indexOf(rec);
    if (i >= 0) logEntries.splice(i, 1);
  }, 6400);
}

/* chat bubbles projected above towers */
const MAX_TOWER_BUBBLES = 6;
const towerBubbles = [];
for (let i = 0; i < MAX_TOWER_BUBBLES; i++) {
  const node = document.createElement('div');
  node.className = 'tbubble';
  node.style.display = 'none';
  bubbleLayer.appendChild(node);
  towerBubbles.push({ node, tower: null, life: 0 });
}
let bubbleCursor = 0;

function showTowerBubble(tower, text, kind, life = 2.6) {
  const b = towerBubbles[bubbleCursor];
  bubbleCursor = (bubbleCursor + 1) % MAX_TOWER_BUBBLES;
  b.tower = tower;
  b.life = life;
  b.node.className = 'tbubble' + (kind ? ' ' + kind : '');
  b.node.textContent = text;
  b.node.style.display = 'block';
  b.node.style.opacity = '1';
}

const bubbleProj = new THREE.Vector3();

function updateTowerBubbles(dt) {
  const w = window.innerWidth, h = window.innerHeight;
  for (let i = 0; i < towerBubbles.length; i++) {
    const b = towerBubbles[i];
    if (b.life <= 0) continue;
    b.life -= dt;
    if (b.life <= 0 || !b.tower) {
      b.life = 0;
      b.node.style.display = 'none';
      continue;
    }
    bubbleProj.set(b.tower.mesh.position.x, 2.55, b.tower.mesh.position.z).project(camera);
    if (bubbleProj.z > 1 || bubbleProj.z < -1) {
      b.node.style.display = 'none';
      continue;
    }
    const x = (bubbleProj.x * 0.5 + 0.5) * w;
    const y = (-bubbleProj.y * 0.5 + 0.5) * h;
    b.node.style.display = 'block';
    b.node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    b.node.style.opacity = b.life < 0.7 ? (b.life / 0.7).toFixed(2) : '1';
  }
}


/* ---- phase 31: injection telegraph (line + shrinking ring + countdown) ---- */
const MAX_TELEGRAPHS = 8;
const telegraphs = [];
const teleLineGeo = new THREE.BoxGeometry(0.09, 0.09, 1);
const teleRingGeo = new THREE.RingGeometry(0.86, 1, 40);
for (let i = 0; i < MAX_TELEGRAPHS; i++) {
  const line = new THREE.Mesh(teleLineGeo, new THREE.MeshBasicMaterial({
    color: 0xff2d55, transparent: true, opacity: 0.75, depthWrite: false
  }));
  line.visible = false; line.userData.noShadow = true; scene.add(line);
  const ring = new THREE.Mesh(teleRingGeo, new THREE.MeshBasicMaterial({
    color: 0xff2d55, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false
  }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.22;
  ring.visible = false; ring.userData.noShadow = true; scene.add(ring);
  const node = document.createElement('div');
  node.className = 'tbubble danger telegraph';
  node.style.display = 'none';
  bubbleLayer.appendChild(node);
  telegraphs.push({ line, ring, node, caster: null, tower: null });
}
const teleFrom = new THREE.Vector3();
const teleTo = new THREE.Vector3();

function startTelegraph(caster) {
  clearTelegraph(caster);
  for (const tower of caster.injectTargets) {
    const t = telegraphs.find((x) => !x.caster);
    if (!t) break;
    t.caster = caster; t.tower = tower;
    t.line.visible = true; t.ring.visible = true;
    t.node.style.display = 'block';
  }
  updateTelegraphs();
}

function clearTelegraph(caster) {
  for (const t of telegraphs) {
    if (caster && t.caster !== caster) continue;
    t.caster = null; t.tower = null;
    t.line.visible = false; t.ring.visible = false;
    t.node.style.display = 'none';
  }
}

function updateTelegraphs() {
  const w = window.innerWidth, h = window.innerHeight;
  for (const t of telegraphs) {
    if (!t.caster) continue;
    const caster = t.caster, tower = t.tower;
    if (!caster.alive || caster.injectWind <= 0 || towers.indexOf(tower) < 0) {
      t.caster = null; t.tower = null;
      t.line.visible = false; t.ring.visible = false; t.node.style.display = 'none';
      continue;
    }
    const k = Math.max(0, Math.min(1, caster.injectWind / INJECT_WINDUP)); /* 1 -> 0 */
    const pulse = 0.55 + 0.45 * Math.sin(state.elapsed * (6 + (1 - k) * 14));
    teleFrom.set(caster.mesh.position.x, 1.5, caster.mesh.position.z);
    teleTo.set(tower.mesh.position.x, 1.35, tower.mesh.position.z);
    t.line.position.copy(teleFrom).add(teleTo).multiplyScalar(0.5);
    t.line.lookAt(teleTo);
    t.line.scale.set(1, 1, Math.max(0.15, teleFrom.distanceTo(teleTo)));
    t.line.material.opacity = 0.35 + 0.55 * pulse;
    const ringR = 0.95 + 1.15 * k; /* shrinks onto the tower as the cast lands */
    t.ring.position.set(tower.mesh.position.x, 0.22, tower.mesh.position.z);
    t.ring.scale.set(ringR, ringR, 1);
    t.ring.material.opacity = 0.45 + 0.5 * pulse;
    bubbleProj.set(tower.mesh.position.x, 3.15, tower.mesh.position.z).project(camera);
    if (bubbleProj.z > 1 || bubbleProj.z < -1) { t.node.style.display = 'none'; continue; }
    t.node.style.display = 'block';
    t.node.textContent = '\u26a0 INJECT ' + caster.injectWind.toFixed(1) + 's';
    t.node.style.transform = 'translate(' + ((bubbleProj.x * 0.5 + 0.5) * w).toFixed(1) + 'px, ' +
      ((-bubbleProj.y * 0.5 + 0.5) * h).toFixed(1) + 'px) translate(-50%, -100%)';
  }
}

/* ---- phase 32: pre-cast charge warning (amber, on the caster) ----
   Shows for INJECT_CHARGE_WARN seconds before the wind-up locks a target:
   pulsing amber ring under the caster + CHARGING label above it. Only when
   a tower is actually in injection range, so it never cries wolf. */
const chargeFx = [];
for (let i = 0; i < MAX_TELEGRAPHS; i++) {
  const ring = new THREE.Mesh(teleRingGeo, new THREE.MeshBasicMaterial({
    color: 0xffb020, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false
  }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.24;
  ring.visible = false; ring.userData.noShadow = true; scene.add(ring);
  const node = document.createElement('div');
  node.className = 'tbubble chargewarn';
  node.textContent = '\u26a0 CHARGING INJECTION';
  node.style.display = 'none';
  bubbleLayer.appendChild(node);
  chargeFx.push({ ring, node, caster: null });
}
let lastChargeLogAt = -99;
function isCharging(e) {
  return e.alive && e.injectWind <= 0 && e.stunT <= 0 &&
    e.injectTimer > 0 && e.injectTimer <= INJECT_CHARGE_WARN &&
    findInjectionTargets(e.mesh.position.x, e.mesh.position.z, e.injectRadius, 1).length > 0;
}
function updateChargeWarnings() {
  const w = window.innerWidth, h = window.innerHeight;
  const charging = enemies.filter((e) => (e.kind === 'spammer' || e.def.boss) && isCharging(e));
  for (const fx of chargeFx) {
    if (fx.caster && charging.indexOf(fx.caster) < 0) {
      /* restore the caster bubble unless the wind-up now owns it */
      if (fx.caster.bubble && fx.caster.injectWind <= 0) {
        fx.caster.bubble.scale.set(1.15, 1.15, 1);
        fx.caster.bubbleMat.color.setHex(0xffffff);
      }
      fx.caster = null; fx.ring.visible = false; fx.node.style.display = 'none';
    }
  }
  for (const e of charging) {
    if (!e.injectWarned) {
      e.injectWarned = true;
      if (state.elapsed - lastChargeLogAt >= 4) {
        lastChargeLogAt = state.elapsed;
        addLog('\u26a0 ' + e.def.name + ' charging an injection \u2014 EMP (Q), patch, or move the target', 'bad');
      }
    }
    let fx = chargeFx.find((x) => x.caster === e) || chargeFx.find((x) => !x.caster);
    if (!fx) continue;
    fx.caster = e;
    const k = 1 - Math.max(0, Math.min(1, e.injectTimer / INJECT_CHARGE_WARN)); /* 0 -> 1 */
    const pulse = 0.55 + 0.45 * Math.sin(state.elapsed * (8 + k * 14));
    fx.ring.visible = true;
    fx.ring.position.set(e.mesh.position.x, 0.24, e.mesh.position.z);
    const rr = 0.7 + 1.5 * k; /* ring grows as the cast approaches */
    fx.ring.scale.set(rr, rr, 1);
    fx.ring.material.opacity = 0.4 + 0.55 * pulse;
    if (e.bubble) { /* caster bubble swells amber while charging */
      const bs = 1.15 * (1 + 0.18 * pulse * k);
      e.bubble.scale.set(bs, bs, 1);
      e.bubbleMat.color.setHex(0xffc25a);
    }
    bubbleProj.set(e.mesh.position.x, 3.0, e.mesh.position.z).project(camera);
    if (bubbleProj.z > 1 || bubbleProj.z < -1) { fx.node.style.display = 'none'; continue; }
    fx.node.style.display = 'block';
    fx.node.style.transform = 'translate(' + ((bubbleProj.x * 0.5 + 0.5) * w).toFixed(1) + 'px, ' +
      ((-bubbleProj.y * 0.5 + 0.5) * h).toFixed(1) + 'px) translate(-50%, -100%)';
  }
}

/* ---- patch math (real multipliers used by firing code) ---- */

function recomputeTower(tower) {
  let resist = BASE_RESIST;
  let fireMul = 1;
  let rangeMul = 1;
  let immune = false;
  for (let i = 0; i < PATCH_ORDER.length; i++) {
    const p = PATCHES[PATCH_ORDER[i]];
    if (!tower.patches[p.key]) continue;
    resist += p.resist;
    fireMul *= p.fireRateMul;
    rangeMul *= p.rangeMul;
    if (p.immune) immune = true;
  }
  tower.immune = immune;
  const hasPatch = PATCH_ORDER.some((k) => tower.patches[k]);
  tower.resist = immune ? 1 : Math.min(RESIST_CAP,
    resist + (hasPatch ? state.rules.patchResistBonus : 0));
  tower.fireRateMul = fireMul;
  tower.rangeMul = rangeMul;

  /* level gains stack multiplicatively with the patch penalties */
  const lv = tower.level - 1;
  tower.fireInterval = tower.def.rate / (fireMul * LEVEL_RATE[lv] * state.rules.fireMul);
  tower.range = tower.def.range * rangeMul * LEVEL_RANGE[lv] * state.rules.rangeMul;
  tower.damage = tower.def.damage * LEVEL_DAMAGE[lv] * state.rules.damageMul;
  if (tower.type === 'frost') {
    tower.slow = FROST_SLOW[lv];
    tower.slowDur = FROST_SLOW_DUR[lv];
  }
  if (tower.type === 'purifier') {
    tower.immuneDuration = PURIFIER_IMMUNITY[lv];
  }
  if (tower.auraRing) {
    const k = tower.range / tower.baseScale;
    tower.auraRing.scale.set(k, k, 1);
    tower.auraRing.visible = !tower.compromised;
  }
  if (state.selectedTower === tower) {
    rangeRing.scale.set(tower.range, tower.range, 1);
  }
}

function resistLabel(tower) {
  return tower.immune ? 'IMMUNE' : Math.round(effectiveResist(tower) * 100) + '%';
}

/* resist including any healthy Purifier aura covering this tower */
function effectiveResist(tower) {
  if (tower.immune) return 1;
  for (let i = 0; i < towers.length; i++) {
    const p = towers[i];
    if (p.type !== 'purifier' || p.compromised) continue;
    const dx = tower.mesh.position.x - p.mesh.position.x;
    const dz = tower.mesh.position.z - p.mesh.position.z;
    if (dx * dx + dz * dz <= p.range * p.range) {
      const aura = state.adaptedType === 'purifier' ? PURIFIER_AURA_RESIST * (1 - ADAPT_RESIST) : PURIFIER_AURA_RESIST;
      return Math.min(RESIST_CAP, tower.resist + aura);
    }
  }
  return tower.resist;
}

function cleanseTower(tower, restoreTargeting) {
  if (!tower.compromised) return;
  if (restoreTargeting && tower.compromiseKind === 'rewrite' && tower.compromise && tower.compromise.originalTargeting) {
    tower.rules.targeting = tower.compromise.originalTargeting;
  }
  tower.compromised = false;
  if (tower.auraRing) tower.auraRing.visible = true;
  tower.compromiseKind = null;
  tower.compromise = null;
  tower.head.rotation.x = 0;
  tower.ring.visible = false;
  tower.ringMat.opacity = 0;
  tower.glowMat.color.setHex(tower.def.color);
  tower.glowMat.emissive.setHex(tower.def.color);
  tower.glowMat.emissiveIntensity = tower.baseGlow;
  if (state.selectedTower === tower) updatePanel();
  syncUI();
}

/* Purifier support: cleanse every compromised tower in range, then grant immunity */
function purifierPulse(tower) {
  spawnPulse(tower.mesh.position, tower.range, 0x8dff9e);
  Audio.purify();
  const r2 = tower.range * tower.range;
  let count = 0;
  let firstName = '';
  for (let i = 0; i < towers.length; i++) {
    const t = towers[i];
    if (!t.compromised) continue;
    const dx = t.mesh.position.x - tower.mesh.position.x;
    const dz = t.mesh.position.z - tower.mesh.position.z;
    if (dx * dx + dz * dz > r2) continue;
    cleanseTower(t, true);
    t.immuneUntil = state.elapsed + tower.immuneDuration * (state.adaptedType === 'purifier' ? (1 - ADAPT_RESIST) : 1);
    t.shield.visible = true;
    spawnPulse(t.mesh.position, 1.6, 0x8dff9e);
    spawnParticles(t.mesh.position, 5, fxMats.shield, 0.7, 0.4);
    if (!count) firstName = t.def.name;
    count++;
  }
  let covered = 0;
  for (let i = 0; i < towers.length; i++) {
    const t = towers[i];
    const dx = t.mesh.position.x - tower.mesh.position.x;
    const dz = t.mesh.position.z - tower.mesh.position.z;
    if (dx * dx + dz * dz <= r2) covered++;
  }
  recordUsage('purifier', count * 45 + covered * 4);
  if (count === 1) addLog('\u26a1 Purifier cleansed ' + firstName, 'good');
  else if (count > 1) addLog('\u26a1 Purifier cleansed ' + count + ' towers', 'good');
}

function compromiseTower(tower, message) {
  const dur = COMPROMISE_MIN + Math.random() * (COMPROMISE_MAX - COMPROMISE_MIN);
  let kind;
  if (tower.type === 'frost' || tower.type === 'purifier') {
    kind = 'cease';
  } else if (wave.index >= 3) {
    const r = Math.random();
    kind = r < 0.62 ? 'cease' : (r < 0.86 ? 'rewrite' : 'flip');
  } else {
    kind = Math.random() < 0.72 ? 'cease' : 'rewrite';
  }

  let originalTargeting = null;
  if (kind === 'rewrite') {
    originalTargeting = tower.rules.targeting;
    /* silently swap to a harmful rule: closest, or the new LAST (least progress) */
    tower.rules.targeting = originalTargeting === 'closest'
      ? (Math.random() < 0.5 ? 'last' : 'fastest')
      : (Math.random() < 0.5 ? 'closest' : 'last');
  }

  tower.compromised = true;
  if (tower.auraRing) tower.auraRing.visible = false;
  tower.compromiseKind = kind;
  tower.compromise = { kind, until: state.elapsed + dur, originalTargeting, dmg: 0 };
  tower.ring.visible = true;
  tower.ringMat.opacity = 0.55;
  tower.glowMat.emissive.setHex(0xff2d55);
  tower.glowMat.color.setHex(0xff9aa5);

  showTowerBubble(tower, message, 'danger', Math.max(2.8, dur * 0.65));
  addLog('\u26a0 ' + tower.def.name + ' compromised: ' + COMPROMISE_LABEL[kind], 'bad');
  addLog('\ud83d\udcac "' + message + '"', 'msg');
  Audio.alarm();
  if (state.selectedTower === tower) updatePanel();
  syncUI();
}

function resolveInjection(tower, messages) {
  if (!tower || towers.indexOf(tower) < 0) return;
  const message = messages[(Math.random() * messages.length) | 0];
  const shielded = state.elapsed < (tower.immuneUntil || 0);
  const resisted = tower.immune || shielded || Math.random() < effectiveResist(tower);
  if (resisted) {
    showTowerBubble(tower, shielded ? '\u26a1 PURIFIED' : '\ud83d\udee1 BLOCKED', 'block', 1.8);
    spawnPulse(tower.mesh.position, 1.7, 0x8dff9e);
    spawnParticles(tower.mesh.position, 5, fxMats.shield, 0.7, 0.4);
    addLog('\ud83d\udee1 ' + tower.def.name + ' blocked an injection', 'good');
    Audio.block();
  } else {
    compromiseTower(tower, message);
  }
}

function findInjectionTargets(x, z, radius, max) {
  const r2 = radius * radius;
  const clean = [];
  const dirty = [];
  for (let i = 0; i < towers.length; i++) {
    const t = towers[i];
    const dx = t.mesh.position.x - x;
    const dz = t.mesh.position.z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 > r2) continue;
    (t.compromised ? dirty : clean).push({ t, d2 });
  }
  const cmp = (a, b) => a.d2 - b.d2;
  clean.sort(cmp);
  dirty.sort(cmp);
  const picks = [];
  for (let i = 0; i < clean.length && picks.length < max; i++) picks.push(clean[i].t);
  for (let i = 0; i < dirty.length && picks.length < max; i++) picks.push(dirty[i].t);
  return picks;
}

function buyPatch(key) {
  const tower = state.selectedTower;
  const p = PATCHES[key];
  if (!tower || !p || tower.patches[key] || state.over) return;
  const cost = patchCost(key);
  if (state.credits < cost) {
    Audio.error();
    setHint('NOT ENOUGH CREDITS (' + cost + ' NEEDED)');
    return;
  }
  state.credits -= cost;
  tower.patches[key] = true;
  recomputeTower(tower);
  const wasCompromised = tower.compromised;
  if (wasCompromised) cleanseTower(tower, true);
  Audio.patch();
  addLog('\u271a ' + tower.def.name + ' patched: ' + p.name, 'good');
  if (wasCompromised) {
    spawnPulse(tower.mesh.position, 1.9, 0x8dff9e);
    addLog('\u2713 compromise purged on ' + tower.def.name, 'good');
  }
  updatePanel();
  syncUI();
}

function buyUpgrade() {
  const tower = state.selectedTower;
  if (!tower || state.over) return;
  if (tower.level >= LEVEL_MAX) { Audio.error(); return; }
  const cost = upgradeCost(tower);
  if (state.credits < cost) {
    Audio.error();
    setHint('NOT ENOUGH CREDITS (' + cost + ' NEEDED)');
    return;
  }
  state.credits -= cost;
  tower.invested += cost;
  tower.level++;
  recomputeTower(tower);
  applyLevelVisual(tower);
  tower.buildT = 0.55; /* quick settle instead of the full build pop */
  spawnParticles(tower.mesh.position, 6, fxMats.shield, 0.8, 0.5);
  spawnPulse(tower.mesh.position, 1.5, tower.def.color);
  Audio.upgrade();
  addLog('\u2b06 ' + tower.def.name + ' upgraded to Lv' + tower.level, 'good');
  /* upgrading never cleanses a compromised tower */
  updatePanel();
  syncUI();
}

/* ============================ 9. TOWER VISUALS ============================ */

/* shared level-pip + shield geometry/materials (no per-frame allocation) */
const pipGeo = new THREE.BoxGeometry(0.14, 0.1, 0.14);
const pipMat = new THREE.MeshBasicMaterial({ color: 0xeaffff });
const shieldGeo = new THREE.SphereGeometry(1.02, 12, 8);

function applyLevelVisual(tower) {
  const lvl = tower.level;
  tower.baseScale = LEVEL_SCALE[lvl - 1];
  tower.baseGlow = 1.55 + lvl * 0.45; /* phase 12: less white blow-out on pale accents */
  if (!tower.compromised) {
    tower.glowMat.emissiveIntensity = tower.baseGlow;
    tower.glowMat.color.setHex(tower.def.color);
    tower.glowMat.emissive.setHex(tower.def.color);
  }
  for (let i = 0; i < tower.pips.length; i++) tower.pips[i].visible = i < lvl;
  /* extra model parts unlocked at level 2 (index 0) and level 3 (index 1) */
  const parts = tower.levelParts || [];
  for (let i = 0; i < parts.length; i++) {
    const list = parts[i];
    const show = lvl >= i + 2;
    for (let j = 0; j < list.length; j++) list[j].visible = show;
  }
}

/* Phase 11 visibility: bright type-tinted bodies (never near-black on the
   dark board), pale armor with a colored emissive rim tint, hot accents. */
const TOWER_BODY = {
  sentry:   { body: 0x3f7ea6, armor: 0x8fc3dd },
  cannon:   { body: 0x9c6535, armor: 0xd69c58 },
  frost:    { body: 0x5d97b5, armor: 0xb4def2 },
  purifier: { body: 0x4f8264, armor: 0x93c9a4 },
  rover:    { body: 0x6b4a8f, armor: 0xb48fd6 }
};
function towerMaterials(type) {
  const def = TOWER_TYPES[type];
  const pal = TOWER_BODY[type] || TOWER_BODY.sentry;
  return {
    dark: stdMat('tw-dark-' + type, {
      color: pal.body, emissive: def.color, emissiveIntensity: 0.22,
      roughness: 0.45, metalness: 0.35
    }),
    armor: stdMat('tw-armor-' + type, {
      color: pal.armor, emissive: def.color, emissiveIntensity: 0.45,
      roughness: 0.38, metalness: 0.45
    }),
    /* Phase 12: two-tone ice — pale + deep teal shards side by side so the
       facets read at close zoom instead of one washed-out blob. Lower
       emissive than phase 11; contrast comes from the tone split. */
    ice: stdMat('tw-ice-shard', {
      color: 0xcdf3ff, emissive: 0x5fb6dd, emissiveIntensity: 0.5,
      roughness: 0.14, metalness: 0.1, transparent: true, opacity: 0.94, flatShading: true
    }),
    iceDeep: stdMat('tw-ice-deep', {
      color: 0x1d84ad, emissive: 0x0d5d85, emissiveIntensity: 0.55,
      roughness: 0.2, metalness: 0.15, transparent: true, opacity: 0.97, flatShading: true
    }),
    /* saturated icy ring — the shared glow material at full intensity
       blows pale cyan out to a plain white ring */
    frostRing: stdMat('tw-frost-ring', {
      color: 0x2fb9ec, emissive: 0x1d9fd8, emissiveIntensity: 1.15,
      roughness: 0.3, metalness: 0.2
    }),
    violet: stdMat('tw-purifier-violet', {
      color: 0x8660c2, emissive: 0x8dff9e, emissiveIntensity: 0.16,
      roughness: 0.45, metalness: 0.4
    }),
    glow: new THREE.MeshStandardMaterial({
      color: def.color, emissive: def.color, emissiveIntensity: 2.6,
      roughness: 0.3, metalness: 0.2
    })
  };
}

/* Phase 10 tower models: distinct silhouettes, one shared glowMat per tower
   (so compromise recolor still turns every accent part red), level-gated
   extra parts returned as levelParts[i] = meshes visible from level i+2. */
function createTowerVisual(type) {
  const { dark, armor, ice, iceDeep, frostRing, violet, glow } = towerMaterials(type);
  const group = new THREE.Group();
  const head = new THREE.Group();
  const levelParts = [[], []];
  let muzzle = null;

  const add = (parent, geometry, material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    parent.add(m);
    return m;
  };
  const addLevel = (lv, parent, geometry, material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const m = add(parent, geometry, material, x, y, z, rx, ry, rz);
    m.visible = false;
    levelParts[lv - 2].push(m);
    return m;
  };

  /* Phase 12 crystal: 4-sided upper spike + shorter inverted lower spike
     (bipyramid silhouette) with pale edge lines so every facet is defined
     at close zoom. Origin at the crystal's waist. */
  const iceEdgeMat = new THREE.LineBasicMaterial({
    color: 0xd6f6ff, transparent: true, opacity: 0.6
  });
  const addCrystal = (parent, r, h, material, x, y, z, rx = 0, ry = 0, rz = 0, lv = 0) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.set(rx, ry, rz);
    const key = 'p12-crystal-' + r.toFixed(2) + '-' + h.toFixed(2);
    const upper = new THREE.Mesh(
      geo(key + '-u', () => new THREE.ConeGeometry(r, h * 0.72, 4)), material);
    upper.position.y = h * 0.36;
    upper.rotation.y = Math.PI / 4;
    g.add(upper);
    const lower = new THREE.Mesh(
      geo(key + '-l', () => new THREE.ConeGeometry(r * 0.92, h * 0.34, 4)), material);
    lower.position.y = -h * 0.17;
    lower.rotation.set(Math.PI, Math.PI / 4, 0);
    g.add(lower);
    const edges = new THREE.LineSegments(
      geo(key + '-e', () => new THREE.EdgesGeometry(new THREE.ConeGeometry(r, h * 0.72, 4))),
      iceEdgeMat);
    edges.position.y = h * 0.36;
    edges.rotation.y = Math.PI / 4;
    g.add(edges);
    parent.add(g);
    if (lv) { g.visible = false; levelParts[lv - 2].push(g); }
    return g;
  };

  /* Phase 11: colored base glow disc + bright ring under every tower so it
     pops off the dark board at gameplay distance. Phase 12: saturated ring
     colors — the pale type colors read as plain white rings up close. */
  const RING_COLOR = { sentry: 0x14b6e8, cannon: 0xff8a1e, frost: 0x2fb9ec, purifier: 0x35dd62, rover: 0xc86bff };
  const baseDisc = new THREE.Mesh(
    geo('p11-base-disc', () => new THREE.CircleGeometry(0.88, 28)),
    new THREE.MeshBasicMaterial({
      color: RING_COLOR[type], transparent: true, opacity: 0.34, depthWrite: false
    })
  );
  baseDisc.rotation.x = -Math.PI / 2;
  baseDisc.position.y = 0.03;
  group.add(baseDisc);
  const baseRing = new THREE.Mesh(
    geo('p11-base-ring', () => new THREE.RingGeometry(0.88, 1.0, 36)),
    new THREE.MeshBasicMaterial({
      color: RING_COLOR[type], transparent: true, opacity: 0.95, depthWrite: false
    })
  );
  baseRing.rotation.x = -Math.PI / 2;
  baseRing.position.y = 0.045;
  group.add(baseRing);

  if (type === 'sentry') {
    /* sleek fast turret: tapered angular hull, twin barrels, sensor slit */
    add(group, geo('p10-s-base', () => new THREE.CylinderGeometry(0.5, 0.72, 0.24, 6)), dark, 0, 0.12, 0);
    add(group, geo('p10-s-cap', () => new THREE.CylinderGeometry(0.36, 0.5, 0.1, 6)), armor, 0, 0.29, 0);
    add(group, geo('p10-s-col', () => new THREE.CylinderGeometry(0.15, 0.25, 0.62, 6)), dark, 0, 0.65, 0);
    add(group, geo('p10-s-collar', () => new THREE.CylinderGeometry(0.23, 0.23, 0.09, 6)), armor, 0, 0.94, 0);
    /* rear thruster glow on the base */
    add(group, geo('p10-s-thrust', () => new THREE.BoxGeometry(0.26, 0.08, 0.06)), glow, 0, 0.16, -0.68);

    head.position.y = 1.05;
    add(head, geo('p10-s-hull', () => new THREE.BoxGeometry(0.5, 0.24, 0.62)), dark, 0, 0, 0);
    add(head, geo('p10-s-top', () => new THREE.BoxGeometry(0.38, 0.07, 0.44)), armor, 0, 0.15, -0.04);
    add(head, geo('p10-s-nose', () => new THREE.BoxGeometry(0.34, 0.19, 0.26)), armor, 0, 0, 0.4);
    add(head, geo('p10-s-shroud', () => new THREE.BoxGeometry(0.42, 0.13, 0.24)), armor, 0, 0, 0.42);
    /* twin barrels side by side with glowing tips */
    for (let s = -1; s <= 1; s += 2) {
      add(head, geo('p10-s-barrel', () => new THREE.CylinderGeometry(0.042, 0.05, 0.64, 6)), dark, s * 0.115, -0.01, 0.66, Math.PI / 2, 0, 0);
      add(head, geo('p10-s-tip', () => new THREE.CylinderGeometry(0.054, 0.054, 0.1, 6)), glow, s * 0.115, -0.01, 0.95, Math.PI / 2, 0, 0);
    }
    /* glowing sensor slit */
    add(head, geo('p10-s-eye', () => new THREE.BoxGeometry(0.26, 0.055, 0.06)), glow, 0, 0.06, 0.33);
    /* small angled fins + antenna */
    add(head, geo('p10-s-fin', () => new THREE.BoxGeometry(0.05, 0.18, 0.38)), dark, -0.31, 0.04, -0.1, 0, 0, 0.35);
    add(head, geo('p10-s-fin', () => new THREE.BoxGeometry(0.05, 0.18, 0.38)), dark, 0.31, 0.04, -0.1, 0, 0, -0.35);
    add(head, geo('p10-s-ant', () => new THREE.CylinderGeometry(0.012, 0.012, 0.34, 4)), dark, -0.17, 0.34, -0.2, 0, 0, 0.22);
    add(head, geo('p10-s-anttip', () => new THREE.SphereGeometry(0.035, 6, 5)), glow, -0.21, 0.5, -0.2);

    /* L2: extended shroud + outer winglets with glowing edges */
    addLevel(2, head, geo('p10-s-shroud2', () => new THREE.BoxGeometry(0.45, 0.06, 0.34)), armor, 0, 0.095, 0.5);
    for (let s = -1; s <= 1; s += 2) {
      addLevel(2, head, geo('p10-s-wing', () => new THREE.BoxGeometry(0.04, 0.22, 0.42)), dark, s * 0.42, 0.04, -0.12, 0, 0, -s * 0.4);
      addLevel(2, head, geo('p10-s-wingedge', () => new THREE.BoxGeometry(0.02, 0.07, 0.36)), glow, s * 0.46, 0.07, -0.12, 0, 0, -s * 0.4);
    }
    /* L3: vertical stabilizer, cheek pods, twin antenna */
    addLevel(3, head, geo('p10-s-stab', () => new THREE.BoxGeometry(0.045, 0.3, 0.34)), dark, 0, 0.3, -0.28);
    addLevel(3, head, geo('p10-s-ant2', () => new THREE.CylinderGeometry(0.012, 0.012, 0.38, 4)), dark, 0.17, 0.36, -0.2, 0, 0, -0.2);
    addLevel(3, head, geo('p10-s-anttip', () => new THREE.SphereGeometry(0.035, 6, 5)), glow, 0.21, 0.54, -0.2);
    for (let s = -1; s <= 1; s += 2) {
      addLevel(3, head, geo('p10-s-cheek', () => new THREE.BoxGeometry(0.05, 0.1, 0.24)), glow, s * 0.275, -0.01, 0.1);
    }

    muzzle = new THREE.Object3D();
    muzzle.position.set(0, -0.01, 1.0);
    head.add(muzzle);
  } else if (type === 'cannon') {
    /* heavy armored: wide tracks, sloped plates, one big braked barrel */
    add(group, geo('p10-c-chassis', () => new THREE.BoxGeometry(1.14, 0.24, 1.24)), dark, 0, 0.13, 0);
    for (let s = -1; s <= 1; s += 2) {
      add(group, geo('p10-c-track', () => new THREE.BoxGeometry(0.22, 0.3, 1.3)), dark, s * 0.59, 0.15, 0);
      add(group, geo('p10-c-fender', () => new THREE.BoxGeometry(0.26, 0.08, 1.18)), armor, s * 0.59, 0.33, 0);
      add(group, geo('p10-c-hazard', () => new THREE.BoxGeometry(0.03, 0.06, 0.78)), glow, s * 0.705, 0.17, 0);
    }
    add(group, geo('p10-c-plow', () => new THREE.BoxGeometry(1.16, 0.18, 0.16)), armor, 0, 0.16, 0.64);
    add(group, geo('p10-c-deck', () => new THREE.BoxGeometry(0.9, 0.18, 0.86)), dark, 0, 0.34, -0.02);

    head.position.y = 0.52;
    add(head, geo('p10-c-turret', () => new THREE.BoxGeometry(0.78, 0.34, 0.78)), dark, 0, 0.17, 0);
    add(head, geo('p10-c-glacis', () => new THREE.BoxGeometry(0.72, 0.14, 0.42)), armor, 0, 0.33, 0.22, -0.38, 0, 0);
    add(head, geo('p10-c-side', () => new THREE.BoxGeometry(0.1, 0.28, 0.6)), armor, -0.42, 0.22, 0, 0, 0, 0.28);
    add(head, geo('p10-c-side', () => new THREE.BoxGeometry(0.1, 0.28, 0.6)), armor, 0.42, 0.22, 0, 0, 0, -0.28);
    add(head, geo('p10-c-bustle', () => new THREE.BoxGeometry(0.58, 0.26, 0.28)), dark, 0, 0.2, -0.45);
    add(head, geo('p10-c-hatch', () => new THREE.CylinderGeometry(0.2, 0.22, 0.05, 8)), glow, 0, 0.36, -0.06);
    add(head, geo('p10-c-frontstrip', () => new THREE.BoxGeometry(0.5, 0.05, 0.04)), glow, 0, 0.2, 0.405);

    /* one big barrel with shroud, muzzle brake and glowing bore ring */
    add(head, geo('p10-c-breech', () => new THREE.BoxGeometry(0.36, 0.32, 0.34)), dark, 0, 0.25, 0.36);
    add(head, geo('p10-c-barrel', () => new THREE.CylinderGeometry(0.16, 0.19, 1.0, 8)), dark, 0, 0.25, 0.86, Math.PI / 2, 0, 0);
    add(head, geo('p10-c-shroud', () => new THREE.CylinderGeometry(0.23, 0.23, 0.22, 8)), armor, 0, 0.25, 0.52, Math.PI / 2, 0, 0);
    add(head, geo('p10-c-brake', () => new THREE.BoxGeometry(0.42, 0.32, 0.26)), dark, 0, 0.25, 1.35);
    add(head, geo('p10-c-bore', () => new THREE.TorusGeometry(0.15, 0.04, 5, 14)), glow, 0, 0.25, 1.48);
    /* ammo drum right, side pod left, sensor mast */
    add(head, geo('p10-c-drum', () => new THREE.CylinderGeometry(0.17, 0.17, 0.4, 8)), dark, 0.5, 0.24, -0.08);
    add(head, geo('p10-c-drumring', () => new THREE.CylinderGeometry(0.185, 0.185, 0.07, 8)), glow, 0.5, 0.32, -0.08);
    add(head, geo('p10-c-pod', () => new THREE.BoxGeometry(0.22, 0.26, 0.42)), armor, -0.5, 0.22, -0.12);
    add(head, geo('p10-c-podstrip', () => new THREE.BoxGeometry(0.04, 0.06, 0.32)), glow, -0.62, 0.22, -0.12);
    add(head, geo('p10-c-mast', () => new THREE.CylinderGeometry(0.02, 0.02, 0.32, 4)), dark, -0.18, 0.55, -0.2);
    add(head, geo('p10-c-masttip', () => new THREE.SphereGeometry(0.04, 6, 5)), glow, -0.18, 0.72, -0.2);

    /* L2: heavy side skirts, roof plate, front pod */
    for (let s = -1; s <= 1; s += 2) {
      addLevel(2, group, geo('p10-c-skirt', () => new THREE.BoxGeometry(0.08, 0.26, 0.84)), armor, s * 0.72, 0.36, 0.04);
    }
    addLevel(2, head, geo('p10-c-roof', () => new THREE.BoxGeometry(0.5, 0.06, 0.42)), armor, 0, 0.38, -0.14);
    addLevel(2, head, geo('p10-c-pod2', () => new THREE.BoxGeometry(0.2, 0.22, 0.3)), armor, -0.5, 0.22, 0.28);
    /* L3: rear ammo rack, exhaust stacks, skirt glow strips */
    addLevel(3, head, geo('p10-c-rack', () => new THREE.BoxGeometry(0.5, 0.18, 0.2)), armor, 0, 0.3, -0.64);
    for (let s = -1; s <= 1; s += 2) {
      addLevel(3, head, geo('p10-c-exhaust', () => new THREE.CylinderGeometry(0.05, 0.06, 0.3, 5)), dark, s * 0.32, 0.45, -0.34);
      addLevel(3, group, geo('p10-c-skirtglow', () => new THREE.BoxGeometry(0.02, 0.06, 0.6)), glow, s * 0.765, 0.4, 0.04);
    }
    addLevel(3, head, geo('p10-c-brakefin', () => new THREE.BoxGeometry(0.48, 0.04, 0.1)), glow, 0, 0.25, 1.3);

    muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.25, 1.52);
    head.add(muzzle);
  } else if (type === 'purifier') {
    /* EMP support pylon: tall stem, glowing orb, tilted rotating ring, prongs */
    add(group, geo('p10-p-base', () => new THREE.CylinderGeometry(0.58, 0.72, 0.2, 8)), dark, 0, 0.1, 0);
    add(group, geo('p10-p-padring', () => new THREE.TorusGeometry(0.68, 0.05, 5, 22)), glow, 0, 0.22, 0, Math.PI / 2, 0, 0);
    add(group, geo('p10-p-step', () => new THREE.CylinderGeometry(0.4, 0.46, 0.1, 8)), armor, 0, 0.24, 0);
    add(group, geo('p10-p-collar', () => new THREE.CylinderGeometry(0.28, 0.36, 0.1, 6)), violet, 0, 0.33, 0);
    add(group, geo('p10-p-stem', () => new THREE.CylinderGeometry(0.14, 0.24, 0.62, 6)), dark, 0, 0.66, 0);
    add(group, geo('p10-p-strip', () => new THREE.BoxGeometry(0.05, 0.4, 0.05)), glow, 0, 0.66, 0.19);
    /* two base prongs (level 2 adds two more) */
    for (let s = -1; s <= 1; s += 2) {
      add(group, geo('p10-p-strut', () => new THREE.BoxGeometry(0.07, 0.34, 0.07)), dark, s * 0.31, 0.5, 0, 0, 0, -s * 0.28);
      add(group, geo('p10-p-prong', () => new THREE.CylinderGeometry(0.024, 0.04, 0.96, 5)), dark, s * 0.44, 0.8, 0, 0, 0, -s * 0.06);
      add(group, geo('p10-p-prongtip', () => new THREE.OctahedronGeometry(0.07, 0)), glow, s * 0.41, 1.32, 0);
    }

    head.position.y = 1.05;
    add(head, geo('p10-p-orb', () => new THREE.IcosahedronGeometry(0.24, 0)), glow, 0, 0, 0);
    /* tilted ring with orbit nodes: precesses as the head spins */
    const ringG = new THREE.Group();
    ringG.rotation.x = 1.15;
    add(ringG, geo('p10-p-ring', () => new THREE.TorusGeometry(0.44, 0.055, 6, 20)), glow);
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3;
      add(ringG, geo('p10-p-node', () => new THREE.OctahedronGeometry(0.055, 0)), glow, Math.sin(a) * 0.44, Math.cos(a) * 0.44, 0);
    }
    head.add(ringG);

    /* L2: second ring, front/back prongs */
    const ring2 = new THREE.Group();
    ring2.rotation.x = -0.85;
    ring2.visible = false;
    add(ring2, geo('p10-p-ring2', () => new THREE.TorusGeometry(0.6, 0.035, 5, 22)), glow);
    for (let i = 0; i < 2; i++) {
      const a = i * Math.PI + 0.6;
      add(ring2, geo('p10-p-node', () => new THREE.OctahedronGeometry(0.055, 0)), glow, Math.sin(a) * 0.6, Math.cos(a) * 0.6, 0);
    }
    head.add(ring2);
    levelParts[0].push(ring2);
    for (let s = -1; s <= 1; s += 2) {
      addLevel(2, group, geo('p10-p-prong2', () => new THREE.CylinderGeometry(0.024, 0.04, 0.9, 5)), dark, 0, 0.77, s * 0.44, -s * 0.06, 0, 0);
      addLevel(2, group, geo('p10-p-prongtip', () => new THREE.OctahedronGeometry(0.07, 0)), glow, 0, 1.26, s * 0.41);
    }
    /* L3: crown spire, halo ring, outer base prong tips */
    addLevel(3, head, geo('p10-p-spire', () => new THREE.CylinderGeometry(0.014, 0.03, 0.3, 4)), dark, 0, 0.42, 0);
    addLevel(3, head, geo('p10-p-spiretip', () => new THREE.OctahedronGeometry(0.065, 0)), glow, 0, 0.6, 0);
    addLevel(3, group, geo('p10-p-halo', () => new THREE.TorusGeometry(0.3, 0.035, 5, 18)), glow, 0, 0.38, 0, Math.PI / 2, 0, 0);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      addLevel(3, group, geo('p10-p-fin', () => new THREE.BoxGeometry(0.06, 0.18, 0.02)), violet, Math.sin(a) * 0.36, 0.4, Math.cos(a) * 0.36, 0, a, 0);
    }

    muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0, 0);
    head.add(muzzle);
  } else if (type === 'rover') {
    /* wheeled mobile turret: low chassis on 4 spinning wheels, rotating
       gun head, antenna — reads as a vehicle, not a fixed tower */
    add(group, geo('p24-r-chassis', () => new THREE.BoxGeometry(0.92, 0.26, 1.24)), dark, 0, 0.34, 0);
    add(group, geo('p24-r-nose', () => new THREE.BoxGeometry(0.74, 0.18, 0.34)), armor, 0, 0.3, 0.72, -0.25, 0, 0);
    add(group, geo('p24-r-deck', () => new THREE.BoxGeometry(0.7, 0.12, 0.8)), armor, 0, 0.52, -0.08);
    add(group, geo('p24-r-strip', () => new THREE.BoxGeometry(0.5, 0.05, 0.05)), glow, 0, 0.38, 0.86);
    for (let s = -1; s <= 1; s += 2) {
      add(group, geo('p24-r-sideglow', () => new THREE.BoxGeometry(0.03, 0.06, 0.8)), glow, s * 0.47, 0.34, 0);
    }
    const wheels = [];
    for (const wx of [-0.52, 0.52]) for (const wz of [-0.42, 0.42]) {
      const wheel = new THREE.Group();
      wheel.position.set(wx, 0.24, wz);
      const tire = new THREE.Mesh(geo('p24-r-wheel', () => new THREE.CylinderGeometry(0.24, 0.24, 0.16, 10)), dark);
      tire.rotation.z = Math.PI / 2;
      wheel.add(tire);
      const hub = new THREE.Mesh(geo('p24-r-hub', () => new THREE.CylinderGeometry(0.1, 0.1, 0.18, 8)), glow);
      hub.rotation.z = Math.PI / 2;
      wheel.add(hub);
      group.add(wheel);
      wheels.push(wheel);
    }
    group.userData.wheels = wheels;

    head.position.y = 0.72;
    add(head, geo('p24-r-turret', () => new THREE.BoxGeometry(0.52, 0.26, 0.6)), dark, 0, 0.1, 0);
    add(head, geo('p24-r-turrettop', () => new THREE.BoxGeometry(0.4, 0.08, 0.44)), armor, 0, 0.26, -0.04);
    add(head, geo('p24-r-eye', () => new THREE.BoxGeometry(0.28, 0.06, 0.05)), glow, 0, 0.16, 0.31);
    add(head, geo('p24-r-barrel', () => new THREE.CylinderGeometry(0.05, 0.065, 0.72, 6)), dark, 0, 0.12, 0.62, Math.PI / 2, 0, 0);
    add(head, geo('p24-r-tip', () => new THREE.CylinderGeometry(0.07, 0.07, 0.1, 6)), glow, 0, 0.12, 0.96, Math.PI / 2, 0, 0);
    add(head, geo('p24-r-ant', () => new THREE.CylinderGeometry(0.012, 0.012, 0.42, 4)), dark, -0.18, 0.48, -0.2, 0, 0, 0.18);
    add(head, geo('p24-r-anttip', () => new THREE.SphereGeometry(0.04, 6, 5)), glow, -0.22, 0.68, -0.2);
    /* L2: side pods + rear rack; L3: twin barrel + roof sensor */
    for (let s = -1; s <= 1; s += 2) {
      addLevel(2, group, geo('p24-r-pod', () => new THREE.BoxGeometry(0.16, 0.22, 0.5)), armor, s * 0.56, 0.52, -0.1);
    }
    addLevel(2, group, geo('p24-r-rack', () => new THREE.BoxGeometry(0.6, 0.16, 0.18)), armor, 0, 0.5, -0.62);
    addLevel(3, head, geo('p24-r-barrel2', () => new THREE.CylinderGeometry(0.04, 0.05, 0.66, 6)), dark, 0.16, 0.12, 0.58, Math.PI / 2, 0, 0);
    addLevel(3, head, geo('p24-r-tip2', () => new THREE.CylinderGeometry(0.055, 0.055, 0.09, 6)), glow, 0.16, 0.12, 0.9, Math.PI / 2, 0, 0);
    addLevel(3, head, geo('p24-r-sensor', () => new THREE.OctahedronGeometry(0.09, 0)), glow, 0, 0.42, 0.05);

    muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.12, 1.02);
    head.add(muzzle);
  } else {
    /* Phase 12 frost: open cluster of two-tone faceted crystals leaning
       outward around a floating core that stays visible through the gaps
       (the old central cone hid the core and read as one teal blob). */
    add(group, geo('p10-f-base', () => new THREE.CylinderGeometry(0.56, 0.72, 0.18, 8)), dark, 0, 0.09, 0);
    add(group, geo('p10-f-step', () => new THREE.CylinderGeometry(0.34, 0.48, 0.12, 8)), armor, 0, 0.2, 0);
    /* saturated icy rings instead of the white-blown shared glow */
    add(group, geo('p12-f-ring', () => new THREE.TorusGeometry(0.63, 0.045, 6, 28)), frostRing, 0, 0.2, 0, Math.PI / 2, 0, 0);
    add(group, geo('p12-f-ring-in', () => new THREE.TorusGeometry(0.45, 0.024, 5, 24)), frostRing, 0, 0.27, 0, Math.PI / 2, 0, 0);
    /* small base crystals, alternating deep/pale, tilted outward */
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3 + 0.3;
      addCrystal(group, 0.1, 0.44, i % 2 ? ice : iceDeep,
        Math.sin(a) * 0.47, 0.38, Math.cos(a) * 0.47,
        Math.cos(a) * 0.38, a, -Math.sin(a) * 0.38);
    }

    head.position.y = 0.92;
    /* floating glowing core, clear of the shards so it always reads;
       white-hot center inside a cyan shell */
    add(head, geo('p12-f-core', () => new THREE.OctahedronGeometry(0.21, 0)), glow, 0, 0.24, 0);
    add(head, geo('p12-f-core-in', () => new THREE.OctahedronGeometry(0.11, 0)),
      stdMat('tw-core-white', { color: 0xffffff, emissive: 0xeaf9ff, emissiveIntensity: 1.6, roughness: 0.2 }),
      0, 0.24, 0);
    /* five main shards of varied height leaning outward around the core */
    const shardSpec = [
      [0.17, 1.18, 0.27, 0.2], [0.15, 0.92, 0.3, 1.45],
      [0.16, 1.05, 0.28, 2.7], [0.14, 0.8, 0.31, 3.95],
      [0.15, 0.98, 0.29, 5.2]
    ];
    for (let i = 0; i < shardSpec.length; i++) {
      const sp = shardSpec[i];
      addCrystal(head, sp[0], sp[1], i % 2 ? iceDeep : ice,
        Math.sin(sp[3]) * sp[2], 0.02, Math.cos(sp[3]) * sp[2],
        Math.cos(sp[3]) * 0.34, sp[3], -Math.sin(sp[3]) * 0.34);
    }
    /* three small crystals floating on the orbit ring (head spins slowly,
       so they circle the core) */
    add(head, geo('p12-f-orbit', () => new THREE.TorusGeometry(0.54, 0.018, 4, 24)), frostRing, 0, 0.3, 0, Math.PI / 2, 0, 0);
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3 + 0.5;
      addCrystal(head, 0.07, 0.3, i % 2 ? ice : iceDeep,
        Math.sin(a) * 0.54, 0.34, Math.cos(a) * 0.54,
        Math.cos(a) * 0.5, a, -Math.sin(a) * 0.5);
    }

    /* L2: extra outer crystals + lower icy ring */
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + 0.85;
      addCrystal(head, 0.11, 0.62, i % 2 ? ice : iceDeep,
        Math.sin(a) * 0.42, -0.06, Math.cos(a) * 0.42,
        Math.cos(a) * 0.48, a, -Math.sin(a) * 0.48, 2);
    }
    addLevel(2, head, geo('p12-f-ring2', () => new THREE.TorusGeometry(0.44, 0.022, 4, 20)), frostRing, 0, -0.14, 0, Math.PI / 2, 0, 0);
    /* L3: crown crystals above the core + tall outer spire + outer base ring */
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3 + 0.4;
      addCrystal(head, 0.07, 0.4, i % 2 ? iceDeep : ice,
        Math.sin(a) * 0.16, 0.62, Math.cos(a) * 0.16,
        Math.cos(a) * 0.3, a, -Math.sin(a) * 0.3, 3);
    }
    addCrystal(head, 0.1, 0.78, iceDeep, 0.38, 0.14, -0.22, 0.18, 0.6, -0.36, 3);
    addLevel(3, group, geo('p12-f-outer-ring', () => new THREE.TorusGeometry(0.74, 0.028, 4, 28)), frostRing, 0, 0.13, 0, Math.PI / 2, 0, 0);

    muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0, 0);
    head.add(muzzle);
  }

  group.add(head);
  group.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
  });

  return { group, head, muzzle, glowMat: glow, levelParts, wheels: group.userData.wheels || [] };
}

/* ============================ 10. TOWERS ============================ */

function canBuildAt(col, row) {
  if (col < 0 || row < 0 || col >= COLS || row >= ROWS) return false;
  if (pathCells.has(col + ',' + row)) return false;
  if (towerAt.has(col + ',' + row)) return false;
  return true;
}

function createTower(type, col, row) {
  const def = TOWER_TYPES[type];
  const vis = createTowerVisual(type);
  const pos = cellToWorld(col, row);
  vis.group.position.copy(pos);
  vis.group.position.y = 0.3; /* phase 15: raised tile plate top */
  scene.add(vis.group);

  /* red compromise ring, hidden until an injection lands */
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xff2d55, transparent: true, opacity: 0,
    side: THREE.DoubleSide, depthWrite: false
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 40), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.16;
  ring.visible = false;
  vis.group.add(ring);

  /* level pips at the base — three cheap boxes, only the earned ones visible */
  const pips = [];
  for (let i = 0; i < LEVEL_MAX; i++) {
    const pip = new THREE.Mesh(pipGeo, pipMat);
    const a = (i - 1) * 0.5;
    pip.position.set(Math.sin(a) * 0.62, 0.3, Math.cos(a) * 0.62);
    pip.rotation.y = a;
    pip.visible = false;
    vis.group.add(pip);
    pips.push(pip);
  }

  /* green shield bubble shown while a Purifier's immunity is active */
  const shieldMat = new THREE.MeshBasicMaterial({
    color: 0x8dff9e, transparent: true, opacity: 0.16, depthWrite: false
  });
  const shield = new THREE.Mesh(shieldGeo, shieldMat);
  shield.position.y = 0.75;
  shield.visible = false;
  vis.group.add(shield);

  /* phase 21: persistent Purifier aura ring at exact range (unit ring,
     rescaled in recalcStats to cancel tower mesh scale) */
  let auraRing = null;
  if (type === 'purifier') {
    auraRing = new THREE.Group();
    const auraOutline = new THREE.Mesh(new THREE.RingGeometry(0.965, 1, 72),
      new THREE.MeshBasicMaterial({ color: 0x35dd62, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }));
    const auraFill = new THREE.Mesh(new THREE.CircleGeometry(1, 72),
      new THREE.MeshBasicMaterial({ color: 0x35dd62, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false }));
    auraFill.position.z = -0.01;
    /* the aura disc must never intercept clicks: it spans the whole range,
       so raycast picking would reselect the Purifier instead of building
       on any free cell inside the aura (found in 2026-12-16 playtest) */
    auraOutline.raycast = () => {};
    auraFill.raycast = () => {};
    auraRing.add(auraOutline); auraRing.add(auraFill);
    auraRing.rotation.x = -Math.PI / 2;
    auraRing.position.y = 0.14;
    const k = def.range / LEVEL_SCALE[0];
    auraRing.scale.set(k, k, 1);
    vis.group.add(auraRing);
  }

  const tower = {
    type,
    def,
    col,
    row,
    mesh: vis.group,
    head: vis.head,
    muzzle: vis.muzzle,
    glowMat: vis.glowMat,
    levelParts: vis.levelParts || [],
    ring,
    ringMat,
    pips,
    shield,
    shieldMat,
    auraRing,
    wheels: vis.wheels || [],
    moveTarget: null, /* current route waypoint (world x/z) */
    movePath: [],     /* queued route cells [{col,row,x,z}], never on the track */
    heading: 0,
    range: def.range,
    damage: def.damage,
    slow: def.slow,
    slowDur: def.slowDur || 0,
    immuneDuration: PURIFIER_IMMUNITY[0],
    level: 1,
    invested: def.cost,
    baseScale: LEVEL_SCALE[0],
    baseGlow: 2.0,
    cooldown: 0.35 + Math.random() * 0.2,
    recoil: 0,
    target: null,
    rules: { targeting: 'first', priority: null },
    compromised: false,
    compromiseKind: null,
    compromise: null,
    patches: {},
    resist: BASE_RESIST,
    immune: false,
    immuneUntil: 0,
    fireRateMul: 1,
    rangeMul: 1,
    fireInterval: def.rate,
    pulse: Math.random() * Math.PI * 2
  };

  /* invisible cell-sized hit box: the visible tower is small and tall, so
     clicks on its head would otherwise land on the cell behind it */
  const hitBox = new THREE.Mesh(
    new THREE.BoxGeometry(1.7, 1.9, 1.7),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false })
  );
  hitBox.position.y = 0.95;
  vis.group.add(hitBox);

  vis.group.userData.tower = tower;
  towers.push(tower);
  towerAt.set(col + ',' + row, tower);
  recomputeTower(tower);
  applyLevelVisual(tower);
  return tower;
}

function removeTower(tower) {
  tower.moveTarget = null;
  tower.movePath = [];
  scene.remove(tower.mesh);
  towerAt.delete(tower.col + ',' + tower.row);
  const i = towers.indexOf(tower);
  if (i >= 0) towers.splice(i, 1);
  if (state.selectedTower === tower) selectTower(null);
}

function pickTarget(tower) {
  let best = null;
  let bestScore = -Infinity;
  let boss = null;
  let maxNonBossProgress = -Infinity;
  const r2 = tower.range * tower.range;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e.alive) continue;
    const dx = e.mesh.position.x - tower.mesh.position.x;
    const dz = e.mesh.position.z - tower.mesh.position.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > r2) continue;

    if (e.def.boss) {
      boss = e;
    } else if (e.progress > maxNonBossProgress) {
      maxNonBossProgress = e.progress;
    }

    /* phase 28: towers prefer a shielded enemy (AEGIS) so its shield gets
       broken instead of it being ignored behind faster trash. Bonus is
       soft — a runner far ahead / a sprinter still wins — and 'last'
       (the corrupted rewrite rule) is untouched. Compromised towers
       keep their corrupted behavior, same as boss priority. */
    const shieldBonus = (!tower.compromised && e.shield > 0 && !e.def.boss) ? 1 : 0;
    let score;
    switch (tower.rules.targeting) {
      case 'fastest': score = e.speedNow + shieldBonus * 1.5; break;
      case 'strongest': score = e.hp + (e.shield || 0); break;
      case 'closest': score = -d2 + shieldBonus * 8; break;
      case 'last': score = -e.progress; break;
      case 'first':
      default: score = e.progress + shieldBonus * 8; break;
    }
    if (score > bestScore) { bestScore = score; best = e; }
  }

  /* Boss priority (phase 8 softening): an uncompromised tower engages the
     OVERLORD only when no non-boss enemy AHEAD of it (progress > boss.progress)
     is inside this tower's range. If trash is ahead in range, fall back to the
     tower's normal targeting rule so tanks/escorts don't leak. A compromised
     (rewritten) tower keeps its corrupted rule. */
  if (boss && !tower.compromised && maxNonBossProgress <= boss.progress) return boss;
  return best;
}

const tmpMuzzle = new THREE.Vector3();
const tmpTarget = new THREE.Vector3();

const dmgPos = new THREE.Vector3();
function flushDamageNumber(e, killing) {
  const amount = e.dmgAccum || 0;
  e.dmgAccum = 0;
  e.dmgNumAt = state.elapsed;
  if (amount < 0.5) return;
  const boss = !!e.def.boss;
  const crit = !boss && amount >= 45; /* visual only: heavy accumulated hit */
  dmgPos.set(e.mesh.position.x, e.mesh.position.y + e.barY + 0.3, e.mesh.position.z);
  spawnDamageNumber(dmgPos, amount,
    boss ? 'boss' : crit ? 'crit' : (e.dmgSource || ''),
    boss || crit || killing);
}

function damageEnemy(e, amount, source = 'sentry', attackerPos = null) {
  if (!e.alive) return;
  if (source === state.adaptedType) amount *= (1 - ADAPT_RESIST);
  recordUsage(source, amount);
  /* phase 31: AEGIS rear weakness — its shield faces forward along the
     path; a shot from the rear cone (position the Rover behind it) hits
     the exposed core: bypasses the shield and deals +50%. */
  let rearHit = false;
  if (e.kind === 'aegis' && attackerPos) {
    const fx = Math.sin(e.mesh.rotation.y), fz = Math.cos(e.mesh.rotation.y);
    const ax = attackerPos.x - e.mesh.position.x;
    const az = attackerPos.z - e.mesh.position.z;
    const ad = Math.hypot(ax, az);
    if (ad > 0.01 && (ax * fx + az * fz) / ad < AEGIS_REAR_DOT) rearHit = true;
  }
  if (rearHit) {
    amount *= AEGIS_REAR_MUL;
    e.rearHits = (e.rearHits || 0) + 1;
    spawnParticles(e.mesh.position, 6, fxMats.orange, 1.1, 0.6, { up: 0.9 });
    if (state.elapsed - (e.rearLogAt || -9) > 4) {
      e.rearLogAt = state.elapsed;
      addLog('\ud83c\udfaf AEGIS rear core hit \u2014 shield bypassed (+50%)', 'good');
    }
  }
  if (e.shield > 0 && !rearHit) {
    const absorbed = Math.min(e.shield, amount);
    e.shield -= absorbed;
    amount -= absorbed;
    if (e.shield <= 0) {
      e.shield = 0;
      if (e.anim && e.anim.shieldBubble) e.anim.shieldBubble.visible = false;
      spawnPulse(e.mesh.position, 1.4, 0x3da9ff);
      addLog('\u26e8 ' + e.def.name + ' shield broken', 'good');
    }
    if (amount <= 0) { e.dmgSource = source; return; }
  }
  e.hp -= amount;
  /* boss shield phases (L3/L4): trigger once per threshold */
  if (e.def.boss && e.shieldPhases && e.shieldPhases.length && e.hp > 0 &&
      e.hp <= e.maxHp * e.shieldPhases[0]) {
    e.shieldPhases.shift();
    e.shield = 180;
    if (e.anim && e.anim.shieldBubble) e.anim.shieldBubble.visible = true;
    spawnPulse(e.mesh.position, 3.2, 0x3da9ff);
    showBanner('\u26a0 OVERLORD SHIELD', 'BREAK THE SHIELD TO DAMAGE IT', true);
    addLog('\u26a0 OVERLORD raised a 180 shield', 'bad');
  }
  e.dmgAccum = (e.dmgAccum || 0) + amount;
  e.dmgSource = source;
  if (e.hp <= 0) {
    flushDamageNumber(e, true);
    killEnemy(e, true);
  } else if (state.elapsed - (e.dmgNumAt || -9) >= (e.def.boss ? 0.14 : 0.24)) {
    flushDamageNumber(e, false);
  }
}

function towerFire(tower, target) {
  const def = tower.def;
  tower.cooldown = tower.fireInterval;
  tower.recoil = 1;

  tower.muzzle.getWorldPosition(tmpMuzzle);
  tmpTarget.copy(target.mesh.position);
  tmpTarget.y += 0.5;

  if (def.splash > 0) {
    spawnTracer(tmpMuzzle, tmpTarget, tracerMats.orange, 0.11);
    spawnFlash(tmpMuzzle, 0.5, 0xffa53d, 0.09, 0.75);
    spawnHitSparks(tmpMuzzle, fxMats.orange, 3 + tower.level - 1);
    spawnExplosion(tmpTarget, 0.85, fxMats.orange, 0xffa53d);
    spawnPulse(tmpTarget, def.splash, 0xffa53d);
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.alive) continue;
      const dx = e.mesh.position.x - tmpTarget.x;
      const dz = e.mesh.position.z - tmpTarget.z;
      const d = Math.hypot(dx, dz);
      if (d <= def.splash) {
        const falloff = 0.6 + 0.4 * (1 - d / def.splash);
        damageEnemy(e, tower.damage * falloff, 'cannon', tower.mesh.position);
      }
    }
  } else if (tower.type === 'rover') {
    /* violet, longer-lived tracer so Rover fire reads clearly on the move */
    spawnTracer(tmpMuzzle, tmpTarget, tracerMats.violet, 0.1);
    spawnFlash(tmpMuzzle, 0.34, 0xc86bff, 0.07, 0.75);
    spawnHitSparks(tmpMuzzle, fxMats.hot, 2 + tower.level - 1);
    spawnHitSparks(tmpTarget, fxMats.hot, 5);
    damageEnemy(target, tower.damage, 'rover', tower.mesh.position);
    if (Math.random() > 0.5) Audio.hit();
  } else {
    spawnTracer(tmpMuzzle, tmpTarget, tracerMats.cyan, 0.06);
    spawnFlash(tmpMuzzle, 0.3, 0x74efff, 0.06, 0.7);
    spawnHitSparks(tmpMuzzle, fxMats.cyan, 2 + tower.level - 1);
    spawnHitSparks(tmpTarget, fxMats.hot, 5);
    damageEnemy(target, tower.damage, 'sentry', tower.mesh.position);
    if (Math.random() > 0.5) Audio.hit();
  }
  Audio.shoot(tower.type);
}

const frostTarget = new THREE.Vector3();
const coreAim = new THREE.Vector3();

/* loyalty-flipped tower shoots the DATA CORE for chip damage (capped per compromise) */
function flipFire(tower, dt) {
  const c = tower.compromise;
  if (!c) return;
  coreAim.copy(coreGroup.position);
  coreAim.y = 1.2;

  const dx = coreAim.x - tower.mesh.position.x;
  const dz = coreAim.z - tower.mesh.position.z;
  const want = Math.atan2(dx, dz) - tower.mesh.rotation.y;
  let diff = want - tower.head.rotation.y;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  tower.head.rotation.y += diff * Math.min(1, dt * 6);
  tower.head.rotation.x += (0.14 - tower.head.rotation.x) * Math.min(1, dt * 5);

  if (tower.cooldown > 0 || c.dmg >= FLIP_DAMAGE_CAP) return;
  tower.cooldown = 1.0;
  c.dmg++;
  tower.recoil = 1;
  tower.muzzle.getWorldPosition(tmpMuzzle);
  spawnTracer(tmpMuzzle, coreAim, tracerMats.red, 0.12);
  spawnFlash(tmpMuzzle, 0.32, 0xff2d55, 0.07, 0.7);
  spawnHitSparks(coreAim, fxMats.red, 6);
  addShake(0.045, 0.16);
  spawnPulse(coreGroup.position, 1.3, 0xff2d55);
  state.coreHp = Math.max(0, state.coreHp - 1);
  flashDamage();
  Audio.flip();
  if (state.coreHp <= 0) loseGame();
}

/* ROVER movement (phase 26): Ramzi — the Rover must not drive over the
   track ("saka"). It pathfinds cell-to-cell with BFS over free ground,
   avoiding every path cell and every occupied cell, and drives the route
   waypoint by waypoint. The destination cell is reserved in towerAt the
   moment the order is given, so nothing can build on it. It keeps firing
   while moving (updateTower firing logic is untouched). If no route
   exists the order is refused and the Rover stays put. */
function roverCellOf(tower) {
  /* nearest cell to the Rover's physical position; while driving a route
     this is always one of the route's own (off-track) cells */
  return [
    Math.min(COLS - 1, Math.max(0, Math.round(tower.mesh.position.x / CELL + (COLS - 1) / 2))),
    Math.min(ROWS - 1, Math.max(0, Math.round(tower.mesh.position.z / CELL + (ROWS - 1) / 2)))
  ];
}

function findRoverRoute(tower, col, row) {
  if (col < 0 || row < 0 || col >= COLS || row >= ROWS) return null;
  if (pathCells.has(col + ',' + row)) return null;
  const occupant = towerAt.get(col + ',' + row);
  if (occupant && occupant !== tower) return null;
  const [sc, sr] = roverCellOf(tower);
  if (pathCells.has(sc + ',' + sr)) return null; /* should never happen */
  const key = (c, r) => c + ',' + r;
  const prev = new Map([[key(sc, sr), null]]);
  const queue = [[sc, sr]];
  for (let qi = 0; qi < queue.length; qi++) {
    const [c, r] = queue[qi];
    if (c === col && r === row) break;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = c + dc, nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= COLS || nr >= ROWS) continue;
      if (prev.has(key(nc, nr))) continue;
      if (pathCells.has(key(nc, nr))) continue; /* never cross the track */
      const occ = towerAt.get(key(nc, nr));
      if (occ && occ !== tower) continue; /* never drive through a tower */
      prev.set(key(nc, nr), [c, r]);
      queue.push([nc, nr]);
    }
  }
  if (!prev.has(key(col, row))) return null;
  const cells = [];
  let cur = [col, row];
  while (cur) {
    cells.push(cur);
    cur = prev.get(key(cur[0], cur[1]));
  }
  cells.reverse();
  /* drop the start cell unless it is also the destination (drive back to
     its centre); every remaining cell is off-track and unoccupied */
  const route = (cells.length > 1 ? cells.slice(1) : cells).map(([c, r]) => {
    const p = cellToWorld(c, r);
    return { col: c, row: r, x: p.x, z: p.z };
  });
  return route;
}

function orderRoverMove(tower, col, row) {
  if (!tower || !tower.def.mobile) return false;
  /* already heading to (or parked on) that exact cell: keep going */
  if (col === tower.col && row === tower.row) return true;
  if (!canBuildAt(col, row)) return false;
  const route = findRoverRoute(tower, col, row);
  if (!route) return false; /* no way around the track: refuse, stay put */
  towerAt.delete(tower.col + ',' + tower.row);
  tower.col = col;
  tower.row = row;
  towerAt.set(col + ',' + row, tower);
  tower.movePath = route;
  tower.moveTarget = route[0] || null;
  return true;
}

function updateRoverMove(tower, dt) {
  if (!tower.def.mobile || !tower.movePath || tower.movePath.length === 0) return;
  if (tower.compromised && tower.compromiseKind === 'cease') return; /* injected: halted */
  let step = tower.def.moveSpeed * dt;
  let drove = 0;
  while (step > 0 && tower.movePath.length > 0) {
    const wp = tower.movePath[0];
    /* a tower built on our next route cell since the order: replan around
       it; if the way is now fully blocked, stop where we are (off-track)
       and take that cell as home instead of driving through anything */
    const occ = towerAt.get(wp.col + ',' + wp.row);
    if (occ && occ !== tower) {
      const route = findRoverRoute(tower, tower.col, tower.row);
      if (route && route.length > 0) {
        tower.movePath = route;
        continue;
      }
      const [hc, hr] = roverCellOf(tower);
      towerAt.delete(tower.col + ',' + tower.row);
      tower.col = hc;
      tower.row = hr;
      if (!towerAt.has(hc + ',' + hr)) towerAt.set(hc + ',' + hr, tower);
      tower.movePath = [];
      tower.moveTarget = null;
      if (state.selectedTower === tower) {
        setHint('ROVER BLOCKED \u2014 NO ROUTE AROUND THE PATH');
        updatePanel();
      }
      break;
    }
    const dx = wp.x - tower.mesh.position.x;
    const dz = wp.z - tower.mesh.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.02) {
      tower.mesh.position.x = wp.x;
      tower.mesh.position.z = wp.z;
      tower.movePath.shift();
      continue;
    }
    const travel = Math.min(step, dist);
    tower.mesh.position.x += dx / dist * travel;
    tower.mesh.position.z += dz / dist * travel;
    const want = Math.atan2(dx, dz);
    let diff = want - tower.mesh.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    tower.mesh.rotation.y += diff * Math.min(1, dt * 5);
    drove += travel;
    step -= travel;
    if (travel >= dist) tower.movePath.shift();
  }
  if (drove > 0) for (const w of tower.wheels) w.rotation.x += drove / 0.24;
  tower.moveTarget = tower.movePath[0] || null;
  if (state.selectedTower === tower) {
    rangeRing.position.set(tower.mesh.position.x, 0.36, tower.mesh.position.z);
    if (!tower.moveTarget) updatePanel(); /* MOBILITY back to CLICK FREE CELL */
  }
}

function updateTower(tower, dt) {
  updateRoverMove(tower, dt);
  tower.cooldown -= dt * (overclockActive() && !tower.compromised ? ABILITIES.overclock.rateMul : 1);
  if (!tower.compromised) {
    tower.glowMat.emissiveIntensity = overclockActive()
      ? tower.baseGlow + 1.3 + Math.sin(state.elapsed * 10 + tower.pulse) * 0.5
      : tower.baseGlow;
  }
  tower.recoil = Math.max(0, tower.recoil - dt * 5);
  tower.head.position.z = tower.recoil * -0.09;

  /* Purifier-granted injection immunity */
  const shielded = state.elapsed < tower.immuneUntil;
  tower.shield.visible = shielded;
  if (shielded) tower.shieldMat.opacity = 0.1 + 0.07 * Math.sin(state.elapsed * 6);

  if (tower.compromised) {
    const k = 0.5 + 0.5 * Math.sin(state.elapsed * 8 + tower.pulse);
    tower.ringMat.opacity = 0.2 + k * 0.45;
    tower.ring.scale.setScalar(1.15 + k * 0.3);
    tower.glowMat.emissiveIntensity = 0.9 + k * 1.2;

    if (state.elapsed >= tower.compromise.until) {
      cleanseTower(tower, true);
    } else if (tower.compromiseKind === 'cease') {
      /* head droops, no firing */
      tower.head.rotation.x += (0.5 - tower.head.rotation.x) * Math.min(1, dt * 6);
      tower.head.rotation.y += dt * 0.25;
      return;
    } else if (tower.compromiseKind === 'flip') {
      flipFire(tower, dt);
      return;
    }
    /* rewrite: fall through and fire normally, but with the corrupted rule */
  } else {
    tower.head.rotation.x += (0 - tower.head.rotation.x) * Math.min(1, dt * 6);
  }

  if (tower.type === 'frost') {
    tower.head.rotation.y += dt * 1.4;
    tower.head.position.y = 0.95 + Math.sin(state.elapsed * 2.2 + tower.pulse) * 0.06;
    if (tower.cooldown <= 0) {
      tower.cooldown = tower.fireInterval;
      frostTarget.copy(tower.mesh.position);
      spawnPulse(frostTarget, tower.range, 0x9be9ff);
      Audio.shoot('frost');
      const r2 = tower.range * tower.range;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e.alive) continue;
        const dx = e.mesh.position.x - tower.mesh.position.x;
        const dz = e.mesh.position.z - tower.mesh.position.z;
        if (dx * dx + dz * dz <= r2) {
          const adaptMul = state.adaptedType === 'frost' ? (1 - ADAPT_RESIST) : 1;
          e.slowT = tower.slowDur;
          e.slowAmount = tower.slow * e.slowFactor * adaptMul;
          recordUsage('frost', e.slowAmount * tower.slowDur * 8);
        }
      }
    }
    return;
  }

  if (tower.type === 'purifier') {
    tower.head.rotation.y += dt * 0.9;
    tower.head.position.y = 1.05 + Math.sin(state.elapsed * 2.6 + tower.pulse) * 0.05;
    tower.mesh.rotation.y += dt * 0.25;
    if (tower.cooldown <= 0) {
      tower.cooldown = tower.fireInterval;
      purifierPulse(tower);
    }
    return;
  }

  const target = pickTarget(tower);
  tower.target = target;

  if (target) {
    const dx = target.mesh.position.x - tower.mesh.position.x;
    const dz = target.mesh.position.z - tower.mesh.position.z;
    /* head is a child of the body: aim in local space so a Rover turning
       while driving still points its turret at the target (phase 27) */
    const want = Math.atan2(dx, dz) - tower.mesh.rotation.y;
    let diff = want - tower.head.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    if (tower.def.mobile) {
      /* Rover turret tracks independently of travel direction and snaps
         onto the target, so it never fires with its back to the enemy */
      tower.head.rotation.y += diff * Math.min(1, dt * 30);
      if (tower.cooldown <= 0) tower.head.rotation.y = want;
    } else {
      tower.head.rotation.y += diff * Math.min(1, dt * 12);
    }
    if (tower.cooldown <= 0) towerFire(tower, target);
  } else {
    tower.head.rotation.y += dt * 0.4;
  }
}

/* ============================ 11. ENEMIES ============================ */

/* shared chat-bubble texture for spammers */
const bubbleTexture = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 128, 128);
  g.fillStyle = 'rgba(180, 255, 160, 0.95)';
  g.strokeStyle = 'rgba(20, 40, 20, 0.9)';
  g.lineWidth = 6;
  const x = 12, y = 12, w = 104, h = 74, r = 18;
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.lineTo(x + 34, y + h);
  g.lineTo(x + 20, y + h + 26);
  g.lineTo(x + 18, y + h);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
  g.fill();
  g.stroke();
  g.fillStyle = 'rgba(18, 42, 22, 0.95)';
  for (let i = 0; i < 3; i++) {
    g.beginPath();
    g.arc(44 + i * 20, y + h * 0.52, 6, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
})();

const bubbleMaterial = new THREE.SpriteMaterial({ map: bubbleTexture, transparent: true, depthWrite: false });

/* phase 14: enemy/boss redesign — distinct silhouettes matching tower quality.
   Runner = amber quad-rotor drone, Sprinter = pink dart, Tank = red treaded
   armor, Spammer = green broadcast drone (gyro ring + antenna + signal rings),
   OVERLORD = menacing layered hull, giant eye, rotating rings, orbiting shards.
   Sizes/speeds/balance untouched; anim parts returned for updateEnemies. */
function createEnemyVisual(kind) {
  const def = ENEMY_TYPES[kind];
  const group = new THREE.Group();
  let bubble = null;
  let bubbleMat = null;
  const bodyMat = stdMat('en-' + kind, {
    color: kind === 'overlord' ? bossAbility().tint : def.color,
    emissive: kind === 'overlord' ? bossAbility().tint : def.color,
    emissiveIntensity: kind === 'overlord' ? 0.85 : 0.72,
    roughness: 0.42, metalness: 0.35, flatShading: true
  });
  const darkMat = stdMat('en-dark-' + kind, {
    color: 0x33445a, emissive: def.color, emissiveIntensity: 0.2,
    roughness: 0.6, metalness: 0.55, flatShading: true
  });
  const glowMat = stdMat('en-glow-' + kind, {
    color: 0xffffff, emissive: def.color, emissiveIntensity: 2.2, roughness: 0.25
  });
  const anim = { rotors: [], rings: [], shards: null, signal: [], eyeMat: null, castScale: [], shieldBubble: null, auraRing: null, cores: [] };
  let barY = 1.6;

  const add = (parent, geoObj, mat, x, y, z, rx, ry, rz) => {
    const m = new THREE.Mesh(geoObj, mat);
    m.position.set(x || 0, y || 0, z || 0);
    if (rx) m.rotation.x = rx;
    if (ry) m.rotation.y = ry;
    if (rz) m.rotation.z = rz;
    parent.add(m);
    return m;
  };
  /* soft colored ground glow so each enemy reads on the dark path */
  const glowDisc = (r, op) => {
    const d = new THREE.Mesh(
      geo('en-disc-' + r, () => new THREE.CircleGeometry(r, 24)),
      stdMat('en-discmat-' + kind, {
        color: def.color, emissive: def.color, emissiveIntensity: 1.1,
        transparent: true, opacity: op, depthWrite: false
      })
    );
    d.rotation.x = -Math.PI / 2;
    d.position.y = 0.05;
    d.userData.noShadow = true;
    group.add(d);
    return d;
  };

  if (kind === 'runner') {
    /* amber quad-rotor drone */
    glowDisc(0.62, 0.3);
    const hull = add(group, geo('en-run-hull', () => new THREE.CylinderGeometry(0.38, 0.52, 0.5, 6)), bodyMat, 0, 0.62, 0);
    hull.scale.z = 1.35;
    add(group, geo('en-run-top', () => new THREE.CylinderGeometry(0.16, 0.26, 0.2, 6)), darkMat, 0, 0.92, -0.05);
    /* visor eye strip, front (+z is travel direction) */
    add(group, geo('en-run-visor', () => new THREE.BoxGeometry(0.42, 0.13, 0.08)), glowMat, 0, 0.68, 0.42);
    add(group, geo('en-run-eye', () => new THREE.SphereGeometry(0.09, 10, 8)),
      stdMat('en-eye-white', { color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2.4 }), 0, 0.68, 0.48);
    /* 4 rotor arms + spinning blades */
    const armGeo = geo('en-run-arm', () => new THREE.BoxGeometry(0.5, 0.07, 0.11));
    const bladeGeo = geo('en-run-blade', () => new THREE.BoxGeometry(0.52, 0.03, 0.09));
    const hubGeo = geo('en-run-hub', () => new THREE.CylinderGeometry(0.07, 0.07, 0.12, 8));
    for (const [sx, sz] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
      const arm = add(group, armGeo, darkMat, sx * 0.42, 0.78, sz * 0.34);
      arm.rotation.y = Math.atan2(sz * 0.34, sx * 0.42) * -1 + (sx * sz > 0 ? 0 : 0);
      arm.rotation.y = -Math.atan2(sz, sx);
      add(group, hubGeo, bodyMat, sx * 0.58, 0.82, sz * 0.46);
      const rotor = new THREE.Group();
      rotor.position.set(sx * 0.58, 0.9, sz * 0.46);
      const disc = add(rotor, geo('en-run-disc', () => new THREE.CircleGeometry(0.3, 18)),
        stdMat('en-run-discmat', { color: def.color, emissive: def.color, emissiveIntensity: 1.2, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false }), 0, 0, 0, -Math.PI / 2);
      disc.userData.noShadow = true;
      add(rotor, bladeGeo, glowMat, 0, 0, 0);
      add(rotor, bladeGeo, darkMat, 0, 0, 0, 0, Math.PI / 2, 0);
      group.add(rotor);
      anim.rotors.push(rotor);
    }
    /* rear thruster glow */
    add(group, geo('en-run-thrust', () => new THREE.ConeGeometry(0.13, 0.34, 8)), glowMat, 0, 0.58, -0.55, -Math.PI / 2);
    add(group, geo('en-run-fin', () => new THREE.BoxGeometry(0.05, 0.3, 0.34)), darkMat, 0, 0.95, -0.38, -0.35);
    barY = 1.75;
  } else if (kind === 'sprinter') {
    /* pink sleek dart */
    glowDisc(0.5, 0.3);
    const body = add(group, geo('en-spr-body', () => new THREE.ConeGeometry(0.34, 1.5, 6)), bodyMat, 0, 0.58, 0.1, Math.PI / 2);
    body.scale.y = 1; body.scale.x = 0.82;
    add(group, geo('en-spr-core', () => new THREE.OctahedronGeometry(0.24, 0)), darkMat, 0, 0.58, -0.32);
    /* glowing spine stripe */
    add(group, geo('en-spr-spine', () => new THREE.BoxGeometry(0.09, 0.07, 1.05)), glowMat, 0, 0.8, 0.02, 0.1);
    add(group, geo('en-spr-eye', () => new THREE.SphereGeometry(0.1, 10, 8)),
      stdMat('en-eye-white', { color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2.4 }), 0, 0.62, 0.62);
    /* swept fins */
    const finGeo = geo('en-spr-fin', () => new THREE.BoxGeometry(0.62, 0.05, 0.34));
    const finL = add(group, finGeo, darkMat, -0.42, 0.55, -0.42); finL.rotation.y = 0.55; finL.rotation.z = 0.18;
    const finR = add(group, finGeo, darkMat, 0.42, 0.55, -0.42); finR.rotation.y = -0.55; finR.rotation.z = -0.18;
    add(group, finGeo, bodyMat, 0, 0.82, -0.45, 0, 0, Math.PI / 2).scale.set(0.55, 1, 1);
    /* tail thruster */
    add(group, geo('en-spr-thrust', () => new THREE.ConeGeometry(0.15, 0.42, 8)), glowMat, 0, 0.58, -0.72, -Math.PI / 2);
    barY = 1.55;
  } else if (kind === 'tank') {
    /* red heavy treaded armor */
    glowDisc(0.95, 0.26);
    /* treads + wheels */
    const treadGeo = geo('en-tank-tread', () => new THREE.BoxGeometry(0.34, 0.52, 1.7));
    const wheelGeo = geo('en-tank-wheel', () => new THREE.CylinderGeometry(0.19, 0.19, 0.38, 10));
    for (const sx of [-1, 1]) {
      add(group, treadGeo, darkMat, sx * 0.62, 0.3, 0);
      for (let i = 0; i < 3; i++) {
        add(group, wheelGeo, bodyMat, sx * 0.62, 0.26, -0.55 + i * 0.55, 0, 0, Math.PI / 2);
      }
      add(group, geo('en-tank-skirt', () => new THREE.BoxGeometry(0.1, 0.3, 1.5)), bodyMat, sx * 0.82, 0.52, 0);
    }
    /* hull + sloped front plate */
    add(group, geo('en-tank-hull', () => new THREE.BoxGeometry(1.15, 0.62, 1.5)), bodyMat, 0, 0.78, -0.05);
    add(group, geo('en-tank-plate', () => new THREE.BoxGeometry(1.3, 0.72, 0.16)), darkMat, 0, 0.72, 0.78, -0.32);
    add(group, geo('en-tank-stripe', () => new THREE.BoxGeometry(1.32, 0.1, 0.05)), glowMat, 0, 0.98, 0.86, -0.32);
    /* turret block + twin eyes */
    add(group, geo('en-tank-turret', () => new THREE.CylinderGeometry(0.42, 0.52, 0.4, 6)), darkMat, 0, 1.28, -0.18);
    add(group, geo('en-tank-crown', () => new THREE.BoxGeometry(0.5, 0.14, 0.5)), bodyMat, 0, 1.54, -0.18);
    const eyeGeo = geo('en-tank-eye', () => new THREE.BoxGeometry(0.2, 0.13, 0.08));
    add(group, eyeGeo, glowMat, -0.3, 0.92, 0.72);
    add(group, eyeGeo, glowMat, 0.3, 0.92, 0.72);
    /* exhaust stacks */
    const stackGeo = geo('en-tank-stack', () => new THREE.CylinderGeometry(0.09, 0.11, 0.5, 8));
    add(group, stackGeo, darkMat, -0.42, 1.25, -0.68);
    add(group, stackGeo, darkMat, 0.42, 1.25, -0.68);
    add(group, geo('en-tank-tip', () => new THREE.SphereGeometry(0.08, 8, 6)), glowMat, -0.42, 1.52, -0.68);
    add(group, geo('en-tank-tip', () => new THREE.SphereGeometry(0.08, 8, 6)), glowMat, 0.42, 1.52, -0.68);
    barY = 2.15;
  } else if (kind === 'overlord') {
    /* menacing layered hull, giant eye, rotating rings, orbiting shards */
    glowDisc(1.9, 0.34);
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, emissive: 0xff2d7a, emissiveIntensity: 2.2, roughness: 0.2
    });
    anim.eyeMat = eyeMat;
    const coreMat = stdMat('en-boss-core', {
      color: 0xff7ad0, emissive: 0xff2d7a, emissiveIntensity: 2.4, roughness: 0.25, flatShading: true
    });
    /* lower skirt + main hex hull + upper tier */
    add(group, geo('en-boss-skirt', () => new THREE.CylinderGeometry(1.85, 2.05, 0.5, 6)), darkMat, 0, 0.42, 0);
    add(group, geo('en-boss-hull', () => new THREE.CylinderGeometry(1.45, 1.8, 1.25, 6)), bodyMat, 0, 1.15, 0);
    add(group, geo('en-boss-tier', () => new THREE.CylinderGeometry(0.95, 1.3, 0.7, 6)), bodyMat, 0, 2.05, 0);
    /* armor plates around hull with glow seams */
    const plateGeo = geo('en-boss-plate', () => new THREE.BoxGeometry(0.95, 0.95, 0.16));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const p = add(group, plateGeo, i % 2 ? darkMat : bodyMat,
        Math.sin(a) * 1.62, 1.12, Math.cos(a) * 1.62);
      p.rotation.y = a;
      p.rotation.x = -0.12;
    }
    add(group, geo('en-boss-seam', () => new THREE.TorusGeometry(1.72, 0.045, 6, 6)), coreMat, 0, 0.68, 0, Math.PI / 2)
      .rotation.z = Math.PI / 6;
    /* giant front eye: socket, iris, pupil */
    add(group, geo('en-boss-socket', () => new THREE.TorusGeometry(0.55, 0.16, 8, 20)), darkMat, 0, 1.45, 1.52);
    const eye = add(group, geo('en-boss-eye', () => new THREE.SphereGeometry(0.5, 18, 14)), eyeMat, 0, 1.45, 1.55);
    eye.scale.z = 0.62;
    add(group, geo('en-boss-pupil', () => new THREE.SphereGeometry(0.2, 12, 10)),
      stdMat('en-boss-pupilmat', { color: 0x14060f, roughness: 0.3 }), 0, 1.45, 1.82).scale.z = 0.5;
    anim.castScale.push(eye);
    /* crown spikes */
    const spikeGeo = geo('en-boss-spike', () => new THREE.ConeGeometry(0.2, 1.15, 4));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const s = add(group, spikeGeo, i % 2 ? coreMat : darkMat,
        Math.cos(a) * 1.05, 2.75, Math.sin(a) * 1.05);
      s.rotation.z = Math.cos(a) * 0.32;
      s.rotation.x = -Math.sin(a) * 0.32;
    }
    add(group, geo('en-boss-gem', () => new THREE.OctahedronGeometry(0.42, 0)), coreMat, 0, 2.9, 0).scale.y = 1.5;
    /* pauldrons with spikes */
    for (const sx of [-1, 1]) {
      add(group, geo('en-boss-pauldron', () => new THREE.BoxGeometry(0.6, 0.85, 1.0)), darkMat, sx * 1.85, 1.35, 0);
      add(group, geo('en-boss-pspike', () => new THREE.ConeGeometry(0.16, 0.8, 4)), coreMat, sx * 1.85, 2.1, 0.25, 0, 0, sx * -0.3);
      add(group, geo('en-boss-pglow', () => new THREE.BoxGeometry(0.64, 0.1, 0.7)), coreMat, sx * 1.85, 1.02, 0);
    }
    /* two counter-rotating tilted rings */
    const ring1 = add(group, geo('en-boss-ring1', () => new THREE.TorusGeometry(2.15, 0.07, 6, 40)), coreMat, 0, 1.7, 0, Math.PI / 2.25);
    const ring2 = add(group, geo('en-boss-ring2', () => new THREE.TorusGeometry(2.4, 0.05, 6, 40)), glowMat, 0, 1.55, 0, Math.PI / 1.8, 0, 0.5);
    anim.rings.push({ obj: ring1, speed: 0.7 }, { obj: ring2, speed: -0.5 });
    /* orbiting shards */
    const shards = new THREE.Group();
    shards.position.y = 1.9;
    const shardGeo = geo('en-boss-shard', () => new THREE.OctahedronGeometry(0.22, 0));
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      add(shards, shardGeo, i % 2 ? coreMat : bodyMat, Math.cos(a) * 2.3, Math.sin(a * 2) * 0.35, Math.sin(a) * 2.3)
        .scale.y = 1.8;
    }
    group.add(shards);
    anim.shards = shards;
    /* phase 23: shield bubble (L3/L4, hidden until a phase triggers) */
    const bossBubble = new THREE.Mesh(
      geo('en-boss-bubble', () => new THREE.SphereGeometry(2.85, 22, 16)),
      new THREE.MeshBasicMaterial({ color: 0x3da9ff, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide })
    );
    bossBubble.position.y = 1.55; bossBubble.visible = false; bossBubble.userData.noShadow = true;
    group.add(bossBubble);
    anim.shieldBubble = bossBubble;
    /* phase 23: speed-aura ground ring (L2/L4) */
    if (bossAbility().key === 'speed' || bossAbility().key === 'all') {
      const aura = new THREE.Mesh(
        geo('en-boss-aura', () => new THREE.RingGeometry(5.7, 6.0, 48)),
        new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide })
      );
      aura.rotation.x = -Math.PI / 2; aura.position.y = 0.06; aura.userData.noShadow = true;
      group.add(aura);
      anim.auraRing = aura;
    }
    barY = 4.1;
  } else if (kind === 'aegis') {
    /* blue shield carrier: armored hex hull inside a translucent bubble */
    glowDisc(0.8, 0.3);
    add(group, geo('en-aegis-hull', () => new THREE.CylinderGeometry(0.52, 0.66, 0.85, 6)), bodyMat, 0, 0.72, 0);
    add(group, geo('en-aegis-top', () => new THREE.CylinderGeometry(0.3, 0.44, 0.3, 6)), darkMat, 0, 1.28, 0);
    add(group, geo('en-aegis-eye', () => new THREE.BoxGeometry(0.44, 0.13, 0.08)), glowMat, 0, 0.82, 0.55);
    const plateGeo = geo('en-aegis-plate', () => new THREE.BoxGeometry(0.55, 0.7, 0.1));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const pl = add(group, plateGeo, i % 2 ? darkMat : bodyMat, Math.sin(a) * 0.68, 0.72, Math.cos(a) * 0.68);
      pl.rotation.y = a;
    }
    const bubble = new THREE.Mesh(
      geo('en-aegis-bubble', () => new THREE.SphereGeometry(1.02, 18, 14)),
      new THREE.MeshBasicMaterial({ color: 0x3da9ff, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide })
    );
    bubble.position.y = 0.85; bubble.userData.noShadow = true;
    group.add(bubble);
    anim.shieldBubble = bubble;
    const ring = add(group, geo('en-aegis-ring', () => new THREE.TorusGeometry(1.02, 0.035, 6, 32)), glowMat, 0, 0.85, 0, Math.PI / 2);
    anim.rings.push({ obj: ring, speed: 1.2 });
    /* phase 31: exposed rear core (the weak point) — hot orange, pulsing,
       on the back face (-z; the eye/shield face +z along the path) */
    const rearCore = add(group, geo('en-aegis-rear', () => new THREE.SphereGeometry(0.21, 12, 10)),
      stdMat('en-aegis-rear-mat', { color: 0xff8a2a, emissive: 0xff6a00, emissiveIntensity: 2.6 }),
      0, 0.85, -0.74);
    anim.cores.push(rearCore);
    const rearRing = add(group, geo('en-aegis-rear-ring', () => new THREE.TorusGeometry(0.34, 0.045, 6, 20)),
      stdMat('en-aegis-rear-ring-mat', { color: 0xffb03d, emissive: 0xff8a2a, emissiveIntensity: 1.8 }),
      0, 0.85, -0.74);
    anim.rings.push({ obj: rearRing, speed: 2.4 });
    barY = 2.25;
  } else if (kind === 'splitter') {
    /* teal twin-core carrier: two glowing cores that become Runners */
    glowDisc(0.72, 0.3);
    add(group, geo('en-split-hull', () => new THREE.OctahedronGeometry(0.62, 0)), bodyMat, 0, 0.78, 0).scale.y = 1.2;
    for (const sx of [-1, 1]) {
      const core = add(group, geo('en-split-core', () => new THREE.SphereGeometry(0.27, 12, 10)), glowMat, sx * 0.42, 0.95, 0.18);
      anim.cores.push(core);
      add(group, geo('en-split-fin', () => new THREE.BoxGeometry(0.08, 0.5, 0.4)), darkMat, sx * 0.62, 0.55, -0.3, 0, 0, sx * 0.4);
    }
    add(group, geo('en-split-eye', () => new THREE.SphereGeometry(0.13, 10, 8)),
      stdMat('en-eye-white', { color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2.4 }), 0, 0.85, 0.55);
    const ring = add(group, geo('en-split-ring', () => new THREE.TorusGeometry(0.85, 0.04, 6, 28)), glowMat, 0, 0.8, 0, Math.PI / 2.4, 0, 0.3);
    anim.rings.push({ obj: ring, speed: -1.8 });
    barY = 2.1;
  } else {
    /* spammer: broadcast drone — gyro ring, antenna dish, signal rings */
    glowDisc(0.62, 0.3);
    const core = add(group, geo('en-spam-core', () => new THREE.OctahedronGeometry(0.5, 0)), bodyMat, 0, 0.85, 0);
    core.scale.y = 1.25;
    add(group, geo('en-spam-eye', () => new THREE.SphereGeometry(0.16, 12, 10)), glowMat, 0, 0.9, 0.42);
    const gyro = add(group, geo('en-spam-gyro', () => new THREE.TorusGeometry(0.68, 0.06, 6, 24)), darkMat, 0, 0.85, 0, Math.PI / 2);
    const gyro2 = add(group, geo('en-spam-gyro2', () => new THREE.TorusGeometry(0.78, 0.04, 6, 24)), glowMat, 0, 0.85, 0, Math.PI / 2.6, 0, 0.4);
    anim.rings.push({ obj: gyro, speed: 1.6 }, { obj: gyro2, speed: -1.1 });
    /* antenna mast + dish + tip */
    add(group, geo('en-spam-mast', () => new THREE.CylinderGeometry(0.035, 0.05, 0.85, 6)), darkMat, 0, 1.75, -0.1);
    add(group, geo('en-spam-dish', () => new THREE.ConeGeometry(0.34, 0.22, 12, 1, true)), bodyMat, 0.22, 1.95, -0.1, 0, 0, -1.0);
    const tip = add(group, geo('en-spam-tip', () => new THREE.SphereGeometry(0.11, 10, 8)), glowMat, 0, 2.22, -0.1);
    anim.castScale.push(tip);
    /* expanding signal rings (per-enemy material for fade) */
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: def.color, transparent: true, opacity: 0.4,
        side: THREE.DoubleSide, depthWrite: false
      });
      const ring = new THREE.Mesh(geo('en-spam-signal', () => new THREE.TorusGeometry(0.5, 0.028, 6, 28)), mat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 1.55;
      ring.userData.noShadow = true;
      group.add(ring);
      anim.signal.push({ mesh: ring, mat, off: i / 3 });
    }
    bubbleMat = bubbleMaterial.clone();
    bubble = new THREE.Sprite(bubbleMat);
    bubble.scale.set(1.15, 1.15, 1);
    bubble.position.set(0.45, 2.15, 0);
    group.add(bubble);
    barY = 2.75;
  }

  group.traverse((o) => { if (o.isMesh && !o.userData.noShadow) o.castShadow = true; });
  return { group, barY, bubble, bubbleMat, anim };
}

/* hpOverride: explicit per-level OVERLORD HP from the wave table */
function spawnEnemy(kind, hpOverride) {
  const def = ENEMY_TYPES[kind];
  const vis = createEnemyVisual(kind);
  const hpMul = hpMulForWave(wave.index);
  const spMul = 1 + 0.035 * Math.max(0, wave.index - 1);

  const maxHp = (hpOverride != null) ? Math.round(hpOverride) : Math.round(def.hp * hpMul);
  /* the boss ignores the per-wave speed ramp so it stays deliberately slow */
  const speedMul = def.boss ? 1 : spMul;
  const pos = new THREE.Vector3();
  const dir = new THREE.Vector3(0, 0, 1);
  samplePath(0, pos, dir);
  vis.group.position.copy(pos);
  scene.add(vis.group);

  const barEl = document.createElement('div');
  barEl.className = 'ebar' + (def.boss ? ' ebar-xl' : kind === 'tank' ? ' ebar-lg' : '');
  const fill = document.createElement('div');
  fill.className = 'ebar-fill';
  fill.style.background = def.barColor;
  barEl.appendChild(fill);
  barsLayer.appendChild(barEl);

  const enemy = {
    kind,
    def,
    mesh: vis.group,
    barY: vis.barY,
    bubble: vis.bubble,
    bubbleMat: vis.bubbleMat,
    anim: vis.anim,
    hp: maxHp,
    maxHp,
    baseSpeed: def.speed,
    speedMul,
    speedNow: def.speed * speedMul,
    progress: 0,
    slowT: 0,
    slowAmount: 0,
    stunT: 0, stunShown: false,
    slowFactor: def.slowFactor || 1,
    injectRadius: def.injectRadius || INJECT_RADIUS,
    injectMax: def.injectMax || 1,
    /* phase 28: shield is flat, never scaled by hpMul — at L4 wave 2 the
       old scaling made AEGIS 228 HP + 59 shield = 287 effective, and slow
       'first/fastest' targeting ignored it behind faster trash, so it
       leaked past whole clusters unkilled (Mica retest 2026-12-16).
       The shield absorbs ONLY this enemy's own damage (damageEnemy is
       per-enemy; cannon splash damages each neighbor independently). */
    shield: def.shield || 0,
    maxShield: def.shield || 0,
    shieldPhases: (def.boss && (bossAbility().key === 'shield' || bossAbility().key === 'all')) ? [0.66, 0.33] : null,
    injectTimer: def.boss ? (bossAbility().key === 'all' ? 4.2 : def.injectEvery) : INJECT_MIN + Math.random() * (INJECT_MAX - INJECT_MIN),
    injectWind: 0,
    injectWarned: false,
    injectTargets: [],
    alive: true,
    dmgAccum: 0,
    dmgNumAt: -9,
    dmgSource: 'sentry',
    phase: Math.random() * Math.PI * 2,
    barEl,
    fill
  };
  enemies.push(enemy);

  if (kind === 'aegis' && !state.aegisWarned) {
    state.aegisWarned = true;
    showBanner('\u26a0 AEGIS INBOUND', 'SHIELD FACES FORWARD \u2014 HIT ITS ORANGE REAR CORE', true);
    addLog('\u26a0 AEGIS online: rear-core hits bypass its shield (+50%)', 'bad');
  }
  if (kind === 'splitter' && !state.splitterWarned) {
    state.splitterWarned = true;
    showBanner('\u26a0 SPLITTER INBOUND', 'IT SPLITS INTO RUNNERS WHEN KILLED', true);
    addLog('\u26a0 SPLITTER online: killing it releases 2 Runners', 'bad');
  }
  if (kind === 'spammer' && !state.spammerWarned) {
    state.spammerWarned = true;
    showBanner('\u26a0 INJECTION RISK', 'SPAMMERS ONLINE — PATCH YOUR TOWERS', true);
    addLog('\u26a0 SPAMMER online: amber CHARGING warning, then red line + countdown marks its target', 'bad');
  }

  return enemy;
}

const pendingSpawns = [];
function killEnemy(e, reward) {
  if (!e.alive) return;
  e.alive = false;
  clearTelegraph(e);
  if (reward && e.def.splits) {
    for (let i = 0; i < e.def.splits; i++) {
      pendingSpawns.push({ kind: 'runner', progress: Math.max(0, e.progress - 0.45 + i * 0.9) });
    }
    addLog('\u26a0 SPLITTER burst into ' + e.def.splits + ' Runners', 'bad');
  }
  e.mesh.visible = false;
  if (reward) {
    const rewardCr = Math.round(e.def.reward * state.rules.killCreditMul);
    state.credits += rewardCr;
    state.creditsEarned += rewardCr;
    state.kills++;
    Objectives.onKill();
    if (!e.def.boss) Audio.death(e.kind);
  }
  if (e.def.boss) {
    hideBossBar();
    addLog('\u2620 OVERLORD destroyed \u2014 +150 credits', 'good');
    showBanner('OVERLORD DOWN', '+150 CREDITS', false);
    spawnExplosion(e.mesh.position, 3.1, fxMats.violet, 0xff2d7a);
    spawnExplosion(e.mesh.position, 1.9, fxMats.pink, 0xffa53d);
    spawnParticles(e.mesh.position, 22, fxMats.white, 2.6, 0.45,
      { lifeMul: 1.5, size: 0.8, up: 1.2 });
    addShake(0.55, 0.65);
    Audio.bossDeath();
  } else {
    const boomScale = e.kind === 'tank' ? 1.55 : e.kind === 'spammer' ? 1.15 : 1;
    const boomMat = e.kind === 'spammer' ? fxMats.green
      : e.kind === 'sprinter' ? fxMats.pink : fxMats.hot;
    const boomRing = e.kind === 'spammer' ? 0x8bff6a
      : e.kind === 'sprinter' ? 0xff4fa0 : 0xffa53d;
    spawnExplosion(e.mesh.position, boomScale, boomMat, boomRing);
    if (e.kind === 'tank') addShake(0.12, 0.25);
  }
  scene.remove(e.mesh);
  e.barEl.remove();
}

function hideBossBar() {
  bossEnemy = null;
  Audio.setBossActive(false);
  el.bossBar.classList.add('hidden');
}

function reachCore(e) {
  if (!e.alive) return;
  e.alive = false;
  clearTelegraph(e);
  e.mesh.visible = false;
  scene.remove(e.mesh);
  e.barEl.remove();
  if (e.def.boss) {
    hideBossBar();
    addLog('\u26a0 OVERLORD breached the core: \u221240 integrity', 'bad');
  }
  state.coreHp = Math.max(0, state.coreHp - e.def.coreDamage);
  flashDamage();
  Audio.coreHit(e.def.coreDamage, e.def.boss);
  spawnExplosion(coreGroup.position, e.def.boss ? 2.2 : e.kind === 'tank' ? 1.35 : 0.95,
    fxMats.red, 0xff2d55);
  addShake(e.def.boss ? 0.5 : Math.min(0.3, 0.08 + e.def.coreDamage * 0.009), 0.45);
  dmgPos.set(coreGroup.position.x, 2.6, coreGroup.position.z);
  spawnDamageNumber(dmgPos, e.def.coreDamage, 'core', e.def.boss || e.kind === 'tank');
  if (state.coreHp <= 0) loseGame();
}

const tmpPos = new THREE.Vector3();
const tmpDir = new THREE.Vector3();

function updateEnemies(dt) {
  /* splitter children spawn here, never mid-iteration in towerFire */
  while (pendingSpawns.length) {
    const ps = pendingSpawns.shift();
    const child = spawnEnemy(ps.kind);
    child.progress = Math.min(ps.progress, PATH_LENGTH - 0.01);
  }
  const auraBoss = (bossEnemy && bossEnemy.alive &&
    (bossAbility().key === 'speed' || bossAbility().key === 'all')) ? bossEnemy : null;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e.alive) continue;

    if (e.slowT > 0) {
      e.slowT -= dt;
      if (e.slowT <= 0) { e.slowT = 0; e.slowAmount = 0; }
    }
    if (e.stunT > 0) e.stunT = Math.max(0, e.stunT - dt);
    const stunned = e.stunT > 0;
    if (stunned !== e.stunShown) {
      e.stunShown = stunned;
      e.barEl.style.boxShadow = stunned
        ? '0 0 10px rgba(79,230,255,0.95), 0 0 4px rgba(79,230,255,0.9)'
        : '0 0 7px rgba(0,0,0,0.85)';
      e.barEl.style.borderColor = stunned ? 'rgba(79,230,255,0.95)' : 'rgba(255,255,255,0.55)';
    }
    const slowMul = e.slowT > 0 ? 1 - e.slowAmount : 1;
    let auraMul = 1;
    if (auraBoss && e !== auraBoss) {
      const adx = e.mesh.position.x - auraBoss.mesh.position.x;
      const adz = e.mesh.position.z - auraBoss.mesh.position.z;
      if (adx * adx + adz * adz <= 36) auraMul = 1.35;
    }
    e.speedNow = stunned ? 0 : e.baseSpeed * e.speedMul * slowMul * auraMul;
    e.progress += e.speedNow * dt;

    if (e.progress >= PATH_LENGTH) {
      reachCore(e);
      continue;
    }

    samplePath(e.progress, tmpPos, tmpDir);
    e.mesh.position.set(
      tmpPos.x,
      0.41 + Math.sin(state.elapsed * 6 + e.phase) * 0.06 + (e.kind === 'spammer' ? 0.35 : 0), /* phase 15: conduit top */
      tmpPos.z
    );
    e.mesh.rotation.y = Math.atan2(tmpDir.x, tmpDir.z);
    if (e.kind === 'spammer') {
      e.mesh.rotation.z = Math.sin(state.elapsed * 3 + e.phase) * 0.12;
    } else if (e.def.boss) {
      e.mesh.scale.setScalar(0.85 * (1 + Math.sin(state.elapsed * 3.2 + e.phase) * 0.025)); /* phase 21: slightly smaller boss */
    }
    /* phase 14: per-enemy part animation (rotors, rings, shards, signal) */
    if (e.anim) {
      const t = state.elapsed;
      const cast = e.injectWind > 0;
      for (let r = 0; r < e.anim.rotors.length; r++) e.anim.rotors[r].rotation.y = t * 28 + r;
      for (let r = 0; r < e.anim.rings.length; r++) {
        const ring = e.anim.rings[r];
        ring.obj.rotation.z = t * ring.speed * (cast ? 3.2 : 1) + e.phase;
      }
      if (e.anim.shards) {
        e.anim.shards.rotation.y = t * (cast ? 1.6 : 0.55) + e.phase;
        e.anim.shards.position.y = 1.9 + Math.sin(t * 2 + e.phase) * 0.12;
      }
      for (let r = 0; r < e.anim.signal.length; r++) {
        const sig = e.anim.signal[r];
        const k = ((t * (cast ? 1.5 : 0.55) + sig.off + e.phase) % 1);
        const sc = 0.6 + k * (cast ? 3.4 : 2.0);
        sig.mesh.scale.set(sc, sc, 1);
        sig.mat.opacity = (1 - k) * (cast ? 0.85 : 0.42);
        sig.mat.color.setHex(cast ? 0xff2d55 : e.def.color);
      }
      for (let r = 0; r < (e.anim.cores || []).length; r++) {
        e.anim.cores[r].scale.setScalar(1 + Math.sin(t * 7 + e.phase + r * 2.1) * 0.18);
      }
      if (e.anim.auraRing) e.anim.auraRing.material.opacity = 0.3 + Math.sin(t * 4) * 0.14;
      if (e.anim.eyeMat) {
        e.anim.eyeMat.emissiveIntensity = cast
          ? 3.6 + Math.sin(t * 24) * 1.2
          : 2.0 + Math.sin(t * 3 + e.phase) * 0.45;
      }
      for (let r = 0; r < e.anim.castScale.length; r++) {
        const base = e.def.boss ? 1 : 1;
        e.anim.castScale[r].scale.setScalar(cast ? base * (1.22 + Math.sin(t * 24) * 0.1) : base);
        if (e.def.boss) e.anim.castScale[r].scale.z = (cast ? 0.76 : 0.62);
      }
    }
    if (!stunned && (e.def.injectEvery || e.kind === 'spammer')) updateSpammerInjection(e, dt);
  }

  /* compact dead enemies */
  for (let i = enemies.length - 1; i >= 0; i--) {
    if (!enemies[i].alive) enemies.splice(i, 1);
  }
}

/* visible wind-up then resolve the injection (Spammers: 1 target, OVERLORD: 2) */
function updateSpammerInjection(e, dt) {
  const boss = !!e.def.boss;
  if (e.injectWind > 0) {
    e.injectWind -= dt;
    const k = 1 + Math.sin(state.elapsed * 22) * 0.22;
    if (e.bubble) {
      e.bubble.scale.set(1.15 * k, 1.15 * k, 1);
      e.bubbleMat.color.setHex(0xff7a5a);
    }
    if (e.injectWind <= 0) {
      clearTelegraph(e);
      spawnPulse(e.mesh.position, boss ? 2.4 : 1.6, 0xff2d55);
      for (let i = 0; i < e.injectTargets.length; i++) {
        resolveInjection(e.injectTargets[i], boss ? OVERLORD_MESSAGES : INJECT_MESSAGES);
      }
      e.injectTargets.length = 0;
      e.injectWarned = false; /* next cast gets a fresh charge warning */
      e.injectTimer = boss ? (bossAbility().key === 'all' ? 4.2 : e.def.injectEvery) : INJECT_MIN + Math.random() * (INJECT_MAX - INJECT_MIN);
      if (e.bubble) {
        e.bubble.scale.set(1.15, 1.15, 1);
        e.bubbleMat.color.setHex(0xffffff);
      }
    }
    return;
  }

  e.injectTimer -= dt;
  if (e.injectTimer > 0) return;
  const targets = findInjectionTargets(
    e.mesh.position.x, e.mesh.position.z, e.injectRadius, e.injectMax
  );
  if (targets.length) {
    e.injectTargets = targets;
    e.injectWind = INJECT_WINDUP;
    startTelegraph(e); /* phase 31: show the locked target(s) + countdown */
    Audio.injectWindup(boss);
    if (boss) spawnPulse(e.mesh.position, e.injectRadius, 0xff2d55);
  } else {
    e.injectTimer = boss ? 1.2 : 1.0;
  }
}

const projVec = new THREE.Vector3();

function updateEnemyBars() {
  const w = window.innerWidth, h = window.innerHeight;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    projVec.set(e.mesh.position.x, e.mesh.position.y + e.barY, e.mesh.position.z).project(camera);
    if (projVec.z > 1 || projVec.z < -1) {
      e.barEl.style.display = 'none';
      continue;
    }
    const x = (projVec.x * 0.5 + 0.5) * w;
    const y = (-projVec.y * 0.5 + 0.5) * h;
    /* bar shows HP + shield so shield damage is visible (phase 28) */
    const pct = Math.max(0, (e.hp + (e.shield || 0)) / (e.maxHp + (e.maxShield || 0)));
    e.barEl.style.display = 'block';
    e.barEl.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    e.fill.style.width = (pct * 100).toFixed(1) + '%';
  }

  if (bossEnemy) {
    if (!bossEnemy.alive) {
      hideBossBar();
    } else {
      const bossPct = Math.max(0, bossEnemy.hp / bossEnemy.maxHp);
      el.bossFill.style.width = (bossPct * 100).toFixed(1) + '%';
      const hpTxt = Math.max(0, Math.ceil(bossEnemy.hp)) + ' / ' + bossEnemy.maxHp;
      if (lastUI.bossHp !== hpTxt) {
        lastUI.bossHp = hpTxt;
        el.bossHp.textContent = hpTxt;
      }
    }
  }
}

/* ============================ 12. WAVES ============================ */

function buildWaveQueue(data) {
  const lists = data.groups.map(([kind, n]) => ({ kind, n }));
  const queue = [];
  let guard = 0;
  while (lists.some((l) => l.n > 0) && guard++ < 500) {
    for (const l of lists) {
      if (l.n > 0) { queue.push(l.kind); l.n--; }
    }
  }
  return queue.map((kind, i) => ({ kind, at: i * data.interval }));
}

function startWave() {
  if (!state.running || state.over || wave.active || wave.index >= WAVES_PER_LEVEL) return;
  tutorialOnWaveStart();
  wave.index++;
  const data = WAVE_TABLE[wave.index - 1];
  wave.queue = buildWaveQueue(data);
  wave.elapsed = 0;
  wave.active = true;
  wave.bossAt = data.boss ? data.boss.at : 0;
  wave.bossPending = !!data.boss;
  Objectives.onWaveStart();
  if (state.adaptedType) {
    showBanner('\u26a0 ENEMIES ADAPTED', 'WAVE ' + wave.index + '/' + WAVES_PER_LEVEL +
      ' \u00b7 RESISTANT TO ' + TOWER_TYPES[state.adaptedType].name +
      ' (' + adaptedLabel() + ') \u2014 DIVERSIFY!', true);
    addLog('\u26a0 Enemies adapted: ' + adaptedLabel() + ' this wave \u2014 diversify your towers', 'bad');
  } else {
    showBanner('WAVE ' + wave.index + '/' + WAVES_PER_LEVEL, wave.queue.length + ' HOSTILES INBOUND', false);
  }
  Audio.waveStart();
  Audio.setWaveActive(true);
  if (state.selectedTower) updatePanel(); /* phase 33: reflect adaptation */
  syncUI();
}

function spawnBoss(kind, hpOverride) {
  const e = spawnEnemy(kind, hpOverride);
  bossEnemy = e;
  el.bossBar.classList.remove('hidden');
  /* show real HP immediately instead of the initial HTML "0 / 0" */
  const initHp = e.maxHp + ' / ' + e.maxHp;
  el.bossHp.textContent = initHp;
  el.bossFill.style.width = '100%';
  lastUI.bossHp = null;
  /* phase 7: every level's wave 3 is a boss wave; L4 gets the campaign-finale wording */
  const finale = LEVEL_ID >= MAX_LEVELS;
  const ab = bossAbility();
  if (finale) {
    showBanner('\u26a0 FINAL OVERLORD', ab.label + ' \u2014 EMP OR PATCH NOW', true);
    addLog('\u26a0 FINAL OVERLORD \u2014 ' + e.maxHp + ' HP, ' + ab.desc, 'bad');
  } else {
    showBanner('\u26a0 OVERLORD INBOUND', ab.label + ' \u2014 EMP OR PATCH NOW', true);
    addLog('\u26a0 OVERLORD INBOUND \u2014 ' + e.maxHp + ' HP, ' + ab.desc, 'bad');
  }
  spawnPulse(e.mesh.position, 6, 0xff2d7a);
  spawnParticles(e.mesh.position, 16, fxMats.red, 1.8, 0.7);
  Audio.setBossActive(true);
  Audio.bossSpawn();
  return e;
}

function updateWave(dt) {
  if (!wave.active) return;
  wave.elapsed += dt;
  if (wave.bossPending && wave.elapsed >= wave.bossAt) {
    wave.bossPending = false;
    const bossData = WAVE_TABLE[wave.index - 1].boss;
    spawnBoss(bossData.kind, bossData.hp);
  }
  while (wave.queue.length && wave.queue[0].at <= wave.elapsed) {
    spawnEnemy(wave.queue.shift().kind);
  }
  if (wave.queue.length === 0 && enemies.length === 0) {
    wave.active = false;
    Audio.setWaveActive(false);
    state.wavesCleared = wave.index;
    Objectives.onWaveCleared();
    if (wave.index >= WAVES_PER_LEVEL) {
      winGame();
      return;
    }
    const bonus = 25 + 8 * wave.index;
    state.credits += bonus;
    state.creditsEarned += bonus;
    const adapted = computeAdaptation();
    showBanner('WAVE CLEARED', '+' + bonus + ' CREDITS' +
      (adapted ? ' \u00b7 NEXT WAVE: ' + adaptedLabel() : ''), !!adapted);
    if (adapted) addLog('\u26a0 The swarm learned: next wave resists ' +
      TOWER_TYPES[adapted].name + ' (' + adaptedLabel() + ') \u2014 diversify!', 'bad');
    Audio.waveClear();
    syncUI();
    offerRuleChoice(); /* phase 38: non-blocking offer, game keeps running */
  }
}

/* ============================ 13. BUILD / SELECT ============================ */

const ghosts = {};

function buildGhost(type) {
  const def = TOWER_TYPES[type];
  const mat = new THREE.MeshBasicMaterial({
    color: def.color, transparent: true, opacity: 0.32, depthWrite: false
  });
  const ringMat = new THREE.MeshBasicMaterial({
    color: def.color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false
  });
  const group = new THREE.Group();

  const base = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.4, 1.3), mat);
  base.position.y = 0.2;
  group.add(base);

  const headGeo = type === 'cannon'
    ? new THREE.BoxGeometry(0.9, 0.6, 0.9)
    : type === 'frost'
      ? new THREE.OctahedronGeometry(0.5, 0)
      : type === 'purifier'
        ? new THREE.TorusGeometry(0.42, 0.12, 5, 14)
        : type === 'rover'
          ? new THREE.BoxGeometry(0.8, 0.45, 1.15)
          : new THREE.ConeGeometry(0.42, 0.9, 6);
  const headMesh = new THREE.Mesh(headGeo, mat);
  headMesh.position.y = type === 'sentry' ? 0.95 : 0.72;
  group.add(headMesh);

  const ring = new THREE.Mesh(new THREE.RingGeometry(def.range - 0.07, def.range, 64), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.13;
  group.add(ring);
  /* faint disc filling the full range so the covered area reads at a glance;
     outer edge is exactly def.range, same as the ring */
  const fill = new THREE.Mesh(
    new THREE.CircleGeometry(def.range, 64),
    new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })
  );
  fill.rotation.x = -Math.PI / 2;
  fill.position.y = 0.12;
  group.add(fill);

  group.visible = false;
  scene.add(group);
  ghosts[type] = { group, mats: [mat, ringMat] };
}

Object.keys(TOWER_TYPES).forEach(buildGhost);

/* unit ring + unit disc, scaled by tower.range: outer edge = exact range */
const rangeRing = new THREE.Group();
const rangeRingOutline = new THREE.Mesh(
  new THREE.RingGeometry(0.93, 1, 64),
  new THREE.MeshBasicMaterial({ color: 0x4fe6ff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false })
);
rangeRing.add(rangeRingOutline);
const rangeRingFill = new THREE.Mesh(
  new THREE.CircleGeometry(1, 64),
  new THREE.MeshBasicMaterial({ color: 0x4fe6ff, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })
);
rangeRingFill.position.z = -0.01;
rangeRing.add(rangeRingFill);
/* group carries the rotation so scale.set(range, range, 1) scales the disc
   in its own plane before it is laid flat — outer edge stays exactly range */
rangeRing.rotation.x = -Math.PI / 2;
rangeRing.position.y = 0.36;
rangeRing.visible = false;
scene.add(rangeRing);

function setBuild(type) {
  disarmEmp();
  state.moveArmedTower = null;
  state.buildType = type;
  state.selectedTower && selectTower(null);
  shopCards.forEach((c) => c.classList.toggle('selected', c.dataset.type === type));
  Object.keys(ghosts).forEach((k) => { ghosts[k].group.visible = false; });
  rangeRing.visible = false;
  if (type) {
    Audio.ui();
    setHint('CLICK A FREE CELL NEXT TO THE PATH TO DEPLOY ' + TOWER_TYPES[type].name + '  ·  ESC TO CANCEL', state.towersBuilt === 0);
  }
}

function clearBuild() {
  state.buildType = null;
  clearHint('CLICK A FREE CELL'); /* deploy hint must not outlive build mode */
  shopCards.forEach((c) => c.classList.remove('selected'));
  Object.keys(ghosts).forEach((k) => { ghosts[k].group.visible = false; });
}

function selectTower(tower, openPanel) {
  state.selectedTower = tower;
  state.moveArmedTower = null;
  if (!tower) {
    el.towerPanel.classList.add('hidden');
    rangeRing.visible = false;
    return;
  }
  clearBuild();
  clearHint('CLICK A FREE CELL');
  rangeRing.visible = true;
  rangeRing.position.set(tower.mesh.position.x, 0.36, tower.mesh.position.z);
  rangeRing.scale.set(tower.range, tower.range, 1);
  /* phase 45 (Ramzi): selecting the Rover arms movement immediately —
     no MOVE button, no menu in the way. Click a free cell and it goes.
     Clicking the Rover again opens its panel (upgrades/patches). */
  if (tower.def.mobile && !openPanel) {
    state.moveArmedTower = tower;
    el.towerPanel.classList.add('hidden');
    setHint('ROVER SELECTED — CLICK A FREE CELL TO MOVE · CLICK ROVER AGAIN FOR UPGRADES · ESC TO CANCEL');
    return;
  }
  el.towerPanel.classList.remove('hidden');
  updatePanel();
}

function armRoverMove(tower) { selectTower(tower); }

function upgradeGainText(t) {
  const next = t.level; /* 0-based index of the level being bought */
  if (t.type === 'frost') {
    return 'SLOW ' + Math.round(FROST_SLOW[next - 1] * 100) + '%\u2192' + Math.round(FROST_SLOW[next] * 100) +
      '% \u00b7 ' + FROST_SLOW_DUR[next - 1].toFixed(1) + 's\u2192' + FROST_SLOW_DUR[next].toFixed(1) + 's';
  }
  if (t.type === 'purifier') {
    return 'PULSE +10% \u00b7 IMMUNITY ' + PURIFIER_IMMUNITY[next - 1] + 's\u2192' + PURIFIER_IMMUNITY[next] +
      's \u00b7 RANGE +8%';
  }
  return 'DMG \u00d7' + LEVEL_DAMAGE[next].toFixed(1) + ' \u00b7 RANGE +8% \u00b7 RATE +10%';
}

function refreshUpgradeUI(t, force) {
  const maxed = t.level >= LEVEL_MAX;
  const cost = maxed ? 0 : upgradeCost(t);
  el.upgradeBtn.classList.toggle('maxed', maxed);
  el.upgradeBtn.disabled = maxed || state.credits < cost;
  if (force) {
    el.upgradeBtn.innerHTML = maxed
      ? '<span class="upg-main">MAX LEVEL</span><span class="upg-gain">Lv3 complete</span>'
      : '<span class="upg-main">UPGRADE \u2192 LV' + (t.level + 1) + ' \u00b7 \u25c6 ' + cost +
        '</span><span class="upg-gain">' + upgradeGainText(t) + '</span>';
  }
}

function updatePanel() {
  const t = state.selectedTower;
  if (!t) return;
  const d = t.def;
  const corrupted = t.compromised && t.compromiseKind === 'rewrite';
  el.panelName.textContent = d.name;
  el.panelKind.textContent = 'AGENT \u00b7 LV' + t.level;
  el.panelBadge.textContent = d.support ? 'SUPPORT' : t.rules.targeting.toUpperCase();
  el.panelBadge.classList.toggle('corrupt', !!corrupted);

  /* phase 33: panel shows EFFECTIVE stats — if the swarm adapted to this
     tower type, damage/slow/aura/immunity already include the resist, so
     displayed = actual (previously the panel showed unadapted values). */
  const adapted = state.adaptedType === t.type;
  const adaptMul = adapted ? (1 - ADAPT_RESIST) : 1;
  const adaptTag = adapted ? ' \u26a0' + adaptedLabel().split(' ')[0] : '';
  const rows = [];
  rows.push(`<div>RANGE <b>${t.range.toFixed(1)}</b></div>`);
  if (d.support) {
    rows.push(`<div>DAMAGE <b>\u2014</b></div>`);
    rows.push(`<div>PULSE <b>${t.fireInterval.toFixed(1)}s</b></div>`);
    rows.push(`<div>IMMUNITY <b>${(t.immuneDuration * adaptMul).toFixed(adapted ? 1 : 0)}s${adaptTag}</b></div>`);
    rows.push(`<div>AURA <b>+${Math.round(PURIFIER_AURA_RESIST * adaptMul * 100)}% RESIST${adaptTag}</b></div>`);
  } else {
    rows.push(`<div>DAMAGE <b>${d.damage ? (t.damage * adaptMul).toFixed(d.splash || adapted ? 1 : 0) + adaptTag : '\u2014'}</b></div>`);
    rows.push(`<div>FIRE RATE <b>${(1 / t.fireInterval).toFixed(2)}/s</b></div>`);
    if (d.splash) rows.push(`<div>SPLASH <b>${d.splash.toFixed(1)} \u00b7 edge 60%</b></div>`);
    else if (d.slow) rows.push(`<div>SLOW <b>${Math.round(t.slow * adaptMul * 100)}%${adaptTag} \u00b7 ${t.slowDur.toFixed(1)}s</b></div>`);
    else rows.push(`<div>TARGETS <b>1</b></div>`);
  }
  if (d.mobile) rows.push(`<div>MOBILITY <b>${t.movePath && t.movePath.length ? 'MOVING' : 'CLICK FREE CELL'}</b></div>`);
  rows.push(`<div>RESIST <b style="color:${t.immune ? '#8dff9e' : (t.resist > BASE_RESIST ? '#8dff9e' : '#ffc25a')}">${resistLabel(t)}</b></div>`);

  let stateText = 'NOMINAL';
  if (t.compromised) {
    const left = Math.max(0, t.compromise.until - state.elapsed).toFixed(1);
    stateText = 'COMPROMISED · ' + COMPROMISE_LABEL[t.compromiseKind] + ' · ' + left + 's';
  }
  rows.push(`<div style="grid-column:1/-1">STATE <b style="color:${t.compromised ? '#ff4a63' : '#8dff9e'}">${stateText}</b></div>`);
  el.panelStats.innerHTML = rows.join('');

  el.moveBtn.classList.add('hidden'); /* phase 45: no MOVE button needed */
  el.ruleLabel.classList.toggle('hidden', !!d.support);
  el.ruleRow.classList.toggle('hidden', !!d.support);
  ruleButtons.forEach((b) => {
    b.classList.toggle('active', b.dataset.rule === t.rules.targeting);
    b.classList.toggle('corrupt', !!corrupted && b.dataset.rule === t.rules.targeting);
  });

  refreshUpgradeUI(t, true);

  for (const btn of patchButtons) {
    const key = btn.dataset.patch;
    const def = PATCHES[key];
    const owned = !!t.patches[key];
    btn.querySelector('.patch-name').textContent = def.name;
    btn.querySelector('.patch-cost').textContent = owned ? 'INSTALLED' : '\u25c6 ' + patchCost(key);
    btn.classList.toggle('owned', owned);
    btn.classList.toggle('poor', !owned && state.credits < patchCost(key));
    btn.disabled = owned;
  }

  const refund = Math.round(t.invested * 0.6);
  el.sellBtn.innerHTML = `SELL &middot; +${refund} &#9670;`;
}

function tryPlaceAt(col, row) {
  if (!state.buildType) return;
  const type = state.buildType;
  const def = TOWER_TYPES[type];
  if (!canBuildAt(col, row)) {
    Audio.error();
    setHint('INVALID CELL — PLACE ON EMPTY GROUND');
    return;
  }
  const cost = towerCost(type);
  if (state.credits < cost) {
    Audio.error();
    setHint('NOT ENOUGH CREDITS (' + cost + ' NEEDED)');
    return;
  }
  state.credits -= cost;
  state.towersBuilt++;
  const tower = createTower(type, col, row);
  Objectives.onTowerBuilt(type, col, row);
  tower.invested = cost;
  tower.mesh.scale.setScalar(0.4);
  tower.buildT = 0;
  spawnParticles(tower.mesh.position, 8, fxMats.cyan, 1, 0.6);
  Audio.place();
  if (state.towersBuilt === 1) {
    hintSticky = false;
    hintTimer = 0;
    el.hint.classList.remove('show');
    tutorialOnBuild();
  }
  syncUI();
  if (state.credits < towerCost(type)) clearBuild();
}

/* ============================ 14. UI SYNC ============================ */

const lastUI = {};

function setText(node, key, value) {
  if (lastUI[key] === value) return;
  lastUI[key] = value;
  node.textContent = value;
}

let bannerTimer = 0;
let bannerDeadline = 0;
let bannerGen = 0;

function hideBanner() {
  bannerTimer = 0;
  bannerDeadline = 0;
  el.waveBanner.classList.add('hidden');
}

function showBanner(title, sub, danger) {
  el.waveBannerTitle.textContent = title;
  el.waveBannerTitle.classList.toggle('danger', !!danger);
  el.waveBannerSub.textContent = sub || '';
  el.waveBanner.classList.remove('hidden');
  el.waveBanner.style.animation = 'none';
  void el.waveBanner.offsetWidth;
  el.waveBanner.style.animation = '';
  bannerTimer = 2.4;
  /* wall-clock expiry + timeout backup: frame-capped timers lingered for
     many seconds at low FPS / throttled rAF (stale banners) */
  bannerDeadline = performance.now() + 2400;
  const gen = ++bannerGen;
  setTimeout(() => { if (gen === bannerGen) hideBanner(); }, 2450);
}

let hintTimer = 0;
let hintSticky = false;
let hintDeadline = 0;
let hintGen = 0;

function setHint(text, sticky = false) {
  el.hint.textContent = text;
  el.hint.classList.add('show');
  hintTimer = 2.6;
  hintSticky = !!sticky;
  hintDeadline = performance.now() + 2600;
  const gen = ++hintGen;
  setTimeout(() => {
    if (gen !== hintGen) return;
    if (hintSticky && ((state.towersBuilt === 0 && state.running && !state.over) || state.empArmed)) return;
    el.hint.classList.remove('show');
    hintTimer = 0;
  }, 2650);
}

/* clearHint(prefix): hide the hint now; with a prefix, only if the visible
   hint is that one (so firing EMP never erases a newer unrelated hint) */
function clearHint(prefix) {
  if (prefix && !el.hint.textContent.startsWith(prefix)) return;
  hintGen++; /* invalidate any pending expiry for the cleared hint */
  el.hint.classList.remove('show');
  el.hint.textContent = '';
  hintTimer = 0;
  hintDeadline = 0;
  hintSticky = false;
}

/* phase 25: one way to disarm EMP so its prompt can never outlive the
   armed state (Mica: prompt stuck after use). Every path that ends EMP
   targeting — fire, toggle, Escape, right-click, build mode, game end —
   goes through here, and animate() enforces the invariant each frame. */
const EMP_HINT = 'EMP ARMED — CLICK A SPOT TO STUN ENEMIES THERE · ESC TO CANCEL';
function disarmEmp() {
  state.empArmed = false;
  try { empRing.visible = false; } catch (e) { /* empRing not built yet */ }
  clearHint('EMP ARMED');
}

/* ================= phase 22: first-play tutorial =================
   First entry into Level 1 only: pulse a good build cell ([5,6] covers
   the first bend + the row-7 lane, ~5.95 units of path in Sentry range),
   then point at START WAVE once the first tower is down. Done/skip/
   timeout all set gridfall-tutorial-done so it never shows again. */
const TUTORIAL_CELL = [5, 6];
const tutorial = { step: 0, timer: 0, marker: null, ring: null, disc: null, arrow: null, beacon: null };
const tutorialReduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

function tutorialAlreadyDone() {
  try { return window.localStorage.getItem('gridfall-tutorial-done') === '1'; } catch (e) { return false; }
}

function buildTutorialMarker() {
  if (tutorial.marker) return;
  const group = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.92, 40),
    new THREE.MeshBasicMaterial({ color: 0x19c8ee, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false }));
  disc.rotation.x = -Math.PI / 2; disc.position.y = 0.42;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.82, 1.0, 48),
    new THREE.MeshBasicMaterial({ color: 0x9df3ff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.44;
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.85, 3.4, 24, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x4fe6ff, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
  beacon.position.y = 2.1;
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.95, 4),
    new THREE.MeshBasicMaterial({ color: 0xffc25a }));
  arrow.rotation.x = Math.PI; arrow.rotation.y = Math.PI / 4; arrow.position.y = 2.6;
  group.add(disc); group.add(ring); group.add(beacon); group.add(arrow);
  const p = cellToWorld(TUTORIAL_CELL[0], TUTORIAL_CELL[1]);
  group.position.set(p.x, 0, p.z);
  group.visible = false;
  scene.add(group);
  tutorial.marker = group; tutorial.ring = ring; tutorial.disc = disc;
  tutorial.arrow = arrow; tutorial.beacon = beacon;
}

/* returns true when the tutorial took over the opening guidance */
function startTutorial() {
  if (LEVEL_ID !== 1 || tutorialAlreadyDone() || state.towersBuilt > 0) return false;
  buildTutorialMarker();
  tutorial.step = 1;
  tutorial.timer = 35;
  tutorial.marker.visible = true;
  el.tutorialTitle.textContent = 'BUILD YOUR FIRST TOWER HERE';
  el.tutorialSub.textContent = 'Sentry selected — click the glowing cell';
  el.tutorialGuide.classList.remove('hidden');
  setBuild('sentry');
  clearHint();
  return true;
}

function finishTutorial() {
  if (!tutorial.step) return;
  tutorial.step = 0;
  if (tutorial.marker) tutorial.marker.visible = false;
  el.tutorialGuide.classList.add('hidden');
  el.startWaveBtn.classList.remove('tutorial-pulse');
  el.tutorialGuide.classList.remove('step-wave');
  try { window.localStorage.setItem('gridfall-tutorial-done', '1'); } catch (e) { /* ignore */ }
}

function tutorialOnBuild() {
  if (tutorial.step !== 1) return;
  tutorial.step = 2;
  if (tutorial.marker) tutorial.marker.visible = false;
  el.tutorialTitle.textContent = 'NOW START THE WAVE';
  el.tutorialSub.textContent = 'Press START WAVE (or Enter) when ready — build more anytime';
  el.startWaveBtn.classList.add('tutorial-pulse');
  el.tutorialGuide.classList.add('step-wave');
}

function tutorialOnWaveStart() {
  if (tutorial.step) finishTutorial();
}

if (el.tutorialSkip) el.tutorialSkip.addEventListener('click', () => { Audio.init(); Audio.ui(); finishTutorial(); });

const tutorialProj = new THREE.Vector3();
function updateTutorial(raw) {
  if (!tutorial.step) return;
  if (state.over) { finishTutorial(); return; }
  if (state.running && !state.paused) {
    tutorial.timer -= raw;
    if (tutorial.timer <= 0) { finishTutorial(); return; }
  }
  const t = state.elapsed;
  const amp = tutorialReduceMotion ? 0 : 1;
  if (tutorial.step === 1) {
    const pulse = 1 + Math.sin(t * 5) * 0.13 * amp;
    tutorial.ring.scale.setScalar(pulse);
    tutorial.ring.material.opacity = 0.75 + Math.sin(t * 5) * 0.25 * amp;
    tutorial.disc.material.opacity = 0.36 + Math.sin(t * 5) * 0.14 * amp;
    tutorial.beacon.material.opacity = 0.11 + Math.sin(t * 3.2) * 0.05 * amp;
    tutorial.arrow.position.y = 2.6 + Math.sin(t * 4.2) * 0.28 * amp;
    tutorial.arrow.rotation.y += raw * 1.6 * amp;
    const sub = state.buildType
      ? 'Click the glowing cell to build — or build anywhere you like'
      : 'Press 1 to pick Sentry, then click the glowing cell';
    if (el.tutorialSub.textContent !== sub) el.tutorialSub.textContent = sub;
    const p = cellToWorld(TUTORIAL_CELL[0], TUTORIAL_CELL[1], tutorialProj);
    p.y = 3.4;
    p.project(camera);
    el.tutorialGuide.style.left = ((p.x * 0.5 + 0.5) * window.innerWidth) + 'px';
    el.tutorialGuide.style.top = ((-p.y * 0.5 + 0.5) * window.innerHeight) + 'px';
  } else {
    const r = el.startWaveBtn.getBoundingClientRect();
    el.tutorialGuide.style.left = (r.left + r.width / 2) + 'px';
    el.tutorialGuide.style.top = (r.bottom + 36) + 'px';
  }
}

function syncUI() {
  const hpPct = (state.coreHp / CORE_MAX_HP) * 100;
  setText(el.coreText, 'core', String(Math.ceil(state.coreHp)));
  if (lastUI.hpPct !== hpPct) {
    lastUI.hpPct = hpPct;
    el.coreFill.style.width = hpPct + '%';
    el.coreFill.classList.toggle('warn', hpPct <= 60 && hpPct > 30);
    el.coreFill.classList.toggle('crit', hpPct <= 30);
  }
  setText(el.creditsText, 'credits', String(state.credits));
  setText(el.waveText, 'wave', Math.min(wave.index, WAVES_PER_LEVEL) + '/' + WAVES_PER_LEVEL);

  const remain = enemies.length + wave.queue.length;
  setText(el.enemiesText, 'enemies', String(remain));

  let waveLabel, waveDisabled;
  if (wave.active) {
    waveLabel = 'WAVE ' + wave.index + ' LIVE';
    waveDisabled = true;
  } else if (wave.index >= WAVES_PER_LEVEL) {
    waveLabel = 'LEVEL CLEAR';
    waveDisabled = true;
  } else {
    waveLabel = 'START WAVE ' + (wave.index + 1);
    waveDisabled = !state.running || state.over;
  }
  if (lastUI.waveLabel !== waveLabel) {
    lastUI.waveLabel = waveLabel;
    el.startWaveBtn.textContent = waveLabel;
  }
  if (lastUI.waveDisabled !== waveDisabled) {
    lastUI.waveDisabled = waveDisabled;
    el.startWaveBtn.disabled = waveDisabled;
  }

  if (lastUI.speed !== state.speed) {
    lastUI.speed = state.speed;
    el.speedBtn.classList.toggle('active', state.speed === 2);
    el.speedBtn.innerHTML = state.speed === 2 ? '2&times;' : '1&times;';
  }
  if (lastUI.paused !== state.paused) {
    lastUI.paused = state.paused;
    el.pauseBtn.innerHTML = state.paused ? '&#9654;' : '&#10074;&#10074;';
    el.pauseBadge.classList.toggle('hidden', !state.paused);
  }
  if (lastUI.muted !== Audio.muted) {
    lastUI.muted = Audio.muted;
    el.muteBtn.classList.toggle('muted', Audio.muted);
    el.muteBtn.innerHTML = Audio.muted ? '&#9834;&#8416; SOUND OFF' : '&#9835; SOUND ON';
    el.muteBtn.setAttribute('aria-pressed', Audio.muted ? 'true' : 'false');
    el.muteBtn.title = Audio.muted ? 'Sound off — click to unmute (M)' : 'Sound on — click to mute (M)';
  }

  for (const card of shopCards) {
    const type = card.dataset.type;
    const cost = towerCost(type);
    card.classList.toggle('poor', state.credits < cost);
    /* phase 32: card price must equal the charged price — the static HTML
       label showed the base cost even after Greed Protocol raised it +20%.
       Show the real price, with the markup called out when active. */
    if (!card._costEl) card._costEl = card.querySelector('.shop-cost');
    const mul = state.rules.towerCostMul;
    const label = '\u25c6 ' + cost + (mul > 1 ? ' (+' + Math.round((mul - 1) * 100) + '%)' : '');
    if (card._costLabel !== label) {
      card._costLabel = label;
      if (card._costEl) card._costEl.textContent = label;
      card.title = mul > 1
        ? TOWER_TYPES[type].name + ': base \u25c6 ' + TOWER_TYPES[type].cost +
          ', Greed Protocol raises it to \u25c6 ' + cost
        : '';
    }
  }

  let compromised = 0;
  for (let i = 0; i < towers.length; i++) if (towers[i].compromised) compromised++;
  if (lastUI.compromised !== compromised) {
    lastUI.compromised = compromised;
    el.alarmStat.classList.toggle('hidden', compromised === 0);
    el.alarmText.textContent = String(compromised);
  }

  const sel = state.selectedTower;
  const upgKey = sel ? sel.level + ':' + (state.credits >= upgradeCost(sel)) : '';
  if (lastUI.upgKey !== upgKey) {
    lastUI.upgKey = upgKey;
    if (sel) refreshUpgradeUI(sel, false);
  }

  updateWavePreview();
  syncAbilityUI();
}

/* compact composition summary for the wave preview chip */
function waveComposition(data) {
  const parts = data.groups.map(([kind, n]) => n + ' ' + ENEMY_TYPES[kind].name);
  if (data.boss) parts.push('\u26a0 ' + ENEMY_TYPES[data.boss.kind].name + ' (' + bossAbility().label + ')');
  return parts.join(' \u00b7 ');
}

function updateWavePreview() {
  const key = wave.index + ':' + wave.active + ':' + state.over + ':' + state.won + ':' + (state.adaptedType || '');
  if (lastUI.previewKey === key) return;
  lastUI.previewKey = key;
  let label;
  let danger = false;
  if (wave.active) {
    const data = WAVE_TABLE[wave.index - 1];
    label = 'WAVE ' + wave.index + '/' + WAVES_PER_LEVEL + ' \u2014 ' + waveComposition(data);
    danger = !!data.boss;
  } else if (wave.index >= WAVES_PER_LEVEL) {
    if (state.won) label = 'LEVEL ' + LEVEL_ID + ' SECURED';
    else if (state.over) label = 'BOSS WAVE \u2014 ' + waveComposition(WAVE_TABLE[WAVES_PER_LEVEL - 1]);
    else label = 'LEVEL ' + LEVEL_ID + ' SECURED';
    danger = state.over && !state.won;
  } else {
    const data = WAVE_TABLE[wave.index];
    label = 'NEXT \u2014 ' + waveComposition(data);
    danger = !!data.boss;
  }
  if (state.adaptedType && !state.over) {
    label += ' \u00b7 \u26a0 ADAPTED ' + adaptedLabel();
    danger = true;
  }
  if (lastUI.preview !== label) {
    lastUI.preview = label;
    el.wavePreviewText.textContent = label;
    el.wavePreview.classList.toggle('danger', danger);
  }
}


/* ============================ 14b. ACTIVE ABILITIES (phase 20) ============================
   Player agency during waves: EMP stun (Q, targeted), Overclock (W),
   Repair Core (E). Boss/tank resist EMP so it cannot trivialise the finale. */
const ABILITIES = {
  emp:       { cd: 30, radius: 3.2, stun: 3, stunTank: 2, stunBoss: 1 },
  overclock: { cd: 40, dur: 6, rateMul: 1.6 },
  repair:    { cd: 40, hp: 30, cost: 60 }
};
const abilityBtns = Array.from(document.querySelectorAll('.ability-btn'));
const empRing = new THREE.Mesh(
  new THREE.RingGeometry(ABILITIES.emp.radius - 0.09, ABILITIES.emp.radius, 48),
  new THREE.MeshBasicMaterial({ color: 0x4fe6ff, transparent: true, opacity: 0.85,
    side: THREE.DoubleSide, depthWrite: false }));
empRing.rotation.x = -Math.PI / 2;
empRing.position.y = 0.42;
empRing.visible = false;
scene.add(empRing);

function overclockActive() { return state.elapsed < state.overUntil; }

function syncAbilityUI() {
  for (const btn of abilityBtns) {
    const kind = btn.dataset.ability;
    const cd = kind === 'emp' ? state.empCd : kind === 'overclock' ? state.overCd : state.repairCd;
    const cdEl = btn.querySelector('.ability-cd');
    let disabled = !state.running || state.over || cd > 0;
    let label = cd > 0 ? Math.ceil(cd) + 's' : '';
    if (kind === 'emp' && state.empArmed) { label = 'TARGET'; disabled = false; }
    if (kind === 'overclock' && !enemies.some((e) => e.alive)) {
      disabled = true;
      if (cd <= 0 && !overclockActive()) label = 'NO FOES';
    }
    if (kind === 'overclock' && overclockActive()) {
      label = Math.ceil(state.overUntil - state.elapsed) + 's'; disabled = true;
    }
    if (kind === 'repair' && (state.coreHp >= CORE_MAX_HP || state.credits < ABILITIES.repair.cost)) {
      disabled = true;
      if (cd <= 0) label = state.coreHp >= CORE_MAX_HP ? 'FULL' : '◆ 60';
    }
    btn.disabled = disabled;
    btn.classList.toggle('armed', kind === 'emp' && state.empArmed);
    btn.classList.toggle('active', kind === 'overclock' && overclockActive());
    btn.classList.toggle('cooling', cd > 0);
    btn.style.setProperty('--cdk', cd > 0 ? String(1 - cd / abilityCd(kind)) : '1');
    if (cdEl.textContent !== label) cdEl.textContent = label;
  }
}

function armEmp() {
  if (!state.running || state.over || state.empCd > 0) { Audio.error(); return; }
  state.empArmed = !state.empArmed;
  if (state.empArmed) {
    clearBuild(); selectTower(null);
    setHint(EMP_HINT, true); /* sticky while armed; disarmEmp clears it */
    Audio.ui();
  } else {
    disarmEmp();
  }
  syncUI();
}

function castEmp(point) {
  disarmEmp();
  state.empCd = abilityCd('emp');
  const r2 = ABILITIES.emp.radius * ABILITIES.emp.radius;
  let hit = 0;
  for (const e of enemies) {
    if (!e.alive) continue;
    const dx = e.mesh.position.x - point.x, dz = e.mesh.position.z - point.z;
    if (dx * dx + dz * dz > r2) continue;
    const dur = e.def.boss ? ABILITIES.emp.stunBoss
      : e.kind === 'tank' ? ABILITIES.emp.stunTank : ABILITIES.emp.stun;
    e.stunT = Math.max(e.stunT, dur);
    e.injectWind = 0; /* EMP interrupts a cast in progress */
    e.injectTargets.length = 0;
    clearTelegraph(e);
    hit++;
    spawnParticles(e.mesh.position, 7, fxMats.cyan, 1.3, 0.5, { up: 1.1 });
  }
  spawnPulse(point, ABILITIES.emp.radius, 0x4fe6ff, { life: 0.55, from: 0.15, opacity: 0.9, y: 0.44 });
  spawnPulse(point, ABILITIES.emp.radius * 0.62, 0xffffff, { life: 0.4, from: 0.2, opacity: 0.6, y: 0.46 });
  spawnFlash(new THREE.Vector3(point.x, 0.9, point.z), 1.5, 0x74efff, 0.22, 0.75);
  addShake(0.14, 0.25);
  Audio.alarm();
  addLog('⚡ EMP strike — ' + hit + (hit === 1 ? ' hostile' : ' hostiles') + ' stunned', hit ? 'good' : 'msg');
  syncUI();
}

function castOverclock() {
  if (!state.running || state.over || state.overCd > 0 || overclockActive() || !enemies.some((e) => e.alive)) { Audio.error(); if (state.running && !enemies.some((e) => e.alive)) setHint('OVERCLOCK NEEDS ENEMIES ON THE FIELD'); return; }
  state.overCd = abilityCd('overclock');
  state.overUntil = state.elapsed + ABILITIES.overclock.dur;
  for (const t of towers) spawnPulse(t.mesh.position, 1.5, 0xffa53d, { life: 0.5, from: 0.3, opacity: 0.8 });
  Audio.upgrade();
  addLog('🔥 OVERCLOCK — all towers +60% fire rate for 6s', 'good');
  syncUI();
}

function castRepair() {
  if (!state.running || state.over || state.repairCd > 0 ||
      state.coreHp >= CORE_MAX_HP || state.credits < ABILITIES.repair.cost) { Audio.error(); return; }
  state.credits -= ABILITIES.repair.cost;
  const healed = Math.min(ABILITIES.repair.hp, CORE_MAX_HP - state.coreHp);
  state.coreHp += healed;
  state.repairCd = abilityCd('repair');
  spawnPulse(coreGroup.position, 2.6, 0x8dff9e, { life: 0.7, from: 0.25, opacity: 0.9 });
  spawnParticles(coreGroup.position, 20, fxMats.green, 1.4, 0.6, { up: 1.6 });
  Audio.purify();
  addLog('✚ Core repaired +' + Math.round(healed) + ' HP (−60 credits)', 'good');
  syncUI();
}

abilityBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    Audio.init();
    if (btn.dataset.ability === 'emp') armEmp();
    else if (btn.dataset.ability === 'overclock') castOverclock();
    else castRepair();
  });
});

/* ============================ 15. INPUT ============================ */

const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const ndc = new THREE.Vector2();
const hitPoint = new THREE.Vector3();
let pointerInside = false;
let mouseNX = 0, mouseNY = 0;
let pointerClientX = 0, pointerClientY = 0;

function updateHoverCell(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndc, camera);
  /* a tower's tall visual parallaxes away from its base cell at this camera
     angle, so pick towers directly before falling back to the ground plane */
  if (towers.length) {
    const hits = raycaster.intersectObjects(towers.map((t) => t.mesh), true);
    if (hits.length) {
      let node = hits[0].object;
      while (node && !node.userData.tower) node = node.parent;
      if (node) {
        state.hoverCol = node.userData.tower.col;
        state.hoverRow = node.userData.tower.row;
        return;
      }
    }
  }
  if (!raycaster.ray.intersectPlane(groundPlane, hitPoint)) {
    state.hoverCol = -1;
    state.hoverRow = -1;
    return;
  }
  state.hoverCol = Math.round(hitPoint.x / CELL + (COLS - 1) / 2);
  state.hoverRow = Math.round(hitPoint.z / CELL + (ROWS - 1) / 2);
}

function updateGhost() {
  if (state.empArmed && state.running && !state.over) {
    const pt = groundPoint(pointerClientX, pointerClientY);
    empRing.visible = !!pt;
    if (pt) {
      empRing.position.set(pt.x, 0.42, pt.z);
      empRing.material.opacity = 0.6 + Math.sin(state.elapsed * 7) * 0.3;
    }
  } else empRing.visible = false;
  const col = state.hoverCol, row = state.hoverRow;
  const inBounds = col >= 0 && row >= 0 && col < COLS && row < ROWS;

  hoverMesh.visible = false;

  if (!state.buildType || !inBounds || !state.running || state.over) {
    Object.keys(ghosts).forEach((k) => { ghosts[k].group.visible = false; });
    const sel = state.moveArmedTower || state.selectedTower;
    if (!state.buildType && sel && sel.def.mobile && state.moveArmedTower && inBounds && state.running && !state.over &&
        !(col === sel.col && row === sel.row)) {
      const ok = canBuildAt(col, row) && !!findRoverRoute(sel, col, row);
      const p = cellToWorld(col, row);
      hoverMesh.visible = true;
      hoverMesh.position.set(p.x, 0.34, p.z);
      hoverFillMat.color.setHex(ok ? 0xc86bff : 0xff4a63);
      hoverFrameMat.color.setHex(ok ? 0xc86bff : 0xff4a63);
    }
    return;
  }

  const valid = canBuildAt(col, row) && state.credits >= towerCost(state.buildType);
  const g = ghosts[state.buildType];
  Object.keys(ghosts).forEach((k) => { ghosts[k].group.visible = false; });
  g.group.visible = true;
  const p = cellToWorld(col, row);
  g.group.position.set(p.x, 0.3, p.z);
  const col1 = valid ? 0x8dff9e : 0xff4a63;
  g.mats.forEach((m) => m.color.setHex(col1));
  g.mats[1].opacity = 0.28;

  hoverMesh.visible = true;
  hoverMesh.position.set(p.x, 0.34, p.z);
  hoverFillMat.color.setHex(valid ? 0x4fe6ff : 0xff4a63);
  hoverFrameMat.color.setHex(valid ? 0x4fe6ff : 0xff4a63);
}

function groundPoint(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndc, camera);
  const pt = new THREE.Vector3();
  return raycaster.ray.intersectPlane(groundPlane, pt) ? pt : null;
}

let lastTowerClick = { tower: null, at: 0 };
function handleClick(clientX, clientY) {
  if (!state.running || state.over) return;
  if (state.empArmed) {
    const pt = groundPoint(clientX, clientY);
    if (pt) castEmp(pt);
    return;
  }
  updateHoverCell(clientX, clientY);
  const col = state.hoverCol, row = state.hoverRow;
  if (col < 0 || row < 0 || col >= COLS || row >= ROWS) return;

  const existing = towerAt.get(col + ',' + row);
  if (state.buildType && !existing) {
    tryPlaceAt(col, row);
    return;
  }
  /* ROVER move (phase 45): selection itself arms movement, so this
     free-cell click routes it directly; panel stays closed. */
  const armed = state.moveArmedTower;
  if (!state.buildType && armed && !existing) {
    if (orderRoverMove(armed, col, row)) {
      Audio.ui();
      setHint('ROVER MOVING — IT KEEPS FIRING ON THE WAY');
      state.moveArmedTower = null;
      state.selectedTower = null;
      el.towerPanel.classList.add('hidden');
      rangeRing.visible = false;
    } else {
      Audio.error();
      setHint('ROVER CANNOT REACH THERE \u2014 PICK ANOTHER FREE CELL · ESC TO CANCEL');
    }
    return;
  }

  if (existing) {
    lastTowerClick = { tower: existing, at: performance.now() };
    /* phase 45: Rover already selected/armed -> second click opens panel */
    if (existing.def.mobile && state.moveArmedTower === existing) selectTower(existing, true);
    else selectTower(existing);
    Audio.ui();
  } else {
    lastTowerClick = { tower: null, at: 0 };
    selectTower(null);
  }
}

let downX = 0, downY = 0, downValid = false;

canvas.addEventListener('pointerdown', (e) => {
  if (e.button === 2) {
    disarmEmp();
    clearBuild();
    selectTower(null);
    clearHint();
    return;
  }
  downX = e.clientX;
  downY = e.clientY;
  downValid = true;
});

canvas.addEventListener('pointerup', (e) => {
  if (!downValid) return;
  downValid = false;
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 10) return;
  handleClick(e.clientX, e.clientY);
});

/* phase 45: no double-click needed — selection arms Rover movement */
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointermove', (e) => {
  pointerInside = true;
  pointerClientX = e.clientX; pointerClientY = e.clientY;
  mouseNX = (e.clientX / window.innerWidth) * 2 - 1;
  mouseNY = (e.clientY / window.innerHeight) * 2 - 1;
  if (e.pointerType !== 'touch') updateHoverCell(e.clientX, e.clientY);
});
canvas.addEventListener('pointerleave', () => {
  pointerInside = false;
  state.hoverCol = -1;
  state.hoverRow = -1;
});

window.addEventListener('pointermove', (e) => {
  mouseNX = (e.clientX / window.innerWidth) * 2 - 1;
  mouseNY = (e.clientY / window.innerHeight) * 2 - 1;
});

/* shop */
shopCards.forEach((card) => {
  card.addEventListener('click', () => {
    Audio.init();
    if (state.over) return;
    const type = card.dataset.type;
    if (state.buildType === type) clearBuild();
    else setBuild(type);
    syncUI();
  });
});

/* rule buttons */
ruleButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const t = state.selectedTower;
    if (!t) return;
    /* re-setting the rule is a manual cleanse for a rewritten targeting rule */
    if (t.compromised && t.compromiseKind === 'rewrite') cleanseTower(t, false);
    t.rules.targeting = btn.dataset.rule;
    updatePanel();
    Audio.ui();
  });
});

/* patch buttons */
patchButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    Audio.init();
    buyPatch(btn.dataset.patch);
  });
});

/* upgrade */
el.upgradeBtn.addEventListener('click', () => {
  Audio.init();
  buyUpgrade();
});

/* phase 40 (Ramzi): clear X button closes the tower panel / deselects.
   Escape already does the same; this makes it discoverable with the mouse. */
el.panelCloseBtn.addEventListener('click', () => {
  selectTower(null);
  Audio.ui();
});

/* phase 45: MOVE button retired (kept hidden); selection arms movement */
el.moveBtn.addEventListener('click', () => {
  Audio.init();
  armRoverMove(state.selectedTower);
});

/* sell — 60% of everything invested in the tower (base + upgrades) */
el.sellBtn.addEventListener('click', () => {
  const t = state.selectedTower;
  if (!t) return;
  const refund = Math.round(t.invested * 0.6);
  state.credits += refund;
  spawnParticles(t.mesh.position, 8, fxMats.hot, 0.9, 0.8);
  Audio.sell();
  removeTower(t);
  syncUI();
});

/* top bar */
el.startWaveBtn.addEventListener('click', () => {
  Audio.init();
  startWave();
});

el.speedBtn.addEventListener('click', () => {
  state.speed = state.speed === 1 ? 2 : 1;
  Audio.init();
  Audio.ui();
  syncUI();
});

function togglePause() {
  if (!state.running || state.over) return;
  state.paused = !state.paused;
  Audio.ui();
  syncUI();
}

el.pauseBtn.addEventListener('click', togglePause);

el.muteBtn.addEventListener('click', () => {
  Audio.init();
  Audio.toggleMute();
  syncUI();
});

/* keyboard — capture phase so Escape cancels reliably even when a panel
   button has focus, before any focused-element handler sees the key.
   Escape is also bound on document + keyup as fallbacks (some embedded /
   automation sessions delivered it unreliably); a short dedupe window
   stops one physical press being handled twice (which would unpause). */
let lastEscapeHandledAt = 0;
let lastEscapeKeydownAt = -10000;
function handleEscape(e, isKeyup) {
  const now = performance.now();
  /* keyup is only a fallback for a missed keydown: if this press's keydown
     was handled (however slow the session), its keyup must not re-fire */
  if (isKeyup && now - lastEscapeKeydownAt < 5000) return;
  if (!isKeyup) lastEscapeKeydownAt = now;
  if (now - lastEscapeHandledAt < 150) return;
  lastEscapeHandledAt = now;
  if (e) { e.preventDefault(); e.stopPropagation(); }
  /* one Escape cancels every selection state at once — EMP targeting,
     build mode and tower selection — whatever combination is active;
     with nothing to cancel it unpauses instead */
  const hadSelection = state.empArmed || state.buildType || state.selectedTower;
  disarmEmp();
  clearBuild();
  selectTower(null);
  if (!hadSelection && state.paused) state.paused = false;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  clearHint();
  hideBanner();
  syncUI();
}
function isEscape(e) {
  return e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27 || e.which === 27;
}
window.addEventListener('keydown', (e) => { if (isEscape(e)) handleEscape(e); }, true);
document.addEventListener('keydown', (e) => { if (isEscape(e)) handleEscape(e); }, true);
window.addEventListener('keyup', (e) => { if (isEscape(e)) handleEscape(e, true); }, true);

window.addEventListener('keydown', (e) => {
  if (isEscape(e)) return; /* handled above */
  /* phase 38: rule offer uses 6/7/8 so build keys 1-5 always keep working */
  if (state.choiceOpen && (e.key === '6' || e.key === '7' || e.key === '8')) {
    e.preventDefault();
    Audio.init();
    pickRule(Number(e.key) - 6);
    return;
  }
  if (!state.running) return;
  if (e.code === 'Space') {
    e.preventDefault();
    togglePause();
  } else if (e.key === 'p' || e.key === 'P') {
    togglePause();
  } else if (e.key === '1') {
    if (!state.over) setBuild('sentry');
  } else if (e.key === '2') {
    if (!state.over) setBuild('cannon');
  } else if (e.key === '3') {
    if (!state.over) setBuild('frost');
  } else if (e.key === '4') {
    if (!state.over) setBuild('purifier');
  } else if (e.key === '5') {
    if (!state.over) setBuild('rover');
  } else if (e.key === 'q' || e.key === 'Q') {
    Audio.init(); armEmp();
  } else if (e.key === 'w' || e.key === 'W') {
    Audio.init(); castOverclock();
  } else if (e.key === 'e' || e.key === 'E') {
    Audio.init(); castRepair();
  } else if (e.key === 'm' || e.key === 'M') {
    Audio.init();
    Audio.toggleMute();
    syncUI();
  } else if (e.key === 'Enter' && !wave.active && !state.over) {
    Audio.init();
    startWave();
  }
}, true);

/* ============================ 16. GAME FLOW ============================ */

let damageFlashTimer = 0;

function flashDamage() {
  el.damageFlash.style.opacity = '1';
  damageFlashTimer = 0.1;
  syncUI();
}

function clearWorld() {
  for (const t of towers.slice()) removeTower(t);
  clearTelegraph(null);
  for (const e of enemies) {
    scene.remove(e.mesh);
    e.barEl.remove();
  }
  enemies.length = 0;
  wave.active = false;
  wave.queue.length = 0;
  wave.bossPending = false;
  hideBossBar();
  for (const b of towerBubbles) {
    b.life = 0;
    b.tower = null;
    b.node.style.display = 'none';
  }
}

function winGame() {
  state.choiceOpen = false; state.pendingChoices = []; el.ruleChoice.classList.add('hidden');
  disarmEmp(); clearHint(); hideBanner();
  state.over = true;
  state.won = true;
  state.paused = false;
  Audio.stopAmbient();
  clearWorld();
  el.pauseBadge.classList.add('hidden');
  el.towerPanel.classList.add('hidden');
  const isFinal = LEVEL_ID >= MAX_LEVELS;
  if (!isFinal) {
    /* unlock the next level (highest unlocked persists in localStorage) */
    saveUnlocked(Math.max(loadUnlocked(), LEVEL_ID + 1));
  }
  el.endTitle.classList.remove('lose');
  if (isFinal) {
    el.endEyebrow.textContent = 'CAMPAIGN COMPLETE';
    el.endTitle.textContent = 'GRID SECURED';
    el.endText.textContent = 'All four levels cleared. The final OVERLORD is down and the data core ' +
      'survived the campaign with ' + Math.ceil(state.coreHp) + '% integrity.';
    el.nextLevelBtn.classList.add('hidden');
    el.restartBtn.textContent = 'REPLAY LEVEL 4';
  } else {
    const next = LEVELS[LEVEL_ID + 1];
    el.endEyebrow.textContent = 'LEVEL ' + LEVEL_ID + ' COMPLETE';
    el.endTitle.textContent = 'GRID SECURED';
    el.endText.textContent = LEVEL.name + ' secured with ' + Math.ceil(state.coreHp) + '% core integrity. ' +
      'LEVEL ' + next.id + ' \u2014 ' + next.name + ' is now unlocked.';
    el.nextLevelBtn.textContent = 'NEXT LEVEL \u2014 ' + next.name;
    el.nextLevelBtn.classList.remove('hidden');
    el.restartBtn.textContent = 'REPLAY LEVEL';
  }
  fillEndStats();
  el.endScreen.classList.remove('hidden');
  Audio.victory();
  syncUI();
}

function loseGame() {
  if (state.over) return;
  state.choiceOpen = false; state.pendingChoices = []; el.ruleChoice.classList.add('hidden');
  disarmEmp(); clearHint(); hideBanner();
  state.over = true;
  state.won = false;
  state.paused = false;
  Audio.stopAmbient();
  clearWorld();
  el.pauseBadge.classList.add('hidden');
  el.towerPanel.classList.add('hidden');
  el.endEyebrow.textContent = 'CRITICAL FAILURE';
  el.endTitle.textContent = 'CORE BREACHED';
  el.endTitle.classList.add('lose');
  el.endText.textContent = 'The core went dark on wave ' + wave.index + ' of LEVEL ' + LEVEL_ID + ' \u2014 ' + LEVEL.name + '. The swarm is inside the grid.';
  el.nextLevelBtn.classList.add('hidden');
  el.restartBtn.textContent = 'RETRY LEVEL';
  fillEndStats();
  el.endScreen.classList.remove('hidden');
  Audio.defeat();
  syncUI();
}

function fillEndStats() {
  el.endStats.innerHTML = [
    ['LEVEL', LEVEL_ID + ' \u2014 ' + LEVEL.name],
    ['WAVES CLEARED', state.wavesCleared + '/' + WAVES_PER_LEVEL],
    ['HOSTILES DOWN', String(state.kills)],
    ['CREDITS EARNED', String(state.creditsEarned)],
    ['CORE INTEGRITY', Math.ceil(state.coreHp) + '%'],
    ['OBJECTIVES', Objectives.summary().text],
    ['RATING', state.won ? Objectives.stars() : '☆☆☆']
  ].map(([k, v]) => `<div>${k}<b>${v}</b></div>`).join('');
}

/* phase 34: TWIST popup on the start screen */
function setTwist(open) {
  if (!el.twistModal) return;
  el.twistModal.classList.toggle('hidden', !open);
  if (open && el.twistOk) el.twistOk.focus();
  else if (!open && el.twistBtn) el.twistBtn.focus();
}
if (el.twistBtn) el.twistBtn.addEventListener('click', () => setTwist(true));
if (el.twistClose) el.twistClose.addEventListener('click', () => setTwist(false));
if (el.twistOk) el.twistOk.addEventListener('click', () => setTwist(false));
if (el.twistModal) el.twistModal.addEventListener('click', (e) => { if (e.target === el.twistModal) setTwist(false); });
window.addEventListener('keydown', (e) => {
  if ((e.key === 'Escape' || e.key === 'Esc') && el.twistModal && !el.twistModal.classList.contains('hidden')) {
    e.stopPropagation(); setTwist(false);
  }
}, true);

el.playBtn.addEventListener('click', () => {
  Audio.init();
  Audio.startAmbient();
  Audio.ui();
  state.running = true;
  hintSticky = true;
  if (document.body && document.body.focus) document.body.focus();
  window.focus();
  el.startScreen.classList.add('hidden');
  if (LEVEL_ID === 4) {
    showBanner('LEVEL 4 \u2014 CROSSFIRE', 'PRESS 1-5 TO PICK A TOWER, THEN CLICK A FREE CELL NEXT TO THE PATH', false);
    syncUI();
    setTimeout(() => { if (!state.buildType && !state.empArmed && state.towersBuilt === 0) setHint("CROSSFIRE: one cluster can't cover the right side \u2014 guard the core corner too.", true); }, 300);
  } else {
    showBanner('LEVEL ' + LEVEL_ID + ' \u2014 ' + LEVEL.name, 'DEPLOY AGENTS \u00b7 START WAVE 1', false);
    syncUI();
    /* phase 22: first-time L1 players get the guided build spot instead
       of the generic hint; returning players keep the hint as before */
    if (!startTutorial()) {
      setTimeout(() => { if (!state.buildType && !state.empArmed && state.towersBuilt === 0) setHint('PRESS 1-5 TO PICK A TOWER, THEN CLICK A FREE CELL NEXT TO THE PATH', true); }, 300);
    }
  }
});

/* retry / replay: reload this same level */
el.restartBtn.addEventListener('click', () => window.location.reload());

/* win screen: load the freshly unlocked next level */
el.nextLevelBtn.addEventListener('click', () => {
  if (LEVEL_ID >= MAX_LEVELS) return;
  const next = LEVEL_ID + 1;
  try { window.localStorage.setItem('gridfall-level', String(next)); } catch (e) { /* ignore */ }
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('level', String(next));
    window.location.href = url.pathname + url.search + url.hash;
  } catch (e) {
    window.location.reload();
  }
});

/* back to the start screen with the level select (clears ?level= so selection UI shows) */
el.menuBtn.addEventListener('click', () => {
  try {
    try { window.localStorage.setItem('gridfall-level', String(LEVEL_ID)); } catch (e) { /* ignore */ }
    const url = new URL(window.location.href);
    url.searchParams.delete('level');
    window.location.href = url.pathname + url.search + url.hash;
  } catch (e) {
    window.location.reload();
  }
});

/* ============================ 17. LOOP ============================ */

const clock = new THREE.Clock();

/* runs even while paused so towers placed/upgraded in pause reach full size */
function updateBuildPop(dt) {
  for (const t of towers) {
    if (t.buildT < 1) {
      t.buildT = Math.min(1, t.buildT + dt * 4);
      const ease = 1 - Math.pow(1 - t.buildT, 3);
      const sc = t.baseScale * (0.4 + 0.6 * ease);
      t.mesh.scale.setScalar(t.buildT >= 1 ? t.baseScale : sc);
    }
  }
}

let bossPulseTimer = 0;
let updateErrorLogged = false;

function update(dt) {
  state.elapsed += dt;
  state.empCd = Math.max(0, state.empCd - dt);
  state.overCd = Math.max(0, state.overCd - dt);
  state.repairCd = Math.max(0, state.repairCd - dt);

  updateWave(dt);
  updateEnemies(dt);

  /* periodic low pulse while the boss is alive */
  if (bossEnemy && bossEnemy.alive) {
    bossPulseTimer -= dt;
    if (bossPulseTimer <= 0) {
      const hpFrac = Math.max(0, bossEnemy.hp / bossEnemy.maxHp);
      bossPulseTimer = 0.85 + hpFrac * 0.95;
      Audio.bossPulse(1 - hpFrac);
      spawnPulse(bossEnemy.mesh.position, 2.3, 0xff2d7a);
    }
  } else {
    bossPulseTimer = 0;
  }

  for (let i = 0; i < towers.length; i++) updateTower(towers[i], dt);

  /* keep the selected panel's compromise countdown fresh without per-frame DOM churn */
  if (state.selectedTower && state.selectedTower.compromised) {
    state.panelTick += dt;
    if (state.panelTick > 0.4) {
      state.panelTick = 0;
      updatePanel();
    }
  }

  updateBuildPop(dt);

  /* particles */
  for (const p of particles) {
    if (!p.mesh.visible) continue;
    p.life -= dt;
    if (p.life <= 0) { p.mesh.visible = false; continue; }
    p.vel.y -= 16 * p.grav * dt;
    p.mesh.position.addScaledVector(p.vel, dt);
    p.mesh.rotation.x += dt * p.spinX;
    p.mesh.rotation.y += dt * p.spinY;
    p.mesh.scale.setScalar(p.size * (0.3 + (p.life / p.maxLife) * 0.9));
  }

  /* tracers */
  for (const t of tracers) {
    if (t.life <= 0) continue;
    t.life -= dt;
    if (t.life <= 0) t.mesh.visible = false;
  }

  /* pulses */
  for (const p of pulses) {
    if (p.life <= 0) continue;
    p.life -= dt;
    const k = Math.max(0, p.life / p.maxLife);
    p.mesh.material.opacity = k * p.maxOpacity;
    const s = p.radius * (p.from + (1.05 - p.from) * (1 - k));
    p.mesh.scale.set(s, s, 1);
    if (p.life <= 0) {
      p.mesh.visible = false;
      p.mesh.material.opacity = 0;
    }
  }

  /* core animation */
  coreOrb.rotation.y += dt * 0.9;
  coreOrb.rotation.x += dt * 0.4;
  coreRing.rotation.z += dt * 0.7;
  coreShell.rotation.y -= dt * 0.28;
  const pulse = 1 + Math.sin(state.elapsed * 2.4) * 0.06;
  coreOrb.scale.setScalar(pulse);
  coreLight.intensity = 2.0 + Math.sin(state.elapsed * 3) * 0.5;

  /* selection ring pulse */
  if (rangeRing.visible) {
    rangeRingOutline.material.opacity = 0.35 + Math.sin(state.elapsed * 3) * 0.12;
  }

  /* core integrity visual */
  const hpK = state.coreHp / CORE_MAX_HP;
  coreGlowMat.emissiveIntensity = 0.85 + hpK * 1.05 + Math.sin(state.elapsed * 4) * 0.12;
  coreGlowMat.emissive.setHex(hpK > 0.35 ? 0x35e6ff : 0xff3b5c);

  syncUI();
}

function render() {
  renderer.render(scene, camera);
}

function animate() {
  requestAnimationFrame(animate);
  const raw = Math.min(clock.getDelta(), 0.06);

  if (state.running && !state.paused && !state.over) {
    try {
      update(raw * state.speed);
    } catch (err) {
      /* keep rendering even if a gameplay update throws; log the first error only */
      if (!updateErrorLogged) {
        updateErrorLogged = true;
        console.error('GRIDFALL update error (logged once):', err);
      }
    }
  } else {
    /* keep ambient motion alive while paused/menus */
    coreOrb.rotation.y += raw * 0.35;
    coreRing.rotation.z += raw * 0.3;
    coreShell.rotation.y -= raw * 0.14;
    updateBuildPop(raw);
  }

  updateEnvironment(raw);
  updateGhost();
  updateEnemyBars();
  updateTowerBubbles(raw);
  updateTelegraphs();
  updateChargeWarnings();
  updateFlashes(raw);
  updateDamageNumbers(raw);

  /* camera is fixed: mouse parallax made the skyline boxes appear to
     slide/sway against the board ("moving cardboard") */
  camera.position.copy(CAM_BASE);
  applyShake(raw);
  camera.lookAt(0, 0, 1.2);
  updateTutorial(raw);

  /* timers */
  if (bannerDeadline && performance.now() >= bannerDeadline) hideBanner();
  /* EMP prompt invariant: visible only while armed, never after */
  if (!state.empArmed && el.hint.textContent.startsWith('EMP ARMED')) clearHint('EMP ARMED');
  if (state.empArmed && state.running && !state.over &&
      !(el.hint.classList.contains('show') && el.hint.textContent.startsWith('EMP ARMED'))) {
    el.hint.textContent = EMP_HINT; el.hint.classList.add('show');
  }
  if (hintDeadline && performance.now() >= hintDeadline &&
      !(hintSticky && ((state.towersBuilt === 0 && state.running && !state.over) || state.empArmed))) {
    el.hint.classList.remove('show');
    hintTimer = 0;
    hintDeadline = 0;
  }
  if (damageFlashTimer > 0) {
    damageFlashTimer -= raw;
    if (damageFlashTimer <= 0) el.damageFlash.style.opacity = '0';
  }

  render();
}

/* resize */
function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', onResize);

/* boot */
syncUI();
animate();
