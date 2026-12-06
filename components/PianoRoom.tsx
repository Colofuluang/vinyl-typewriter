"use client";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  Activity,
  FileMusic,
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
import { parseMidiFile } from "@/lib/midiParser";
import {
  getNoteDisplayLabels,
  PIANO_SONGS,
  type PianoSong,
} from "@/lib/pianoSongs";
import type {
  NoteTriggerState,
  StageStatus,
  StarlightBurstEvent,
  StarlightNoteSpec,
} from "@/components/Starlight3DStage";

interface PianoRoomProps {
  onNoteVisual?: (result: KeySoundResult) => void;
}

const Starlight3DStage = dynamic(
  () => import("@/components/Starlight3DStage"),
  {
    ssr: false,
    loading: () => (
      <div
        aria-hidden="true"
        className="absolute inset-0 h-full w-full"
        style={{
          background:
            "radial-gradient(ellipse 85% 60% at 50% 24%, #101D38 0%, #091124 48%, #040712 100%)",
        }}
      />
    ),
  }
);

const AI_PROMPT_MIN_LENGTH = 2;
const AI_PROMPT_MAX_LENGTH = 120;

/** 节奏判定与治愈容错常量 */
const COUNTIN_BEATS = 4; // 4 拍柔和预备拍
const HIT_WINDOW_MS = 220; // ±220ms 宽松治愈命中窗口
const AUTO_PLAY_LAG_MS = 180; // 漏拍 +180ms 后 0.45 柔和代奏不断流
const AUTO_PLAY_GAIN_SCALE = 0.45;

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

export function PianoRoom({ onNoteVisual }: PianoRoomProps) {
  const [customSong, setCustomSong] = useState<PianoSong | null>(null);
  const [selectedSongId, setSelectedSongId] = useState<string>(
    PIANO_SONGS[0].id
  );
  const [status, setStatus] = useState<StageStatus>("idle");
  const [heartbeatEnabled, setHeartbeatEnabled] = useState<boolean>(true);
  const [playedCount, setPlayedCount] = useState<number>(0);
  const [countinDisplay, setCountinDisplay] = useState<number | null>(null);

  // 顶部极简无框自由简谱 / AI 定制琴谱输入
  const [scoreInput, setScoreInput] = useState<string>("");
  const [isComposingScore, setIsComposingScore] = useState<boolean>(false);
  const [scoreFeedback, setScoreFeedback] = useState<{
    type: "info" | "error";
    text: string;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const midiInputRef = useRef<HTMLInputElement | null>(null);
  const isImeComposingRef = useRef<boolean>(false);

  const allSongs: readonly PianoSong[] = customSong
    ? [customSong, ...PIANO_SONGS]
    : PIANO_SONGS;

  const song =
    allSongs.find((item) => item.id === selectedSongId) ?? PIANO_SONGS[0];
  const totalNotes = song.notes.length;

  /**
   * 预计算当前曲谱的节拍时间轴与音符元数据（透传给 3D 舞台生成星辰航线）
   */
  const schedule = useMemo(() => {
    const beatMs = 60000 / Math.max(40, song.bpm);
    const midis = song.notes.map((n) => n.midi);
    const rawMin = midis.length > 0 ? Math.min(...midis) : 60;
    const rawMax = midis.length > 0 ? Math.max(...midis) : 72;
    const span = Math.max(12, rawMax - rawMin);

    const notes: StarlightNoteSpec[] = [];
    let accBeats = 0;

    for (let i = 0; i < song.notes.length; i++) {
      const n = song.notes[i];
      const labels = getNoteDisplayLabels(n);
      const pitchNorm = Math.min(1, Math.max(0, (n.midi - rawMin) / span));
      const hasHarmony = Boolean(n.harmony && n.harmony.length > 0);

      notes.push({
        index: i,
        beatTime: accBeats,
        timeMs: accBeats * beatMs,
        midi: n.midi,
        harmony: n.harmony,
        hasHarmony,
        primaryLabel: labels.primary,
        secondaryLabel: labels.secondary,
        normalizedX: 0.16 + pitchNorm * 0.68,
      });

      accBeats += Math.max(0.25, n.beats);
    }

    return {
      beatMs,
      notes,
      totalBeats: accBeats,
    };
  }, [song]);

  // 全部高频时间轴与 3D 桥梁状态放在 ref 中，避免每帧触发 React 重渲染
  const statusRef = useRef<StageStatus>("idle");
  const scheduleRef = useRef(schedule);
  const heartbeatEnabledRef = useRef(heartbeatEnabled);
  const onNoteVisualRef = useRef(onNoteVisual);

  const songOriginMsRef = useRef<number>(0);
  const currentBeatRef = useRef<number>(-COUNTIN_BEATS);
  const pausedBeatRef = useRef<number>(-COUNTIN_BEATS);
  const lastPulseBeatRef = useRef<number | null>(null);
  const noteStatesRef = useRef<NoteTriggerState[]>([]);
  const nextPendingIndexRef = useRef<number>(0);
  const triggeredCountRef = useRef<number>(0);
  const burstQueueRef = useRef<StarlightBurstEvent[]>([]);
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
   * 奏响并标记指定音符（命中满音量 1.0；漏拍超 +180ms 柔声代奏 0.45）
   */
  const fireScheduledNote = useCallback(
    (note: StarlightNoteSpec, kind: "hit" | "auto") => {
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

      burstQueueRef.current.push({
        noteIndex: note.index,
        hasHarmony: note.hasHarmony,
        kind,
      });

      while (
        nextPendingIndexRef.current < noteStatesRef.current.length &&
        noteStatesRef.current[nextPendingIndexRef.current] !== "pending"
      ) {
        nextPendingIndexRef.current += 1;
      }
    },
    []
  );

  /**
   * 轻量节拍调度循环（只推进音乐时间轴与音频触发，3D 渲染由 Starlight3DStage 独立运行）
   */
  const startClockLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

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

        // 1. 预备拍（-4 -> 0）计数与轻柔节拍点
        if (activeStatus === "countin") {
          const floored = Math.floor(beat);
          if (floored < 0 && floored !== lastPulseBeatRef.current) {
            lastPulseBeatRef.current = floored;
            const countdown = Math.min(COUNTIN_BEATS, Math.max(1, -floored));
            setCountinDisplay(countdown);
            audioEngine.playOrbitPulse(floored === -COUNTIN_BEATS);
          }

          if (beat >= 0) {
            statusRef.current = "playing";
            setStatus("playing");
            setCountinDisplay(null);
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

        // 3. 示范试听：到点满音量自动奏响并绽放完整 3D 光照烟花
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
          beat >= totalBeats + 2.2
        ) {
          statusRef.current = "completed";
          setStatus("completed");
        }
      }

      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [fireScheduledNote]);

  const resetStage = useCallback((nextNoteCount?: number) => {
    const count = nextNoteCount ?? scheduleRef.current.notes.length;
    statusRef.current = "idle";
    setStatus("idle");
    currentBeatRef.current = -COUNTIN_BEATS;
    pausedBeatRef.current = -COUNTIN_BEATS;
    lastPulseBeatRef.current = null;
    noteStatesRef.current = Array.from({ length: count }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    burstQueueRef.current = [];
    setCountinDisplay(null);
    setPlayedCount(0);
  }, []);

  /**
   * 开始 3D 夜谷飞行演奏（带 4 拍轻柔预备拍 4 → 3 → 2 → 1）
   */
  const startPlayingWithCountIn = useCallback(() => {
    audioEngine.unlock();
    const { beatMs, notes } = scheduleRef.current;

    noteStatesRef.current = Array.from({ length: notes.length }, () => "pending");
    nextPendingIndexRef.current = 0;
    triggeredCountRef.current = 0;
    burstQueueRef.current = [];
    setPlayedCount(0);

    const now = performance.now();
    songOriginMsRef.current = now + COUNTIN_BEATS * beatMs;
    currentBeatRef.current = -COUNTIN_BEATS;
    lastPulseBeatRef.current = null;
    setCountinDisplay(COUNTIN_BEATS);

    statusRef.current = "countin";
    setStatus("countin");
  }, []);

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
    if (nextState === "playing") {
      setCountinDisplay(null);
    }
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
    burstQueueRef.current = [];
    setCountinDisplay(null);
    setPlayedCount(0);

    const now = performance.now();
    songOriginMsRef.current = now + 1.2 * beatMs;
    currentBeatRef.current = -1.2;
    lastPulseBeatRef.current = -2;

    statusRef.current = "demo";
    setStatus("demo");
  }, [resetStage]);

  /**
   * 核心踩拍处理（任意字母/数字/空格键 或 轻触 3D 画面共用）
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

    let bestNote: StarlightNoteSpec | null = null;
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
        setCountinDisplay(null);
      }
      fireScheduledNote(bestNote, "hit");
    } else {
      // 窗口外轻触：在探索光团位置绽放一缕克制星辉，不报错不扣分
      burstQueueRef.current.push({
        noteIndex: null,
        hasHarmony: false,
        kind: "tap",
      });
    }
  }, [fireScheduledNote, resumeStage, startPlayingWithCountIn]);

  // 启动节拍时钟并在组件卸载时彻底清理动画帧
  useEffect(() => {
    startClockLoop();
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [startClockLoop]);

  // 切歌时重置状态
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
      midiInputRef.current?.blur();
    },
    []
  );

  const handleMidiFileChange = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      // 每次选完立即清空 value，确保支持重复导入同一文件
      e.target.value = "";
      e.currentTarget.blur();
      inputRef.current?.blur();

      if (!file) return;

      const parsed = await parseMidiFile(file);
      if (!parsed.ok) {
        setScoreFeedback({ type: "error", text: parsed.error });
        return;
      }

      const infoText = parsed.truncated
        ? `已导入本地 MIDI · 《${parsed.song.title}》（原 ${parsed.rawGroupCount} 音，已截取前 ${parsed.song.notes.length} 音 · ${parsed.song.bpm} BPM），按任意键开启 3D 夜谷飞行。`
        : `已导入本地 MIDI · 《${parsed.song.title}》（共 ${parsed.song.notes.length} 音 · ${parsed.song.bpm} BPM），按任意键开启 3D 夜谷飞行。`;
      loadGeneratedSong(parsed.song, infoText);
    },
    [loadGeneratedSong]
  );

  const handleGenerateScore = useCallback(async () => {
    if (isComposingScore) return;

    const trimmed = scoreInput.trim();
    if (!trimmed) {
      setScoreFeedback({
        type: "error",
        text: "请输入歌名（AI 联网搜谱）或粘贴标准简谱。",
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
        ? `已解析自由简谱（原 ${parsed.rawNoteCount} 音，已截取前 ${parsed.song.notes.length} 音），按任意键开启 3D 夜谷飞行。`
        : `已解析自由简谱（共 ${parsed.song.notes.length} 音），按任意键开启 3D 夜谷飞行。`;
      loadGeneratedSong(parsed.song, infoText);
      return;
    }

    if (
      trimmed.length < AI_PROMPT_MIN_LENGTH ||
      trimmed.length > AI_PROMPT_MAX_LENGTH
    ) {
      setScoreFeedback({
        type: "error",
        text: `请用 ${AI_PROMPT_MIN_LENGTH}~${AI_PROMPT_MAX_LENGTH} 字输入歌名或想弹的风格，或粘贴标准简谱。`,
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
        source?: "web" | "ai" | "fallback";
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

      const resolvedSource =
        data.source ?? (data.isFallback ? "fallback" : "ai");
      const sourceLabel =
        resolvedSource === "web"
          ? "已联网搜谱"
          : resolvedSource === "ai"
            ? "AI 编曲"
            : "兜底慢板";
      const infoText = `${sourceLabel} · 《${data.song.title}》（${data.song.notes.length} 音），按任意键开始飞行。`;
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
    <div className="fixed inset-0 h-screen w-screen overflow-hidden bg-[#060B1A] select-none">
      {/* 1. 按需懒加载的 Three.js 真 3D 夜谷飞行舞台（ssr: false，零首屏体积负担） */}
      <Starlight3DStage
        notes={schedule.notes}
        totalBeats={schedule.totalBeats}
        countinBeats={COUNTIN_BEATS}
        statusRef={statusRef}
        currentBeatRef={currentBeatRef}
        noteStatesRef={noteStatesRef}
        nextPendingIndexRef={nextPendingIndexRef}
        burstQueueRef={burstQueueRef}
        onStageTap={handleStageTap}
      />

      {/* 极轻电影暗角叠层，增强 3D 峡谷边缘纵深与边缘悬浮文字可读性 */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-10"
        style={{
          background:
            "radial-gradient(ellipse 76% 68% at 50% 48%, rgba(4, 7, 16, 0) 46%, rgba(3, 5, 13, 0.56) 100%)",
        }}
      />

      {/* 2. 预备拍居中极简柔和倒数（4 → 3 → 2 → 1） */}
      {status === "countin" && countinDisplay !== null ? (
        <div
          aria-live="polite"
          className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center"
        >
          <span
            key={countinDisplay}
            className="font-serif text-5xl font-semibold tracking-wider text-[#FFF4D4]/90 drop-shadow-[0_0_24px_rgba(248,216,152,0.55)]"
          >
            {countinDisplay}
          </span>
        </div>
      ) : null}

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
              maxLength={600}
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
              placeholder="输入歌名（AI 联网搜谱）或粘贴简谱..."
              aria-label="输入歌名进行 AI 联网搜谱或粘贴简谱"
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
                  <span>检索中</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3 w-3" />
                  <span>生成</span>
                </>
              )}
            </button>

            <span
              aria-hidden="true"
              className="h-3 w-px shrink-0 bg-white/15"
            />

            <input
              ref={midiInputRef}
              type="file"
              accept=".mid,.midi"
              onChange={(e) => void handleMidiFileChange(e)}
              className="hidden"
              aria-label="选择本地 MIDI 乐谱文件"
            />
            <button
              type="button"
              disabled={isComposingScore}
              onClick={(e) => {
                e.currentTarget.blur();
                midiInputRef.current?.click();
              }}
              title="本地导入 .mid / .midi 乐谱（仅浏览器解析，不上传）"
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] tracking-wider text-[#B6C8E8]/80 transition-colors duration-200 hover:text-[#FFF1CC] disabled:cursor-not-allowed disabled:opacity-30"
            >
              <FileMusic className="h-3 w-3" />
              <span>导入 MIDI</span>
            </button>
          </div>

          {isComposingScore ? (
            <p
              role="status"
              className="text-center text-[11px] tracking-wide text-[#C4D5F2]/80"
            >
              正在联网检索并编排曲谱...
            </p>
          ) : scoreFeedback ? (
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
          <p className="text-xs tracking-[0.18em] text-[#C8D8F4]/75">
            按任意键 或 轻触画面 · 随光团穿谷飞行点亮 3D 星辰烟花
          </p>
        )}
        {status === "paused" && (
          <p className="text-xs tracking-[0.18em] text-[#F6D68B]/80">
            已暂停 · 按任意键继续穿谷飞行
          </p>
        )}
        {status === "completed" && (
          <p className="text-xs tracking-[0.18em] text-[#F6D68B]/85">
            夜谷飞行演奏完毕 · 按任意键再飞一遍
          </p>
        )}

        {/* 极细星光进度丝线 + 曲目 BPM 读数 */}
        <div className="flex w-full max-w-sm items-center gap-3">
          <span className="font-mono text-[10px] tracking-[0.16em] text-[#A2B6D8]/75">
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
