/**
 * ============================================================================
 *  cm11_gunnery_core.js
 *  CM11 勇虎式戰車 3D 射擊習會模擬器 — 核心引擎模組 (純 ES Module / 完全離線)
 * ============================================================================
 *
 *  座標與單位：
 *    1.0 unit = 1.0 m；+Y 向上；-Z 正前方；+X 正右方；g = 9.81 m/s²
 *
 *  公開介面：
 *    const engine = new CM11GunneryEngine(containerElement, onHudUpdate(state), onTargetHit(info));
 *    engine.setInput(keyState)            // 物件 / Set / Map / Array 皆可；保留參考，外部可持續修改同一物件
 *                                         //   車體：W/S/A/D (或 'KeyW'... / forward/backward/left/right)，X 或 brake 煞車
 *                                         //   砲塔：ArrowLeft/Right/Up/Down (或 turretLeft/turretRight/turretUp/turretDown)
 *                                         //   Shift (ShiftLeft/ShiftRight/precision) 精細追瞄
 *    engine.rotateTurret(deltaYaw, deltaPitch)  // 弧度；deltaYaw > 0 向右旋，deltaPitch > 0 向上抬
 *    engine.setOpticMode('DAY'|'CVTTS'|'GAS')   // 回傳 true / false
 *    engine.cycleOpticMode()                    // V 鍵循環切換
 *    engine.toggleZoom()                        // 3x ↔ 10x（GAS 固定 8x，回傳 false）
 *    engine.toggleThermalPolarity()             // WHITE_HOT ↔ BLACK_HOT
 *    engine.setAmmo('APFSDS'|'HEAT')
 *    engine.fireLaser()                         // 測距成功回傳 true
 *    engine.fireMainGun()                       // 成功擊發回傳 true
 *    engine.startStage(index) / engine.resetCourse() / engine.getState() / engine.dispose()
 * ============================================================================
 */

import * as THREE from './three.module.min.js';

/* ------------------------------------------------------------------------- */
/*  常數                                                                      */
/* ------------------------------------------------------------------------- */

const G = 9.81;
const DEG = Math.PI / 180;
const MILS_PER_RAD = 3200 / Math.PI; // NATO 6400 密位制
const RELOAD_TIME = 6.5;
const LASER_MIN_RANGE = 200;
const LASER_MAX_RANGE = 4000;
const LASER_ERROR = 4;
const STAGE2_MIN_SPEED = 4.0;
const GUN_ELEV_MAX = 20 * DEG;
const GUN_DEPRESS_MAX = -9 * DEG;
const HULL_MAX_FWD = 16.0;  // m/s (約 57.6 km/h)
const HULL_MAX_REV = 5.0;   // m/s
const PLAYER_BOUNDS = { xMin: -600, xMax: 600, zMin: -900, zMax: 300 };
/** 可切換的目標距離（null = 各階段標準距離） */
const TARGET_RANGE_OPTIONS = [null, 1200, 800, 400];

const AMMO_DATA = {
  APFSDS: { key: 'APFSDS', label: 'APFSDS-T (M735)', v0: 1500 },
  HEAT: { key: 'HEAT', label: 'HEAT-T (M456)', v0: 1174 },
};

const OPTIC_DATA = {
  DAY: { key: 'DAY', label: 'GPS 白晝鏡', stabilized: true, fcs: true, fov: { 3: 22.0, 10: 7.0 } },
  CVTTS: { key: 'CVTTS', label: 'CVTTS 熱像儀', stabilized: true, fcs: true, fov: { 3: 22.0, 10: 7.0 } },
  GAS: { key: 'GAS', label: 'GAS 管狀輔助瞄準鏡', stabilized: false, fcs: false, fov: { 8: 8.5 } },
};

const OPTIC_CYCLE = ['DAY', 'CVTTS', 'GAS'];

const STAGES = [
  null,
  {
    index: 1,
    title: '階段 1：白晝鏡・靜對靜 1200m',
    baseRange: 1200,
    timeLimit: 20,
    optic: 'DAY',
    night: false,
    smoke: false,
    fcsFault: false,
    requireMoving: false,
    playerStart: { x: 0, z: 0, yaw: 0 },
    baseHint: '白晝鏡射擊：準星壓目標 → F 雷射測距 → 擊發。戰車用 APFSDS，工事靶改用 HEAT。',
    targets: [
      { type: 'TANK', x: 24, z: -1200, yaw: 1.15, label: 'T-1 戰車靶' },
      { type: 'BUNKER', x: -85, z: -1000, yaw: Math.PI, label: 'B-1 工事靶' },
    ],
  },
  {
    index: 2,
    title: '階段 2：白晝鏡・動對動 1500m',
    baseRange: 1500,
    timeLimit: 25,
    optic: 'DAY',
    night: false,
    smoke: false,
    fcsFault: false,
    requireMoving: true,
    playerStart: { x: -60, z: 60, yaw: 0 },
    baseHint: '行進間射擊：按 W 保持車速 > 4 m/s，持續追瞄移動靶 → 測距 → FCS 自動前置量 → 擊發。',
    targets: [
      { type: 'TANK', x: -250, z: -1500, moving: true, speed: 7.0, xMin: -260, xMax: 260, dir: 1, label: 'T-2 移動戰車靶' },
    ],
  },
  {
    index: 3,
    title: '階段 3：CVTTS 熱像儀・夜間煙幕移動靶 1600m',
    baseRange: 1600,
    timeLimit: 25,
    optic: 'CVTTS',
    night: true,
    smoke: true,
    fcsFault: false,
    requireMoving: false,
    playerStart: { x: 0, z: 0, yaw: 0 },
    baseHint: '夜間煙幕：熱像儀可穿透煙幕，T 切換白熱/黑熱，鎖定高溫引擎室 → 測距 → 追瞄擊發。',
    targets: [
      { type: 'TANK', x: 210, z: -1600, moving: true, speed: 6.0, xMin: -230, xMax: 230, dir: -1, label: 'T-3 夜間移動靶' },
    ],
  },
  {
    index: 4,
    title: '階段 4：GAS 管狀鏡・降級模式 1200m',
    baseRange: 1200,
    timeLimit: 30,
    optic: 'GAS',
    night: false,
    smoke: false,
    fcsFault: true,
    requireMoving: false,
    playerStart: { x: 0, z: 0, yaw: 0 },
    baseHint: 'FCS 故障：雷射與自動彈道失效。以 GAS 分劃 1200m 刻度壓住目標（手動抬高仰角）後擊發。',
    targets: [
      { type: 'TANK', x: -30, z: -1200, yaw: -1.1, label: 'T-4 戰車靶' },
    ],
  },
];

/* ------------------------------------------------------------------------- */
/*  工具函式                                                                  */
/* ------------------------------------------------------------------------- */

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(e0, e1, x) { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }
function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function srgbToLinear(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 無空氣阻力彈道：由水平距離 x、高低差 y 求低伸彈道發射仰角（rad），無解時回傳 null */
function solveLaunchAngle(v, x, y) {
  if (x < 1e-3) return null;
  const v2 = v * v;
  const disc = v2 * v2 - G * (G * x * x + 2 * y * v2);
  if (disc < 0) return null;
  return Math.atan2(v2 - Math.sqrt(disc), G * x);
}

/** 程序化地形高度函式（靶場走廊平緩、外圍丘陵、遠方山脊） */
function terrainHeight(x, z) {
  // 靶場走廊內的緩起伏
  const laneUndulation =
    0.55 * Math.sin(x * 0.011 + 0.7) * Math.cos(z * 0.008) +
    0.35 * Math.sin((x + z) * 0.0063 + 1.1) +
    0.25 * Math.cos(x * 0.023 - z * 0.017);
  const r0 = Math.hypot(x, z - 20);
  const flat = smoothstep(90, 260, r0); // 射擊陣地周邊整平
  let rise = 0;
  if (z < -450) {
    const d = -z - 450;
    rise = 0.0032 * d * d / (d + 300); // 靶區緩升坡（利於觀測）
  }
  const laneH = laneUndulation * flat + rise;

  // 外圍丘陵
  const hills =
    4 +
    12 * (1 + Math.sin(x * 0.0021 + 1.3) * Math.cos(z * 0.0017 - 0.4)) +
    4 * (1 + Math.sin(x * 0.0047 - z * 0.0031 + 2.1)) +
    4 * Math.cos(x * 0.0093 + z * 0.0071) +
    2 * Math.sin(x * 0.021 + z * 0.017);

  const ox = Math.max(0, Math.abs(x) - 420);
  const oz = Math.max(0, -2400 - z, z - 250);
  const outside = Math.hypot(ox, oz);
  const m = smoothstep(0, 380, outside);

  // 遠方山脊
  const far = Math.max(0, Math.hypot(x, (z + 800) * 0.8) - 2200);
  const mountains = far * 0.06 * (0.7 + 0.3 * Math.sin(x * 0.003 + 0.5));

  return lerp(laneH, hills, m) + mountains;
}

/* ------------------------------------------------------------------------- */
/*  粒子系統（煙霧 / 火光 / 塵土）— 自訂 ShaderMaterial Points                 */
/* ------------------------------------------------------------------------- */

const PARTICLE_VS = /* glsl */`
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
attribute float aHeat;
uniform float uScale;
uniform float uFogDensity;
varying vec3 vColor;
varying float vAlpha;
varying float vHeat;
varying float vFog;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float d = max(-mv.z, 0.5);
  gl_PointSize = (aAlpha <= 0.0) ? 0.0 : min(aSize * uScale / d, 2048.0);
  vColor = aColor;
  vAlpha = aAlpha;
  vHeat = aHeat;
  float f = uFogDensity * d;
  vFog = clamp(1.0 - exp(-f * f), 0.0, 1.0);
}
`;

const PARTICLE_FS = /* glsl */`
uniform float uThermal;
uniform vec3 uCold;
uniform vec3 uHot;
uniform float uThermalAlpha;
uniform vec3 uFogColor;
uniform float uAdditive;
varying vec3 vColor;
varying float vAlpha;
varying float vHeat;
varying float vFog;
void main() {
  vec2 p = gl_PointCoord - vec2(0.5);
  float r = length(p) * 2.0;
  if (r > 1.0) discard;
  float soft = 1.0 - smoothstep(0.25, 1.0, r);
  float h = clamp(vHeat, 0.0, 1.0);
  float g = clamp((h - 0.05) / 0.85, 0.0, 1.0);
  g = g * g * (3.0 - 2.0 * g);
  vec3 tcol = mix(uCold, uHot, g);
  vec3 col = mix(vColor, tcol, uThermal);
  float a = vAlpha * soft * mix(1.0, uThermalAlpha, uThermal);
  if (uAdditive > 0.5) {
    a *= (1.0 - vFog);
  } else {
    col = mix(col, uFogColor, vFog);
  }
  gl_FragColor = vec4(col, a);
}
`;

class ParticleSystem {
  constructor(capacity, { additive = false, windK = 1, thermalAlpha = 1 } = {}) {
    this.capacity = capacity;
    this.additive = additive;
    this.windK = windK;
    const c = capacity;
    this.pos = new Float32Array(c * 3);
    this.vel = new Float32Array(c * 3);
    this.col = new Float32Array(c * 3);
    this.size = new Float32Array(c);
    this.alpha = new Float32Array(c);
    this.heat = new Float32Array(c);
    this.size0 = new Float32Array(c);
    this.grow = new Float32Array(c);
    this.alpha0 = new Float32Array(c);
    this.heat0 = new Float32Array(c);
    this.heatDecay = new Float32Array(c);
    this.life = new Float32Array(c);
    this.maxLife = new Float32Array(c);
    this.drag = new Float32Array(c);
    this.buoy = new Float32Array(c);
    this.fadeIn = new Float32Array(c);
    this.alive = new Uint8Array(c);
    this.cursor = 0;

    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    this.aAlpha = new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage);
    this.aHeat = new THREE.BufferAttribute(this.heat, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos);
    geo.setAttribute('aColor', this.aCol);
    geo.setAttribute('aSize', this.aSize);
    geo.setAttribute('aAlpha', this.aAlpha);
    geo.setAttribute('aHeat', this.aHeat);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    this.geometry = geo;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uScale: { value: 1000 },
        uFogDensity: { value: 0.0002 },
        uFogColor: { value: new THREE.Vector3(0.7, 0.75, 0.8) },
        uThermal: { value: 0 },
        uCold: { value: new THREE.Vector3(0.07, 0.1, 0.08) },
        uHot: { value: new THREE.Vector3(0.96, 1.0, 0.94) },
        uThermalAlpha: { value: thermalAlpha },
        uAdditive: { value: additive ? 1 : 0 },
      },
      vertexShader: PARTICLE_VS,
      fragmentShader: PARTICLE_FS,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });

    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 3 : 2;
  }

  spawn(o) {
    let idx = -1;
    for (let n = 0; n < this.capacity; n++) {
      const i = (this.cursor + n) % this.capacity;
      if (!this.alive[i]) { idx = i; break; }
    }
    if (idx < 0) idx = this.cursor;
    this.cursor = (idx + 1) % this.capacity;
    const i3 = idx * 3;
    this.pos[i3] = o.x; this.pos[i3 + 1] = o.y; this.pos[i3 + 2] = o.z;
    this.vel[i3] = o.vx || 0; this.vel[i3 + 1] = o.vy || 0; this.vel[i3 + 2] = o.vz || 0;
    this.col[i3] = o.r; this.col[i3 + 1] = o.g; this.col[i3 + 2] = o.b;
    this.size0[idx] = o.size;
    this.size[idx] = o.size;
    this.grow[idx] = o.grow || 0;
    this.alpha0[idx] = o.alpha;
    this.alpha[idx] = 0;
    this.heat0[idx] = o.heat != null ? o.heat : 0.3;
    this.heat[idx] = this.heat0[idx];
    this.heatDecay[idx] = o.heatDecay || 0;
    this.maxLife[idx] = o.life;
    this.life[idx] = o.age || 0;
    this.drag[idx] = o.drag || 0;
    this.buoy[idx] = o.buoy || 0;
    this.fadeIn[idx] = o.fadeIn != null ? o.fadeIn : 0.05;
    this.alive[idx] = 1;
  }

  clear() {
    this.alive.fill(0);
    this.alpha.fill(0);
    this.size.fill(0);
    this.aAlpha.needsUpdate = true;
    this.aSize.needsUpdate = true;
  }

  update(dt, wind) {
    const wx = wind.x * this.windK, wy = wind.y * this.windK, wz = wind.z * this.windK;
    for (let i = 0; i < this.capacity; i++) {
      if (!this.alive[i]) continue;
      this.life[i] += dt;
      if (this.life[i] >= this.maxLife[i]) {
        this.alive[i] = 0;
        this.alpha[i] = 0;
        this.size[i] = 0;
        continue;
      }
      const t = this.life[i] / this.maxLife[i];
      const i3 = i * 3;
      const damp = Math.exp(-this.drag[i] * dt);
      this.vel[i3] *= damp;
      this.vel[i3 + 1] = this.vel[i3 + 1] * damp + this.buoy[i] * dt;
      this.vel[i3 + 2] *= damp;
      this.pos[i3] += (this.vel[i3] + wx) * dt;
      this.pos[i3 + 1] += (this.vel[i3 + 1] + wy) * dt;
      this.pos[i3 + 2] += (this.vel[i3 + 2] + wz) * dt;
      this.size[i] = this.size0[i] + this.grow[i] * this.life[i];
      const fi = this.fadeIn[i] > 0 ? Math.min(1, this.life[i] / this.fadeIn[i]) : 1;
      this.alpha[i] = this.alpha0[i] * fi * Math.pow(1 - t, 1.3);
      this.heat[i] = this.heat0[i] * Math.max(0, 1 - this.heatDecay[i] * t);
    }
    this.aPos.needsUpdate = true;
    this.aCol.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aAlpha.needsUpdate = true;
    this.aHeat.needsUpdate = true;
  }

  setScale(s) { this.material.uniforms.uScale.value = s; }

  setFog(rgbSRGB, density) {
    this.material.uniforms.uFogColor.value.set(rgbSRGB[0], rgbSRGB[1], rgbSRGB[2]);
    this.material.uniforms.uFogDensity.value = density;
  }

  setThermal(enabled, coldSRGB, hotSRGB, blackHot) {
    const u = this.material.uniforms;
    u.uThermal.value = enabled ? 1 : 0;
    u.uCold.value.set(coldSRGB[0], coldSRGB[1], coldSRGB[2]);
    u.uHot.value.set(hotSRGB[0], hotSRGB[1], hotSRGB[2]);
    if (this.additive) {
      const useNormal = enabled && blackHot;
      const blending = useNormal ? THREE.NormalBlending : THREE.AdditiveBlending;
      if (this.material.blending !== blending) {
        this.material.blending = blending;
        u.uAdditive.value = useNormal ? 0 : 1;
        this.material.needsUpdate = true;
      }
    }
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/* ------------------------------------------------------------------------- */
/*  主引擎                                                                    */
/* ------------------------------------------------------------------------- */

export class CM11GunneryEngine {
  /**
   * @param {HTMLElement} containerElement   WebGL 畫布掛載容器
   * @param {(state:object)=>void} onHudUpdateCallback  每幀 HUD 狀態回呼
   * @param {(info:object)=>void} onTargetHitCallback   砲彈命中目標爆炸回呼（觸發爆炸音效）
   */
  constructor(containerElement, onHudUpdateCallback, onTargetHitCallback) {
    this.container = containerElement || document.body;
    this.onHudUpdate = typeof onHudUpdateCallback === 'function' ? onHudUpdateCallback : () => {};
    this.onTargetHit = typeof onTargetHitCallback === 'function' ? onTargetHitCallback : () => {};
    this.rng = mulberry32(20261217);
    this.autoAdvance = true;
    this._disposed = false;

    // 暫存物件
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
    this._q1 = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._axisY = new THREE.Vector3(0, 1, 0);
    this._axisZ = new THREE.Vector3(0, 0, 1);
    this._raycaster = new THREE.Raycaster();
    this._drawSize = new THREE.Vector2();

    // 材質管理
    this._heatMeshes = new Set();
    this._dayMatCache = new Map();
    this._thermMatCache = new Map();
    this._thermalActive = false;
    this._appliedPolarity = 'WHITE_HOT';
    this._visualKey = '';

    // 射控 / 光學狀態
    this.opticMode = 'DAY';
    this._fcsZoom = 3;
    this.zoom = 3;
    this.thermalPolarity = 'WHITE_HOT';
    this.ammo = 'APFSDS';
    this.measuredRange = null;
    this.laserStatus = 'STANDBY';
    this.laserFlash = 0;
    this.isReady = true;
    this.reloadRemaining = 0;
    this.muzzleFlash = 0;
    this._recoil = 0;

    this.losYaw = 0;
    this.losPitch = 0;
    this.relYaw = 0;
    this.relPitch = 0;
    this.turretRel = 0;
    this._prevLosYaw = 0;
    this._prevLosPitch = 0;
    this._yawRate = 0;
    this._pitchRate = 0;
    this._losDir = new THREE.Vector3(0, 0, -1);
    this._qLos = new THREE.Quaternion();
    this._turretQuat = new THREE.Quaternion();
    this._trunnion = new THREE.Vector3();
    this._sightPos = new THREE.Vector3();
    this._gunDir = new THREE.Vector3(0, 0, -1);
    this.fcs = {
      active: false, superElev: 0, leadYaw: 0, leadPitch: 0, tof: 0,
      gunYaw: 0, gunPitch: 0,
      leadNdc: { x: 0, y: 0 }, gunAimNdc: { x: 0, y: 0 },
    };
    this._gasMarksCache = {};

    // 鍵盤
    this._keys = {};

    // 習會狀態
    this.time = 0;
    this.stageIndex = 1;
    this.targetRange = null;
    this.stagePhase = 'STANDBY';
    this.timeLeft = STAGES[1].timeLimit;
    this.phaseTimer = 0;
    this.score = 0;
    this.stageScore = 0;
    this.stageShots = 0;
    this.stageHits = 0;
    this.shotsFired = 0;
    this.hits = 0;
    this.results = [];
    this.isFinished = false;
    this.message = '';
    this.messageAge = 999;
    this.env = { night: false, smoke: false, fcsFault: false };
    this.wind = new THREE.Vector3(1.8, 0, -0.4);

    // 動態物件
    this.targets = [];
    this.projectiles = [];
    this.debris = [];
    this._shellColliders = [];
    this._laserObjects = [];
    this._staticLaserObjects = [];
    this._signBoards = [];
    this._smokeAcc = 0;
    this._targetSeq = 0;

    this._initRenderer();
    this._initScene();
    this._buildEnvironment();
    this._initParticles();
    this._initPlayer();
    this._setupStage(1, false);
    this._bindResize();
    this._applyVisuals(true);

    this._lastTime = performance.now();
    this._loop = this._loop.bind(this);
    this._rafId = requestAnimationFrame(this._loop);
  }

  /* ======================================================================= */
  /*  初始化                                                                  */
  /* ======================================================================= */

  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    const el = this.renderer.domElement;
    el.style.width = '100%';
    el.style.height = '100%';
    el.style.display = 'block';
    this.container.appendChild(el);
  }

  _initScene() {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xbfcbd8, 0.00017);
    this.scene.background = new THREE.Color(0xbfcbd8);

    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(22, w / Math.max(1, h), 1.0, 9500);
    this.camera.rotation.order = 'YXZ';
    this._currentFov = 22;

    this.hemiLight = new THREE.HemisphereLight(0xdfe9f5, 0x4b5530, 1.15);
    this.scene.add(this.hemiLight);
    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.0);
    this.sunLight.position.set(-600, 900, 400);
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
    this.flashLight = new THREE.PointLight(0xffaa55, 0, 160, 1.0);
    this.scene.add(this.flashLight);
  }

  _initPlayer() {
    this.player = {
      pos: new THREE.Vector3(0, terrainHeight(0, 0), 0),
      vel: new THREE.Vector3(),
      yaw: 0,
      speed: 0,
      accel: 0,
      yawRate: 0,
      pitch: 0,
      roll: 0,
      slopePitch: 0,
      slopeRoll: 0,
      bumpT: 0,
      quat: new THREE.Quaternion(),
    };
  }

  _initParticles() {
    this.smokeFx = new ParticleSystem(1600, { additive: false, windK: 1, thermalAlpha: 0.16 });
    this.fireFx = new ParticleSystem(700, { additive: true, windK: 0.3, thermalAlpha: 1.0 });
    this.scene.add(this.smokeFx.points);
    this.scene.add(this.fireFx.points);
    this._updateParticleScale();
  }

  _bindResize() {
    this._onResize = () => {
      const w = this.container.clientWidth || window.innerWidth;
      const h = this.container.clientHeight || window.innerHeight;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / Math.max(1, h);
      this.camera.updateProjectionMatrix();
      this._updateParticleScale();
    };
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this._onResize());
      this._resizeObserver.observe(this.container);
    }
    window.addEventListener('resize', this._onResize);
  }

  _updateParticleScale() {
    if (!this.smokeFx) return;
    this.renderer.getDrawingBufferSize(this._drawSize);
    const h = Math.max(1, this._drawSize.y);
    const s = h / (2 * Math.tan((this.camera.fov * DEG) / 2));
    this.smokeFx.setScale(s);
    this.fireFx.setScale(s);
  }

  /* ======================================================================= */
  /*  材質 / 熱像系統                                                         */
  /* ======================================================================= */

  /** 熱像調色盤（回傳 sRGB 陣列） */
  _thermalRGB(heat, polarity = this.thermalPolarity) {
    const h = clamp(heat, 0, 1);
    let g = clamp((h - 0.05) / 0.85, 0, 1);
    g = g * g * (3 - 2 * g);
    if (polarity === 'BLACK_HOT') {
      const cold = [0.62, 0.68, 0.62], hot = [0.02, 0.03, 0.02];
      return [lerp(cold[0], hot[0], g), lerp(cold[1], hot[1], g), lerp(cold[2], hot[2], g)];
    }
    const cold = [0.07, 0.1, 0.08], hot = [0.96, 1.0, 0.94];
    return [lerp(cold[0], hot[0], g), lerp(cold[1], hot[1], g), lerp(cold[2], hot[2], g)];
  }

  _dayMat(color) {
    const key = typeof color === 'number' ? color : String(color);
    let m = this._dayMatCache.get(key);
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color });
      this._dayMatCache.set(key, m);
    }
    return m;
  }

  _thermMat(heat) {
    const q = Math.round(clamp(heat, 0, 1) * 40);
    const key = `${this.thermalPolarity}_${q}`;
    let m = this._thermMatCache.get(key);
    if (!m) {
      const c = this._thermalRGB(q / 40);
      m = new THREE.MeshBasicMaterial();
      m.color.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
      this._thermMatCache.set(key, m);
    }
    return m;
  }

  _registerHeat(mesh, heat) {
    mesh.userData.heat = heat;
    mesh.userData.dayMat = mesh.material;
    this._heatMeshes.add(mesh);
    this._applyMeshMaterial(mesh);
    return mesh;
  }

  _unregisterHeat(obj) {
    obj.traverse((o) => { if (this._heatMeshes.has(o)) this._heatMeshes.delete(o); });
  }

  _setHeat(mesh, heat) {
    mesh.userData.heat = heat;
    this._applyMeshMaterial(mesh);
  }

  _setDayMaterial(mesh, mat) {
    mesh.userData.dayMat = mat;
    this._applyMeshMaterial(mesh);
  }

  _applyMeshMaterial(mesh) {
    mesh.material = this._thermalActive ? this._thermMat(mesh.userData.heat) : mesh.userData.dayMat;
  }

  _makeMesh(geometry, color, heat) {
    const mesh = new THREE.Mesh(geometry, this._dayMat(color));
    this._registerHeat(mesh, heat);
    return mesh;
  }

  /* ======================================================================= */
  /*  靶場環境建構                                                            */
  /* ======================================================================= */

  _buildEnvironment() {
    this._buildGround();
    this._buildSky();
    this._buildBerm();
    this._buildRangeSigns();
    this._buildVegetation();
    this._staticLaserObjects = [this.berm, ...this._signGroups, this.treeFoliage, this.treeTrunks, this.bushes];
  }

  _buildGround() {
    const geo = new THREE.PlaneGeometry(6400, 6400, 256, 256);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0, -1400);
    const pos = geo.attributes.position;
    const count = pos.count;
    for (let i = 0; i < count; i++) {
      pos.setY(i, terrainHeight(pos.getX(i), pos.getZ(i)));
    }
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal;
    this._groundDayColors = new Float32Array(count * 3);
    this._groundHeat = new Float32Array(count);
    const sunDir = new THREE.Vector3(-0.5, 0.75, 0.33).normalize();
    for (let i = 0; i < count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const n1 = 0.5 * Math.sin(x * 0.031 + z * 0.017) + 0.5 * Math.sin(x * 0.007 - z * 0.011);
      const dry = clamp((y - 8) / 30, 0, 1) * 0.6;
      let r = 0.30 + 0.05 * n1, g = 0.40 + 0.06 * n1, b = 0.18 + 0.02 * n1;
      r = lerp(r, 0.52, dry); g = lerp(g, 0.48, dry); b = lerp(b, 0.30, dry);
      if (Math.abs(x) < 420 && z > -2300 && z < 200) {
        const wear = 0.25 * (0.5 + 0.5 * Math.sin(x * 0.05 + z * 0.021));
        r = lerp(r, 0.44, wear); g = lerp(g, 0.41, wear); b = lerp(b, 0.27, wear);
      }
      const j = (this.rng() - 0.5) * 0.05;
      r = clamp(r + j, 0, 1); g = clamp(g + j, 0, 1); b = clamp(b + j * 0.5, 0, 1);
      this._groundDayColors[i * 3] = srgbToLinear(r);
      this._groundDayColors[i * 3 + 1] = srgbToLinear(g);
      this._groundDayColors[i * 3 + 2] = srgbToLinear(b);
      const sunFacing = Math.max(0, nrm.getX(i) * sunDir.x + nrm.getY(i) * sunDir.y + nrm.getZ(i) * sunDir.z);
      this._groundHeat[i] = 0.10 + 0.05 * (n1 + 1) * 0.5 + 0.06 * sunFacing + this.rng() * 0.03;
    }
    this._groundColorAttr = new THREE.BufferAttribute(new Float32Array(this._groundDayColors), 3);
    geo.setAttribute('color', this._groundColorAttr);
    this._groundDayMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this._groundThermMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.ground = new THREE.Mesh(geo, this._groundDayMat);
    this.scene.add(this.ground);
  }

  _applyGroundColors() {
    const arr = this._groundColorAttr.array;
    if (this._thermalActive) {
      const n = this._groundHeat.length;
      for (let i = 0; i < n; i++) {
        const c = this._thermalRGB(this._groundHeat[i]);
        arr[i * 3] = srgbToLinear(c[0]);
        arr[i * 3 + 1] = srgbToLinear(c[1]);
        arr[i * 3 + 2] = srgbToLinear(c[2]);
      }
      this.ground.material = this._groundThermMat;
    } else {
      arr.set(this._groundDayColors);
      this.ground.material = this._groundDayMat;
    }
    this._groundColorAttr.needsUpdate = true;
  }

  _buildSky() {
    const geo = new THREE.SphereGeometry(8000, 32, 16);
    const cnt = geo.attributes.position.count;
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cnt * 3), 3));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false });
    this.sky = new THREE.Mesh(geo, mat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);
  }

  _applySkyColors(horizonSRGB, zenithSRGB) {
    const geo = this.sky.geometry;
    const pos = geo.attributes.position;
    const col = geo.attributes.color;
    for (let i = 0; i < pos.count; i++) {
      const t = Math.pow(clamp(pos.getY(i) / 8000, 0, 1), 0.5);
      col.setXYZ(
        i,
        srgbToLinear(lerp(horizonSRGB[0], zenithSRGB[0], t)),
        srgbToLinear(lerp(horizonSRGB[1], zenithSRGB[1], t)),
        srgbToLinear(lerp(horizonSRGB[2], zenithSRGB[2], t)),
      );
    }
    col.needsUpdate = true;
  }

  _buildBerm() {
    const geo = new THREE.BoxGeometry(34, 1.4, 7, 8, 1, 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      if (pos.getY(i) > 0) {
        pos.setZ(i, pos.getZ(i) * 0.3);
        pos.setX(i, pos.getX(i) * 0.9);
        pos.setY(i, pos.getY(i) + Math.sin(pos.getX(i) * 0.7) * 0.08);
      }
    }
    geo.computeVertexNormals();
    this.berm = this._makeMesh(geo, 0x6e5d40, 0.2);
    this.berm.position.set(0, terrainHeight(0, -14) + 0.65, -14);
    this.scene.add(this.berm);

    // 陣地兩側沙包
    const bagGeo = new THREE.BoxGeometry(1.0, 0.45, 0.6);
    for (let side = -1; side <= 1; side += 2) {
      for (let k = 0; k < 6; k++) {
        const bag = this._makeMesh(bagGeo, 0x9b8c63, 0.22);
        const x = side * (18 + (k % 3) * 1.05);
        const z = -12 - Math.floor(k / 3) * 0.1;
        bag.position.set(x, terrainHeight(x, z) + 0.22 + Math.floor(k / 3) * 0.45, z);
        this.scene.add(bag);
      }
    }
  }

  _makeSignTexture(text) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#f2f2ea';
    g.fillRect(0, 0, 256, 128);
    g.strokeStyle = '#b01818';
    g.lineWidth = 12;
    g.strokeRect(6, 6, 244, 116);
    g.fillStyle = '#111111';
    g.font = 'bold 62px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 128, 68);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  _buildRangeSigns() {
    this._signGroups = [];
    this._signBoards = [];
    const ranges = [400, 800, 1200, 1600];
    const postGeo = new THREE.CylinderGeometry(0.12, 0.12, 3.6, 6);
    const boardGeo = new THREE.BoxGeometry(8, 4, 0.25);
    for (const r of ranges) {
      const grp = new THREE.Group();
      const x = 70, z = -r;
      grp.position.set(x, terrainHeight(x, z), z);
      for (let s = -1; s <= 1; s += 2) {
        const post = this._makeMesh(postGeo, 0x444444, 0.18);
        post.position.set(s * 3.2, 1.8, 0);
        grp.add(post);
      }
      const tex = this._makeSignTexture(`${r} m`);
      const side = this._dayMat(0xdedbd0);
      const front = new THREE.MeshLambertMaterial({ map: tex });
      const board = new THREE.Mesh(boardGeo, [side, side, side, side, front, side]);
      board.position.set(0, 4.6, 0);
      board.userData.isSign = true;
      this._registerHeat(board, 0.16);
      grp.add(board);
      this.scene.add(grp);
      grp.updateMatrixWorld(true);
      this._signGroups.push(grp);
      this._signBoards.push(board);
    }
  }

  _buildVegetation() {
    const rng = this.rng;
    // 樹林
    const treeCount = 700;
    const foliageGeo = new THREE.ConeGeometry(3, 9, 7);
    foliageGeo.translate(0, 7.5, 0);
    const trunkGeo = new THREE.CylinderGeometry(0.35, 0.45, 3.2, 5);
    trunkGeo.translate(0, 1.6, 0);
    this.treeFoliage = new THREE.InstancedMesh(foliageGeo, this._dayMat(0x2f4a24), treeCount);
    this.treeTrunks = new THREE.InstancedMesh(trunkGeo, this._dayMat(0x4a3826), treeCount);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    let placed = 0, guard = 0;
    while (placed < treeCount && guard < 20000) {
      guard++;
      const x = rng() * 5000 - 2500;
      const z = rng() * 5000 - 3800;
      if (Math.abs(x) < 360 && z > -2500 && z < 150) continue;
      if (Math.hypot(x, z) < 70) continue;
      const sc = 0.7 + rng() * 0.7;
      p.set(x, terrainHeight(x, z) - 0.3, z);
      q.setFromAxisAngle(this._axisY, rng() * Math.PI * 2);
      s.set(sc, sc * (0.85 + rng() * 0.3), sc);
      m.compose(p, q, s);
      this.treeFoliage.setMatrixAt(placed, m);
      this.treeTrunks.setMatrixAt(placed, m);
      placed++;
    }
    this.treeFoliage.count = placed;
    this.treeTrunks.count = placed;
    this.treeFoliage.instanceMatrix.needsUpdate = true;
    this.treeTrunks.instanceMatrix.needsUpdate = true;
    this.treeFoliage.computeBoundingSphere();
    this.treeTrunks.computeBoundingSphere();
    this._registerHeat(this.treeFoliage, 0.22);
    this._registerHeat(this.treeTrunks, 0.26);
    this.scene.add(this.treeFoliage);
    this.scene.add(this.treeTrunks);

    // 靶場低矮灌木
    const bushCount = 360;
    const bushGeo = new THREE.IcosahedronGeometry(1, 0);
    this.bushes = new THREE.InstancedMesh(bushGeo, this._dayMat(0x3d5a2a), bushCount);
    // 各階段在所有可切換距離下的目標縱深帶（避免灌木遮蔽目標）
    const targetBands = [];
    for (let si = 1; si < STAGES.length; si++) {
      const st = STAGES[si];
      for (const r of TARGET_RANGE_OPTIONS) {
        const f = r ? r / st.baseRange : 1;
        for (const spec of st.targets) targetBands.push(st.playerStart.z + (spec.z - st.playerStart.z) * f);
      }
    }
    const keepOut = [
      { x: 24, z: -1200 }, { x: -85, z: -1000 }, { x: -30, z: -1200 },
      { x: 0, z: 0 }, { x: 0, z: -45 }, { x: -60, z: 60 },
      { x: 70, z: -400 }, { x: 70, z: -800 }, { x: 70, z: -1200 }, { x: 70, z: -1600 },
    ];
    placed = 0; guard = 0;
    while (placed < bushCount && guard < 20000) {
      guard++;
      const x = rng() * 760 - 380;
      const z = -60 - rng() * 2240;
      if (targetBands.some((bz) => Math.abs(z - bz) < 30)) continue;
      let bad = false;
      for (const k of keepOut) { if (Math.hypot(x - k.x, z - k.z) < 45) { bad = true; break; } }
      if (bad) continue;
      const sc = 0.6 + rng() * 0.9;
      p.set(x, terrainHeight(x, z) + 0.2 * sc, z);
      q.setFromAxisAngle(this._axisY, rng() * Math.PI * 2);
      s.set(sc * 1.6, sc * 0.9, sc * 1.4);
      m.compose(p, q, s);
      this.bushes.setMatrixAt(placed, m);
      placed++;
    }
    this.bushes.count = placed;
    this.bushes.instanceMatrix.needsUpdate = true;
    this.bushes.computeBoundingSphere();
    this._registerHeat(this.bushes, 0.2);
    this.scene.add(this.bushes);
  }

  /* ======================================================================= */
  /*  目標模型                                                                */
  /* ======================================================================= */

  _buildTankModel() {
    const g = new THREE.Group();
    const hullColor = 0x56583a, darkColor = 0x2b2b25, turretColor = 0x5d5f40, engineColor = 0x4a4c33, wheelColor = 0x33332c;
    const hitMeshes = [];
    const parts = [];
    const add = (geo, color, heat, x, y, z, parent, hit = true) => {
      const mesh = this._makeMesh(geo, color, heat);
      mesh.position.set(x, y, z);
      (parent || g).add(mesh);
      if (hit) hitMeshes.push(mesh);
      parts.push(mesh);
      return mesh;
    };

    // 車體
    add(new THREE.BoxGeometry(3.2, 0.95, 6.4), hullColor, 0.55, 0, 1.05, 0);
    const glacis = add(new THREE.BoxGeometry(3.15, 0.12, 1.5), hullColor, 0.5, 0, 1.25, -3.55);
    glacis.rotation.x = -0.55;
    // 履帶 / 側裙 / 負重輪
    for (let side = -1; side <= 1; side += 2) {
      add(new THREE.BoxGeometry(0.7, 0.95, 6.9), darkColor, 0.75, side * 1.78, 0.5, 0);
      add(new THREE.BoxGeometry(0.08, 0.5, 6.6), hullColor, 0.5, side * 2.17, 1.0, 0);
      for (let i = 0; i < 6; i++) {
        const w = add(new THREE.CylinderGeometry(0.36, 0.36, 0.25, 10), wheelColor, 0.85, side * 2.1, 0.42, -2.6 + i * 1.04, null, false);
        w.rotation.z = Math.PI / 2;
      }
      const sprocket = add(new THREE.CylinderGeometry(0.32, 0.32, 0.3, 10), wheelColor, 0.9, side * 2.08, 0.7, 3.25, null, false);
      sprocket.rotation.z = Math.PI / 2;
      const idler = add(new THREE.CylinderGeometry(0.3, 0.3, 0.3, 10), wheelColor, 0.7, side * 2.08, 0.7, -3.3, null, false);
      idler.rotation.z = Math.PI / 2;
    }
    // 發熱引擎室
    const engine = add(new THREE.BoxGeometry(2.9, 0.14, 2.3), engineColor, 1.0, 0, 1.6, 2.0);
    add(new THREE.BoxGeometry(2.4, 0.55, 0.12), 0x2e2e28, 1.0, 0, 1.15, 3.26);

    // 砲塔
    const turret = new THREE.Group();
    turret.position.set(0, 1.52, -0.4);
    g.add(turret);
    add(new THREE.BoxGeometry(2.7, 0.8, 3.2), turretColor, 0.45, 0, 0.4, 0, turret);
    add(new THREE.BoxGeometry(1.0, 0.55, 0.5), turretColor, 0.42, 0, 0.4, -1.85, turret);
    add(new THREE.BoxGeometry(2.3, 0.6, 1.0), turretColor, 0.42, 0, 0.42, 2.05, turret);
    add(new THREE.CylinderGeometry(0.45, 0.5, 0.4, 10), turretColor, 0.4, 0.6, 1.0, 0.4, turret);
    const barrel = add(new THREE.CylinderGeometry(0.1, 0.12, 5.4, 10), darkColor, 0.4, 0, 0.42, -4.8, turret);
    barrel.rotation.x = Math.PI / 2;
    const evac = add(new THREE.CylinderGeometry(0.16, 0.16, 0.6, 10), darkColor, 0.4, 0, 0.42, -4.6, turret, false);
    evac.rotation.x = Math.PI / 2;

    return { group: g, turret, hitMeshes, parts, engine };
  }

  _buildBunkerModel() {
    const g = new THREE.Group();
    const hitMeshes = [];
    const parts = [];
    const add = (geo, color, heat, x, y, z, hit = true) => {
      const mesh = this._makeMesh(geo, color, heat);
      mesh.position.set(x, y, z);
      g.add(mesh);
      if (hit) hitMeshes.push(mesh);
      parts.push(mesh);
      return mesh;
    };
    add(new THREE.BoxGeometry(7, 2.0, 5), 0x8a8170, 0.3, 0, 1.0, 0);
    const roof = add(new THREE.BoxGeometry(7.8, 0.5, 5.8), 0x77705f, 0.28, 0, 2.25, 0);
    add(new THREE.BoxGeometry(4.0, 0.45, 0.1), 0x111111, 0.6, 0, 1.5, -2.53);
    const bagGeo = new THREE.BoxGeometry(0.9, 0.45, 0.6);
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 8; i++) {
        add(bagGeo, 0x9b8c63, 0.25, -3.4 + i * 0.97 + (row % 2) * 0.45, 0.23 + row * 0.45, -2.95);
      }
    }
    const logGeo = new THREE.CylinderGeometry(0.22, 0.22, 7.6, 7);
    for (let i = 0; i < 4; i++) {
      const log = add(logGeo, 0x5a4630, 0.24, 0, 2.7, -2.0 + i * 1.3, false);
      log.rotation.z = Math.PI / 2;
    }
    return { group: g, roof, hitMeshes, parts, engine: roof };
  }

  _spawnTarget(spec) {
    const isTank = spec.type === 'TANK';
    const model = isTank ? this._buildTankModel() : this._buildBunkerModel();
    const t = {
      id: ++this._targetSeq,
      type: spec.type,
      label: spec.label || (isTank ? '戰車靶' : '工事靶'),
      group: model.group,
      turret: model.turret || null,
      roof: model.roof || null,
      engine: model.engine,
      hitMeshes: model.hitMeshes,
      parts: model.parts,
      alive: true,
      hp: isTank ? 1 : 2,
      x: spec.x,
      z: spec.z,
      yaw: spec.yaw != null ? spec.yaw : 0,
      moving: !!spec.moving,
      speed: spec.speed || 0,
      dir: spec.dir || 1,
      vx: 0,
      xMin: spec.xMin != null ? spec.xMin : spec.x,
      xMax: spec.xMax != null ? spec.xMax : spec.x,
      destroyT: 0,
      burnTime: 0,
      fireAcc: 0,
      smokeAcc: 0,
      tilt: 0,
      sink: 0,
      collapse: 0,
      detached: [],
    };
    if (t.moving) {
      t.vx = t.dir * t.speed;
      t.yaw = t.dir > 0 ? -Math.PI / 2 : Math.PI / 2;
    }
    for (const m of t.hitMeshes) m.userData.target = t;
    for (const m of t.parts) m.userData.target = t;
    this.scene.add(t.group);
    this._placeTarget(t);
    this.targets.push(t);
    return t;
  }

  _placeTarget(t) {
    const y = terrainHeight(t.x, t.z);
    const fx = -Math.sin(t.yaw), fz = -Math.cos(t.yaw);
    const rx = Math.cos(t.yaw), rz = -Math.sin(t.yaw);
    const hF = terrainHeight(t.x + fx * 3, t.z + fz * 3), hB = terrainHeight(t.x - fx * 3, t.z - fz * 3);
    const hR = terrainHeight(t.x + rx * 1.7, t.z + rz * 1.7), hL = terrainHeight(t.x - rx * 1.7, t.z - rz * 1.7);
    const pitch = Math.atan2(hF - hB, 6) + t.tilt * 0.5;
    const roll = Math.atan2(hR - hL, 3.4) + t.tilt;
    t.group.position.set(t.x, y - t.sink, t.z);
    t.group.rotation.set(pitch, t.yaw, roll, 'YXZ');
    t.group.updateMatrixWorld(true);
  }

  _rebuildColliders() {
    this._shellColliders = [...this._signBoards];
    this._laserObjects = [...this._staticLaserObjects];
    for (const t of this.targets) {
      this._shellColliders.push(...t.hitMeshes);
      this._laserObjects.push(t.group);
      for (const d of t.detached) this._laserObjects.push(d);
    }
  }

  _clearTargets() {
    for (const t of this.targets) {
      this.scene.remove(t.group);
      this._disposeObject(t.group);
      for (const d of t.detached) {
        this.scene.remove(d);
        this._disposeObject(d);
      }
    }
    this.targets = [];
    this.debris = [];
    this._rebuildColliders();
  }

  _disposeObject(obj) {
    this._unregisterHeat(obj);
    obj.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }

  /* ======================================================================= */
  /*  視覺模式（白晝 / 夜間 / 熱像）                                          */
  /* ======================================================================= */

  _applyVisuals(force = false) {
    const thermal = this.opticMode === 'CVTTS';
    const night = this.env.night;
    const pol = this.thermalPolarity;
    const key = `${thermal}|${night}|${pol}`;
    if (!force && key === this._visualKey) return;
    const thermalChanged = force || thermal !== this._thermalActive || (thermal && pol !== this._appliedPolarity);
    this._visualKey = key;
    this._thermalActive = thermal;
    this._appliedPolarity = pol;

    if (thermalChanged) {
      for (const m of this._heatMeshes) this._applyMeshMaterial(m);
      this._applyGroundColors();
    }

    let fog, density, horizon, zenith;
    if (thermal) {
      fog = this._thermalRGB(night ? 0.02 : 0.04);
      density = 0.0002;
      horizon = fog;
      zenith = this._thermalRGB(0.0);
      if (pol === 'BLACK_HOT') {
        zenith = [Math.min(1, zenith[0] + 0.08), Math.min(1, zenith[1] + 0.08), Math.min(1, zenith[2] + 0.08)];
      } else {
        zenith = [zenith[0] * 0.6, zenith[1] * 0.6, zenith[2] * 0.6];
      }
      this.hemiLight.intensity = 1.0;
      this.sunLight.intensity = 0.0;
    } else if (night) {
      fog = [0.03, 0.04, 0.06];
      density = 0.0003;
      horizon = [0.05, 0.06, 0.09];
      zenith = [0.01, 0.015, 0.03];
      this.hemiLight.color.set(0x6a7a9a);
      this.hemiLight.groundColor.set(0x101410);
      this.hemiLight.intensity = 0.14;
      this.sunLight.color.set(0x8fa4cc);
      this.sunLight.intensity = 0.16;
    } else {
      fog = [0.74, 0.8, 0.86];
      density = 0.00017;
      horizon = [0.76, 0.82, 0.88];
      zenith = [0.3, 0.5, 0.8];
      this.hemiLight.color.set(0xdfe9f5);
      this.hemiLight.groundColor.set(0x4b5530);
      this.hemiLight.intensity = 1.15;
      this.sunLight.color.set(0xfff1d6);
      this.sunLight.intensity = 2.0;
    }
    this.scene.fog.color.setRGB(fog[0], fog[1], fog[2], THREE.SRGBColorSpace);
    this.scene.fog.density = density;
    this.scene.background.setRGB(fog[0], fog[1], fog[2], THREE.SRGBColorSpace);
    this._applySkyColors(horizon, zenith);

    const cold = this._thermalRGB(0);
    const hot = this._thermalRGB(1);
    const blackHot = pol === 'BLACK_HOT';
    for (const fx of [this.smokeFx, this.fireFx]) {
      fx.setFog(fog, density);
      fx.setThermal(thermal, cold, hot, blackHot);
    }
  }

  /* ======================================================================= */
  /*  主迴圈                                                                  */
  /* ======================================================================= */

  _loop(now) {
    if (this._disposed) return;
    this._rafId = requestAnimationFrame(this._loop);
    let dt = (now - this._lastTime) / 1000;
    this._lastTime = now;
    if (!(dt > 0)) dt = 0.0001;
    dt = Math.min(dt, 0.05);
    this._update(dt);
    this.renderer.render(this.scene, this.camera);
    try {
      this.onHudUpdate(this._buildState());
    } catch (e) {
      console.error('[CM11] onHudUpdateCallback error:', e);
    }
  }

  _update(dt) {
    this.time += dt;
    this.messageAge += dt;
    this.laserFlash = Math.max(0, this.laserFlash - dt * 4);
    this.muzzleFlash = Math.max(0, this.muzzleFlash - dt * 5);

    this._applyKeyboardTurret(dt);
    this._updatePlayer(dt);
    this._updateSight(dt);
    this._computeGunSolution();
    this._updateReload(dt);
    this._updateTargets(dt);
    this._updateProjectiles(dt);
    this._updateDebris(dt);
    this._updateEffects(dt);
    this._updateStage(dt);

    this.sky.position.copy(this.camera.position);
  }

  /* ======================================================================= */
  /*  輸入                                                                    */
  /* ======================================================================= */

  _key(...names) {
    const k = this._keys;
    if (!k) return false;
    if (k instanceof Set) return names.some((n) => k.has(n));
    if (k instanceof Map) return names.some((n) => !!k.get(n));
    if (Array.isArray(k)) return names.some((n) => k.includes(n));
    return names.some((n) => !!k[n]);
  }

  _applyKeyboardTurret(dt) {
    const right = (this._key('ArrowRight', 'turretRight') ? 1 : 0) - (this._key('ArrowLeft', 'turretLeft') ? 1 : 0);
    const up = (this._key('ArrowUp', 'turretUp') ? 1 : 0) - (this._key('ArrowDown', 'turretDown') ? 1 : 0);
    if (!right && !up) return;
    const fine = this._key('Shift', 'ShiftLeft', 'ShiftRight', 'precision');
    const rate = (fine ? 0.12 : 0.6) * (this.camera.fov / 22);
    this.rotateTurret(right * rate * dt, up * rate * 0.5 * dt);
  }

  /* ======================================================================= */
  /*  車體動態                                                                */
  /* ======================================================================= */

  _updatePlayer(dt) {
    const p = this.player;
    const fwd = (this._key('w', 'W', 'KeyW', 'forward') ? 1 : 0) - (this._key('s', 'S', 'KeyS', 'backward', 'back') ? 1 : 0);
    const steer = (this._key('a', 'A', 'KeyA', 'left') ? 1 : 0) - (this._key('d', 'D', 'KeyD', 'right') ? 1 : 0);
    const brake = this._key('x', 'X', 'KeyX', 'brake');

    let target = fwd > 0 ? HULL_MAX_FWD : fwd < 0 ? -HULL_MAX_REV : 0;
    let accel;
    if (brake) { target = 0; accel = 8; }
    else if (fwd === 0) accel = 1.6;
    else if (Math.sign(target) !== Math.sign(p.speed) && Math.abs(p.speed) > 0.3) accel = 6;
    else accel = 2.6;
    const prev = p.speed;
    const step = accel * dt;
    p.speed += clamp(target - p.speed, -step, step);
    p.accel = (p.speed - prev) / Math.max(dt, 1e-4);

    const turnRate = lerp(0.55, 0.32, Math.min(1, Math.abs(p.speed) / HULL_MAX_FWD));
    p.yawRate = lerp(p.yawRate, steer * turnRate, 1 - Math.exp(-dt * 4));
    p.yaw = wrapAngle(p.yaw + p.yawRate * dt);

    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    let nx = p.pos.x + fx * p.speed * dt;
    let nz = p.pos.z + fz * p.speed * dt;
    const cx = clamp(nx, PLAYER_BOUNDS.xMin, PLAYER_BOUNDS.xMax);
    const cz = clamp(nz, Math.max(PLAYER_BOUNDS.zMin, this._playerZMin != null ? this._playerZMin : -Infinity), PLAYER_BOUNDS.zMax);
    if (cx !== nx || cz !== nz) p.speed *= 0.5;
    p.pos.x = cx;
    p.pos.z = cz;
    p.pos.y = terrainHeight(p.pos.x, p.pos.z);
    p.vel.set(fx * p.speed, 0, fz * p.speed);

    const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    const hF = terrainHeight(p.pos.x + fx * 3, p.pos.z + fz * 3);
    const hB = terrainHeight(p.pos.x - fx * 3, p.pos.z - fz * 3);
    const hR = terrainHeight(p.pos.x + rx * 1.7, p.pos.z + rz * 1.7);
    const hL = terrainHeight(p.pos.x - rx * 1.7, p.pos.z - rz * 1.7);
    const k = 1 - Math.exp(-dt * 6);
    p.slopePitch = lerp(p.slopePitch, Math.atan2(hF - hB, 6), k);
    p.slopeRoll = lerp(p.slopeRoll, Math.atan2(hR - hL, 3.4), k);

    // 懸吊顛簸（隨車速增強）
    p.bumpT += dt * (0.4 + Math.abs(p.speed) * 0.35);
    const s = Math.min(1, Math.abs(p.speed) / HULL_MAX_FWD);
    const t = p.bumpT;
    const bumpPitch = s * (0.011 * Math.sin(t * 2.3) + 0.007 * Math.sin(t * 5.1 + 1.3) + 0.004 * Math.sin(t * 11.7 + 0.4));
    const bumpRoll = s * (0.008 * Math.sin(t * 1.9 + 0.8) + 0.005 * Math.sin(t * 4.4 + 2.1) + 0.003 * Math.sin(t * 9.3));
    const idle = 0.0003 * Math.sin(this.time * 61) + 0.0002 * Math.sin(this.time * 97);
    const squat = -clamp(p.accel, -8, 8) * 0.0025;
    p.pitch = p.slopePitch + bumpPitch + squat + idle;
    p.roll = p.slopeRoll + bumpRoll + idle * 0.5;
    p.quat.setFromEuler(this._euler.set(p.pitch, p.yaw, p.roll, 'YXZ'));
  }

  /* ======================================================================= */
  /*  瞄準線 / 穩定儀 / 攝影機                                                */
  /* ======================================================================= */

  _updateSight(dt) {
    const p = this.player;
    const stab = OPTIC_DATA[this.opticMode].stabilized;

    this.turretRel = stab ? wrapAngle(this.losYaw - p.yaw) : this.relYaw;
    this._turretQuat.copy(p.quat).multiply(this._q1.setFromAxisAngle(this._axisY, this.turretRel));
    this._trunnion.set(0, 2.2, -0.2).applyQuaternion(p.quat).add(p.pos);
    this._sightPos.set(0.8, 0.45, -0.6).applyQuaternion(this._turretQuat).add(this._trunnion);

    if (stab) {
      // 雙軸穩定儀：瞄準線鎖定於世界座標，完全抵消車身俯仰 / 側傾 / 迴轉
      this._qLos.setFromEuler(this._euler.set(this.losPitch, this.losYaw, 0, 'YXZ'));
    } else {
      // GAS：與砲塔 / 車體剛性連結，車身顛簸直接傳遞至視野
      this._qLos.copy(p.quat).multiply(this._q1.setFromEuler(this._euler.set(this.relPitch, this.relYaw, 0, 'YXZ')));
    }
    this._losDir.set(0, 0, -1).applyQuaternion(this._qLos);
    if (!stab) {
      this.losYaw = Math.atan2(-this._losDir.x, -this._losDir.z);
      this.losPitch = Math.asin(clamp(this._losDir.y, -1, 1));
    }

    // 追瞄角速度（供動態前置量）
    if (dt > 0) {
      const yr = wrapAngle(this.losYaw - this._prevLosYaw) / dt;
      const pr = (this.losPitch - this._prevLosPitch) / dt;
      const kf = 1 - Math.exp(-dt / 0.3);
      // 限制原始角速度（濾除快速迴轉 / 跳瞄造成的假性前置量）
      this._yawRate += (clamp(yr, -0.08, 0.08) - this._yawRate) * kf;
      this._pitchRate += (clamp(pr, -0.02, 0.02) - this._pitchRate) * kf;
    }
    this._prevLosYaw = this.losYaw;
    this._prevLosPitch = this.losPitch;

    // 後座力震動
    this._recoil *= Math.exp(-dt * 4.5);
    const amp = stab ? 0.0025 : 0.009;
    const sp = this._recoil * amp * (Math.sin(this.time * 38) + 0.8);
    const sy = this._recoil * amp * 0.5 * Math.sin(this.time * 29 + 1);
    this._q2.setFromEuler(this._euler.set(sp, sy, 0, 'YXZ'));

    this.camera.position.copy(this._sightPos);
    this.camera.quaternion.copy(this._qLos).multiply(this._q2);

    const fov = OPTIC_DATA[this.opticMode].fov[this.zoom] || 22;
    if (fov !== this._currentFov) {
      this._currentFov = fov;
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
      this._updateParticleScale();
    }
    this.camera.updateMatrixWorld(true);
  }

  _fcsAvailable() {
    return OPTIC_DATA[this.opticMode].fcs && !this.env.fcsFault;
  }

  _dirFromAngles(yaw, pitch, out) {
    const cp = Math.cos(pitch);
    return out.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
  }

  _projectNdc(dir, out) {
    this._v3.copy(this._sightPos).addScaledVector(dir, 500).project(this.camera);
    out.x = this._v3.x;
    out.y = this._v3.y;
    return out;
  }

  /** 射控電腦：彈道表高補償 + 動態前置量 */
  _computeGunSolution() {
    const f = this.fcs;
    const v0 = AMMO_DATA[this.ammo].v0;
    f.active = this._fcsAvailable() && this.measuredRange != null;
    if (f.active) {
      const R = this.measuredRange;
      const aim = this._v1.copy(this._sightPos).addScaledVector(this._losDir, R);
      const dx = aim.x - this._trunnion.x;
      const dy = aim.y - this._trunnion.y;
      const dz = aim.z - this._trunnion.z;
      const horiz = Math.hypot(dx, dz);
      let theta = solveLaunchAngle(v0, horiz, dy);
      if (theta == null) theta = Math.PI / 4;
      const yawToAim = Math.atan2(-dx, -dz);
      const tof = horiz / (v0 * Math.cos(theta));
      f.tof = tof;
      f.leadYaw = clamp(this._yawRate * tof, -0.035, 0.035);
      f.leadPitch = clamp(this._pitchRate * tof, -0.01, 0.01);
      f.gunYaw = yawToAim + f.leadYaw;
      f.gunPitch = clamp(theta + f.leadPitch, GUN_DEPRESS_MAX - 0.05, GUN_ELEV_MAX + 0.05);
      f.superElev = theta - Math.atan2(dy, horiz);
    } else {
      // 1000m 歸零軸線交會（消除瞄準鏡與砲耳視差，無重力彈道補償）
      const aim = this._v1.copy(this._sightPos).addScaledVector(this._losDir, 1000);
      const dx = aim.x - this._trunnion.x;
      const dy = aim.y - this._trunnion.y;
      const dz = aim.z - this._trunnion.z;
      f.tof = 0;
      f.leadYaw = 0;
      f.leadPitch = 0;
      f.superElev = 0;
      f.gunYaw = Math.atan2(-dx, -dz);
      f.gunPitch = Math.atan2(dy, Math.hypot(dx, dz));
    }
    this._dirFromAngles(f.gunYaw, f.gunPitch, this._gunDir);
    this._projectNdc(this._gunDir, f.gunAimNdc);
    this._dirFromAngles(this.losYaw + f.leadYaw, this.losPitch + f.leadPitch, this._v2);
    this._projectNdc(this._v2, f.leadNdc);
  }

  /** GAS 分劃刻度：各距離所需抬高量（密位） */
  _gasRangeMarks() {
    const key = this.ammo;
    if (!this._gasMarksCache[key]) {
      const v0 = AMMO_DATA[key].v0;
      const marks = [];
      for (let r = 400; r <= 2400; r += 200) {
        const th = solveLaunchAngle(v0, r, 0) || 0;
        marks.push({ range: r, mils: +(th * MILS_PER_RAD).toFixed(2), major: r % 400 === 0 });
      }
      this._gasMarksCache[key] = marks;
    }
    return this._gasMarksCache[key];
  }

  /* ======================================================================= */
  /*  裝填                                                                    */
  /* ======================================================================= */

  _updateReload(dt) {
    if (this.isReady) return;
    this.reloadRemaining -= dt;
    if (this.reloadRemaining <= 0) {
      this.reloadRemaining = 0;
      this.isReady = true;
      this._setMessage(`裝填完畢：${AMMO_DATA[this.ammo].label} — READY`);
    }
  }

  /* ======================================================================= */
  /*  目標更新 / 損毀動畫                                                     */
  /* ======================================================================= */

  _updateTargets(dt) {
    for (const t of this.targets) {
      if (t.alive && t.moving) {
        const desired = t.dir * t.speed;
        const step = 2.0 * dt;
        t.vx += clamp(desired - t.vx, -step, step);
        t.x += t.vx * dt;
        if (t.x >= t.xMax && t.dir > 0) t.dir = -1;
        else if (t.x <= t.xMin && t.dir < 0) t.dir = 1;
      } else if (!t.alive) {
        t.vx *= Math.exp(-dt * 3);
        t.x += t.vx * dt;
      }
      if (!t.alive) {
        t.destroyT += dt;
        if (t.type === 'TANK') {
          const k = smoothstep(0, 1.5, t.destroyT);
          t.tilt = 0.07 * k;
          t.sink = 0.25 * k;
        } else {
          const k = smoothstep(0, 1.2, t.destroyT);
          t.collapse = k;
          t.group.scale.y = 1 - 0.55 * k;
          if (t.roof) {
            t.roof.rotation.z = 0.22 * k;
            t.roof.rotation.x = -0.12 * k;
          }
        }
      }
      this._placeTarget(t);
    }
  }

  _destroyTarget(t) {
    t.alive = false;
    t.destroyT = 0;
    t.burnTime = t.type === 'TANK' ? 30 : 12;
    if (t.type === 'TANK') {
      // 殉爆：砲塔噴飛
      if (t.turret && t.turret.parent === t.group) {
        this.scene.attach(t.turret);
        t.detached.push(t.turret);
        this.debris.push({
          obj: t.turret,
          vel: new THREE.Vector3((this.rng() - 0.5) * 6, 11 + this.rng() * 6, (this.rng() - 0.5) * 6),
          ang: new THREE.Vector3((this.rng() - 0.5) * 4, (this.rng() - 0.5) * 5, (this.rng() - 0.5) * 4),
          resting: false,
        });
      }
      const burnt = this._dayMat(0x1d1b18);
      for (const m of t.parts) {
        this._setDayMaterial(m, burnt);
        this._setHeat(m, Math.min(1, m.userData.heat + 0.35));
      }
      this._setHeat(t.engine, 1.0);
    } else {
      const rubble = this._dayMat(0x4a443b);
      for (const m of t.parts) {
        this._setDayMaterial(m, rubble);
        this._setHeat(m, Math.min(1, m.userData.heat + 0.3));
      }
    }
    this._rebuildColliders();
  }

  _updateDebris(dt) {
    for (const d of this.debris) {
      if (d.resting) continue;
      d.vel.y -= G * dt;
      d.obj.position.addScaledVector(d.vel, dt);
      d.obj.rotation.x += d.ang.x * dt;
      d.obj.rotation.y += d.ang.y * dt;
      d.obj.rotation.z += d.ang.z * dt;
      const gy = terrainHeight(d.obj.position.x, d.obj.position.z) + 0.4;
      if (d.obj.position.y <= gy && d.vel.y < 0) {
        d.obj.position.y = gy;
        if (Math.abs(d.vel.y) > 4) {
          d.vel.y *= -0.25;
          d.vel.x *= 0.4;
          d.vel.z *= 0.4;
          d.ang.multiplyScalar(0.3);
          this._spawnDust(d.obj.position, 6, 4);
        } else {
          d.resting = true;
          d.obj.rotation.x = clamp(d.obj.rotation.x % (Math.PI * 2), -0.5, 0.5);
          d.obj.rotation.z = clamp(d.obj.rotation.z % (Math.PI * 2), -0.5, 0.5);
        }
      }
      d.obj.updateMatrixWorld(true);
    }
  }

  /* ======================================================================= */
  /*  砲彈飛行 / 命中判定                                                     */
  /* ======================================================================= */

  _gauss() {
    let u = 0, v = 0;
    while (u === 0) u = this.rng();
    while (v === 0) v = this.rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  _spawnProjectile() {
    const v0 = AMMO_DATA[this.ammo].v0;
    const dir = this._gunDir.clone();
    const disp = 0.00015; // 0.15 密位散布
    dir.x += this._gauss() * disp;
    dir.y += this._gauss() * disp;
    dir.z += this._gauss() * disp;
    dir.normalize();
    const pos = this._trunnion.clone().addScaledVector(dir, 5.6);
    const vel = dir.clone().multiplyScalar(v0).add(this.player.vel);

    if (!this._tracerGeo) {
      this._tracerGeo = new THREE.SphereGeometry(1, 8, 6);
      this._tracerMat = new THREE.MeshBasicMaterial({ color: 0xffb060, fog: false });
    }
    const mesh = new THREE.Mesh(this._tracerGeo, this._tracerMat);
    mesh.position.copy(pos);
    this._registerHeat(mesh, 1.0);
    this.scene.add(mesh);

    this.projectiles.push({
      pos,
      vel,
      ammo: this.ammo,
      age: 0,
      mesh,
      firedSpeed: Math.abs(this.player.speed),
      stageIndex: this.stageIndex,
      origin: this.player.pos.clone(),
    });
  }

  _removeProjectile(i) {
    const s = this.projectiles[i];
    this.scene.remove(s.mesh);
    this._heatMeshes.delete(s.mesh);
    this.projectiles.splice(i, 1);
  }

  _segmentImpact(a, b) {
    const seg = this._v1.subVectors(b, a);
    const len = seg.length();
    if (len < 1e-6) return null;
    const dir = this._v2.copy(seg).divideScalar(len);
    this._raycaster.set(a, dir);
    this._raycaster.near = 0;
    this._raycaster.far = len;
    let best = null;
    if (this._shellColliders.length) {
      const hits = this._raycaster.intersectObjects(this._shellColliders, false);
      if (hits.length) best = { point: hits[0].point.clone(), object: hits[0].object, dist: hits[0].distance };
    }
    if (b.y <= terrainHeight(b.x, b.z)) {
      let lo = 0, hi = 1;
      const tmp = this._v3;
      for (let it = 0; it < 12; it++) {
        const mid = (lo + hi) * 0.5;
        tmp.copy(a).addScaledVector(seg, mid);
        if (tmp.y <= terrainHeight(tmp.x, tmp.z)) hi = mid; else lo = mid;
      }
      const d = hi * len;
      if (!best || d < best.dist) {
        const pt = a.clone().addScaledVector(seg, hi);
        pt.y = terrainHeight(pt.x, pt.z);
        best = { point: pt, object: null, dist: d };
      }
    }
    return best;
  }

  _updateProjectiles(dt) {
    const next = new THREE.Vector3();
    const camPos = this.camera.position;
    this.renderer.getDrawingBufferSize(this._drawSize);
    const pxH = Math.max(1, this._drawSize.y);
    const tanHalf = Math.tan((this.camera.fov * DEG) / 2);
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const s = this.projectiles[i];
      s.age += dt;
      const speed = s.vel.length();
      const n = Math.max(1, Math.ceil((speed * dt) / 20));
      const h = dt / n;
      let impact = null;
      for (let k = 0; k < n && !impact; k++) {
        next.copy(s.pos).addScaledVector(s.vel, h);
        next.y -= 0.5 * G * h * h;
        impact = this._segmentImpact(s.pos, next);
        if (!impact) {
          s.pos.copy(next);
          s.vel.y -= G * h;
        }
      }
      if (impact) {
        this._onShellImpact(s, impact);
        this._removeProjectile(i);
        continue;
      }
      if (s.age > 7 || s.pos.y < -200) {
        this._removeProjectile(i);
        continue;
      }
      // 曳光：維持固定螢幕像素尺寸並沿速度拉長
      const d = s.pos.distanceTo(camPos);
      const worldPerPx = (2 * d * tanHalf) / pxH;
      const r = Math.max(0.08, worldPerPx * 3.0);
      s.mesh.position.copy(s.pos);
      s.mesh.quaternion.setFromUnitVectors(this._axisZ, this._v1.copy(s.vel).normalize());
      s.mesh.scale.set(r, r, Math.max(r, Math.min(r * 4, 12)));
    }
  }

  _onShellImpact(shell, imp) {
    const target = imp.object && imp.object.userData ? imp.object.userData.target : null;
    if (target) {
      this._spawnExplosion(imp.point, shell.ammo, true);
      const res = this._damageTarget(target, shell);
      const range = Math.round(Math.hypot(imp.point.x - shell.origin.x, imp.point.z - shell.origin.z));
      try {
        this.onTargetHit({
          targetId: target.id,
          targetType: target.type,
          targetLabel: target.label,
          ammo: shell.ammo,
          destroyed: res.destroyed,
          points: res.points,
          range,
        });
      } catch (e) {
        console.error('[CM11] onTargetHitCallback error:', e);
      }
    } else if (imp.object) {
      this._spawnExplosion(imp.point, shell.ammo, false);
      this._setMessage('彈著：命中距離標示牌（未命中目標）');
    } else {
      this._spawnGroundImpact(imp.point, shell.ammo);
      this._reportMiss(imp.point, shell);
    }
  }

  _reportMiss(point, shell) {
    let best = null, bestD = Infinity;
    for (const t of this.targets) {
      if (!t.alive) continue;
      const d = Math.hypot(point.x - t.x, point.z - t.z);
      if (d < bestD) { bestD = d; best = t; }
    }
    if (!best) { this._setMessage('彈著：未命中'); return; }
    const ox = shell.origin.x, oz = shell.origin.z;
    const tx = best.x - ox, tz = best.z - oz;
    const tl = Math.hypot(tx, tz) || 1;
    const ux = tx / tl, uz = tz / tl;
    const px = point.x - best.x, pz = point.z - best.z;
    const along = px * ux + pz * uz;
    const lateral = px * (-uz) + pz * ux; // 右側為正
    const parts = [];
    if (Math.abs(along) > 3) parts.push(`${along < 0 ? '近彈' : '遠彈'} ${Math.abs(along).toFixed(0)}m`);
    if (Math.abs(lateral) > 1.5) parts.push(`偏${lateral < 0 ? '左' : '右'} ${Math.abs(lateral).toFixed(0)}m`);
    this._setMessage(`未命中 — ${parts.length ? parts.join(' / ') : '擦邊'}（${best.label}）`);
  }

  _damageTarget(t, shell) {
    const res = { destroyed: false, points: 0 };
    if (!t.alive) {
      this._setMessage(`命中 ${t.label} 殘骸`);
      return res;
    }
    this.hits++;
    if (shell.stageIndex === this.stageIndex) this.stageHits++;
    let destroyed = false, correct = false;
    if (t.type === 'TANK') {
      destroyed = true;
      correct = shell.ammo === 'APFSDS';
    } else if (shell.ammo === 'HEAT') {
      destroyed = true;
      correct = true;
    } else {
      t.hp -= 1;
      destroyed = t.hp <= 0;
      correct = false;
    }
    if (!destroyed) {
      this._setMessage(`命中 ${t.label}：APFSDS 貫穿工事未摧毀 — 建議改用 HEAT`);
      return res;
    }
    const stage = STAGES[this.stageIndex];
    let pts = correct ? 100 : 60;
    pts += Math.round(30 * clamp(this.timeLeft / stage.timeLimit, 0, 1));
    const notes = [];
    if (!correct) notes.push('彈種選擇不當');
    if (stage.requireMoving && shell.firedSpeed < STAGE2_MIN_SPEED) {
      pts = Math.round(pts * 0.5);
      notes.push('擊發時車速未達 4 m/s ×0.5');
    }
    if (this.stagePhase !== 'RUNNING' || shell.stageIndex !== this.stageIndex) {
      pts = 0;
      notes.push('非測考時間');
    }
    this.score += pts;
    this.stageScore += pts;
    res.destroyed = true;
    res.points = pts;
    this._destroyTarget(t);
    this._setMessage(`命中！擊毀 ${t.label}  +${pts}${notes.length ? '（' + notes.join('、') + '）' : ''}`);
    if (this.stagePhase === 'RUNNING' && this.targets.every((x) => !x.alive)) this._endStage(true);
    return res;
  }

  /* ======================================================================= */
  /*  特效                                                                    */
  /* ======================================================================= */

  _shade() { return this.env.night ? 0.28 : 1.0; }

  _spawnExplosion(point, ammo, onTarget) {
    const rng = this.rng;
    const big = onTarget ? 1.0 : 0.6;
    const heatScale = ammo === 'HEAT' ? 1.25 : 1.0;
    const sh = this._shade();
    for (let i = 0; i < Math.round(34 * big * heatScale); i++) {
      const a = rng() * Math.PI * 2, e = rng() * Math.PI * 0.5;
      const sp = (6 + rng() * 16) * heatScale;
      this.fireFx.spawn({
        x: point.x, y: point.y + 0.5, z: point.z,
        vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp + 3, vz: Math.sin(a) * Math.cos(e) * sp,
        r: 1.0, g: 0.6 + rng() * 0.3, b: 0.2 + rng() * 0.15,
        size: (2.5 + rng() * 5) * big * heatScale, grow: 3, alpha: 1.0,
        life: 0.5 + rng() * 0.7, heat: 1.0, heatDecay: 0.3, drag: 3.5, buoy: 2, fadeIn: 0.02,
      });
    }
    // 火花
    for (let i = 0; i < Math.round(24 * big); i++) {
      const a = rng() * Math.PI * 2, e = rng() * Math.PI * 0.45;
      const sp = 25 + rng() * 35;
      this.fireFx.spawn({
        x: point.x, y: point.y + 0.6, z: point.z,
        vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp, vz: Math.sin(a) * Math.cos(e) * sp,
        r: 1.0, g: 0.85, b: 0.5, size: 0.5 + rng() * 0.5, grow: 0, alpha: 1.0,
        life: 0.6 + rng() * 0.8, heat: 1.0, drag: 1.2, buoy: -9.8, fadeIn: 0,
      });
    }
    // 黑煙
    for (let i = 0; i < Math.round(40 * big); i++) {
      const a = rng() * Math.PI * 2;
      const sp = 2 + rng() * 6;
      const c = (0.07 + rng() * 0.08) * sh;
      this.smokeFx.spawn({
        x: point.x + (rng() - 0.5) * 3, y: point.y + 1 + rng() * 2, z: point.z + (rng() - 0.5) * 3,
        vx: Math.cos(a) * sp, vy: 2 + rng() * 5, vz: Math.sin(a) * sp,
        r: c, g: c, b: c, size: 4 + rng() * 4, grow: 2.2, alpha: 0.85,
        life: 4 + rng() * 5, heat: 0.75, heatDecay: 0.8, drag: 0.8, buoy: 1.2, fadeIn: 0.25,
      });
    }
    this.flashLight.position.set(point.x, point.y + 4, point.z);
    this.flashLight.intensity = 900 * big;
  }

  _spawnGroundImpact(point, ammo) {
    const rng = this.rng;
    const sh = this._shade();
    const heat = ammo === 'HEAT';
    if (heat) {
      for (let i = 0; i < 14; i++) {
        const a = rng() * Math.PI * 2;
        const sp = 5 + rng() * 10;
        this.fireFx.spawn({
          x: point.x, y: point.y + 0.4, z: point.z,
          vx: Math.cos(a) * sp, vy: 3 + rng() * 8, vz: Math.sin(a) * sp,
          r: 1.0, g: 0.65, b: 0.25, size: 2 + rng() * 3, grow: 2, alpha: 1.0,
          life: 0.35 + rng() * 0.4, heat: 1.0, heatDecay: 0.4, drag: 4, buoy: 1, fadeIn: 0.02,
        });
      }
      this.flashLight.position.set(point.x, point.y + 3, point.z);
      this.flashLight.intensity = 400;
    }
    this._spawnDust(point, heat ? 22 : 16, heat ? 9 : 6);
    // 噴起的土塊
    for (let i = 0; i < 18; i++) {
      const a = rng() * Math.PI * 2;
      const sp = 4 + rng() * 8;
      const c = (0.3 + rng() * 0.1) * sh;
      this.smokeFx.spawn({
        x: point.x, y: point.y + 0.3, z: point.z,
        vx: Math.cos(a) * sp * 0.4, vy: 8 + rng() * 10, vz: Math.sin(a) * sp * 0.4,
        r: c, g: c * 0.85, b: c * 0.65, size: 0.6 + rng() * 0.6, grow: 0.2, alpha: 0.95,
        life: 1.2 + rng() * 0.6, heat: 0.3, drag: 0.4, buoy: -9.8, fadeIn: 0,
      });
    }
  }

  _spawnDust(point, count, spread) {
    const rng = this.rng;
    const sh = this._shade();
    for (let i = 0; i < count; i++) {
      const a = rng() * Math.PI * 2;
      const sp = rng() * spread;
      const c = 0.55 * sh;
      this.smokeFx.spawn({
        x: point.x + (rng() - 0.5) * 2, y: point.y + 0.5 + rng(), z: point.z + (rng() - 0.5) * 2,
        vx: Math.cos(a) * sp, vy: 1.5 + rng() * spread * 0.6, vz: Math.sin(a) * sp,
        r: c, g: c * 0.86, b: c * 0.64, size: 2.5 + rng() * 3, grow: 2.5, alpha: 0.7,
        life: 2.5 + rng() * 2.5, heat: 0.3, heatDecay: 0.5, drag: 1.5, buoy: 0.3, fadeIn: 0.1,
      });
    }
  }

  _spawnMuzzleEffects() {
    const rng = this.rng;
    const muzzle = this._v1.copy(this._trunnion).addScaledVector(this._gunDir, 5.8);
    const d = this._gunDir;
    for (let i = 0; i < 10; i++) {
      const sp = 20 + rng() * 40;
      this.fireFx.spawn({
        x: muzzle.x, y: muzzle.y, z: muzzle.z,
        vx: d.x * sp + (rng() - 0.5) * 8, vy: d.y * sp + (rng() - 0.5) * 8, vz: d.z * sp + (rng() - 0.5) * 8,
        r: 1.0, g: 0.75, b: 0.35, size: 1.5 + rng() * 2, grow: 6, alpha: 0.9,
        life: 0.08 + rng() * 0.08, heat: 1.0, drag: 6, fadeIn: 0,
      });
    }
    const sh = this._shade();
    for (let i = 0; i < 8; i++) {
      const c = 0.6 * sh;
      const off = 6 + rng() * 14;
      this.smokeFx.spawn({
        x: muzzle.x + d.x * off + (rng() - 0.5) * 3, y: muzzle.y - 1.2 + rng(), z: muzzle.z + d.z * off + (rng() - 0.5) * 3,
        vx: (rng() - 0.5) * 3, vy: 0.5 + rng(), vz: (rng() - 0.5) * 3,
        r: c, g: c * 0.92, b: c * 0.8, size: 2 + rng() * 2.5, grow: 2.5, alpha: 0.22,
        life: 1.2 + rng() * 1.0, heat: 0.4, heatDecay: 0.8, drag: 1.0, buoy: 0.2, fadeIn: 0.05,
      });
    }
  }

  _spawnBattlefieldSmoke(count, prefill) {
    const rng = this.rng;
    const sh = this._shade();
    const r = this._effectiveRange();
    const halfW = Math.max(140, 320 * (r / 1600));
    for (let i = 0; i < count; i++) {
      const x = (rng() * 2 - 1) * halfW;
      const z = -r * (0.76 + rng() * 0.14);
      const life = 18 + rng() * 8;
      const c = (0.6 + rng() * 0.08) * sh;
      this.smokeFx.spawn({
        x, y: terrainHeight(x, z) + 2 + rng() * 6, z,
        vx: (rng() - 0.5) * 1.0, vy: 0.2 + rng() * 0.4, vz: (rng() - 0.5) * 1.0,
        r: c, g: c * 1.02, b: c * 1.04,
        size: 25 + rng() * 22, grow: 1.4, alpha: 0.6,
        life, age: prefill ? rng() * life * 0.7 : 0,
        heat: 0.24, heatDecay: 0.2, drag: 0.05, buoy: 0, fadeIn: 2.0,
      });
    }
  }

  _updateEffects(dt) {
    // 燃燒中的殘骸
    for (const t of this.targets) {
      if (t.alive || t.burnTime <= 0) continue;
      t.burnTime -= dt;
      const intensity = clamp(t.burnTime / 10, 0.25, 1);
      t.fireAcc += dt * 22 * intensity;
      t.smokeAcc += dt * 9 * intensity;
      const src = t.engine.getWorldPosition(this._v1);
      const rng = this.rng;
      const sh = this._shade();
      while (t.fireAcc >= 1) {
        t.fireAcc -= 1;
        this.fireFx.spawn({
          x: src.x + (rng() - 0.5) * 2.4, y: src.y + 0.3, z: src.z + (rng() - 0.5) * 2.4,
          vx: (rng() - 0.5) * 1.5, vy: 2.5 + rng() * 3, vz: (rng() - 0.5) * 1.5,
          r: 1.0, g: 0.5 + rng() * 0.3, b: 0.15, size: 1.2 + rng() * 1.6, grow: 0.8, alpha: 0.9,
          life: 0.5 + rng() * 0.6, heat: 1.0, heatDecay: 0.3, drag: 1.0, buoy: 2.5, fadeIn: 0.05,
        });
      }
      while (t.smokeAcc >= 1) {
        t.smokeAcc -= 1;
        const c = (0.06 + rng() * 0.06) * sh;
        this.smokeFx.spawn({
          x: src.x + (rng() - 0.5) * 2, y: src.y + 1.5, z: src.z + (rng() - 0.5) * 2,
          vx: (rng() - 0.5) * 1.0, vy: 3 + rng() * 2.5, vz: (rng() - 0.5) * 1.0,
          r: c, g: c, b: c, size: 2.5 + rng() * 2, grow: 2.0, alpha: 0.75,
          life: 7 + rng() * 5, heat: 0.65, heatDecay: 0.85, drag: 0.3, buoy: 0.6, fadeIn: 0.3,
        });
      }
    }

    // Stage 3 戰場煙幕
    if (this.env.smoke) {
      this._smokeAcc += dt * 6;
      while (this._smokeAcc >= 1) {
        this._smokeAcc -= 1;
        this._spawnBattlefieldSmoke(1, false);
      }
    }

    this.flashLight.intensity *= Math.exp(-dt * 8);
    if (this.flashLight.intensity < 0.5) this.flashLight.intensity = 0;

    this.smokeFx.update(dt, this.wind);
    this.fireFx.update(dt, this.wind);
  }

  /* ======================================================================= */
  /*  習會狀態機                                                              */
  /* ======================================================================= */

  _setMessage(text) {
    this.message = text;
    this.messageAge = 0;
  }

  _setupStage(index, run) {
    const idx = clamp(Math.round(Number(index) || 1), 1, 4);
    const st = STAGES[idx];
    this.stageIndex = idx;

    // 清理場景動態物件
    for (let i = this.projectiles.length - 1; i >= 0; i--) this._removeProjectile(i);
    this._clearTargets();
    this.smokeFx.clear();
    this.fireFx.clear();
    this.flashLight.intensity = 0;

    // 環境
    this.env.night = st.night;
    this.env.smoke = st.smoke;
    this.env.fcsFault = st.fcsFault;
    this._smokeAcc = 0;

    // 車體重置
    const p = this.player;
    p.pos.set(st.playerStart.x, terrainHeight(st.playerStart.x, st.playerStart.z), st.playerStart.z);
    p.yaw = st.playerStart.yaw;
    p.speed = 0;
    p.accel = 0;
    p.yawRate = 0;
    p.slopePitch = 0;
    p.slopeRoll = 0;
    p.vel.set(0, 0, 0);
    p.quat.setFromEuler(this._euler.set(0, p.yaw, 0, 'YXZ'));

    // 光學 / 射控重置
    this.opticMode = st.optic;
    this._fcsZoom = 3;
    this.zoom = st.optic === 'GAS' ? 8 : 3;
    this.losYaw = p.yaw;
    this.losPitch = 0;
    this.relYaw = 0;
    this.relPitch = 0;
    this._prevLosYaw = this.losYaw;
    this._prevLosPitch = this.losPitch;
    this._yawRate = 0;
    this._pitchRate = 0;
    this.measuredRange = null;
    this.laserStatus = st.fcsFault ? 'FAULT' : 'STANDBY';
    this.isReady = true;
    this.reloadRemaining = 0;
    this._recoil = 0;

    // 目標（依所選目標距離，以射擊陣地為中心等比縮放位置與橫向運動範圍）
    const f = this._rangeFactor(st);
    const ps = st.playerStart;
    let nearestZ = -Infinity;
    for (const spec of st.targets) {
      const s = { ...spec };
      s.x = ps.x + (spec.x - ps.x) * f;
      s.z = ps.z + (spec.z - ps.z) * f;
      if (spec.moving) {
        const half = Math.max(60, ((spec.xMax - spec.xMin) * f) / 2);
        const mid = ps.x + ((spec.xMin + spec.xMax) / 2 - ps.x) * f;
        s.xMin = mid - half;
        s.xMax = mid + half;
        s.x = clamp(ps.x + (spec.x - ps.x) * f, s.xMin, s.xMax);
      }
      nearestZ = Math.max(nearestZ, s.z);
      this._spawnTarget(s);
    }
    // 行進間不得越過目標前 250m（維持雷射最小測距）
    this._playerZMin = nearestZ + 250;
    this._rebuildColliders();
    if (st.smoke) this._spawnBattlefieldSmoke(170, true);

    // 計分 / 計時
    this.timeLeft = st.timeLimit;
    this.stageScore = 0;
    this.stageShots = 0;
    this.stageHits = 0;
    this.phaseTimer = 0;
    this.isFinished = false;
    this.stagePhase = run ? 'RUNNING' : 'STANDBY';

    this._applyVisuals(true);
    const title = this._stageTitle();
    this._setMessage(run ? `${title} — 開始！` : `${title} — 待命（擊發或開始指令即計時）`);
  }

  _rangeFactor(st = STAGES[this.stageIndex]) {
    return this.targetRange ? this.targetRange / st.baseRange : 1;
  }

  /** 當前階段主目標距離（m） */
  _effectiveRange(st = STAGES[this.stageIndex]) {
    return this.targetRange || st.baseRange;
  }

  _stageTitle(st = STAGES[this.stageIndex]) {
    return this.targetRange ? st.title.replace(/\d+m$/, `${this.targetRange}m`) : st.title;
  }

  _stageBaseHint(st = STAGES[this.stageIndex]) {
    return st.fcsFault ? st.baseHint.replace(/\d+m/, `${this._effectiveRange(st)}m`) : st.baseHint;
  }

  _endStage(cleared) {
    if (this.stagePhase !== 'RUNNING') return;
    const st = STAGES[this.stageIndex];
    this.stagePhase = cleared ? 'CLEARED' : 'TIMEOUT';
    this.phaseTimer = 4;
    this.results[this.stageIndex - 1] = {
      stageIndex: this.stageIndex,
      title: this._stageTitle(st),
      range: this._effectiveRange(st),
      score: this.stageScore,
      cleared,
      shots: this.stageShots,
      hits: this.stageHits,
      timeUsed: +(st.timeLimit - Math.max(0, this.timeLeft)).toFixed(1),
    };
    this._setMessage(cleared ? `目標全數摧毀！本階段得分 ${this.stageScore}` : `時間到！本階段得分 ${this.stageScore}`);
  }

  _updateStage(dt) {
    if (this.stagePhase === 'RUNNING') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this._endStage(false);
      }
    } else if (this.stagePhase === 'CLEARED' || this.stagePhase === 'TIMEOUT') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        if (this.stageIndex >= 4) {
          this.stagePhase = 'FINISHED';
          this.isFinished = true;
          this._setMessage(`第六/七習會測考結束 — 總分 ${this.score}`);
        } else if (this.autoAdvance) {
          this._setupStage(this.stageIndex + 1, true);
        }
      }
    }
  }

  _stageHint() {
    const st = STAGES[this.stageIndex];
    switch (this.stagePhase) {
      case 'STANDBY': return `待命中：${this._stageBaseHint(st)}（擊發或開始指令即開始計時）`;
      case 'CLEARED': return this.stageIndex < 4 ? '目標全數摧毀！即將進入下一階段…' : '目標全數摧毀！即將結算成績…';
      case 'TIMEOUT': return this.stageIndex < 4 ? '時間到！即將進入下一階段…' : '時間到！即將結算成績…';
      case 'FINISHED': return `測考結束，總分 ${this.score}。可呼叫 resetCourse() 重新測考。`;
      default: break;
    }
    if (st.fcsFault && this.opticMode === 'GAS') {
      return `FCS 故障：無雷射、無自動彈道。以 GAS 分劃 ${this.ammo === 'HEAT' ? 'HEAT' : 'APFSDS'} ${this._effectiveRange(st)}m 刻度壓住目標後擊發。`;
    }
    if (st.requireMoving && Math.abs(this.player.speed) < STAGE2_MIN_SPEED) {
      return `⚠ 車速不足（${(Math.abs(this.player.speed) * 3.6).toFixed(1)} km/h）：按 W 加速至 > 14.4 km/h 進行行進間射擊`;
    }
    if (!this.isReady) return `裝填中（${this.reloadRemaining.toFixed(1)}s）：持續追瞄目標，必要時重新雷射測距。`;
    if (this._fcsAvailable() && this.measuredRange == null) return '準星壓住目標 → 按 F 雷射測距，FCS 自動解算表尺與前置量。';
    if (this.opticMode === 'GAS') return 'GAS 無射控補償：依分劃刻度手動抬高仰角瞄準。';
    return this._stageBaseHint(st);
  }

  /* ======================================================================= */
  /*  HUD 狀態                                                                */
  /* ======================================================================= */

  _buildState() {
    const p = this.player;
    const st = STAGES[this.stageIndex];
    const fwdX = -Math.sin(p.yaw), fwdZ = -Math.cos(p.yaw);
    const rgtX = Math.cos(p.yaw), rgtZ = -Math.sin(p.yaw);
    const radar = this.targets.map((t) => {
      const dx = t.x - p.pos.x, dz = t.z - p.pos.z;
      const relX = dx * rgtX + dz * rgtZ;
      const relZ = dx * fwdX + dz * fwdZ;
      let abs = Math.atan2(dx, -dz) / DEG;
      if (abs < 0) abs += 360;
      return {
        id: t.id,
        type: t.type,
        label: t.label,
        alive: t.alive,
        moving: t.alive && t.moving,
        distance: Math.round(Math.hypot(dx, dz)),
        bearingDeg: +(Math.atan2(relX, relZ) / DEG).toFixed(1), // 相對車首，順時針為正
        absBearingDeg: +abs.toFixed(1),                         // 相對 -Z（北），順時針
        relX: +relX.toFixed(1),                                  // 車體座標：右為正 (m)
        relZ: +relZ.toFixed(1),                                  // 車體座標：前為正 (m)
      };
    });
    let heading = (-p.yaw / DEG) % 360;
    if (heading < 0) heading += 360;
    let turretAz = (-this.losYaw / DEG) % 360;
    if (turretAz < 0) turretAz += 360;
    const f = this.fcs;
    return {
      opticMode: this.opticMode,
      opticLabel: OPTIC_DATA[this.opticMode].label,
      zoom: this.zoom,
      fovDeg: this.camera.fov,
      aspect: this.camera.aspect,
      thermalPolarity: this.thermalPolarity,
      ammo: this.ammo,
      ammoLabel: AMMO_DATA[this.ammo].label,
      muzzleVelocity: AMMO_DATA[this.ammo].v0,
      measuredRange: this.measuredRange,
      laserStatus: this.laserStatus,
      laserFlash: this.laserFlash,
      isReady: this.isReady,
      gunStatus: this.isReady ? 'READY' : 'LOAD',
      reloadRemaining: +Math.max(0, this.reloadRemaining).toFixed(1),
      reloadTime: RELOAD_TIME,
      muzzleFlash: this.muzzleFlash,
      speedKmh: +(Math.abs(p.speed) * 3.6).toFixed(1),
      speedMs: +p.speed.toFixed(2),
      hullHeadingDeg: +heading.toFixed(1),
      turretRelDeg: +(-this.turretRel / DEG).toFixed(1),       // 相對車首，順時針為正 (-180 ~ 180)
      turretAzimuthDeg: +turretAz.toFixed(1),
      losElevationMils: +(this.losPitch * MILS_PER_RAD).toFixed(1),
      gunElevationMils: +(f.gunPitch * MILS_PER_RAD).toFixed(1),
      hullPitchDeg: +(p.pitch / DEG).toFixed(2),
      hullRollDeg: +(p.roll / DEG).toFixed(2),
      stabilized: OPTIC_DATA[this.opticMode].stabilized,
      fcsAvailable: this._fcsAvailable(),
      fcsActive: f.active,
      fcsFault: this.env.fcsFault,
      superElevationMils: +(f.superElev * MILS_PER_RAD).toFixed(2),
      leadMils: { yaw: +(-f.leadYaw * MILS_PER_RAD).toFixed(2), pitch: +(f.leadPitch * MILS_PER_RAD).toFixed(2) },
      leadNdc: { x: f.leadNdc.x, y: f.leadNdc.y },
      gunAimNdc: { x: f.gunAimNdc.x, y: f.gunAimNdc.y },
      timeOfFlight: +f.tof.toFixed(2),
      trackingRateMils: { yaw: +(-this._yawRate * MILS_PER_RAD).toFixed(2), pitch: +(this._pitchRate * MILS_PER_RAD).toFixed(2) },
      gasRangeMarks: this._gasRangeMarks(),
      stageIndex: this.stageIndex,
      stageTitle: this._stageTitle(st),
      targetRange: this.targetRange,                            // null = 標準距離
      targetRangeOptions: TARGET_RANGE_OPTIONS.slice(),
      effectiveRange: this._effectiveRange(st),
      stageHint: this._stageHint(),
      stagePhase: this.stagePhase,
      timeLeft: +Math.max(0, this.timeLeft).toFixed(1),
      timeLimit: st.timeLimit,
      score: this.score,
      stageScore: this.stageScore,
      isFinished: this.isFinished,
      results: this.results.filter(Boolean).map((r) => ({ ...r })),
      isNight: this.env.night,
      smokeActive: this.env.smoke,
      shotsFired: this.shotsFired,
      hits: this.hits,
      targetsRemaining: this.targets.filter((t) => t.alive).length,
      targetRadarList: radar,
      message: this.message,
      messageAge: +this.messageAge.toFixed(2),
    };
  }

  /* ======================================================================= */
  /*  公開控制方法                                                            */
  /* ======================================================================= */

  /** 設定鍵盤狀態（保留參考，外部可持續修改同一物件） */
  setInput(keyState) {
    this._keys = keyState || {};
  }

  /** 砲塔 / 瞄準線旋轉（弧度）：deltaYaw > 0 向右、deltaPitch > 0 向上 */
  rotateTurret(deltaYaw, deltaPitch) {
    const dy = Number(deltaYaw) || 0;
    const dp = Number(deltaPitch) || 0;
    if (OPTIC_DATA[this.opticMode].stabilized) {
      this.losYaw = wrapAngle(this.losYaw - dy);
      this.losPitch = clamp(this.losPitch + dp, GUN_DEPRESS_MAX, GUN_ELEV_MAX);
    } else {
      this.relYaw = wrapAngle(this.relYaw - dy);
      this.relPitch = clamp(this.relPitch + dp, GUN_DEPRESS_MAX, GUN_ELEV_MAX);
    }
  }

  /** 切換光學通道：'DAY' | 'CVTTS' | 'GAS' */
  setOpticMode(mode) {
    let m = String(mode || '').toUpperCase();
    if (m === 'THERMAL' || m === 'TIS') m = 'CVTTS';
    if (!OPTIC_DATA[m]) return false;
    if (this.env.fcsFault && m !== 'GAS') {
      this._setMessage('FCS 故障：白晝鏡 / 熱像儀主瞄準系統失效，僅能使用 GAS 管狀鏡');
      return false;
    }
    if (m === this.opticMode) return true;
    const prevStab = OPTIC_DATA[this.opticMode].stabilized;
    const nextStab = OPTIC_DATA[m].stabilized;
    if (prevStab && !nextStab) {
      // 世界座標瞄準線 → 車體相對角
      const d = this._v1.copy(this._losDir).applyQuaternion(this._q1.copy(this.player.quat).invert());
      this.relYaw = Math.atan2(-d.x, -d.z);
      this.relPitch = clamp(Math.asin(clamp(d.y, -1, 1)), GUN_DEPRESS_MAX, GUN_ELEV_MAX);
    } else if (!prevStab && nextStab) {
      this.losYaw = Math.atan2(-this._losDir.x, -this._losDir.z);
      this.losPitch = clamp(Math.asin(clamp(this._losDir.y, -1, 1)), GUN_DEPRESS_MAX, GUN_ELEV_MAX);
    }
    this.opticMode = m;
    this.zoom = m === 'GAS' ? 8 : this._fcsZoom;
    if (m === 'GAS') this.laserStatus = 'DISABLED';
    else if (this.laserStatus === 'DISABLED') this.laserStatus = 'STANDBY';
    this._applyVisuals();
    this._setMessage(`光學通道：${OPTIC_DATA[m].label}`);
    return true;
  }

  /** V 鍵循環切換光學通道 */
  cycleOpticMode() {
    const i = OPTIC_CYCLE.indexOf(this.opticMode);
    for (let n = 1; n <= OPTIC_CYCLE.length; n++) {
      const next = OPTIC_CYCLE[(i + n) % OPTIC_CYCLE.length];
      if (this.env.fcsFault && next !== 'GAS') continue;
      return this.setOpticMode(next) ? next : this.opticMode;
    }
    return this.opticMode;
  }

  /** 3x ↔ 10x 倍率切換；GAS 固定 8x 回傳 false，其餘回傳新倍率 */
  toggleZoom() {
    if (this.opticMode === 'GAS') return false;
    this._fcsZoom = this._fcsZoom === 3 ? 10 : 3;
    this.zoom = this._fcsZoom;
    return this.zoom;
  }

  /** 熱像極性切換：WHITE_HOT ↔ BLACK_HOT */
  toggleThermalPolarity() {
    this.thermalPolarity = this.thermalPolarity === 'WHITE_HOT' ? 'BLACK_HOT' : 'WHITE_HOT';
    this._applyVisuals();
    this._setMessage(`熱像極性：${this.thermalPolarity === 'WHITE_HOT' ? '白熱 (WHITE-HOT)' : '黑熱 (BLACK-HOT)'}`);
    return this.thermalPolarity;
  }

  /** 選擇彈種：'APFSDS' | 'HEAT'（膛內已上膛不同彈種時需重新裝填 6.5 秒） */
  setAmmo(ammoType) {
    let a = String(ammoType || '').toUpperCase();
    if (a === 'HEAT-T') a = 'HEAT';
    if (a === 'APFSDS-T') a = 'APFSDS';
    if (!AMMO_DATA[a]) return false;
    if (a === this.ammo) return true;
    this.ammo = a;
    if (this.isReady) {
      this.isReady = false;
      this.reloadRemaining = RELOAD_TIME;
      this._setMessage(`換彈：退彈並裝填 ${AMMO_DATA[a].label}（${RELOAD_TIME}s）`);
    } else {
      this._setMessage(`裝填手改裝 ${AMMO_DATA[a].label}`);
    }
    return true;
  }

  /** Nd:YAG 雷射測距：成功回傳 true；GAS / FCS 故障 / 無回波回傳 false */
  fireLaser() {
    if (this.isFinished) return false;
    if (this.stagePhase === 'STANDBY') this._beginStandbyStage();
    if (!this._fcsAvailable()) {
      this.laserStatus = this.env.fcsFault ? 'FAULT' : 'DISABLED';
      this._setMessage(this.env.fcsFault ? '雷射測距儀故障（FCS FAULT）' : 'GAS 管狀鏡無雷射測距功能');
      return false;
    }
    this.laserFlash = 1;
    const d = this._raycastRange(this._sightPos, this._losDir, LASER_MAX_RANGE + 500);
    if (d == null || d > LASER_MAX_RANGE) {
      this.measuredRange = null;
      this.laserStatus = 'NO_RETURN';
      this._setMessage('雷射無回波（超出 4000m 或對空）');
      return false;
    }
    if (d < LASER_MIN_RANGE) {
      this.measuredRange = null;
      this.laserStatus = 'MIN_RANGE';
      this._setMessage(`雷射回波過近（< ${LASER_MIN_RANGE}m）`);
      return false;
    }
    this.measuredRange = Math.round(d + (this.rng() * 2 - 1) * LASER_ERROR);
    this.laserStatus = 'OK';
    this._setMessage(`雷射測距：${this.measuredRange} m — FCS 解算完成`);
    return true;
  }

  _raycastRange(origin, dir, maxDist) {
    let best = null;
    this._raycaster.set(origin, dir);
    this._raycaster.near = 0.5;
    this._raycaster.far = maxDist;
    const hits = this._raycaster.intersectObjects(this._laserObjects, true);
    for (const h of hits) {
      if (h.object.visible) { best = h.distance; break; }
    }
    // 地形步進 + 二分搜尋
    const limit = best != null ? best : maxDist;
    const p = this._v3;
    let prev = 0;
    for (let s = 3; s <= limit; s += 3) {
      p.copy(origin).addScaledVector(dir, s);
      if (p.y <= terrainHeight(p.x, p.z)) {
        let lo = prev, hi = s;
        for (let it = 0; it < 14; it++) {
          const mid = (lo + hi) * 0.5;
          p.copy(origin).addScaledVector(dir, mid);
          if (p.y <= terrainHeight(p.x, p.z)) hi = mid; else lo = mid;
        }
        if (best == null || hi < best) best = hi;
        break;
      }
      prev = s;
    }
    return best;
  }

  /** 主砲擊發：成功回傳 true；裝填中回傳 false */
  fireMainGun() {
    if (this.isFinished) return false;
    if (this.stagePhase === 'STANDBY') this._beginStandbyStage();
    if (!this.isReady) {
      this._setMessage(`裝填中（剩餘 ${this.reloadRemaining.toFixed(1)}s）`);
      return false;
    }
    this._computeGunSolution();
    this._spawnProjectile();
    this._spawnMuzzleEffects();
    this.isReady = false;
    this.reloadRemaining = RELOAD_TIME;
    this.shotsFired++;
    if (this.stagePhase === 'RUNNING') this.stageShots++;
    this._recoil = 1;
    this.muzzleFlash = 1;
    const st = STAGES[this.stageIndex];
    if (st.requireMoving && this.stagePhase === 'RUNNING' && Math.abs(this.player.speed) < STAGE2_MIN_SPEED) {
      this._setMessage(`擊發！${AMMO_DATA[this.ammo].label} — ⚠ 車速未達 4 m/s（行進間射擊扣分）`);
    } else {
      this._setMessage(`擊發！${AMMO_DATA[this.ammo].label}${this.fcs.active ? `（FCS 表尺 ${this.measuredRange}m）` : '（無射控補償）'}`);
    }
    return true;
  }

  _beginStandbyStage() {
    this.stagePhase = 'RUNNING';
    this._setMessage(`${this._stageTitle()} — 開始計時！`);
  }

  /**
   * 切換目標射擊距離：1200 | 800 | 400 | null (null/0/'STD' 恢復各階段標準距離)
   * 會立即依新距離重新配置當前階段目標與測距狀態
   */
  setTargetRange(rangeMeters) {
    let next = null;
    if (rangeMeters != null && rangeMeters !== '' && rangeMeters !== 0 &&
        String(rangeMeters).toUpperCase() !== 'STD' &&
        String(rangeMeters).toUpperCase() !== 'AUTO' &&
        String(rangeMeters).toUpperCase() !== 'DEFAULT') {
      const n = Math.round(Number(rangeMeters));
      if (![1200, 800, 400].includes(n)) return false;
      next = n;
    }
    this.targetRange = next;
    const run = this.stagePhase === 'RUNNING';
    this._setupStage(this.stageIndex, run);
    const label = next ? `${next}m` : `標準 (${this._effectiveRange()}m)`;
    this._setMessage(`目標距離切換：${label}`);
    return true;
  }

  /** 循環切換目標距離：標準 → 1200m → 800m → 400m */
  cycleTargetRange() {
    const idx = TARGET_RANGE_OPTIONS.indexOf(this.targetRange);
    const next = TARGET_RANGE_OPTIONS[(idx + 1) % TARGET_RANGE_OPTIONS.length];
    this.setTargetRange(next);
    return this.targetRange;
  }

  /** 開始指定階段（1~4） */
  startStage(index) {
    this._setupStage(index, true);
    return this.stageIndex;
  }

  /** 重新開始整套測考 */
  resetCourse() {
    this.score = 0;
    this.shotsFired = 0;
    this.hits = 0;
    this.results = [];
    this.isFinished = false;
    this._setupStage(1, true);
  }

  /** 取得當前狀態快照 */
  getState() {
    return this._buildState();
  }

  /** 釋放資源 */
  dispose() {
    this._disposed = true;
    cancelAnimationFrame(this._rafId);
    window.removeEventListener('resize', this._onResize);
    if (this._resizeObserver) this._resizeObserver.disconnect();
    for (let i = this.projectiles.length - 1; i >= 0; i--) this._removeProjectile(i);
    this._clearTargets();
    this.smokeFx.dispose();
    this.fireFx.dispose();
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) { if (m.map) m.map.dispose(); m.dispose(); }
      }
    });
    for (const m of this._dayMatCache.values()) m.dispose();
    for (const m of this._thermMatCache.values()) m.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode) this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
  }
}

export { AMMO_DATA, OPTIC_DATA, STAGES, TARGET_RANGE_OPTIONS, terrainHeight };
export default CM11GunneryEngine;
