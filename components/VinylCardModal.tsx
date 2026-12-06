"use client";

import { useEffect, useId, useRef, useState } from "react";
import { toPng } from "html-to-image";
import { Check, Download, Loader2, Pause, Play, RotateCcw } from "lucide-react";
import { audioEngine } from "@/lib/audioEngine";
import type { VinylRecord } from "@/lib/vinylTypes";

interface VinylCardModalProps {
  record: VinylRecord;
  seedText?: string;
  onClose: () => void;
}

type ExportStatus = "idle" | "exporting" | "saved" | "error";

const POSTER_BG_COLOR = "#181614";

const SCALE_LABELS: Record<VinylRecord["mood_audio"]["scale"], string> = {
  major: "MAJOR",
  minor: "MINOR",
};

const TEXTURE_LABELS: Record<VinylRecord["mood_audio"]["texture"], string> = {
  vinyl: "VINYL",
  rain: "RAIN",
  tape: "TAPE",
};

const GROOVE_RADII = [
  101, 97.5, 94, 90.5, 87, 83.5, 80, 76.5, 73, 69.5, 66, 62.5, 59, 55.5, 52,
] as const;

function formatTodayDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}.${month}.${day}`;
}

function buildPosterFilename(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 48);

  return `vinyl-${cleaned || "record"}.png`;
}

function waitNextFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

export function VinylCardModal({
  record,
  seedText,
  onClose,
}: VinylCardModalProps) {
  const [isPlaying, setIsPlaying] = useState(true);
  const [exportStatus, setExportStatus] = useState<ExportStatus>("idle");

  const modalRef = useRef<HTMLDivElement>(null);
  const posterRef = useRef<HTMLDivElement>(null);
  const discSvgRef = useRef<SVGSVGElement>(null);
  const statusTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  const gradientId = useId().replace(/:/g, "");
  const formattedDate = formatTodayDate();
  const effectiveSeedText =
    seedText && seedText.trim().length > 0 ? seedText : record.title;

  // 打开弹窗时聚焦弹窗容器并自动启动唱片氛围循环，关闭/卸载时平滑淡出并恢复环境底噪
  useEffect(() => {
    isMountedRef.current = true;
    modalRef.current?.focus();
    audioEngine.startMoodLoop(record.mood_audio, effectiveSeedText);

    return () => {
      isMountedRef.current = false;
      audioEngine.stopMoodLoop(0.45, true);
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
    };
  }, [record, effectiveSeedText]);

  // 支持按 Esc 关闭弹窗，且拦截按键避免穿透到底层输入框
  useEffect(() => {
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    window.addEventListener("keydown", handleWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown);
    };
  }, [onClose]);

  const scheduleStatusReset = (delayMs: number) => {
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) {
        setExportStatus("idle");
      }
    }, delayMs);
  };

  const handleTogglePlay = () => {
    if (isPlaying) {
      setIsPlaying(false);
      // 暂停时保持安静，不立刻恢复打字机底噪；关闭弹窗时再统一恢复
      audioEngine.stopMoodLoop(0.32, false);
    } else {
      setIsPlaying(true);
      audioEngine.startMoodLoop(record.mood_audio, effectiveSeedText);
    }
  };

  const handleExportPoster = async () => {
    if (exportStatus === "exporting" || !posterRef.current) {
      return;
    }

    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }

    setExportStatus("exporting");

    const posterNode = posterRef.current;
    const discSvg = discSvgRef.current;

    // 导出瞬间暂时归位圆盘 CSS 旋转动画，避免 foreignObject 栅格化时出现 SVG 裁切或偏心
    const prevAnimation = discSvg?.style.animation ?? "";
    const prevTransform = discSvg?.style.transform ?? "";
    const prevWillChange = discSvg?.style.willChange ?? "";

    try {
      if (document.fonts?.ready) {
        await document.fonts.ready.catch(() => undefined);
      }

      if (discSvg) {
        discSvg.style.animation = "none";
        discSvg.style.transform = "none";
        discSvg.style.willChange = "auto";
        await waitNextFrame();
      }

      const exportOptions = {
        pixelRatio: 2,
        backgroundColor: POSTER_BG_COLOR,
        cacheBust: true,
      };

      let dataUrl: string;
      try {
        dataUrl = await toPng(posterNode, exportOptions);
      } catch {
        // 兼容兜底：若存在跨域外部字体样式表导致 CSSRules 读取异常，跳过字体内嵌重试
        dataUrl = await toPng(posterNode, {
          ...exportOptions,
          skipFonts: true,
        });
      }

      if (!dataUrl || !dataUrl.startsWith("data:image/png")) {
        throw new Error("Invalid PNG data URL");
      }

      const link = document.createElement("a");
      link.download = buildPosterFilename(record.title);
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      if (isMountedRef.current) {
        setExportStatus("saved");
        scheduleStatusReset(2400);
      }
    } catch {
      if (isMountedRef.current) {
        setExportStatus("error");
        scheduleStatusReset(4200);
      }
    } finally {
      if (discSvg) {
        discSvg.style.animation = prevAnimation;
        discSvg.style.transform = prevTransform;
        discSvg.style.willChange = prevWillChange;
      }
    }
  };

  const [paletteDark, paletteAccent] = record.palette;
  const isExporting = exportStatus === "exporting";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="vinyl-card-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="vinyl-backdrop-enter fixed inset-0 z-40 flex items-center justify-center px-4 py-6 sm:px-6"
      style={{
        backgroundColor: "rgba(12, 11, 10, 0.84)",
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="vinyl-modal-enter flex w-full max-w-[420px] flex-col items-center outline-none"
      >
        {/* 容器 1：可独立导出的黑胶海报内容区（严禁使用 backdrop-filter，全部采用标准 CSS 渐变与内联 SVG） */}
        <div
          id="vinyl-poster-card"
          ref={posterRef}
          className="relative w-full overflow-hidden rounded-2xl border px-7 pt-6 pb-6 sm:px-8 sm:pt-7 sm:pb-7"
          style={{
            borderColor: "#332D27",
            backgroundColor: POSTER_BG_COLOR,
            backgroundImage: `radial-gradient(circle at 50% 24%, ${paletteAccent}22 0%, rgba(24, 22, 20, 0) 62%), linear-gradient(168deg, #221E1B 0%, #171513 55%, #121110 100%)`,
            boxShadow:
              "0 28px 64px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(237, 230, 216, 0.06)",
          }}
        >
          {/* 顶部电台编号与日期 */}
          <div className="flex items-center justify-between font-mono text-[10px] tracking-[0.22em] text-[#8D8376] uppercase select-none">
            <span className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: paletteAccent }}
              />
              SIDE A · PRESSED
            </span>
            <span>{formattedDate}</span>
          </div>

          {/* 居中可旋转黑胶圆盘（点击可原地定格暂停/继续） */}
          <div className="my-6 flex flex-col items-center justify-center sm:my-7">
            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? "暂停播放黑胶唱片" : "继续播放黑胶唱片"}
              title={isPlaying ? "点击暂停旋转与伴奏" : "点击继续旋转与伴奏"}
              className="group relative flex h-56 w-56 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#D49A6A] sm:h-60 sm:w-60"
            >
              {/* 柔和唱盘底影 */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-1 rounded-full"
                style={{
                  boxShadow:
                    "0 18px 36px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(237, 230, 216, 0.06)",
                }}
              />

              {/* 旋转中的黑胶主体（纯内联 SVG，兼容高清导出） */}
              <svg
                ref={discSvgRef}
                viewBox="0 0 220 220"
                className="vinyl-disc-spin block h-full w-full"
                style={{
                  animationPlayState: isPlaying ? "running" : "paused",
                  transformOrigin: "center center",
                }}
              >
                <defs>
                  <radialGradient id={`${gradientId}-disc`} cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#1B1917" />
                    <stop offset="68%" stopColor="#121110" />
                    <stop offset="93%" stopColor="#181614" />
                    <stop offset="100%" stopColor="#0D0C0B" />
                  </radialGradient>

                  <linearGradient
                    id={`${gradientId}-label`}
                    x1="15%"
                    y1="10%"
                    x2="85%"
                    y2="90%"
                  >
                    <stop offset="0%" stopColor={paletteDark} />
                    <stop offset="100%" stopColor={paletteAccent} />
                  </linearGradient>

                  <radialGradient id={`${gradientId}-label-vignette`} cx="50%" cy="45%" r="55%">
                    <stop offset="0%" stopColor="#EDE6D8" stopOpacity="0.12" />
                    <stop offset="100%" stopColor="#141312" stopOpacity="0.22" />
                  </radialGradient>
                </defs>

                {/* 黑胶外盘底色 */}
                <circle
                  cx="110"
                  cy="110"
                  r="108"
                  fill={`url(#${gradientId}-disc)`}
                  stroke="#2B2723"
                  strokeWidth="1.2"
                />

                {/* 细腻音轨同心纹 */}
                {GROOVE_RADII.map((radius, idx) => (
                  <circle
                    key={radius}
                    cx="110"
                    cy="110"
                    r={radius}
                    fill="none"
                    stroke="#EDE6D8"
                    strokeOpacity={idx % 3 === 0 ? "0.085" : "0.042"}
                    strokeWidth={idx % 4 === 0 ? "0.75" : "0.5"}
                  />
                ))}

                {/* 内圈过渡暗槽 */}
                <circle
                  cx="110"
                  cy="110"
                  r="46"
                  fill="#100F0E"
                  stroke="#EDE6D8"
                  strokeOpacity="0.1"
                  strokeWidth="0.7"
                />

                {/* 中心复古双色渐变封贴（由 AI palette 渲染） */}
                <circle
                  cx="110"
                  cy="110"
                  r="41"
                  fill={`url(#${gradientId}-label)`}
                />
                <circle
                  cx="110"
                  cy="110"
                  r="41"
                  fill={`url(#${gradientId}-label-vignette)`}
                />

                {/* 封贴装饰细环与旋转视觉标记点 */}
                <circle
                  cx="110"
                  cy="110"
                  r="36.5"
                  fill="none"
                  stroke="#EDE6D8"
                  strokeOpacity="0.26"
                  strokeWidth="0.7"
                />
                <circle
                  cx="110"
                  cy="110"
                  r="13"
                  fill="none"
                  stroke="#EDE6D8"
                  strokeOpacity="0.24"
                  strokeWidth="0.6"
                />

                {/* 封贴微文字与方向刻度（让旋转与原地定格肉眼清晰可辨） */}
                <text
                  x="110"
                  y="85.5"
                  textAnchor="middle"
                  fill="#EDE6D8"
                  fillOpacity="0.82"
                  fontSize="5.2"
                  letterSpacing="1.8"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  STEREO 33⅓
                </text>
                <text
                  x="110"
                  y="138.5"
                  textAnchor="middle"
                  fill="#EDE6D8"
                  fillOpacity="0.72"
                  fontSize="4.8"
                  letterSpacing="1.4"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  SIDE A
                </text>
                <circle cx="110" cy="76.5" r="1.2" fill="#EDE6D8" fillOpacity="0.65" />

                {/* 唱盘中心轴孔 */}
                <circle
                  cx="110"
                  cy="110"
                  r="4.5"
                  fill="#141312"
                  stroke="#EDE6D8"
                  strokeOpacity="0.32"
                  strokeWidth="0.9"
                />
              </svg>

              {/* 静止的斜向唱盘反光高光层（不随圆盘旋转，增强真实黑胶质感，无 backdrop-filter） */}
              <svg
                viewBox="0 0 220 220"
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full"
              >
                <defs>
                  <linearGradient
                    id={`${gradientId}-sheen`}
                    x1="12%"
                    y1="8%"
                    x2="88%"
                    y2="92%"
                  >
                    <stop offset="0%" stopColor="#EDE6D8" stopOpacity="0.11" />
                    <stop offset="32%" stopColor="#EDE6D8" stopOpacity="0.02" />
                    <stop offset="52%" stopColor="#EDE6D8" stopOpacity="0" />
                    <stop offset="76%" stopColor="#EDE6D8" stopOpacity="0.03" />
                    <stop offset="100%" stopColor="#EDE6D8" stopOpacity="0.09" />
                  </linearGradient>
                </defs>
                <circle
                  cx="110"
                  cy="110"
                  r="107"
                  fill={`url(#${gradientId}-sheen)`}
                />
              </svg>
            </button>
          </div>

          {/* 唱片名与电台 DJ 寄语 */}
          <div className="text-center">
            <h2
              id="vinyl-card-title"
              className="font-serif text-2xl font-normal tracking-[0.08em] text-[#EDE6D8]"
            >
              {record.title}
            </h2>

            <p className="mt-3.5 font-serif text-sm leading-[1.9] tracking-wide text-[#B7AEA0]">
              {record.dj_note}
            </p>
          </div>

          {/* 海报底部极简音频参数与品牌角标 */}
          <div
            className="mt-6 flex items-center justify-between border-t pt-4 font-mono text-[10px] tracking-[0.16em] text-[#7D7367] uppercase select-none"
            style={{ borderColor: "#2C2722" }}
          >
            <span>
              {record.mood_audio.bpm} BPM · {SCALE_LABELS[record.mood_audio.scale]} ·{" "}
              {TEXTURE_LABELS[record.mood_audio.texture]}
            </span>
            <span className="text-[#968B7D]">VINYL TYPEWRITER</span>
          </div>
        </div>

        {/* 容器 2：独立于海报之外的底部操作按钮栏（导出 PNG 时不会截入按钮） */}
        <div className="mt-4 flex w-full items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={handleTogglePlay}
            className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full border border-[#352F29] bg-[#1E1B18] px-4 py-2.5 text-xs tracking-[0.14em] text-[#EDE6D8] transition-colors duration-200 hover:border-[#D49A6A]/60 hover:bg-[#26221E]"
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5 text-[#D49A6A]" />
                <span>暂停</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 text-[#D49A6A]" />
                <span>播放</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleExportPoster}
            disabled={isExporting}
            aria-busy={isExporting}
            className="flex flex-[1.25] cursor-pointer items-center justify-center gap-2 rounded-full border border-[#D49A6A]/45 bg-[#24201C] px-4 py-2.5 text-xs tracking-[0.14em] text-[#EDE6D8] transition-colors duration-200 hover:border-[#D49A6A] hover:bg-[#2C2620] disabled:cursor-wait disabled:opacity-75"
          >
            {exportStatus === "exporting" ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D49A6A]" />
                <span>生成海报中...</span>
              </>
            ) : exportStatus === "saved" ? (
              <>
                <Check className="h-3.5 w-3.5 text-[#D49A6A]" />
                <span>已保存</span>
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5 text-[#D49A6A]" />
                <span>保存黑胶海报</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[#352F29] bg-[#1B1917] px-3.5 py-2.5 text-xs tracking-[0.12em] text-[#A89E8E] transition-colors duration-200 hover:border-[#524940] hover:text-[#EDE6D8]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>再写一首</span>
          </button>
        </div>

        {/* 轻提示区域（不打断播放与关闭体验） */}
        <div className="mt-2.5 h-4 text-center font-mono text-[11px] tracking-wider text-[#8C8174]">
          {exportStatus === "error" ? (
            <span className="text-[#C7856B]">
              海报生成暂时失败，请稍后重试或直接截图保存
            </span>
          ) : exportStatus === "saved" ? (
            <span className="text-[#D49A6A]">高清黑胶海报已保存到本地</span>
          ) : (
            <span className="opacity-65">点击唱片可暂停 · 按 Esc 返回打字机</span>
          )}
        </div>
      </div>
    </div>
  );
}
