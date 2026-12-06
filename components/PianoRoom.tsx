"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Loader2,
  Play,
  RotateCcw,
  Sparkles,
  Square,
} from "lucide-react";
import { audioEngine, type KeySoundResult } from "@/lib/audioEngine";
import { isJianpuInput, parseJianpuToSong } from "@/lib/jianpuParser";
import {
  PIANO_KEY_BY_CODE,
  PIANO_KEY_BY_LETTER,
  PIANO_KEY_BY_MIDI,
  PIANO_KEY_ROWS,
  PIANO_SONGS,
  type PianoKeyDef,
  type PianoSong,
} from "@/lib/pianoSongs";

interface PianoRoomProps {
  onNoteVisual?: (result: KeySoundResult) => void;
}

const PREVIEW_AHEAD = 7;
const AI_PROMPT_MIN_LENGTH = 2;
const AI_PROMPT_MAX_LENGTH = 120;

export function PianoRoom({ onNoteVisual }: PianoRoomProps) {
  const [customSong, setCustomSong] = useState<PianoSong | null>(null);
  const [selectedSongId, setSelectedSongId] = useState<string>(PIANO_SONGS[0].id);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isDemoPlaying, setIsDemoPlaying] = useState<boolean>(false);
  const [demoHighlightIndex, setDemoHighlightIndex] = useState<number | null>(null);
  const [pressedCode, setPressedCode] = useState<string | null>(null);
  const [lastPlayedLabel, setLastPlayedLabel] = useState<string>("READY");

  // 顶部自由简谱 / AI 定制琴谱输入框状态
  const [scoreInput, setScoreInput] = useState<string>("");
  const [isComposingScore, setIsComposingScore] = useState<boolean>(false);
  const [scoreFeedback, setScoreFeedback] = useState<{
    type: "info" | "error";
    text: string;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isImeComposingRef = useRef<boolean>(false);

  const allSongs: readonly PianoSong[] = customSong
    ? [customSong, ...PIANO_SONGS]
    : PIANO_SONGS;

  const song =
    allSongs.find((item) => item.id === selectedSongId) ?? PIANO_SONGS[0];
  const totalNotes = song.notes.length;
  const isCompleted = currentIndex >= totalNotes;

  const demoTimersRef = useRef<number[]>([]);
  const demoRunIdRef = useRef<number>(0);
  const pressTimerRef = useRef<number | null>(null);

  // 使用 ref 镜像最新状态，确保全局 keydown 回调始终读取最新值且无需频繁重绑
  const songRef = useRef(song);
  const currentIndexRef = useRef(currentIndex);
  const isDemoPlayingRef = useRef(isDemoPlaying);
  const onNoteVisualRef = useRef(onNoteVisual);

  useEffect(() => {
    songRef.current = song;
  }, [song]);

  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  useEffect(() => {
    isDemoPlayingRef.current = isDemoPlaying;
  }, [isDemoPlaying]);

  useEffect(() => {
    onNoteVisualRef.current = onNoteVisual;
  }, [onNoteVisual]);

  /**
   * 立即清理所有示范试听定时器，防止切歌、手动弹奏或切回写字模式后残留发声
   */
  const stopDemo = useCallback(() => {
    demoRunIdRef.current += 1;
    if (demoTimersRef.current.length > 0) {
      for (const timerId of demoTimersRef.current) {
        window.clearTimeout(timerId);
      }
      demoTimersRef.current = [];
    }
    isDemoPlayingRef.current = false;
    setIsDemoPlaying(false);
    setDemoHighlightIndex(null);
  }, []);

  const flashKeycap = useCallback((code: string) => {
    setPressedCode(code);
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
    }
    pressTimerRef.current = window.setTimeout(() => {
      setPressedCode(null);
      pressTimerRef.current = null;
    }, 170);
  }, []);

  /**
   * 手动触发单个琴键（物理按键或鼠标点击虚拟琴键共用）
   */
  const handleManualPlayKey = useCallback(
    (keyDef: PianoKeyDef) => {
      if (isDemoPlayingRef.current) {
        stopDemo();
      }

      const soundResult = audioEngine.playPianoNote(
        keyDef.midi,
        keyDef.normalizedX
      );
      onNoteVisualRef.current?.(soundResult);
      flashKeycap(keyDef.code);
      setLastPlayedLabel(`${keyDef.jianpu} · ${keyDef.noteName}`);

      const activeSong = songRef.current;
      const idx = currentIndexRef.current;
      if (idx < activeSong.notes.length) {
        const expectedMidi = activeSong.notes[idx].midi;
        if (keyDef.midi === expectedMidi) {
          const nextIdx = idx + 1;
          currentIndexRef.current = nextIdx;
          setCurrentIndex(nextIdx);
        }
      }
    },
    [flashKeycap, stopDemo]
  );

  // 监听物理键盘：优先读取 e.code 兼容中文输入法，严格过滤 e.repeat、组合键与输入框焦点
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

      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      let keyDef = PIANO_KEY_BY_CODE[e.code];
      if (!keyDef && e.key.length === 1 && /^[a-zA-Z]$/.test(e.key)) {
        keyDef = PIANO_KEY_BY_LETTER[e.key.toUpperCase()];
      }

      if (!keyDef) return;

      handleManualPlayKey(keyDef);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleManualPlayKey]);

  // 组件卸载（含切回「写字」模式）时彻底清理所有定时器
  useEffect(() => {
    return () => {
      stopDemo();
      if (pressTimerRef.current !== null) {
        window.clearTimeout(pressTimerRef.current);
        pressTimerRef.current = null;
      }
    };
  }, [stopDemo]);

  const loadGeneratedSong = useCallback(
    (nextSong: PianoSong, infoText: string) => {
      stopDemo();
      setCustomSong(nextSong);
      setSelectedSongId(nextSong.id);
      songRef.current = nextSong;
      currentIndexRef.current = 0;
      setCurrentIndex(0);
      setLastPlayedLabel("READY");
      setScoreFeedback({ type: "info", text: infoText });
      // 载入新谱后主动失焦，用户可立刻按物理键盘开始跟弹
      inputRef.current?.blur();
    },
    [stopDemo]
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
        ? `已解析自由简谱（原 ${parsed.rawNoteCount} 音，已截取前 ${parsed.song.notes.length} 音），直接按键即可跟弹。`
        : `已解析自由简谱（共 ${parsed.song.notes.length} 音），直接按键即可跟弹。`;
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

      if (!data?.song || !Array.isArray(data.song.notes) || data.song.notes.length === 0) {
        setScoreFeedback({
          type: "error",
          text: "未获取到有效乐谱，请稍后重试。",
        });
        return;
      }

      const infoText = data.isFallback
        ? `已为你载入兜底慢板《${data.song.title}》（${data.song.notes.length} 音），直接按键开始跟弹。`
        : `AI 已定制《${data.song.title}》（${data.song.notes.length} 音），直接按键开始跟弹。`;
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

  const handleSelectSong = (songId: string) => {
    stopDemo();
    setSelectedSongId(songId);
    currentIndexRef.current = 0;
    setCurrentIndex(0);
    setLastPlayedLabel("READY");
  };

  const handleRestart = () => {
    stopDemo();
    currentIndexRef.current = 0;
    setCurrentIndex(0);
    setLastPlayedLabel("READY");
  };

  const handleToggleDemo = () => {
    if (isDemoPlaying) {
      stopDemo();
      return;
    }

    stopDemo();
    audioEngine.unlock();

    const runId = demoRunIdRef.current;
    const beatMs = 60000 / song.bpm;
    const timers: number[] = [];

    isDemoPlayingRef.current = true;
    setIsDemoPlaying(true);

    let elapsedMs = 80;
    song.notes.forEach((note, index) => {
      const timerId = window.setTimeout(() => {
        if (demoRunIdRef.current !== runId) return;

        const keyDef = PIANO_KEY_BY_MIDI[note.midi];
        const soundResult = audioEngine.playPianoNote(
          note.midi,
          keyDef?.normalizedX
        );
        onNoteVisualRef.current?.(soundResult);
        setDemoHighlightIndex(index);
        if (keyDef) {
          flashKeycap(keyDef.code);
          setLastPlayedLabel(`${keyDef.jianpu} · ${keyDef.noteName}`);
        }
      }, elapsedMs);

      timers.push(timerId);
      elapsedMs += Math.max(160, Math.round(note.beats * beatMs));
    });

    const endTimerId = window.setTimeout(() => {
      if (demoRunIdRef.current !== runId) return;
      demoTimersRef.current = [];
      isDemoPlayingRef.current = false;
      setIsDemoPlaying(false);
      setDemoHighlightIndex(null);
    }, elapsedMs + 240);

    timers.push(endTimerId);
    demoTimersRef.current = timers;
  };

  // 当前高亮的目标音索引（示范试听时跟随试听进度，否则跟随跟弹进度）
  const activeCursor =
    isDemoPlaying && demoHighlightIndex !== null
      ? demoHighlightIndex
      : currentIndex;
  const targetNote =
    activeCursor < totalNotes ? song.notes[activeCursor] : null;
  const targetKeyDef = targetNote ? PIANO_KEY_BY_MIDI[targetNote.midi] : null;

  const progressRatio =
    totalNotes > 0
      ? Math.min(
          100,
          Math.round(
            ((isDemoPlaying && demoHighlightIndex !== null
              ? demoHighlightIndex + 1
              : currentIndex) /
              totalNotes) *
              100
          )
        )
      : 0;

  // 简谱序列窗口：左侧保留最多 2 个已弹音，中央高亮当前音，右侧预览 7 个后续音
  const windowStart = Math.max(0, Math.min(activeCursor - 2, totalNotes - 1));
  const windowEnd = Math.min(totalNotes, activeCursor + 1 + PREVIEW_AHEAD);
  const visibleNotes = song.notes.slice(windowStart, windowEnd);

  return (
    <div className="flex w-full max-w-3xl flex-col items-center gap-5">
      {/* 0. 顶部极简自由简谱 / AI 定制乐谱输入框 */}
      <div className="flex w-full max-w-2xl flex-col gap-1.5">
        <div className="flex w-full items-center gap-2 rounded-full border border-[var(--border-copper)] bg-[var(--bg-elevated)]/78 px-3.5 py-1.5 transition-colors duration-200 focus-within:border-[var(--accent-primary)]/65">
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

      {/* 1. 精选曲库（含当前定制谱）切换胶囊 */}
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
              onClick={() => handleSelectSong(item.id)}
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

      {/* 2. 上方简谱序列进度面板 */}
      <section
        aria-label="简谱跟弹进度"
        className="w-full rounded-2xl border border-[var(--border-copper)] bg-[var(--bg-elevated)]/72 px-5 py-4 transition-colors duration-300 sm:px-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2.5">
            <h2 className="font-serif text-base tracking-wide text-[var(--text-primary)] sm:text-lg">
              {song.title}
            </h2>
            <span className="text-xs tracking-wider text-[var(--text-muted)]">
              {song.subtitle}
            </span>
          </div>

          <div className="flex items-center gap-3 font-mono text-[11px] tracking-[0.14em] text-[var(--text-secondary)]">
            <span>{song.bpm} BPM</span>
            <span className="text-[var(--border-copper)]">·</span>
            <span className="text-[var(--accent-primary)]">
              {Math.min(currentIndex, totalNotes)} / {totalNotes}
            </span>
          </div>
        </div>

        {/* 极细进度条 */}
        <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-[var(--border-copper)]/70">
          <div
            className="h-full rounded-full bg-[var(--accent-primary)]/85 transition-all duration-300 ease-out"
            style={{ width: `${progressRatio}%` }}
          />
        </div>

        {/* 简谱音符流 / 弹完温和提示 */}
        <div className="mt-4 flex min-h-[4.25rem] items-center justify-center">
          {isCompleted && !isDemoPlaying ? (
            <div className="flex flex-col items-center gap-1.5 text-center">
              <div className="flex items-center gap-2 text-sm tracking-wider text-[var(--accent-primary)]">
                <CheckCircle2 className="h-4 w-4" />
                <span>《{song.title}》全曲弹奏完成</span>
              </div>
              <p className="text-xs tracking-wide text-[var(--text-secondary)]">
                余韵仍在，你可以继续自由弹奏，或点击「重弹」再来一遍。
              </p>
            </div>
          ) : (
            <div className="flex w-full items-center justify-center gap-1.5 overflow-hidden sm:gap-2">
              {visibleNotes.map((note, offset) => {
                const absoluteIdx = windowStart + offset;
                const keyDef = PIANO_KEY_BY_MIDI[note.midi];
                const isPast = absoluteIdx < activeCursor;
                const isCurrent = absoluteIdx === activeCursor;
                const distance = absoluteIdx - activeCursor;

                return (
                  <div
                    key={`${song.id}-${absoluteIdx}`}
                    className={`flex shrink-0 flex-col items-center justify-center rounded-xl border transition-all duration-200 ${
                      isCurrent
                        ? "h-16 w-12 border-[var(--accent-primary)]/80 bg-[var(--accent-primary)]/16 text-[var(--text-primary)] shadow-[0_0_16px_rgba(212,154,106,0.14)] sm:w-14"
                        : isPast
                          ? "h-12 w-9 border-[var(--border-copper)]/50 bg-[var(--bg-base)]/40 text-[var(--text-muted)] opacity-45 sm:w-10"
                          : "h-13 w-10 border-[var(--border-copper)]/80 bg-[var(--bg-surface)]/55 text-[var(--text-secondary)] sm:w-11"
                    }`}
                    style={
                      !isCurrent && !isPast && distance > 3
                        ? { opacity: Math.max(0.32, 1 - (distance - 2) * 0.14) }
                        : undefined
                    }
                  >
                    <span
                      className={`font-serif leading-none ${
                        isCurrent
                          ? "text-lg font-medium text-[var(--accent-primary)]"
                          : "text-sm"
                      }`}
                    >
                      {keyDef?.jianpu ?? "?"}
                    </span>
                    <span
                      className={`mt-1 font-mono text-[10px] tracking-wider ${
                        isCurrent
                          ? "text-[var(--text-primary)]/90"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      {keyDef?.letter ?? ""}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 示范试听 / 停止、重弹与实时音名读数 */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-copper)]/60 pt-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToggleDemo}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs tracking-wider transition-colors duration-200 ${
                isDemoPlaying
                  ? "border-[var(--accent-terracotta)]/70 bg-[var(--accent-terracotta)]/15 text-[var(--text-primary)]"
                  : "border-[var(--accent-primary)]/55 bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
              }`}
            >
              {isDemoPlaying ? (
                <>
                  <Square className="h-3 w-3 fill-current text-[var(--accent-terracotta)]" />
                  <span>停止试听</span>
                </>
              ) : (
                <>
                  <Play className="h-3 w-3 fill-current text-[var(--accent-primary)]" />
                  <span>示范试听</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleRestart}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-copper)] bg-[var(--bg-base)]/50 px-3 py-1.5 text-xs tracking-wider text-[var(--text-secondary)] transition-colors duration-200 hover:border-[var(--accent-primary)]/40 hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重弹</span>
            </button>
          </div>

          <div className="flex items-center gap-2 font-mono text-[11px] tracking-[0.14em] text-[var(--text-muted)] select-none">
            {targetKeyDef && !isCompleted && !isDemoPlaying ? (
              <span>
                下一键{" "}
                <strong className="font-medium text-[var(--accent-primary)]">
                  {targetKeyDef.letter}
                </strong>{" "}
                ({targetKeyDef.jianpu})
              </span>
            ) : (
              <span>{isDemoPlaying ? "DEMO PLAYING" : lastPlayedLabel}</span>
            )}
          </div>
        </div>
      </section>

      {/* 3. 下方三排复古键帽可视化琴键（同时标注物理字母 + 简谱数字） */}
      <section
        aria-label="复古键帽可视化琴键"
        className="flex w-full flex-col gap-2 select-none"
      >
        {PIANO_KEY_ROWS.map((row, rowIdx) => {
          const staggerClass =
            rowIdx === 0
              ? "sm:pl-0"
              : rowIdx === 1
                ? "sm:pl-5"
                : "sm:pl-10";

          return (
            <div
              key={row.id}
              className={`flex items-center justify-center gap-2 ${staggerClass}`}
            >
              <div className="hidden w-12 shrink-0 flex-col items-end pr-1 font-mono text-[10px] leading-tight tracking-wider text-[var(--text-muted)] sm:flex">
                <span>{row.label}</span>
                <span className="opacity-70">{row.rangeHint}</span>
              </div>

              <div className="grid flex-1 max-w-xl grid-cols-7 gap-1.5 sm:gap-2">
                {row.keys.map((keyDef) => {
                  const isTarget =
                    targetKeyDef !== null && targetKeyDef.code === keyDef.code;
                  const isPressed = pressedCode === keyDef.code;

                  return (
                    <button
                      key={keyDef.code}
                      type="button"
                      tabIndex={-1}
                      aria-label={`键位 ${keyDef.letter} 简谱 ${keyDef.jianpu} 音高 ${keyDef.noteName}`}
                      onPointerDown={(e) => {
                        if (e.button === 0) {
                          e.preventDefault();
                          handleManualPlayKey(keyDef);
                        }
                      }}
                      className={`relative flex h-14 cursor-pointer flex-col items-center justify-between rounded-xl border px-1.5 py-2 transition-all duration-150 sm:h-16 ${
                        isPressed
                          ? "translate-y-[1px] border-[var(--accent-primary)] bg-[var(--accent-primary)]/28 text-[var(--text-primary)] shadow-[inset_0_1px_10px_rgba(212,154,106,0.28)]"
                          : isTarget
                            ? "border-[var(--accent-primary)]/85 bg-[var(--accent-primary)]/16 text-[var(--text-primary)] shadow-[0_0_14px_rgba(212,154,106,0.16)]"
                            : "border-[var(--border-copper)] bg-[var(--bg-elevated)]/85 text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/40 hover:bg-[var(--bg-surface)]/80 hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {/* 复古琥珀提示灯 */}
                      <span
                        aria-hidden="true"
                        className={`absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full transition-all duration-200 ${
                          isTarget
                            ? "bg-[var(--accent-primary)] opacity-100 shadow-[0_0_6px_rgba(212,154,106,0.75)]"
                            : "bg-[var(--border-copper)] opacity-40"
                        }`}
                      />

                      <span
                        className={`font-mono text-[11px] leading-none tracking-wider ${
                          isTarget || isPressed
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        {keyDef.letter}
                      </span>

                      <span
                        className={`font-serif text-base leading-none sm:text-lg ${
                          isTarget || isPressed
                            ? "font-medium text-[var(--accent-primary)]"
                            : "text-[var(--text-primary)]/85"
                        }`}
                      >
                        {keyDef.jianpu}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
