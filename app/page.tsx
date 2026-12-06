"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Disc3, Music, PenLine, Sparkles, Volume2, VolumeX, Waves } from "lucide-react";
import {
  audioEngine,
  PENTATONIC_NOTE_NAMES,
  type KeySoundResult,
  type ThemeId,
} from "@/lib/audioEngine";
import {
  VinylGlowCanvas,
  type VinylGlowCanvasHandle,
} from "@/components/VinylGlowCanvas";
import { AnalogOscilloscope } from "@/components/AnalogOscilloscope";
import { PianoRoom } from "@/components/PianoRoom";
import { VinylCardModal } from "@/components/VinylCardModal";
import type { VinylRecord } from "@/lib/vinylTypes";

type AppMode = "write" | "piano";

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

const DEFAULT_PLACEHOLDER = "写下此刻的想法，每个按键都是一粒音符...";

const INSPIRATION_PROMPTS = [
  "今晚有什么事，让你忽然安静了下来？",
  "如果此刻可以给过去的自己寄一张唱片，你想写哪一句？",
  "今天最轻盈的一个瞬间，发生在几点？",
  "有哪些没说出口的话，适合留给今晚的夜色？",
  "此时此刻，窗外的声音听起来像什么心情？",
  "最近一次觉得「这样就很好」是什么时候？",
  "如果把这一天剪成一段三十秒的胶片，你会留下哪一帧？",
  "有没有一首歌，让你突然想起某年的夜晚？",
  "今天最想对自己说的一句宽慰是什么？",
  "此刻心里最想轻轻放下的一件小事是什么？",
  "如果明天醒来有一小时只属于你，你想用来做什么？",
  "写下今晚脑海里反复响起的一个词，然后顺着它往下写。",
] as const;

const MAX_CHARS = 300;
const MIN_CHARS = 5;
const PAUSE_THRESHOLD_MS = 2000;

export default function HomePage() {
  const [mode, setMode] = useState<AppMode>("write");
  const [text, setText] = useState("");
  const [activeTheme, setActiveTheme] = useState<ThemeId>("vinyl");
  const [isMuted, setIsMuted] = useState(false);
  const [ambientEnabled, setAmbientEnabled] = useState(true);
  const [isPressing, setIsPressing] = useState(false);
  const [pressError, setPressError] = useState<string | null>(null);
  const [pressedRecord, setPressedRecord] = useState<VinylRecord | null>(null);
  const [pressedSeedText, setPressedSeedText] = useState<string>("");
  const [promptIndex, setPromptIndex] = useState<number>(-1);
  const [scopeActivity, setScopeActivity] = useState<number>(0);
  const [notePulses, setNotePulses] = useState<number[]>(() =>
    Array.from({ length: PENTATONIC_NOTE_NAMES.length }, () => 0)
  );
  const [lastVoiceLabel, setLastVoiceLabel] = useState<string>("READY");
  const [voiceActive, setVoiceActive] = useState<boolean>(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const canvasRef = useRef<VinylGlowCanvasHandle>(null);
  const voiceTimerRef = useRef<number | null>(null);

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
      setScopeActivity((prev) => prev + 1);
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
      if (voiceTimerRef.current !== null) {
        window.clearTimeout(voiceTimerRef.current);
      }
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

      const rawRecord = data as VinylRecord;
      // 确保压片播放与卡片展示的音频质感严格呼应当前所选模式
      const alignedRecord: VinylRecord = {
        ...rawRecord,
        mood_audio: {
          ...rawRecord.mood_audio,
          texture: activeTheme,
        },
      };

      // 压片成功后移出底层输入框焦点，防止弹窗打开期间误触发打字音效
      textareaRef.current?.blur();
      setPressedSeedText(`${alignedRecord.title}::${text.trim()}`);
      setPressedRecord(alignedRecord);
    } catch {
      setPressError("网络连接不太稳定，请稍后再试一次。");
    } finally {
      setIsPressing(false);
    }
  }, [activeTheme, canPress, computeTypingMetrics, isPressing, text]);

  const handleCloseVinylModal = useCallback(() => {
    audioEngine.stopMoodLoop(0.45, true);
    setPressedRecord(null);
    setPressedSeedText("");
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 黑胶弹窗打开期间禁止底层输入框继续触发打字音效与光晕
    if (pressedRecord !== null) {
      return;
    }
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
      setScopeActivity((prev) => prev + 1);
      setLastVoiceLabel(soundResult.label);
      setVoiceActive(true);
      if (voiceTimerRef.current !== null) {
        window.clearTimeout(voiceTimerRef.current);
      }
      voiceTimerRef.current = window.setTimeout(() => {
        setVoiceActive(false);
        voiceTimerRef.current = null;
      }, 720);

      if (typeof soundResult.noteIndex === "number") {
        const hitIndex = soundResult.noteIndex;
        setNotePulses((prev) => {
          const next = [...prev];
          next[hitIndex] = (next[hitIndex] ?? 0) + 1;
          return next;
        });
      }
    }
  };

  const handleCyclePrompt = () => {
    setPromptIndex((prev) => (prev + 1) % INSPIRATION_PROMPTS.length);
    textareaRef.current?.focus();
  };

  const handleSelectTheme = (themeId: ThemeId) => {
    audioEngine.unlock();
    setActiveTheme(themeId);
    setScopeActivity((prev) => prev + 1);
  };

  const handleToggleAmbient = () => {
    audioEngine.unlock();
    setAmbientEnabled((prev) => !prev);
    setScopeActivity((prev) => prev + 1);
  };

  const handleToggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      audioEngine.setMuted(next);
      return next;
    });
    setScopeActivity((prev) => prev + 1);
  };

  const handleSwitchMode = (nextMode: AppMode) => {
    if (nextMode === mode) return;
    audioEngine.unlock();
    setMode(nextMode);
    setScopeActivity((prev) => prev + 1);
    if (nextMode === "write") {
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    } else {
      textareaRef.current?.blur();
    }
  };

  const handlePianoVisual = useCallback((soundResult: KeySoundResult) => {
    canvasRef.current?.triggerRing(soundResult);
    setScopeActivity((prev) => prev + 1);
  }, []);

  const currentThemeMeta =
    THEMES.find((t) => t.id === activeTheme) ?? THEMES[0];
  const isAmbientActive = ambientEnabled && !isMuted;

  const isPianoMode = mode === "piano";

  return (
    <div
      data-theme={activeTheme}
      className={
        isPianoMode
          ? "relative h-screen w-screen overflow-hidden bg-[#050814] text-[#EDF2FF]"
          : "vinyl-backdrop relative flex min-h-screen w-full flex-col justify-between overflow-hidden text-[var(--text-primary)]"
      }
    >
      {/* 写字模式专属：全屏高清复古暖光 Canvas 背景层与极淡胶片颗粒层 */}
      {!isPianoMode && (
        <>
          <VinylGlowCanvas ref={canvasRef} theme={activeTheme} />
          <div
            aria-hidden="true"
            className="film-grain pointer-events-none fixed inset-0 z-10"
          />
        </>
      )}

      {/* 顶部极简导航栏（琴房模式下化作无框透明边缘悬浮层，并自动隐藏黑胶三主题胶囊） */}
      <header
        className={
          isPianoMode
            ? "pointer-events-none fixed top-0 right-0 left-0 z-30 flex w-full items-center justify-between gap-3 px-6 py-4 sm:px-10 sm:py-5"
            : "relative z-20 flex w-full flex-wrap items-center justify-between gap-3 px-6 py-5 sm:px-10 sm:py-6"
        }
      >
        <div className="pointer-events-auto flex items-center gap-3 sm:gap-4">
          <div className="flex items-center gap-2.5 select-none">
            <span
              className={`h-2 w-2 rounded-full transition-colors duration-300 ${
                isPianoMode
                  ? "bg-[#F6D68B] shadow-[0_0_10px_rgba(246,214,139,0.75)]"
                  : "bg-[var(--accent-primary)] opacity-85"
              }`}
            />
            <span
              className={`font-mono text-xs tracking-[0.24em] uppercase ${
                isPianoMode
                  ? "text-[#E6EEFF]/80"
                  : "text-[var(--text-primary)]/85"
              }`}
            >
              Vinyl Typewriter
            </span>
          </div>

          {/* 克制的「写字 / 琴房」双模式切换入口 */}
          <div
            role="tablist"
            aria-label="模式切换"
            className={
              isPianoMode
                ? "flex items-center gap-1 rounded-full bg-white/[0.04] p-0.5 backdrop-blur-xs transition-colors duration-300"
                : "flex items-center gap-0.5 rounded-full border border-[var(--border-copper)] bg-[var(--bg-elevated)]/80 p-0.5 transition-colors duration-300"
            }
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "write"}
              onClick={() => handleSwitchMode("write")}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs tracking-wider transition-colors duration-200 ${
                mode === "write"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                  : isPianoMode
                    ? "text-[#A7B9DC]/75 hover:text-[#F4F7FF]"
                    : "text-[var(--text-secondary)]/85 hover:text-[var(--text-primary)]/90"
              }`}
            >
              <PenLine className="h-3 w-3" />
              <span>写字</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "piano"}
              onClick={() => handleSwitchMode("piano")}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs tracking-wider transition-colors duration-200 ${
                mode === "piano"
                  ? "bg-white/[0.1] text-[#F6D68B]"
                  : "text-[var(--text-secondary)]/85 hover:text-[var(--text-primary)]/90"
              }`}
            >
              <Music className="h-3 w-3" />
              <span>琴房</span>
            </button>
          </div>
        </div>

        {/* 3 套复古音色与色调主题切换（仅在「写字」模式显示） */}
        {!isPianoMode && (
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
        )}

        {/* 环境底噪开关 + 主音量静音开关 */}
        <div className="pointer-events-auto flex items-center gap-2">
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
            className={`relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-colors duration-200 ${
              isPianoMode
                ? isAmbientActive
                  ? "bg-white/[0.06] text-[#F6D68B] hover:bg-white/[0.1]"
                  : "bg-transparent text-[#8DA2C8]/65 hover:bg-white/[0.06] hover:text-[#E6EEFF]"
                : isAmbientActive
                  ? "border border-[var(--accent-primary)]/40 bg-[var(--bg-elevated)]/85 text-[var(--accent-primary)]"
                  : "border border-[var(--border-copper)] bg-[var(--bg-elevated)]/80 text-[var(--text-muted)] hover:border-[var(--accent-primary)]/35 hover:text-[var(--text-secondary)]"
            }`}
          >
            <Waves className="h-4 w-4" />
            {isAmbientActive && (
              <span
                aria-hidden="true"
                className={`absolute right-1.5 bottom-1.5 h-1.5 w-1.5 rounded-full ${
                  isPianoMode
                    ? "bg-[#F6D68B]/90"
                    : "bg-[var(--accent-primary)]/90"
                }`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={isMuted ? "取消静音" : "静音"}
            title={isMuted ? "点击开启声音" : "点击静音（含环境底噪）"}
            className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-colors duration-200 ${
              isPianoMode
                ? "bg-white/[0.05] text-[#D7E4FF]/85 hover:bg-white/[0.1] hover:text-white"
                : "border border-[var(--border-copper)] bg-[var(--bg-elevated)]/80 text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/45 hover:text-[var(--text-primary)]"
            }`}
          >
            {isMuted ? (
              <VolumeX
                className={`h-4 w-4 ${
                  isPianoMode
                    ? "text-[#E08A7B]"
                    : "text-[var(--accent-terracotta)]"
                }`}
              />
            ) : (
              <Volume2
                className={`h-4 w-4 ${
                  isPianoMode
                    ? "text-[#F6D68B]"
                    : "text-[var(--accent-primary)]"
                }`}
              />
            )}
          </button>
        </div>
      </header>

      {/* 中央主交互区：写字模式 vs 全屏银河星轨琴房模式 */}
      {isPianoMode ? (
        <PianoRoom onNoteVisual={handlePianoVisual} />
      ) : (
        <>
          <main className="relative z-20 flex flex-1 flex-col items-center justify-center px-6 py-4 sm:px-10">
            <div className="flex w-full max-w-2xl flex-col items-center">
              <textarea
                ref={textareaRef}
                value={text}
                onChange={handleTextChange}
                onKeyDown={handleKeyDown}
                onCompositionStart={handleCompositionStart}
                onCompositionEnd={handleCompositionEnd}
                rows={5}
                spellCheck={false}
                placeholder={
                  promptIndex >= 0
                    ? INSPIRATION_PROMPTS[promptIndex]
                    : DEFAULT_PLACEHOLDER
                }
                aria-label="心情输入区"
                className="typewriter-textarea w-full resize-none bg-transparent text-center font-serif text-xl leading-loose tracking-wide text-[var(--text-primary)] caret-[var(--accent-primary)] outline-none placeholder:text-[var(--text-muted)]/85 sm:text-2xl sm:leading-[2.1]"
              />

              {/* 深夜灵感签：轻量轮换 placeholder，打破空白页冷启动 */}
              <button
                type="button"
                onClick={handleCyclePrompt}
                className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-copper)]/75 bg-[var(--bg-elevated)]/55 px-3 py-1 text-xs tracking-wider text-[var(--text-muted)] transition-colors duration-200 hover:border-[var(--accent-primary)]/40 hover:text-[var(--text-secondary)]"
              >
                <Sparkles className="h-3 w-3 text-[var(--accent-primary)]/75" />
                <span>换一句灵感</span>
              </button>
            </div>
          </main>

          {/* 底部硬件仪表区（模拟示波器）与写字压片操作区 */}
          <footer className="relative z-20 flex flex-col items-center gap-3 px-6 pb-8 sm:pb-10">
            <section
              aria-label="复古模拟示波器与音符仪表"
              className="mb-1 flex w-full max-w-lg flex-col gap-2 select-none"
            >
              <AnalogOscilloscope
                theme={activeTheme}
                isMuted={isMuted}
                activitySignal={scopeActivity}
              />

              {/* 10 格五声音阶微光键帽条 + 当前触发音名/打击乐读数 */}
              <div className="flex items-center gap-3 px-0.5">
                <div
                  aria-label="五声音阶触发指示条"
                  className="grid flex-1 grid-cols-10 gap-1.5"
                >
                  {PENTATONIC_NOTE_NAMES.map((noteName, index) => {
                    const pulse = notePulses[index] ?? 0;
                    return (
                      <div
                        key={noteName}
                        title={noteName}
                        className="relative h-2 overflow-hidden rounded-[3px] border border-[var(--border-copper)]/85 bg-[var(--bg-elevated)]/85 transition-colors duration-300"
                      >
                        {pulse > 0 && (
                          <span
                            key={pulse}
                            aria-hidden="true"
                            className="hardware-keycap-flash absolute inset-0 rounded-[2px] bg-[var(--accent-primary)]"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                <div
                  aria-live="polite"
                  className={`w-[4.5rem] shrink-0 text-right font-mono text-[11px] tracking-[0.14em] uppercase transition-colors duration-300 ${
                    voiceActive
                      ? "text-[var(--accent-primary)]"
                      : "text-[var(--text-muted)]/85"
                  }`}
                >
                  {lastVoiceLabel}
                </div>
              </div>
            </section>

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
          </footer>
        </>
      )}

      {/* 黑胶唱片卡片弹窗（居中升起旋转并自动播放 Lo-Fi 氛围循环） */}
      {pressedRecord && (
        <VinylCardModal
          record={pressedRecord}
          seedText={pressedSeedText}
          onClose={handleCloseVinylModal}
        />
      )}
    </div>
  );
}
