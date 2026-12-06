"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Disc3, Volume2, VolumeX, Waves, X } from "lucide-react";
import { audioEngine, type ThemeId } from "@/lib/audioEngine";
import {
  VinylGlowCanvas,
  type VinylGlowCanvasHandle,
} from "@/components/VinylGlowCanvas";
import type { VinylRecord } from "@/lib/vinylTypes";

export interface TypingMetrics {
  charCount: number;
  wpm: number;
  backspaces: number;
  pauses: number;
}

interface RhythmTracker {
  firstInputAt: number | null;
  lastInputAt: number | null;
  backspaces: number;
  pauses: number;
}

const THEMES: { id: ThemeId; label: string; ambientHint: string }[] = [
  { id: "vinyl", label: "深夜黑胶", ambientHint: "黑胶底噪" },
  { id: "rain", label: "雨夜留声", ambientHint: "微雨底噪" },
  { id: "tape", label: "午后磁带", ambientHint: "磁带沙沙声" },
];

const MAX_CHARS = 300;
const MIN_CHARS = 5;
const PAUSE_THRESHOLD_MS = 2000;

export default function HomePage() {
  const [text, setText] = useState("");
  const [activeTheme, setActiveTheme] = useState<ThemeId>("vinyl");
  const [isMuted, setIsMuted] = useState(false);
  const [ambientEnabled, setAmbientEnabled] = useState(true);
  const [isPressing, setIsPressing] = useState(false);
  const [pressError, setPressError] = useState<string | null>(null);
  const [pressedRecord, setPressedRecord] = useState<VinylRecord | null>(null);
  const [isFallbackRecord, setIsFallbackRecord] = useState(false);
  const [remainingQuota, setRemainingQuota] = useState<number | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const canvasRef = useRef<VinylGlowCanvasHandle>(null);

  // 中文输入法（IME）组词状态，避免拼音选词回车误触提交
  const isComposingRef = useRef(false);

  // 静默打字节奏采集器（供 Step 4 压片接口读取）
  const rhythmRef = useRef<RhythmTracker>({
    firstInputAt: null,
    lastInputAt: null,
    backspaces: 0,
    pauses: 0,
  });

  // 缓存最新节奏快照，供 Step 4 压片时直接透传
  const latestMetricsRef = useRef<TypingMetrics>({
    charCount: 0,
    wpm: 0,
    backspaces: 0,
    pauses: 0,
  });

  useEffect(() => {
    textareaRef.current?.focus();

    const handleFirstInteraction = () => {
      audioEngine.unlock();
    };

    window.addEventListener("pointerdown", handleFirstInteraction, {
      once: true,
      passive: true,
    });
    window.addEventListener("keydown", handleFirstInteraction, {
      once: true,
      passive: true,
    });

    return () => {
      window.removeEventListener("pointerdown", handleFirstInteraction);
      window.removeEventListener("keydown", handleFirstInteraction);
      audioEngine.disposeAmbient();
    };
  }, []);

  useEffect(() => {
    audioEngine.setTheme(activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    audioEngine.setMuted(isMuted);
  }, [isMuted]);

  useEffect(() => {
    audioEngine.setAmbientEnabled(ambientEnabled);
  }, [ambientEnabled]);

  const computeTypingMetrics = useCallback((currentText: string): TypingMetrics => {
    const trimmedLen = currentText.trim().length;
    const tracker = rhythmRef.current;

    if (trimmedLen === 0 || tracker.firstInputAt === null) {
      return {
        charCount: 0,
        wpm: 0,
        backspaces: tracker.backspaces,
        pauses: tracker.pauses,
      };
    }

    const endAt = tracker.lastInputAt ?? Date.now();
    const elapsedMs = Math.max(endAt - tracker.firstInputAt, 2000);
    const wpm = Math.round(trimmedLen / (elapsedMs / 60000));

    return {
      charCount: trimmedLen,
      wpm,
      backspaces: tracker.backspaces,
      pauses: tracker.pauses,
    };
  }, []);

  const recordTypingActivity = useCallback((isBackspace: boolean) => {
    const now = Date.now();
    const tracker = rhythmRef.current;

    if (tracker.firstInputAt === null) {
      tracker.firstInputAt = now;
    } else if (
      tracker.lastInputAt !== null &&
      now - tracker.lastInputAt >= PAUSE_THRESHOLD_MS
    ) {
      tracker.pauses += 1;
    }

    if (isBackspace) {
      tracker.backspaces += 1;
    }

    tracker.lastInputAt = now;
  }, []);

  const charCount = text.length;
  const trimmedLength = text.trim().length;
  const canPress = trimmedLength >= MIN_CHARS && charCount <= MAX_CHARS;

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value.slice(0, MAX_CHARS);
    setText(nextValue);
    if (pressError) {
      setPressError(null);
    }

    // 清空内容时重置本轮节奏统计，重新开始下一首唱片的情绪采样
    if (nextValue.length === 0) {
      rhythmRef.current = {
        firstInputAt: null,
        lastInputAt: null,
        backspaces: 0,
        pauses: 0,
      };
    }

    latestMetricsRef.current = computeTypingMetrics(nextValue);
  };

  const handleCompositionStart = () => {
    isComposingRef.current = true;
  };

  const handleCompositionEnd = (
    e: React.CompositionEvent<HTMLTextAreaElement>
  ) => {
    isComposingRef.current = false;
    const nextValue = e.currentTarget.value.slice(0, MAX_CHARS);
    latestMetricsRef.current = computeTypingMetrics(nextValue);
  };

  const handlePressVinyl = useCallback(async () => {
    // IME 组词期间或正在压片中严禁重复触发提交
    if (isComposingRef.current || !canPress || isPressing) return;

    const metrics = computeTypingMetrics(text);
    latestMetricsRef.current = metrics;

    setIsPressing(true);
    setPressError(null);

    try {
      const response = await fetch("/api/press-vinyl", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text,
          theme: activeTheme,
          metrics,
        }),
      });

      const remainingHeader = response.headers.get("X-RateLimit-Remaining");
      if (remainingHeader !== null) {
        const parsedRemaining = Number.parseInt(remainingHeader, 10);
        if (Number.isFinite(parsedRemaining)) {
          setRemainingQuota(parsedRemaining);
        }
      }

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        const friendlyMsg =
          data && typeof data.error === "string"
            ? data.error
            : response.status === 429
              ? "今晚的压片额度已用完，明天再来收录新的频率吧。"
              : "压片信号暂时走神了，请稍后再试一次。";
        setPressError(friendlyMsg);
        return;
      }

      setPressedRecord(data as VinylRecord);
      setIsFallbackRecord(response.headers.get("X-Vinyl-Fallback") === "1");
    } catch {
      setPressError("网络连接不太稳定，请稍后再试一次。");
    } finally {
      setIsPressing(false);
    }
  }, [activeTheme, canPress, computeTypingMetrics, isPressing, text]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const isImeComposing =
      isComposingRef.current || Boolean(e.nativeEvent.isComposing);

    // Cmd/Ctrl + Enter 快捷压片：IME 组词期间禁止触发提交
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      if (isImeComposing) {
        return;
      }
      e.preventDefault();
      handlePressVinyl();
      return;
    }

    // 静默统计打字节奏（忽略组合快捷键和长按重复）
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat) {
      const isBackspace = e.code === "Backspace" || e.key === "Backspace";
      const isModifierOnly =
        e.key === "Shift" ||
        e.key === "Control" ||
        e.key === "Alt" ||
        e.key === "Meta" ||
        e.key === "CapsLock" ||
        e.key === "Tab" ||
        e.key === "Escape";

      if (!isModifierOnly) {
        recordTypingActivity(isBackspace);
      }
    }

    // 无论是否处于 IME 组词期或静音状态，都正常触发音效与 Canvas 暖光反馈
    const soundResult = audioEngine.triggerKey({
      code: e.code,
      key: e.key,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      repeat: e.repeat,
    });

    if (soundResult) {
      canvasRef.current?.triggerRing(soundResult);
    }
  };

  const handleSelectTheme = (themeId: ThemeId) => {
    audioEngine.unlock();
    setActiveTheme(themeId);
  };

  const handleToggleAmbient = () => {
    audioEngine.unlock();
    setAmbientEnabled((prev) => !prev);
  };

  const handleToggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      audioEngine.setMuted(next);
      return next;
    });
  };

  const currentThemeMeta =
    THEMES.find((t) => t.id === activeTheme) ?? THEMES[0];
  const isAmbientActive = ambientEnabled && !isMuted;

  return (
    <div
      data-theme={activeTheme}
      className="vinyl-backdrop relative flex min-h-screen w-full flex-col justify-between overflow-hidden text-[var(--text-primary)]"
    >
      {/* 全屏高清复古暖光 Canvas 背景层（pointer-events-none 不遮挡交互） */}
      <VinylGlowCanvas ref={canvasRef} theme={activeTheme} />

      {/* 极淡胶片颗粒质感层 */}
      <div
        aria-hidden="true"
        className="film-grain pointer-events-none fixed inset-0 z-10"
      />

      {/* 顶部极简导航栏 */}
      <header className="relative z-20 flex w-full items-center justify-between gap-3 px-6 py-5 sm:px-10 sm:py-6">
        <div className="flex items-center gap-2.5 select-none">
          <span className="h-2 w-2 rounded-full bg-[var(--accent-primary)] opacity-85 transition-colors duration-300" />
          <span className="font-mono text-xs tracking-[0.24em] text-[var(--text-primary)]/85 uppercase">
            Vinyl Typewriter
          </span>
        </div>

        {/* 3 套复古音色与色调主题切换 */}
        <nav
          aria-label="氛围主题切换"
          className="flex items-center gap-1 rounded-full border border-[var(--border-copper)] bg-[var(--bg-elevated)]/80 p-1 transition-colors duration-300"
        >
          {THEMES.map((theme) => {
            const isActive = activeTheme === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => handleSelectTheme(theme.id)}
                className={`cursor-pointer rounded-full px-2.5 py-1 text-xs tracking-wider transition-colors duration-200 sm:px-3.5 ${
                  isActive
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-secondary)]/85 hover:text-[var(--text-primary)]/90"
                }`}
              >
                {theme.label}
              </button>
            );
          })}
        </nav>

        {/* 环境底噪开关 + 主音量静音开关 */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleAmbient}
            aria-label={
              ambientEnabled
                ? `关闭${currentThemeMeta.ambientHint}`
                : `开启${currentThemeMeta.ambientHint}`
            }
            aria-pressed={ambientEnabled}
            title={
              isMuted
                ? "已静音（底噪同步静音）"
                : ambientEnabled
                  ? `${currentThemeMeta.ambientHint}：已开启（点击关闭）`
                  : `${currentThemeMeta.ambientHint}：已关闭（点击开启）`
            }
            className={`relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border transition-colors duration-200 ${
              isAmbientActive
                ? "border-[var(--accent-primary)]/40 bg-[var(--bg-elevated)]/85 text-[var(--accent-primary)]"
                : "border-[var(--border-copper)] bg-[var(--bg-elevated)]/80 text-[var(--text-muted)] hover:border-[var(--accent-primary)]/35 hover:text-[var(--text-secondary)]"
            }`}
          >
            <Waves className="h-4 w-4" />
            {isAmbientActive && (
              <span
                aria-hidden="true"
                className="absolute right-1.5 bottom-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]/90"
              />
            )}
          </button>

          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={isMuted ? "取消静音" : "静音"}
            title={isMuted ? "点击开启声音" : "点击静音（含环境底噪）"}
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-copper)] bg-[var(--bg-elevated)]/80 text-[var(--text-secondary)] transition-colors duration-200 hover:border-[var(--accent-primary)]/45 hover:text-[var(--text-primary)]"
          >
            {isMuted ? (
              <VolumeX className="h-4 w-4 text-[var(--accent-terracotta)]" />
            ) : (
              <Volume2 className="h-4 w-4 text-[var(--accent-primary)]" />
            )}
          </button>
        </div>
      </header>

      {/* 中央透明极简文本输入画布 */}
      <main className="relative z-20 flex flex-1 flex-col items-center justify-center px-6 sm:px-10">
        <div className="w-full max-w-2xl">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={handleTextChange}
            onKeyDown={handleKeyDown}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            rows={6}
            spellCheck={false}
            placeholder="写下此刻的想法，每个按键都是一粒音符..."
            aria-label="心情输入区"
            className="typewriter-textarea w-full resize-none bg-transparent text-center font-serif text-xl leading-loose tracking-wide text-[var(--text-primary)] caret-[var(--accent-primary)] outline-none placeholder:text-[var(--text-muted)]/85 sm:text-2xl sm:leading-[2.1]"
          />
        </div>
      </main>

      {/* 底部压制黑胶操作区、错误提示与极简联调预览 */}
      <footer className="relative z-20 flex flex-col items-center gap-3.5 px-6 pb-9 sm:pb-11">
        <button
          type="button"
          disabled={!canPress || isPressing}
          onClick={handlePressVinyl}
          className={`group flex items-center gap-2.5 rounded-full border px-6 py-2.5 text-sm tracking-[0.16em] transition-all duration-300 ${
            canPress && !isPressing
              ? "cursor-pointer border-[var(--accent-primary)]/60 bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
              : "cursor-not-allowed border-[var(--border-copper)] bg-[var(--bg-elevated)]/70 text-[var(--text-muted)]"
          }`}
        >
          <Disc3
            className={`h-4 w-4 transition-transform duration-500 ${
              isPressing
                ? "animate-spin text-[var(--accent-primary)]"
                : canPress
                  ? "text-[var(--accent-primary)] group-hover:rotate-90"
                  : "text-[var(--text-muted)]"
            }`}
          />
          <span>{isPressing ? "压制中..." : "压制黑胶"}</span>
        </button>

        <p className="font-mono text-xs tracking-wider text-[var(--text-muted)] select-none">
          <span
            className={
              charCount >= MAX_CHARS
                ? "text-[var(--accent-terracotta)]"
                : charCount >= MIN_CHARS
                  ? "text-[var(--accent-primary)]/90"
                  : "text-[var(--text-secondary)]"
            }
          >
            {charCount}
          </span>
          <span> / {MAX_CHARS} 字 · 桌面键盘体验最佳</span>
        </p>

        {pressError && (
          <p
            role="alert"
            className="max-w-md text-center text-xs tracking-wide text-[var(--accent-terracotta)]"
          >
            {pressError}
          </p>
        )}

        {/* Step 4 极简接口返回调试预览（完整黑胶旋转卡片与伴奏留到 Step 5） */}
        {pressedRecord && (
          <section
            aria-label="压片结果极简预览"
            className="mt-1 w-full max-w-xl rounded-xl border border-[var(--border-copper)] bg-[var(--bg-elevated)]/90 px-4 py-3 text-left"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="h-3.5 w-3.5 rounded-full border border-[var(--border-copper)]"
                  style={{
                    background: `linear-gradient(135deg, ${pressedRecord.palette[0]}, ${pressedRecord.palette[1]})`,
                  }}
                />
                <span className="font-serif text-sm tracking-wide text-[var(--text-primary)]">
                  {pressedRecord.title}
                </span>
                {isFallbackRecord && (
                  <span className="rounded border border-[var(--border-copper)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                    兜底唱片
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => setPressedRecord(null)}
                aria-label="收起预览"
                className="cursor-pointer text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {pressedRecord.dj_note}
            </p>

            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--text-muted)]">
              <span>BPM {pressedRecord.mood_audio.bpm}</span>
              <span>{pressedRecord.mood_audio.scale}</span>
              <span>{pressedRecord.mood_audio.texture}</span>
              <span>
                {pressedRecord.palette[0]} / {pressedRecord.palette[1]}
              </span>
              {remainingQuota !== null && (
                <span className="ml-auto">今日余量 {remainingQuota}</span>
              )}
            </div>
          </section>
        )}
      </footer>
    </div>
  );
}
