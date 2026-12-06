/**
 * 键盘琴房：三排白键映射（C3 ~ B5）与 6 首零版权 C 大调精选曲谱
 *
 * 物理键位排布（零门槛，兼容中文输入法 e.code）：
 * - 上排 Q W E R T Y U -> 高八度 C5 ~ B5（简谱 1' ~ 7'）
 * - 中排 A S D F G H J -> 中八度 C4 ~ B4（简谱 1 ~ 7）
 * - 下排 Z X C V B N M -> 低八度 C3 ~ B3（简谱 1. ~ 7.）
 */

export type PianoOctaveRow = "high" | "mid" | "low";

export interface PianoKeyDef {
  code: string;
  letter: string;
  midi: number;
  noteName: string;
  jianpu: string;
  octave: PianoOctaveRow;
  normalizedX: number;
}

export interface PianoKeyRowMeta {
  id: PianoOctaveRow;
  label: string;
  rangeHint: string;
  keys: readonly PianoKeyDef[];
}

export interface PianoSongNote {
  midi: number;
  /** 示范试听节拍时值（以四分音符 = 1 为基准） */
  beats: number;
}

export interface PianoSong {
  id: string;
  title: string;
  subtitle: string;
  bpm: number;
  notes: readonly PianoSongNote[];
}

const HIGH_ROW_KEYS: readonly PianoKeyDef[] = [
  { code: "KeyQ", letter: "Q", midi: 72, noteName: "C5", jianpu: "1'", octave: "high", normalizedX: 0.14 },
  { code: "KeyW", letter: "W", midi: 74, noteName: "D5", jianpu: "2'", octave: "high", normalizedX: 0.26 },
  { code: "KeyE", letter: "E", midi: 76, noteName: "E5", jianpu: "3'", octave: "high", normalizedX: 0.38 },
  { code: "KeyR", letter: "R", midi: 77, noteName: "F5", jianpu: "4'", octave: "high", normalizedX: 0.5 },
  { code: "KeyT", letter: "T", midi: 79, noteName: "G5", jianpu: "5'", octave: "high", normalizedX: 0.62 },
  { code: "KeyY", letter: "Y", midi: 81, noteName: "A5", jianpu: "6'", octave: "high", normalizedX: 0.74 },
  { code: "KeyU", letter: "U", midi: 83, noteName: "B5", jianpu: "7'", octave: "high", normalizedX: 0.86 },
];

const MID_ROW_KEYS: readonly PianoKeyDef[] = [
  { code: "KeyA", letter: "A", midi: 60, noteName: "C4", jianpu: "1", octave: "mid", normalizedX: 0.14 },
  { code: "KeyS", letter: "S", midi: 62, noteName: "D4", jianpu: "2", octave: "mid", normalizedX: 0.26 },
  { code: "KeyD", letter: "D", midi: 64, noteName: "E4", jianpu: "3", octave: "mid", normalizedX: 0.38 },
  { code: "KeyF", letter: "F", midi: 65, noteName: "F4", jianpu: "4", octave: "mid", normalizedX: 0.5 },
  { code: "KeyG", letter: "G", midi: 67, noteName: "G4", jianpu: "5", octave: "mid", normalizedX: 0.62 },
  { code: "KeyH", letter: "H", midi: 69, noteName: "A4", jianpu: "6", octave: "mid", normalizedX: 0.74 },
  { code: "KeyJ", letter: "J", midi: 71, noteName: "B4", jianpu: "7", octave: "mid", normalizedX: 0.86 },
];

const LOW_ROW_KEYS: readonly PianoKeyDef[] = [
  { code: "KeyZ", letter: "Z", midi: 48, noteName: "C3", jianpu: "1.", octave: "low", normalizedX: 0.14 },
  { code: "KeyX", letter: "X", midi: 50, noteName: "D3", jianpu: "2.", octave: "low", normalizedX: 0.26 },
  { code: "KeyC", letter: "C", midi: 52, noteName: "E3", jianpu: "3.", octave: "low", normalizedX: 0.38 },
  { code: "KeyV", letter: "V", midi: 53, noteName: "F3", jianpu: "4.", octave: "low", normalizedX: 0.5 },
  { code: "KeyB", letter: "B", midi: 55, noteName: "G3", jianpu: "5.", octave: "low", normalizedX: 0.62 },
  { code: "KeyN", letter: "N", midi: 57, noteName: "A3", jianpu: "6.", octave: "low", normalizedX: 0.74 },
  { code: "KeyM", letter: "M", midi: 59, noteName: "B3", jianpu: "7.", octave: "low", normalizedX: 0.86 },
];

export const PIANO_KEY_ROWS: readonly PianoKeyRowMeta[] = [
  { id: "high", label: "高音", rangeHint: "1'~7'", keys: HIGH_ROW_KEYS },
  { id: "mid", label: "中音", rangeHint: "1~7", keys: MID_ROW_KEYS },
  { id: "low", label: "低音", rangeHint: "1.~7.", keys: LOW_ROW_KEYS },
];

export const ALL_PIANO_KEYS: readonly PianoKeyDef[] = [
  ...LOW_ROW_KEYS,
  ...MID_ROW_KEYS,
  ...HIGH_ROW_KEYS,
];

export const PIANO_KEY_BY_CODE: Readonly<Record<string, PianoKeyDef>> =
  Object.fromEntries(ALL_PIANO_KEYS.map((k) => [k.code, k]));

export const PIANO_KEY_BY_LETTER: Readonly<Record<string, PianoKeyDef>> =
  Object.fromEntries(ALL_PIANO_KEYS.map((k) => [k.letter, k]));

export const PIANO_KEY_BY_MIDI: Readonly<Record<number, PianoKeyDef>> =
  Object.fromEntries(ALL_PIANO_KEYS.map((k) => [k.midi, k]));

/** 便捷简谱记法转 PianoSongNote */
const JIANPU_TO_MIDI: Readonly<Record<string, number>> = Object.fromEntries(
  ALL_PIANO_KEYS.map((k) => [k.jianpu, k.midi])
);

function n(jianpu: string, beats = 1): PianoSongNote {
  const midi = JIANPU_TO_MIDI[jianpu];
  if (typeof midi !== "number") {
    throw new Error(`Unknown jianpu token: ${jianpu}`);
  }
  return { midi, beats };
}

/**
 * 6 首零版权、音准严谨的 C 大调经典 / 原创精选曲谱
 */
export const PIANO_SONGS: readonly PianoSong[] = [
  {
    id: "twinkle",
    title: "小星星",
    subtitle: "经典入门 · 中音区练习",
    bpm: 96,
    notes: [
      n("1"), n("1"), n("5"), n("5"), n("6"), n("6"), n("5", 2),
      n("4"), n("4"), n("3"), n("3"), n("2"), n("2"), n("1", 2),
      n("5"), n("5"), n("4"), n("4"), n("3"), n("3"), n("2", 2),
      n("5"), n("5"), n("4"), n("4"), n("3"), n("3"), n("2", 2),
      n("1"), n("1"), n("5"), n("5"), n("6"), n("6"), n("5", 2),
      n("4"), n("4"), n("3"), n("3"), n("2"), n("2"), n("1", 2),
    ],
  },
  {
    id: "ode-to-joy",
    title: "欢乐颂",
    subtitle: "贝多芬 · C 大调经典主题",
    bpm: 104,
    notes: [
      n("3"), n("3"), n("4"), n("5"),
      n("5"), n("4"), n("3"), n("2"),
      n("1"), n("1"), n("2"), n("3"),
      n("3", 1.5), n("2", 0.5), n("2", 2),
      n("3"), n("3"), n("4"), n("5"),
      n("5"), n("4"), n("3"), n("2"),
      n("1"), n("1"), n("2"), n("3"),
      n("2", 1.5), n("1", 0.5), n("1", 2),
    ],
  },
  {
    id: "canon",
    title: "卡农片段",
    subtitle: "帕赫贝尔 · C 大调弦乐主题",
    bpm: 84,
    notes: [
      // 经典下行长音主题
      n("3'", 1.5), n("2'", 1.5), n("1'", 1.5), n("7", 1.5),
      n("6", 1.5), n("5", 1.5), n("6", 1.5), n("7", 1.5),
      // 经典二声部下行呼应
      n("1'", 1.5), n("7", 1.5), n("6", 1.5), n("5", 1.5),
      n("4", 1.5), n("3", 1.5), n("4", 1.5), n("2", 1.5),
      // 流动尾句收束
      n("1", 0.75), n("3", 0.75), n("5", 0.75), n("4", 0.75),
      n("3", 0.75), n("1", 0.75), n("3", 0.75), n("2", 0.75),
      n("1", 0.75), n("6.", 0.75), n("1", 0.75), n("4", 0.75),
      n("3", 0.75), n("2", 0.75), n("1", 2),
    ],
  },
  {
    id: "farewell",
    title: "送别",
    subtitle: "长亭古道 · 跨八度抒情",
    bpm: 80,
    notes: [
      // 长亭外，古道边
      n("5"), n("3", 0.5), n("5", 0.5), n("1'", 2),
      n("6"), n("1'"), n("5", 2),
      // 芳草碧连天
      n("5"), n("1", 0.5), n("2", 0.5), n("3"), n("2", 0.5), n("1", 0.5), n("2", 2.5),
      // 晚风拂柳笛声残
      n("5"), n("3", 0.5), n("5", 0.5), n("1'", 1.5), n("7", 0.5),
      n("6"), n("1'"), n("5", 2),
      // 夕阳山外山
      n("5"), n("2", 0.5), n("3", 0.5), n("4", 1.5), n("7.", 0.5), n("1", 2.5),
    ],
  },
  {
    id: "fur-elise",
    title: "致爱丽丝简化版",
    subtitle: "贝多芬 · 零黑键白键改编",
    bpm: 92,
    notes: [
      n("3'", 0.5), n("2'", 0.5), n("3'", 0.5), n("2'", 0.5),
      n("3'", 0.5), n("7", 0.5), n("2'", 0.5), n("1'", 0.5), n("6", 1.5),
      n("1", 0.5), n("3", 0.5), n("6", 0.5), n("7", 1.5),
      n("3", 0.5), n("5", 0.5), n("7", 0.5), n("1'", 1.5),
      n("3", 0.5), n("3'", 0.5), n("2'", 0.5), n("3'", 0.5), n("2'", 0.5),
      n("3'", 0.5), n("7", 0.5), n("2'", 0.5), n("1'", 0.5), n("6", 1.5),
      n("1", 0.5), n("3", 0.5), n("6", 0.5), n("7", 1.5),
      n("3", 0.5), n("1'", 0.5), n("7", 0.5), n("6", 2),
    ],
  },
  {
    id: "midnight-rain",
    title: "深夜雨滴 Lo-Fi",
    subtitle: "原创 · 深夜电台三八度氛围",
    bpm: 76,
    notes: [
      // Am9 呼吸感
      n("6."), n("3"), n("5", 1.5), n("3", 0.5),
      n("2"), n("1"), n("3", 2),
      // Fmaj7 暖意铺垫
      n("4."), n("1"), n("3", 1.5), n("5", 0.5),
      n("6"), n("5"), n("3", 2),
      // Cmaj9 轻抬高音
      n("1"), n("5"), n("7"), n("1'"),
      n("2'", 1.5), n("1'", 0.5), n("5", 2),
      // G6 -> Cmaj7 柔和归宿
      n("5."), n("2"), n("3"), n("5"),
      n("3", 1.5), n("2", 0.5), n("1", 2.5),
    ],
  },
];
