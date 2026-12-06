"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export type StageStatus =
  | "idle"
  | "countin"
  | "playing"
  | "paused"
  | "demo"
  | "completed";

export type NoteTriggerState = "pending" | "hit" | "auto";

export interface StarlightNoteSpec {
  index: number;
  beatTime: number;
  timeMs: number;
  midi: number;
  harmony?: readonly number[];
  hasHarmony: boolean;
  primaryLabel: string;
  secondaryLabel: string;
  normalizedX: number;
}

export interface StarlightBurstEvent {
  noteIndex: number | null;
  hasHarmony: boolean;
  kind: "hit" | "auto" | "tap";
}

interface Starlight3DStageProps {
  notes: readonly StarlightNoteSpec[];
  totalBeats: number;
  countinBeats: number;
  statusRef: React.MutableRefObject<StageStatus>;
  currentBeatRef: React.MutableRefObject<number>;
  noteStatesRef: React.MutableRefObject<NoteTriggerState[]>;
  nextPendingIndexRef: React.MutableRefObject<number>;
  burstQueueRef: React.MutableRefObject<StarlightBurstEvent[]>;
  onStageTap: () => void;
}

interface FlightWaypoint {
  beat: number;
  dx: number;
  y: number;
  z: number;
}

interface FireworkParticle {
  active: boolean;
  age: number;
  life: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  drag: number;
  gravity: number;
  r: number;
  g: number;
  b: number;
  glitter: boolean;
  glitterPhase: number;
}

interface PooledFireworkLight {
  light: THREE.PointLight;
  age: number;
  duration: number;
  peakIntensity: number;
  active: boolean;
}

interface MistSpriteEntry {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  baseOpacity: number;
  baseX: number;
  driftAmp: number;
  driftSpeed: number;
  phase: number;
}

interface FireflyBankEntry {
  geometry: THREE.BufferGeometry;
  baseY: Float32Array;
  phases: Float32Array;
}

interface AtmospherePalette {
  zenith: THREE.Color;
  midSky: THREE.Color;
  horizon: THREE.Color;
  fog: THREE.Color;
  moonTint: THREE.Color;
  auroraA: THREE.Color;
  auroraB: THREE.Color;
  hemiSky: THREE.Color;
}

const SEGMENT_LENGTH = 300;
const TERRAIN_WIDTH = 240;
const TERRAIN_SEG_X = 64;
const TERRAIN_SEG_Z = 56;
const ROAD_Y = 0;
const ROAD_WIDTH = 28;
const UNITS_PER_BEAT = 16;
const FOG_DENSITY = 0.0034;

// 安全飞行走廊：音符星辰与探索光团横向偏移严格约束在古道上方 |dx| <= 5.5，过弯全程零穿模
const SAFE_NOTE_MAX_DX = 5.5;
const SAFE_NOTE_MIN_Y = 6.6;
const SAFE_NOTE_MAX_Y = 16.2;
const SAFE_CORRIDOR_MAX_DX = 5.5;
const SAFE_CORRIDOR_MIN_Y = 4.5;
const SAFE_CORRIDOR_MAX_Y = 21.5;

const AMBIENT_STAR_COUNT = 260;
const TRAIL_POINTS = 48;
const FIREWORK_LIGHT_POOL_SIZE = 3;
const MAX_FIREWORK_PARTICLES = 420;

const NATURE_PACK_PATHS = {
  bushes: "/models/Ultimate Stylized Nature Pack-glb/Bushes.glb",
  grass: "/models/Ultimate Stylized Nature Pack-glb/Grass.glb",
  flowers: "/models/Ultimate Stylized Nature Pack-glb/Flowers.glb",
  rocks: "/models/Ultimate Stylized Nature Pack-glb/Rocks.glb",
  pines: "/models/Ultimate Stylized Nature Pack-glb/Pine Trees.glb",
  trees: "/models/Ultimate Stylized Nature Pack-glb/Trees.glb",
  maples: "/models/Ultimate Stylized Nature Pack-glb/Maple Trees.glb",
} as const;

const LANDMARK_PATHS = {
  castleGate: "/models/Ultimate Fantasy RTS-glb/Castle Gate.glb",
  stoneWall: "/models/Ultimate Fantasy RTS-glb/Stone Wall.glb",
  stoneWallTowers: "/models/Ultimate Fantasy RTS-glb/Stone Wall Towers.glb",
  woodenTemple: "/models/Ultimate Fantasy RTS-glb/Wodden Temple.glb",
  towerHouse: "/models/Ultimate Fantasy RTS-glb/Tower House.glb",
  windmill: "/models/Ultimate Fantasy RTS-glb/Windmill-jpHoi9xDLG.glb",
  house: "/models/Ultimate Fantasy RTS-glb/House-oJJIRwv6Bo.glb",
  castle: "/models/Ultimate Fantasy RTS-glb/Castle-y15yE6kWLY.glb",
  mountains: "/models/Ultimate Fantasy RTS-glb/Mountains.glb",
  mountain: "/models/Ultimate Fantasy RTS-glb/Mountain.glb",
} as const;

const FIREWORK_PALETTES = [
  {
    lightHex: 0xffd788,
    colors: [
      [1.0, 0.95, 0.82],
      [0.98, 0.82, 0.5],
      [0.95, 0.68, 0.4],
      [1.0, 0.9, 0.7],
    ],
  },
  {
    lightHex: 0x76eadc,
    colors: [
      [0.88, 1.0, 0.98],
      [0.46, 0.94, 0.88],
      [0.54, 0.84, 0.98],
      [0.96, 0.92, 0.76],
    ],
  },
  {
    lightHex: 0xff9f86,
    colors: [
      [1.0, 0.92, 0.86],
      [0.98, 0.64, 0.52],
      [0.96, 0.78, 0.56],
      [1.0, 0.86, 0.64],
    ],
  },
] as const;

/** 4 阶段旅途氛围：深靛月夜 -> 极光青蓝雾谷 -> 暮紫星海 -> 纯净破晓微金 */
function createAtmosphereKeyframes(): AtmospherePalette[] {
  return [
    {
      zenith: new THREE.Color("#09132e"),
      midSky: new THREE.Color("#152754"),
      horizon: new THREE.Color("#2d4a86"),
      fog: new THREE.Color("#16274e"),
      moonTint: new THREE.Color("#e6f0ff"),
      auroraA: new THREE.Color("#7aa6f6"),
      auroraB: new THREE.Color("#9488e2"),
      hemiSky: new THREE.Color("#88b2f4"),
    },
    {
      zenith: new THREE.Color("#071b32"),
      midSky: new THREE.Color("#123b5a"),
      horizon: new THREE.Color("#246a84"),
      fog: new THREE.Color("#143854"),
      moonTint: new THREE.Color("#d6faf2"),
      auroraA: new THREE.Color("#54e2cf"),
      auroraB: new THREE.Color("#66b8f2"),
      hemiSky: new THREE.Color("#78d6d8"),
    },
    {
      zenith: new THREE.Color("#0f1238"),
      midSky: new THREE.Color("#22225e"),
      horizon: new THREE.Color("#483e88"),
      fog: new THREE.Color("#1f2050"),
      moonTint: new THREE.Color("#ede4ff"),
      auroraA: new THREE.Color("#ae8ef2"),
      auroraB: new THREE.Color("#76a0f4"),
      hemiSky: new THREE.Color("#a49ef0"),
    },
    {
      zenith: new THREE.Color("#0c183c"),
      midSky: new THREE.Color("#1e3468"),
      horizon: new THREE.Color("#6e7ca2"),
      fog: new THREE.Color("#1e2e56"),
      moonTint: new THREE.Color("#ffefd0"),
      auroraA: new THREE.Color("#f0ca90"),
      auroraB: new THREE.Color("#86a8e8"),
      hemiSky: new THREE.Color("#c4c8e8"),
    },
  ];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createSoftGlowTexture(size = 64): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const h = size * 0.5;
    const g = ctx.createRadialGradient(h, h, 0, h, h, h);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.24, "rgba(255,250,240,0.78)");
    g.addColorStop(0.55, "rgba(255,236,204,0.24)");
    g.addColorStop(0.84, "rgba(210,226,255,0.05)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createSharpSparkTexture(size = 64): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const h = size * 0.5;
    const g = ctx.createRadialGradient(h, h, 0, h, h, h);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.16, "rgba(255,252,242,0.92)");
    g.addColorStop(0.36, "rgba(255,234,196,0.26)");
    g.addColorStop(0.68, "rgba(255,220,170,0.03)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createSoftRingTexture(size = 128): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const h = size * 0.5;
    const g = ctx.createRadialGradient(h, h, h * 0.42, h, h, h);
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(0.36, "rgba(255,242,204,0.12)");
    g.addColorStop(0.56, "rgba(255,246,214,0.9)");
    g.addColorStop(0.72, "rgba(248,216,152,0.3)");
    g.addColorStop(1, "rgba(248,216,152,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createMoonTexture(size = 512): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const h = size * 0.5;
    const r = size * 0.34;
    ctx.clearRect(0, 0, size, size);

    const scatter = ctx.createRadialGradient(h, h, r * 0.85, h, h, h);
    scatter.addColorStop(0, "rgba(226,236,252,0.55)");
    scatter.addColorStop(0.32, "rgba(186,208,242,0.24)");
    scatter.addColorStop(0.68, "rgba(148,178,226,0.07)");
    scatter.addColorStop(1, "rgba(148,178,226,0)");
    ctx.fillStyle = scatter;
    ctx.fillRect(0, 0, size, size);

    ctx.save();
    ctx.beginPath();
    ctx.arc(h, h, r, 0, Math.PI * 2);
    ctx.clip();

    const baseGrad = ctx.createRadialGradient(
      h - r * 0.22,
      h - r * 0.24,
      r * 0.08,
      h,
      h,
      r * 1.06
    );
    baseGrad.addColorStop(0, "rgba(246,244,236,0.96)");
    baseGrad.addColorStop(0.55, "rgba(226,231,240,0.94)");
    baseGrad.addColorStop(0.84, "rgba(186,198,222,0.9)");
    baseGrad.addColorStop(1, "rgba(144,160,194,0.82)");
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, size, size);

    for (const m of [
      { x: -0.26, y: -0.18, rx: 0.36, ry: 0.28, rot: -0.3, a: 0.21 },
      { x: -0.04, y: -0.24, rx: 0.26, ry: 0.22, rot: 0.2, a: 0.17 },
      { x: 0.24, y: -0.06, rx: 0.3, ry: 0.24, rot: 0.45, a: 0.19 },
      { x: 0.12, y: 0.18, rx: 0.34, ry: 0.24, rot: -0.25, a: 0.18 },
      { x: -0.22, y: 0.24, rx: 0.25, ry: 0.2, rot: 0.35, a: 0.15 },
      { x: 0.34, y: 0.22, rx: 0.2, ry: 0.16, rot: -0.1, a: 0.14 },
      { x: -0.38, y: 0.04, rx: 0.2, ry: 0.24, rot: 0.15, a: 0.16 },
    ]) {
      ctx.save();
      ctx.translate(h + m.x * r, h + m.y * r);
      ctx.rotate(m.rot);
      ctx.scale(1, m.ry / m.rx);
      const mg = ctx.createRadialGradient(0, 0, 0, 0, 0, m.rx * r);
      mg.addColorStop(0, `rgba(104,122,158,${m.a})`);
      mg.addColorStop(0.55, `rgba(116,134,170,${(m.a * 0.52).toFixed(3)})`);
      mg.addColorStop(1, "rgba(116,134,170,0)");
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(0, 0, m.rx * r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    const rand = createSeededRandom(314159);
    for (let i = 0; i < 24; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.sqrt(rand()) * r * 0.86;
      const cx = h + Math.cos(ang) * dist;
      const cy = h + Math.sin(ang) * dist;
      const cr = (0.03 + rand() * 0.07) * r;
      const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, cr);
      cg.addColorStop(
        0,
        rand() > 0.35 ? "rgba(96,114,150,0.11)" : "rgba(250,248,240,0.1)"
      );
      cg.addColorStop(1, "rgba(120,138,170,0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(cx, cy, cr, 0, Math.PI * 2);
      ctx.fill();
    }

    const limb = ctx.createRadialGradient(h, h, r * 0.72, h, h, r);
    limb.addColorStop(0, "rgba(0,0,0,0)");
    limb.addColorStop(1, "rgba(24,38,72,0.34)");
    ctx.fillStyle = limb;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createAuroraTexture(width = 512, height = 128): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < 18; i++) {
      const u = i / 17;
      const cx = width * (0.1 + u * 0.8);
      const cy = height * (0.5 + Math.sin(u * Math.PI * 2.4) * 0.14);
      const rx = width * (0.14 + (i % 3) * 0.05);
      const ry = height * (0.28 + (i % 2) * 0.12);
      const env = Math.sin(u * Math.PI);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / rx);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      g.addColorStop(0, `rgba(255,255,255,${(0.2 * env).toFixed(3)})`);
      g.addColorStop(0.45, `rgba(235,245,255,${(0.09 * env).toFixed(3)})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createMistCloudTexture(size = 128): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    for (const p of [
      { x: 0.5, y: 0.52, r: 0.38, a: 0.3 },
      { x: 0.33, y: 0.56, r: 0.28, a: 0.22 },
      { x: 0.68, y: 0.55, r: 0.29, a: 0.22 },
      { x: 0.44, y: 0.44, r: 0.26, a: 0.18 },
      { x: 0.59, y: 0.46, r: 0.24, a: 0.18 },
    ]) {
      const gx = p.x * size;
      const gy = p.y * size;
      const gr = p.r * size;
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
      g.addColorStop(0, `rgba(218,232,255,${p.a})`);
      g.addColorStop(0.55, `rgba(176,202,240,${(p.a * 0.42).toFixed(3)})`);
      g.addColorStop(1, "rgba(176,202,240,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(gx, gy, gr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 程序化青石板林间古道贴图（中心青石板接缝 -> 路缘 |x|∈[6.5,13] 暗夜苔藓与泥土草坡，Y 方向无缝平铺） */
function createAncientRoadTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const w = 512;
  const h = 1024;
  const rand = createSeededRandom(88421);

  const colCanvas = document.createElement("canvas");
  colCanvas.width = w;
  colCanvas.height = h;
  const colCtx = colCanvas.getContext("2d");

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = w;
  bumpCanvas.height = h;
  const bumpCtx = bumpCanvas.getContext("2d");

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = w;
  roughCanvas.height = h;
  const roughCtx = roughCanvas.getContext("2d");

  if (colCtx && bumpCtx && roughCtx) {
    // 1. 底层：暗夜苔藓与泥土草坡底色
    const soilGrad = colCtx.createLinearGradient(0, 0, w, 0);
    soilGrad.addColorStop(0.0, "#17273b");
    soilGrad.addColorStop(0.18, "#1c2e3e");
    soilGrad.addColorStop(0.27, "#20303e");
    soilGrad.addColorStop(0.5, "#1e283b");
    soilGrad.addColorStop(0.73, "#20303e");
    soilGrad.addColorStop(0.82, "#1c2e3e");
    soilGrad.addColorStop(1.0, "#17273b");
    colCtx.fillStyle = soilGrad;
    colCtx.fillRect(0, 0, w, h);

    bumpCtx.fillStyle = "#303030";
    bumpCtx.fillRect(0, 0, w, h);

    roughCtx.fillStyle = "#f2f2f2";
    roughCtx.fillRect(0, 0, w, h);

    // 2. 路缘暗夜苔藓与泥土斑驳（Y 方向 wrap 确保无缝平铺）
    for (let i = 0; i < 420; i++) {
      const u = rand();
      const edgeDist = Math.abs(u - 0.5) * ROAD_WIDTH;
      if (edgeDist < 5.6) continue;
      const cx = u * w;
      const cy = rand() * h;
      const rx = 10 + rand() * 26;
      const ry = 12 + rand() * 34;
      const isMoss = rand() < 0.55;
      const col = isMoss
        ? `rgba(${24 + Math.floor(rand() * 14)},${46 + Math.floor(rand() * 18)},${54 + Math.floor(rand() * 16)},0.45)`
        : `rgba(${28 + Math.floor(rand() * 14)},${34 + Math.floor(rand() * 12)},${46 + Math.floor(rand() * 14)},0.42)`;
      for (const dy of [-h, 0, h]) {
        if (cy + dy + ry < 0 || cy + dy - ry > h) continue;
        colCtx.fillStyle = col;
        colCtx.beginPath();
        colCtx.ellipse(cx, cy + dy, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
        colCtx.fill();
      }
    }

    // 3. 古道主路面青石板（覆盖 |x| <= 6.8，路缘 |x| ∈ [6.2, 8.2] 参差错落过渡）
    const rows = 32;
    const rowH = h / rows;
    const roadHalfPx = (6.65 / ROAD_WIDTH) * w;
    const centerX = w * 0.5;

    // 石板暗缝底垫
    const seamGrad = colCtx.createLinearGradient(
      centerX - roadHalfPx * 1.18,
      0,
      centerX + roadHalfPx * 1.18,
      0
    );
    seamGrad.addColorStop(0.0, "rgba(18,28,38,0)");
    seamGrad.addColorStop(0.12, "rgba(15,22,34,0.86)");
    seamGrad.addColorStop(0.5, "rgba(14,20,32,0.94)");
    seamGrad.addColorStop(0.88, "rgba(15,22,34,0.86)");
    seamGrad.addColorStop(1.0, "rgba(18,28,38,0)");
    colCtx.fillStyle = seamGrad;
    colCtx.fillRect(
      centerX - roadHalfPx * 1.18,
      0,
      roadHalfPx * 2.36,
      h
    );

    for (let r = 0; r < rows; r++) {
      const y0 = r * rowH;
      const cols = 5 + (r % 2);
      const rowOffset = (r % 2) * 14 - 7;
      const usableW = roadHalfPx * 2.02;
      const startX = centerX - usableW * 0.5 + rowOffset;
      const colW = usableW / cols;

      for (let c = 0; c < cols; c++) {
        const gapX = 2.4 + rand() * 2.2;
        const gapY = 2.2 + rand() * 2.0;
        const sx = startX + c * colW + gapX * 0.5;
        const sw = colW - gapX;
        const sy = y0 + gapY * 0.5;
        const sh = rowH - gapY;
        const stoneCenterDist = Math.abs(sx + sw * 0.5 - centerX);
        const edgeRatio = stoneCenterDist / roadHalfPx;
        if (edgeRatio > 1.02 && rand() < 0.45) continue;

        const shade = 44 + Math.floor(rand() * 24) - Math.floor(edgeRatio * 10);
        const rCh = clamp(shade + Math.floor(rand() * 6), 24, 88);
        const gCh = clamp(shade + 8 + Math.floor(rand() * 8), 32, 98);
        const bCh = clamp(shade + 22 + Math.floor(rand() * 12), 46, 122);

        colCtx.fillStyle = `rgb(${rCh},${gCh},${bCh})`;
        colCtx.beginPath();
        colCtx.roundRect(sx, sy, sw, sh, 4);
        colCtx.fill();

        // 石板微弱受光边缘与磨损高光
        colCtx.strokeStyle = `rgba(148,176,220,${(0.11 + rand() * 0.08).toFixed(3)})`;
        colCtx.lineWidth = 1.1;
        colCtx.stroke();

        // 凹凸与粗糙度贴图：石板略高略润，石缝凹陷粗糙
        const bVal = 165 + Math.floor(rand() * 55);
        bumpCtx.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
        bumpCtx.beginPath();
        bumpCtx.roundRect(sx, sy, sw, sh, 4);
        bumpCtx.fill();

        const roughVal = 172 + Math.floor(rand() * 38) + Math.floor(edgeRatio * 24);
        roughCtx.fillStyle = `rgb(${roughVal},${roughVal},${roughVal})`;
        roughCtx.beginPath();
        roughCtx.roundRect(sx, sy, sw, sh, 4);
        roughCtx.fill();
      }
    }

    // 4. 细碎石粒与苔丝噪点，增强近景微糙质感
    for (let i = 0; i < 4200; i++) {
      const px = rand() * w;
      const py = rand() * h;
      const sz = 1 + rand() * 2.2;
      const bright = rand() > 0.5;
      colCtx.fillStyle = bright
        ? "rgba(165,190,228,0.06)"
        : "rgba(10,16,28,0.11)";
      colCtx.fillRect(px, py, sz, sz);
      bumpCtx.fillStyle = bright
        ? "rgba(230,230,230,0.14)"
        : "rgba(40,40,40,0.16)";
      bumpCtx.fillRect(px, py, sz, sz);
    }
  }

  const map = new THREE.CanvasTexture(colCanvas);
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  for (const t of [map, bumpMap, roughnessMap]) {
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1, 15); // 300 / 15 = 20 单位每周期，挂在峡谷段下完全钉死在世界空间
    t.anisotropy = 4;
    t.needsUpdate = true;
  }
  return { map, bumpMap, roughnessMap };
}

/** 程序化山谷岩石/草坡细颗粒粗糙质感贴图（无缝平铺，消除山坡橡皮泥感） */
function createTerrainDetailTextures(): {
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const rand = createSeededRandom(55109);

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext("2d");

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext("2d");

  if (bCtx && rCtx) {
    bCtx.fillStyle = "#808080";
    bCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = "#e4e4e4";
    rCtx.fillRect(0, 0, size, size);

    // 柔和岩石层理与草坡起伏斑块（双轴无缝平铺）
    for (let i = 0; i < 320; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const rx = 12 + rand() * 34;
      const ry = 8 + rand() * 24;
      const v = 90 + Math.floor(rand() * 80);
      const rv = 205 + Math.floor(rand() * 44);
      const ang = (rand() - 0.5) * 0.7;
      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          if (cx + ox + rx < 0 || cx + ox - rx > size) continue;
          if (cy + oy + ry < 0 || cy + oy - ry > size) continue;
          bCtx.fillStyle = `rgba(${v},${v},${v},0.22)`;
          bCtx.beginPath();
          bCtx.ellipse(cx + ox, cy + oy, rx, ry, ang, 0, Math.PI * 2);
          bCtx.fill();
          rCtx.fillStyle = `rgba(${rv},${rv},${rv},0.25)`;
          rCtx.beginPath();
          rCtx.ellipse(cx + ox, cy + oy, rx, ry, ang, 0, Math.PI * 2);
          rCtx.fill();
        }
      }
    }

    // 细颗粒岩石/苔草微噪点
    for (let i = 0; i < 6500; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const s = 1 + rand() * 2.4;
      const b = rand() > 0.5 ? 215 : 42;
      bCtx.fillStyle = `rgba(${b},${b},${b},0.22)`;
      bCtx.fillRect(x, y, s, s);
      const r = 212 + Math.floor(rand() * 40);
      rCtx.fillStyle = `rgba(${r},${r},${r},0.18)`;
      rCtx.fillRect(x, y, s, s);
    }
  }

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  for (const t of [bumpMap, roughnessMap]) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(16, 20);
    t.anisotropy = 4;
    t.needsUpdate = true;
  }
  return { bumpMap, roughnessMap };
}

/** 严格与 SEGMENT_LENGTH 成 2π 整数倍周期对齐的 S 形古道中心线（世界坐标与局部坐标严格一致） */
function getRoadCenterX(z: number): number {
  const u = (z / SEGMENT_LENGTH) * Math.PI * 2;
  return Math.sin(u) * 16 + Math.sin(u * 2) * 4.5;
}

/** S 形古道中心线一阶导数 dx/dz（用于建筑顺切线朝向与相机自然偏航/倾角） */
function getRoadSlopeX(z: number): number {
  const k = (Math.PI * 2) / SEGMENT_LENGTH;
  const u = z * k;
  return (Math.cos(u) * 16 + Math.cos(u * 2) * 9.0) * k;
}

/**
 * 严格 Z 轴周期对齐的低多边形雕塑感峡谷高度函数
 * 参数 dx = x - getRoadCenterX(z) 为相对古道中心线的横向偏移
 * - |dx| <= 7.2：平坦青石古道路基
 * - |dx| ∈ [7.2, 13.0]：柔和苔藓泥土路肩
 * - |dx| ∈ [13.0, 24.0]：平缓坡脚台地，供建筑石基稳固扎根（绝不悬空或斜插山壁）
 * - |dx| > 24.0：棱角分明的低多边形月夜岩峰山壁
 */
function computeValleyHeight(dx: number, localZ: number): number {
  const u = (localZ / SEGMENT_LENGTH) * Math.PI * 2;
  const adx = Math.abs(dx);
  if (adx <= 7.2) {
    return -0.08;
  }
  if (adx <= 13.0) {
    const shoulderT = smoothstep(7.2, 13.0, adx);
    const ripple = Math.sin(u * 3 + dx * 0.26) * 0.12 * shoulderT;
    return -0.08 + shoulderT * 0.96 + ripple;
  }
  if (adx <= 24.0) {
    const benchT = smoothstep(13.0, 24.0, adx);
    const gentleRoll = Math.sin(u * 2 + dx * 0.14) * 0.18 * benchT;
    return 0.88 + benchT * 1.42 + gentleRoll;
  }
  const t = (adx - 24.0) / (TERRAIN_WIDTH * 0.5 - 24.0);
  const wallBase = 2.3 + Math.pow(t, 1.38) * 72;
  const ridgeMask = clamp((adx - 24.0) / 14, 0, 1);
  const sidePhase = dx >= 0 ? 0.85 : -1.15;
  const n1 = Math.sin(u * 2 + dx * 0.065 + sidePhase) * 11.4;
  const n2 = Math.cos(u * 4 - dx * 0.105 + sidePhase * 0.7) * 6.8;
  const n3 = Math.sin(u * 6 + dx * 0.16) * 3.6;
  const n4 = Math.cos(u * 9 - dx * 0.22) * 1.85;
  return wallBase + ridgeMask * (n1 + n2 + n3 + n4);
}

/** 沿 S 形中心线同步蜿蜒的青石板古道几何体（长度严格等于 SEGMENT_LENGTH，随峡谷段无缝接力） */
function createAncientRoadGeometry(): THREE.BufferGeometry {
  const geom = new THREE.PlaneGeometry(ROAD_WIDTH, SEGMENT_LENGTH, 28, 84);
  geom.rotateX(-Math.PI / 2);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i);
    const z = pos.getZ(i);
    const cx = getRoadCenterX(z);
    const adx = Math.abs(dx);
    pos.setX(i, cx + dx);
    if (adx <= 7.0) {
      pos.setY(i, ROAD_Y + 0.03);
    } else if (adx <= 13.0) {
      const groundY = computeValleyHeight(dx, z);
      const edgeT = smoothstep(7.0, 13.0, adx);
      const lift = (1 - edgeT) * 0.07 + edgeT * 0.02;
      pos.setY(i, Math.max(ROAD_Y + 0.03, groundY + lift));
    } else {
      // 外缘平滑埋入两侧坡脚下方，杜绝露缝
      pos.setY(i, computeValleyHeight(dx, z) - 0.25);
    }
  }
  geom.computeVertexNormals();
  return geom;
}

/** 沿 S 形中心线同步弯曲的低多边形雕塑感峡谷山体几何体（深灰蓝/靛蓝夜色岩面，与建筑石材统一） */
function createValleyTerrainGeometry(): THREE.BufferGeometry {
  const geom = new THREE.PlaneGeometry(
    TERRAIN_WIDTH,
    SEGMENT_LENGTH,
    TERRAIN_SEG_X,
    TERRAIN_SEG_Z
  );
  geom.rotateX(-Math.PI / 2);

  const pos = geom.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  const cFloor = new THREE.Color("#192336");
  const cTerrace = new THREE.Color("#1f2c42");
  const cMid = new THREE.Color("#283652");
  const cRidge = new THREE.Color("#3b4c6c");
  const cCrest = new THREE.Color("#54688c");
  const cTmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i);
    const z = pos.getZ(i);
    const cx = getRoadCenterX(z);
    const y = computeValleyHeight(dx, z);
    pos.setX(i, cx + dx);
    pos.setY(i, y);

    const hNorm = clamp((y + 0.4) / 68, 0, 1);
    if (hNorm < 0.08) {
      cTmp.copy(cFloor).lerp(cTerrace, hNorm / 0.08);
    } else if (hNorm < 0.34) {
      cTmp.copy(cTerrace).lerp(cMid, (hNorm - 0.08) / 0.26);
    } else if (hNorm < 0.74) {
      cTmp.copy(cMid).lerp(cRidge, (hNorm - 0.34) / 0.4);
    } else {
      cTmp.copy(cRidge).lerp(cCrest, (hNorm - 0.74) / 0.26);
    }

    const u = (z / SEGMENT_LENGTH) * Math.PI * 2;
    const tone = 0.91 + 0.13 * Math.sin(u * 4 + dx * 0.14);
    colors[i * 3] = clamp(cTmp.r * tone, 0, 1);
    colors[i * 3 + 1] = clamp(cTmp.g * tone, 0, 1);
    colors[i * 3 + 2] = clamp(cTmp.b * tone, 0, 1);
  }

  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * 统一调整所有加载的 .glb 材质以融入月夜雾谷：
 * - 适度压低白天高饱和与高亮色值，轻微混入午夜靛蓝
 * - 强制开启 fog = true，避免在夜色中发荧光突兀
 * - 收集全部几何体、材质与贴图以便组件卸载时彻底 dispose
 */
function harmonizeNightGltfRoot(
  root: THREE.Object3D,
  geometries: Set<THREE.BufferGeometry>,
  materials: Set<THREE.Material>,
  textures: Set<THREE.Texture>
) {
  const nightTint = new THREE.Color("#1b2c52");
  const hsl = { h: 0, s: 0, l: 0 };

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.geometry) geometries.add(obj.geometry);

    const matList = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of matList) {
      if (!mat) continue;
      materials.add(mat);

      if ("fog" in mat) {
        (mat as THREE.MeshStandardMaterial).fog = true;
      }

      if (mat instanceof THREE.MeshStandardMaterial) {
        mat.color.getHSL(hsl);
        const nextS = Math.min(hsl.s, 0.5) * 0.7;
        const nextL = Math.min(hsl.l, 0.55) * 0.58;
        mat.color.setHSL(hsl.h, nextS, nextL);
        mat.color.lerp(nightTint, 0.2);
        mat.roughness = Math.max(mat.roughness, 0.84);
        mat.metalness = Math.min(mat.metalness, 0.12);
        if (mat.emissiveIntensity > 0.35) {
          mat.emissiveIntensity = 0.35;
        }
        mat.needsUpdate = true;
      } else if (
        mat instanceof THREE.MeshPhongMaterial ||
        mat instanceof THREE.MeshLambertMaterial ||
        mat instanceof THREE.MeshBasicMaterial
      ) {
        mat.color.getHSL(hsl);
        mat.color.setHSL(
          hsl.h,
          Math.min(hsl.s, 0.5) * 0.7,
          Math.min(hsl.l, 0.55) * 0.58
        );
        mat.color.lerp(nightTint, 0.2);
        mat.needsUpdate = true;
      }

      // 收集材质内附带的贴图以便卸载释放
      const std = mat as THREE.MeshStandardMaterial;
      const texKeys: (keyof THREE.MeshStandardMaterial)[] = [
        "map",
        "normalMap",
        "roughnessMap",
        "metalnessMap",
        "emissiveMap",
        "aoMap",
        "alphaMap",
      ];
      for (const k of texKeys) {
        const val = std[k];
        if (val instanceof THREE.Texture) {
          textures.add(val);
        }
      }
    }
  });
}

function disposeObjectResources(root: THREE.Object3D) {
  const geoms = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const texs = new Set<THREE.Texture>();
  harmonizeNightGltfRoot(root, geoms, mats, texs);
  for (const g of geoms) g.dispose();
  for (const m of mats) m.dispose();
  for (const t of texs) t.dispose();
}

/**
 * 将多物件自然素材合集 .glb 的顶层 gltf.scene.children 拆出独立子模型，
 * 逐一按 Box3 水平居中、底部对齐 y = 0 并归一化到目标体量
 */
function extractNormalizedNatureVariants(
  gltfScene: THREE.Group,
  targetSize: number,
  measureByHeight: boolean
): THREE.Group[] {
  gltfScene.updateMatrixWorld(true);
  const variants: THREE.Group[] = [];
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();

  // 若顶层只有 1 个聚合容器节点，向下一层拆开独立子物件
  let rawChildren = gltfScene.children.slice();
  if (rawChildren.length === 1 && rawChildren[0].children.length > 1) {
    rawChildren = rawChildren[0].children.slice();
  }

  for (const child of rawChildren) {
    let hasMesh = false;
    child.traverse((o) => {
      if (o instanceof THREE.Mesh) hasMesh = true;
    });
    if (!hasMesh) continue;

    const item = child.clone(true);
    item.position.set(0, 0, 0);
    item.updateMatrixWorld(true);

    box.setFromObject(item);
    box.getSize(size);
    box.getCenter(center);

    const refDim = measureByHeight
      ? size.y
      : Math.max(size.x, size.y, size.z);
    if (refDim < 0.001) continue;

    const scale = targetSize / refDim;
    const wrapper = new THREE.Group();
    item.position.set(-center.x, -box.min.y, -center.z);
    wrapper.add(item);
    wrapper.scale.setScalar(scale);
    variants.push(wrapper);
  }

  return variants;
}

/** 将单个奇幻地标 .glb 按 Box3 水平居中、底部对齐 y = 0 并归一化到目标体量 */
function normalizeSingleLandmark(
  gltfScene: THREE.Group,
  targetHeight: number
): THREE.Group {
  gltfScene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(gltfScene);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const refDim = Math.max(0.01, size.y, Math.max(size.x, size.z) * 0.55);
  const scale = targetHeight / refDim;

  const wrapper = new THREE.Group();
  gltfScene.position.set(-center.x, -box.min.y, -center.z);
  wrapper.add(gltfScene);
  wrapper.scale.setScalar(scale);
  return wrapper;
}

function catmullRom1D(
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  u: number
): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
  );
}

function sampleFlightPosition(
  waypoints: readonly FlightWaypoint[],
  beat: number,
  out: THREE.Vector3
): THREE.Vector3 {
  const z = -beat * UNITS_PER_BEAT;
  const cx = getRoadCenterX(z);
  const len = waypoints.length;
  if (len === 0) return out.set(cx, 9.5, z);
  if (len === 1) {
    return out.set(cx + waypoints[0].dx, waypoints[0].y, z);
  }

  const first = waypoints[0];
  const last = waypoints[len - 1];

  if (beat <= first.beat) {
    const dt = beat - first.beat;
    const dx = clamp(
      first.dx + Math.sin(dt * 0.6) * 1.1,
      -SAFE_CORRIDOR_MAX_DX,
      SAFE_CORRIDOR_MAX_DX
    );
    return out.set(
      cx + dx,
      clamp(
        first.y + Math.cos(dt * 0.5) * 0.6,
        SAFE_CORRIDOR_MIN_Y,
        SAFE_CORRIDOR_MAX_Y
      ),
      z
    );
  }

  if (beat >= last.beat) {
    const over = beat - last.beat;
    const dx = clamp(
      last.dx * Math.exp(-over * 0.25),
      -SAFE_CORRIDOR_MAX_DX,
      SAFE_CORRIDOR_MAX_DX
    );
    return out.set(
      cx + dx,
      clamp(
        last.y + Math.min(3.2, over * 0.55),
        SAFE_CORRIDOR_MIN_Y,
        SAFE_CORRIDOR_MAX_Y
      ),
      z
    );
  }

  let lo = 0;
  let hi = len - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (waypoints[mid].beat <= beat) lo = mid;
    else hi = mid;
  }

  const p1 = waypoints[lo];
  const p2 = waypoints[lo + 1];
  const p0 = waypoints[Math.max(0, lo - 1)];
  const p3 = waypoints[Math.min(len - 1, lo + 2)];
  const u = clamp((beat - p1.beat) / Math.max(0.0001, p2.beat - p1.beat), 0, 1);

  const dx = clamp(
    catmullRom1D(p0.dx, p1.dx, p2.dx, p3.dx, u),
    -SAFE_CORRIDOR_MAX_DX,
    SAFE_CORRIDOR_MAX_DX
  );
  return out.set(
    cx + dx,
    clamp(
      catmullRom1D(p0.y, p1.y, p2.y, p3.y, u),
      SAFE_CORRIDOR_MIN_Y,
      SAFE_CORRIDOR_MAX_Y
    ),
    z
  );
}

function buildSongWaypoints(
  notes: readonly StarlightNoteSpec[],
  totalBeats: number,
  countinBeats: number
): { notePositions: THREE.Vector3[]; waypoints: FlightWaypoint[] } {
  if (notes.length === 0) {
    return {
      notePositions: [],
      waypoints: [
        { beat: -countinBeats, dx: 0, y: 9.5, z: countinBeats * UNITS_PER_BEAT },
        { beat: 0, dx: 0, y: 9.5, z: 0 },
      ],
    };
  }

  const midis = notes.map((n) => n.midi);
  const rawMin = Math.min(...midis);
  const rawMax = Math.max(...midis);
  const span = Math.max(12, rawMax - rawMin);
  const minMidi = (rawMin + rawMax) * 0.5 - span * 0.5;

  const notePositions: THREE.Vector3[] = [];
  const noteDxList: number[] = [];
  const waypoints: FlightWaypoint[] = [];

  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const z = -n.beatTime * UNITS_PER_BEAT;
    const cx = getRoadCenterX(z);
    const pitchNorm = clamp((n.midi - minMidi) / span, 0, 1);
    const y = clamp(
      SAFE_NOTE_MIN_Y +
        pitchNorm * (SAFE_NOTE_MAX_Y - SAFE_NOTE_MIN_Y) +
        Math.sin(i * 0.76) * 0.55,
      SAFE_NOTE_MIN_Y,
      SAFE_NOTE_MAX_Y
    );
    const dx = clamp(
      Math.sin(n.beatTime * 0.42 + i * 0.28) * 3.6 + (pitchNorm - 0.5) * 2.8,
      -SAFE_NOTE_MAX_DX,
      SAFE_NOTE_MAX_DX
    );
    noteDxList.push(dx);
    notePositions.push(new THREE.Vector3(cx + dx, y, z));
  }

  const first = notePositions[0];
  const last = notePositions[notePositions.length - 1];
  const firstDx = noteDxList[0];
  const lastDx = noteDxList[noteDxList.length - 1];

  waypoints.push({
    beat: -countinBeats,
    dx: clamp(firstDx * 0.35, -SAFE_NOTE_MAX_DX, SAFE_NOTE_MAX_DX),
    y: clamp(first.y - 1.2, SAFE_NOTE_MIN_Y, SAFE_NOTE_MAX_Y),
    z: countinBeats * UNITS_PER_BEAT,
  });

  for (let i = 0; i < notes.length; i++) {
    const p = notePositions[i];
    const prevBeat = waypoints[waypoints.length - 1].beat;
    waypoints.push({
      beat: Math.max(prevBeat + 0.001, notes[i].beatTime),
      dx: noteDxList[i],
      y: p.y,
      z: p.z,
    });
  }

  const tailBeat = Math.max(
    waypoints[waypoints.length - 1].beat + 3.5,
    totalBeats + 3.5
  );
  waypoints.push({
    beat: tailBeat,
    dx: clamp(lastDx * 0.4, -SAFE_NOTE_MAX_DX, SAFE_NOTE_MAX_DX),
    y: clamp(last.y + 1.8, SAFE_NOTE_MIN_Y, SAFE_NOTE_MAX_Y),
    z: -tailBeat * UNITS_PER_BEAT,
  });

  return { notePositions, waypoints };
}

/** 为单段峡谷 Group 装配山谷地形、青石板古道、稀疏暖琥珀路灯、林间薄雾与路缘流萤 */
function populateValleySegmentBase(
  segmentGroup: THREE.Group,
  seed: number,
  shared: {
    valleyGeom: THREE.BufferGeometry;
    valleyMat: THREE.Material;
    roadGeom: THREE.BufferGeometry;
    roadMat: THREE.Material;
    lanternPostGeom: THREE.BufferGeometry;
    lanternPostMat: THREE.Material;
    lanternBulbGeom: THREE.BufferGeometry;
    lanternBulbMat: THREE.Material;
    lanternHaloMat: THREE.SpriteMaterial;
    mistTex: THREE.CanvasTexture;
    fireflyMat: THREE.PointsMaterial;
  },
  mistRegistry: MistSpriteEntry[],
  fireflyRegistry: FireflyBankEntry[],
  trackedGeometries: THREE.BufferGeometry[],
  trackedMaterials: THREE.Material[]
) {
  const rand = createSeededRandom(seed);

  // 1. 细颗粒岩石/草坡山谷地形 + 钉在世界空间的青石板古道
  segmentGroup.add(new THREE.Mesh(shared.valleyGeom, shared.valleyMat));
  segmentGroup.add(new THREE.Mesh(shared.roadGeom, shared.roadMat));

  // 2. 路缘稀疏暖琥珀微光路灯（以 getRoadCenterX(z) 为基准左右错落 6 盏）
  const lanternCount = 6;
  for (let i = 0; i < lanternCount; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const dx = side * (8.6 + rand() * 0.8);
    const lz =
      -SEGMENT_LENGTH * 0.44 +
      ((i + 0.5) / lanternCount) * SEGMENT_LENGTH * 0.88;
    const lx = getRoadCenterX(lz) + dx;
    const groundY = Math.max(ROAD_Y, computeValleyHeight(dx, lz));

    const post = new THREE.Mesh(shared.lanternPostGeom, shared.lanternPostMat);
    post.position.set(lx, groundY + 1.5, lz);
    segmentGroup.add(post);

    const bulb = new THREE.Mesh(shared.lanternBulbGeom, shared.lanternBulbMat);
    bulb.position.set(lx, groundY + 3.2, lz);
    segmentGroup.add(bulb);

    const halo = new THREE.Sprite(shared.lanternHaloMat);
    halo.position.set(lx, groundY + 3.2, lz);
    halo.scale.set(4.5, 4.5, 1);
    segmentGroup.add(halo);
  }

  // 3. 山腰与林间柔和流雾带（沿 S 形弯道同步分布，近相机 < 34 平滑淡出隐藏）
  const mistCount = 12;
  for (let i = 0; i < mistCount; i++) {
    const isLow = i < 6;
    const side = i % 2 === 0 ? -1 : 1;
    const z = -SEGMENT_LENGTH * 0.47 + (i / mistCount) * SEGMENT_LENGTH * 0.94;
    const dx = isLow ? side * (16 + rand() * 12) : side * (24 + rand() * 18);
    const baseX = getRoadCenterX(z) + dx;
    const y = isLow ? 2.6 + rand() * 2.6 : 16 + rand() * 12;
    const baseOpacity = isLow ? 0.1 : 0.14;
    const mat = new THREE.SpriteMaterial({
      map: shared.mistTex,
      color: 0x88aae0,
      transparent: true,
      opacity: baseOpacity,
      depthWrite: false,
    });
    trackedMaterials.push(mat);
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(baseX, y, z);
    const w = isLow ? 26 + rand() * 16 : 34 + rand() * 20;
    sprite.scale.set(w, w * (isLow ? 0.24 : 0.34), 1);
    segmentGroup.add(sprite);
    mistRegistry.push({
      sprite,
      material: mat,
      baseOpacity,
      baseX,
      driftAmp: 2.0 + rand() * 2.4,
      driftSpeed: 0.15 + rand() * 0.2,
      phase: rand() * Math.PI * 2,
    });
  }

  // 4. 古道路缘与草丛暖琥珀流萤（|dx| ∈ [8.5, 22]）
  const fireflyCount = 54;
  const ffPos = new Float32Array(fireflyCount * 3);
  const ffBaseY = new Float32Array(fireflyCount);
  const ffPhases = new Float32Array(fireflyCount);
  for (let i = 0; i < fireflyCount; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const dx = side * (8.5 + rand() * 13.5);
    const fz = (rand() - 0.5) * (SEGMENT_LENGTH - 8);
    const fx = getRoadCenterX(fz) + dx;
    const groundY = Math.max(ROAD_Y, computeValleyHeight(dx, fz));
    const fy = groundY + 0.8 + rand() * 4.8;
    ffPos[i * 3] = fx;
    ffPos[i * 3 + 1] = fy;
    ffPos[i * 3 + 2] = fz;
    ffBaseY[i] = fy;
    ffPhases[i] = rand() * Math.PI * 2;
  }
  const ffGeom = new THREE.BufferGeometry();
  ffGeom.setAttribute("position", new THREE.BufferAttribute(ffPos, 3));
  trackedGeometries.push(ffGeom);
  segmentGroup.add(new THREE.Points(ffGeom, shared.fireflyMat));
  fireflyRegistry.push({ geometry: ffGeom, baseY: ffBaseY, phases: ffPhases });
}

export default function Starlight3DStage({
  notes,
  totalBeats,
  countinBeats,
  statusRef,
  currentBeatRef,
  noteStatesRef,
  nextPendingIndexRef,
  burstQueueRef,
  onStageTap,
}: Starlight3DStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onStageTapRef = useRef(onStageTap);
  const totalBeatsRef = useRef(totalBeats);

  const songObjectsRef = useRef<{
    group: THREE.Group | null;
    notes: readonly StarlightNoteSpec[];
    starCores: THREE.Mesh[];
    starHalos: THREE.Sprite[];
    starFadeScales: Float32Array;
    notePositions: THREE.Vector3[];
    waypoints: FlightWaypoint[];
    disposables: {
      geometries: THREE.BufferGeometry[];
      materials: THREE.Material[];
    };
  }>({
    group: null,
    notes: [],
    starCores: [],
    starHalos: [],
    starFadeScales: new Float32Array(0),
    notePositions: [],
    waypoints: [],
    disposables: { geometries: [], materials: [] },
  });

  const sceneRef = useRef<THREE.Scene | null>(null);
  const sharedAssetsRef = useRef<{
    glowTex: THREE.CanvasTexture;
    ringTex: THREE.CanvasTexture;
    starSphereGeom: THREE.SphereGeometry;
    harmonyMat: THREE.MeshBasicMaterial;
    melodyMat: THREE.MeshBasicMaterial;
  } | null>(null);

  useEffect(() => {
    onStageTapRef.current = onStageTap;
  }, [onStageTap]);

  useEffect(() => {
    totalBeatsRef.current = totalBeats;
  }, [totalBeats]);

  const rebuildSongStars = (
    scene: THREE.Scene,
    nextNotes: readonly StarlightNoteSpec[],
    nextTotalBeats: number,
    nextCountinBeats: number
  ) => {
    const assets = sharedAssetsRef.current;
    if (!assets) return;

    const prev = songObjectsRef.current;
    if (prev.group) scene.remove(prev.group);
    for (const g of prev.disposables.geometries) g.dispose();
    for (const m of prev.disposables.materials) m.dispose();

    const group = new THREE.Group();
    const starCores: THREE.Mesh[] = [];
    const starHalos: THREE.Sprite[] = [];
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];

    const { notePositions, waypoints } = buildSongWaypoints(
      nextNotes,
      nextTotalBeats,
      nextCountinBeats
    );

    if (notePositions.length >= 2 && waypoints.length >= 2) {
      const firstBeat = waypoints[0].beat;
      const lastBeat = waypoints[waypoints.length - 1].beat;
      const steps = Math.min(900, Math.max(100, notePositions.length * 16));
      const arcPoints: THREE.Vector3[] = [];
      for (let i = 0; i <= steps; i++) {
        const b = firstBeat + (lastBeat - firstBeat) * (i / steps);
        arcPoints.push(sampleFlightPosition(waypoints, b, new THREE.Vector3()));
      }
      const lineGeom = new THREE.BufferGeometry().setFromPoints(arcPoints);
      const lineMat = new THREE.LineBasicMaterial({
        color: 0xb4d0fa,
        transparent: true,
        opacity: 0.2,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      group.add(new THREE.Line(lineGeom, lineMat));
      geometries.push(lineGeom);
      materials.push(lineMat);
    }

    for (let i = 0; i < nextNotes.length; i++) {
      const note = nextNotes[i];
      const pos = notePositions[i];
      const isHarmony = note.hasHarmony;

      const core = new THREE.Mesh(
        assets.starSphereGeom,
        isHarmony ? assets.harmonyMat : assets.melodyMat
      );
      core.position.copy(pos);
      core.scale.setScalar(isHarmony ? 0.44 : 0.3);
      group.add(core);
      starCores.push(core);

      const haloMat = new THREE.SpriteMaterial({
        map: assets.glowTex,
        color: isHarmony ? 0xffd68e : 0xa8d0fc,
        transparent: true,
        opacity: isHarmony ? 0.82 : 0.66,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const halo = new THREE.Sprite(haloMat);
      halo.position.copy(pos);
      const hs = isHarmony ? 3.8 : 2.6;
      halo.scale.set(hs, hs, 1);
      group.add(halo);
      starHalos.push(halo);
      materials.push(haloMat);
    }

    const starFadeScales = new Float32Array(nextNotes.length);
    starFadeScales.fill(1);

    scene.add(group);
    songObjectsRef.current = {
      group,
      notes: nextNotes,
      starCores,
      starHalos,
      starFadeScales,
      notePositions,
      waypoints,
      disposables: { geometries, materials },
    };
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let isDisposed = false;
    const trackedGeometries: THREE.BufferGeometry[] = [];
    const trackedMaterials: THREE.Material[] = [];
    const trackedTextures: THREE.Texture[] = [];

    // 单独追踪 GLTFLoader 加载的几何体/材质/贴图，卸载时遍历释放
    const gltfGeometries = new Set<THREE.BufferGeometry>();
    const gltfMaterials = new Set<THREE.Material>();
    const gltfTextures = new Set<THREE.Texture>();

    const atmospheres = createAtmosphereKeyframes();
    const curZenith = atmospheres[0].zenith.clone();
    const curMidSky = atmospheres[0].midSky.clone();
    const curHorizon = atmospheres[0].horizon.clone();
    const curFog = atmospheres[0].fog.clone();
    const curMoonTint = atmospheres[0].moonTint.clone();
    const curAuroraA = atmospheres[0].auroraA.clone();
    const curAuroraB = atmospheres[0].auroraB.clone();
    const curHemiSky = atmospheres[0].hemiSky.clone();
    const tmpColor = new THREE.Color();

    const scene = new THREE.Scene();
    scene.background = curFog.clone();
    const fog = new THREE.FogExp2(curFog.getHex(), FOG_DENSITY);
    scene.fog = fog;
    sceneRef.current = scene;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const camera = new THREE.PerspectiveCamera(58, width / height, 0.6, 520);
    camera.position.set(0, 13.5, 42);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    container.appendChild(renderer.domElement);

    const hemiLight = new THREE.HemisphereLight(0x88b0f2, 0x203258, 1.38);
    scene.add(hemiLight);
    const moonBackLight = new THREE.DirectionalLight(0xd4e6ff, 1.45);
    moonBackLight.position.set(16, 86, -150);
    scene.add(moonBackLight);
    const warmRimLight = new THREE.DirectionalLight(0xf2ba8a, 0.52);
    warmRimLight.position.set(-68, 38, 72);
    scene.add(warmRimLight);

    const glowTex = createSoftGlowTexture(64);
    const sparkTipTex = createSharpSparkTexture(64);
    const ringTex = createSoftRingTexture(128);
    const moonTex = createMoonTexture(512);
    const auroraTex = createAuroraTexture(512, 128);
    const mistTex = createMistCloudTexture(128);
    trackedTextures.push(
      glowTex,
      sparkTipTex,
      ringTex,
      moonTex,
      auroraTex,
      mistTex
    );

    // 1. 天幕穹顶 + 细腻明月 + 3 层极光带（fog: false, depthWrite: false）
    const skyGroup = new THREE.Group();
    scene.add(skyGroup);

    const skyDomeGeom = new THREE.SphereGeometry(380, 32, 20);
    const skyDomeMat = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: curZenith },
        uMidSky: { value: curMidSky },
        uHorizon: { value: curHorizon },
      },
      vertexShader: `
        varying vec3 vLocalPos;
        void main() {
          vLocalPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uMidSky;
        uniform vec3 uHorizon;
        varying vec3 vLocalPos;
        void main() {
          vec3 dir = normalize(vLocalPos);
          float h = clamp(dir.y, -0.15, 1.0);
          vec3 col = mix(uHorizon, uMidSky, smoothstep(-0.08, 0.24, h));
          col = mix(col, uZenith, smoothstep(0.18, 0.78, h));
          float forwardGlow = pow(max(0.0, -dir.z), 3.0) * exp(-abs(dir.y - 0.08) * 6.5);
          col += uHorizon * forwardGlow * 0.28;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    trackedGeometries.push(skyDomeGeom);
    trackedMaterials.push(skyDomeMat);
    const skyDome = new THREE.Mesh(skyDomeGeom, skyDomeMat);
    skyDome.renderOrder = -10;
    skyGroup.add(skyDome);

    const moonHaloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xd0e2fc,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      fog: false,
      depthWrite: false,
    });
    const moonHalo = new THREE.Sprite(moonHaloMat);
    moonHalo.position.set(0, 68, -295);
    moonHalo.scale.set(132, 132, 1);
    moonHalo.renderOrder = -6;
    skyGroup.add(moonHalo);

    const moonDiscMat = new THREE.SpriteMaterial({
      map: moonTex,
      color: 0xf2f4fa,
      transparent: true,
      opacity: 0.94,
      fog: false,
      depthWrite: false,
    });
    const moonDisc = new THREE.Sprite(moonDiscMat);
    moonDisc.position.set(0, 68, -290);
    moonDisc.scale.set(62, 62, 1);
    moonDisc.renderOrder = -5;
    skyGroup.add(moonDisc);
    trackedMaterials.push(moonHaloMat, moonDiscMat);

    const auroraGeom = new THREE.PlaneGeometry(320, 64, 16, 1);
    const aPos = auroraGeom.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < aPos.count; i++) {
      const normX = aPos.getX(i) / 160;
      aPos.setZ(i, normX * normX * 36);
      aPos.setY(i, aPos.getY(i) + Math.sin(normX * Math.PI) * 12);
    }
    trackedGeometries.push(auroraGeom);

    const auroraLayers: {
      mesh: THREE.Mesh;
      mat: THREE.MeshBasicMaterial;
      baseX: number;
      baseY: number;
      speed: number;
      phase: number;
      useB: boolean;
    }[] = [];

    for (const sp of [
      { x: -18, y: 86, z: -265, rotZ: 0.08, opacity: 0.24, speed: 0.12, phase: 0, useB: false },
      { x: 24, y: 66, z: -242, rotZ: -0.07, opacity: 0.19, speed: 0.09, phase: 2.1, useB: true },
      { x: -6, y: 44, z: -220, rotZ: 0.04, opacity: 0.14, speed: 0.15, phase: 4.2, useB: false },
    ]) {
      const mat = new THREE.MeshBasicMaterial({
        map: auroraTex,
        color: sp.useB ? curAuroraB : curAuroraA,
        transparent: true,
        opacity: sp.opacity,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        fog: false,
        depthWrite: false,
      });
      trackedMaterials.push(mat);
      const mesh = new THREE.Mesh(auroraGeom, mat);
      mesh.position.set(sp.x, sp.y, sp.z);
      mesh.rotation.z = sp.rotZ;
      mesh.renderOrder = -4;
      skyGroup.add(mesh);
      auroraLayers.push({
        mesh,
        mat,
        baseX: sp.x,
        baseY: sp.y,
        speed: sp.speed,
        phase: sp.phase,
        useB: sp.useB,
      });
    }

    // 2. 星辰共享资产
    const starSphereGeom = new THREE.SphereGeometry(1, 14, 14);
    const harmonyMat = new THREE.MeshBasicMaterial({ color: 0xfff2d2 });
    const melodyMat = new THREE.MeshBasicMaterial({ color: 0xeaf4ff });
    trackedGeometries.push(starSphereGeom);
    trackedMaterials.push(harmonyMat, melodyMat);

    sharedAssetsRef.current = {
      glowTex,
      ringTex,
      starSphereGeom,
      harmonyMat,
      melodyMat,
    };

    // 3. 两段循环峡谷地形（细颗粒岩石/草坡质感）+ 青石板林间古道 + 暖琥珀路灯 + 流雾与流萤
    const valleyGeom = createValleyTerrainGeometry();
    const terrainDetail = createTerrainDetailTextures();
    const valleyMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughnessMap: terrainDetail.roughnessMap,
      roughness: 0.92,
      metalness: 0.05,
      emissive: new THREE.Color(0x0a1428),
      emissiveIntensity: 0.14,
    });

    const roadGeom = createAncientRoadGeometry();
    const roadTextures = createAncientRoadTextures();
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTextures.map,
      bumpMap: roadTextures.bumpMap,
      bumpScale: 0.28,
      roughnessMap: roadTextures.roughnessMap,
      roughness: 0.88,
      metalness: 0.06,
      fog: true,
    });

    const lanternPostGeom = new THREE.CylinderGeometry(0.08, 0.12, 3.1, 6);
    const lanternPostMat = new THREE.MeshStandardMaterial({
      color: 0x1b2234,
      roughness: 0.92,
      metalness: 0.08,
      fog: true,
    });
    const lanternBulbGeom = new THREE.OctahedronGeometry(0.24, 0);
    const lanternBulbMat = new THREE.MeshBasicMaterial({
      color: 0xffd082,
      fog: true,
    });
    const lanternHaloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffb85c,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const fireflyMat = new THREE.PointsMaterial({
      size: 0.9,
      map: glowTex,
      color: 0xffd27c,
      transparent: true,
      opacity: 0.74,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });

    trackedTextures.push(
      terrainDetail.bumpMap,
      terrainDetail.roughnessMap,
      roadTextures.map,
      roadTextures.bumpMap,
      roadTextures.roughnessMap
    );
    trackedGeometries.push(
      valleyGeom,
      roadGeom,
      lanternPostGeom,
      lanternBulbGeom
    );
    trackedMaterials.push(
      valleyMat,
      roadMat,
      lanternPostMat,
      lanternBulbMat,
      lanternHaloMat,
      fireflyMat
    );

    const mistEntries: MistSpriteEntry[] = [];
    const fireflyEntries: FireflyBankEntry[] = [];
    const segmentGroupA = new THREE.Group();
    const segmentGroupB = new THREE.Group();
    const segmentShared = {
      valleyGeom,
      valleyMat,
      roadGeom,
      roadMat,
      lanternPostGeom,
      lanternPostMat,
      lanternBulbGeom,
      lanternBulbMat,
      lanternHaloMat,
      mistTex,
      fireflyMat,
    };
    populateValleySegmentBase(
      segmentGroupA,
      1001,
      segmentShared,
      mistEntries,
      fireflyEntries,
      trackedGeometries,
      trackedMaterials
    );
    populateValleySegmentBase(
      segmentGroupB,
      2002,
      segmentShared,
      mistEntries,
      fireflyEntries,
      trackedGeometries,
      trackedMaterials
    );
    segmentGroupA.position.set(0, 0, 0);
    segmentGroupB.position.set(0, 0, -SEGMENT_LENGTH);
    scene.add(segmentGroupA, segmentGroupB);

    // 4. GLTFLoader 异步加载三层自然景观与 8 类奇幻建筑群（路径统一 encodeURI，卸载中断安全释放）
    const gltfLoader = new GLTFLoader();

    const loadGltfSafe = async (rawPath: string) => {
      try {
        const gltf = await gltfLoader.loadAsync(encodeURI(rawPath));
        if (isDisposed) {
          disposeObjectResources(gltf.scene);
          return null;
        }
        harmonizeNightGltfRoot(
          gltf.scene,
          gltfGeometries,
          gltfMaterials,
          gltfTextures
        );
        return gltf.scene;
      } catch (err) {
        console.warn("[Starlight3DStage] Failed to load GLB:", rawPath, err);
        return null;
      }
    };

    const populateGltfScenery = async () => {
      const [
        bushesScene,
        grassScene,
        flowersScene,
        rocksScene,
        pinesScene,
        treesScene,
        maplesScene,
        castleGateScene,
        stoneWallScene,
        stoneWallTowersScene,
        templeScene,
        towerScene,
        windmillScene,
        houseScene,
        castleScene,
        mountainsScene,
        mountainScene,
      ] = await Promise.all([
        loadGltfSafe(NATURE_PACK_PATHS.bushes),
        loadGltfSafe(NATURE_PACK_PATHS.grass),
        loadGltfSafe(NATURE_PACK_PATHS.flowers),
        loadGltfSafe(NATURE_PACK_PATHS.rocks),
        loadGltfSafe(NATURE_PACK_PATHS.pines),
        loadGltfSafe(NATURE_PACK_PATHS.trees),
        loadGltfSafe(NATURE_PACK_PATHS.maples),
        loadGltfSafe(LANDMARK_PATHS.castleGate),
        loadGltfSafe(LANDMARK_PATHS.stoneWall),
        loadGltfSafe(LANDMARK_PATHS.stoneWallTowers),
        loadGltfSafe(LANDMARK_PATHS.woodenTemple),
        loadGltfSafe(LANDMARK_PATHS.towerHouse),
        loadGltfSafe(LANDMARK_PATHS.windmill),
        loadGltfSafe(LANDMARK_PATHS.house),
        loadGltfSafe(LANDMARK_PATHS.castle),
        loadGltfSafe(LANDMARK_PATHS.mountains),
        loadGltfSafe(LANDMARK_PATHS.mountain),
      ]);

      if (isDisposed) return;

      // 4a. 拆分自然素材包独立子模型（Box3 水平居中 + 底部对齐 y = 0）
      const bushVariants = bushesScene
        ? extractNormalizedNatureVariants(bushesScene, 2.3, false)
        : [];
      const grassVariants = grassScene
        ? extractNormalizedNatureVariants(grassScene, 1.55, false)
        : [];
      const flowerVariants = flowersScene
        ? extractNormalizedNatureVariants(flowersScene, 1.35, false)
        : [];
      const rockVariants = rocksScene
        ? extractNormalizedNatureVariants(rocksScene, 3.0, false)
        : [];
      const pineVariants = pinesScene
        ? extractNormalizedNatureVariants(pinesScene, 12.2, true)
        : [];
      const treeVariants = treesScene
        ? extractNormalizedNatureVariants(treesScene, 11.4, true)
        : [];
      const mapleVariants = maplesScene
        ? extractNormalizedNatureVariants(maplesScene, 11.0, true)
        : [];
      const allForestVariants = [
        ...pineVariants,
        ...treeVariants,
        ...mapleVariants,
      ];

      // 4b. 归一化奇幻建筑群（适度收敛体量防遮挡路面）+ 同素材库远景低模山峰
      const gateProto = castleGateScene
        ? normalizeSingleLandmark(castleGateScene, 11.5)
        : null;
      const wallProto = stoneWallScene
        ? normalizeSingleLandmark(stoneWallScene, 6.4)
        : null;
      const wallTowersProto = stoneWallTowersScene
        ? normalizeSingleLandmark(stoneWallTowersScene, 10.8)
        : null;
      const templeProto = templeScene
        ? normalizeSingleLandmark(templeScene, 10.6)
        : null;
      const towerProto = towerScene
        ? normalizeSingleLandmark(towerScene, 11.5)
        : null;
      const windmillProto = windmillScene
        ? normalizeSingleLandmark(windmillScene, 13.2)
        : null;
      const houseProto = houseScene
        ? normalizeSingleLandmark(houseScene, 8.2)
        : null;
      const castleProto = castleScene
        ? normalizeSingleLandmark(castleScene, 16.5)
        : null;
      const mountainsProto = mountainsScene
        ? normalizeSingleLandmark(mountainsScene, 42.0)
        : null;
      const mountainProto = mountainScene
        ? normalizeSingleLandmark(mountainScene, 34.0)
        : null;

      type FootprintZone = { x: number; z: number; r: number };
      const zonesA: FootprintZone[] = [];
      const zonesB: FootprintZone[] = [];
      const footprintBox = new THREE.Box3();
      const footprintSize = new THREE.Vector3();

      // 所有建筑以 S 形中心线 getRoadCenterX(z) 为基准、顺应道路切线摆放，
      // 采样基底四角 (cx ± halfW, cz ± halfD) 与中心点的最低地形高度再下沉 sinkOffset，彻底消除一角悬空
      const placeLandmark = (
        seg: THREE.Group,
        zones: FootprintZone[],
        proto: THREE.Group | null,
        dx: number,
        z: number,
        yawOffset: number,
        sinkOffset: number,
        clearRadius: number
      ) => {
        if (!proto) return;
        const inst = proto.clone(true);
        const x = getRoadCenterX(z) + dx;
        const roadYaw = Math.atan2(getRoadSlopeX(z), 1);
        const faceRoadYaw = dx < 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        const rotY = roadYaw + faceRoadYaw + yawOffset;

        footprintBox.setFromObject(proto);
        footprintBox.getSize(footprintSize);
        const halfW = footprintSize.x * 0.5;
        const halfD = footprintSize.z * 0.5;
        const cosR = Math.abs(Math.cos(rotY));
        const sinR = Math.abs(Math.sin(rotY));
        const extX = cosR * halfW + sinR * halfD;
        const extZ = sinR * halfW + cosR * halfD;

        const sampleHeightAt = (sx: number, sz: number) =>
          computeValleyHeight(sx - getRoadCenterX(sz), sz);
        const minGroundY = Math.min(
          sampleHeightAt(x, z),
          sampleHeightAt(x - extX, z - extZ),
          sampleHeightAt(x + extX, z - extZ),
          sampleHeightAt(x - extX, z + extZ),
          sampleHeightAt(x + extX, z + extZ)
        );

        inst.position.set(x, minGroundY - sinkOffset, z);
        inst.rotation.y = rotY;
        seg.add(inst);
        zones.push({ x, z, r: clearRadius });
      };

      // 第一段 S 形古道建筑群（全部位于平缓台地 |dx| ∈ [15, 22]，基底四角最低点再下沉 -1.2）
      placeLandmark(segmentGroupA, zonesA, gateProto, -19.0, -88, 0.0, 1.2, 10);
      placeLandmark(segmentGroupA, zonesA, wallProto, -20.2, -74, 0.02, 1.2, 8);
      placeLandmark(segmentGroupA, zonesA, houseProto, 16.8, -26, -0.06, 1.2, 8);
      placeLandmark(segmentGroupA, zonesA, templeProto, 19.5, 48, 0.04, 1.2, 10);
      placeLandmark(segmentGroupA, zonesA, windmillProto, -21.0, 102, 0.08, 1.2, 10);
      placeLandmark(segmentGroupA, zonesA, castleProto, 21.5, -102, -0.05, 1.2, 13);

      // 第一段同素材库远景低模山峰点缀（统一低多边形山体画风）
      placeLandmark(segmentGroupA, zonesA, mountainsProto, -62.0, -35, 0.3, 5.5, 18);
      placeLandmark(segmentGroupA, zonesA, mountainProto, 60.0, 72, -0.4, 5.0, 16);

      // 第二段 S 形古道建筑群（全部位于平缓台地 |dx| ∈ [15, 22]，基底四角最低点再下沉 -1.2）
      placeLandmark(segmentGroupB, zonesB, wallTowersProto, 19.2, -96, 0.0, 1.2, 10);
      placeLandmark(segmentGroupB, zonesB, wallProto, 20.2, -82, -0.02, 1.2, 8);
      placeLandmark(segmentGroupB, zonesB, towerProto, -18.5, -36, 0.05, 1.2, 9);
      placeLandmark(segmentGroupB, zonesB, houseProto, -16.8, 38, -0.04, 1.2, 8);
      placeLandmark(segmentGroupB, zonesB, templeProto, 19.8, 92, 0.06, 1.2, 10);
      placeLandmark(segmentGroupB, zonesB, windmillProto, 21.2, -14, -0.08, 1.2, 10);
      placeLandmark(segmentGroupB, zonesB, castleProto, -21.5, 64, 0.05, 1.2, 13);

      // 第二段同素材库远景低模山峰点缀
      placeLandmark(segmentGroupB, zonesB, mountainsProto, 64.0, -45, -0.25, 5.5, 18);
      placeLandmark(segmentGroupB, zonesB, mountainProto, -58.0, -98, 0.35, 5.0, 16);

      const isBlockedByLandmark = (
        zones: readonly FootprintZone[],
        x: number,
        z: number
      ) => {
        for (let i = 0; i < zones.length; i++) {
          const dx = x - zones[i].x;
          const dz = z - zones[i].z;
          if (dx * dx + dz * dz < zones[i].r * zones[i].r) return true;
        }
        return false;
      };

      // 4c. 沿 S 形弯道同步铺设自然植被（近景路缘层 |dx|∈[8.5,16] + 中景直立混排林带 |dx|∈[15,42]）
      const scatterNatureOnSegment = (
        seg: THREE.Group,
        zones: readonly FootprintZone[],
        seed: number
      ) => {
        const rng = createSeededRandom(seed);

        // 近景路缘层：草丛（|dx| ∈ [8.5, 15.2]）
        if (grassVariants.length > 0) {
          for (let i = 0; i < 42; i++) {
            const side = i % 2 === 0 ? -1 : 1;
            const dx = side * (8.5 + rng() * 6.7);
            const z = (rng() - 0.5) * (SEGMENT_LENGTH - 10);
            const x = getRoadCenterX(z) + dx;
            if (isBlockedByLandmark(zones, x, z)) continue;
            const y = Math.max(ROAD_Y, computeValleyHeight(dx, z)) - 0.12;
            const proto = grassVariants[Math.floor(rng() * grassVariants.length)];
            const inst = proto.clone(true);
            inst.position.set(x, y, z);
            inst.rotation.y = rng() * Math.PI * 2;
            inst.scale.multiplyScalar(0.8 + rng() * 0.65);
            seg.add(inst);
          }
        }

        // 近景路缘层：灌木丛（|dx| ∈ [9.2, 16.0]，底部统一额外下沉 -0.8 稳稳扎根）
        if (bushVariants.length > 0) {
          for (let i = 0; i < 24; i++) {
            const side = i % 2 === 0 ? -1 : 1;
            const dx = side * (9.2 + rng() * 6.8);
            const z = (rng() - 0.5) * (SEGMENT_LENGTH - 12);
            const x = getRoadCenterX(z) + dx;
            if (isBlockedByLandmark(zones, x, z)) continue;
            const y = computeValleyHeight(dx, z) - 0.8;
            const proto = bushVariants[Math.floor(rng() * bushVariants.length)];
            const inst = proto.clone(true);
            inst.position.set(x, y, z);
            inst.rotation.y = rng() * Math.PI * 2;
            inst.scale.multiplyScalar(0.85 + rng() * 0.7);
            seg.add(inst);
          }
        }

        // 近景路缘层：野花簇（|dx| ∈ [8.6, 14.6]）
        if (flowerVariants.length > 0) {
          for (let i = 0; i < 22; i++) {
            const side = i % 2 === 0 ? -1 : 1;
            const dx = side * (8.6 + rng() * 6.0);
            const z = (rng() - 0.5) * (SEGMENT_LENGTH - 12);
            const x = getRoadCenterX(z) + dx;
            if (isBlockedByLandmark(zones, x, z)) continue;
            const y = Math.max(ROAD_Y, computeValleyHeight(dx, z)) - 0.12;
            const proto = flowerVariants[Math.floor(rng() * flowerVariants.length)];
            const inst = proto.clone(true);
            inst.position.set(x, y, z);
            inst.rotation.y = rng() * Math.PI * 2;
            inst.scale.multiplyScalar(0.75 + rng() * 0.55);
            seg.add(inst);
          }
        }

        // 近景路缘层：路边风化石块（|dx| ∈ [8.8, 16.0]，底部统一额外下沉 -0.8 稳稳扎根）
        if (rockVariants.length > 0) {
          for (let i = 0; i < 20; i++) {
            const side = i % 2 === 0 ? -1 : 1;
            const dx = side * (8.8 + rng() * 7.2);
            const z = (rng() - 0.5) * (SEGMENT_LENGTH - 12);
            const x = getRoadCenterX(z) + dx;
            if (isBlockedByLandmark(zones, x, z)) continue;
            const y = computeValleyHeight(dx, z) - 0.8;
            const proto = rockVariants[Math.floor(rng() * rockVariants.length)];
            const inst = proto.clone(true);
            inst.position.set(x, y, z);
            inst.rotation.set(
              (rng() - 0.5) * 0.12,
              rng() * Math.PI * 2,
              (rng() - 0.5) * 0.12
            );
            inst.scale.multiplyScalar(0.75 + rng() * 0.85);
            seg.add(inst);
          }
        }

        // 中景成林层：收拢至缓坡安全带 |dx| ∈ [10.5, 25]（绝不上陡峰），底部统一额外下沉 -0.8 且严格直立倾角 <= 0.05 rad
        if (allForestVariants.length > 0) {
          for (let i = 0; i < 42; i++) {
            const side = i % 2 === 0 ? -1 : 1;
            const dx = side * (10.5 + rng() * 14.5);
            const z = (rng() - 0.5) * (SEGMENT_LENGTH - 14);
            const x = getRoadCenterX(z) + dx;
            if (isBlockedByLandmark(zones, x, z)) continue;
            const y = computeValleyHeight(dx, z) - 0.8;
            const proto =
              allForestVariants[Math.floor(rng() * allForestVariants.length)];
            const inst = proto.clone(true);
            inst.position.set(x, y, z);
            inst.rotation.set(
              (rng() - 0.5) * 0.06,
              rng() * Math.PI * 2,
              (rng() - 0.5) * 0.06
            );
            inst.scale.multiplyScalar(0.78 + rng() * 0.72);
            seg.add(inst);
          }
        }
      };

      scatterNatureOnSegment(segmentGroupA, zonesA, 3101);
      scatterNatureOnSegment(segmentGroupB, zonesB, 4202);
    };

    void populateGltfScenery();

    // 5. 精简高空星空（260 颗、size=1.22、严格限定于高空天幕 y >= 42 且挂在 skyGroup 远景穹顶，绝不遮挡山体与古道）
    const starFieldGeom = new THREE.BufferGeometry();
    const starPositions = new Float32Array(AMBIENT_STAR_COUNT * 3);
    const starColors = new Float32Array(AMBIENT_STAR_COUNT * 3);
    const rand = createSeededRandom(20261206);

    for (let i = 0; i < AMBIENT_STAR_COUNT; i++) {
      const az = rand() * Math.PI * 2;
      const horizDist = 115 + rand() * 165;
      const sx = Math.cos(az) * horizDist;
      const sz = Math.sin(az) * horizDist;
      const sy = 48 + Math.pow(rand(), 0.85) * 145; // 严格 y >= 48 >= 42，位于远景高空
      starPositions[i * 3] = sx;
      starPositions[i * 3 + 1] = sy;
      starPositions[i * 3 + 2] = sz;

      const tint = rand();
      if (tint < 0.35) {
        starColors[i * 3] = 1.0;
        starColors[i * 3 + 1] = 0.92;
        starColors[i * 3 + 2] = 0.78;
      } else if (tint < 0.75) {
        starColors[i * 3] = 0.8;
        starColors[i * 3 + 1] = 0.9;
        starColors[i * 3 + 2] = 1.0;
      } else {
        starColors[i * 3] = 0.95;
        starColors[i * 3 + 1] = 0.97;
        starColors[i * 3 + 2] = 1.0;
      }
    }

    starFieldGeom.setAttribute(
      "position",
      new THREE.BufferAttribute(starPositions, 3)
    );
    starFieldGeom.setAttribute(
      "color",
      new THREE.BufferAttribute(starColors, 3)
    );
    const starFieldMat = new THREE.PointsMaterial({
      size: 1.22,
      map: glowTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.6,
      blending: THREE.AdditiveBlending,
      fog: false,
      depthWrite: false,
      sizeAttenuation: true,
    });
    trackedGeometries.push(starFieldGeom);
    trackedMaterials.push(starFieldMat);
    const highSkyStars = new THREE.Points(starFieldGeom, starFieldMat);
    highSkyStars.renderOrder = -7;
    skyGroup.add(highSkyStars);

    // 7. 温润精致香槟金探索光团
    const wispGroup = new THREE.Group();
    const wispCoreMat = new THREE.MeshBasicMaterial({ color: 0xfff3d4 });
    const wispCore = new THREE.Mesh(starSphereGeom, wispCoreMat);
    wispCore.scale.setScalar(0.2);
    wispGroup.add(wispCore);

    const wispInnerHaloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffe8b6,
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wispInnerHalo = new THREE.Sprite(wispInnerHaloMat);
    wispInnerHalo.scale.set(1.3, 1.3, 1);
    wispGroup.add(wispInnerHalo);

    const wispMidHaloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xf2c272,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wispMidHalo = new THREE.Sprite(wispMidHaloMat);
    wispMidHalo.scale.set(2.9, 2.9, 1);
    wispGroup.add(wispMidHalo);

    const wispOuterHaloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xdca25a,
      transparent: true,
      opacity: 0.11,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wispOuterHalo = new THREE.Sprite(wispOuterHaloMat);
    wispOuterHalo.scale.set(5.2, 5.2, 1);
    wispGroup.add(wispOuterHalo);

    const wispLight = new THREE.PointLight(0xffcb78, 34, 72, 1.45);
    wispGroup.add(wispLight);
    scene.add(wispGroup);
    trackedMaterials.push(
      wispCoreMat,
      wispInnerHaloMat,
      wispMidHaloMat,
      wispOuterHaloMat
    );

    // 8. 下一颗待踩星辰柔和呼吸光环
    const targetRingMat = new THREE.SpriteMaterial({
      map: ringTex,
      color: 0xffe2a2,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const targetRing = new THREE.Sprite(targetRingMat);
    targetRing.visible = false;
    scene.add(targetRing);

    const targetInnerRingMat = new THREE.SpriteMaterial({
      map: ringTex,
      color: 0xfff5dc,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const targetInnerRing = new THREE.Sprite(targetInnerRingMat);
    targetInnerRing.visible = false;
    scene.add(targetInnerRing);
    trackedMaterials.push(targetRingMat, targetInnerRingMat);

    // 9. 轻盈通透的两头渐细香槟金丝绸拖尾
    const trailPositions = new Float32Array(TRAIL_POINTS * 2 * 3);
    const trailColors = new Float32Array(TRAIL_POINTS * 2 * 3);
    const trailIndices: number[] = [];
    for (let i = 0; i < TRAIL_POINTS - 1; i++) {
      const a = i * 2;
      trailIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const trailGeom = new THREE.BufferGeometry();
    trailGeom.setAttribute(
      "position",
      new THREE.BufferAttribute(trailPositions, 3)
    );
    trailGeom.setAttribute("color", new THREE.BufferAttribute(trailColors, 3));
    trailGeom.setIndex(trailIndices);
    const trailMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.44,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    trackedGeometries.push(trailGeom);
    trackedMaterials.push(trailMat);
    const trailMesh = new THREE.Mesh(trailGeom, trailMat);
    trailMesh.frustumCulled = false;
    scene.add(trailMesh);

    const trailHistory: THREE.Vector3[] = Array.from(
      { length: TRAIL_POINTS },
      () => new THREE.Vector3(0, 10, 20)
    );

    // 10. 预建 3 盏复用烟花 PointLight 灯池（空闲 intensity = 0）
    const fireworkLightPool: PooledFireworkLight[] = [];
    for (let i = 0; i < FIREWORK_LIGHT_POOL_SIZE; i++) {
      const ptLight = new THREE.PointLight(0xffd788, 0, 100, 1.4);
      scene.add(ptLight);
      fireworkLightPool.push({
        light: ptLight,
        age: 0,
        duration: 0.65,
        peakIntensity: 0,
        active: false,
      });
    }
    let nextLightCursor = 0;

    // 11. 清晰凌厉的 3D 物理烟花：LineSegments 火花线束 + 小尺寸高锐度火花尖端
    const fwLinePositions = new Float32Array(MAX_FIREWORK_PARTICLES * 2 * 3);
    const fwLineColors = new Float32Array(MAX_FIREWORK_PARTICLES * 2 * 3);
    const fwTipPositions = new Float32Array(MAX_FIREWORK_PARTICLES * 3);
    const fwTipColors = new Float32Array(MAX_FIREWORK_PARTICLES * 3);

    const fwParticles: FireworkParticle[] = Array.from(
      { length: MAX_FIREWORK_PARTICLES },
      () => ({
        active: false,
        age: 0,
        life: 1,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        drag: 0.94,
        gravity: 9,
        r: 1,
        g: 0.9,
        b: 0.7,
        glitter: false,
        glitterPhase: 0,
      })
    );
    let fwWriteCursor = 0;
    let fwPaletteIndex = 0;
    for (let i = 0; i < MAX_FIREWORK_PARTICLES; i++) {
      fwTipPositions[i * 3 + 1] = -9999;
      fwLinePositions[i * 6 + 1] = -9999;
      fwLinePositions[i * 6 + 4] = -9999;
    }

    const fwLineGeom = new THREE.BufferGeometry();
    fwLineGeom.setAttribute(
      "position",
      new THREE.BufferAttribute(fwLinePositions, 3)
    );
    fwLineGeom.setAttribute(
      "color",
      new THREE.BufferAttribute(fwLineColors, 3)
    );
    const fwLineMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const fwLines = new THREE.LineSegments(fwLineGeom, fwLineMat);
    fwLines.frustumCulled = false;
    scene.add(fwLines);

    const fwTipGeom = new THREE.BufferGeometry();
    fwTipGeom.setAttribute(
      "position",
      new THREE.BufferAttribute(fwTipPositions, 3)
    );
    fwTipGeom.setAttribute("color", new THREE.BufferAttribute(fwTipColors, 3));
    const fwTipMat = new THREE.PointsMaterial({
      size: 0.92,
      map: sparkTipTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const fwTips = new THREE.Points(fwTipGeom, fwTipMat);
    fwTips.frustumCulled = false;
    scene.add(fwTips);

    trackedGeometries.push(fwLineGeom, fwTipGeom);
    trackedMaterials.push(fwLineMat, fwTipMat);

    rebuildSongStars(scene, notes, totalBeats, countinBeats);

    let elapsedTime = 0;

    const triggerFireworkBurst = (
      origin: THREE.Vector3,
      hasHarmony: boolean,
      kind: "hit" | "auto" | "tap"
    ) => {
      const palette =
        FIREWORK_PALETTES[fwPaletteIndex % FIREWORK_PALETTES.length];
      fwPaletteIndex += 1;

      const slot = fireworkLightPool[nextLightCursor];
      nextLightCursor = (nextLightCursor + 1) % FIREWORK_LIGHT_POOL_SIZE;
      slot.light.position.copy(origin);
      slot.light.color.setHex(kind === "auto" ? 0x8bbef8 : palette.lightHex);
      slot.age = 0;
      slot.duration =
        kind === "hit" ? (hasHarmony ? 0.8 : 0.64) : kind === "auto" ? 0.36 : 0.24;
      slot.peakIntensity =
        kind === "hit" ? (hasHarmony ? 92 : 66) : kind === "auto" ? 20 : 14;
      slot.light.intensity = slot.peakIntensity;
      slot.active = true;

      const count =
        kind === "hit" ? (hasHarmony ? 60 : 42) : kind === "auto" ? 14 : 10;
      const baseSpeed = kind === "hit" ? (hasHarmony ? 21.0 : 16.8) : 9.0;

      for (let i = 0; i < count; i++) {
        const p = fwParticles[fwWriteCursor];
        fwWriteCursor = (fwWriteCursor + 1) % MAX_FIREWORK_PARTICLES;

        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        const speed = baseSpeed * (0.45 + 0.65 * Math.cbrt(Math.random()));
        const sinPhi = Math.sin(phi);

        p.active = true;
        p.age = 0;
        p.life =
          (kind === "hit" ? (hasHarmony ? 1.25 : 1.02) : 0.56) +
          Math.random() * 0.42;
        p.x = origin.x;
        p.y = origin.y;
        p.z = origin.z;
        p.vx = sinPhi * Math.cos(theta) * speed;
        p.vy = Math.cos(phi) * speed + (kind === "hit" ? 3.4 : 1.2);
        p.vz = sinPhi * Math.sin(theta) * speed;
        p.drag = 0.935 + Math.random() * 0.024;
        p.gravity = 10.2 + Math.random() * 3.8;

        const col =
          palette.colors[Math.floor(Math.random() * palette.colors.length)];
        p.r = col[0];
        p.g = col[1];
        p.b = col[2];
        p.glitter = kind === "hit" && Math.random() < 0.58;
        p.glitterPhase = Math.random() * Math.PI * 2;
      }
    };

    const wispPos = new THREE.Vector3(0, 10, 16);
    const wispTarget = new THREE.Vector3(0, 10, 16);
    const wispLookAhead = new THREE.Vector3(0, 10, -10);
    const camTarget = new THREE.Vector3(0, 13.5, 32);
    const camLookTarget = new THREE.Vector3(0, 10, -10);
    const smoothedLookTarget = new THREE.Vector3(0, 10, -10);
    const tangentVec = new THREE.Vector3();
    const toCamVec = new THREE.Vector3();
    const sideVec = new THREE.Vector3();

    let idleFlightBeat = 0;
    let atmospherePhase = 0;
    let lastNow = performance.now();
    let rafId: number | null = null;
    let hasSnappedInitial = false;

    const handleResize = () => {
      const nextW = container.clientWidth || window.innerWidth;
      const nextH = container.clientHeight || window.innerHeight;
      if (nextW <= 0 || nextH <= 0) return;
      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(nextW, nextH);
    };

    window.addEventListener("resize", handleResize);

    const animate = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      elapsedTime += dt;

      const activeStatus = statusRef.current;
      const beat = currentBeatRef.current;
      const songData = songObjectsRef.current;
      const { waypoints, notePositions, starCores, starHalos, starFadeScales } =
        songData;

      if (activeStatus === "idle" || activeStatus === "completed") {
        idleFlightBeat += dt * 0.65;
        const cruiseZ = -idleFlightBeat * UNITS_PER_BEAT;
        const lookZ = cruiseZ - 26;
        wispTarget.set(
          getRoadCenterX(cruiseZ) + Math.sin(now * 0.00048) * 3.4,
          10.4 + Math.sin(now * 0.00072) * 1.5,
          cruiseZ
        );
        wispLookAhead.set(
          getRoadCenterX(lookZ) + Math.sin((now + 1200) * 0.00048) * 3.4,
          10.4 + Math.sin((now + 1200) * 0.00072) * 1.5,
          lookZ
        );
      } else {
        idleFlightBeat = Math.max(0, beat);
        sampleFlightPosition(waypoints, beat, wispTarget);
        sampleFlightPosition(waypoints, beat + 1.5, wispLookAhead);
      }

      if (!hasSnappedInitial || wispPos.distanceTo(wispTarget) > 60) {
        wispPos.copy(wispTarget);
        for (let i = 0; i < TRAIL_POINTS; i++) {
          const tz = wispPos.z + (TRAIL_POINTS - 1 - i) * 0.35;
          const relDx = clamp(
            wispPos.x - getRoadCenterX(wispPos.z),
            -SAFE_CORRIDOR_MAX_DX,
            SAFE_CORRIDOR_MAX_DX
          );
          trailHistory[i].set(getRoadCenterX(tz) + relDx, wispPos.y, tz);
        }
        const initCamZ = wispPos.z + 16.0;
        const initDx = clamp(
          wispPos.x - getRoadCenterX(wispPos.z),
          -SAFE_CORRIDOR_MAX_DX,
          SAFE_CORRIDOR_MAX_DX
        );
        const initCamY = clamp(12.2 + (wispPos.y - 10.5) * 0.28, 10.4, 14.4);
        camera.position.set(
          getRoadCenterX(initCamZ) + initDx * 0.45,
          initCamY,
          initCamZ
        );
        smoothedLookTarget.set(
          getRoadCenterX(wispPos.z - 28) + initDx * 0.25,
          clamp(10.0 + (wispPos.y - 10.5) * 0.22, 8.8, 11.8),
          wispPos.z - 28
        );
        hasSnappedInitial = true;
      } else {
        wispPos.lerp(wispTarget, 1 - Math.exp(-16 * dt));
      }

      // 严格约束探索光团在古道上方 |dx| <= 5.5 内，过弯全程零穿模
      const wispCenterX = getRoadCenterX(wispPos.z);
      const wispDx = clamp(
        wispPos.x - wispCenterX,
        -SAFE_CORRIDOR_MAX_DX,
        SAFE_CORRIDOR_MAX_DX
      );
      wispPos.x = wispCenterX + wispDx;
      wispPos.y = clamp(wispPos.y, SAFE_CORRIDOR_MIN_Y, SAFE_CORRIDOR_MAX_Y);

      wispGroup.position.copy(wispPos);
      const wispBreath = 0.94 + 0.06 * Math.sin(now * 0.005);
      wispInnerHalo.scale.set(1.3 * wispBreath, 1.3 * wispBreath, 1);
      wispMidHalo.scale.set(2.9 * wispBreath, 2.9 * wispBreath, 1);
      wispOuterHalo.scale.set(5.2 * wispBreath, 5.2 * wispBreath, 1);
      wispLight.intensity = 32 + 4 * Math.sin(now * 0.0045);

      if (activeStatus !== "paused") {
        for (let i = 0; i < TRAIL_POINTS - 1; i++) {
          trailHistory[i].copy(trailHistory[i + 1]);
        }
        trailHistory[TRAIL_POINTS - 1].copy(wispPos);
      }

      // 锁定绝对水平面防晕 3D：无 banking roll，放缓横向与上下阻尼、大幅收敛音高俯仰，仅保留顺弯平稳水平转向
      const nextCamZ = wispPos.z + 16.0;
      camTarget.set(
        getRoadCenterX(nextCamZ) + clamp(wispDx * 0.42, -3.2, 3.2),
        clamp(12.2 + (wispPos.y - 10.5) * 0.28, 10.4, 14.4),
        nextCamZ
      );
      const dampX = 1 - Math.exp(-3.0 * dt);
      const dampY = 1 - Math.exp(-2.1 * dt);
      const dampZ = 1 - Math.exp(-5.2 * dt);
      camera.position.x += (camTarget.x - camera.position.x) * dampX;
      camera.position.y += (camTarget.y - camera.position.y) * dampY;
      camera.position.z += (camTarget.z - camera.position.z) * dampZ;

      const curCamCenterX = getRoadCenterX(camera.position.z);
      camera.position.x =
        curCamCenterX +
        clamp(camera.position.x - curCamCenterX, -5.5, 5.5);

      const lookZ = wispPos.z - 28;
      const lookAheadDx = clamp(
        wispLookAhead.x - getRoadCenterX(wispLookAhead.z),
        -SAFE_CORRIDOR_MAX_DX,
        SAFE_CORRIDOR_MAX_DX
      );
      camLookTarget.set(
        getRoadCenterX(lookZ) + clamp(wispDx * 0.2 + lookAheadDx * 0.28, -3.0, 3.0),
        clamp(
          10.0 + (wispPos.y - 10.5) * 0.16 + (wispLookAhead.y - 10.5) * 0.12,
          8.8,
          11.8
        ),
        lookZ
      );
      const lookDampXZ = 1 - Math.exp(-4.2 * dt);
      const lookDampY = 1 - Math.exp(-2.2 * dt);
      smoothedLookTarget.x += (camLookTarget.x - smoothedLookTarget.x) * lookDampXZ;
      smoothedLookTarget.y += (camLookTarget.y - smoothedLookTarget.y) * lookDampY;
      smoothedLookTarget.z += (camLookTarget.z - smoothedLookTarget.z) * lookDampXZ;

      camera.up.set(0, 1, 0);
      camera.lookAt(smoothedLookTarget);

      // 4 阶段氛围流转
      let targetProgress: number;
      if (activeStatus === "idle" || activeStatus === "completed") {
        atmospherePhase += dt * 0.018;
        targetProgress = 0.5 - 0.5 * Math.cos(atmospherePhase * Math.PI * 2);
      } else {
        targetProgress = clamp(beat / Math.max(12, totalBeatsRef.current), 0, 1);
      }

      const scaled = targetProgress * (atmospheres.length - 1);
      const idxA = Math.min(atmospheres.length - 1, Math.floor(scaled));
      const idxB = Math.min(atmospheres.length - 1, idxA + 1);
      const frac = scaled - idxA;
      const palA = atmospheres[idxA];
      const palB = atmospheres[idxB];
      const atmoLerp = 1 - Math.exp(-1.6 * dt);

      curZenith.lerp(tmpColor.copy(palA.zenith).lerp(palB.zenith, frac), atmoLerp);
      curMidSky.lerp(tmpColor.copy(palA.midSky).lerp(palB.midSky, frac), atmoLerp);
      curHorizon.lerp(tmpColor.copy(palA.horizon).lerp(palB.horizon, frac), atmoLerp);
      curFog.lerp(tmpColor.copy(palA.fog).lerp(palB.fog, frac), atmoLerp);
      curMoonTint.lerp(tmpColor.copy(palA.moonTint).lerp(palB.moonTint, frac), atmoLerp);
      curAuroraA.lerp(tmpColor.copy(palA.auroraA).lerp(palB.auroraA, frac), atmoLerp);
      curAuroraB.lerp(tmpColor.copy(palA.auroraB).lerp(palB.auroraB, frac), atmoLerp);
      curHemiSky.lerp(tmpColor.copy(palA.hemiSky).lerp(palB.hemiSky, frac), atmoLerp);

      fog.color.copy(curFog);
      (scene.background as THREE.Color).copy(curFog);
      hemiLight.color.copy(curHemiSky);
      moonBackLight.color.copy(curMoonTint);
      moonHaloMat.color.copy(curMoonTint);
      tmpColor.copy(curHorizon).lerp(curMoonTint, 0.3);

      skyGroup.position.set(camera.position.x, 0, camera.position.z);
      for (let i = 0; i < auroraLayers.length; i++) {
        const layer = auroraLayers[i];
        const t = now * 0.001 * layer.speed + layer.phase;
        layer.mesh.position.x = layer.baseX + Math.sin(t) * 18;
        layer.mesh.position.y = layer.baseY + Math.cos(t * 0.7) * 4.5;
        layer.mat.color.copy(layer.useB ? curAuroraB : curAuroraA);
      }

      // 更新轻盈香槟金丝绸拖尾
      const tPosAttr = trailGeom.attributes.position as THREE.BufferAttribute;
      const tColAttr = trailGeom.attributes.color as THREE.BufferAttribute;
      for (let i = 0; i < TRAIL_POINTS; i++) {
        const curr = trailHistory[i];
        const prevPt = trailHistory[Math.max(0, i - 1)];
        const nextPt = trailHistory[Math.min(TRAIL_POINTS - 1, i + 1)];
        tangentVec.subVectors(nextPt, prevPt);
        if (tangentVec.lengthSq() < 1e-6) tangentVec.set(0, 0, -1);
        else tangentVec.normalize();
        toCamVec.subVectors(camera.position, curr).normalize();
        sideVec.crossVectors(tangentVec, toCamVec);
        if (sideVec.lengthSq() < 1e-6) sideVec.set(1, 0, 0);
        else sideVec.normalize();

        const u = i / (TRAIL_POINTS - 1);
        const headTaper =
          u > 0.82 ? 1 - 0.85 * Math.pow((u - 0.82) / 0.18, 1.45) : 1;
        const halfW = 0.2 * Math.pow(u, 1.7) * headTaper;
        const lum = Math.pow(u, 1.55) * (u > 0.88 ? 1 - (u - 0.88) * 5.0 : 1);

        const vIdx = i * 2;
        tPosAttr.setXYZ(
          vIdx,
          curr.x - sideVec.x * halfW,
          curr.y - sideVec.y * halfW,
          curr.z - sideVec.z * halfW
        );
        tPosAttr.setXYZ(
          vIdx + 1,
          curr.x + sideVec.x * halfW,
          curr.y + sideVec.y * halfW,
          curr.z + sideVec.z * halfW
        );

        const r = lum * (0.9 + 0.06 * u);
        const g = lum * (0.7 + 0.16 * u);
        const b = lum * (0.38 + 0.32 * u);
        tColAttr.setXYZ(vIdx, r, g, b);
        tColAttr.setXYZ(vIdx + 1, r, g, b);
      }
      tPosAttr.needsUpdate = true;
      tColAttr.needsUpdate = true;

      // 两段峡谷按 baseSlot 奇偶位交替固定接力（兼容负数），眼前段纹丝不动，只将镜头背后段搬到远方雾外
      const baseSlot = Math.floor(
        (camera.position.z + SEGMENT_LENGTH * 0.5 + 28) / SEGMENT_LENGTH
      );
      const isEven = (baseSlot & 1) === 0;
      segmentGroupA.position.z =
        (isEven ? baseSlot : baseSlot - 1) * SEGMENT_LENGTH;
      segmentGroupB.position.z =
        (isEven ? baseSlot - 1 : baseSlot) * SEGMENT_LENGTH;

      // 薄雾近相机 < 34 平滑淡出隐藏
      for (let i = 0; i < mistEntries.length; i++) {
        const m = mistEntries[i];
        m.sprite.position.x =
          m.baseX + Math.sin(now * 0.001 * m.driftSpeed + m.phase) * m.driftAmp;
        const parentZ = m.sprite.parent ? m.sprite.parent.position.z : 0;
        const distToCam = Math.hypot(
          m.sprite.position.x - camera.position.x,
          m.sprite.position.y - camera.position.y,
          m.sprite.position.z + parentZ - camera.position.z
        );
        if (distToCam < 18) {
          m.sprite.visible = false;
        } else {
          m.sprite.visible = true;
          m.material.opacity = m.baseOpacity * clamp((distToCam - 18) / 16, 0, 1);
          m.material.color.copy(tmpColor);
        }
      }

      for (let e = 0; e < fireflyEntries.length; e++) {
        const entry = fireflyEntries[e];
        const posAttr = entry.geometry.attributes.position as THREE.BufferAttribute;
        const baseY = entry.baseY;
        const phases = entry.phases;
        for (let i = 0; i < baseY.length; i++) {
          posAttr.setY(i, baseY[i] + Math.sin(elapsedTime * 1.2 + phases[i]) * 0.45);
        }
        posAttr.needsUpdate = true;
      }



      const queue = burstQueueRef.current;
      while (queue.length > 0) {
        const evt = queue.shift();
        if (!evt) break;
        const origin =
          evt.noteIndex !== null && notePositions[evt.noteIndex]
            ? notePositions[evt.noteIndex]
            : wispPos;
        triggerFireworkBurst(origin, evt.hasHarmony, evt.kind);
      }

      // 曲谱 3D 星辰更新 + 命中/飞过/近相机自动淡隐
      const activeNotes = songData.notes;
      const states = noteStatesRef.current;
      const nextIdx = nextPendingIndexRef.current;

      for (let i = 0; i < starCores.length; i++) {
        const st = states[i] ?? "pending";
        const core = starCores[i];
        const halo = starHalos[i];
        const pos = notePositions[i];
        const isHarmony = activeNotes[i]?.hasHarmony ?? false;

        const distAheadOfCam = camera.position.z - pos.z;
        const passedWisp =
          activeStatus !== "idle" &&
          activeStatus !== "completed" &&
          pos.z > wispPos.z + 2.2;

        if (distAheadOfCam < 7.5) {
          core.visible = false;
          halo.visible = false;
          starFadeScales[i] = 0;
          continue;
        }

        if (st !== "pending" || passedWisp) {
          const nextFade = Math.max(0, starFadeScales[i] - dt * 5.6);
          starFadeScales[i] = nextFade;
          if (nextFade <= 0.02) {
            core.visible = false;
            halo.visible = false;
          } else {
            core.visible = true;
            halo.visible = true;
            core.scale.setScalar((isHarmony ? 0.44 : 0.3) * nextFade);
            halo.scale.setScalar(
              (isHarmony ? 3.8 : 2.6) * (0.4 + 0.6 * nextFade)
            );
            halo.material.opacity = nextFade * 0.68;
          }
        } else {
          starFadeScales[i] = 1;
          core.visible = true;
          halo.visible = true;

          const nearClipFade = clamp((distAheadOfCam - 7.5) / 4.5, 0, 1);
          const isNext =
            i === nextIdx &&
            activeStatus !== "idle" &&
            activeStatus !== "completed";
          const pulse = 0.88 + 0.14 * Math.sin(now * 0.0045 + i * 0.9);
          core.scale.setScalar(
            (isHarmony ? 0.44 : 0.3) *
              (isNext ? 1.32 * pulse : pulse) *
              nearClipFade
          );
          halo.material.opacity =
            (isNext ? 0.92 : isHarmony ? 0.78 : 0.64) * nearClipFade;
          halo.scale.setScalar(
            (isHarmony ? 3.8 : 2.6) *
              (isNext ? 1.48 * pulse : pulse) *
              nearClipFade
          );
        }
      }

      if (
        activeStatus !== "idle" &&
        activeStatus !== "completed" &&
        nextIdx >= 0 &&
        nextIdx < notePositions.length &&
        (states[nextIdx] ?? "pending") === "pending"
      ) {
        const nextPos = notePositions[nextIdx];
        const distAhead = camera.position.z - nextPos.z;
        const deltaBeat = (activeNotes[nextIdx]?.beatTime ?? 0) - beat;

        if (distAhead >= 7.5 && deltaBeat <= 3.6 && deltaBeat >= -0.35) {
          targetRing.visible = true;
          targetRing.position.copy(nextPos);
          const approach = clamp(deltaBeat / 3.6, 0, 1);
          const breath = 0.92 + 0.08 * Math.sin(now * 0.008);
          const outerScale = (3.0 + approach * 7.4) * breath;
          targetRing.scale.set(outerScale, outerScale, 1);
          targetRingMat.opacity = clamp(
            (1 - Math.abs(approach - 0.12) * 0.72) * 0.9,
            0.22,
            0.92
          );

          if (deltaBeat <= 1.2) {
            targetInnerRing.visible = true;
            targetInnerRing.position.copy(nextPos);
            const innerT = clamp(deltaBeat / 1.2, 0, 1);
            const innerScale = 2.2 + innerT * 3.6;
            targetInnerRing.scale.set(innerScale, innerScale, 1);
            targetInnerRingMat.opacity = (1 - innerT * 0.45) * 0.9;
          } else {
            targetInnerRing.visible = false;
          }
        } else {
          targetRing.visible = false;
          targetInnerRing.visible = false;
        }
      } else {
        targetRing.visible = false;
        targetInnerRing.visible = false;
      }

      for (let i = 0; i < fireworkLightPool.length; i++) {
        const slot = fireworkLightPool[i];
        if (!slot.active) continue;
        slot.age += dt;
        if (slot.age >= slot.duration) {
          slot.active = false;
          slot.light.intensity = 0;
        } else {
          slot.light.intensity =
            slot.peakIntensity * Math.pow(1 - slot.age / slot.duration, 2.0);
        }
      }

      // 更新清晰凌厉的 3D 物理烟花火花线束（LineSegments）+ 锐利尖端（Points size=0.92）
      const linePosAttr = fwLineGeom.attributes.position as THREE.BufferAttribute;
      const lineColAttr = fwLineGeom.attributes.color as THREE.BufferAttribute;
      const tipPosAttr = fwTipGeom.attributes.position as THREE.BufferAttribute;
      const tipColAttr = fwTipGeom.attributes.color as THREE.BufferAttribute;
      const dragPow = dt * 60;
      let anyFwActive = false;

      for (let i = 0; i < MAX_FIREWORK_PARTICLES; i++) {
        const p = fwParticles[i];
        if (!p.active) continue;
        anyFwActive = true;
        p.age += dt;

        if (p.age >= p.life) {
          p.active = false;
          tipPosAttr.setXYZ(i, 0, -9999, 0);
          tipColAttr.setXYZ(i, 0, 0, 0);
          linePosAttr.setXYZ(i * 2, 0, -9999, 0);
          linePosAttr.setXYZ(i * 2 + 1, 0, -9999, 0);
          lineColAttr.setXYZ(i * 2, 0, 0, 0);
          lineColAttr.setXYZ(i * 2 + 1, 0, 0, 0);
          continue;
        }

        const damp = Math.pow(p.drag, dragPow);
        p.vx *= damp;
        p.vy = p.vy * damp - p.gravity * dt;
        p.vz *= damp;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;

        const t = p.age / p.life;
        let alpha = Math.pow(1 - t, 1.32);
        if (p.glitter && t > 0.48) {
          alpha *= Math.sin(p.age * 26 + p.glitterPhase) > 0.25 ? 1.55 : 0.35;
        }

        const tailScale = 0.068;
        linePosAttr.setXYZ(i * 2, p.x, p.y, p.z);
        linePosAttr.setXYZ(
          i * 2 + 1,
          p.x - p.vx * tailScale,
          p.y - p.vy * tailScale,
          p.z - p.vz * tailScale
        );

        const hr = clamp(p.r * alpha, 0, 1);
        const hg = clamp(p.g * alpha, 0, 1);
        const hb = clamp(p.b * alpha, 0, 1);
        lineColAttr.setXYZ(i * 2, hr, hg, hb);
        lineColAttr.setXYZ(i * 2 + 1, hr * 0.12, hg * 0.08, hb * 0.06);

        tipPosAttr.setXYZ(i, p.x, p.y, p.z);
        tipColAttr.setXYZ(i, hr, hg, hb);
      }
      if (anyFwActive) {
        linePosAttr.needsUpdate = true;
        lineColAttr.needsUpdate = true;
        tipPosAttr.needsUpdate = true;
        tipColAttr.needsUpdate = true;
      }

      renderer.render(scene, camera);
      rafId = window.requestAnimationFrame(animate);
    };

    rafId = window.requestAnimationFrame(animate);

    return () => {
      isDisposed = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener("resize", handleResize);

      const songObj = songObjectsRef.current;
      if (songObj.group) scene.remove(songObj.group);
      for (const g of songObj.disposables.geometries) g.dispose();
      for (const m of songObj.disposables.materials) m.dispose();
      songObjectsRef.current = {
        group: null,
        notes: [],
        starCores: [],
        starHalos: [],
        starFadeScales: new Float32Array(0),
        notePositions: [],
        waypoints: [],
        disposables: { geometries: [], materials: [] },
      };

      // 彻底释放 GLTFLoader 加载的全部几何体、材质与贴图
      for (const g of gltfGeometries) g.dispose();
      for (const m of gltfMaterials) m.dispose();
      for (const t of gltfTextures) t.dispose();
      gltfGeometries.clear();
      gltfMaterials.clear();
      gltfTextures.clear();

      for (const g of trackedGeometries) g.dispose();
      for (const m of trackedMaterials) m.dispose();
      for (const t of trackedTextures) t.dispose();

      scene.clear();
      sceneRef.current = null;
      sharedAssetsRef.current = null;

      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    rebuildSongStars(scene, notes, totalBeats, countinBeats);
  }, [notes, totalBeats, countinBeats]);

  return (
    <div
      ref={containerRef}
      role="button"
      tabIndex={-1}
      aria-label="3D 夜谷星海飞行舞台：按任意键或轻触画面踩拍"
      onPointerDown={(e) => {
        if (e.button === 0) {
          e.preventDefault();
          onStageTapRef.current();
        }
      }}
      className="absolute inset-0 h-full w-full cursor-pointer touch-none"
    />
  );
}
