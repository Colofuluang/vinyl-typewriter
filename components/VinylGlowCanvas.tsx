"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { KeySoundResult, KeySoundType, ThemeId } from "@/lib/audioEngine";

export interface VinylGlowCanvasHandle {
  triggerRing: (event: KeySoundResult) => void;
}

interface VinylGlowCanvasProps {
  theme: ThemeId;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

interface ThemeCanvasPalette {
  /** 低音暖橙色 */
  low: RGB;
  /** 高音奶油白色 */
  high: RGB;
  /** 退格反向波纹色 */
  reverse: RGB;
  /** 空格底鼓光晕色 */
  kick: RGB;
  /** 回车泛音高亮色 */
  chime: RGB;
}

const THEME_PALETTES: Record<ThemeId, ThemeCanvasPalette> = {
  vinyl: {
    low: { r: 218, g: 132, b: 70 }, // 暖琥珀橙
    high: { r: 244, g: 233, b: 212 }, // 暖奶油白
    reverse: { r: 184, g: 107, b: 82 }, // 柔和陶土红
    kick: { r: 204, g: 132, b: 76 },
    chime: { r: 242, g: 222, b: 186 },
  },
  rain: {
    low: { r: 204, g: 136, b: 92 }, // 柔暖橙棕（保留低音暖感）
    high: { r: 226, g: 232, b: 230 }, // 雾感奶油白
    reverse: { r: 146, g: 164, b: 176 }, // 雾蓝暖灰
    kick: { r: 152, g: 170, b: 182 },
    chime: { r: 216, g: 226, b: 230 },
  },
  tape: {
    low: { r: 222, g: 142, b: 74 }, // 焦糖暖橙
    high: { r: 248, g: 238, b: 214 }, // 焦糖奶油白
    reverse: { r: 188, g: 118, b: 84 }, // 复古红褐
    kick: { r: 214, g: 154, b: 88 },
    chime: { r: 246, g: 228, b: 192 },
  },
};

interface LightRing {
  x: number;
  y: number;
  startRadius: number;
  endRadius: number;
  bornAt: number;
  duration: number;
  color: RGB;
  maxGlowAlpha: number;
  maxStrokeAlpha: number;
  lineWidth: number;
  type: KeySoundType;
  isReverse: boolean;
}

const MAX_ACTIVE_RINGS = 25;

function lerpColor(a: RGB, b: RGB, t: number): RGB {
  const clamped = Math.max(0, Math.min(1, t));
  return {
    r: Math.round(a.r + (b.r - a.r) * clamped),
    g: Math.round(a.g + (b.g - a.g) * clamped),
    b: Math.round(a.b + (b.b - a.b) * clamped),
  };
}

function rgba(c: RGB, alpha: number): string {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${Math.max(0, Math.min(1, alpha)).toFixed(4)})`;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeOutQuart(t: number): number {
  return 1 - Math.pow(1 - t, 4);
}

export const VinylGlowCanvas = forwardRef<
  VinylGlowCanvasHandle,
  VinylGlowCanvasProps
>(function VinylGlowCanvas({ theme }, ref) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ringsRef = useRef<LightRing[]>([]);
  const rafIdRef = useRef<number | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const themeRef = useRef<ThemeId>(theme);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const resize = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      // 适配 macOS Retina 高清屏，缩放上限设为 2 兼顾锐度与性能
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      sizeRef.current = { width, height };
    };

    resize();
    window.addEventListener("resize", resize, { passive: true });

    return () => {
      window.removeEventListener("resize", resize);
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      ringsRef.current = [];
    };
  }, []);

  const drawFrame = (now: number) => {
    const canvas = canvasRef.current;
    if (!canvas) {
      rafIdRef.current = null;
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      rafIdRef.current = null;
      return;
    }

    const { width, height } = sizeRef.current;
    ctx.clearRect(0, 0, width, height);

    const activeRings = ringsRef.current;
    let writeIndex = 0;

    for (let i = 0; i < activeRings.length; i++) {
      const ring = activeRings[i];
      const elapsed = now - ring.bornAt;
      if (elapsed >= ring.duration) {
        continue;
      }

      const progress = Math.max(0, elapsed / ring.duration);
      const eased = ring.isReverse
        ? easeOutCubic(progress)
        : easeOutQuart(progress);

      const radius =
        ring.startRadius + (ring.endRadius - ring.startRadius) * eased;

      // 柔和起现 + 缓慢消散曲线（胶片光晕质感）
      const fadeIn = Math.min(1, progress / 0.14);
      const fadeOut = Math.pow(1 - progress, 1.65);
      const envelope = fadeIn * fadeOut;

      const glowAlpha = ring.maxGlowAlpha * envelope;
      const strokeAlpha = ring.maxStrokeAlpha * envelope;

      // 1. 柔和复古胶片光晕（径向渐变）
      const haloRadius = Math.max(12, radius * (ring.type === "kick" ? 1.45 : 1.32));
      const gradient = ctx.createRadialGradient(
        ring.x,
        ring.y,
        0,
        ring.x,
        ring.y,
        haloRadius
      );
      gradient.addColorStop(0, rgba(ring.color, glowAlpha));
      gradient.addColorStop(0.45, rgba(ring.color, glowAlpha * 0.42));
      gradient.addColorStop(1, rgba(ring.color, 0));

      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, haloRadius, 0, Math.PI * 2);
      ctx.fill();

      // 2. 主细圆环（Retina 下锐利清晰）
      if (radius > 2 && strokeAlpha > 0.002) {
        ctx.save();
        ctx.strokeStyle = rgba(ring.color, strokeAlpha);
        ctx.lineWidth = ring.lineWidth;

        if (ring.isReverse) {
          // 退格反向波纹：极淡细虚线收缩，克制表达倒转搓盘
          ctx.setLineDash([4, 6]);
        }

        ctx.beginPath();
        ctx.arc(ring.x, ring.y, radius, 0, Math.PI * 2);
        ctx.stroke();

        // 回车或常规音符叠加一道极轻的内层同心圆，增强黑胶唱片纹路感
        if ((ring.type === "note" || ring.type === "chime") && radius > 26) {
          ctx.setLineDash([]);
          ctx.strokeStyle = rgba(ring.color, strokeAlpha * 0.45);
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          ctx.arc(ring.x, ring.y, radius * 0.68, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.restore();
      }

      activeRings[writeIndex++] = ring;
    }

    activeRings.length = writeIndex;

    if (activeRings.length > 0) {
      rafIdRef.current = window.requestAnimationFrame(drawFrame);
    } else {
      rafIdRef.current = null;
    }
  };

  useImperativeHandle(
    ref,
    () => ({
      triggerRing(event: KeySoundResult) {
        const { width, height } = sizeRef.current;
        if (width === 0 || height === 0) return;

        const palette = THEME_PALETTES[themeRef.current];
        const rings = ringsRef.current;

        // 严格限制同屏光环上限 ≤ 25
        while (rings.length >= MAX_ACTIVE_RINGS) {
          rings.shift();
        }

        // 映射到画布横向安全区域 (10% ~ 90%)，叠加轻微自然呼吸偏移
        const marginX = width * 0.1;
        const usableWidth = width * 0.8;
        const jitterX = (Math.random() - 0.5) * 28;
        const x = Math.max(
          24,
          Math.min(width - 24, marginX + event.normalizedX * usableWidth + jitterX)
        );

        const baseY = height * 0.48;
        const verticalSpread = Math.min(height * 0.14, 72);
        const y = baseY + (Math.random() - 0.5) * verticalSpread * 2;

        const now = performance.now();

        let ring: LightRing;

        if (event.type === "scratch") {
          // 退格键：微弱反向收缩波纹
          ring = {
            x,
            y,
            startRadius: 96,
            endRadius: 22,
            bornAt: now,
            duration: 620,
            color: palette.reverse,
            maxGlowAlpha: 0.085,
            maxStrokeAlpha: 0.24,
            lineWidth: 1.0,
            type: event.type,
            isReverse: true,
          };
        } else if (event.type === "kick") {
          // 空格键：宽阔柔和的低频暖晕
          ring = {
            x: width * 0.5 + (Math.random() - 0.5) * 44,
            y: height * 0.5 + (Math.random() - 0.5) * 32,
            startRadius: 24,
            endRadius: Math.min(width, height) * 0.26,
            bornAt: now,
            duration: 1180,
            color: palette.kick,
            maxGlowAlpha: 0.12,
            maxStrokeAlpha: 0.2,
            lineWidth: 1.2,
            type: event.type,
            isReverse: false,
          };
        } else if (event.type === "chime") {
          // 回车键：清透的双层奶油金同心光环
          ring = {
            x,
            y: height * 0.46 + (Math.random() - 0.5) * 24,
            startRadius: 14,
            endRadius: 168,
            bornAt: now,
            duration: 1280,
            color: palette.chime,
            maxGlowAlpha: 0.135,
            maxStrokeAlpha: 0.3,
            lineWidth: 1.1,
            type: event.type,
            isReverse: false,
          };
        } else if (event.type === "shaker") {
          // 标点/数字：轻巧短促的暖光微圈
          ring = {
            x,
            y,
            startRadius: 8,
            endRadius: 68,
            bornAt: now,
            duration: 640,
            color: lerpColor(palette.low, palette.high, event.pitchRatio),
            maxGlowAlpha: 0.09,
            maxStrokeAlpha: 0.24,
            lineWidth: 0.9,
            type: event.type,
            isReverse: false,
          };
        } else {
          // A-Z 字母键：低音偏暖橙、高音偏奶油白，低音光环略大略悠长
          const pitchColor = lerpColor(palette.low, palette.high, event.pitchRatio);
          const scaleByPitch = 1.15 - event.pitchRatio * 0.26;
          ring = {
            x,
            y,
            startRadius: 12,
            endRadius: Math.round(122 * scaleByPitch),
            bornAt: now,
            duration: Math.round(1080 - event.pitchRatio * 180),
            color: pitchColor,
            maxGlowAlpha: 0.13,
            maxStrokeAlpha: 0.28,
            lineWidth: 1.05,
            type: event.type,
            isReverse: false,
          };
        }

        rings.push(ring);

        if (rafIdRef.current === null) {
          rafIdRef.current = window.requestAnimationFrame(drawFrame);
        }
      },
    }),
    []
  );

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[5]"
    />
  );
});
