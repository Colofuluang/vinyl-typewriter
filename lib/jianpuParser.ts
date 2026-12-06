import {
  ALL_PIANO_KEYS,
  type PianoSong,
  type PianoSongNote,
} from "@/lib/pianoSongs";

export const JIANPU_MIN_NOTES = 4;
export const JIANPU_MAX_NOTES = 120;

const JIANPU_TO_MIDI: Readonly<Record<string, number>> = Object.fromEntries(
  ALL_PIANO_KEYS.map((k) => [k.jianpu, k.midi])
);

const MAX_NOTE_BEATS = 4;

/**
 * 统一全角符号与常见简谱替代符号，降低粘贴格式差异
 */
function normalizeJianpuInput(raw: string): string {
  return raw
    .trim()
    .replace(/[＋]/g, "+")
    .replace(/[’‘`´]/g, "'")
    .replace(/[。·•]/g, ".")
    .replace(/[－–—]/g, "-")
    .replace(/[｜]/g, "|")
    .replace(/[，、]/g, ",")
    .replace(/[；]/g, ";")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/[【]/g, "[")
    .replace(/[】]/g, "]");
}

/**
 * 判断用户输入是否为简谱表达式：
 * 仅允许 0~7、高音('/+)、低音(./-)、小节线与常见分隔符，且至少包含 1 个有效音符 1~7。
 */
export function isJianpuInput(raw: string): boolean {
  const normalized = normalizeJianpuInput(raw);
  if (!normalized) return false;
  if (!/[1-7]/.test(normalized)) return false;

  // 严格排除汉字、英文字母以及 8/9 等非简谱数字
  return /^[0-7\s'+.\-/|,;()[\]~_]+$/.test(normalized);
}

export type JianpuParseResult =
  | {
      ok: true;
      song: PianoSong;
      truncated: boolean;
      rawNoteCount: number;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * 纯前端零延迟简谱解析器：
 * - 支持中音 `1~7`（A~J）、高音 `1' / 1+ / '1 / +1`（Q~U）、低音 `1. / 1- / .1 / -1`（Z~M）
 * - 支持休止符 `0` 与独立延音线 `-`（平滑延长前一音符在示范试听中的停顿/时值）
 * - 限制 4~120 音符（超出 120 音自动截取前 120 音，保证跟弹体验流畅）
 */
export function parseJianpuToSong(raw: string): JianpuParseResult {
  const normalized = normalizeJianpuInput(raw);
  if (!isJianpuInput(normalized)) {
    return {
      ok: false,
      error: "未识别到标准简谱格式，请使用 1~7、高音 ' / +、低音 . / - 组合。",
    };
  }

  const notes: PianoSongNote[] = [];
  const chunks = normalized.split(/[\s/|,:;()[\]~_]+/).filter(Boolean);

  for (const chunk of chunks) {
    // 独立的 `-` 或 `--` 视作简谱延音线，延长前一个音符的时值
    if (/^-+$/.test(chunk)) {
      const prev = notes[notes.length - 1];
      if (prev) {
        prev.beats = Math.min(MAX_NOTE_BEATS, prev.beats + chunk.length);
      }
      continue;
    }

    // 在块内逐音符扫描，同时兼容 "1 1 5 5"、"1155665"、"1'2'3'"、"6. 1 3" 等写法
    const tokenRegex = /([+'.-])?([0-7])([+'.-])?/g;
    let match: RegExpExecArray | null;

    while ((match = tokenRegex.exec(chunk)) !== null) {
      const prefix = match[1] ?? "";
      const digit = match[2];
      const suffix = match[3] ?? "";

      // 休止符 0：不生成无效按键，转化为前一音符的呼吸停顿
      if (digit === "0") {
        const prev = notes[notes.length - 1];
        if (prev) {
          prev.beats = Math.min(MAX_NOTE_BEATS, prev.beats + 0.75);
        }
        continue;
      }

      const marker = suffix || prefix;
      let jianpuKey = digit;
      if (marker === "'" || marker === "+") {
        jianpuKey = `${digit}'`;
      } else if (marker === "." || marker === "-") {
        jianpuKey = `${digit}.`;
      }

      const midi = JIANPU_TO_MIDI[jianpuKey];
      if (typeof midi === "number") {
        notes.push({ midi, beats: 1 });
      }
    }
  }

  if (notes.length < JIANPU_MIN_NOTES) {
    return {
      ok: false,
      error: `简谱至少需要 ${JIANPU_MIN_NOTES} 个有效音符（当前仅识别到 ${notes.length} 个）。`,
    };
  }

  const rawNoteCount = notes.length;
  const truncated = rawNoteCount > JIANPU_MAX_NOTES;
  const finalNotes = truncated ? notes.slice(0, JIANPU_MAX_NOTES) : notes;

  return {
    ok: true,
    truncated,
    rawNoteCount,
    song: {
      id: `custom-jianpu-${Date.now()}`,
      title: "自由简谱",
      subtitle: truncated
        ? `纯前端解析 · 已截取前 ${JIANPU_MAX_NOTES} 音`
        : `纯前端解析 · 共 ${finalNotes.length} 音`,
      bpm: 88,
      notes: finalNotes,
    },
  };
}
