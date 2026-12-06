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

type GalaxyStatus =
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
  yRatio: number; // 0.25 (高音偏上) ~ 0.72 (低音偏下)
  harmony?: readonly number[];
  hasHarmony: boolean;
  primaryLabel: string;
  secondaryLabel: string;
  normalizedX: number;
}

interface SplinePoint {
  beat: number;
  yRatio: number;
}

interface BackgroundStar {
  x: number; // 0..1 归一化坐标
  y: number; // 0..1 归一化坐标
  layer: 0 | 1 | 2;
  radius: number;
  baseAlpha: number;
  twinkleSpeed: number;
  twinklePhase: number;
  tint: "cool" | "warm" | "white";
}

interface StarburstFlare {
  beatTime: number;
  yRatio: number;
  bornAt: number;
  durationMs: number;
  hasHarmony: boolean;
  kind: "hit" | "auto" | "tap";
}

interface ShockwaveRing {
  beatTime: number;
  yRatio: number;
  bornAt: number;
  durationMs: number;
  maxRadius: number;
  delayMs: number;
  color: "gold" | "silver" | "soft";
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

interface TrackFlash {
  beatTime: number;
  bornAt: number;
  durationMs: number;
  hasHarmony: boolean;
}

const AI_PROMPT_MIN_LENGTH = 2;
const AI_PROMPT_MAX_LENGTH = 120;

/** 银河星轨舞台与节奏判定常量 */
const METEOR_ANCHOR_RATIO = 0.32; // 领航流星稳定在屏幕左侧 32% 黄金位
const COUNTIN_BEATS = 4; // 开曲前 4 拍轻柔预备拍（4 -> 3 -> 2 -> 1）
const HIT_WINDOW_MS = 220; // ±220ms 宽松治愈命中窗口
const AUTO_PLAY_LAG_MS = 180; // 漏拍超过 +180ms 柔声代奏不断流
const AUTO_PLAY_GAIN_SCALE = 0.45; // 漏拍柔和音量缩放
const MAX_ACTIVE_PARTICLES = 180; // 同屏活跃爆发粒子硬上限，保障 Retina 全屏 60fps
const MAX_ACTIVE_FLARES = 20;
const MAX_ACTIVE_RINGS = 28;
const MAX_TRACK_FLASHES = 12;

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

function generateParallaxStars(): BackgroundStar[] {
  const rand = createSeededRandom(20260314);
  const stars: BackgroundStar[] = [];

  // 3 层远景微光星尘：压低亮度做深邃衬托，把最高对比度留给星轨、亮星与爆发星芒
  const layerConfigs: {
    layer: 0 | 1 | 2;
    count: number;
    rMin: number;
    rMax: number;
    aMin: number;
    aMax: number;
  }[] = [
    { layer: 0, count: 68, rMin: 0.5, rMax: 0.9, aMin: 0.1, aMax: 0.24 },
    { layer: 1, count: 44, rMin: 0.8, rMax: 1.35, aMin: 0.16, aMax: 0.34 },
    { layer: 2, count: 22, rMin: 1.1, rMax: 1.75, aMin: 0.22, aMax: 0.42 },
  ];

  for (const cfg of layerConfigs) {
    for (let i = 0; i < cfg.count; i++) {
      const tintPick = rand();
      const tint: BackgroundStar["tint"] =
        tintPick < 0.52 ? "cool" : tintPick < 0.82 ? "white" : "warm";
      stars.push({
        x: rand(),
        y: rand(),
        layer: cfg.layer,
        radius: cfg.rMin + rand() * (cfg.rMax - cfg.rMin),
        baseAlpha: cfg.aMin + rand() * (cfg.aMax - cfg.aMin),
        twinkleSpeed: 0.5 + rand() * 1.4,
        twinklePhase: rand() * Math.PI * 2,
        tint,
      });
    }
  }
  return stars;
}

const PARALLAX_STARS: readonly BackgroundStar[] = generateParallaxStars();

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
 * 在离线画布上预渲染深空午夜渐变 + 极其克制的斜向银河星云雾光，
 * 避免全屏 Retina 每帧重复计算多个大尺寸径向渐变，保证 60fps。
 */
function buildGalaxyBackdropCanvas(
  width: number,
  height: number
): HTMLCanvasElement {
  const off = document.createElement("canvas");
  off.width = Math.max(1, Math.round(width));
  off.height = Math.max(1, Math.round(height));
  const ctx = off.getContext("2d");
  if (!ctx) return off;

  // 1. 深邃午夜星河线性渐变底色（#050814 ~ #0C1328）
  const baseGrad = ctx.createLinearGradient(0, 0, width * 0.45, height);
  baseGrad.addColorStop(0, "#050814");
  baseGrad.addColorStop(0.48, "#080E20");
  baseGrad.addColorStop(0.82, "#0C1328");
  baseGrad.addColorStop(1, "#060916");
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. 极其克制的斜向银河星云雾光（深邃压暗，仅作层次衬托）
  ctx.save();
  ctx.translate(width * 0.52, height * 0.48);
  ctx.rotate(-0.22);

  const bandA = ctx.createRadialGradient(
    -width * 0.14,
    0,
    10,
    -width * 0.14,
    0,
    width * 0.56
  );
  bandA.addColorStop(0, "rgba(34, 58, 114, 0.14)");
  bandA.addColorStop(0.45, "rgba(22, 38, 78, 0.08)");
  bandA.addColorStop(1, "rgba(8, 14, 32, 0)");
  ctx.scale(1.45, 0.48);
  ctx.fillStyle = bandA;
  ctx.fillRect(-width, -height, width * 2, height * 2);
  ctx.restore();

  // 第二层极淡暖星尘雾气（偏右上，低饱和微暖）
  ctx.save();
  ctx.translate(width * 0.64, height * 0.36);
  ctx.rotate(-0.18);
  const bandB = ctx.createRadialGradient(0, 0, 8, 0, 0, width * 0.36);
  bandB.addColorStop(0, "rgba(138, 112, 82, 0.045)");
  bandB.addColorStop(0.55, "rgba(44, 66, 112, 0.04)");
  bandB.addColorStop(1, "rgba(5, 8, 20, 0)");
  ctx.scale(1.3, 0.42);
  ctx.fillStyle = bandB;
  ctx.fillRect(-width, -height, width * 2, height * 2);
  ctx.restore();

  // 四周极轻暗角，凝聚中央银河纵深感
  const vignette = ctx.createRadialGradient(
    width * 0.45,
    height * 0.5,
    Math.min(width, height) * 0.25,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.78
  );
  vignette.addColorStop(0, "rgba(5, 8, 20, 0)");
  vignette.addColorStop(1, "rgba(3, 5, 13, 0.48)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);

  return off;
}

/**
 * Catmull-Rom 样条插值：计算任意 beat 时刻对应的星轨纵向比例 yRatio
 * 星光曲线、领航流星与流星拖尾共用此函数，确保像素级严丝合缝贴合。
 */
function evaluateSplineYRatio(
  points: readonly SplinePoint[],
  beat: number
): number {
  const len = points.length;
  if (len === 0) return 0.5;
  if (len === 1) return points[0].yRatio;
  if (beat <= points[0].beat) return points[0].yRatio;
  if (beat >= points[len - 1].beat) return points[len - 1].yRatio;

  // 二分查找 beat 所在区段 [i, i + 1]
  let lo = 0;
  let hi = len - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].beat <= beat) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const p1 = points[lo];
  const p2 = points[lo + 1];
  const p0 = points[Math.max(0, lo - 1)];
  const p3 = points[Math.min(len - 1, lo + 2)];

  const span = p2.beat - p1.beat;
  const t = span > 0.0001 ? (beat - p1.beat) / span : 0;
  const t2 = t * t;
  const t3 = t2 * t;

  const y0 = p0.yRatio;
  const y1 = p1.yRatio;
  const y2 = p2.yRatio;
  const y3 = p3.yRatio;

  const y =
    0.5 *
    (2 * y1 +
      (-y0 + y2) * t +
      (2 * y0 - 5 * y1 + 4 * y2 - y3) * t2 +
      (-y0 + 3 * y1 - 3 * y2 + y3) * t3);

  return Math.min(0.78, Math.max(0.21, y));
}

/**
 * 绘制精致的四向尖锐十字星芒（含可选 45° 副芒）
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
    grad.addColorStop(0.35, colorEdge);
    grad.addColorStop(0.5, colorCore);
    grad.addColorStop(0.65, colorEdge);
    grad.addColorStop(1, "rgba(255, 255, 255, 0)");

    ctx.globalAlpha = axisAlpha;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(-len, 0);
    ctx.quadraticCurveTo(0, -width, len, 0);
    ctx.quadraticCurveTo(0, width, -len, 0);
    ctx.fill();
  };

  // 主水平芒 + 主垂直芒
  drawAxis(rayLen, thickness, alpha);
  ctx.rotate(Math.PI / 2);
  drawAxis(rayLen * 0.92, thickness, alpha);

  // 可选 45° 斜副芒（用于华丽按键爆发与重拍星芒）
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
  const [status, setStatus] = useState<GalaxyStatus>("idle");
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

  // 预计算每个音符的时间轴、音高纵向比例与平滑样条控制点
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
      // 高音在星河偏上方 (0.27)，低音在星河偏下方 (0.71)，为上下极轻悬浮层留出充裕留白
      const yRatio = 0.71 - pitchNorm * 0.44;
      const normalizedX = 0.18 + pitchNorm * 0.64;

      notes.push({
        index: i,
        beatTime: accBeats,
        timeMs: accBeats * beatMs,
        midi: n.midi,
        yRatio,
        harmony: n.harmony,
        hasHarmony: Boolean(n.harmony && n.harmony.length > 0),
        primaryLabel: labels.primary,
        secondaryLabel: labels.secondary,
        normalizedX,
      });
      accBeats += Math.max(0.25, n.beats);
    }

    // 构造首尾自然延展的 Catmull-Rom 控制点，让星轨优雅穿过整片视口
    const splinePoints: SplinePoint[] = [];
    if (notes.length > 0) {
      const first = notes[0];
      const last = notes[notes.length - 1];
      splinePoints.push(
        { beat: first.beatTime - 10, yRatio: 0.52 },
        { beat: first.beatTime - 4, yRatio: (first.yRatio + 0.52) / 2 }
      );
      for (const n of notes) {
        splinePoints.push({ beat: n.beatTime, yRatio: n.yRatio });
      }
      splinePoints.push(
        { beat: last.beatTime + 4, yRatio: (last.yRatio + 0.48) / 2 },
        { beat: last.beatTime + 12, yRatio: 0.48 }
      );
    }

    return {
      beatMs,
      notes,
      splinePoints,
      totalBeats: accBeats,
    };
  }, [song]);

  // 全部 60fps 渲染与时间轴状态放在 ref 中，彻底避免 React 重渲染抖动
  const statusRef = useRef<GalaxyStatus>("idle");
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

  // 银河视差漂移与电影级爆发特效容器
  const driftOffsetRef = useRef<number>(0);
  const lastFrameTsRef = useRef<number>(0);
  const screenBreathRef = useRef<number>(0); // 0..1 极轻微画面光晕呼吸感
  const flaresRef = useRef<StarburstFlare[]>([]);
  const ringsRef = useRef<ShockwaveRing[]>([]);
  const particlesRef = useRef<BurstParticle[]>([]);
  const trackFlashesRef = useRef<TrackFlash[]>([]);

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

  const getPxPerBeat = useCallback((width: number): number => {
    return Math.max(110, Math.min(188, width * 0.13));
  }, []);

  /**
   * 命中亮星时触发华丽电影级爆发：
   * 多层次十字星芒耀斑 + 双层星环光波扩散 + 24~36 颗带阻尼流光拖尾粒子 + 星轨局部瞬时提亮 + 画面微呼吸光晕
   */
  const spawnHitExplosion = useCallback(
    (
      beatTime: number,
      yRatio: number,
      hasHarmony: boolean,
      kind: "hit" | "auto" | "tap"
    ) => {
      const now = performance.now();
      const { width, height } = viewportRef.current;
      const pxPerBeat = getPxPerBeat(width);
      const anchorX = width * METEOR_ANCHOR_RATIO;
      const sx = anchorX + (beatTime - currentBeatRef.current) * pxPerBeat;
      const sy = yRatio * height;

      // 1. 十字星芒耀斑
      flaresRef.current.push({
        beatTime,
        yRatio,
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
        // 2. 双层流光星环光波扩散（内层明金 + 外层稍缓银蓝）
        ringsRef.current.push(
          {
            beatTime,
            yRatio,
            bornAt: now,
            durationMs: hasHarmony ? 560 : 470,
            maxRadius: hasHarmony ? 78 : 58,
            delayMs: 0,
            color: "gold",
          },
          {
            beatTime,
            yRatio,
            bornAt: now,
            durationMs: hasHarmony ? 760 : 620,
            maxRadius: hasHarmony ? 116 : 86,
            delayMs: 65,
            color: "silver",
          }
        );
        if (ringsRef.current.length > MAX_ACTIVE_RINGS) {
          ringsRef.current.splice(0, ringsRef.current.length - MAX_ACTIVE_RINGS);
        }

        // 3. 星轨局部瞬时提亮
        trackFlashesRef.current.push({
          beatTime,
          bornAt: now,
          durationMs: hasHarmony ? 600 : 480,
          hasHarmony,
        });
        if (trackFlashesRef.current.length > MAX_TRACK_FLASHES) {
          trackFlashesRef.current.splice(
            0,
            trackFlashesRef.current.length - MAX_TRACK_FLASHES
          );
        }

        // 4. 24~36 颗带阻尼减速与流光拖尾的金色/银蓝星尘粒子迸发
        const count = hasHarmony ? 34 : 25;
        const list = particlesRef.current;
        if (list.length + count > MAX_ACTIVE_PARTICLES) {
          const excess = list.length + count - MAX_ACTIVE_PARTICLES;
          list.splice(0, Math.min(excess, list.length));
        }

        for (let i = 0; i < count; i++) {
          const angle =
            (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.34;
          const speed =
            (hasHarmony ? 170 : 135) +
            Math.random() * (hasHarmony ? 250 : 200);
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
            vy: Math.sin(angle) * speed,
            drag: 0.905 + Math.random() * 0.045,
            size: (hasHarmony ? 1.5 : 1.2) + Math.random() * 1.9,
            bornAt: now,
            lifeMs: 460 + Math.random() * 440,
            color: palette.core,
            glowColor: palette.glow,
          });
        }

        // 5. 极轻微画面光晕呼吸感
        screenBreathRef.current = Math.min(
          1,
          screenBreathRef.current + (hasHarmony ? 0.72 : 0.45)
        );
      } else if (kind === "auto") {
        // 漏拍柔和代奏：星辰轻闪一圈柔和微光，不破坏氛围
        ringsRef.current.push({
          beatTime,
          yRatio,
          bornAt: now,
          durationMs: 420,
          maxRadius: 34,
          delayMs: 0,
          color: "soft",
        });
      } else {
        // 窗口外轻触：流星处极轻星尘涟漪，不报错不扣分
        ringsRef.current.push({
          beatTime,
          yRatio,
          bornAt: now,
          durationMs: 320,
          maxRadius: 28,
          delayMs: 0,
          color: "soft",
        });
      }
    },
    [getPxPerBeat]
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

      spawnHitExplosion(note.beatTime, note.yRatio, note.hasHarmony, kind);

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
   * 单帧全屏 100vw×100vh 高清 Retina 银河星轨渲染
   */
  const renderGalaxyFrame = useCallback(
    (now: number, dtSec: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const { width, height, dpr } = viewportRef.current;
      if (width <= 0 || height <= 0) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 1. 预渲染深空午夜星河渐变 + 克制斜向银河星云雾光
      const backdrop = backdropCanvasRef.current;
      if (backdrop) {
        ctx.drawImage(backdrop, 0, 0, width, height);
      } else {
        ctx.fillStyle = "#050814";
        ctx.fillRect(0, 0, width, height);
      }

      const activeStatus = statusRef.current;
      const isFlowing =
        activeStatus === "countin" ||
        activeStatus === "playing" ||
        activeStatus === "demo";

      // 视差星尘连续平滑漂移
      const driftSpeed = isFlowing ? 0.036 : 0.008;
      driftOffsetRef.current += dtSec * driftSpeed;

      // 2. 三层缓慢视差漂移的远景微光星尘（additive blending 'lighter'，压低亮度作深邃衬托）
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const layerSpeeds = [0.22, 0.55, 1.05] as const;

      for (let i = 0; i < PARALLAX_STARS.length; i++) {
        const star = PARALLAX_STARS[i];
        const speedMul = layerSpeeds[star.layer];
        let sx = (star.x - driftOffsetRef.current * speedMul) % 1;
        if (sx < 0) sx += 1;
        const px = sx * width;
        const py = star.y * height;

        const twinkle =
          0.74 + 0.26 * Math.sin(now * 0.001 * star.twinkleSpeed + star.twinklePhase);
        const alpha = star.baseAlpha * twinkle;

        const fill =
          star.tint === "cool"
            ? `rgba(162, 198, 255, ${alpha})`
            : star.tint === "warm"
              ? `rgba(248, 224, 178, ${alpha})`
              : `rgba(232, 240, 255, ${alpha})`;

        ctx.beginPath();
        ctx.arc(px, py, star.radius, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();

        if (star.layer === 2 && star.radius > 1.45) {
          ctx.beginPath();
          ctx.arc(px, py, star.radius * 2.6, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(180, 210, 255, ${alpha * 0.22})`;
          ctx.fill();
        }
      }
      ctx.restore();

      const { notes, splinePoints } = scheduleRef.current;
      const states = noteStatesRef.current;
      const beat = currentBeatRef.current;
      const pxPerBeat = getPxPerBeat(width);
      const anchorX = width * METEOR_ANCHOR_RATIO;
      const meteorY = evaluateSplineYRatio(splinePoints, beat) * height;

      // 极轻微画面光晕呼吸感（随按键命中柔和呼吸衰减）
      if (screenBreathRef.current > 0.003) {
        screenBreathRef.current = Math.max(
          0,
          screenBreathRef.current * Math.pow(0.06, dtSec)
        );
        const b = screenBreathRef.current;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const breathGrad = ctx.createRadialGradient(
          anchorX,
          meteorY,
          10,
          anchorX,
          meteorY,
          Math.max(width, height) * 0.44
        );
        breathGrad.addColorStop(0, `rgba(255, 224, 152, ${0.065 * b})`);
        breathGrad.addColorStop(0.45, `rgba(130, 178, 255, ${0.03 * b})`);
        breathGrad.addColorStop(1, "rgba(5, 8, 20, 0)");
        ctx.fillStyle = breathGrad;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }

      // 3. 贯穿银河的丝滑发光星光曲线（Catmull-Rom 样条，高对比度辉光焦点）
      if (splinePoints.length >= 2) {
        const leftBeats = anchorX / pxPerBeat + 0.6;
        const rightBeats = (width - anchorX) / pxPerBeat + 0.6;
        const startBeat = beat - leftBeats;
        const endBeat = beat + rightBeats;
        const sampleCount = Math.min(180, Math.max(72, Math.round(width / 10)));
        const stepBeat = (endBeat - startBeat) / sampleCount;

        ctx.save();
        ctx.globalCompositeOperation = "lighter";

        // 3a. 外层银河丝带柔光
        const auraGrad = ctx.createLinearGradient(0, 0, width, 0);
        auraGrad.addColorStop(0, "rgba(116, 162, 245, 0.015)");
        auraGrad.addColorStop(
          METEOR_ANCHOR_RATIO * 0.85,
          "rgba(164, 202, 255, 0.14)"
        );
        auraGrad.addColorStop(
          METEOR_ANCHOR_RATIO + 0.04,
          "rgba(252, 222, 154, 0.24)"
        );
        auraGrad.addColorStop(0.78, "rgba(156, 198, 255, 0.16)");
        auraGrad.addColorStop(1, "rgba(116, 162, 245, 0.03)");

        ctx.beginPath();
        for (let s = 0; s <= sampleCount; s++) {
          const b = startBeat + s * stepBeat;
          const x = anchorX + (b - beat) * pxPerBeat;
          const y = evaluateSplineYRatio(splinePoints, b) * height;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = auraGrad;
        ctx.lineWidth = 10;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();

        // 3b. 内层锐利高亮星光主线
        const coreGrad = ctx.createLinearGradient(0, 0, width, 0);
        coreGrad.addColorStop(0, "rgba(160, 194, 255, 0.04)");
        coreGrad.addColorStop(
          METEOR_ANCHOR_RATIO * 0.9,
          "rgba(204, 224, 255, 0.32)"
        );
        coreGrad.addColorStop(
          METEOR_ANCHOR_RATIO,
          "rgba(255, 242, 204, 0.88)"
        );
        coreGrad.addColorStop(0.72, "rgba(220, 236, 255, 0.68)");
        coreGrad.addColorStop(1, "rgba(164, 202, 255, 0.1)");

        ctx.strokeStyle = coreGrad;
        ctx.lineWidth = 1.9;
        ctx.stroke();

        // 3c. 按键命中瞬间：星轨局部瞬时提亮
        const flashes = trackFlashesRef.current;
        for (let i = flashes.length - 1; i >= 0; i--) {
          const fl = flashes[i];
          const elapsed = now - fl.bornAt;
          if (elapsed >= fl.durationMs) {
            flashes.splice(i, 1);
            continue;
          }
          const t = elapsed / fl.durationMs;
          const intensity = Math.pow(1 - t, 1.8);
          const halfSpan = fl.hasHarmony ? 1.15 : 0.85;
          const fStart = fl.beatTime - halfSpan;
          const fEnd = fl.beatTime + halfSpan;
          const segSteps = 22;

          const fx0 = anchorX + (fStart - beat) * pxPerBeat;
          const fx1 = anchorX + (fEnd - beat) * pxPerBeat;
          const fGrad = ctx.createLinearGradient(fx0, 0, fx1, 0);
          fGrad.addColorStop(0, "rgba(255, 228, 158, 0)");
          fGrad.addColorStop(
            0.5,
            `rgba(255, 244, 204, ${0.92 * intensity})`
          );
          fGrad.addColorStop(1, "rgba(255, 228, 158, 0)");

          ctx.beginPath();
          for (let s = 0; s <= segSteps; s++) {
            const b = fStart + (s / segSteps) * (fEnd - fStart);
            const x = anchorX + (b - beat) * pxPerBeat;
            const y = evaluateSplineYRatio(splinePoints, b) * height;
            if (s === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = fGrad;
          ctx.lineWidth = fl.hasHarmony ? 6.5 * intensity + 1.5 : 4.5 * intensity + 1.2;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 4. 线上音符星辰（高对比度明亮星辰；和声重拍星更大更亮带十字星芒；已过星辰温柔渐暗）
      ctx.save();
      ctx.globalCompositeOperation = "lighter";

      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        const nx = anchorX + (n.beatTime - beat) * pxPerBeat;
        if (nx < -70) continue;
        if (nx > width + 80) break;

        const ny = n.yRatio * height;
        const deltaBeat = n.beatTime - beat;
        const noteState = states[i] ?? "pending";

        // 视口边缘柔和淡入淡出
        let edgeFade = 1;
        if (nx > width - 90) {
          edgeFade = Math.max(0, (width + 40 - nx) / 130);
        } else if (nx < 110) {
          edgeFade = Math.max(0, (nx + 40) / 150);
        }

        const isPending = noteState === "pending";
        const isImminent =
          isPending && deltaBeat >= -0.18 && deltaBeat <= 0.42;

        // 已驶过的星辰温柔渐暗，不留杂乱感
        const passedFade =
          !isPending
            ? Math.max(0.14, 0.46 - Math.max(0, -deltaBeat) * 0.14)
            : 1;
        const alpha = edgeFade * passedFade;
        if (alpha <= 0.02) continue;

        const baseCoreR = n.hasHarmony ? 6.4 : 4.3;
        const coreR = isImminent ? baseCoreR * 1.24 : baseCoreR;
        const haloR = n.hasHarmony
          ? isImminent
            ? 38
            : 29
          : isImminent
            ? 26
            : 19;

        // 外层星光晕
        const halo = ctx.createRadialGradient(nx, ny, 0, nx, ny, haloR);
        if (n.hasHarmony) {
          halo.addColorStop(0, `rgba(255, 248, 224, ${0.95 * alpha})`);
          halo.addColorStop(0.28, `rgba(250, 208, 122, ${0.58 * alpha})`);
          halo.addColorStop(0.62, `rgba(148, 192, 255, ${0.22 * alpha})`);
          halo.addColorStop(1, "rgba(12, 19, 40, 0)");
        } else {
          halo.addColorStop(0, `rgba(255, 252, 242, ${0.92 * alpha})`);
          halo.addColorStop(0.32, `rgba(186, 218, 255, ${0.48 * alpha})`);
          halo.addColorStop(1, "rgba(12, 19, 40, 0)");
        }
        ctx.beginPath();
        ctx.arc(nx, ny, haloR, 0, Math.PI * 2);
        ctx.fillStyle = halo;
        ctx.fill();

        // 重拍和声星：柔和外星环 + 微弱十字星芒
        if (n.hasHarmony && isPending) {
          ctx.beginPath();
          ctx.arc(nx, ny, isImminent ? 13.5 : 11.2, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(252, 218, 146, ${0.42 * alpha})`;
          ctx.lineWidth = 1;
          ctx.stroke();

          drawCrossStarlight(
            ctx,
            nx,
            ny,
            isImminent ? 26 : 19,
            1.6,
            0.78 * alpha,
            "rgba(255, 252, 240, 0.95)",
            "rgba(250, 212, 134, 0.45)",
            false
          );
        } else if (isPending) {
          drawCrossStarlight(
            ctx,
            nx,
            ny,
            isImminent ? 16 : 11,
            1.1,
            0.55 * alpha,
            "rgba(255, 252, 245, 0.9)",
            "rgba(184, 218, 255, 0.35)",
            false
          );
        }

        // 高亮星核
        ctx.beginPath();
        ctx.arc(nx, ny, coreR, 0, Math.PI * 2);
        ctx.fillStyle = isPending
          ? n.hasHarmony
            ? `rgba(255, 250, 232, ${alpha})`
            : `rgba(244, 248, 255, ${alpha})`
          : `rgba(196, 214, 244, ${alpha * 0.72})`;
        ctx.fill();

        // 极轻简谱标注（仅前方待奏亮星柔和浮现，避免视觉拥挤）
        if (isPending && deltaBeat >= -0.15 && deltaBeat <= 4.8) {
          ctx.save();
          ctx.globalCompositeOperation = "source-over";
          ctx.font = isImminent
            ? "600 11px ui-monospace, SFMono-Regular, Menlo, monospace"
            : "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillStyle = isImminent
            ? `rgba(255, 238, 194, ${0.92 * edgeFade})`
            : `rgba(188, 208, 240, ${0.58 * edgeFade})`;
          ctx.fillText(n.primaryLabel, nx, ny + (n.hasHarmony ? 16 : 13));
          ctx.restore();
        }
      }
      ctx.restore();

      // 5. 领航流星（稳驻左侧 32% 黄金位，沿星轨平滑起伏，带丝滑流光拖尾）
      ctx.save();
      ctx.globalCompositeOperation = "lighter";

      const tailBeats = isFlowing ? 0.95 : 0.42;
      const tailSteps = 20;
      for (let s = 0; s < tailSteps; s++) {
        const r0 = s / tailSteps;
        const r1 = (s + 1) / tailSteps;
        const b0 = beat - tailBeats * (1 - r0);
        const b1 = beat - tailBeats * (1 - r1);
        const x0 = anchorX + (b0 - beat) * pxPerBeat;
        const y0 = evaluateSplineYRatio(splinePoints, b0) * height;
        const x1 = anchorX + (b1 - beat) * pxPerBeat;
        const y1 = evaluateSplineYRatio(splinePoints, b1) * height;

        const segAlpha = Math.pow(r1, 2.1) * (isFlowing ? 0.88 : 0.55);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.strokeStyle =
          r1 > 0.65
            ? `rgba(255, 236, 184, ${segAlpha})`
            : `rgba(156, 202, 255, ${segAlpha * 0.85})`;
        ctx.lineWidth = 1.2 + r1 * 4.4;
        ctx.lineCap = "round";
        ctx.stroke();
      }

      // 流星外辉光
      const meteorHaloR = 26 + screenBreathRef.current * 10;
      const meteorHalo = ctx.createRadialGradient(
        anchorX,
        meteorY,
        0,
        anchorX,
        meteorY,
        meteorHaloR
      );
      meteorHalo.addColorStop(0, "rgba(255, 253, 244, 0.98)");
      meteorHalo.addColorStop(0.28, "rgba(255, 224, 146, 0.72)");
      meteorHalo.addColorStop(0.62, "rgba(136, 188, 255, 0.25)");
      meteorHalo.addColorStop(1, "rgba(5, 8, 20, 0)");
      ctx.beginPath();
      ctx.arc(anchorX, meteorY, meteorHaloR, 0, Math.PI * 2);
      ctx.fillStyle = meteorHalo;
      ctx.fill();

      // 流星微十字星芒
      drawCrossStarlight(
        ctx,
        anchorX,
        meteorY,
        18 + screenBreathRef.current * 8,
        1.5,
        0.85,
        "rgba(255, 254, 246, 0.98)",
        "rgba(255, 222, 142, 0.5)",
        false
      );

      // 流星亮白星核
      ctx.beginPath();
      ctx.arc(anchorX, meteorY, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = "#FFFDF6";
      ctx.fill();
      ctx.restore();

      // 6. 华丽电影级按键爆发渲染层（双层星环 + 多层次十字星芒耀斑 + 流光阻尼星尘粒子）
      ctx.save();
      ctx.globalCompositeOperation = "lighter";

      // 6a. 双层星环光波扩散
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
        const rx = anchorX + (rg.beatTime - beat) * pxPerBeat;
        const ry = rg.yRatio * height;
        const curR = 6 + rg.maxRadius * easeOut;
        const fade = Math.pow(1 - t, 1.5);

        ctx.beginPath();
        ctx.arc(rx, ry, curR, 0, Math.PI * 2);
        if (rg.color === "gold") {
          ctx.strokeStyle = `rgba(255, 224, 144, ${0.82 * fade})`;
          ctx.lineWidth = 2.1 * (1 - t * 0.55);
        } else if (rg.color === "silver") {
          ctx.strokeStyle = `rgba(164, 210, 255, ${0.65 * fade})`;
          ctx.lineWidth = 1.5 * (1 - t * 0.5);
        } else {
          ctx.strokeStyle = `rgba(182, 208, 246, ${0.32 * fade})`;
          ctx.lineWidth = 1.1;
        }
        ctx.stroke();
      }

      // 6b. 多层次十字星芒耀斑（Starburst Flare）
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
        const fade = Math.pow(1 - t, 1.75);
        const fx = anchorX + (fl.beatTime - beat) * pxPerBeat;
        const fy = fl.yRatio * height;

        if (fl.kind === "hit") {
          const maxRay = fl.hasHarmony ? 92 : 66;
          const rayLen = maxRay * (0.45 + 0.55 * pop) * (1 - t * 0.22);

          // 瞬时核心暖金白光绽放
          const bloomR = (fl.hasHarmony ? 48 : 34) * (0.65 + 0.35 * pop);
          const bloom = ctx.createRadialGradient(fx, fy, 0, fx, fy, bloomR);
          bloom.addColorStop(0, `rgba(255, 254, 245, ${0.95 * fade})`);
          bloom.addColorStop(0.32, `rgba(255, 218, 128, ${0.62 * fade})`);
          bloom.addColorStop(0.68, `rgba(148, 198, 255, ${0.24 * fade})`);
          bloom.addColorStop(1, "rgba(5, 8, 20, 0)");
          ctx.beginPath();
          ctx.arc(fx, fy, bloomR, 0, Math.PI * 2);
          ctx.fillStyle = bloom;
          ctx.fill();

          // 多层次十字星芒（含 45° 斜副芒）
          drawCrossStarlight(
            ctx,
            fx,
            fy,
            rayLen,
            fl.hasHarmony ? 3.2 : 2.4,
            0.96 * fade,
            "rgba(255, 254, 246, 1)",
            "rgba(255, 216, 126, 0.58)",
            true
          );
        } else if (fl.kind === "auto") {
          // 漏拍柔和轻闪
          drawCrossStarlight(
            ctx,
            fx,
            fy,
            24 * pop,
            1.4,
            0.42 * fade,
            "rgba(220, 234, 255, 0.85)",
            "rgba(156, 194, 245, 0.3)",
            false
          );
        }
      }

      // 6c. 24~36 颗带阻尼减速与流光拖尾的金色/银蓝星尘粒子（总量严格 ≤ 180）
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
        p.vy *= damp;
        // 轻微跟随星河向左飘逸
        p.x += (p.vx - (isFlowing ? 32 : 6)) * dtSec;
        p.y += p.vy * dtSec;

        // 流光拖尾线段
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

        // 亮星尘头部
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.7, p.size * (1 - t * 0.35)), 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = alpha;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.restore();

      // 7. 预备拍极简悬浮数字（4 -> 3 -> 2 -> 1，柔和呼吸浮在流星上方）
      if (activeStatus === "countin" && countinNumberRef.current !== null) {
        const pulseElapsed = Math.min(1, (now - countinPulseTsRef.current) / 460);
        const scale = 1 + (1 - pulseElapsed) * 0.22;
        const fade = 0.92 - pulseElapsed * 0.28;
        const cy = Math.max(height * 0.22, meteorY - 68);

        ctx.save();
        ctx.translate(anchorX, cy);
        ctx.scale(scale, scale);

        const halo = ctx.createRadialGradient(0, 0, 2, 0, 0, 38);
        halo.addColorStop(0, `rgba(255, 224, 146, ${0.24 * fade})`);
        halo.addColorStop(1, "rgba(5, 8, 20, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 0, 38, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = '600 42px "Playfair Display", Georgia, serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = `rgba(255, 240, 198, ${fade})`;
        ctx.fillText(String(countinNumberRef.current), 0, 0);
        ctx.restore();
      }
    },
    [getPxPerBeat]
  );

  /**
   * 全程连续 60fps requestAnimationFrame 驱动循环
   */
  const startGalaxyLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    lastFrameTsRef.current = performance.now();

    const tick = (now: number) => {
      const rawDt = (now - lastFrameTsRef.current) / 1000;
      lastFrameTsRef.current = now;
      // 防止切后台返回后时间跳变过大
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

        // 3. 示范试听：到点满音量自动奏响并绽放华丽星芒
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
      }

      renderGalaxyFrame(now, dtSec);
      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [fireScheduledNote, renderGalaxyFrame]);

  const resetGalaxy = useCallback((nextNoteCount?: number) => {
    const count = nextNoteCount ?? scheduleRef.current.notes.length;
    statusRef.current = "idle";
    setStatus("idle");
    currentBeatRef.current = -0.35;
    pausedBeatRef.current = -0.35;
    lastPulseBeatRef.current = null;
    noteStatesRef.current = Array.from({ length: count }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    flaresRef.current = [];
    ringsRef.current = [];
    particlesRef.current = [];
    trackFlashesRef.current = [];
    screenBreathRef.current = 0;
    countinNumberRef.current = null;
    setPlayedCount(0);
  }, []);

  /**
   * 开始穿越银河演奏（带 4 拍轻柔预备拍 4 → 3 → 2 → 1）
   */
  const startPlayingWithCountIn = useCallback(() => {
    audioEngine.unlock();
    const { beatMs, notes } = scheduleRef.current;

    noteStatesRef.current = Array.from({ length: notes.length }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    flaresRef.current = [];
    ringsRef.current = [];
    particlesRef.current = [];
    trackFlashesRef.current = [];
    screenBreathRef.current = 0;
    setPlayedCount(0);

    const now = performance.now();
    songOriginMsRef.current = now + COUNTIN_BEATS * beatMs;
    currentBeatRef.current = -COUNTIN_BEATS;
    lastPulseBeatRef.current = null;
    countinNumberRef.current = COUNTIN_BEATS;
    countinPulseTsRef.current = now;

    statusRef.current = "countin";
    setStatus("countin");
  }, []);

  const resumeGalaxy = useCallback(() => {
    audioEngine.unlock();
    const { beatMs } = scheduleRef.current;
    const resumeBeat = pausedBeatRef.current;
    const now = performance.now();

    songOriginMsRef.current = now - resumeBeat * beatMs;
    currentBeatRef.current = resumeBeat;
    lastPulseBeatRef.current = Math.floor(resumeBeat);

    const nextState: GalaxyStatus = resumeBeat < 0 ? "countin" : "playing";
    statusRef.current = nextState;
    setStatus(nextState);
  }, []);

  const pauseGalaxy = useCallback(() => {
    pausedBeatRef.current = currentBeatRef.current;
    statusRef.current = "paused";
    setStatus("paused");
  }, []);

  const handleTogglePlayPause = useCallback(() => {
    const active = statusRef.current;
    if (active === "playing" || active === "countin") {
      pauseGalaxy();
      return;
    }
    if (active === "paused") {
      resumeGalaxy();
      return;
    }
    startPlayingWithCountIn();
  }, [pauseGalaxy, resumeGalaxy, startPlayingWithCountIn]);

  const handleToggleDemo = useCallback(() => {
    if (statusRef.current === "demo") {
      resetGalaxy();
      return;
    }

    audioEngine.unlock();
    const { beatMs, notes } = scheduleRef.current;

    noteStatesRef.current = Array.from({ length: notes.length }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    flaresRef.current = [];
    ringsRef.current = [];
    particlesRef.current = [];
    trackFlashesRef.current = [];
    countinNumberRef.current = null;
    setPlayedCount(0);

    const now = performance.now();
    songOriginMsRef.current = now + 0.45 * beatMs;
    currentBeatRef.current = -0.45;
    lastPulseBeatRef.current = -1;

    statusRef.current = "demo";
    setStatus("demo");
  }, [resetGalaxy]);

  /**
   * 核心踩拍处理（任意字母/数字/空格键 或 点击星空共用）
   */
  const handleGalaxyTap = useCallback(() => {
    const active = statusRef.current;

    if (active === "idle" || active === "completed") {
      startPlayingWithCountIn();
      return;
    }

    if (active === "paused") {
      resumeGalaxy();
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
      const yRatio = evaluateSplineYRatio(
        scheduleRef.current.splinePoints,
        currentBeatRef.current
      );
      spawnHitExplosion(currentBeatRef.current, yRatio, false, "tap");
    }
  }, [fireScheduledNote, resumeGalaxy, spawnHitExplosion, startPlayingWithCountIn]);

  // 视口 Retina 尺寸同步与离屏深空背景缓存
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
      backdropCanvasRef.current = buildGalaxyBackdropCanvas(width, height);
    };

    syncCanvasSize();
    window.addEventListener("resize", syncCanvasSize);
    startGalaxyLoop();

    return () => {
      window.removeEventListener("resize", syncCanvasSize);
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [startGalaxyLoop]);

  // 切歌时重置星轨
  useEffect(() => {
    resetGalaxy(schedule.notes.length);
  }, [resetGalaxy, schedule]);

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

      handleGalaxyTap();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleGalaxyTap]);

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
        ? `已解析自由简谱（原 ${parsed.rawNoteCount} 音，已截取前 ${parsed.song.notes.length} 音），按任意键穿越星轨。`
        : `已解析自由简谱（共 ${parsed.song.notes.length} 音），按任意键开启星河演奏。`;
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
    <div className="fixed inset-0 h-screen w-screen overflow-hidden bg-[#050814] select-none">
      {/* 1. 铺满 100vw × 100vh 高清 Retina 银河星轨主舞台 */}
      <canvas
        ref={canvasRef}
        role="button"
        tabIndex={-1}
        aria-label="银河星轨舞台：按任意键或点击星空踩拍"
        onPointerDown={(e) => {
          if (e.button === 0) {
            e.preventDefault();
            handleGalaxyTap();
          }
        }}
        className="absolute inset-0 h-full w-full cursor-pointer touch-none"
      />

      {/* 2. 顶部边缘极轻无框透明悬浮层（选曲 + 曲名读数 + 极简无框简谱/AI输入） */}
      <div className="pointer-events-none fixed top-14 right-0 left-0 z-20 flex flex-col items-center gap-2.5 px-6 sm:top-16 sm:px-10">
        {/* 选曲文字行（彻底去框，仅以星光微点与亮白区分当前曲目） */}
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
        {/* 状态低语提示（仅在待机、暂停或完成时极轻浮现） */}
        {status === "idle" && (
          <p className="text-xs tracking-[0.18em] text-[#B8CCF0]/65">
            按任意键 或 轻触星空 · 穿越银河踩拍
          </p>
        )}
        {status === "paused" && (
          <p className="text-xs tracking-[0.18em] text-[#F6D68B]/75">
            已暂停 · 按任意键继续滑行
          </p>
        )}
        {status === "completed" && (
          <p className="text-xs tracking-[0.18em] text-[#F6D68B]/85">
            星河演奏完毕 · 按任意键再听一遍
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
              resetGalaxy();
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
