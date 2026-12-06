"use client";

import { useEffect, useRef } from "react";
import { audioEngine, type ThemeId } from "@/lib/audioEngine";

interface AnalogOscilloscopeProps {
  theme: ThemeId;
  isMuted: boolean;
  /** 外部按键/切主题/压片等活动脉冲，用于从低功耗休眠中即时唤醒示波器 */
  activitySignal?: number;
}

interface ScopePalette {
  core: string;
  glow: string;
  idleLine: string;
  grid: string;
}

const SCOPE_PALETTES: Record<ThemeId, ScopePalette> = {
  vinyl: {
    core: "rgba(218, 162, 114, 0.88)",
    glow: "rgba(212, 154, 106, 0.22)",
    idleLine: "rgba(212, 154, 106, 0.32)",
    grid: "rgba(237, 230, 216, 0.06)",
  },
  rain: {
    core: "rgba(170, 191, 204, 0.86)",
    glow: "rgba(159, 180, 192, 0.2)",
    idleLine: "rgba(159, 180, 192, 0.3)",
    grid: "rgba(226, 232, 230, 0.055)",
  },
  tape: {
    core: "rgba(224, 178, 122, 0.88)",
    glow: "rgba(216, 169, 114, 0.22)",
    idleLine: "rgba(216, 169, 114, 0.32)",
    grid: "rgba(240, 232, 217, 0.06)",
  },
};

/** 显示采样点数：将 512 点时域数据下采样并平滑，呈现真实复古模拟示波器的顺滑线条 */
const DISPLAY_POINTS = 128;
const IDLE_POLL_MS = 110;
const FLAT_EPSILON = 0.0007;

export function AnalogOscilloscope({
  theme,
  isMuted,
  activitySignal = 0,
}: AnalogOscilloscopeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const themeRef = useRef<ThemeId>(theme);
  const mutedRef = useRef<boolean>(isMuted);
  const wakeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    themeRef.current = theme;
    wakeRef.current?.();
  }, [theme]);

  useEffect(() => {
    mutedRef.current = isMuted;
    wakeRef.current?.();
  }, [isMuted]);

  useEffect(() => {
    if (activitySignal > 0) {
      wakeRef.current?.();
    }
  }, [activitySignal]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const smoothed = new Float32Array(DISPLAY_POINTS);
    let smoothedEnergy = 0;
    let width = 0;
    let height = 0;
    let rafId: number | null = null;
    let idleTimerId: number | null = null;
    let disposed = false;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const nextWidth = Math.max(1, Math.floor(rect.width));
      const nextHeight = Math.max(1, Math.floor(rect.height));
      if (nextWidth === width && nextHeight === height) return;

      width = nextWidth;
      height = nextHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (energy: number) => {
      if (width <= 0 || height <= 0) return;

      const palette = SCOPE_PALETTES[themeRef.current];
      const midY = height / 2;

      ctx.clearRect(0, 0, width, height);

      // 1. 极淡复古示波器中心刻线与左右微标尺
      ctx.save();
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      const tickCount = 8;
      for (let i = 1; i < tickCount; i++) {
        const tx = (width / tickCount) * i;
        ctx.moveTo(tx, midY - 2.5);
        ctx.lineTo(tx, midY + 2.5);
      }
      ctx.stroke();
      ctx.restore();

      const maxAmp = height * 0.41;
      const isFlat = energy < FLAT_EPSILON;

      // 2. 构建顺滑二次贝塞尔模拟波形路径
      const tracePath = () => {
        ctx.beginPath();
        if (isFlat) {
          ctx.moveTo(0, midY);
          ctx.lineTo(width, midY);
          return;
        }

        const stepX = width / (DISPLAY_POINTS - 1);
        let prevX = 0;
        let prevY = midY;
        ctx.moveTo(prevX, prevY);

        for (let i = 1; i < DISPLAY_POINTS; i++) {
          const x = i * stepX;
          const y = midY - smoothed[i] * maxAmp;
          const cx = (prevX + x) * 0.5;
          const cy = (prevY + y) * 0.5;
          ctx.quadraticCurveTo(prevX, prevY, cx, cy);
          prevX = x;
          prevY = y;
        }
        ctx.lineTo(width, midY);
      };

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      if (!isFlat) {
        // 克制的复古荧光管微光层（柔和低饱和，无赛博霓虹刺眼感）
        tracePath();
        ctx.strokeStyle = palette.glow;
        ctx.lineWidth = 3.2;
        ctx.stroke();
      }

      // 极细主波形线条
      tracePath();
      ctx.strokeStyle = isFlat ? palette.idleLine : palette.core;
      ctx.lineWidth = isFlat ? 1 : 1.15;
      ctx.stroke();
      ctx.restore();
    };

    const clearScheduled = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (idleTimerId !== null) {
        window.clearTimeout(idleTimerId);
        idleTimerId = null;
      }
    };

    const scheduleIdlePoll = () => {
      if (disposed || document.visibilityState === "hidden") return;
      if (idleTimerId !== null || rafId !== null) return;
      idleTimerId = window.setTimeout(() => {
        idleTimerId = null;
        tick();
      }, IDLE_POLL_MS);
    };

    const tick = () => {
      if (disposed || document.visibilityState === "hidden") {
        rafId = null;
        return;
      }

      const raw = mutedRef.current ? null : audioEngine.getWaveformData();
      let maxDeviation = 0;

      if (raw && raw.length >= DISPLAY_POINTS) {
        const stride = raw.length / DISPLAY_POINTS;
        // 计算瞬时峰值与柔顺增益，使轻柔 Lo-Fi 与环境底噪都清晰克制
        let sumSq = 0;
        for (let i = 0; i < raw.length; i += 2) {
          sumSq += raw[i] * raw[i];
        }
        const rms = Math.sqrt(sumSq / (raw.length / 2));

        // 对极轻底噪做温和放大，对大动态按键做软限幅（tanh），保持模拟质感
        const gain = rms > 0.002 ? 2.6 : 1.4;

        for (let i = 0; i < DISPLAY_POINTS; i++) {
          const start = Math.floor(i * stride);
          const end = Math.min(raw.length, Math.max(start + 1, Math.floor((i + 1) * stride)));
          let avg = 0;
          for (let j = start; j < end; j++) {
            avg += raw[j];
          }
          avg /= end - start;

          // 两端柔和收束到基线，避免左右边缘生硬截断
          const normPos = i / (DISPLAY_POINTS - 1);
          const edgeWindow =
            normPos < 0.12
              ? Math.sin((normPos / 0.12) * (Math.PI / 2))
              : normPos > 0.88
                ? Math.sin(((1 - normPos) / 0.12) * (Math.PI / 2))
                : 1;

          const target = Math.tanh(avg * gain) * edgeWindow;
          // 时域轻微平滑：消除毛刺抖动，保留柔和模拟惯性
          const nextVal = smoothed[i] * 0.72 + target * 0.28;
          smoothed[i] = nextVal;
          const absVal = Math.abs(nextVal);
          if (absVal > maxDeviation) {
            maxDeviation = absVal;
          }
        }
      } else {
        // 静音或未激活时平滑衰减回细直线
        for (let i = 0; i < DISPLAY_POINTS; i++) {
          const nextVal = smoothed[i] * 0.84;
          smoothed[i] = Math.abs(nextVal) < 0.0002 ? 0 : nextVal;
          const absVal = Math.abs(smoothed[i]);
          if (absVal > maxDeviation) {
            maxDeviation = absVal;
          }
        }
      }

      smoothedEnergy = smoothedEnergy * 0.8 + maxDeviation * 0.2;
      draw(smoothedEnergy);

      if (smoothedEnergy >= FLAT_EPSILON || maxDeviation >= FLAT_EPSILON) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        // 完全归于细直线后切入低功耗轮询，节省 CPU/电量
        rafId = null;
        scheduleIdlePoll();
      }
    };

    const wake = () => {
      if (disposed || document.visibilityState === "hidden") return;
      clearScheduled();
      rafId = window.requestAnimationFrame(tick);
    };

    wakeRef.current = wake;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        clearScheduled();
      } else {
        wake();
      }
    };

    resize();
    draw(0);
    wake();

    const resizeObserver = new ResizeObserver(() => {
      resize();
      draw(smoothedEnergy);
    });
    resizeObserver.observe(container);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      disposed = true;
      wakeRef.current = null;
      clearScheduled();
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="relative h-10 w-full overflow-hidden rounded-lg border border-[var(--border-copper)]/85 bg-[var(--bg-elevated)]/65 transition-colors duration-300"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
