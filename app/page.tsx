"use client";

import { useEffect, useRef, useState } from "react";
import { Disc3, Volume2, VolumeX } from "lucide-react";
import { audioEngine } from "@/lib/audioEngine";

type ThemeId = "vinyl" | "rain" | "tape";

const THEMES: { id: ThemeId; label: string }[] = [
  { id: "vinyl", label: "深夜黑胶" },
  { id: "rain", label: "雨夜留声" },
  { id: "tape", label: "午后磁带" },
];

const MAX_CHARS = 300;
const MIN_CHARS = 5;

export default function HomePage() {
  const [text, setText] = useState("");
  const [activeTheme, setActiveTheme] = useState<ThemeId>("vinyl");
  const [isMuted, setIsMuted] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
    };
  }, []);

  useEffect(() => {
    audioEngine.setMuted(isMuted);
  }, [isMuted]);

  const charCount = text.length;
  const trimmedLength = text.trim().length;
  const canPress = trimmedLength >= MIN_CHARS && charCount <= MAX_CHARS;

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value.slice(0, MAX_CHARS);
    setText(nextValue);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    audioEngine.triggerKey({
      code: e.code,
      key: e.key,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      repeat: e.repeat,
    });
  };

  const handleToggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      audioEngine.setMuted(next);
      return next;
    });
  };

  return (
    <div className="vinyl-backdrop relative flex min-h-screen w-full flex-col justify-between overflow-hidden text-[#EDE6D8]">
      {/* 极淡胶片颗粒质感层 */}
      <div
        aria-hidden="true"
        className="film-grain pointer-events-none fixed inset-0 z-10"
      />

      {/* 顶部极简导航栏 */}
      <header className="relative z-20 flex w-full items-center justify-between px-6 py-5 sm:px-10 sm:py-6">
        <div className="flex items-center gap-2.5 select-none">
          <span className="h-2 w-2 rounded-full bg-[#D49A6A]/85" />
          <span className="font-mono text-xs tracking-[0.24em] text-[#EDE6D8]/85 uppercase">
            Vinyl Typewriter
          </span>
        </div>

        {/* 3 套复古音色与色调主题切换（Step 3 接入音色与画布联动） */}
        <nav
          aria-label="氛围主题切换"
          className="hidden items-center gap-1 rounded-full border border-[#2E2A26] bg-[#1C1A18]/80 p-1 sm:flex"
        >
          {THEMES.map((theme) => {
            const isActive = activeTheme === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => setActiveTheme(theme.id)}
                className={`cursor-pointer rounded-full px-3.5 py-1 text-xs tracking-wider transition-colors duration-200 ${
                  isActive
                    ? "bg-[#2A2622] text-[#EDE6D8] shadow-xs"
                    : "text-[#9A8F80] hover:text-[#EDE6D8]/85"
                }`}
              >
                {theme.label}
              </button>
            );
          })}
        </nav>

        {/* 音量开关 */}
        <button
          type="button"
          onClick={handleToggleMute}
          aria-label={isMuted ? "取消静音" : "静音"}
          title={isMuted ? "点击开启声音" : "点击静音"}
          className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[#2E2A26] bg-[#1C1A18]/80 text-[#A89E8E] transition-colors duration-200 hover:border-[#D49A6A]/45 hover:text-[#EDE6D8]"
        >
          {isMuted ? (
            <VolumeX className="h-4 w-4 text-[#B86B52]" />
          ) : (
            <Volume2 className="h-4 w-4 text-[#D49A6A]" />
          )}
        </button>
      </header>

      {/* 中央透明极简文本输入画布 */}
      <main className="relative z-20 flex flex-1 flex-col items-center justify-center px-6 sm:px-10">
        <div className="w-full max-w-2xl">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={handleTextChange}
            onKeyDown={handleKeyDown}
            rows={6}
            spellCheck={false}
            placeholder="写下此刻的想法，每个按键都是一粒音符..."
            aria-label="心情输入区"
            className="typewriter-textarea w-full resize-none bg-transparent text-center font-serif text-xl leading-loose tracking-wide text-[#EDE6D8] caret-[#D49A6A] outline-none placeholder:text-[#766D61]/80 sm:text-2xl sm:leading-[2.1]"
          />
        </div>
      </main>

      {/* 底部压制黑胶操作区与字数提示 */}
      <footer className="relative z-20 flex flex-col items-center gap-3.5 px-6 pb-9 sm:pb-11">
        <button
          type="button"
          disabled={!canPress}
          className={`group flex items-center gap-2.5 rounded-full border px-6 py-2.5 text-sm tracking-[0.16em] transition-all duration-300 ${
            canPress
              ? "cursor-pointer border-[#D49A6A]/60 bg-[#231F1B] text-[#EDE6D8] hover:border-[#D49A6A] hover:bg-[#2B2520]"
              : "cursor-not-allowed border-[#2E2A26] bg-[#1A1816]/70 text-[#766D61]"
          }`}
        >
          <Disc3
            className={`h-4 w-4 transition-transform duration-500 ${
              canPress
                ? "text-[#D49A6A] group-hover:rotate-90"
                : "text-[#766D61]"
            }`}
          />
          <span>压制黑胶</span>
        </button>

        <p className="font-mono text-xs tracking-wider text-[#766D61] select-none">
          <span
            className={
              charCount >= MAX_CHARS
                ? "text-[#B86B52]"
                : charCount >= MIN_CHARS
                  ? "text-[#D49A6A]/90"
                  : "text-[#A89E8E]"
            }
          >
            {charCount}
          </span>
          <span> / {MAX_CHARS} 字 · 桌面键盘体验最佳</span>
        </p>
      </footer>
    </div>
  );
}
