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

type OrbitStatus = "idle" | "countin" | "playing" | "paused" | "demo" | "completed";
type NoteTriggerState = "pending" | "hit" | "auto";

interface ScheduledNote {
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

interface OrbitRipple {
  angle: number;
  bornAt: number;
  durationMs: number;
  kind: "hit" | "auto" | "tap";
  hasHarmony: boolean;
}

const AI_PROMPT_MIN_LENGTH = 2;
const AI_PROMPT_MAX_LENGTH = 120;

/** Retina 黑胶星轨唱盘尺寸（逻辑像素，确保常规笔记本一屏无滚动条） */
const CANVAS_SIZE = 260;
const CANVAS_CENTER = CANVAS_SIZE / 2;
const DISC_RADIUS = 120;
const ORBIT_RADIUS = 82;
const LABEL_RADIUS = 104;
const CENTER_LABEL_RADIUS = 41;

/** 星轨时间轴与判定常量 */
const BEATS_PER_ORBIT = 8; // 每圈对应 8 拍（2 小节），12 点钟为起点
const COUNTIN_BEATS = 4; // 开曲前 4 拍轻柔预备拍（4 -> 3 -> 2 -> 1）
const PAST_WINDOW_BEATS = 0.5; // 指针身后渐隐视窗
const FUTURE_WINDOW_BEATS = 6.5; // 指针前方即将到来视窗
const HIT_WINDOW_MS = 220; // ±220ms 宽松友好命中窗口
const AUTO_PLAY_LAG_MS = 180; // 滑过 +180ms 未敲则柔声代奏不断流
const AUTO_PLAY_GAIN_SCALE = 0.45; // 漏拍柔声代奏音量缩放
const MAX_ACTIVE_RIPPLES = 18; // Canvas 动效上限（符合 RULES.md ≤ 25 约束）

function beatToAngle(beat: number): number {
  return -Math.PI / 2 + (beat / BEATS_PER_ORBIT) * Math.PI * 2;
}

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

interface ThemePalette {
  bgBase: string;
  bgElevated: string;
  accent: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  borderCopper: string;
}

function readThemePalette(): ThemePalette {
  if (typeof window === "undefined") {
    return {
      bgBase: "#141312",
      bgElevated: "#1c1a18",
      accent: "#d49a6a",
      textPrimary: "#ede6d8",
      textSecondary: "#a89e8e",
      textMuted: "#766d61",
      borderCopper: "#2e2a26",
    };
  }
  const styles = window.getComputedStyle(document.documentElement);
  const getVar = (name: string, fallback: string) =>
    styles.getPropertyValue(name).trim() || fallback;
  return {
    bgBase: getVar("--bg-base", "#141312"),
    bgElevated: getVar("--bg-elevated", "#1c1a18"),
    accent: getVar("--accent-primary", "#d49a6a"),
    textPrimary: getVar("--text-primary", "#ede6d8"),
    textSecondary: getVar("--text-secondary", "#a89e8e"),
    textMuted: getVar("--text-muted", "#766d61"),
    borderCopper: getVar("--border-copper", "#2e2a26"),
  };
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return `rgba(212, 154, 106, ${alpha})`;
}

export function PianoRoom({ onNoteVisual }: PianoRoomProps) {
  const [customSong, setCustomSong] = useState<PianoSong | null>(null);
  const [selectedSongId, setSelectedSongId] = useState<string>(PIANO_SONGS[0].id);
  const [status, setStatus] = useState<OrbitStatus>("idle");
  const [heartbeatEnabled, setHeartbeatEnabled] = useState<boolean>(true);
  const [playedCount, setPlayedCount] = useState<number>(0);
  const [lastPlayedLabel, setLastPlayedLabel] = useState<string>("READY");
  const [lastPlayedSecondary, setLastPlayedSecondary] = useState<string>("");

  // 顶部自由简谱 / AI 定制琴谱输入框状态
  const [scoreInput, setScoreInput] = useState<string>("");
  const [isComposingScore, setIsComposingScore] = useState<boolean>(false);
  const [scoreFeedback, setScoreFeedback] = useState<{
    type: "info" | "error";
    text: string;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isImeComposingRef = useRef<boolean>(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const allSongs: readonly PianoSong[] = customSong
    ? [customSong, ...PIANO_SONGS]
    : PIANO_SONGS;

  const song =
    allSongs.find((item) => item.id === selectedSongId) ?? PIANO_SONGS[0];
  const totalNotes = song.notes.length;

  // 预计算每个音符在连续时间轴上的精确节拍位置与毫秒时间
  const schedule = useMemo(() => {
    const beatMs = 60000 / Math.max(40, song.bpm);
    const notes: ScheduledNote[] = [];
    let accBeats = 0;

    for (let i = 0; i < song.notes.length; i++) {
      const n = song.notes[i];
      const labels = getNoteDisplayLabels(n);
      const pitchRatio = Math.min(1, Math.max(0, (n.midi - 48) / 36));
      notes.push({
        index: i,
        beatTime: accBeats,
        timeMs: accBeats * beatMs,
        midi: n.midi,
        harmony: n.harmony,
        hasHarmony: Boolean(n.harmony && n.harmony.length > 0),
        primaryLabel: labels.primary,
        secondaryLabel: labels.secondary,
        normalizedX: 0.18 + pitchRatio * 0.64,
      });
      accBeats += Math.max(0.25, n.beats);
    }

    return {
      beatMs,
      notes,
      totalBeats: accBeats,
    };
  }, [song]);

  // 连续时间轴核心可变状态（全部放 ref，确保 60fps 丝滑无 React 重渲染抖动）
  const statusRef = useRef<OrbitStatus>("idle");
  const scheduleRef = useRef(schedule);
  const heartbeatEnabledRef = useRef(heartbeatEnabled);
  const onNoteVisualRef = useRef(onNoteVisual);

  /** songOriginMsRef: 对应 beat = 0 的 performance.now() 基准时刻 */
  const songOriginMsRef = useRef<number>(0);
  const currentBeatRef = useRef<number>(0);
  const pausedBeatRef = useRef<number>(0);
  const lastPulseBeatRef = useRef<number | null>(null);
  const noteStatesRef = useRef<NoteTriggerState[]>([]);
  const nextPendingIndexRef = useRef<number>(0);
  const triggeredCountRef = useRef<number>(0);
  const ripplesRef = useRef<OrbitRipple[]>([]);
  const centerPrimaryRef = useRef<string>("");
  const centerSecondaryRef = useRef<string>("");
  const countinNumberRef = useRef<number | null>(null);
  const countinPulseTsRef = useRef<number>(0);
  const rafIdRef = useRef<number | null>(null);
  const paletteRef = useRef<ThemePalette>(readThemePalette());

  useEffect(() => {
    scheduleRef.current = schedule;
  }, [schedule]);

  useEffect(() => {
    heartbeatEnabledRef.current = heartbeatEnabled;
  }, [heartbeatEnabled]);

  useEffect(() => {
    onNoteVisualRef.current = onNoteVisual;
  }, [onNoteVisual]);

  const cancelOrbitRaf = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const spawnRipple = useCallback(
    (angle: number, kind: OrbitRipple["kind"], hasHarmony = false) => {
      const list = ripplesRef.current;
      list.push({
        angle,
        bornAt: performance.now(),
        durationMs: kind === "hit" ? 520 : kind === "auto" ? 380 : 280,
        kind,
        hasHarmony,
      });
      if (list.length > MAX_ACTIVE_RIPPLES) {
        list.splice(0, list.length - MAX_ACTIVE_RIPPLES);
      }
    },
    []
  );

  /**
   * 渲染单帧高清 Retina 黑胶星轨唱盘
   */
  const renderOrbitFrame = useCallback((now: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetPx = Math.round(CANVAS_SIZE * dpr);
    if (canvas.width !== targetPx || canvas.height !== targetPx) {
      canvas.width = targetPx;
      canvas.height = targetPx;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

    const palette = paletteRef.current;
    const activeStatus = statusRef.current;
    const beat = currentBeatRef.current;
    const notes = scheduleRef.current.notes;
    const states = noteStatesRef.current;
    const cx = CANVAS_CENTER;
    const cy = CANVAS_CENTER;

    // 1. 黑胶盘面底层（暖炭黑径向渐变 + 外沿微铜边）
    const discGrad = ctx.createRadialGradient(
      cx - 18,
      cy - 22,
      12,
      cx,
      cy,
      DISC_RADIUS
    );
    discGrad.addColorStop(0, palette.bgElevated);
    discGrad.addColorStop(0.65, palette.bgBase);
    discGrad.addColorStop(1, "#0f0e0d");

    ctx.beginPath();
    ctx.arc(cx, cy, DISC_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = discGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, DISC_RADIUS - 0.75, 0, Math.PI * 2);
    ctx.strokeStyle = hexToRgba(palette.accent, 0.22);
    ctx.lineWidth = 1;
    ctx.stroke();

    // 2. 细腻同心黑胶音轨纹（克制胶片反光与同心细槽）
    for (let r = CENTER_LABEL_RADIUS + 8; r < DISC_RADIUS - 5; r += 5.5) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle =
        Math.abs(r - ORBIT_RADIUS) < 3.5
          ? hexToRgba(palette.accent, 0.14)
          : "rgba(237, 230, 216, 0.032)";
      ctx.lineWidth = 0.75;
      ctx.stroke();
    }

    // 极淡对角胶片高光弧（模拟唱盘微弱光泽）
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, DISC_RADIUS - 14, -Math.PI * 0.85, -Math.PI * 0.55);
    ctx.strokeStyle = "rgba(237, 230, 216, 0.045)";
    ctx.lineWidth = 14;
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, DISC_RADIUS - 14, Math.PI * 0.15, Math.PI * 0.45);
    ctx.strokeStyle = "rgba(237, 230, 216, 0.03)";
    ctx.lineWidth = 12;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();

    // 3. 星轨主轨道环 + 8 拍刻度（12 点钟为每圈第 1 拍起点）
    ctx.beginPath();
    ctx.arc(cx, cy, ORBIT_RADIUS, 0, Math.PI * 2);
    ctx.strokeStyle = hexToRgba(palette.accent, 0.28);
    ctx.lineWidth = 1.25;
    ctx.stroke();

    for (let b = 0; b < BEATS_PER_ORBIT; b++) {
      const a = beatToAngle(b);
      const isOrigin = b === 0;
      const isBarBeat = b % 4 === 0;
      const innerR = ORBIT_RADIUS - (isOrigin ? 5.5 : isBarBeat ? 4 : 2.5);
      const outerR = ORBIT_RADIUS + (isOrigin ? 5.5 : isBarBeat ? 4 : 2.5);

      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * innerR, cy + Math.sin(a) * innerR);
      ctx.lineTo(cx + Math.cos(a) * outerR, cy + Math.sin(a) * outerR);
      ctx.strokeStyle = isOrigin
        ? hexToRgba(palette.accent, 0.82)
        : isBarBeat
          ? hexToRgba(palette.accent, 0.42)
          : "rgba(237, 230, 216, 0.16)";
      ctx.lineWidth = isOrigin ? 1.6 : 1;
      ctx.stroke();
    }

    // 4. 动态渲染视窗内的琥珀音符刻点（前 0.5 拍渐隐 + 未来 6.5 拍即将到来，绝不重叠拥挤）
    let lastLabelAngle = -999;
    let labelStagger = false;

    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const deltaBeat = n.beatTime - beat;

      if (deltaBeat > FUTURE_WINDOW_BEATS) break;
      if (deltaBeat < -PAST_WINDOW_BEATS) continue;

      const angle = beatToAngle(n.beatTime);
      const nx = cx + Math.cos(angle) * ORBIT_RADIUS;
      const ny = cy + Math.sin(angle) * ORBIT_RADIUS;
      const noteState = states[i] ?? "pending";

      // 透明度计算：远端柔和淡入，身后柔和渐隐
      let alpha = 1;
      if (deltaBeat < 0) {
        alpha = Math.max(0, 1 + deltaBeat / PAST_WINDOW_BEATS) * 0.55;
      } else if (deltaBeat > FUTURE_WINDOW_BEATS - 1.0) {
        alpha = Math.max(0, (FUTURE_WINDOW_BEATS - deltaBeat) / 1.0) * 0.85;
      } else {
        // 越接近指针越明亮清晰
        const proximity = 1 - deltaBeat / FUTURE_WINDOW_BEATS;
        alpha = 0.42 + proximity * 0.58;
      }

      if (noteState === "hit") {
        alpha *= 0.45;
      } else if (noteState === "auto") {
        alpha *= 0.32;
      }

      if (alpha <= 0.02) continue;

      // 即将命中临近高亮
      const isImminent =
        noteState === "pending" && deltaBeat >= -0.15 && deltaBeat <= 0.35;

      // 带左手和声的重拍刻点略大且带微光环
      if (n.hasHarmony) {
        ctx.beginPath();
        ctx.arc(nx, ny, isImminent ? 9.5 : 8.2, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(palette.accent, alpha * (isImminent ? 0.8 : 0.45));
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      const dotRadius = n.hasHarmony
        ? isImminent
          ? 5.6
          : 4.8
        : isImminent
          ? 4.4
          : 3.6;

      if (isImminent) {
        const glow = ctx.createRadialGradient(nx, ny, 0, nx, ny, 14);
        glow.addColorStop(0, hexToRgba(palette.accent, 0.55));
        glow.addColorStop(1, hexToRgba(palette.accent, 0));
        ctx.beginPath();
        ctx.arc(nx, ny, 14, 0, Math.PI * 2);
        ctx.fillStyle = glow;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(nx, ny, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle =
        noteState === "pending"
          ? isImminent
            ? palette.textPrimary
            : hexToRgba(palette.accent, alpha)
          : hexToRgba(palette.textSecondary, alpha);
      ctx.fill();

      // 极简简谱/音名标注（防邻近角度拥挤微错位）
      if (deltaBeat >= -0.2 && deltaBeat <= 5.2 && noteState === "pending") {
        const angleDiff = Math.abs(angle - lastLabelAngle);
        if (angleDiff < 0.24) {
          labelStagger = !labelStagger;
        } else {
          labelStagger = false;
        }
        lastLabelAngle = angle;

        const rLabel = labelStagger ? LABEL_RADIUS + 7 : LABEL_RADIUS;
        const lx = cx + Math.cos(angle) * rLabel;
        const ly = cy + Math.sin(angle) * rLabel;

        ctx.font = isImminent
          ? "600 11px ui-monospace, SFMono-Regular, Menlo, monospace"
          : "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = isImminent
          ? hexToRgba(palette.textPrimary, Math.min(1, alpha + 0.15))
          : hexToRgba(palette.textSecondary, alpha * 0.9);
        ctx.fillText(n.primaryLabel, lx, ly);
      }
    }

    // 5. 盘面暖光波纹（命中绽放 / 柔声代奏回声）
    const ripples = ripplesRef.current;
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      const elapsed = now - rp.bornAt;
      if (elapsed >= rp.durationMs) {
        ripples.splice(i, 1);
        continue;
      }
      const t = elapsed / rp.durationMs;
      const easeOut = 1 - Math.pow(1 - t, 3);
      const rx = cx + Math.cos(rp.angle) * ORBIT_RADIUS;
      const ry = cy + Math.sin(rp.angle) * ORBIT_RADIUS;

      const maxR =
        rp.kind === "hit" ? (rp.hasHarmony ? 28 : 22) : rp.kind === "auto" ? 15 : 13;
      const curR = 4 + maxR * easeOut;
      const fade = (1 - t) * (rp.kind === "hit" ? 0.78 : rp.kind === "auto" ? 0.32 : 0.28);

      // 柔和内核光晕
      if (rp.kind === "hit") {
        const bloom = ctx.createRadialGradient(rx, ry, 0, rx, ry, curR);
        bloom.addColorStop(0, hexToRgba(palette.accent, fade * 0.52));
        bloom.addColorStop(1, hexToRgba(palette.accent, 0));
        ctx.beginPath();
        ctx.arc(rx, ry, curR, 0, Math.PI * 2);
        ctx.fillStyle = bloom;
        ctx.fill();
      }

      // 细腻扩散细环
      ctx.beginPath();
      ctx.arc(rx, ry, curR, 0, Math.PI * 2);
      ctx.strokeStyle =
        rp.kind === "hit"
          ? hexToRgba(palette.accent, fade)
          : hexToRgba(palette.textSecondary, fade);
      ctx.lineWidth = rp.kind === "hit" ? 1.5 : 1;
      ctx.stroke();
    }

    // 6. 顺时针匀速公转星轨指针（柔和琥珀拖尾 + 暖光头点）
    const pointerAngle = beatToAngle(beat);
    const tailArc = activeStatus === "idle" ? 0.22 : 0.72; // 约 0.9 拍柔和拖尾
    const tailSegments = 18;

    for (let s = 0; s < tailSegments; s++) {
      const ratioA = s / tailSegments;
      const ratioB = (s + 1) / tailSegments;
      const a0 = pointerAngle - tailArc * (1 - ratioA);
      const a1 = pointerAngle - tailArc * (1 - ratioB);
      const segAlpha = Math.pow(ratioB, 2.2) * (activeStatus === "idle" ? 0.35 : 0.78);

      ctx.beginPath();
      ctx.arc(cx, cy, ORBIT_RADIUS, a0, a1);
      ctx.strokeStyle = hexToRgba(palette.accent, segAlpha);
      ctx.lineWidth = 1.2 + ratioB * 2.4;
      ctx.lineCap = "round";
      ctx.stroke();
    }

    // 指针极细径向导引线（连接中心封贴与星轨光点）
    const px = cx + Math.cos(pointerAngle) * ORBIT_RADIUS;
    const py = cy + Math.sin(pointerAngle) * ORBIT_RADIUS;
    const needleInnerX = cx + Math.cos(pointerAngle) * (CENTER_LABEL_RADIUS + 4);
    const needleInnerY = cy + Math.sin(pointerAngle) * (CENTER_LABEL_RADIUS + 4);

    ctx.beginPath();
    ctx.moveTo(needleInnerX, needleInnerY);
    ctx.lineTo(px, py);
    ctx.strokeStyle = hexToRgba(palette.accent, 0.22);
    ctx.lineWidth = 1;
    ctx.stroke();

    // 星轨光点微光晕
    const headGlow = ctx.createRadialGradient(px, py, 0, px, py, 14);
    headGlow.addColorStop(0, hexToRgba(palette.textPrimary, 0.92));
    headGlow.addColorStop(0.35, hexToRgba(palette.accent, 0.62));
    headGlow.addColorStop(1, hexToRgba(palette.accent, 0));
    ctx.beginPath();
    ctx.arc(px, py, 14, 0, Math.PI * 2);
    ctx.fillStyle = headGlow;
    ctx.fill();

    // 星轨光点实心内核
    ctx.beginPath();
    ctx.arc(px, py, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = palette.textPrimary;
    ctx.fill();

    // 7. 盘心复古唱片封贴（显示预备拍 4→3→2→1 呼吸提示 / 当前音名 / 状态）
    ctx.beginPath();
    ctx.arc(cx, cy, CENTER_LABEL_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = palette.bgElevated;
    ctx.fill();
    ctx.strokeStyle = hexToRgba(palette.accent, 0.36);
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // 盘心内细圈
    ctx.beginPath();
    ctx.arc(cx, cy, CENTER_LABEL_RADIUS - 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(237, 230, 216, 0.08)";
    ctx.lineWidth = 0.75;
    ctx.stroke();

    // 预备拍呼吸环与数字（4 -> 3 -> 2 -> 1）
    if (activeStatus === "countin" && countinNumberRef.current !== null) {
      const pulseElapsed = Math.min(1, (now - countinPulseTsRef.current) / 420);
      const pulseAlpha = (1 - pulseElapsed) * 0.55;
      ctx.beginPath();
      ctx.arc(
        cx,
        cy,
        CENTER_LABEL_RADIUS + pulseElapsed * 14,
        0,
        Math.PI * 2
      );
      ctx.strokeStyle = hexToRgba(palette.accent, pulseAlpha);
      ctx.lineWidth = 1.4;
      ctx.stroke();

      const scale = 1 + (1 - pulseElapsed) * 0.16;
      ctx.save();
      ctx.translate(cx, cy - 3);
      ctx.scale(scale, scale);
      ctx.font = '600 24px "Playfair Display", Georgia, serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = palette.accent;
      ctx.fillText(String(countinNumberRef.current), 0, 0);
      ctx.restore();

      ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = palette.textMuted;
      ctx.fillText("PREPARE", cx, cy + 18);
    } else if (activeStatus === "idle") {
      ctx.font = '500 12px "Noto Serif SC", Georgia, serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = palette.textPrimary;
      ctx.fillText("点击 / 任意键", cx, cy - 5);

      ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = palette.accent;
      ctx.fillText("PLAY ORBIT", cx, cy + 12);
    } else if (activeStatus === "paused") {
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = palette.accent;
      ctx.fillText("PAUSED", cx, cy - 4);

      ctx.font = '400 10px "Noto Serif SC", Georgia, serif';
      ctx.fillStyle = palette.textMuted;
      ctx.fillText("按任意键继续", cx, cy + 12);
    } else if (activeStatus === "completed") {
      ctx.font = '500 13px "Noto Serif SC", Georgia, serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = palette.accent;
      ctx.fillText("演奏完成", cx, cy - 5);

      ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = palette.textMuted;
      ctx.fillText("TAP REPLAY", cx, cy + 12);
    } else {
      // playing / demo：盘心展示当前奏响的极简简谱与音名
      const primary = centerPrimaryRef.current || "·";
      const secondary =
        centerSecondaryRef.current ||
        (activeStatus === "demo" ? "DEMO" : "ORBIT");

      ctx.font = '600 18px "Playfair Display", Georgia, serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = palette.textPrimary;
      ctx.fillText(primary, cx, cy - 5);

      ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = palette.accent;
      ctx.fillText(secondary, cx, cy + 13);
    }
  }, []);

  /**
   * 标记并奏响指定索引的音符（命中满音量 1.0，或漏拍柔声代奏 0.45）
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

      const angle = beatToAngle(note.beatTime);
      spawnRipple(angle, kind, note.hasHarmony);

      centerPrimaryRef.current = note.primaryLabel;
      centerSecondaryRef.current = note.secondaryLabel;
      setLastPlayedLabel(note.primaryLabel);
      setLastPlayedSecondary(note.secondaryLabel);

      // 推进待判定指针
      while (
        nextPendingIndexRef.current < noteStatesRef.current.length &&
        noteStatesRef.current[nextPendingIndexRef.current] !== "pending"
      ) {
        nextPendingIndexRef.current += 1;
      }
    },
    [spawnRipple]
  );

  /**
   * 启动主 requestAnimationFrame 连续时间轴循环
   */
  const startOrbitLoop = useCallback(() => {
    cancelOrbitRaf();
    paletteRef.current = readThemePalette();

    const tick = (now: number) => {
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

        // 1. 预备拍（-4 -> 0）计数与柔和节拍轻点
        if (activeStatus === "countin") {
          const floored = Math.floor(beat);
          if (floored < 0 && floored !== lastPulseBeatRef.current) {
            lastPulseBeatRef.current = floored;
            const countdown = Math.min(
              COUNTIN_BEATS,
              Math.max(1, -floored)
            );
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

        // 3. 示范试听：到点即满音量自动奏响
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

        // 4. 演奏模式：漏拍超过 +180ms 自动柔声代奏（0.45 音量），纯治愈不断流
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

        // 5. 全曲柔和收束（所有音符触发完毕且指针滑过尾音余韵）
        if (
          (statusRef.current === "playing" || statusRef.current === "demo") &&
          nextPendingIndexRef.current >= notes.length &&
          beat >= totalBeats + 1.15
        ) {
          statusRef.current = "completed";
          setStatus("completed");
          renderOrbitFrame(now);
          if (ripplesRef.current.length === 0) {
            rafIdRef.current = null;
            return;
          }
        }

        renderOrbitFrame(now);
        rafIdRef.current = window.requestAnimationFrame(tick);
        return;
      }

      // 非运行态：若仍有波纹在衰减则继续画完，衰减完毕立即停止 RAF（零空闲功耗）
      renderOrbitFrame(now);
      if (ripplesRef.current.length > 0) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [cancelOrbitRaf, fireScheduledNote, renderOrbitFrame]);

  /**
   * 重置当前曲目到初始待命状态
   */
  const resetOrbit = useCallback(
    (nextNoteCount?: number) => {
      cancelOrbitRaf();
      const count = nextNoteCount ?? scheduleRef.current.notes.length;
      statusRef.current = "idle";
      setStatus("idle");
      currentBeatRef.current = 0;
      pausedBeatRef.current = 0;
      lastPulseBeatRef.current = null;
      noteStatesRef.current = Array.from({ length: count }, () => "pending");
      nextPendingIndexRef.current = 0;
      triggeredCountRef.current = 0;
      ripplesRef.current = [];
      centerPrimaryRef.current = "";
      centerSecondaryRef.current = "";
      countinNumberRef.current = null;
      setPlayedCount(0);
      setLastPlayedLabel("READY");
      setLastPlayedSecondary("");
      paletteRef.current = readThemePalette();
      renderOrbitFrame(performance.now());
    },
    [cancelOrbitRaf, renderOrbitFrame]
  );

  /**
   * 开始演奏（先给 4 拍轻柔预备拍 4 → 3 → 2 → 1，随后丝滑进入乐曲连续流动）
   */
  const startPlayingWithCountIn = useCallback(() => {
    audioEngine.unlock();
    const { beatMs, notes } = scheduleRef.current;

    noteStatesRef.current = Array.from({ length: notes.length }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    ripplesRef.current = [];
    centerPrimaryRef.current = "";
    centerSecondaryRef.current = "";
    setPlayedCount(0);
    setLastPlayedLabel("4");
    setLastPlayedSecondary("COUNT-IN");

    const now = performance.now();
    songOriginMsRef.current = now + COUNTIN_BEATS * beatMs;
    currentBeatRef.current = -COUNTIN_BEATS;
    lastPulseBeatRef.current = null;
    countinNumberRef.current = COUNTIN_BEATS;
    countinPulseTsRef.current = now;

    statusRef.current = "countin";
    setStatus("countin");
    startOrbitLoop();
  }, [startOrbitLoop]);

  /**
   * 从暂停位置平滑恢复
   */
  const resumeOrbit = useCallback(() => {
    audioEngine.unlock();
    const { beatMs } = scheduleRef.current;
    const resumeBeat = pausedBeatRef.current;
    const now = performance.now();

    songOriginMsRef.current = now - resumeBeat * beatMs;
    currentBeatRef.current = resumeBeat;
    lastPulseBeatRef.current = Math.floor(resumeBeat);

    const nextState: OrbitStatus = resumeBeat < 0 ? "countin" : "playing";
    statusRef.current = nextState;
    setStatus(nextState);
    startOrbitLoop();
  }, [startOrbitLoop]);

  /**
   * 暂停当前公转
   */
  const pauseOrbit = useCallback(() => {
    pausedBeatRef.current = currentBeatRef.current;
    statusRef.current = "paused";
    setStatus("paused");
    renderOrbitFrame(performance.now());
  }, [renderOrbitFrame]);

  /**
   * 切换「开始 / 暂停」
   */
  const handleTogglePlayPause = useCallback(() => {
    const active = statusRef.current;
    if (active === "playing" || active === "countin") {
      pauseOrbit();
      return;
    }
    if (active === "paused") {
      resumeOrbit();
      return;
    }
    // idle / demo / completed -> 开启全新 4 拍预备拍演奏
    startPlayingWithCountIn();
  }, [pauseOrbit, resumeOrbit, startPlayingWithCountIn]);

  /**
   * 切换「示范试听 / 停止」
   */
  const handleToggleDemo = useCallback(() => {
    if (statusRef.current === "demo") {
      resetOrbit();
      return;
    }

    audioEngine.unlock();
    const { beatMs, notes } = scheduleRef.current;

    noteStatesRef.current = Array.from({ length: notes.length }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    ripplesRef.current = [];
    centerPrimaryRef.current = "";
    centerSecondaryRef.current = "DEMO";
    countinNumberRef.current = null;
    setPlayedCount(0);
    setLastPlayedLabel("DEMO");
    setLastPlayedSecondary("");

    const now = performance.now();
    // 给极短 0.35 拍轻柔切入缓冲，让第一音从 12 点钟丝滑落响
    songOriginMsRef.current = now + 0.35 * beatMs;
    currentBeatRef.current = -0.35;
    lastPulseBeatRef.current = -1;

    statusRef.current = "demo";
    setStatus("demo");
    startOrbitLoop();
  }, [resetOrbit, startOrbitLoop]);

  /**
   * 核心踩拍处理（任意字母/数字/空格键 或 点击黑胶盘面共用）
   */
  const handleOrbitTap = useCallback(() => {
    const active = statusRef.current;

    if (active === "idle" || active === "completed") {
      startPlayingWithCountIn();
      return;
    }

    if (active === "paused") {
      resumeOrbit();
      return;
    }

    if (active === "demo") {
      // 示范试听中用户主动敲击：立即无缝切入演奏预备拍
      startPlayingWithCountIn();
      return;
    }

    const now = performance.now();
    const songElapsedMs = now - songOriginMsRef.current;
    const notes = scheduleRef.current.notes;
    const states = noteStatesRef.current;

    // 在 ±220ms 宽松友好判定窗口内寻找最近的待敲音符
    let bestNote: ScheduledNote | null = null;
    let bestAbsDiff = Infinity;

    for (let i = nextPendingIndexRef.current; i < notes.length; i++) {
      if (states[i] !== "pending") continue;
      const diff = songElapsedMs - notes[i].timeMs;
      const absDiff = Math.abs(diff);

      if (absDiff <= HIT_WINDOW_MS && absDiff < bestAbsDiff) {
        bestAbsDiff = absDiff;
        bestNote = notes[i];
      }

      // 超过未来窗口上限即可提前终止扫描
      if (notes[i].timeMs - songElapsedMs > HIT_WINDOW_MS) {
        break;
      }
    }

    if (bestNote) {
      // 若在预备拍最后 220ms 内提前踩中第 1 音，直接平滑进入 playing
      if (statusRef.current === "countin") {
        statusRef.current = "playing";
        setStatus("playing");
        countinNumberRef.current = null;
      }
      fireScheduledNote(bestNote, "hit");
    } else {
      // 窗口外轻敲不报错不中断，仅在指针当前位置给极微弱触感细环
      spawnRipple(beatToAngle(currentBeatRef.current), "tap", false);
    }
  }, [fireScheduledNote, resumeOrbit, spawnRipple, startPlayingWithCountIn]);

  // 切歌或初载入时重置盘面并绘制静态首帧
  useEffect(() => {
    resetOrbit(schedule.notes.length);
  }, [resetOrbit, schedule]);

  // 监听主题切换（html[data-theme] 变化时同步重绘盘面配色）
  useEffect(() => {
    const observer = new MutationObserver(() => {
      paletteRef.current = readThemePalette();
      renderOrbitFrame(performance.now());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, [renderOrbitFrame]);

  // 全局键盘监听：任意字母/数字/空格键踩拍；非输入框下 Space 必须 preventDefault()
  useEffect(() => {
    const isEditableElement = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      // 非输入框下按空格键：阻止页面滚动与误触已聚焦的控制按钮
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
      }

      if (e.repeat) {
        return;
      }

      if (!isValidRhythmKey(e)) {
        return;
      }

      handleOrbitTap();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleOrbitTap]);

  // 组件卸载（含切回「写字」模式）时彻底清理 requestAnimationFrame
  useEffect(() => {
    return () => {
      cancelOrbitRaf();
    };
  }, [cancelOrbitRaf]);

  const loadGeneratedSong = useCallback(
    (nextSong: PianoSong, infoText: string) => {
      cancelOrbitRaf();
      setCustomSong(nextSong);
      setSelectedSongId(nextSong.id);
      setScoreFeedback({ type: "info", text: infoText });
      // 载入新谱后主动失焦，用户可直接敲任意键启动演奏
      inputRef.current?.blur();
    },
    [cancelOrbitRaf]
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

    // 1. 纯前端零延迟简谱分流（0 Token）
    if (isJianpuInput(trimmed)) {
      const parsed = parseJianpuToSong(trimmed);
      if (!parsed.ok) {
        setScoreFeedback({ type: "error", text: parsed.error });
        return;
      }
      const infoText = parsed.truncated
        ? `已解析自由简谱（原 ${parsed.rawNoteCount} 音，已截取前 ${parsed.song.notes.length} 音），敲任意键开启黑胶星轨。`
        : `已解析自由简谱（共 ${parsed.song.notes.length} 音），敲任意键即可踩拍演奏。`;
      loadGeneratedSong(parsed.song, infoText);
      return;
    }

    // 2. 自然语言 AI 定制教学谱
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
        ? `已为你载入兜底慢板《${data.song.title}》（${data.song.notes.length} 音），敲任意键开始演奏。`
        : `AI 已定制《${data.song.title}》（${data.song.notes.length} 音），敲任意键即可踩拍演奏。`;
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
    totalNotes > 0 ? Math.min(100, Math.round((playedCount / totalNotes) * 100)) : 0;

  const isRunningPlay = status === "playing" || status === "countin";
  const isDemo = status === "demo";

  return (
    <div className="flex w-full max-w-2xl flex-col items-center gap-2.5">
      {/* 1. 顶部极简自由简谱 / AI 定制乐谱输入框 */}
      <div className="flex w-full flex-col gap-1">
        <div className="flex w-full items-center gap-2 rounded-full border border-[var(--border-copper)] bg-[var(--bg-elevated)]/80 px-3.5 py-1.5 transition-colors duration-200 focus-within:border-[var(--accent-primary)]/65">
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
            placeholder="粘贴简谱（如 1 1 5 5 6 6 5）或描述想弹的风格/心情..."
            aria-label="粘贴简谱或描述想弹的风格与心情"
            className="min-w-0 flex-1 bg-transparent text-xs tracking-wide text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none sm:text-[13px]"
          />

          <button
            type="button"
            disabled={isComposingScore || !scoreInput.trim()}
            onClick={() => void handleGenerateScore()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-primary)]/55 bg-[var(--bg-surface)] px-3 py-1 text-xs tracking-wider text-[var(--text-primary)] transition-colors duration-200 hover:border-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isComposingScore ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-primary)]" />
                <span>谱曲中</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3 w-3 text-[var(--accent-primary)]" />
                <span>生成琴谱</span>
              </>
            )}
          </button>
        </div>

        {scoreFeedback ? (
          <p
            role={scoreFeedback.type === "error" ? "alert" : "status"}
            className={`px-3 text-center text-[11px] tracking-wide ${
              scoreFeedback.type === "error"
                ? "text-[var(--accent-terracotta)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            {scoreFeedback.text}
          </p>
        ) : null}
      </div>

      {/* 2. 精选曲目（含当前定制谱）切换胶囊 */}
      <div
        role="tablist"
        aria-label="精选曲目切换"
        className="flex flex-wrap items-center justify-center gap-1.5"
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
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs tracking-wider transition-colors duration-200 ${
                isSelected
                  ? "border-[var(--accent-primary)]/60 bg-[var(--bg-surface)] text-[var(--text-primary)]"
                  : "border-[var(--border-copper)] bg-[var(--bg-elevated)]/65 text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/35 hover:text-[var(--text-primary)]"
              }`}
            >
              {isCustom ? (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]"
                />
              ) : null}
              <span>{item.title}</span>
            </button>
          );
        })}
      </div>

      {/* 3. 黑胶星轨律动琴房主舞台（Vinyl Orbit） */}
      <section
        aria-label="黑胶星轨律动琴房"
        className="w-full overflow-hidden rounded-2xl border border-[var(--border-copper)] bg-[var(--bg-elevated)]/78 transition-colors duration-300 select-none"
      >
        {/* 顶栏：曲名、BPM 与进度 */}
        <div className="flex items-center justify-between gap-2 px-4 py-2 sm:px-5">
          <div className="flex min-w-0 items-baseline gap-2">
            <h2 className="truncate font-serif text-sm tracking-wide text-[var(--text-primary)] sm:text-base">
              {song.title}
            </h2>
            <span className="hidden truncate text-[11px] tracking-wider text-[var(--text-muted)] sm:inline">
              {song.subtitle}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] tracking-[0.12em] text-[var(--text-muted)]">
            <span>{song.bpm} BPM</span>
            <span>
              <strong className="font-normal text-[var(--accent-primary)]">
                {Math.min(playedCount, totalNotes)}
              </strong>
              /{totalNotes}
            </span>
          </div>
        </div>

        {/* 极细进度线 */}
        <div className="h-[2px] w-full bg-[var(--border-copper)]/65">
          <div
            className="h-full bg-[var(--accent-primary)]/85 transition-all duration-300 ease-out"
            style={{ width: `${progressRatio}%` }}
          />
        </div>

        {/* 居中高清 Retina 黑胶星轨唱盘 */}
        <div className="relative flex flex-col items-center justify-center bg-[var(--bg-base)]/42 px-4 py-3">
          <canvas
            ref={canvasRef}
            width={CANVAS_SIZE}
            height={CANVAS_SIZE}
            role="button"
            tabIndex={-1}
            aria-label="黑胶星轨唱盘：点击或按键盘任意键踩拍"
            onPointerDown={(e) => {
              if (e.button === 0) {
                e.preventDefault();
                handleOrbitTap();
              }
            }}
            className="h-[260px] w-[260px] cursor-pointer touch-none rounded-full"
          />

          {/* 右上角极简读数（当前音 / 状态） */}
          <div className="pointer-events-none absolute top-2.5 right-4 font-mono text-[10px] tracking-[0.14em] text-[var(--text-muted)]">
            {lastPlayedSecondary
              ? `${lastPlayedLabel} · ${lastPlayedSecondary}`
              : lastPlayedLabel}
          </div>

          <p className="mt-1 text-[11px] tracking-wider text-[var(--text-muted)]">
            敲击键盘任意字母 / 数字 / 空格键 或点击黑胶盘面踩拍 · 漏拍自动柔声衔接
          </p>
        </div>

        {/* 4. 盘面下方极简控制栏（仅保留 4 个核心按钮） */}
        <div className="flex flex-wrap items-center justify-center gap-2 border-t border-[var(--border-copper)]/75 bg-[var(--bg-base)]/60 px-4 py-2.5">
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              handleTogglePlayPause();
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-primary)]/65 bg-[var(--bg-surface)] px-4 py-1.5 text-xs tracking-wider text-[var(--text-primary)] transition-colors duration-200 hover:border-[var(--accent-primary)]"
          >
            {isRunningPlay ? (
              <>
                <Pause className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                <span>暂停</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current text-[var(--accent-primary)]" />
                <span>{status === "paused" ? "继续演奏" : "开始演奏"}</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              handleToggleDemo();
            }}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs tracking-wider transition-colors duration-200 ${
              isDemo
                ? "border-[var(--accent-terracotta)]/70 bg-[var(--accent-terracotta)]/15 text-[var(--text-primary)]"
                : "border-[var(--border-copper)] bg-[var(--bg-elevated)]/70 text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/45 hover:text-[var(--text-primary)]"
            }`}
          >
            {isDemo ? (
              <>
                <Square className="h-3 w-3 fill-current text-[var(--accent-terracotta)]" />
                <span>停止试听</span>
              </>
            ) : (
              <>
                <Headphones className="h-3.5 w-3.5 text-[var(--accent-primary)]/85" />
                <span>示范试听</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              resetOrbit();
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-copper)] bg-[var(--bg-elevated)]/70 px-3.5 py-1.5 text-xs tracking-wider text-[var(--text-secondary)] transition-colors duration-200 hover:border-[var(--accent-primary)]/45 hover:text-[var(--text-primary)]"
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
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs tracking-wider transition-colors duration-200 ${
              heartbeatEnabled
                ? "border-[var(--accent-primary)]/50 bg-[var(--accent-primary)]/12 text-[var(--text-primary)]"
                : "border-[var(--border-copper)] bg-[var(--bg-elevated)]/70 text-[var(--text-muted)] hover:border-[var(--accent-primary)]/35 hover:text-[var(--text-secondary)]"
            }`}
          >
            <Activity
              className={`h-3.5 w-3.5 ${
                heartbeatEnabled
                  ? "text-[var(--accent-primary)]"
                  : "text-[var(--text-muted)]"
              }`}
            />
            <span>节拍心跳</span>
          </button>
        </div>
      </section>
    </div>
  );
}
