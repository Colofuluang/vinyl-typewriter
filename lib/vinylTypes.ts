import type { ThemeId } from "@/lib/audioEngine";

export type VinylScale = "major" | "minor";
export type VinylTexture = "vinyl" | "rain" | "tape";

export interface TypingMetricsPayload {
  charCount: number;
  wpm: number;
  backspaces: number;
  pauses: number;
}

export interface VinylMoodAudio {
  bpm: number;
  scale: VinylScale;
  texture: VinylTexture;
}

export interface VinylRecord {
  title: string;
  palette: [string, string];
  dj_note: string;
  mood_audio: VinylMoodAudio;
}

export const ALLOWED_THEMES: readonly ThemeId[] = ["vinyl", "rain", "tape"];
export const ALLOWED_SCALES: readonly VinylScale[] = ["major", "minor"];
export const ALLOWED_TEXTURES: readonly VinylTexture[] = [
  "vinyl",
  "rain",
  "tape",
];

export const TEXT_MIN_LENGTH = 5;
export const TEXT_MAX_LENGTH = 300;
export const TITLE_MAX_LENGTH = 12;
export const BPM_MIN = 65;
export const BPM_MAX = 90;

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

/**
 * 深夜电台兜底唱片（按主题微调复古低饱和色板与底噪质感）
 */
const FALLBACK_RECORDS: Record<ThemeId, VinylRecord> = {
  vinyl: {
    title: "深夜电台未命名信号",
    palette: ["#2A211C", "#C68B59"],
    dj_note:
      "今晚的电波有点轻轻摇晃，没关系，把还没理清的思绪先留在唱针里，慢一点也能听见回声。",
    mood_audio: {
      bpm: 72,
      scale: "minor",
      texture: "vinyl",
    },
  },
  rain: {
    title: "雨夜窗台的缓行频率",
    palette: ["#22292E", "#7B8E9B"],
    dj_note:
      "窗外的雨声替你接住了刚才的停顿，不必急着给心情找答案，让这张唱片陪你安静放空几分钟。",
    mood_audio: {
      bpm: 70,
      scale: "minor",
      texture: "rain",
    },
  },
  tape: {
    title: "午后磁带的温柔留白",
    palette: ["#30251E", "#C99A6B"],
    dj_note:
      "磁带轻轻转过这一段微温的空白，刚才敲下的每个字都有了去处，愿此刻的频率刚好接住你。",
    mood_audio: {
      bpm: 78,
      scale: "major",
      texture: "tape",
    },
  },
};

export function getFallbackVinylRecord(theme: ThemeId = "vinyl"): VinylRecord {
  const base = FALLBACK_RECORDS[theme] ?? FALLBACK_RECORDS.vinyl;
  return {
    title: base.title,
    palette: [base.palette[0], base.palette[1]],
    dj_note: base.dj_note,
    mood_audio: { ...base.mood_audio },
  };
}

/**
 * 校验十六进制颜色是否为合法的复古低饱和色值（排除纯黑 #000000 与高饱和霓虹色）
 */
export function isValidRetroHexColor(color: unknown): color is string {
  if (typeof color !== "string") return false;
  const trimmed = color.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return false;

  const upper = trimmed.toUpperCase();
  if (upper === "#000000" || upper === "#FFFFFF") return false;

  const r = parseInt(upper.slice(1, 3), 16) / 255;
  const g = parseInt(upper.slice(3, 5), 16) / 255;
  const b = parseInt(upper.slice(5, 7), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));

  // 排除过暗纯黑、过亮刺眼白，以及高饱和赛博霓虹色
  if (l < 0.06 || l > 0.88) return false;
  if (s > 0.72) return false;

  return true;
}

/**
 * 严格校验模型返回的 JSON 是否符合 VinylRecord 规格
 */
export function validateVinylRecord(raw: unknown): VinylRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;

  // 1. title：非空且 ≤ 12 字
  if (typeof obj.title !== "string") return null;
  const title = obj.title.trim().replace(/^[《「“"']|[》」”"']$/g, "").trim();
  if (title.length < 1 || title.length > TITLE_MAX_LENGTH) return null;

  // 2. palette：严格两个合法复古低饱和十六进制色值
  if (!Array.isArray(obj.palette) || obj.palette.length !== 2) return null;
  const [c1, c2] = obj.palette;
  if (!isValidRetroHexColor(c1) || !isValidRetroHexColor(c2)) return null;

  // 3. dj_note：非空合理长度文本
  if (typeof obj.dj_note !== "string") return null;
  const djNote = obj.dj_note.trim();
  if (djNote.length < 10 || djNote.length > 120) return null;

  // 4. mood_audio：bpm 在 65~90，scale / texture 在白名单内
  if (
    !obj.mood_audio ||
    typeof obj.mood_audio !== "object" ||
    Array.isArray(obj.mood_audio)
  ) {
    return null;
  }

  const audio = obj.mood_audio as Record<string, unknown>;
  if (typeof audio.bpm !== "number" || !Number.isFinite(audio.bpm)) {
    return null;
  }
  const bpm = Math.round(audio.bpm);
  if (bpm < BPM_MIN || bpm > BPM_MAX) return null;

  if (
    typeof audio.scale !== "string" ||
    !ALLOWED_SCALES.includes(audio.scale as VinylScale)
  ) {
    return null;
  }

  if (
    typeof audio.texture !== "string" ||
    !ALLOWED_TEXTURES.includes(audio.texture as VinylTexture)
  ) {
    return null;
  }

  return {
    title,
    palette: [c1.trim().toUpperCase(), c2.trim().toUpperCase()],
    dj_note: djNote,
    mood_audio: {
      bpm,
      scale: audio.scale as VinylScale,
      texture: audio.texture as VinylTexture,
    },
  };
}
