"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Headphones,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
} from "lucide-react";
import { audioEngine, type KeySoundResult } from "@/lib/audioEngine";
import { isJianpuInput, parseJianpuToSong } from "@/lib/jianpuParser";
import {
  getNoteDisplayLabels,
  PIANO_SONGS,
  type PianoSong,
} from "@/lib/pianoSongs";

interface PianoRoomProps {
  onNoteVisual?: (result: KeySoundResult) => void;
}

type StageStatus =
  | "idle"
  | "countin"
  | "playing"
  | "paused"
  | "demo"
  | "completed";
type NoteTriggerState = "pending" | "hit" | "auto";

interface ScheduledNote {
  index: number;
  beatTime: number;
  timeMs: number;
  midi: number;
  lane: number; // 0..7 对应 8 条纵深音轨（左低右高）
  wx: number; // 对应轨道中心的世界 X 坐标
  harmony?: readonly number[];
  hasHarmony: boolean;
  primaryLabel: string;
  secondaryLabel: string;
  normalizedX: number;
}

interface SkyStar {
  x: number; // 0..1
  y: number; // 0..0.28（地平线以上夜空）
  radius: number;
  baseAlpha: number;
  twinkleSpeed: number;
  twinklePhase: number;
  tint: "cool" | "warm" | "white";
}

interface SceneryPine {
  side: -1 | 1;
  wx: number;
  zOffset: number; // 0..SCENERY_LOOP_Z
  height: number; // 世界高度单位
  width: number; // 世界宽度单位
  tiers: 2 | 3;
  shade: number; // 0..1 深浅微差
}

interface SceneryLake {
  side: -1 | 1;
  innerWx: number;
  outerWx: number;
  zStart: number; // 0..SCENERY_LOOP_Z
  zLength: number;
  shimmerPhase: number;
}

interface SceneryLight {
  side: -1 | 1;
  wx: number;
  wy: number;
  zOffset: number;
  radius: number;
  flickerPhase: number;
  hasReflection: boolean;
}

interface SceneryFirefly {
  side: -1 | 1;
  wx: number;
  wy: number;
  zOffset: number;
  swayAmpX: number;
  swayAmpY: number;
  swaySpeed: number;
  phase: number;
  size: number;
}

interface StarburstFlare {
  lane: number;
  wx: number;
  beatTime: number;
  bornAt: number;
  durationMs: number;
  hasHarmony: boolean;
  kind: "hit" | "auto" | "tap";
}

interface PerspectiveRing {
  wx: number;
  beatTime: number;
  bornAt: number;
  durationMs: number;
  maxWorldRadius: number;
  delayMs: number;
  color: "gold" | "blue" | "soft";
}

interface ChainedLightArc {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  ctrlX: number;
  ctrlY: number;
  bornAt: number;
  durationMs: number;
  hasHarmony: boolean;
}

interface FloatingGlyph {
  x: number;
  y: number;
  glyph: "♪" | "♫";
  vy: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  bornAt: number;
  lifeMs: number;
  size: number;
  color: "gold" | "blue";
}

interface LaneFlash {
  lane: number;
  bornAt: number;
  durationMs: number;
  hasHarmony: boolean;
}

interface BurstParticle {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  drag: number;
  size: number;
  bornAt: number;
  lifeMs: number;
  color: string;
  glowColor: string;
}

interface LastHitAnchor {
  x: number;
  y: number;
  timeMs: number;
}

const AI_PROMPT_MIN_LENGTH = 2;
const AI_PROMPT_MAX_LENGTH = 120;

/** 3D 透视投影与舞台常量 */
const HORIZON_Y_RATIO = 0.24; // 地平线位于屏幕上缘约 24%
const JUDGE_Y_RATIO = 0.78; // 近景发光判定带位于屏幕下方约 78%
const LANE_COUNT = 8; // 8 条平行微光纵深轨道（7~9 条区间）
const ROAD_HALF_WIDTH = 4.4; // 音轨大道半宽（世界坐标单位）
const LANE_WIDTH = (ROAD_HALF_WIDTH * 2) / LANE_COUNT;

const Z_JUDGE = 3.2; // 判定带所在 Z 深度（此处透视缩放为 1.0）
const Z_NEAR_CLIP = 1.95; // 近景裁剪面（略低于屏幕底边）
const Z_FOG_START = 14.5; // 远景夜雾开始柔和淡入的 Z 深度
const Z_MAX = 44.0; // 消失点远景最大可视 Z 深度
const Z_UNITS_PER_BEAT = 4.5; // 每拍沿 Z 轴推进的世界深度
const SCENERY_LOOP_Z = Z_MAX - Z_NEAR_CLIP; // 两侧夜景循环深度区间

/** 节奏判定与粒子性能硬上限 */
const COUNTIN_BEATS = 4; // 开曲前 4 拍轻柔预备拍（4 -> 3 -> 2 -> 1）
const HIT_WINDOW_MS = 220; // ±220ms 宽松治愈命中窗口
const AUTO_PLAY_LAG_MS = 180; // 漏拍超过 +180ms 柔声代奏不断流
const AUTO_PLAY_GAIN_SCALE = 0.45; // 漏拍柔和音量缩放
const MAX_ACTIVE_PARTICLES = 180; // 总粒子上限 ≤ 180 保证 60fps
const MAX_ACTIVE_FLARES = 18;
const MAX_ACTIVE_RINGS = 24;
const MAX_ACTIVE_ARCS = 10;
const MAX_ACTIVE_GLYPHS = 24;
const MAX_LANE_FLASHES = 14;
const CHAIN_ARC_MAX_GAP_MS = 2600; // 两次命中间隔在 2.6 秒内拉出流光弧线

const PARTICLE_PALETTE = [
  { core: "#FFF8E4", glow: "rgba(255, 224, 148, 0.85)" },
  { core: "#F9D686", glow: "rgba(247, 198, 102, 0.82)" },
  { core: "#FFEBB8", glow: "rgba(255, 214, 128, 0.78)" },
  { core: "#CBE6FF", glow: "rgba(148, 198, 255, 0.82)" },
  { core: "#9FD0FF", glow: "rgba(116, 178, 255, 0.78)" },
] as const;

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function laneToWorldX(lane: number): number {
  return -ROAD_HALF_WIDTH + (lane + 0.5) * LANE_WIDTH;
}

/**
 * 远景夜雾平滑淡入系数：
 * 在地平线消失点附近（Z_MAX -> Z_FOG_START）按平滑曲线由 0 渐显至 1，
 * 并在近景越过镜头底部（Z_JUDGE -> Z_NEAR_CLIP）时柔和淡出，杜绝生硬弹出。
 */
function getDepthFogAlpha(wz: number): number {
  if (wz >= Z_MAX || wz <= Z_NEAR_CLIP) return 0;

  let farAlpha = 1;
  if (wz > Z_FOG_START) {
    const t = Math.max(0, Math.min(1, (Z_MAX - wz) / (Z_MAX - Z_FOG_START)));
    // 平滑 S 曲线叠加轻微幂次，让远处从夜雾中如电影长镜头般缓缓浮现
    const smooth = t * t * (3 - 2 * t);
    farAlpha = smooth * Math.pow(t, 0.45);
  }

  let nearAlpha = 1;
  if (wz < Z_JUDGE * 0.86) {
    const nt = Math.max(
      0,
      Math.min(1, (wz - Z_NEAR_CLIP) / (Z_JUDGE * 0.86 - Z_NEAR_CLIP))
    );
    nearAlpha = nt * nt;
  }

  return farAlpha * nearAlpha;
}

/**
 * 预生成深空星尘与两侧夜色山湖风景（确定性分布，零每帧对象分配）
 */
function generateSkyStars(): SkyStar[] {
  const rand = createSeededRandom(20260415);
  const stars: SkyStar[] = [];
  for (let i = 0; i < 86; i++) {
    const tintPick = rand();
    const tint: SkyStar["tint"] =
      tintPick < 0.5 ? "cool" : tintPick < 0.8 ? "white" : "warm";
    stars.push({
      x: rand(),
      y: 0.015 + rand() * 0.235,
      radius: 0.55 + rand() * 1.15,
      baseAlpha: 0.14 + rand() * 0.42,
      twinkleSpeed: 0.5 + rand() * 1.5,
      twinklePhase: rand() * Math.PI * 2,
      tint,
    });
  }
  return stars;
}

function generatePassingScenery(): {
  pines: SceneryPine[];
  lakes: SceneryLake[];
  lights: SceneryLight[];
  fireflies: SceneryFirefly[];
} {
  const rand = createSeededRandom(20260824);

  // 1. 两侧暗夜湖泊水面（沿 Z 轴交错延展，靠近轨道外侧留出湖岸与倒影空间）
  const lakes: SceneryLake[] = [
    {
      side: -1,
      innerWx: ROAD_HALF_WIDTH + 0.9,
      outerWx: ROAD_HALF_WIDTH + 16.5,
      zStart: 2,
      zLength: 16,
      shimmerPhase: 0.4,
    },
    {
      side: -1,
      innerWx: ROAD_HALF_WIDTH + 1.4,
      outerWx: ROAD_HALF_WIDTH + 18.0,
      zStart: 23,
      zLength: 15,
      shimmerPhase: 2.1,
    },
    {
      side: 1,
      innerWx: ROAD_HALF_WIDTH + 1.0,
      outerWx: ROAD_HALF_WIDTH + 17.5,
      zStart: 8,
      zLength: 17,
      shimmerPhase: 1.3,
    },
    {
      side: 1,
      innerWx: ROAD_HALF_WIDTH + 1.3,
      outerWx: ROAD_HALF_WIDTH + 16.0,
      zStart: 30,
      zLength: 12,
      shimmerPhase: 3.7,
    },
  ];

  // 2. 成片深色松林剪影（错落分布于轨道左右两侧岸线与外缘山坡）
  const pines: SceneryPine[] = [];
  for (let i = 0; i < 64; i++) {
    const side: -1 | 1 = i % 2 === 0 ? -1 : 1;
    const band = rand();
    // 一部分贴近岸线形成强烈飞驰速度感，一部分退到外侧湖岸与山脚构成层次
    const distFromRoad =
      band < 0.42
        ? ROAD_HALF_WIDTH + 1.15 + rand() * 2.4
        : ROAD_HALF_WIDTH + 4.4 + rand() * 11.5;
    pines.push({
      side,
      wx: side * distFromRoad,
      zOffset: rand() * SCENERY_LOOP_Z,
      height: 1.35 + rand() * 2.35,
      width: 0.72 + rand() * 0.95,
      tiers: rand() > 0.35 ? 3 : 2,
      shade: rand(),
    });
  }

  // 3. 零星温暖微弱的远处灯火（湖畔木屋/远岸灯影，带水面微弱倒影）
  const lights: SceneryLight[] = [];
  for (let i = 0; i < 14; i++) {
    const side: -1 | 1 = i % 2 === 0 ? -1 : 1;
    const distFromRoad = ROAD_HALF_WIDTH + 3.2 + rand() * 9.5;
    lights.push({
      side,
      wx: side * distFromRoad,
      wy: 0.22 + rand() * 0.55,
      zOffset: (i / 14) * SCENERY_LOOP_Z + rand() * 2.4,
      radius: 1.6 + rand() * 1.4,
      flickerPhase: rand() * Math.PI * 2,
      hasReflection: rand() > 0.25,
    });
  }

  // 4. 低空浮游流萤（沿湖岸与林缘轻柔飘荡）
  const fireflies: SceneryFirefly[] = [];
  for (let i = 0; i < 24; i++) {
    const side: -1 | 1 = i % 2 === 0 ? -1 : 1;
    const distFromRoad = ROAD_HALF_WIDTH + 0.7 + rand() * 7.2;
    fireflies.push({
      side,
      wx: side * distFromRoad,
      wy: 0.25 + rand() * 1.45,
      zOffset: rand() * SCENERY_LOOP_Z,
      swayAmpX: 0.25 + rand() * 0.45,
      swayAmpY: 0.12 + rand() * 0.28,
      swaySpeed: 0.7 + rand() * 1.2,
      phase: rand() * Math.PI * 2,
      size: 1.3 + rand() * 1.4,
    });
  }

  return { pines, lakes, lights, fireflies };
}

const SKY_STARS: readonly SkyStar[] = generateSkyStars();
const PASSING_SCENERY = generatePassingScenery();

function isValidRhythmKey(e: KeyboardEvent): boolean {
  const code = e.code;
  if (
    code === "Space" ||
    /^Key[A-Z]$/.test(code) ||
    /^Digit[0-9]$/.test(code) ||
    /^Numpad[0-9]$/.test(code)
  ) {
    return true;
  }
  return e.key === " " || /^[a-zA-Z0-9]$/.test(e.key);
}

/**
 * 离屏预渲染：深邃星空底色 + 极淡斜向银河 + 地平线层叠远山剪影 + 夜色大地/远雾基底
 * 保证 60fps 零冗余渐变计算。
 */
function buildNightStageBackdrop(
  width: number,
  height: number
): HTMLCanvasElement {
  const off = document.createElement("canvas");
  off.width = Math.max(1, Math.round(width));
  off.height = Math.max(1, Math.round(height));
  const ctx = off.getContext("2d");
  if (!ctx) return off;

  const horizonY = height * HORIZON_Y_RATIO;

  // 1. 深邃夜空至夜色大地纵深渐变
  const skyGrad = ctx.createLinearGradient(0, 0, 0, height);
  skyGrad.addColorStop(0, "#040712");
  skyGrad.addColorStop(0.14, "#070E22");
  skyGrad.addColorStop(HORIZON_Y_RATIO - 0.015, "#111E3A");
  skyGrad.addColorStop(HORIZON_Y_RATIO + 0.012, "#0B152C");
  skyGrad.addColorStop(0.46, "#070E1E");
  skyGrad.addColorStop(1, "#040710");
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. 极淡斜向银河（仅在天空上半域柔和晕染，低饱和克制）
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, horizonY + 18);
  ctx.clip();

  ctx.translate(width * 0.56, horizonY * 0.42);
  ctx.rotate(-0.26);
  const milkyGrad = ctx.createRadialGradient(
    -width * 0.06,
    0,
    8,
    -width * 0.06,
    0,
    width * 0.52
  );
  milkyGrad.addColorStop(0, "rgba(62, 92, 152, 0.16)");
  milkyGrad.addColorStop(0.42, "rgba(38, 60, 114, 0.08)");
  milkyGrad.addColorStop(1, "rgba(7, 13, 30, 0)");
  ctx.scale(1.5, 0.28);
  ctx.fillStyle = milkyGrad;
  ctx.fillRect(-width, -height, width * 2, height * 2);
  ctx.restore();

  // 第二层极淡暖尘星雾点缀
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, horizonY + 12);
  ctx.clip();
  ctx.translate(width * 0.68, horizonY * 0.34);
  ctx.rotate(-0.2);
  const warmDust = ctx.createRadialGradient(0, 0, 4, 0, 0, width * 0.28);
  warmDust.addColorStop(0, "rgba(156, 128, 94, 0.055)");
  warmDust.addColorStop(0.55, "rgba(52, 74, 120, 0.03)");
  warmDust.addColorStop(1, "rgba(5, 8, 20, 0)");
  ctx.scale(1.3, 0.26);
  ctx.fillStyle = warmDust;
  ctx.fillRect(-width, -height, width * 2, height * 2);
  ctx.restore();

  // 3. 地平线上静谧的远景层叠山峦剪影（两层远近山脊，中央消失点处自然留出峡谷通道）
  const drawMountainLayer = (
    baseY: number,
    maxPeak: number,
    valleyDip: number,
    freqA: number,
    freqB: number,
    phase: number,
    fillStyle: string
  ) => {
    ctx.beginPath();
    ctx.moveTo(0, baseY + 24);
    const steps = 96;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const x = u * width;
      // 中央消失点附近山势略低，形成向远方延伸的河谷纵深感
      const centerDist = Math.abs(u - 0.5) * 2; // 0 at center, 1 at edges
      const valleyMask = valleyDip + (1 - valleyDip) * Math.pow(centerDist, 1.35);
      const wave =
        0.52 * Math.sin(u * Math.PI * freqA + phase) +
        0.31 * Math.sin(u * Math.PI * freqB + phase * 1.7) +
        0.17 * Math.cos(u * Math.PI * (freqA + freqB) * 0.8 + phase * 0.5);
      const ridgeH = Math.max(0.08, (wave + 1) * 0.5) * maxPeak * valleyMask;
      ctx.lineTo(x, baseY - ridgeH);
    }
    ctx.lineTo(width, baseY + 24);
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();
  };

  // 远山剪影（偏蓝灰雾色）
  drawMountainLayer(
    horizonY + 2,
    height * 0.095,
    0.28,
    3.4,
    7.6,
    0.9,
    "rgba(14, 24, 50, 0.82)"
  );
  // 近一层山峦剪影（更深邃静谧）
  drawMountainLayer(
    horizonY + 4,
    height * 0.062,
    0.2,
    4.6,
    10.4,
    2.4,
    "rgba(8, 15, 33, 0.94)"
  );

  // 4. 地平线消失点附近的柔和远景夜雾光晕（营造大气透视纵深感）
  const horizonMist = ctx.createLinearGradient(
    0,
    horizonY - height * 0.07,
    0,
    horizonY + height * 0.12
  );
  horizonMist.addColorStop(0, "rgba(16, 28, 56, 0)");
  horizonMist.addColorStop(0.46, "rgba(24, 42, 78, 0.34)");
  horizonMist.addColorStop(0.62, "rgba(16, 29, 58, 0.24)");
  horizonMist.addColorStop(1, "rgba(6, 11, 24, 0)");
  ctx.fillStyle = horizonMist;
  ctx.fillRect(0, horizonY - height * 0.07, width, height * 0.19);

  // 消失点中心极轻月华微光
  const vpGlow = ctx.createRadialGradient(
    width * 0.5,
    horizonY,
    2,
    width * 0.5,
    horizonY,
    width * 0.32
  );
  vpGlow.addColorStop(0, "rgba(92, 132, 198, 0.14)");
  vpGlow.addColorStop(0.5, "rgba(38, 62, 108, 0.06)");
  vpGlow.addColorStop(1, "rgba(8, 14, 30, 0)");
  ctx.fillStyle = vpGlow;
  ctx.fillRect(0, horizonY - height * 0.14, width, height * 0.28);

  // 四周极轻暗角
  const vignette = ctx.createRadialGradient(
    width * 0.5,
    height * 0.55,
    Math.min(width, height) * 0.28,
    width * 0.5,
    height * 0.52,
    Math.max(width, height) * 0.78
  );
  vignette.addColorStop(0, "rgba(4, 7, 16, 0)");
  vignette.addColorStop(1, "rgba(2, 4, 10, 0.45)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);

  return off;
}

/**
 * 绘制精致的四向尖锐十字星芒（含可选 45° 斜副芒）
 */
function drawCrossStarlight(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rayLen: number,
  thickness: number,
  alpha: number,
  colorCore: string,
  colorEdge: string,
  withDiagonal = false
) {
  if (alpha <= 0.01 || rayLen <= 1) return;

  ctx.save();
  ctx.translate(x, y);

  const drawAxis = (len: number, width: number, axisAlpha: number) => {
    const grad = ctx.createLinearGradient(-len, 0, len, 0);
    grad.addColorStop(0, "rgba(255, 255, 255, 0)");
    grad.addColorStop(0.34, colorEdge);
    grad.addColorStop(0.5, colorCore);
    grad.addColorStop(0.66, colorEdge);
    grad.addColorStop(1, "rgba(255, 255, 255, 0)");

    ctx.globalAlpha = axisAlpha;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(-len, 0);
    ctx.quadraticCurveTo(0, -width, len, 0);
    ctx.quadraticCurveTo(0, width, -len, 0);
    ctx.fill();
  };

  drawAxis(rayLen, thickness, alpha);
  ctx.rotate(Math.PI / 2);
  drawAxis(rayLen * 0.9, thickness, alpha);

  if (withDiagonal) {
    ctx.rotate(Math.PI / 4);
    drawAxis(rayLen * 0.56, thickness * 0.72, alpha * 0.68);
    ctx.rotate(Math.PI / 2);
    drawAxis(rayLen * 0.56, thickness * 0.72, alpha * 0.68);
  }

  ctx.restore();
}

export function PianoRoom({ onNoteVisual }: PianoRoomProps) {
  const [customSong, setCustomSong] = useState<PianoSong | null>(null);
  const [selectedSongId, setSelectedSongId] = useState<string>(
    PIANO_SONGS[0].id
  );
  const [status, setStatus] = useState<StageStatus>("idle");
  const [heartbeatEnabled, setHeartbeatEnabled] = useState<boolean>(true);
  const [playedCount, setPlayedCount] = useState<number>(0);

  // 顶部极简无框自由简谱 / AI 定制琴谱输入
  const [scoreInput, setScoreInput] = useState<string>("");
  const [isComposingScore, setIsComposingScore] = useState<boolean>(false);
  const [scoreFeedback, setScoreFeedback] = useState<{
    type: "info" | "error";
    text: string;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isImeComposingRef = useRef<boolean>(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const backdropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 1280,
    height: 760,
    dpr: 1,
  });

  const allSongs: readonly PianoSong[] = customSong
    ? [customSong, ...PIANO_SONGS]
    : PIANO_SONGS;

  const song =
    allSongs.find((item) => item.id === selectedSongId) ?? PIANO_SONGS[0];
  const totalNotes = song.notes.length;

  // 预计算每个音符的时间轴与 8 轨左右映射（按音高左低右高）
  const schedule = useMemo(() => {
    const beatMs = 60000 / Math.max(40, song.bpm);
    const midis = song.notes.map((n) => n.midi);
    const rawMin = midis.length > 0 ? Math.min(...midis) : 60;
    const rawMax = midis.length > 0 ? Math.max(...midis) : 72;
    const span = Math.max(12, rawMax - rawMin);
    const centerMidi = (rawMin + rawMax) / 2;
    const minMidi = centerMidi - span / 2;

    const notes: ScheduledNote[] = [];
    let accBeats = 0;

    for (let i = 0; i < song.notes.length; i++) {
      const n = song.notes[i];
      const labels = getNoteDisplayLabels(n);
      const pitchNorm = Math.min(1, Math.max(0, (n.midi - minMidi) / span));
      const lane = Math.min(
        LANE_COUNT - 1,
        Math.max(0, Math.round(pitchNorm * (LANE_COUNT - 1)))
      );
      const wx = laneToWorldX(lane);
      const normalizedX = 0.16 + (lane / (LANE_COUNT - 1)) * 0.68;

      notes.push({
        index: i,
        beatTime: accBeats,
        timeMs: accBeats * beatMs,
        midi: n.midi,
        lane,
        wx,
        harmony: n.harmony,
        hasHarmony: Boolean(n.harmony && n.harmony.length > 0),
        primaryLabel: labels.primary,
        secondaryLabel: labels.secondary,
        normalizedX,
      });
      accBeats += Math.max(0.25, n.beats);
    }

    return {
      beatMs,
      notes,
      totalBeats: accBeats,
    };
  }, [song]);

  // 全部 60fps 渲染与时间轴状态放在 ref 中，避免 React 重渲染造成掉帧
  const statusRef = useRef<StageStatus>("idle");
  const scheduleRef = useRef(schedule);
  const heartbeatEnabledRef = useRef(heartbeatEnabled);
  const onNoteVisualRef = useRef(onNoteVisual);

  const songOriginMsRef = useRef<number>(0);
  const currentBeatRef = useRef<number>(0);
  const pausedBeatRef = useRef<number>(0);
  const lastPulseBeatRef = useRef<number | null>(null);
  const noteStatesRef = useRef<NoteTriggerState[]>([]);
  const nextPendingIndexRef = useRef<number>(0);
  const triggeredCountRef = useRef<number>(0);

  // 3D 飞行世界 Z 推进坐标与电影级特效容器
  const worldZRef = useRef<number>(0);
  const lastFrameTsRef = useRef<number>(0);
  const judgeBreathRef = useRef<number>(0); // 判定带与近景微光呼吸
  const lastHitAnchorRef = useRef<LastHitAnchor | null>(null);

  const flaresRef = useRef<StarburstFlare[]>([]);
  const ringsRef = useRef<PerspectiveRing[]>([]);
  const arcsRef = useRef<ChainedLightArc[]>([]);
  const glyphsRef = useRef<FloatingGlyph[]>([]);
  const laneFlashesRef = useRef<LaneFlash[]>([]);
  const particlesRef = useRef<BurstParticle[]>([]);

  const countinNumberRef = useRef<number | null>(null);
  const countinPulseTsRef = useRef<number>(0);
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    scheduleRef.current = schedule;
  }, [schedule]);

  useEffect(() => {
    heartbeatEnabledRef.current = heartbeatEnabled;
  }, [heartbeatEnabled]);

  useEffect(() => {
    onNoteVisualRef.current = onNoteVisual;
  }, [onNoteVisual]);

  /**
   * 标准 3D 透视投影函数：将世界坐标 (wx, wy, wz) 投影到 2D 屏幕像素坐标
   */
  const projectPoint = useCallback((wx: number, wy: number, wz: number) => {
    const { width, height } = viewportRef.current;
    const horizonY = height * HORIZON_Y_RATIO;
    const judgeY = height * JUDGE_Y_RATIO;
    const verticalSpan = judgeY - horizonY;
    const roadHalfPxAtJudge = Math.min(width * 0.31, 410);
    const pxPerWorldX = roadHalfPxAtJudge / ROAD_HALF_WIDTH;

    const safeZ = Math.max(0.25, wz);
    const scale = Z_JUDGE / safeZ;
    const sx = width * 0.5 + wx * pxPerWorldX * scale;
    const sy = horizonY + verticalSpan * scale - wy * verticalSpan * 0.27 * scale;

    return { sx, sy, scale };
  }, []);

  /**
   * 命中音符时触发电影级 3D 爆发：
   * 耀眼十字星芒 + 与上一颗命中音符的流光弧线（Chained Light Arc）+ 向上飘散发光音符（♪ / ♫）
   * + 局部轨道段暖金/星蓝瞬时点亮 + 透视双层光环 + 总量 ≤ 180 的阻尼星尘粒子
   */
  const spawnHitExplosion = useCallback(
    (
      lane: number,
      wx: number,
      beatTime: number,
      hasHarmony: boolean,
      kind: "hit" | "auto" | "tap"
    ) => {
      const now = performance.now();
      const wz = Math.max(
        Z_JUDGE * 0.9,
        Math.min(
          Z_MAX - 2,
          Z_JUDGE + (beatTime - currentBeatRef.current) * Z_UNITS_PER_BEAT
        )
      );
      const { sx, sy } = projectPoint(wx, 0.08, wz);

      // 1. 耀眼十字星芒
      flaresRef.current.push({
        lane,
        wx,
        beatTime,
        bornAt: now,
        durationMs:
          kind === "hit"
            ? hasHarmony
              ? 640
              : 520
            : kind === "auto"
              ? 360
              : 240,
        hasHarmony,
        kind,
      });
      if (flaresRef.current.length > MAX_ACTIVE_FLARES) {
        flaresRef.current.splice(
          0,
          flaresRef.current.length - MAX_ACTIVE_FLARES
        );
      }

      if (kind === "hit") {
        // 2. 与上一颗命中音符之间拉出的流光弧线（Chained Light Arc）
        const prev = lastHitAnchorRef.current;
        if (prev && now - prev.timeMs <= CHAIN_ARC_MAX_GAP_MS) {
          const dx = sx - prev.x;
          const dy = sy - prev.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 14) {
            const lift = Math.min(135, 36 + dist * 0.34);
            arcsRef.current.push({
              fromX: prev.x,
              fromY: prev.y,
              toX: sx,
              toY: sy,
              ctrlX: (prev.x + sx) * 0.5 + (Math.random() - 0.5) * 18,
              ctrlY: Math.min(prev.y, sy) - lift,
              bornAt: now,
              durationMs: hasHarmony ? 760 : 620,
              hasHarmony,
            });
            if (arcsRef.current.length > MAX_ACTIVE_ARCS) {
              arcsRef.current.splice(0, arcsRef.current.length - MAX_ACTIVE_ARCS);
            }
          }
        }
        lastHitAnchorRef.current = { x: sx, y: sy, timeMs: now };

        // 3. 向上轻盈飘散的发光音符（♪ / ♫）
        const glyphCount = hasHarmony ? 2 : 1;
        for (let g = 0; g < glyphCount; g++) {
          glyphsRef.current.push({
            x: sx + (g === 0 ? 0 : (Math.random() > 0.5 ? 1 : -1) * 16),
            y: sy - 10 - g * 8,
            glyph: hasHarmony && g === 0 ? "♫" : "♪",
            vy: -(48 + Math.random() * 34),
            swayAmp: 8 + Math.random() * 10,
            swayFreq: 2.2 + Math.random() * 1.4,
            phase: Math.random() * Math.PI * 2,
            bornAt: now,
            lifeMs: 920 + Math.random() * 320,
            size: hasHarmony ? 21 - g * 3 : 17,
            color: hasHarmony || g === 0 ? "gold" : "blue",
          });
        }
        if (glyphsRef.current.length > MAX_ACTIVE_GLYPHS) {
          glyphsRef.current.splice(
            0,
            glyphsRef.current.length - MAX_ACTIVE_GLYPHS
          );
        }

        // 4. 周围轨道段瞬时被暖金/星蓝辉光点亮
        laneFlashesRef.current.push({
          lane,
          bornAt: now,
          durationMs: hasHarmony ? 640 : 490,
          hasHarmony,
        });
        if (laneFlashesRef.current.length > MAX_LANE_FLASHES) {
          laneFlashesRef.current.splice(
            0,
            laneFlashesRef.current.length - MAX_LANE_FLASHES
          );
        }

        // 5. 贴合透视地面的双层光环扩散
        ringsRef.current.push(
          {
            wx,
            beatTime,
            bornAt: now,
            durationMs: hasHarmony ? 560 : 460,
            maxWorldRadius: hasHarmony ? 1.7 : 1.25,
            delayMs: 0,
            color: "gold",
          },
          {
            wx,
            beatTime,
            bornAt: now,
            durationMs: hasHarmony ? 740 : 600,
            maxWorldRadius: hasHarmony ? 2.45 : 1.85,
            delayMs: 65,
            color: "blue",
          }
        );
        if (ringsRef.current.length > MAX_ACTIVE_RINGS) {
          ringsRef.current.splice(0, ringsRef.current.length - MAX_ACTIVE_RINGS);
        }

        // 6. 阻尼星尘粒子爆发（严格限制总粒子上限 ≤ 180 保持 60fps）
        const count = hasHarmony ? 28 : 20;
        const list = particlesRef.current;
        if (list.length + count > MAX_ACTIVE_PARTICLES) {
          const excess = list.length + count - MAX_ACTIVE_PARTICLES;
          list.splice(0, Math.min(excess, list.length));
        }

        for (let i = 0; i < count; i++) {
          // 偏向上方扇形与四周散开，呼应透视飞行迎面绽放感
          const angle =
            -Math.PI * 0.5 + (Math.random() - 0.5) * Math.PI * 1.65;
          const speed =
            (hasHarmony ? 130 : 105) +
            Math.random() * (hasHarmony ? 220 : 175);
          const palette =
            PARTICLE_PALETTE[
              Math.floor(Math.random() * PARTICLE_PALETTE.length)
            ];
          list.push({
            x: sx,
            y: sy,
            prevX: sx,
            prevY: sy,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - 24,
            drag: 0.905 + Math.random() * 0.045,
            size: (hasHarmony ? 1.5 : 1.2) + Math.random() * 1.8,
            bornAt: now,
            lifeMs: 460 + Math.random() * 420,
            color: palette.core,
            glowColor: palette.glow,
          });
        }

        judgeBreathRef.current = Math.min(
          1,
          judgeBreathRef.current + (hasHarmony ? 0.72 : 0.45)
        );
      } else if (kind === "auto") {
        ringsRef.current.push({
          wx,
          beatTime,
          bornAt: now,
          durationMs: 400,
          maxWorldRadius: 0.85,
          delayMs: 0,
          color: "soft",
        });
      } else {
        ringsRef.current.push({
          wx,
          beatTime,
          bornAt: now,
          durationMs: 300,
          maxWorldRadius: 0.7,
          delayMs: 0,
          color: "soft",
        });
      }
    },
    [projectPoint]
  );

  /**
   * 奏响并标记指定音符（命中满音量 1.0；漏拍超 +180ms 柔声代奏 0.45）
   */
  const fireScheduledNote = useCallback(
    (note: ScheduledNote, kind: "hit" | "auto") => {
      noteStatesRef.current[note.index] = kind;
      triggeredCountRef.current += 1;
      setPlayedCount(triggeredCountRef.current);

      const gainScale = kind === "hit" ? 1.0 : AUTO_PLAY_GAIN_SCALE;
      const soundResult = audioEngine.playPianoNote(
        note.midi,
        note.normalizedX,
        note.harmony,
        gainScale
      );
      onNoteVisualRef.current?.(soundResult);

      spawnHitExplosion(
        note.lane,
        note.wx,
        note.beatTime,
        note.hasHarmony,
        kind
      );

      while (
        nextPendingIndexRef.current < noteStatesRef.current.length &&
        noteStatesRef.current[nextPendingIndexRef.current] !== "pending"
      ) {
        nextPendingIndexRef.current += 1;
      }
    },
    [spawnHitExplosion]
  );

  /**
   * 单帧全屏 100vw×100vh 高清 Retina 3D 纵深星轨与夜色山湖渲染
   */
  const render3DStageFrame = useCallback(
    (now: number, dtSec: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const { width, height, dpr } = viewportRef.current;
      if (width <= 0 || height <= 0) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const horizonY = height * HORIZON_Y_RATIO;
      const judgeY = height * JUDGE_Y_RATIO;
      const activeStatus = statusRef.current;
      const isFlowing =
        activeStatus === "countin" ||
        activeStatus === "playing" ||
        activeStatus === "demo";

      // 1. 离屏预渲染深空、斜向银河、远山剪影与地平线夜雾基底
      const backdrop = backdropCanvasRef.current;
      if (backdrop) {
        ctx.drawImage(backdrop, 0, 0, width, height);
      } else {
        ctx.fillStyle = "#040712";
        ctx.fillRect(0, 0, width, height);
      }

      // 2. 深邃星空微闪烁（仅在地平线以上夜空区域）
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < SKY_STARS.length; i++) {
        const star = SKY_STARS[i];
        const px = star.x * width;
        const py = star.y * height;
        const twinkle =
          0.72 +
          0.28 * Math.sin(now * 0.001 * star.twinkleSpeed + star.twinklePhase);
        // 靠近地平线雾带处星光柔和渐隐
        const horizonFade = Math.max(
          0,
          Math.min(1, (horizonY + 8 - py) / (height * 0.08))
        );
        const alpha = star.baseAlpha * twinkle * horizonFade;
        if (alpha <= 0.01) continue;

        ctx.beginPath();
        ctx.arc(px, py, star.radius, 0, Math.PI * 2);
        ctx.fillStyle =
          star.tint === "cool"
            ? `rgba(170, 204, 255, ${alpha})`
            : star.tint === "warm"
              ? `rgba(250, 224, 178, ${alpha})`
              : `rgba(236, 242, 255, ${alpha})`;
        ctx.fill();
      }
      ctx.restore();

      const worldZ = worldZRef.current;
      const beat = currentBeatRef.current;

      // 3. 音轨大道左右两侧向后掠过的夜色风景
      // 3a. 暗夜湖泊与水面星光倒影
      for (let i = 0; i < PASSING_SCENERY.lakes.length; i++) {
        const lake = PASSING_SCENERY.lakes[i];
        let zFront =
          ((lake.zStart - worldZ) % SCENERY_LOOP_Z + SCENERY_LOOP_Z) %
            SCENERY_LOOP_Z +
          Z_NEAR_CLIP;
        let zBack = zFront + lake.zLength;
        if (zBack > Z_MAX) zBack = Z_MAX;
        if (zFront >= Z_MAX - 0.5 || zBack <= Z_NEAR_CLIP + 0.5) continue;

        const zMid = (zFront + zBack) * 0.5;
        const fog = getDepthFogAlpha(zMid);
        if (fog <= 0.01) continue;

        const wxIn = lake.side * lake.innerWx;
        const wxOut = lake.side * lake.outerWx;

        const pFI = projectPoint(wxIn, 0, zFront);
        const pFO = projectPoint(wxOut, 0, zFront);
        const pBI = projectPoint(wxIn, 0, zBack);
        const pBO = projectPoint(wxOut, 0, zBack);

        // 暗夜湖面本体（略带深蓝月光微反射）
        const lakeGrad = ctx.createLinearGradient(0, pBI.sy, 0, pFI.sy);
        lakeGrad.addColorStop(0, `rgba(18, 34, 68, ${0.14 * fog})`);
        lakeGrad.addColorStop(0.5, `rgba(12, 26, 56, ${0.42 * fog})`);
        lakeGrad.addColorStop(1, `rgba(8, 17, 38, ${0.52 * fog})`);

        ctx.beginPath();
        ctx.moveTo(pFI.sx, pFI.sy);
        ctx.lineTo(pFO.sx, pFO.sy);
        ctx.lineTo(pBO.sx, pBO.sy);
        ctx.lineTo(pBI.sx, pBI.sy);
        ctx.closePath();
        ctx.fillStyle = lakeGrad;
        ctx.fill();

        // 湖岸柔和微光水线
        ctx.beginPath();
        ctx.moveTo(pBI.sx, pBI.sy);
        ctx.lineTo(pFI.sx, pFI.sy);
        ctx.strokeStyle = `rgba(122, 168, 232, ${0.14 * fog})`;
        ctx.lineWidth = Math.max(0.6, 1.3 * pFI.scale);
        ctx.stroke();

        // 水面星光与月光倒影细波纹
        const rippleRows = 6;
        for (let r = 0; r < rippleRows; r++) {
          const frac = (r + 0.5) / rippleRows;
          const rz = zFront + (zBack - zFront) * frac;
          const rFog = getDepthFogAlpha(rz);
          if (rFog <= 0.02) continue;

          const shimmer =
            0.55 +
            0.45 * Math.sin(now * 0.0022 + lake.shimmerPhase + r * 1.4);
          const rWxCenter =
            lake.side *
            (lake.innerWx +
              (lake.outerWx - lake.innerWx) *
                (0.22 + 0.55 * ((r * 37) % 10) / 10));
          const rHalfSpan = 0.7 + ((r * 19) % 10) * 0.14;
          const rpL = projectPoint(rWxCenter - rHalfSpan, 0, rz);
          const rpR = projectPoint(rWxCenter + rHalfSpan, 0, rz);

          ctx.beginPath();
          ctx.moveTo(rpL.sx, rpL.sy);
          ctx.lineTo(rpR.sx, rpR.sy);
          ctx.strokeStyle = `rgba(168, 206, 255, ${0.18 * shimmer * rFog})`;
          ctx.lineWidth = Math.max(0.5, 1.4 * rpL.scale);
          ctx.stroke();
        }
      }

      // 3b. 成片深色松林剪影（按 Z 从远到近绘制，随 Z 深度柔和融入远景夜雾）
      const visiblePines: { pine: SceneryPine; wz: number; fog: number }[] = [];
      for (let i = 0; i < PASSING_SCENERY.pines.length; i++) {
        const pine = PASSING_SCENERY.pines[i];
        const wz =
          ((pine.zOffset - worldZ) % SCENERY_LOOP_Z + SCENERY_LOOP_Z) %
            SCENERY_LOOP_Z +
          Z_NEAR_CLIP;
        const fog = getDepthFogAlpha(wz);
        if (fog > 0.012) {
          visiblePines.push({ pine, wz, fog });
        }
      }
      visiblePines.sort((a, b) => b.wz - a.wz);

      for (let i = 0; i < visiblePines.length; i++) {
        const { pine, wz, fog } = visiblePines[i];
        const base = projectPoint(pine.wx, 0, wz);
        const top = projectPoint(pine.wx, pine.height, wz);
        const halfBaseW =
          (projectPoint(pine.wx + pine.width, 0, wz).sx - base.sx) * 0.9;
        const treeH = base.sy - top.sy;
        if (treeH < 2.2) continue;

        // 远景大气透视着色：越远越偏夜雾蓝灰，越近越呈深邃墨青松影
        const depthT = Math.min(1, Math.max(0, (wz - Z_JUDGE) / (Z_MAX - Z_JUDGE)));
        const r = Math.round(7 + depthT * 10 + pine.shade * 3);
        const g = Math.round(13 + depthT * 16 + pine.shade * 4);
        const b = Math.round(28 + depthT * 26 + pine.shade * 5);

        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${0.92 * fog})`;

        // 层叠松树三角形轮廓（2~3 层）
        const tiers = pine.tiers;
        for (let t = 0; t < tiers; t++) {
          const tierBottomRatio = t / tiers;
          const tierTopRatio = (t + 1.32) / (tiers + 0.32);
          const yBottom = base.sy - treeH * (tierBottomRatio * 0.72 + 0.08);
          const yTop = base.sy - treeH * Math.min(1, tierTopRatio);
          const wRatio = 1 - tierBottomRatio * 0.42;

          ctx.beginPath();
          ctx.moveTo(base.sx, yTop);
          ctx.lineTo(base.sx - halfBaseW * wRatio, yBottom);
          ctx.lineTo(base.sx + halfBaseW * wRatio, yBottom);
          ctx.closePath();
          ctx.fill();
        }
      }

      // 3c. 零星温暖微弱的远处灯火（带水面轻盈倒影）
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < PASSING_SCENERY.lights.length; i++) {
        const lt = PASSING_SCENERY.lights[i];
        const wz =
          ((lt.zOffset - worldZ) % SCENERY_LOOP_Z + SCENERY_LOOP_Z) %
            SCENERY_LOOP_Z +
          Z_NEAR_CLIP;
        const fog = getDepthFogAlpha(wz);
        if (fog <= 0.015) continue;

        const pt = projectPoint(lt.wx, lt.wy, wz);
        const flicker =
          0.76 + 0.24 * Math.sin(now * 0.0024 + lt.flickerPhase);
        const alpha = 0.72 * flicker * fog;
        const rad = Math.max(1.2, lt.radius * pt.scale * 2.2);

        const glow = ctx.createRadialGradient(pt.sx, pt.sy, 0, pt.sx, pt.sy, rad * 4.2);
        glow.addColorStop(0, `rgba(255, 232, 178, ${alpha})`);
        glow.addColorStop(0.35, `rgba(244, 186, 108, ${alpha * 0.45})`);
        glow.addColorStop(1, "rgba(10, 18, 38, 0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, rad * 4.2, 0, Math.PI * 2);
        ctx.fill();

        // 水面暖光微倒影
        if (lt.hasReflection) {
          const ground = projectPoint(lt.wx, 0, wz);
          const refLen = Math.max(4, (ground.sy - pt.sy) * 1.7 + 10 * pt.scale);
          const refGrad = ctx.createLinearGradient(
            ground.sx,
            ground.sy,
            ground.sx,
            ground.sy + refLen
          );
          refGrad.addColorStop(0, `rgba(248, 198, 122, ${alpha * 0.34})`);
          refGrad.addColorStop(1, "rgba(248, 198, 122, 0)");
          ctx.strokeStyle = refGrad;
          ctx.lineWidth = Math.max(0.8, 1.8 * pt.scale);
          ctx.beginPath();
          ctx.moveTo(ground.sx, ground.sy + 1);
          ctx.lineTo(ground.sx, ground.sy + refLen);
          ctx.stroke();
        }
      }

      // 3d. 低空浮游流萤
      for (let i = 0; i < PASSING_SCENERY.fireflies.length; i++) {
        const ff = PASSING_SCENERY.fireflies[i];
        const wz =
          ((ff.zOffset - worldZ * 0.88) % SCENERY_LOOP_Z + SCENERY_LOOP_Z) %
            SCENERY_LOOP_Z +
          Z_NEAR_CLIP;
        const fog = getDepthFogAlpha(wz);
        if (fog <= 0.015) continue;

        const t = now * 0.001 * ff.swaySpeed + ff.phase;
        const wx = ff.wx + Math.sin(t) * ff.swayAmpX;
        const wy = ff.wy + Math.cos(t * 1.3) * ff.swayAmpY;
        const pt = projectPoint(wx, wy, wz);
        const pulse = 0.45 + 0.55 * Math.sin(t * 2.1 + ff.phase);
        const alpha = 0.78 * pulse * fog;
        const r = Math.max(0.9, ff.size * pt.scale * 1.6);

        const ffGlow = ctx.createRadialGradient(pt.sx, pt.sy, 0, pt.sx, pt.sy, r * 4.5);
        ffGlow.addColorStop(0, `rgba(255, 246, 196, ${alpha})`);
        ffGlow.addColorStop(0.38, `rgba(232, 214, 124, ${alpha * 0.42})`);
        ffGlow.addColorStop(1, "rgba(8, 14, 30, 0)");
        ctx.fillStyle = ffGlow;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, r * 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 4. 3D 纵深音乐光轨大道（8 条平行微光纵深轨道 + 重拍横向节拍线 + 局部轨道点亮）
      const roadFarL = projectPoint(-ROAD_HALF_WIDTH, 0, Z_MAX);
      const roadFarR = projectPoint(ROAD_HALF_WIDTH, 0, Z_MAX);
      const roadNearL = projectPoint(-ROAD_HALF_WIDTH, 0, Z_NEAR_CLIP);
      const roadNearR = projectPoint(ROAD_HALF_WIDTH, 0, Z_NEAR_CLIP);

      // 4a. 半透明深邃星河光轨路面（顶部从远景夜雾淡入）
      const deckGrad = ctx.createLinearGradient(0, horizonY, 0, height);
      deckGrad.addColorStop(0, "rgba(10, 18, 40, 0)");
      deckGrad.addColorStop(0.16, "rgba(8, 16, 36, 0.42)");
      deckGrad.addColorStop(0.75, "rgba(6, 12, 28, 0.72)");
      deckGrad.addColorStop(1, "rgba(4, 8, 20, 0.84)");

      ctx.beginPath();
      ctx.moveTo(roadFarL.sx, roadFarL.sy);
      ctx.lineTo(roadFarR.sx, roadFarR.sy);
      ctx.lineTo(roadNearR.sx, roadNearR.sy);
      ctx.lineTo(roadNearL.sx, roadNearL.sy);
      ctx.closePath();
      ctx.fillStyle = deckGrad;
      ctx.fill();

      // 4b. 击中时的周围轨道段瞬时暖金/星蓝辉光点亮
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const laneFlashes = laneFlashesRef.current;
      for (let i = laneFlashes.length - 1; i >= 0; i--) {
        const lf = laneFlashes[i];
        const elapsed = now - lf.bornAt;
        if (elapsed >= lf.durationMs) {
          laneFlashes.splice(i, 1);
          continue;
        }
        const t = elapsed / lf.durationMs;
        const intensity = Math.pow(1 - t, 1.7);

        // 主轨道与相邻轨道柔和溢出点亮
        const offsets = [-1, 0, 1] as const;
        for (let oi = 0; oi < offsets.length; oi++) {
          const targetLane = lf.lane + offsets[oi];
          if (targetLane < 0 || targetLane >= LANE_COUNT) continue;
          const spill = offsets[oi] === 0 ? 1 : 0.34;
          const lWx0 = -ROAD_HALF_WIDTH + targetLane * LANE_WIDTH;
          const lWx1 = lWx0 + LANE_WIDTH;

          const fNearL = projectPoint(lWx0, 0, Z_JUDGE * 0.82);
          const fNearR = projectPoint(lWx1, 0, Z_JUDGE * 0.82);
          const fFarL = projectPoint(lWx0, 0, Z_JUDGE + 8.5);
          const fFarR = projectPoint(lWx1, 0, Z_JUDGE + 8.5);

          const flashGrad = ctx.createLinearGradient(0, fFarL.sy, 0, fNearL.sy);
          if (lf.hasHarmony) {
            flashGrad.addColorStop(0, "rgba(255, 218, 128, 0)");
            flashGrad.addColorStop(
              0.68,
              `rgba(255, 220, 134, ${0.38 * intensity * spill})`
            );
            flashGrad.addColorStop(
              0.88,
              `rgba(255, 242, 198, ${0.56 * intensity * spill})`
            );
            flashGrad.addColorStop(1, "rgba(255, 218, 128, 0)");
          } else {
            flashGrad.addColorStop(0, "rgba(138, 194, 255, 0)");
            flashGrad.addColorStop(
              0.68,
              `rgba(148, 202, 255, ${0.34 * intensity * spill})`
            );
            flashGrad.addColorStop(
              0.88,
              `rgba(218, 238, 255, ${0.5 * intensity * spill})`
            );
            flashGrad.addColorStop(1, "rgba(138, 194, 255, 0)");
          }

          ctx.beginPath();
          ctx.moveTo(fFarL.sx, fFarL.sy);
          ctx.lineTo(fFarR.sx, fFarR.sy);
          ctx.lineTo(fNearR.sx, fNearR.sy);
          ctx.lineTo(fNearL.sx, fNearL.sy);
          ctx.closePath();
          ctx.fillStyle = flashGrad;
          ctx.fill();
        }
      }

      // 4c. 8 条平行微光纵深轨道边线与中线（随深度从远景夜雾淡入）
      const railGrad = ctx.createLinearGradient(0, horizonY, 0, height);
      railGrad.addColorStop(0, "rgba(142, 186, 255, 0)");
      railGrad.addColorStop(0.16, "rgba(142, 186, 255, 0.08)");
      railGrad.addColorStop(0.74, "rgba(182, 214, 255, 0.24)");
      railGrad.addColorStop(0.84, "rgba(246, 218, 152, 0.34)");
      railGrad.addColorStop(1, "rgba(142, 186, 255, 0.06)");

      const outerEdgeGrad = ctx.createLinearGradient(0, horizonY, 0, height);
      outerEdgeGrad.addColorStop(0, "rgba(248, 218, 148, 0)");
      outerEdgeGrad.addColorStop(0.18, "rgba(176, 210, 255, 0.16)");
      outerEdgeGrad.addColorStop(0.78, "rgba(248, 220, 152, 0.48)");
      outerEdgeGrad.addColorStop(1, "rgba(156, 196, 255, 0.1)");

      for (let edge = 0; edge <= LANE_COUNT; edge++) {
        const wx = -ROAD_HALF_WIDTH + edge * LANE_WIDTH;
        const pFar = projectPoint(wx, 0, Z_MAX);
        const pNear = projectPoint(wx, 0, Z_NEAR_CLIP);
        const isOuter = edge === 0 || edge === LANE_COUNT;

        ctx.beginPath();
        ctx.moveTo(pFar.sx, pFar.sy);
        ctx.lineTo(pNear.sx, pNear.sy);
        ctx.strokeStyle = isOuter ? outerEdgeGrad : railGrad;
        ctx.lineWidth = isOuter ? 1.8 : 0.9;
        ctx.stroke();
      }

      // 4d. 随 BPM 迎面流淌的横向微光节拍线（重拍更亮带暖金微光，远处平滑淡入）
      const maxFutureBeats = (Z_MAX - Z_JUDGE) / Z_UNITS_PER_BEAT;
      const firstBeatLine = Math.floor(beat - 0.6);
      const lastBeatLine = Math.ceil(beat + maxFutureBeats);

      for (let b = firstBeatLine; b <= lastBeatLine; b++) {
        const wz = Z_JUDGE + (b - beat) * Z_UNITS_PER_BEAT;
        const fog = getDepthFogAlpha(wz);
        if (fog <= 0.015) continue;

        const isDownbeat = ((b % 4) + 4) % 4 === 0;
        const pL = projectPoint(-ROAD_HALF_WIDTH, 0, wz);
        const pR = projectPoint(ROAD_HALF_WIDTH, 0, wz);

        const lineGrad = ctx.createLinearGradient(pL.sx, 0, pR.sx, 0);
        if (isDownbeat) {
          lineGrad.addColorStop(0, "rgba(250, 218, 146, 0)");
          lineGrad.addColorStop(0.12, `rgba(250, 218, 146, ${0.42 * fog})`);
          lineGrad.addColorStop(0.5, `rgba(255, 240, 198, ${0.55 * fog})`);
          lineGrad.addColorStop(0.88, `rgba(250, 218, 146, ${0.42 * fog})`);
          lineGrad.addColorStop(1, "rgba(250, 218, 146, 0)");
        } else {
          lineGrad.addColorStop(0, "rgba(156, 198, 255, 0)");
          lineGrad.addColorStop(0.15, `rgba(156, 198, 255, ${0.16 * fog})`);
          lineGrad.addColorStop(0.5, `rgba(196, 224, 255, ${0.22 * fog})`);
          lineGrad.addColorStop(0.85, `rgba(156, 198, 255, ${0.16 * fog})`);
          lineGrad.addColorStop(1, "rgba(156, 198, 255, 0)");
        }

        ctx.beginPath();
        ctx.moveTo(pL.sx, pL.sy);
        ctx.lineTo(pR.sx, pR.sy);
        ctx.strokeStyle = lineGrad;
        ctx.lineWidth = Math.max(0.6, (isDownbeat ? 1.9 : 1.0) * pL.scale);
        ctx.stroke();
      }

      // 4e. 近景发光判定带（屏幕下方约 78% 处）
      if (judgeBreathRef.current > 0.003) {
        judgeBreathRef.current = Math.max(
          0,
          judgeBreathRef.current * Math.pow(0.05, dtSec)
        );
      }
      const breath = judgeBreathRef.current;
      const judgeL = projectPoint(-ROAD_HALF_WIDTH, 0, Z_JUDGE);
      const judgeR = projectPoint(ROAD_HALF_WIDTH, 0, Z_JUDGE);

      // 判定带柔和辉光底带
      const bandAura = ctx.createLinearGradient(0, judgeY - 18, 0, judgeY + 18);
      bandAura.addColorStop(0, "rgba(255, 224, 148, 0)");
      bandAura.addColorStop(0.5, `rgba(255, 224, 148, ${0.16 + breath * 0.2})`);
      bandAura.addColorStop(1, "rgba(148, 196, 255, 0)");
      ctx.fillStyle = bandAura;
      ctx.fillRect(judgeL.sx, judgeY - 18, judgeR.sx - judgeL.sx, 36);

      // 判定带主亮线
      const judgeGrad = ctx.createLinearGradient(judgeL.sx, 0, judgeR.sx, 0);
      judgeGrad.addColorStop(0, "rgba(164, 206, 255, 0.12)");
      judgeGrad.addColorStop(0.12, `rgba(255, 232, 174, ${0.72 + breath * 0.22})`);
      judgeGrad.addColorStop(0.5, `rgba(255, 250, 232, ${0.92 + breath * 0.08})`);
      judgeGrad.addColorStop(0.88, `rgba(255, 232, 174, ${0.72 + breath * 0.22})`);
      judgeGrad.addColorStop(1, "rgba(164, 206, 255, 0.12)");

      ctx.beginPath();
      ctx.moveTo(judgeL.sx, judgeY);
      ctx.lineTo(judgeR.sx, judgeY);
      ctx.strokeStyle = judgeGrad;
      ctx.lineWidth = 2.2 + breath * 1.4;
      ctx.stroke();

      // 8 条轨道判定带上的微光星点刻度
      for (let lane = 0; lane < LANE_COUNT; lane++) {
        const lp = projectPoint(laneToWorldX(lane), 0, Z_JUDGE);
        ctx.beginPath();
        ctx.arc(lp.sx, judgeY, 2.2 + breath * 0.8, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 240, 202, ${0.42 + breath * 0.35})`;
        ctx.fill();
      }
      ctx.restore();

      // 5. 迎面由小变大飞驰而来的 3D 发光星辰/晶莹光块音符（从远到近绘制）
      const { notes } = scheduleRef.current;
      const states = noteStatesRef.current;

      const visibleNotes: {
        note: ScheduledNote;
        wz: number;
        fog: number;
        state: NoteTriggerState;
      }[] = [];

      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        const wz = Z_JUDGE + (n.beatTime - beat) * Z_UNITS_PER_BEAT;
        if (wz < Z_NEAR_CLIP) continue;
        if (wz > Z_MAX) break;

        const fog = getDepthFogAlpha(wz);
        if (fog <= 0.01) continue;

        visibleNotes.push({
          note: n,
          wz,
          fog,
          state: states[i] ?? "pending",
        });
      }

      // 远处的音符先画，近处的音符后画，保证正确 3D 遮挡层次
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (let i = visibleNotes.length - 1; i >= 0; i--) {
        const { note, wz, fog, state } = visibleNotes[i];
        const deltaBeat = note.beatTime - beat;
        const isPending = state === "pending";

        // 命中后的音符柔和消散，避免越过判定带后遮挡视线
        const stateFade = isPending
          ? 1
          : Math.max(0, 0.36 - Math.max(0, -deltaBeat) * 0.55);
        const alpha = fog * stateFade;
        if (alpha <= 0.015) continue;

        const isImminent =
          isPending && deltaBeat >= -0.2 && deltaBeat <= 0.45;
        const pt = projectPoint(note.wx, 0.06, wz);
        const scale = pt.scale;

        // 晶莹光块宽度随轨道透视缩放
        const halfBlockW = Math.max(3, LANE_WIDTH * 0.36 * (Math.min(width * 0.31, 410) / ROAD_HALF_WIDTH) * scale);
        const halfBlockH = Math.max(1.8, (note.hasHarmony ? 7.2 : 5.2) * scale);
        const haloR = Math.max(
          5,
          (note.hasHarmony ? (isImminent ? 42 : 31) : isImminent ? 30 : 22) *
            scale
        );

        // 5a. 外层星辰辉光晕
        const halo = ctx.createRadialGradient(pt.sx, pt.sy, 0, pt.sx, pt.sy, haloR);
        if (note.hasHarmony) {
          halo.addColorStop(0, `rgba(255, 250, 232, ${0.95 * alpha})`);
          halo.addColorStop(0.32, `rgba(252, 210, 124, ${0.6 * alpha})`);
          halo.addColorStop(0.68, `rgba(148, 196, 255, ${0.22 * alpha})`);
          halo.addColorStop(1, "rgba(8, 14, 30, 0)");
        } else {
          halo.addColorStop(0, `rgba(255, 253, 245, ${0.92 * alpha})`);
          halo.addColorStop(0.35, `rgba(176, 214, 255, ${0.52 * alpha})`);
          halo.addColorStop(1, "rgba(8, 14, 30, 0)");
        }
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, haloR, 0, Math.PI * 2);
        ctx.fillStyle = halo;
        ctx.fill();

        // 5b. 晶莹透视光块（棱面菱角光条，近大远小）
        ctx.beginPath();
        ctx.moveTo(pt.sx - halfBlockW, pt.sy);
        ctx.lineTo(pt.sx - halfBlockW * 0.58, pt.sy - halfBlockH);
        ctx.lineTo(pt.sx + halfBlockW * 0.58, pt.sy - halfBlockH);
        ctx.lineTo(pt.sx + halfBlockW, pt.sy);
        ctx.lineTo(pt.sx + halfBlockW * 0.58, pt.sy + halfBlockH);
        ctx.lineTo(pt.sx - halfBlockW * 0.58, pt.sy + halfBlockH);
        ctx.closePath();

        const crystalGrad = ctx.createLinearGradient(
          pt.sx - halfBlockW,
          pt.sy,
          pt.sx + halfBlockW,
          pt.sy
        );
        if (note.hasHarmony) {
          crystalGrad.addColorStop(0, `rgba(248, 198, 108, ${0.55 * alpha})`);
          crystalGrad.addColorStop(0.5, `rgba(255, 252, 238, ${0.96 * alpha})`);
          crystalGrad.addColorStop(1, `rgba(248, 198, 108, ${0.55 * alpha})`);
        } else {
          crystalGrad.addColorStop(0, `rgba(148, 198, 255, ${0.5 * alpha})`);
          crystalGrad.addColorStop(0.5, `rgba(248, 252, 255, ${0.95 * alpha})`);
          crystalGrad.addColorStop(1, `rgba(148, 198, 255, ${0.5 * alpha})`);
        }
        ctx.fillStyle = crystalGrad;
        ctx.fill();

        // 5c. 音符中心精致星芒
        if (isPending && scale > 0.16) {
          drawCrossStarlight(
            ctx,
            pt.sx,
            pt.sy,
            (note.hasHarmony ? (isImminent ? 32 : 22) : isImminent ? 20 : 14) *
              scale,
            Math.max(0.8, (note.hasHarmony ? 1.8 : 1.2) * scale),
            0.84 * alpha,
            "rgba(255, 254, 246, 0.98)",
            note.hasHarmony
              ? "rgba(252, 214, 134, 0.5)"
              : "rgba(174, 214, 255, 0.42)",
            false
          );
        }

        // 5d. 近中景待奏音符极轻简谱标注（远景隐藏，保持地平线纯净）
        if (isPending && wz < 14 && wz > Z_JUDGE * 0.92) {
          const labelFade = Math.min(1, (14 - wz) / 4.5) * fog;
          ctx.save();
          ctx.globalCompositeOperation = "source-over";
          ctx.font = isImminent
            ? "600 11px ui-monospace, SFMono-Regular, Menlo, monospace"
            : "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ctx.fillStyle = isImminent
            ? `rgba(255, 240, 198, ${0.95 * labelFade})`
            : `rgba(196, 218, 248, ${0.65 * labelFade})`;
          ctx.fillText(
            note.primaryLabel,
            pt.sx,
            pt.sy - halfBlockH - Math.max(4, 6 * scale)
          );
          ctx.restore();
        }
      }
      ctx.restore();

      // 6. 地平线消失点柔雾薄纱（轻覆于极远端音轨与松林上方，强化大气透视融合）
      const mistVeil = ctx.createLinearGradient(
        0,
        horizonY - 8,
        0,
        horizonY + height * 0.11
      );
      mistVeil.addColorStop(0, "rgba(17, 30, 58, 0.42)");
      mistVeil.addColorStop(0.35, "rgba(14, 25, 50, 0.22)");
      mistVeil.addColorStop(1, "rgba(8, 14, 30, 0)");
      ctx.fillStyle = mistVeil;
      ctx.fillRect(0, horizonY - 8, width, height * 0.11 + 8);

      // 7. 电影级击中特效层（透视光环 + 流光弧线 + 十字星芒 + 阻尼星尘粒子 + 漂浮发光音符）
      ctx.save();
      ctx.globalCompositeOperation = "lighter";

      // 7a. 贴合 3D 透视路面的双层椭圆光环
      const rings = ringsRef.current;
      for (let i = rings.length - 1; i >= 0; i--) {
        const rg = rings[i];
        const elapsed = now - rg.bornAt - rg.delayMs;
        if (elapsed < 0) continue;
        if (elapsed >= rg.durationMs) {
          rings.splice(i, 1);
          continue;
        }
        const t = elapsed / rg.durationMs;
        const easeOut = 1 - Math.pow(1 - t, 3);
        const fade = Math.pow(1 - t, 1.5);
        const pt = projectPoint(rg.wx, 0.02, Z_JUDGE);
        const rx =
          (0.18 + rg.maxWorldRadius * easeOut) *
          (Math.min(width * 0.31, 410) / ROAD_HALF_WIDTH);
        const ry = rx * 0.34; // 透视压扁比例

        ctx.beginPath();
        ctx.ellipse(pt.sx, pt.sy, rx, ry, 0, 0, Math.PI * 2);
        if (rg.color === "gold") {
          ctx.strokeStyle = `rgba(255, 224, 146, ${0.84 * fade})`;
          ctx.lineWidth = 2.2 * (1 - t * 0.5);
        } else if (rg.color === "blue") {
          ctx.strokeStyle = `rgba(154, 206, 255, ${0.68 * fade})`;
          ctx.lineWidth = 1.6 * (1 - t * 0.5);
        } else {
          ctx.strokeStyle = `rgba(182, 208, 246, ${0.32 * fade})`;
          ctx.lineWidth = 1.1;
        }
        ctx.stroke();
      }

      // 7b. 与上一颗命中音符之间拉出的流光弧线（Chained Light Arc）
      const arcs = arcsRef.current;
      for (let i = arcs.length - 1; i >= 0; i--) {
        const arc = arcs[i];
        const elapsed = now - arc.bornAt;
        if (elapsed >= arc.durationMs) {
          arcs.splice(i, 1);
          continue;
        }
        const t = elapsed / arc.durationMs;
        const drawProgress = Math.min(1, t * 4.2); // 瞬间拉出整条弧线
        const fade = Math.pow(1 - t, 1.55);

        // 用分段二次贝塞尔按 drawProgress 丝滑描绘弧线
        const segs = 20;
        const maxSeg = Math.max(2, Math.round(segs * drawProgress));
        const arcGrad = ctx.createLinearGradient(
          arc.fromX,
          arc.fromY,
          arc.toX,
          arc.toY
        );
        if (arc.hasHarmony) {
          arcGrad.addColorStop(0, `rgba(164, 210, 255, ${0.35 * fade})`);
          arcGrad.addColorStop(0.5, `rgba(255, 232, 168, ${0.92 * fade})`);
          arcGrad.addColorStop(1, `rgba(255, 252, 238, ${0.98 * fade})`);
        } else {
          arcGrad.addColorStop(0, `rgba(148, 198, 255, ${0.32 * fade})`);
          arcGrad.addColorStop(0.5, `rgba(206, 232, 255, ${0.85 * fade})`);
          arcGrad.addColorStop(1, `rgba(255, 242, 204, ${0.92 * fade})`);
        }

        ctx.beginPath();
        for (let s = 0; s <= maxSeg; s++) {
          const u = s / segs;
          const invU = 1 - u;
          const x =
            invU * invU * arc.fromX +
            2 * invU * u * arc.ctrlX +
            u * u * arc.toX;
          const y =
            invU * invU * arc.fromY +
            2 * invU * u * arc.ctrlY +
            u * u * arc.toY;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        // 外层柔和辉光带
        ctx.strokeStyle = arcGrad;
        ctx.lineWidth = (arc.hasHarmony ? 7.5 : 5.5) * fade + 1;
        ctx.lineCap = "round";
        ctx.globalAlpha = 0.42;
        ctx.stroke();

        // 内层锐利流光主丝
        ctx.globalAlpha = 1;
        ctx.lineWidth = (arc.hasHarmony ? 2.4 : 1.8) * (1 - t * 0.35);
        ctx.stroke();

        // 弧线上滑行的亮点流光珠
        const headU = Math.min(1, t * 2.4);
        const invH = 1 - headU;
        const hx =
          invH * invH * arc.fromX +
          2 * invH * headU * arc.ctrlX +
          headU * headU * arc.toX;
        const hy =
          invH * invH * arc.fromY +
          2 * invH * headU * arc.ctrlY +
          headU * headU * arc.toY;
        const beadR = (arc.hasHarmony ? 9 : 6.5) * fade;
        if (beadR > 0.8) {
          const bead = ctx.createRadialGradient(hx, hy, 0, hx, hy, beadR);
          bead.addColorStop(0, `rgba(255, 254, 246, ${fade})`);
          bead.addColorStop(1, "rgba(255, 224, 148, 0)");
          ctx.fillStyle = bead;
          ctx.beginPath();
          ctx.arc(hx, hy, beadR, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 7c. 耀眼十字星芒耀斑（Starburst Flare）
      const flares = flaresRef.current;
      for (let i = flares.length - 1; i >= 0; i--) {
        const fl = flares[i];
        const elapsed = now - fl.bornAt;
        if (elapsed >= fl.durationMs) {
          flares.splice(i, 1);
          continue;
        }
        const t = elapsed / fl.durationMs;
        const pop = 1 - Math.pow(1 - Math.min(1, t * 4.5), 3);
        const fade = Math.pow(1 - t, 1.7);
        const pt = projectPoint(fl.wx, 0.08, Z_JUDGE);

        if (fl.kind === "hit") {
          const maxRay = fl.hasHarmony ? 96 : 68;
          const rayLen = maxRay * (0.45 + 0.55 * pop) * (1 - t * 0.22);

          const bloomR = (fl.hasHarmony ? 50 : 35) * (0.65 + 0.35 * pop);
          const bloom = ctx.createRadialGradient(
            pt.sx,
            pt.sy,
            0,
            pt.sx,
            pt.sy,
            bloomR
          );
          bloom.addColorStop(0, `rgba(255, 254, 246, ${0.96 * fade})`);
          bloom.addColorStop(0.32, `rgba(255, 218, 128, ${0.62 * fade})`);
          bloom.addColorStop(0.68, `rgba(148, 198, 255, ${0.24 * fade})`);
          bloom.addColorStop(1, "rgba(5, 8, 20, 0)");
          ctx.beginPath();
          ctx.arc(pt.sx, pt.sy, bloomR, 0, Math.PI * 2);
          ctx.fillStyle = bloom;
          ctx.fill();

          drawCrossStarlight(
            ctx,
            pt.sx,
            pt.sy,
            rayLen,
            fl.hasHarmony ? 3.3 : 2.5,
            0.96 * fade,
            "rgba(255, 254, 246, 1)",
            "rgba(255, 216, 126, 0.58)",
            true
          );
        } else if (fl.kind === "auto") {
          drawCrossStarlight(
            ctx,
            pt.sx,
            pt.sy,
            24 * pop,
            1.4,
            0.42 * fade,
            "rgba(220, 234, 255, 0.85)",
            "rgba(156, 194, 245, 0.3)",
            false
          );
        }
      }

      // 7d. 阻尼星尘粒子爆发（总粒子上限 ≤ 180 保持 60fps）
      const particles = particlesRef.current;
      const frameDragPow = dtSec * 60;
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        const elapsed = now - p.bornAt;
        if (elapsed >= p.lifeMs) {
          particles.splice(i, 1);
          continue;
        }
        const t = elapsed / p.lifeMs;
        const alpha = Math.pow(1 - t, 1.45);

        p.prevX = p.x;
        p.prevY = p.y;

        const damp = Math.pow(p.drag, frameDragPow);
        p.vx *= damp;
        p.vy = p.vy * damp + (isFlowing ? 26 : 12) * dtSec;
        p.x += p.vx * dtSec;
        p.y += p.vy * dtSec;

        const trailX = p.prevX - p.vx * 0.022;
        const trailY = p.prevY - p.vy * 0.022;
        ctx.beginPath();
        ctx.moveTo(trailX, trailY);
        ctx.lineTo(p.x, p.y);
        ctx.strokeStyle = p.glowColor;
        ctx.globalAlpha = alpha * 0.85;
        ctx.lineWidth = Math.max(0.8, p.size * (1 - t * 0.45));
        ctx.lineCap = "round";
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(
          p.x,
          p.y,
          Math.max(0.7, p.size * (1 - t * 0.35)),
          0,
          Math.PI * 2
        );
        ctx.fillStyle = p.color;
        ctx.globalAlpha = alpha;
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 7e. 向上轻盈飘散的发光音符（♪ / ♫）
      const glyphs = glyphsRef.current;
      for (let i = glyphs.length - 1; i >= 0; i--) {
        const g = glyphs[i];
        const elapsed = now - g.bornAt;
        if (elapsed >= g.lifeMs) {
          glyphs.splice(i, 1);
          continue;
        }
        const t = elapsed / g.lifeMs;
        const sec = elapsed / 1000;
        const fadeIn = Math.min(1, t * 5);
        const fadeOut = Math.pow(1 - t, 1.35);
        const alpha = fadeIn * fadeOut;

        const gx = g.x + Math.sin(sec * g.swayFreq + g.phase) * g.swayAmp;
        const gy = g.y + g.vy * sec * (1 - t * 0.25);
        const scale = 0.85 + Math.sin(Math.min(1, t * 2.5) * Math.PI * 0.5) * 0.28;

        ctx.save();
        ctx.translate(gx, gy);
        ctx.scale(scale, scale);

        const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, g.size * 1.15);
        if (g.color === "gold") {
          glow.addColorStop(0, `rgba(255, 232, 168, ${0.42 * alpha})`);
          glow.addColorStop(1, "rgba(255, 214, 128, 0)");
        } else {
          glow.addColorStop(0, `rgba(176, 218, 255, ${0.4 * alpha})`);
          glow.addColorStop(1, "rgba(136, 192, 255, 0)");
        }
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(0, 0, g.size * 1.15, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = `500 ${g.size}px "Playfair Display", Georgia, serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle =
          g.color === "gold"
            ? `rgba(255, 246, 212, ${alpha})`
            : `rgba(222, 240, 255, ${alpha})`;
        ctx.fillText(g.glyph, 0, 0);
        ctx.restore();
      }
      ctx.restore();

      // 8. 预备拍极简悬浮数字（4 -> 3 -> 2 -> 1，柔和浮在判定带上方）
      if (activeStatus === "countin" && countinNumberRef.current !== null) {
        const pulseElapsed = Math.min(1, (now - countinPulseTsRef.current) / 460);
        const scale = 1 + (1 - pulseElapsed) * 0.22;
        const fade = 0.92 - pulseElapsed * 0.28;
        const cx = width * 0.5;
        const cy = judgeY - 82;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(scale, scale);

        const halo = ctx.createRadialGradient(0, 0, 2, 0, 0, 42);
        halo.addColorStop(0, `rgba(255, 224, 146, ${0.26 * fade})`);
        halo.addColorStop(1, "rgba(5, 8, 20, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 0, 42, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = '600 44px "Playfair Display", Georgia, serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = `rgba(255, 242, 202, ${fade})`;
        ctx.fillText(String(countinNumberRef.current), 0, 0);
        ctx.restore();
      }
    },
    [projectPoint]
  );

  /**
   * 全程连续 60fps requestAnimationFrame 驱动循环
   */
  const startStageLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    lastFrameTsRef.current = performance.now();

    const tick = (now: number) => {
      const rawDt = (now - lastFrameTsRef.current) / 1000;
      lastFrameTsRef.current = now;
      const dtSec = Math.min(0.05, Math.max(0.001, rawDt));

      const activeStatus = statusRef.current;
      const { beatMs, notes, totalBeats } = scheduleRef.current;

      if (
        activeStatus === "countin" ||
        activeStatus === "playing" ||
        activeStatus === "demo"
      ) {
        const songElapsedMs = now - songOriginMsRef.current;
        const beat = songElapsedMs / beatMs;
        currentBeatRef.current = beat;
        // 两侧山湖夜景推进速度与曲目 BPM 严丝合缝同步
        worldZRef.current += (dtSec * 1000 / beatMs) * Z_UNITS_PER_BEAT;

        // 1. 预备拍（-4 -> 0）计数与轻柔节拍点
        if (activeStatus === "countin") {
          const floored = Math.floor(beat);
          if (floored < 0 && floored !== lastPulseBeatRef.current) {
            lastPulseBeatRef.current = floored;
            const countdown = Math.min(COUNTIN_BEATS, Math.max(1, -floored));
            countinNumberRef.current = countdown;
            countinPulseTsRef.current = now;
            audioEngine.playOrbitPulse(floored === -COUNTIN_BEATS);
          }

          if (beat >= 0) {
            statusRef.current = "playing";
            setStatus("playing");
            countinNumberRef.current = null;
          }
        }

        // 2. 乐曲正拍期间的可选节拍心跳托底
        if (
          (statusRef.current === "playing" || statusRef.current === "demo") &&
          beat >= 0 &&
          beat <= totalBeats + 0.5
        ) {
          const wholeBeat = Math.floor(beat);
          if (wholeBeat !== lastPulseBeatRef.current) {
            lastPulseBeatRef.current = wholeBeat;
            if (heartbeatEnabledRef.current) {
              audioEngine.playOrbitPulse(wholeBeat % 4 === 0);
            }
          }
        }

        // 3. 示范试听：到点满音量自动奏响并触发全套 3D 击中特效
        if (statusRef.current === "demo") {
          let cursor = nextPendingIndexRef.current;
          while (cursor < notes.length) {
            const note = notes[cursor];
            if (noteStatesRef.current[cursor] === "pending") {
              if (songElapsedMs >= note.timeMs) {
                fireScheduledNote(note, "hit");
              } else {
                break;
              }
            }
            cursor += 1;
          }
        }

        // 4. 演奏模式：漏拍超过 +180ms 保持 0.45 柔和音量顺滑代奏不断流
        if (statusRef.current === "playing") {
          let cursor = nextPendingIndexRef.current;
          while (cursor < notes.length) {
            const note = notes[cursor];
            if (noteStatesRef.current[cursor] === "pending") {
              if (songElapsedMs - note.timeMs > AUTO_PLAY_LAG_MS) {
                fireScheduledNote(note, "auto");
              } else {
                break;
              }
            }
            cursor += 1;
          }
        }

        // 5. 全曲柔和收束
        if (
          (statusRef.current === "playing" || statusRef.current === "demo") &&
          nextPendingIndexRef.current >= notes.length &&
          beat >= totalBeats + 1.4
        ) {
          statusRef.current = "completed";
          setStatus("completed");
        }
      } else if (activeStatus === "idle" || activeStatus === "completed") {
        // 待机与终曲时保持极轻缓的夜色低空巡航感
        worldZRef.current += dtSec * 1.45;
      }

      render3DStageFrame(now, dtSec);
      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [fireScheduledNote, render3DStageFrame]);

  const clearTransientEffects = useCallback(() => {
    flaresRef.current = [];
    ringsRef.current = [];
    arcsRef.current = [];
    glyphsRef.current = [];
    laneFlashesRef.current = [];
    particlesRef.current = [];
    lastHitAnchorRef.current = null;
    judgeBreathRef.current = 0;
  }, []);

  const resetStage = useCallback(
    (nextNoteCount?: number) => {
      const count = nextNoteCount ?? scheduleRef.current.notes.length;
      statusRef.current = "idle";
      setStatus("idle");
      currentBeatRef.current = -0.35;
      pausedBeatRef.current = -0.35;
      lastPulseBeatRef.current = null;
      noteStatesRef.current = Array.from({ length: count }, () => "pending");
      nextPendingIndexRef.current = 0;
      triggeredCountRef.current = 0;
      countinNumberRef.current = null;
      clearTransientEffects();
      setPlayedCount(0);
    },
    [clearTransientEffects]
  );

  /**
   * 开始 3D 星轨飞行演奏（带 4 拍轻柔预备拍 4 → 3 → 2 → 1）
   */
  const startPlayingWithCountIn = useCallback(() => {
    audioEngine.unlock();
    const { beatMs, notes } = scheduleRef.current;

    noteStatesRef.current = Array.from({ length: notes.length }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    clearTransientEffects();
    setPlayedCount(0);

    const now = performance.now();
    songOriginMsRef.current = now + COUNTIN_BEATS * beatMs;
    currentBeatRef.current = -COUNTIN_BEATS;
    lastPulseBeatRef.current = null;
    countinNumberRef.current = COUNTIN_BEATS;
    countinPulseTsRef.current = now;

    statusRef.current = "countin";
    setStatus("countin");
  }, [clearTransientEffects]);

  const resumeStage = useCallback(() => {
    audioEngine.unlock();
    const { beatMs } = scheduleRef.current;
    const resumeBeat = pausedBeatRef.current;
    const now = performance.now();

    songOriginMsRef.current = now - resumeBeat * beatMs;
    currentBeatRef.current = resumeBeat;
    lastPulseBeatRef.current = Math.floor(resumeBeat);

    const nextState: StageStatus = resumeBeat < 0 ? "countin" : "playing";
    statusRef.current = nextState;
    setStatus(nextState);
  }, []);

  const pauseStage = useCallback(() => {
    pausedBeatRef.current = currentBeatRef.current;
    statusRef.current = "paused";
    setStatus("paused");
  }, []);

  const handleTogglePlayPause = useCallback(() => {
    const active = statusRef.current;
    if (active === "playing" || active === "countin") {
      pauseStage();
      return;
    }
    if (active === "paused") {
      resumeStage();
      return;
    }
    startPlayingWithCountIn();
  }, [pauseStage, resumeStage, startPlayingWithCountIn]);

  const handleToggleDemo = useCallback(() => {
    if (statusRef.current === "demo") {
      resetStage();
      return;
    }

    audioEngine.unlock();
    const { beatMs, notes } = scheduleRef.current;

    noteStatesRef.current = Array.from({ length: notes.length }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    countinNumberRef.current = null;
    clearTransientEffects();
    setPlayedCount(0);

    const now = performance.now();
    songOriginMsRef.current = now + 0.45 * beatMs;
    currentBeatRef.current = -0.45;
    lastPulseBeatRef.current = -1;

    statusRef.current = "demo";
    setStatus("demo");
  }, [clearTransientEffects, resetStage]);

  /**
   * 核心踩拍处理（任意字母/数字/空格键 或 点击画面共用）
   */
  const handleStageTap = useCallback(() => {
    const active = statusRef.current;

    if (active === "idle" || active === "completed") {
      startPlayingWithCountIn();
      return;
    }

    if (active === "paused") {
      resumeStage();
      return;
    }

    if (active === "demo") {
      startPlayingWithCountIn();
      return;
    }

    const now = performance.now();
    const songElapsedMs = now - songOriginMsRef.current;
    const notes = scheduleRef.current.notes;
    const states = noteStatesRef.current;

    let bestNote: ScheduledNote | null = null;
    let bestAbsDiff = Infinity;

    for (let i = nextPendingIndexRef.current; i < notes.length; i++) {
      if (states[i] !== "pending") continue;
      const absDiff = Math.abs(songElapsedMs - notes[i].timeMs);

      if (absDiff <= HIT_WINDOW_MS && absDiff < bestAbsDiff) {
        bestAbsDiff = absDiff;
        bestNote = notes[i];
      }

      if (notes[i].timeMs - songElapsedMs > HIT_WINDOW_MS) {
        break;
      }
    }

    if (bestNote) {
      if (statusRef.current === "countin") {
        statusRef.current = "playing";
        setStatus("playing");
        countinNumberRef.current = null;
      }
      fireScheduledNote(bestNote, "hit");
    } else {
      // 窗口外轻触：在下一颗待奏音符对应轨道或中央判定带轻闪微光，不报错不扣分
      const nextNote = notes[nextPendingIndexRef.current];
      const tapLane = nextNote ? nextNote.lane : Math.floor(LANE_COUNT / 2);
      const tapWx = nextNote ? nextNote.wx : 0;
      spawnHitExplosion(tapLane, tapWx, currentBeatRef.current, false, "tap");
    }
  }, [fireScheduledNote, resumeStage, spawnHitExplosion, startPlayingWithCountIn]);

  // 视口 Retina 尺寸同步、离屏夜空山峦缓存与卸载彻底清理
  useEffect(() => {
    const syncCanvasSize = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const width = window.innerWidth;
      const height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      viewportRef.current = { width, height, dpr };

      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      backdropCanvasRef.current = buildNightStageBackdrop(width, height);
    };

    syncCanvasSize();
    window.addEventListener("resize", syncCanvasSize);
    startStageLoop();

    return () => {
      window.removeEventListener("resize", syncCanvasSize);
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [startStageLoop]);

  // 切歌时重置 3D 星轨
  useEffect(() => {
    resetStage(schedule.notes.length);
  }, [resetStage, schedule]);

  // 全局键盘监听：任意字母/数字/空格键踩拍；优先 e.code、防 e.repeat、聚焦输入框暂停、Space 阻止页面滚动
  useEffect(() => {
    const isEditableElement = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        isEditableElement(e.target) ||
        isEditableElement(document.activeElement)
      ) {
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
      }

      if (e.repeat) {
        return;
      }

      if (!isValidRhythmKey(e)) {
        return;
      }

      handleStageTap();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleStageTap]);

  const loadGeneratedSong = useCallback((nextSong: PianoSong, infoText: string) => {
    setCustomSong(nextSong);
    setSelectedSongId(nextSong.id);
    setScoreFeedback({ type: "info", text: infoText });
    inputRef.current?.blur();
  }, []);

  const handleGenerateScore = useCallback(async () => {
    if (isComposingScore) return;

    const trimmed = scoreInput.trim();
    if (!trimmed) {
      setScoreFeedback({
        type: "error",
        text: "请先粘贴简谱（如 1 1 5 5 6 6 5）或描述想弹的风格/心情。",
      });
      return;
    }

    if (isJianpuInput(trimmed)) {
      const parsed = parseJianpuToSong(trimmed);
      if (!parsed.ok) {
        setScoreFeedback({ type: "error", text: parsed.error });
        return;
      }
      const infoText = parsed.truncated
        ? `已解析自由简谱（原 ${parsed.rawNoteCount} 音，已截取前 ${parsed.song.notes.length} 音），按任意键飞驰演奏。`
        : `已解析自由简谱（共 ${parsed.song.notes.length} 音），按任意键开启夜色飞行。`;
      loadGeneratedSong(parsed.song, infoText);
      return;
    }

    if (
      trimmed.length < AI_PROMPT_MIN_LENGTH ||
      trimmed.length > AI_PROMPT_MAX_LENGTH
    ) {
      setScoreFeedback({
        type: "error",
        text: `请用 ${AI_PROMPT_MIN_LENGTH}~${AI_PROMPT_MAX_LENGTH} 字描述想弹的风格或心情，或粘贴标准简谱。`,
      });
      return;
    }

    setIsComposingScore(true);
    setScoreFeedback(null);

    try {
      const res = await fetch("/api/compose-score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: trimmed }),
      });

      const data = (await res.json().catch(() => null)) as {
        song?: PianoSong;
        isFallback?: boolean;
        error?: string;
      } | null;

      if (!res.ok) {
        setScoreFeedback({
          type: "error",
          text: data?.error ?? "谱曲服务暂时不可用，请稍后重试或直接粘贴简谱。",
        });
        return;
      }

      if (
        !data?.song ||
        !Array.isArray(data.song.notes) ||
        data.song.notes.length === 0
      ) {
        setScoreFeedback({
          type: "error",
          text: "未获取到有效乐谱，请稍后重试。",
        });
        return;
      }

      const infoText = data.isFallback
        ? `已为你载入兜底慢板《${data.song.title}》（${data.song.notes.length} 音），按任意键开始演奏。`
        : `AI 已定制《${data.song.title}》（${data.song.notes.length} 音），按任意键开始演奏。`;
      loadGeneratedSong(data.song, infoText);
    } catch {
      setScoreFeedback({
        type: "error",
        text: "网络连接波动，暂时无法生成 AI 琴谱，你仍可直接粘贴简谱跟弹。",
      });
    } finally {
      setIsComposingScore(false);
    }
  }, [isComposingScore, loadGeneratedSong, scoreInput]);

  const progressRatio =
    totalNotes > 0
      ? Math.min(100, Math.round((playedCount / totalNotes) * 100))
      : 0;
  const isRunningPlay = status === "playing" || status === "countin";
  const isDemo = status === "demo";

  return (
    <div className="fixed inset-0 h-screen w-screen overflow-hidden bg-[#040712] select-none">
      {/* 1. 铺满 100vw × 100vh 高清 Retina 3D 纵深星轨与夜色山湖舞台 */}
      <canvas
        ref={canvasRef}
        role="button"
        tabIndex={-1}
        aria-label="3D 纵深星轨舞台：按任意键或点击画面踩拍"
        onPointerDown={(e) => {
          if (e.button === 0) {
            e.preventDefault();
            handleStageTap();
          }
        }}
        className="absolute inset-0 h-full w-full cursor-pointer touch-none"
      />

      {/* 2. 顶部边缘极轻无框透明悬浮层（选曲 + 极简无框简谱/AI 输入） */}
      <div className="pointer-events-none fixed top-14 right-0 left-0 z-20 flex flex-col items-center gap-2.5 px-6 sm:top-16 sm:px-10">
        <div
          role="tablist"
          aria-label="精选曲目切换"
          className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5"
        >
          {allSongs.map((item) => {
            const isSelected = item.id === song.id;
            const isCustom = customSong !== null && item.id === customSong.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={(e) => {
                  e.currentTarget.blur();
                  setSelectedSongId(item.id);
                }}
                className={`group relative inline-flex cursor-pointer items-center gap-1.5 py-0.5 text-xs tracking-[0.14em] transition-colors duration-200 sm:text-[13px] ${
                  isSelected
                    ? "text-[#FFF6E0]"
                    : "text-[#8DA3C8]/65 hover:text-[#DCE8FF]"
                }`}
              >
                {isCustom ? (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-[#F6D68B]"
                  />
                ) : null}
                <span className="font-serif">{item.title}</span>
                {isSelected && (
                  <span
                    aria-hidden="true"
                    className="absolute right-0 -bottom-0.5 left-0 h-px bg-gradient-to-r from-transparent via-[#F6D68B]/85 to-transparent"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* 极简无框简谱 / AI 定制输入细线 */}
        <div className="pointer-events-auto flex w-full max-w-md flex-col items-center gap-1">
          <div className="flex w-full items-center gap-2 border-b border-white/12 pb-1 transition-colors duration-200 focus-within:border-[#F6D68B]/55">
            <input
              ref={inputRef}
              type="text"
              value={scoreInput}
              maxLength={240}
              disabled={isComposingScore}
              onChange={(e) => {
                setScoreInput(e.target.value);
                if (scoreFeedback) setScoreFeedback(null);
              }}
              onCompositionStart={() => {
                isImeComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isImeComposingRef.current = false;
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  if (
                    isImeComposingRef.current ||
                    e.nativeEvent.isComposing ||
                    e.keyCode === 229
                  ) {
                    return;
                  }
                  e.preventDefault();
                  void handleGenerateScore();
                }
              }}
              placeholder="粘贴简谱（如 1 1 5 5 6 6 5）或描述想弹的风格..."
              aria-label="粘贴简谱或描述想弹的风格与心情"
              className="min-w-0 flex-1 bg-transparent text-center text-xs tracking-wide text-[#EDF2FF]/90 placeholder:text-[#7E94BA]/55 focus:outline-none"
            />

            <button
              type="button"
              disabled={isComposingScore || !scoreInput.trim()}
              onClick={() => void handleGenerateScore()}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] tracking-wider text-[#F6D68B]/85 transition-opacity duration-200 hover:text-[#FFF1CC] disabled:cursor-not-allowed disabled:opacity-30"
            >
              {isComposingScore ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>谱曲中</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3 w-3" />
                  <span>生成</span>
                </>
              )}
            </button>
          </div>

          {scoreFeedback ? (
            <p
              role={scoreFeedback.type === "error" ? "alert" : "status"}
              className={`text-center text-[11px] tracking-wide ${
                scoreFeedback.type === "error"
                  ? "text-[#E69386]"
                  : "text-[#B6CAEE]/80"
              }`}
            >
              {scoreFeedback.text}
            </p>
          ) : null}
        </div>
      </div>

      {/* 3. 底部边缘极轻无框透明悬浮控制层 */}
      <div className="pointer-events-none fixed right-0 bottom-5 left-0 z-20 flex flex-col items-center gap-3 px-6 sm:bottom-7">
        {status === "idle" && (
          <p className="text-xs tracking-[0.18em] text-[#B8CCF0]/65">
            按任意键 或 轻触画面 · 沿夜色星轨向前飞行踩拍
          </p>
        )}
        {status === "paused" && (
          <p className="text-xs tracking-[0.18em] text-[#F6D68B]/75">
            已暂停 · 按任意键继续飞行
          </p>
        )}
        {status === "completed" && (
          <p className="text-xs tracking-[0.18em] text-[#F6D68B]/85">
            夜航演奏完毕 · 按任意键再飞一遍
          </p>
        )}

        {/* 极细星光进度丝线 + 曲目 BPM 读数 */}
        <div className="flex w-full max-w-sm items-center gap-3">
          <span className="font-mono text-[10px] tracking-[0.16em] text-[#8DA3C8]/65">
            {song.bpm} BPM
          </span>
          <div className="h-[1.5px] flex-1 overflow-hidden bg-white/10">
            <div
              className="h-full bg-gradient-to-r from-[#8DBBFF]/80 via-[#F6D68B] to-[#FFF8E4] transition-all duration-300 ease-out"
              style={{ width: `${progressRatio}%` }}
            />
          </div>
          <span className="font-mono text-[10px] tracking-[0.16em] text-[#8DA3C8]/75">
            <strong className="font-normal text-[#F6D68B]">
              {Math.min(playedCount, totalNotes)}
            </strong>
            /{totalNotes}
          </span>
        </div>

        {/* 极轻无框控制按钮行 */}
        <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-5 sm:gap-7">
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              handleTogglePlayPause();
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs tracking-[0.14em] text-[#FFF4D6] transition-colors duration-200 hover:text-white"
          >
            {isRunningPlay ? (
              <>
                <Pause className="h-3.5 w-3.5 text-[#F6D68B]" />
                <span>暂停</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current text-[#F6D68B]" />
                <span>{status === "paused" ? "继续" : "开始演奏"}</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              handleToggleDemo();
            }}
            className={`inline-flex cursor-pointer items-center gap-1.5 text-xs tracking-[0.14em] transition-colors duration-200 ${
              isDemo
                ? "text-[#F2A69A] hover:text-[#FFC4BA]"
                : "text-[#A7BBE0]/80 hover:text-[#EDF4FF]"
            }`}
          >
            {isDemo ? (
              <>
                <Square className="h-3 w-3 fill-current" />
                <span>停止试听</span>
              </>
            ) : (
              <>
                <Headphones className="h-3.5 w-3.5 text-[#9CC2FF]/85" />
                <span>示范试听</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              resetStage();
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs tracking-[0.14em] text-[#A7BBE0]/80 transition-colors duration-200 hover:text-[#EDF4FF]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>重来</span>
          </button>

          <button
            type="button"
            aria-pressed={heartbeatEnabled}
            onClick={(e) => {
              e.currentTarget.blur();
              setHeartbeatEnabled((prev) => !prev);
            }}
            className={`inline-flex cursor-pointer items-center gap-1.5 text-xs tracking-[0.14em] transition-colors duration-200 ${
              heartbeatEnabled
                ? "text-[#F6D68B]/90 hover:text-[#FFF1CC]"
                : "text-[#7A90B6]/55 hover:text-[#B8CCF0]"
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>节拍心跳</span>
          </button>
        </div>
      </div>
    </div>
  );
}
