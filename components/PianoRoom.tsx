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
type FireworkThemeKey = "champagne" | "silverBlue" | "warmCoral";

interface ScheduledNote {
  index: number;
  beatTime: number;
  timeMs: number;
  midi: number;
  nx: number; // 0.14..0.86 在夜谷星海中的归一化水平坐标
  ny: number; // 0.18..0.64 在屏幕中上部 16%~68% 间的归一化垂直坐标
  depth: number; // 0.82..1.16 轻盈三维层次感
  harmony?: readonly number[];
  hasHarmony: boolean;
  primaryLabel: string;
  secondaryLabel: string;
  normalizedX: number;
}

interface AmbientStar {
  nx: number;
  ny: number;
  radius: number;
  baseAlpha: number;
  twinkleSpeed: number;
  twinklePhase: number;
  tint: "warm" | "cool" | "white";
}

interface BokehOrb {
  nx: number;
  ny: number;
  radiusRatio: number; // 相对 min(w, h) 的大光圈失焦半径比例
  driftAmpX: number;
  driftAmpY: number;
  driftSpeed: number;
  phase: number;
  parallaxScale: number;
  colorInner: string;
  colorOuter: string;
}

interface TrailPoint {
  x: number;
  y: number;
  ts: number;
}

interface CoreFlash {
  x: number;
  y: number;
  bornAt: number;
  durationMs: number;
  theme: FireworkThemeKey;
  hasHarmony: boolean;
  kind: "hit" | "auto" | "tap";
}

interface AmbientSceneFlash {
  nx: number; // 0..1 命中水平归一化坐标，用来照亮正下方峡谷云雾
  ny: number;
  bornAt: number;
  durationMs: number;
  intensity: number;
  theme: FireworkThemeKey;
}

interface FireworkSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  drag: number;
  gravity: number;
  bornAt: number;
  lifeMs: number;
  size: number;
  headColor: string;
  trailRgb: string; // "r, g, b"
  glitterRgb: string;
  hasGlitter: boolean;
  glitterPhase: number;
  glitterFreq: number;
  trailX: Float32Array;
  trailY: Float32Array;
  trailLen: number;
  trailHead: number;
}

const AI_PROMPT_MIN_LENGTH = 2;
const AI_PROMPT_MAX_LENGTH = 120;

/** 节奏判定与 60fps 性能上限常量 */
const COUNTIN_BEATS = 4; // 4 拍柔和预备拍
const HIT_WINDOW_MS = 220; // ±220ms 宽松治愈命中窗口
const AUTO_PLAY_LAG_MS = 180; // 漏拍 +180ms 后 0.45 柔和代奏不断流
const AUTO_PLAY_GAIN_SCALE = 0.45;

const WISP_TRAIL_MAX_POINTS = 46; // 探索光团丝绸发光尾迹采样点上限
const SPARK_HISTORY_SIZE = 9; // 单根烟花火花连续弯曲尾迹采样点数
const MAX_ACTIVE_SPARKS = 260; // 同屏活跃烟花粒子硬上限，确保 60fps 丝滑
const MAX_CORE_FLASHES = 18;
const MAX_AMBIENT_FLASHES = 6;
const PARALLAX_MAX_PX = 14; // 随探索光团联动的视差位移 ±14px

const FIREWORK_THEMES: Record<
  FireworkThemeKey,
  {
    coreBright: string;
    coreMid: string;
    ringRgb: string;
    ambientSkyRgb: string;
    ambientValleyRgb: string;
    sparkPalette: readonly {
      head: string;
      trailRgb: string;
      glitterRgb: string;
    }[];
  }
> = {
  champagne: {
    coreBright: "rgba(255, 252, 240, 1)",
    coreMid: "rgba(248, 214, 148, 0.72)",
    ringRgb: "248, 216, 152",
    ambientSkyRgb: "244, 206, 138",
    ambientValleyRgb: "218, 174, 112",
    sparkPalette: [
      { head: "#FFF9E8", trailRgb: "252, 224, 162", glitterRgb: "255, 246, 214" },
      { head: "#F7D996", trailRgb: "238, 192, 118", glitterRgb: "255, 236, 186" },
      { head: "#FFECC4", trailRgb: "226, 180, 116", glitterRgb: "255, 248, 224" },
      { head: "#E8EEF8", trailRgb: "198, 214, 240", glitterRgb: "238, 246, 255" },
    ],
  },
  silverBlue: {
    coreBright: "rgba(248, 252, 255, 1)",
    coreMid: "rgba(164, 204, 248, 0.72)",
    ringRgb: "172, 210, 252",
    ambientSkyRgb: "152, 196, 244",
    ambientValleyRgb: "126, 168, 222",
    sparkPalette: [
      { head: "#F4F9FF", trailRgb: "184, 218, 255", glitterRgb: "240, 248, 255" },
      { head: "#C8E2FF", trailRgb: "140, 186, 244", glitterRgb: "216, 236, 255" },
      { head: "#E0ECFF", trailRgb: "162, 200, 242", glitterRgb: "244, 250, 255" },
      { head: "#FFF2D6", trailRgb: "244, 212, 154", glitterRgb: "255, 244, 212" },
    ],
  },
  warmCoral: {
    coreBright: "rgba(255, 248, 242, 1)",
    coreMid: "rgba(242, 172, 146, 0.72)",
    ringRgb: "242, 178, 152",
    ambientSkyRgb: "236, 168, 142",
    ambientValleyRgb: "212, 144, 120",
    sparkPalette: [
      { head: "#FFF4EC", trailRgb: "248, 188, 160", glitterRgb: "255, 238, 224" },
      { head: "#F2B69E", trailRgb: "232, 154, 128", glitterRgb: "255, 224, 206" },
      { head: "#FFE4C8", trailRgb: "246, 204, 154", glitterRgb: "255, 244, 220" },
      { head: "#F7D9A6", trailRgb: "234, 186, 132", glitterRgb: "255, 242, 214" },
    ],
  },
};

const THEME_ROTATION: readonly FireworkThemeKey[] = [
  "champagne",
  "silverBlue",
  "warmCoral",
];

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

function generateAmbientStars(): AmbientStar[] {
  const rand = createSeededRandom(20261206);
  const stars: AmbientStar[] = [];
  for (let i = 0; i < 62; i++) {
    const pick = rand();
    stars.push({
      nx: 0.03 + rand() * 0.94,
      ny: 0.04 + rand() * 0.62,
      radius: 0.55 + rand() * 1.15,
      baseAlpha: 0.14 + rand() * 0.34,
      twinkleSpeed: 0.45 + rand() * 1.35,
      twinklePhase: rand() * Math.PI * 2,
      tint: pick < 0.45 ? "warm" : pick < 0.8 ? "cool" : "white",
    });
  }
  return stars;
}

/** 前景 5 颗极大极柔的失焦散景光斑（Bokeh），拉出电影大光圈景深 */
const FOREGROUND_BOKEH_ORBS: readonly BokehOrb[] = [
  {
    nx: 0.11,
    ny: 0.78,
    radiusRatio: 0.18,
    driftAmpX: 16,
    driftAmpY: 10,
    driftSpeed: 0.22,
    phase: 0.4,
    parallaxScale: 1.9,
    colorInner: "rgba(244, 206, 148, 0.075)",
    colorOuter: "rgba(244, 206, 148, 0)",
  },
  {
    nx: 0.89,
    ny: 0.24,
    radiusRatio: 0.16,
    driftAmpX: 14,
    driftAmpY: 12,
    driftSpeed: 0.19,
    phase: 1.9,
    parallaxScale: 1.65,
    colorInner: "rgba(164, 202, 248, 0.065)",
    colorOuter: "rgba(164, 202, 248, 0)",
  },
  {
    nx: 0.84,
    ny: 0.82,
    radiusRatio: 0.21,
    driftAmpX: 18,
    driftAmpY: 11,
    driftSpeed: 0.16,
    phase: 3.1,
    parallaxScale: 2.1,
    colorInner: "rgba(238, 178, 146, 0.062)",
    colorOuter: "rgba(238, 178, 146, 0)",
  },
  {
    nx: 0.16,
    ny: 0.21,
    radiusRatio: 0.14,
    driftAmpX: 12,
    driftAmpY: 9,
    driftSpeed: 0.25,
    phase: 4.5,
    parallaxScale: 1.5,
    colorInner: "rgba(184, 212, 250, 0.055)",
    colorOuter: "rgba(184, 212, 250, 0)",
  },
  {
    nx: 0.52,
    ny: 0.88,
    radiusRatio: 0.17,
    driftAmpX: 15,
    driftAmpY: 8,
    driftSpeed: 0.18,
    phase: 5.4,
    parallaxScale: 1.85,
    colorInner: "rgba(250, 224, 172, 0.052)",
    colorOuter: "rgba(250, 224, 172, 0)",
  },
];

const AMBIENT_STARS: readonly AmbientStar[] = generateAmbientStars();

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
 * 精致四向柔和十字星芒（用于高光内核与重拍呼吸星点）
 */
function drawSoftStarlight(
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

  drawAxis(rayLen, thickness, alpha);
  ctx.rotate(Math.PI / 2);
  drawAxis(rayLen * 0.92, thickness, alpha);

  if (withDiagonal) {
    ctx.rotate(Math.PI / 4);
    drawAxis(rayLen * 0.56, thickness * 0.72, alpha * 0.65);
    ctx.rotate(Math.PI / 2);
    drawAxis(rayLen * 0.56, thickness * 0.72, alpha * 0.65);
  }

  ctx.restore();
}

/**
 * 绘制探索光团的连续丝绸发光尾迹（Smooth Tapered Ribbon Trail）
 */
function drawSmoothTaperedRibbon(
  ctx: CanvasRenderingContext2D,
  points: readonly TrailPoint[],
  headHalfWidth: number,
  fillStyle: CanvasGradient | string,
  globalAlpha: number
) {
  const n = points.length;
  if (n < 3 || globalAlpha <= 0.01) return;

  const leftX: number[] = new Array(n);
  const leftY: number[] = new Array(n);
  const rightX: number[] = new Array(n);
  const rightY: number[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(n - 1, i + 1)];
    let tx = next.x - prev.x;
    let ty = next.y - prev.y;
    const len = Math.hypot(tx, ty);
    if (len > 0.001) {
      tx /= len;
      ty /= len;
    } else {
      tx = 1;
      ty = 0;
    }

    const nx = -ty;
    const ny = tx;

    // i = 0 为最尾端（宽度收为 0），i = n - 1 为光团头部（最饱满）
    const u = i / (n - 1);
    const taper = Math.pow(u, 1.65);
    const halfW = headHalfWidth * taper;

    leftX[i] = points[i].x + nx * halfW;
    leftY[i] = points[i].y + ny * halfW;
    rightX[i] = points[i].x - nx * halfW;
    rightY[i] = points[i].y - ny * halfW;
  }

  ctx.save();
  ctx.globalAlpha = globalAlpha;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);

  for (let i = 1; i < n; i++) {
    ctx.lineTo(leftX[i], leftY[i]);
  }
  // 头部圆润收口
  const head = points[n - 1];
  ctx.lineTo(head.x, head.y);
  for (let i = n - 1; i >= 1; i--) {
    ctx.lineTo(rightX[i], rightY[i]);
  }
  ctx.closePath();
  ctx.fillStyle = fillStyle;
  ctx.fill();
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
  const [bgImageFailed, setBgImageFailed] = useState<boolean>(false);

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
  const backdropTransformRef = useRef<HTMLDivElement | null>(null);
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

  /**
   * 预计算每个音符在夜谷星海中的无轨道三维散落坐标（严格位于屏幕中上部 16%~68%）
   * 水平按乐句蜿蜒穿梭，垂直随音高自然起伏，呈现舒展优雅的星河航迹。
   */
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

    // 用确定性旋律曲线生成优雅的横向蜿蜒路径，保证相邻星点舒展不重叠
    let prevNx = 0.24;
    let direction = 1;

    for (let i = 0; i < song.notes.length; i++) {
      const n = song.notes[i];
      const labels = getNoteDisplayLabels(n);
      const pitchNorm = Math.min(1, Math.max(0, (n.midi - minMidi) / span));

      // 垂直落于 0.20..0.62（安全位于 16%~68% 开阔夜空内，高音靠上、低音靠下）
      const organicWaveY = Math.sin(i * 0.78 + pitchNorm * 2.4) * 0.032;
      const ny = Math.min(
        0.64,
        Math.max(0.18, 0.59 - pitchNorm * 0.37 + organicWaveY)
      );

      // 水平按旋律与节拍间距在 0.16..0.84 之间优雅往复蜿蜒
      let nx: number;
      if (i === 0) {
        nx = 0.24 + pitchNorm * 0.12;
      } else {
        const beatStep = Math.min(2.2, Math.max(0.4, song.notes[i - 1].beats));
        const pitchDelta = (n.midi - song.notes[i - 1].midi) / span;
        const baseStep = 0.075 + beatStep * 0.042 + Math.abs(pitchDelta) * 0.06;
        let candidate = prevNx + direction * baseStep;

        if (candidate > 0.84) {
          direction = -1;
          candidate = 0.84 - (candidate - 0.84) * 0.55 - 0.03;
        } else if (candidate < 0.16) {
          direction = 1;
          candidate = 0.16 + (0.16 - candidate) * 0.55 + 0.03;
        }

        // 确保与上一颗星点保持足够视觉间距
        if (Math.abs(candidate - prevNx) < 0.065) {
          candidate = Math.min(
            0.84,
            Math.max(0.16, prevNx + direction * 0.085)
          );
        }
        nx = candidate;
      }
      prevNx = nx;

      // 轻盈三维层次深度（重拍略偏近更明亮）
      const hasHarmony = Boolean(n.harmony && n.harmony.length > 0);
      const depth =
        (hasHarmony ? 1.04 : 0.94) + Math.sin(i * 1.37) * 0.09;

      notes.push({
        index: i,
        beatTime: accBeats,
        timeMs: accBeats * beatMs,
        midi: n.midi,
        nx,
        ny,
        depth,
        harmony: n.harmony,
        hasHarmony,
        primaryLabel: labels.primary,
        secondaryLabel: labels.secondary,
        normalizedX: nx,
      });

      accBeats += Math.max(0.25, n.beats);
    }

    return {
      beatMs,
      notes,
      totalBeats: accBeats,
    };
  }, [song]);

  // 全部 60fps 渲染与时间轴状态放在 ref 中，彻底避免 React 重渲染掉帧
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

  // 探索光团位置、平滑视差与双阶段物理烟花特效容器
  const wispPosRef = useRef<{ x: number; y: number; nx: number; ny: number }>({
    x: 640,
    y: 320,
    nx: 0.5,
    ny: 0.42,
  });
  const parallaxRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const wispTrailRef = useRef<TrailPoint[]>([]);
  const coreFlashesRef = useRef<CoreFlash[]>([]);
  const ambientFlashesRef = useRef<AmbientSceneFlash[]>([]);
  const sparksRef = useRef<FireworkSpark[]>([]);
  const fireworkCounterRef = useRef<number>(0);

  const lastFrameTsRef = useRef<number>(0);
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
   * 计算给定时刻探索光团在屏幕中的优雅蜿蜒位置
   * 随真实 BPM 主动飞向并贴近下一颗目标星点，带有自然柔和的弧线起伏。
   */
  const computeWispTargetPosition = useCallback(
    (now: number, beat: number, activeStatus: StageStatus) => {
      const { width, height } = viewportRef.current;
      const { notes } = scheduleRef.current;

      if (notes.length === 0) {
        return {
          x: width * 0.5,
          y: height * 0.42,
          nx: 0.5,
          ny: 0.42,
        };
      }

      // 待机或终曲状态：在夜谷星海中央做极轻缓的梦境∞字巡航呼吸
      if (activeStatus === "idle" || activeStatus === "completed") {
        const t = now * 0.00048;
        const first = notes[0];
        const centerNx =
          activeStatus === "idle"
            ? first.nx * 0.45 + 0.5 * 0.55
            : 0.5;
        const centerNy =
          activeStatus === "idle"
            ? first.ny * 0.45 + 0.42 * 0.55
            : 0.4;
        const nx = centerNx + Math.sin(t) * 0.14;
        const ny = centerNy + Math.sin(t * 2) * 0.055;
        return { x: nx * width, y: ny * height, nx, ny };
      }

      const first = notes[0];
      const last = notes[notes.length - 1];

      // 预备拍阶段（-4 -> 0）：从夜谷左下方优雅盘旋滑行并主动迎向第 1 颗星点
      if (beat <= first.beatTime) {
        const progress = Math.max(
          0,
          Math.min(1, (beat + COUNTIN_BEATS) / COUNTIN_BEATS)
        );
        // 平滑缓出，让光团在倒数结束时精准落到第 1 颗星点
        const ease =
          progress < 0.5
            ? 2 * progress * progress
            : 1 - Math.pow(-2 * progress + 2, 2) / 2;

        const startNx = Math.max(0.14, first.nx - 0.18);
        const startNy = Math.min(0.64, first.ny + 0.16);
        const arcLift = Math.sin(progress * Math.PI) * 0.085;
        const spiralSway = Math.sin(progress * Math.PI * 2) * 0.045 * (1 - progress);

        const nx = startNx + (first.nx - startNx) * ease + spiralSway;
        const ny = startNy + (first.ny - startNy) * ease - arcLift;
        return { x: nx * width, y: ny * height, nx, ny };
      }

      // 尾声滑出（最后一颗星点之后柔和向上远去）
      if (beat >= last.beatTime) {
        const over = Math.min(2.2, beat - last.beatTime);
        const nx = Math.min(0.88, last.nx + over * 0.06);
        const ny = Math.max(
          0.16,
          last.ny - over * 0.045 + Math.sin(over * 2.4) * 0.018
        );
        return { x: nx * width, y: ny * height, nx, ny };
      }

      // 乐曲行进中：二分或线性定位当前所在音符区间 [prev, next]
      let nextIdx = nextPendingIndexRef.current;
      if (nextIdx >= notes.length) nextIdx = notes.length - 1;
      while (nextIdx > 0 && notes[nextIdx - 1].beatTime > beat) {
        nextIdx -= 1;
      }
      while (nextIdx < notes.length - 1 && notes[nextIdx].beatTime < beat) {
        nextIdx += 1;
      }

      const nextNote = notes[nextIdx];
      const prevNote = notes[Math.max(0, nextIdx - 1)];
      const segBeats = Math.max(0.001, nextNote.beatTime - prevNote.beatTime);
      const u = Math.max(0, Math.min(1, (beat - prevNote.beatTime) / segBeats));

      // 平滑 S 曲线 + 优雅弧线拱起（交替上下轻微蜿蜒，避免生硬折线）
      const smoothU = u * u * (3 - 2 * u);
      const dx = nextNote.nx - prevNote.nx;
      const dy = nextNote.ny - prevNote.ny;
      const dist = Math.hypot(dx, dy);

      // 垂直于连线的优雅弯曲弧度
      const bendDir = prevNote.index % 2 === 0 ? -1 : 1;
      const perpX = dist > 0.001 ? (-dy / dist) * bendDir : 0;
      const perpY = dist > 0.001 ? (dx / dist) * bendDir : -1;
      const arcStrength = Math.min(0.075, 0.024 + dist * 0.22);
      const arcFactor = Math.sin(u * Math.PI);

      const nx =
        prevNote.nx + dx * smoothU + perpX * arcStrength * arcFactor;
      const ny =
        prevNote.ny + dy * smoothU + perpY * arcStrength * arcFactor;

      const clampedNx = Math.min(0.9, Math.max(0.1, nx));
      const clampedNy = Math.min(0.7, Math.max(0.14, ny));

      return {
        x: clampedNx * width,
        y: clampedNy * height,
        nx: clampedNx,
        ny: clampedNy,
      };
    },
    []
  );

  /**
   * 命中音符触发电影级双阶段物理烟花 + 底层夜色峡谷瞬时环境反光
   */
  const spawnCinematicFirework = useCallback(
    (
      nx: number,
      ny: number,
      hasHarmony: boolean,
      kind: "hit" | "auto" | "tap"
    ) => {
      const now = performance.now();
      const { width, height } = viewportRef.current;
      const x = nx * width;
      const y = ny * height;

      // 在香槟金 / 银蓝 / 暖珊瑚三套高级色系间自然流转
      const theme: FireworkThemeKey = hasHarmony
        ? fireworkCounterRef.current % 3 === 2
          ? "warmCoral"
          : "champagne"
        : THEME_ROTATION[fireworkCounterRef.current % THEME_ROTATION.length];
      fireworkCounterRef.current += 1;

      // 阶段①：高光内核瞬间闪耀
      coreFlashesRef.current.push({
        x,
        y,
        bornAt: now,
        durationMs:
          kind === "hit"
            ? hasHarmony
              ? 460
              : 380
            : kind === "auto"
              ? 300
              : 220,
        theme,
        hasHarmony,
        kind,
      });
      if (coreFlashesRef.current.length > MAX_CORE_FLASHES) {
        coreFlashesRef.current.splice(
          0,
          coreFlashesRef.current.length - MAX_CORE_FLASHES
        );
      }

      if (kind !== "hit") {
        // 漏拍柔和代奏或窗口外轻触：仅保留克制的柔光涟漪与极少微尘，绝不抢主烟花风头
        if (kind === "auto") {
          ambientFlashesRef.current.push({
            nx,
            ny,
            bornAt: now,
            durationMs: 360,
            intensity: 0.35,
            theme: "silverBlue",
          });
        }
        return;
      }

      // 阶段①b：给底层夜色峡谷与山谷云雾叠加一层柔和的瞬时环境照亮反光（Ambient Scene Flash）
      ambientFlashesRef.current.push({
        nx,
        ny,
        bornAt: now,
        durationMs: hasHarmony ? 680 : 540,
        intensity: hasHarmony ? 1.0 : 0.72,
        theme,
      });
      if (ambientFlashesRef.current.length > MAX_AMBIENT_FLASHES) {
        ambientFlashesRef.current.splice(
          0,
          ambientFlashesRef.current.length - MAX_AMBIENT_FLASHES
        );
      }

      // 阶段②：40~56 根物理拖尾烟花束（带空气阻尼减速、轻微重力下垂、连续弯曲细长流光尾迹与末段微闪）
      const sparkCount = hasHarmony
        ? 48 + Math.floor(Math.random() * 9) // 48~56 根
        : 40 + Math.floor(Math.random() * 7); // 40~46 根

      const list = sparksRef.current;
      if (list.length + sparkCount > MAX_ACTIVE_SPARKS) {
        const excess = list.length + sparkCount - MAX_ACTIVE_SPARKS;
        list.splice(0, Math.min(excess, list.length));
      }

      const themeSpec = FIREWORK_THEMES[theme];
      const palette = themeSpec.sparkPalette;
      const baseRadiusSpeed = hasHarmony ? 250 : 205;

      for (let i = 0; i < sparkCount; i++) {
        // 均匀分布叠加轻微随机扰动，形成饱满立体的球形礼花束
        const baseAngle = (i / sparkCount) * Math.PI * 2;
        const angle = baseAngle + (Math.random() - 0.5) * 0.24;
        // 3D 球面投影速度分布（内层略慢、外层修长舒展）
        const shellFactor = 0.42 + 0.66 * Math.sqrt(Math.random());
        const speed = baseRadiusSpeed * shellFactor;

        const chosen = palette[Math.floor(Math.random() * palette.length)];
        const trailX = new Float32Array(SPARK_HISTORY_SIZE);
        const trailY = new Float32Array(SPARK_HISTORY_SIZE);
        trailX[0] = x;
        trailY[0] = y;

        list.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 18, // 极轻向上初抛感，随后由重力优雅下垂
          drag: 0.932 + Math.random() * 0.026, // 空气阻尼减速
          gravity: 118 + Math.random() * 52, // 轻微重力下垂形成弯曲弧线
          bornAt: now,
          lifeMs: (hasHarmony ? 1050 : 880) + Math.random() * 440,
          size: (hasHarmony ? 1.55 : 1.3) + Math.random() * 1.1,
          headColor: chosen.head,
          trailRgb: chosen.trailRgb,
          glitterRgb: chosen.glitterRgb,
          hasGlitter: Math.random() < 0.58, // 末段二次微闪（Crackling Glitter）
          glitterPhase: Math.random() * Math.PI * 2,
          glitterFreq: 18 + Math.random() * 14,
          trailX,
          trailY,
          trailLen: 1,
          trailHead: 0,
        });
      }
    },
    []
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

      spawnCinematicFirework(note.nx, note.ny, note.hasHarmony, kind);

      while (
        nextPendingIndexRef.current < noteStatesRef.current.length &&
        noteStatesRef.current[nextPendingIndexRef.current] !== "pending"
      ) {
        nextPendingIndexRef.current += 1;
      }
    },
    [spawnCinematicFirework]
  );

  /**
   * 单帧全屏 100vw×100vh 透明光学 Retina Canvas 渲染（全片 60fps）
   */
  const renderValleyNightFrame = useCallback(
    (now: number, dtSec: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const { width, height, dpr } = viewportRef.current;
      if (width <= 0 || height <= 0) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const activeStatus = statusRef.current;
      const beat = currentBeatRef.current;

      // 1. 更新探索光团（Wisp）坐标与丝绸尾迹
      const targetWisp = computeWispTargetPosition(now, beat, activeStatus);
      const wisp = wispPosRef.current;
      // 极快且丝滑的跟随，保证既严丝合缝跟拍又不失有机流动感
      const followRate = 1 - Math.pow(0.00008, dtSec);
      wisp.x += (targetWisp.x - wisp.x) * followRate;
      wisp.y += (targetWisp.y - wisp.y) * followRate;
      wisp.nx = width > 0 ? wisp.x / width : 0.5;
      wisp.ny = height > 0 ? wisp.y / height : 0.42;

      // 仅在移动超过极小阈值或时间推进时采样尾迹点，避免暂停时丝带缩成一点消失
      const trail = wispTrailRef.current;
      if (activeStatus !== "paused") {
        const lastPt = trail[trail.length - 1];
        if (
          !lastPt ||
          Math.hypot(wisp.x - lastPt.x, wisp.y - lastPt.y) >= 1.5 ||
          now - lastPt.ts >= 22
        ) {
          trail.push({ x: wisp.x, y: wisp.y, ts: now });
          if (trail.length > WISP_TRAIL_MAX_POINTS) {
            trail.splice(0, trail.length - WISP_TRAIL_MAX_POINTS);
          }
        }
      }

      // 2. 更新底层写实峡谷底图的 Ken Burns 呼吸缩放（1.03~1.10）+ 随探索光团联动的视差位移（±14px）
      const targetParallaxX = -(wisp.nx - 0.5) * 2 * PARALLAX_MAX_PX;
      const targetParallaxY = -(wisp.ny - 0.45) * 2 * PARALLAX_MAX_PX;
      const pSmooth = 1 - Math.pow(0.04, dtSec);
      parallaxRef.current.x +=
        (targetParallaxX - parallaxRef.current.x) * pSmooth;
      parallaxRef.current.y +=
        (targetParallaxY - parallaxRef.current.y) * pSmooth;

      const kenBurnsScale = 1.065 + 0.035 * Math.sin(now * 0.00022);
      const bgEl = backdropTransformRef.current;
      if (bgEl) {
        bgEl.style.transform = `translate3d(${parallaxRef.current.x.toFixed(2)}px, ${parallaxRef.current.y.toFixed(2)}px, 0) scale(${kenBurnsScale.toFixed(4)})`;
      }

      // 以下全篇采用光学叠加混合模式（additive blending `lighter`）
      ctx.save();
      ctx.globalCompositeOperation = "lighter";

      // 3. 烟花瞬时环境照亮反光层（Ambient Scene Flash：照亮夜空与底层峡谷云雾）
      const ambientFlashes = ambientFlashesRef.current;
      for (let i = ambientFlashes.length - 1; i >= 0; i--) {
        const af = ambientFlashes[i];
        const elapsed = now - af.bornAt;
        if (elapsed >= af.durationMs) {
          ambientFlashes.splice(i, 1);
          continue;
        }
        const t = elapsed / af.durationMs;
        // 快速亮起（前 10%）后柔和衰减
        const rise = Math.min(1, t / 0.1);
        const decay = Math.pow(1 - t, 1.85);
        const alpha = rise * decay * af.intensity;
        const themeSpec = FIREWORK_THEMES[af.theme];
        const fx = af.nx * width;
        const fy = af.ny * height;

        // 3a. 命中点周围的宽广夜空晕染
        const skyR = Math.max(width, height) * 0.36;
        const skyGlow = ctx.createRadialGradient(fx, fy, 0, fx, fy, skyR);
        skyGlow.addColorStop(
          0,
          `rgba(${themeSpec.ambientSkyRgb}, ${0.22 * alpha})`
        );
        skyGlow.addColorStop(
          0.45,
          `rgba(${themeSpec.ambientSkyRgb}, ${0.075 * alpha})`
        );
        skyGlow.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = skyGlow;
        ctx.fillRect(0, 0, width, height);

        // 3b. 底层峡谷山脊与山谷云雾带的柔和环境反射光（位于画面中下部 62%~100%）
        const valleyY = height * 0.86;
        const valleyRx = width * 0.52;
        const valleyRy = height * 0.34;
        ctx.save();
        ctx.translate(fx * 0.65 + width * 0.175, valleyY);
        ctx.scale(1, valleyRy / valleyRx);
        const valleyGlow = ctx.createRadialGradient(
          0,
          0,
          0,
          0,
          0,
          valleyRx
        );
        valleyGlow.addColorStop(
          0,
          `rgba(${themeSpec.ambientValleyRgb}, ${0.24 * alpha})`
        );
        valleyGlow.addColorStop(
          0.52,
          `rgba(${themeSpec.ambientValleyRgb}, ${0.095 * alpha})`
        );
        valleyGlow.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = valleyGlow;
        ctx.beginPath();
        ctx.arc(0, 0, valleyRx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 4. 极淡深空环境微星（点缀峡谷上空，带极轻视差）
      for (let i = 0; i < AMBIENT_STARS.length; i++) {
        const st = AMBIENT_STARS[i];
        const px = st.nx * width + parallaxRef.current.x * 0.35;
        const py = st.ny * height + parallaxRef.current.y * 0.35;
        const twinkle =
          0.65 +
          0.35 * Math.sin(now * 0.001 * st.twinkleSpeed + st.twinklePhase);
        const alpha = st.baseAlpha * twinkle;
        if (alpha <= 0.01) continue;

        ctx.beginPath();
        ctx.arc(px, py, st.radius, 0, Math.PI * 2);
        ctx.fillStyle =
          st.tint === "warm"
            ? `rgba(252, 228, 184, ${alpha})`
            : st.tint === "cool"
              ? `rgba(176, 210, 255, ${alpha})`
              : `rgba(238, 244, 255, ${alpha})`;
        ctx.fill();
      }

      // 5. 无轨道 3D 散落星海（仅用极微弱星尘引力细丝牵引前后星点）
      const { notes } = scheduleRef.current;
      const states = noteStatesRef.current;
      const nextIdx = nextPendingIndexRef.current;

      // 收集当前可见窗口内的星点（过去 1.4 拍淡出，未来 8.5 拍渐显）
      const visibleNotes: {
        note: ScheduledNote;
        sx: number;
        sy: number;
        alpha: number;
        deltaBeat: number;
        state: NoteTriggerState;
      }[] = [];

      const lookBehindBeats = 1.4;
      const lookAheadBeats = 8.5;

      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        const deltaBeat = n.beatTime - beat;
        if (deltaBeat < -lookBehindBeats) continue;
        if (deltaBeat > lookAheadBeats) break;

        const state = states[i] ?? "pending";

        // 远端平滑浮现，经过后柔和消散
        let windowAlpha = 1;
        if (deltaBeat > lookAheadBeats - 2.6) {
          windowAlpha = Math.max(
            0,
            (lookAheadBeats - deltaBeat) / 2.6
          );
        } else if (deltaBeat < 0) {
          windowAlpha = Math.max(0, 1 + deltaBeat / lookBehindBeats);
        }
        if (state !== "pending") {
          windowAlpha *= 0.22;
        }
        if (windowAlpha <= 0.01) continue;

        // 赋予每颗星点微妙的 3D 视差偏移
        const px = n.nx * width + parallaxRef.current.x * (0.42 * n.depth);
        const py = n.ny * height + parallaxRef.current.y * (0.42 * n.depth);

        visibleNotes.push({
          note: n,
          sx: px,
          sy: py,
          alpha: windowAlpha,
          deltaBeat,
          state,
        });
      }

      // 5a. 极微弱星尘引力细丝（仅在可见星点间柔和牵引，绝无轨道网格）
      for (let i = 0; i < visibleNotes.length - 1; i++) {
        const a = visibleNotes[i];
        const b = visibleNotes[i + 1];
        if (b.note.index !== a.note.index + 1) continue;

        const filamentAlpha =
          Math.min(a.alpha, b.alpha) *
          (b.note.index === nextIdx ? 0.24 : 0.11);
        if (filamentAlpha <= 0.008) continue;

        const dx = b.sx - a.sx;
        const dy = b.sy - a.sy;
        const dist = Math.hypot(dx, dy);
        const bendDir = a.note.index % 2 === 0 ? -1 : 1;
        const perpX = dist > 1 ? (-dy / dist) * bendDir : 0;
        const perpY = dist > 1 ? (dx / dist) * bendDir : -1;
        const ctrlOffset = Math.min(44, 14 + dist * 0.16);
        const cx = (a.sx + b.sx) * 0.5 + perpX * ctrlOffset;
        const cy = (a.sy + b.sy) * 0.5 + perpY * ctrlOffset;

        const grad = ctx.createLinearGradient(a.sx, a.sy, b.sx, b.sy);
        grad.addColorStop(0, `rgba(248, 224, 174, ${filamentAlpha * 0.45})`);
        grad.addColorStop(0.5, `rgba(196, 220, 255, ${filamentAlpha})`);
        grad.addColorStop(1, `rgba(255, 242, 206, ${filamentAlpha * 0.55})`);

        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.quadraticCurveTo(cx, cy, b.sx, b.sy);
        ctx.strokeStyle = grad;
        ctx.lineWidth = b.note.index === nextIdx ? 1.15 : 0.75;
        ctx.stroke();
      }

      // 5b. 散落呼吸星点与目标星点共振收缩光环
      for (let i = 0; i < visibleNotes.length; i++) {
        const { note, sx, sy, alpha, deltaBeat, state } = visibleNotes[i];
        const isTarget = note.index === nextIdx && state === "pending";
        const breath =
          0.84 + 0.16 * Math.sin(now * 0.0032 + note.index * 1.15);

        // 越接近拍点，星点自然明亮放大
        const proximity =
          state === "pending" && deltaBeat >= -0.35 && deltaBeat <= 2.2
            ? Math.max(0, 1 - Math.abs(deltaBeat) / 2.2)
            : 0;

        const baseRadius =
          (note.hasHarmony ? 4.4 : 3.2) *
          note.depth *
          (1 + proximity * 0.45);
        const haloRadius =
          (note.hasHarmony ? 26 : 19) *
          note.depth *
          breath *
          (1 + proximity * 0.5);

        // 柔和呼吸外晕
        const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, haloRadius);
        if (note.hasHarmony) {
          halo.addColorStop(0, `rgba(255, 252, 240, ${0.95 * alpha})`);
          halo.addColorStop(0.28, `rgba(248, 214, 146, ${0.58 * alpha})`);
          halo.addColorStop(0.66, `rgba(232, 182, 126, ${0.18 * alpha})`);
          halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        } else {
          halo.addColorStop(0, `rgba(252, 254, 255, ${0.92 * alpha})`);
          halo.addColorStop(0.3, `rgba(182, 216, 255, ${0.5 * alpha})`);
          halo.addColorStop(0.68, `rgba(136, 178, 236, ${0.15 * alpha})`);
          halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        }
        ctx.beginPath();
        ctx.arc(sx, sy, haloRadius, 0, Math.PI * 2);
        ctx.fillStyle = halo;
        ctx.fill();

        // 明亮星核
        ctx.beginPath();
        ctx.arc(sx, sy, baseRadius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 252, 244, ${0.95 * alpha})`;
        ctx.fill();

        // 重拍或即将命中的星点叠加细腻微星芒
        if (state === "pending" && (note.hasHarmony || proximity > 0.35)) {
          drawSoftStarlight(
            ctx,
            sx,
            sy,
            (note.hasHarmony ? 22 : 15) * (0.85 + proximity * 0.5),
            note.hasHarmony ? 1.5 : 1.1,
            (0.55 + proximity * 0.4) * alpha,
            "rgba(255, 254, 248, 0.96)",
            note.hasHarmony
              ? "rgba(248, 214, 144, 0.5)"
              : "rgba(182, 216, 255, 0.44)",
            false
          );
        }

        // 当探索光团靠近目标星点时（deltaBeat <= 1.85），泛起柔和共振收缩光环提示踩拍
        if (
          isTarget &&
          activeStatus !== "idle" &&
          activeStatus !== "completed" &&
          deltaBeat <= 1.85 &&
          deltaBeat >= -0.32
        ) {
          const approachT = Math.max(0, Math.min(1, deltaBeat / 1.85));
          const ringR = baseRadius * 1.45 + approachT * 46;
          const ringAlpha =
            (1 - Math.abs(approachT - 0.12) * 0.65) * 0.85 * alpha;

          // 外圈柔和共振收缩环
          ctx.beginPath();
          ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
          ctx.strokeStyle = note.hasHarmony
            ? `rgba(252, 224, 158, ${Math.max(0.12, ringAlpha)})`
            : `rgba(202, 228, 255, ${Math.max(0.12, ringAlpha)})`;
          ctx.lineWidth = 1.65 - approachT * 0.65;
          ctx.stroke();

          // 极近命中窗口内再叠加一层轻柔内共振圈
          if (deltaBeat <= 0.65) {
            const innerT = Math.max(0, deltaBeat / 0.65);
            const innerR = baseRadius * 1.2 + innerT * 18;
            ctx.beginPath();
            ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(255, 248, 224, ${(1 - innerT * 0.5) * 0.72 * alpha})`;
            ctx.lineWidth = 1.2;
            ctx.stroke();
          }
        }

        // 仅在最近目标星点极轻显示简谱音名（保持整体星海纯净无杂字）
        if (
          state === "pending" &&
          (isTarget || (deltaBeat >= 0 && deltaBeat <= 1.2))
        ) {
          ctx.save();
          ctx.globalCompositeOperation = "source-over";
          ctx.font = isTarget
            ? "600 11px ui-monospace, SFMono-Regular, Menlo, monospace"
            : "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ctx.fillStyle = isTarget
            ? `rgba(255, 244, 212, ${0.88 * alpha})`
            : `rgba(196, 216, 246, ${0.42 * alpha})`;
          ctx.fillText(note.primaryLabel, sx, sy - baseRadius - 9);
          ctx.restore();
        }
      }

      // 6. 探索光团（Wisp）与连续丝绸发光尾迹（Smooth Tapered Ribbon Trail）
      if (trail.length >= 3) {
        const tailPt = trail[0];
        const headPt = trail[trail.length - 1];

        // 外层宽柔香槟金丝绸尾迹
        const outerGrad = ctx.createLinearGradient(
          tailPt.x,
          tailPt.y,
          headPt.x,
          headPt.y
        );
        outerGrad.addColorStop(0, "rgba(244, 204, 138, 0)");
        outerGrad.addColorStop(0.35, "rgba(244, 206, 144, 0.16)");
        outerGrad.addColorStop(0.75, "rgba(252, 228, 174, 0.44)");
        outerGrad.addColorStop(1, "rgba(255, 250, 232, 0.78)");
        drawSmoothTaperedRibbon(ctx, trail, 9.5, outerGrad, 0.82);

        // 内层细亮暖白丝绸核心
        const innerGrad = ctx.createLinearGradient(
          tailPt.x,
          tailPt.y,
          headPt.x,
          headPt.y
        );
        innerGrad.addColorStop(0, "rgba(255, 248, 226, 0)");
        innerGrad.addColorStop(0.45, "rgba(255, 244, 212, 0.26)");
        innerGrad.addColorStop(1, "rgba(255, 254, 246, 0.96)");
        drawSmoothTaperedRibbon(ctx, trail, 3.2, innerGrad, 0.95);
      }

      // 探索光团本体（暖白内核 + 香槟金柔晕 + 轻盈呼吸）
      const wispPulse = 0.9 + 0.1 * Math.sin(now * 0.0055);
      const wispAuraR = 34 * wispPulse;
      const wispAura = ctx.createRadialGradient(
        wisp.x,
        wisp.y,
        0,
        wisp.x,
        wisp.y,
        wispAuraR
      );
      wispAura.addColorStop(0, "rgba(255, 254, 248, 0.98)");
      wispAura.addColorStop(0.24, "rgba(255, 236, 186, 0.76)");
      wispAura.addColorStop(0.56, "rgba(242, 198, 128, 0.24)");
      wispAura.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.beginPath();
      ctx.arc(wisp.x, wisp.y, wispAuraR, 0, Math.PI * 2);
      ctx.fillStyle = wispAura;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(wisp.x, wisp.y, 4.6 * wispPulse, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 255, 250, 0.98)";
      ctx.fill();

      drawSoftStarlight(
        ctx,
        wisp.x,
        wisp.y,
        18 * wispPulse,
        1.3,
        0.78,
        "rgba(255, 254, 248, 0.95)",
        "rgba(248, 218, 152, 0.45)",
        false
      );

      // 7. 阶段①：烟花高光内核瞬间闪耀 + 冲击星环
      const coreFlashes = coreFlashesRef.current;
      for (let i = coreFlashes.length - 1; i >= 0; i--) {
        const cf = coreFlashes[i];
        const elapsed = now - cf.bornAt;
        if (elapsed >= cf.durationMs) {
          coreFlashes.splice(i, 1);
          continue;
        }
        const t = elapsed / cf.durationMs;
        const pop = 1 - Math.pow(1 - Math.min(1, t * 5), 3);
        const fade = Math.pow(1 - t, 1.75);
        const themeSpec = FIREWORK_THEMES[cf.theme];

        if (cf.kind === "hit") {
          // 瞬时高光球核
          const bloomR = (cf.hasHarmony ? 64 : 46) * (0.45 + 0.55 * pop);
          const bloom = ctx.createRadialGradient(
            cf.x,
            cf.y,
            0,
            cf.x,
            cf.y,
            bloomR
          );
          bloom.addColorStop(0, `rgba(255, 254, 248, ${0.98 * fade})`);
          bloom.addColorStop(0.28, themeSpec.coreMid.replace("0.72", (0.72 * fade).toFixed(3)));
          bloom.addColorStop(1, "rgba(0, 0, 0, 0)");
          ctx.beginPath();
          ctx.arc(cf.x, cf.y, bloomR, 0, Math.PI * 2);
          ctx.fillStyle = bloom;
          ctx.fill();

          // 锐利电影十字星芒闪耀
          drawSoftStarlight(
            ctx,
            cf.x,
            cf.y,
            (cf.hasHarmony ? 82 : 58) * (0.4 + 0.6 * pop),
            cf.hasHarmony ? 2.8 : 2.1,
            0.94 * fade,
            themeSpec.coreBright,
            `rgba(${themeSpec.ringRgb}, 0.52)`,
            true
          );

          // 轻盈瞬时扩散光环
          const ringR = 10 + (cf.hasHarmony ? 84 : 62) * (1 - Math.pow(1 - t, 3));
          ctx.beginPath();
          ctx.arc(cf.x, cf.y, ringR, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${themeSpec.ringRgb}, ${0.56 * fade})`;
          ctx.lineWidth = 1.6 * (1 - t * 0.6);
          ctx.stroke();
        } else {
          // 漏拍柔声代奏 / 窗口外轻触：极克制小涟漪
          const softR = 8 + (cf.kind === "auto" ? 36 : 24) * (1 - Math.pow(1 - t, 2.5));
          ctx.beginPath();
          ctx.arc(cf.x, cf.y, softR, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(196, 222, 255, ${0.32 * fade})`;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }

      // 8. 阶段②：40~56 根物理拖尾烟花束（重力下垂 + 空气阻尼 + 连续弯曲流光尾迹 + 末段二次微闪）
      const sparks = sparksRef.current;
      const frameDragPow = dtSec * 60;

      for (let i = sparks.length - 1; i >= 0; i--) {
        const sp = sparks[i];
        const elapsed = now - sp.bornAt;
        if (elapsed >= sp.lifeMs) {
          sparks.splice(i, 1);
          continue;
        }

        const t = elapsed / sp.lifeMs;
        const alpha = Math.pow(1 - t, 1.38);

        // 物理推进：空气阻尼减速 + 轻微重力下垂
        const damp = Math.pow(sp.drag, frameDragPow);
        sp.vx *= damp;
        sp.vy = sp.vy * damp + sp.gravity * dtSec;
        sp.x += sp.vx * dtSec;
        sp.y += sp.vy * dtSec;

        // 写入环形历史缓冲，保留最近 SPARK_HISTORY_SIZE 个弯曲轨迹点
        sp.trailHead = (sp.trailHead + 1) % SPARK_HISTORY_SIZE;
        sp.trailX[sp.trailHead] = sp.x;
        sp.trailY[sp.trailHead] = sp.y;
        if (sp.trailLen < SPARK_HISTORY_SIZE) {
          sp.trailLen += 1;
        }

        // 8a. 连续弯曲细长流光尾迹（按段从尾到头渐变提亮与增粗）
        if (sp.trailLen >= 2) {
          const oldestIdx =
            (sp.trailHead - sp.trailLen + 1 + SPARK_HISTORY_SIZE) %
            SPARK_HISTORY_SIZE;
          let prevX = sp.trailX[oldestIdx];
          let prevY = sp.trailY[oldestIdx];

          ctx.lineCap = "round";
          for (let s = 1; s < sp.trailLen; s++) {
            const idx = (oldestIdx + s) % SPARK_HISTORY_SIZE;
            const curX = sp.trailX[idx];
            const curY = sp.trailY[idx];
            const segFrac = s / (sp.trailLen - 1); // 0=尾端, 1=火花头

            ctx.beginPath();
            ctx.moveTo(prevX, prevY);
            ctx.lineTo(curX, curY);
            ctx.strokeStyle = `rgba(${sp.trailRgb}, ${(alpha * segFrac * 0.78).toFixed(3)})`;
            ctx.lineWidth = Math.max(0.55, sp.size * segFrac * (1 - t * 0.35));
            ctx.stroke();

            prevX = curX;
            prevY = curY;
          }
        }

        // 8b. 火花头部明亮星点 + 末段二次微闪（Crackling Glitter）
        let headRadius = Math.max(0.65, sp.size * (1 - t * 0.4));
        let headAlpha = alpha;
        let isGlitterPeak = false;

        if (sp.hasGlitter && t > 0.5) {
          const glitterWave = Math.sin(
            elapsed * 0.001 * sp.glitterFreq + sp.glitterPhase
          );
          if (glitterWave > 0.58) {
            isGlitterPeak = true;
            headRadius *= 1.55;
            headAlpha = Math.min(1, alpha * 1.65);
          } else {
            headAlpha = alpha * 0.45;
          }
        }

        ctx.beginPath();
        ctx.arc(sp.x, sp.y, headRadius, 0, Math.PI * 2);
        ctx.fillStyle = isGlitterPeak
          ? `rgba(${sp.glitterRgb}, ${headAlpha.toFixed(3)})`
          : sp.headColor;
        ctx.globalAlpha = isGlitterPeak ? 1 : headAlpha;
        ctx.fill();

        if (isGlitterPeak) {
          // 末段二次微闪极轻十字星花
          const gLen = headRadius * 3.4;
          ctx.beginPath();
          ctx.moveTo(sp.x - gLen, sp.y);
          ctx.lineTo(sp.x + gLen, sp.y);
          ctx.moveTo(sp.x, sp.y - gLen);
          ctx.lineTo(sp.x, sp.y + gLen);
          ctx.strokeStyle = `rgba(${sp.glitterRgb}, ${(headAlpha * 0.75).toFixed(3)})`;
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      // 9. 前景 5 颗极大极柔的失焦散景光斑（Bokeh），拉出电影大光圈实拍景深
      const minDim = Math.min(width, height);
      for (let i = 0; i < FOREGROUND_BOKEH_ORBS.length; i++) {
        const orb = FOREGROUND_BOKEH_ORBS[i];
        const t = now * 0.001 * orb.driftSpeed + orb.phase;
        const ox =
          orb.nx * width +
          Math.sin(t) * orb.driftAmpX +
          parallaxRef.current.x * orb.parallaxScale;
        const oy =
          orb.ny * height +
          Math.cos(t * 0.85) * orb.driftAmpY +
          parallaxRef.current.y * orb.parallaxScale;
        const r = minDim * orb.radiusRatio;

        const bokehGrad = ctx.createRadialGradient(ox, oy, r * 0.12, ox, oy, r);
        bokehGrad.addColorStop(0, orb.colorInner);
        bokehGrad.addColorStop(0.65, orb.colorInner.replace(/0\.\d+\)$/, "0.025)"));
        bokehGrad.addColorStop(1, orb.colorOuter);

        ctx.beginPath();
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
        ctx.fillStyle = bokehGrad;
        ctx.fill();
      }

      ctx.restore();

      // 10. 预备拍极简悬浮数字（4 -> 3 -> 2 -> 1，柔和浮现于夜空中央）
      if (activeStatus === "countin" && countinNumberRef.current !== null) {
        const pulseElapsed = Math.min(
          1,
          (now - countinPulseTsRef.current) / 460
        );
        const scale = 1 + (1 - pulseElapsed) * 0.2;
        const fade = 0.9 - pulseElapsed * 0.26;
        const cx = width * 0.5;
        const cy = height * 0.44;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(scale, scale);

        const halo = ctx.createRadialGradient(0, 0, 2, 0, 0, 44);
        halo.addColorStop(0, `rgba(250, 222, 162, ${0.24 * fade})`);
        halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 0, 44, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = '600 44px "Playfair Display", Georgia, serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = `rgba(255, 244, 212, ${fade})`;
        ctx.fillText(String(countinNumberRef.current), 0, 0);
        ctx.restore();
      }
    },
    [computeWispTargetPosition]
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

        // 3. 示范试听：到点满音量自动奏响并绽放完整电影烟花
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
          beat >= totalBeats + 1.8
        ) {
          statusRef.current = "completed";
          setStatus("completed");
        }
      }

      renderValleyNightFrame(now, dtSec);
      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [fireScheduledNote, renderValleyNightFrame]);

  const clearTransientEffects = useCallback(() => {
    coreFlashesRef.current = [];
    ambientFlashesRef.current = [];
    sparksRef.current = [];
    wispTrailRef.current = [];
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
   * 开始夜谷星海烟花演奏（带 4 拍轻柔预备拍 4 → 3 → 2 → 1）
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
    songOriginMsRef.current = now + 0.5 * beatMs;
    currentBeatRef.current = -0.5;
    lastPulseBeatRef.current = -1;

    statusRef.current = "demo";
    setStatus("demo");
  }, [clearTransientEffects, resetStage]);

  /**
   * 核心踩拍处理（任意字母/数字/空格键 或 轻触画面共用）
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
      // 窗口外轻触：在探索光团当前位置轻闪微光涟漪，不报错不扣分
      spawnCinematicFirework(
        wispPosRef.current.nx,
        wispPosRef.current.ny,
        false,
        "tap"
      );
    }
  }, [
    fireScheduledNote,
    resumeStage,
    spawnCinematicFirework,
    startPlayingWithCountIn,
  ]);

  // 视口 Retina 尺寸同步与卸载彻底清理动画帧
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

  // 切歌时重置星海与光团
  useEffect(() => {
    resetStage(schedule.notes.length);
  }, [resetStage, schedule]);

  // 全局键盘监听：任意字母/数字/空格键踩拍；优先 e.code、防 e.repeat、聚焦输入框暂停、Space 阻止滚动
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

  const loadGeneratedSong = useCallback(
    (nextSong: PianoSong, infoText: string) => {
      setCustomSong(nextSong);
      setSelectedSongId(nextSong.id);
      setScoreFeedback({ type: "info", text: infoText });
      inputRef.current?.blur();
    },
    []
  );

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
        ? `已解析自由简谱（原 ${parsed.rawNoteCount} 音，已截取前 ${parsed.song.notes.length} 音），按任意键点亮夜谷烟花。`
        : `已解析自由简谱（共 ${parsed.song.notes.length} 音），按任意键开启夜谷星海旅途。`;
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
      {/* 1. 电影写实夜谷底图层（柔和深空渐变兜底 + /images/valley-night.jpg + Ken Burns 呼吸缩放 & Parallax ±14px） */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
        style={{
          background:
            "radial-gradient(ellipse 85% 60% at 50% 24%, #101D38 0%, #091124 48%, #040712 100%)",
        }}
      >
        <div
          ref={backdropTransformRef}
          className="absolute inset-0 h-full w-full will-change-transform"
          style={{ transform: "translate3d(0px, 0px, 0) scale(1.065)" }}
        >
          {!bgImageFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src="/images/valley-night.jpg"
              alt=""
              draggable={false}
              onError={() => setBgImageFailed(true)}
              className="h-full w-full object-cover object-center brightness-[0.88] contrast-[1.04]"
            />
          ) : (
            /* 底图缺失时的柔和深空夜谷渐变兜底 */
            <div
              className="h-full w-full"
              style={{
                background:
                  "radial-gradient(ellipse 90% 48% at 50% 78%, rgba(28, 46, 82, 0.42) 0%, rgba(12, 22, 46, 0.24) 45%, rgba(5, 8, 20, 0) 80%), linear-gradient(180deg, #050916 0%, #0B1630 52%, #070E1F 78%, #040710 100%)",
              }}
            />
          )}
        </div>

        {/* 柔和夜色氛围色调微融层，确保烟花与星海拥有高对比度电影层次 */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(4, 7, 18, 0.34) 0%, rgba(6, 11, 24, 0.14) 44%, rgba(5, 9, 20, 0.46) 100%)",
          }}
        />

        {/* 边缘电影暗角（Vignette） */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 74% 68% at 50% 48%, rgba(4, 7, 16, 0) 42%, rgba(3, 5, 13, 0.62) 100%)",
          }}
        />
      </div>

      {/* 2. 透明全屏 Retina 光学 Canvas（无轨道星海 + 探索光团丝绸尾迹 + 双阶段物理烟花 + 山谷反光 + 前景失焦散景） */}
      <canvas
        ref={canvasRef}
        role="button"
        tabIndex={-1}
        aria-label="夜谷星海烟花舞台：按任意键或轻触画面踩拍"
        onPointerDown={(e) => {
          if (e.button === 0) {
            e.preventDefault();
            handleStageTap();
          }
        }}
        className="absolute inset-0 h-full w-full cursor-pointer touch-none"
      />

      {/* 3. 顶部边缘极轻无框透明悬浮层（选曲 + 极简无框简谱/AI 输入） */}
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
                    : "text-[#B6C8E8]/65 hover:text-[#EAF1FF]"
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
          <div className="flex w-full items-center gap-2 border-b border-white/15 pb-1 transition-colors duration-200 focus-within:border-[#F6D68B]/60">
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
              className="min-w-0 flex-1 bg-transparent text-center text-xs tracking-wide text-[#F0F4FF]/90 placeholder:text-[#98AFD4]/55 focus:outline-none"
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
                  : "text-[#C4D5F2]/85"
              }`}
            >
              {scoreFeedback.text}
            </p>
          ) : null}
        </div>
      </div>

      {/* 4. 底部边缘极轻无框透明悬浮控制层 */}
      <div className="pointer-events-none fixed right-0 bottom-5 left-0 z-20 flex flex-col items-center gap-3 px-6 sm:bottom-7">
        {status === "idle" && (
          <p className="text-xs tracking-[0.18em] text-[#C8D8F4]/70">
            按任意键 或 轻触画面 · 随光团穿梭夜谷点亮烟花
          </p>
        )}
        {status === "paused" && (
          <p className="text-xs tracking-[0.18em] text-[#F6D68B]/80">
            已暂停 · 按任意键继续旅途
          </p>
        )}
        {status === "completed" && (
          <p className="text-xs tracking-[0.18em] text-[#F6D68B]/85">
            夜谷烟花演奏完毕 · 按任意键再飞一遍
          </p>
        )}

        {/* 极细星光进度丝线 + 曲目 BPM 读数 */}
        <div className="flex w-full max-w-sm items-center gap-3">
          <span className="font-mono text-[10px] tracking-[0.16em] text-[#A2B6D8]/70">
            {song.bpm} BPM
          </span>
          <div className="h-[1.5px] flex-1 overflow-hidden bg-white/12">
            <div
              className="h-full bg-gradient-to-r from-[#A2C4F6]/80 via-[#F6D68B] to-[#FFF8E4] transition-all duration-300 ease-out"
              style={{ width: `${progressRatio}%` }}
            />
          </div>
          <span className="font-mono text-[10px] tracking-[0.16em] text-[#A2B6D8]/80">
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
                : "text-[#B6C8E8]/85 hover:text-[#EFF5FF]"
            }`}
          >
            {isDemo ? (
              <>
                <Square className="h-3 w-3 fill-current" />
                <span>停止试听</span>
              </>
            ) : (
              <>
                <Headphones className="h-3.5 w-3.5 text-[#A8C8FA]/85" />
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
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs tracking-[0.14em] text-[#B6C8E8]/85 transition-colors duration-200 hover:text-[#EFF5FF]"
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
                : "text-[#8DA2C8]/55 hover:text-[#C8D8F4]"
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
