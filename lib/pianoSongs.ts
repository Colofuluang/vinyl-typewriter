/**
 * 键盘琴房 v2.1：完整十二平均律（含黑键与左手和声）、智能 4 轨分配算法（D / F / J / K）
 * 与 6 首“原汁原味好听版”零版权精选曲谱
 *
 * 同时向后兼容导出 ALL_PIANO_KEYS / PIANO_KEY_BY_MIDI，保证自由简谱解析器与 AI 定制谱接口零改动可用。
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
  /** 完整十二平均律 MIDI 音高（支持黑键，如 D#5 = 75, G#4 = 68） */
  midi: number;
  /** 节拍时值（以四分音符 = 1 为基准，驱动示范试听与落线间距） */
  beats: number;
  /** 可选：左手伴奏和弦 MIDI 数组（在重拍柔和铺底，弹出饱满真钢琴质感） */
  harmony?: readonly number[];
  /** 可选：自定义简谱或音名显示标签（缺省时由 midiToJianpuLabel 自动推算） */
  label?: string;
}

export interface PianoSong {
  id: string;
  title: string;
  subtitle: string;
  bpm: number;
  notes: readonly PianoSongNote[];
}

/* -------------------------------------------------------------------------- */
/* 1. 4 轨盲打轨道定义（D / F / J / K，左低右高）                               */
/* -------------------------------------------------------------------------- */

export type LaneIndex = 0 | 1 | 2 | 3;

export interface PianoLaneDef {
  lane: LaneIndex;
  code: string;
  letter: string;
  handHint: string;
  normalizedX: number;
}

export const FOUR_LANES: readonly PianoLaneDef[] = [
  { lane: 0, code: "KeyD", letter: "D", handHint: "左中指", normalizedX: 0.2 },
  { lane: 1, code: "KeyF", letter: "F", handHint: "左食指", normalizedX: 0.4 },
  { lane: 2, code: "KeyJ", letter: "J", handHint: "右食指", normalizedX: 0.6 },
  { lane: 3, code: "KeyK", letter: "K", handHint: "右中指", normalizedX: 0.8 },
];

export const LANE_BY_CODE: Readonly<Record<string, PianoLaneDef>> =
  Object.fromEntries(FOUR_LANES.map((item) => [item.code, item]));

export const LANE_BY_LETTER: Readonly<Record<string, PianoLaneDef>> =
  Object.fromEntries(FOUR_LANES.map((item) => [item.letter, item]));

/* -------------------------------------------------------------------------- */
/* 2. 完整十二平均律音高 / 简谱标签工具                                         */
/* -------------------------------------------------------------------------- */

const NOTE_NAMES_SHARP = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

const JIANPU_CHROMATIC = [
  "1",
  "#1",
  "2",
  "#2",
  "3",
  "4",
  "#4",
  "5",
  "#5",
  "6",
  "#6",
  "7",
] as const;

const NOTE_NAME_TO_SEMITONE: Readonly<Record<string, number>> = {
  C: 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  F: 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
};

/**
 * 标准音名转 MIDI（如 "E5" -> 76, "D#5" -> 75, "G#3" -> 56）
 */
export function noteNameToMidi(name: string): number {
  const match = /^([A-G][#b]?)(-?\d)$/.exec(name.trim());
  if (!match) {
    throw new Error(`Invalid note name: ${name}`);
  }
  const semitone = NOTE_NAME_TO_SEMITONE[match[1]];
  const octave = Number(match[2]);
  if (typeof semitone !== "number" || Number.isNaN(octave)) {
    throw new Error(`Invalid note name: ${name}`);
  }
  return (octave + 1) * 12 + semitone;
}

/**
 * MIDI 转标准音名（如 75 -> "D#5"）
 */
export function midiToNoteName(midi: number): string {
  const safe = Math.round(midi);
  const pc = ((safe % 12) + 12) % 12;
  const octave = Math.floor(safe / 12) - 1;
  return `${NOTE_NAMES_SHARP[pc]}${octave}`;
}

/**
 * MIDI 转含半音记号的简谱标签（以 C4=60 为中音 1）
 */
export function midiToJianpuLabel(midi: number): string {
  const safe = Math.round(midi);
  const pc = ((safe % 12) + 12) % 12;
  const octave = Math.floor(safe / 12) - 1;
  const base = JIANPU_CHROMATIC[pc];

  if (octave === 4) return base;
  if (octave === 5) return `${base}'`;
  if (octave >= 6) return `${base}''`;
  if (octave === 3) return `${base}.`;
  return `${base}..`;
}

/**
 * 获取下落光条与当前音提示的双标签（主标签简谱 + 副标签音名）
 */
export function getNoteDisplayLabels(note: PianoSongNote): {
  primary: string;
  secondary: string;
} {
  return {
    primary: note.label ?? midiToJianpuLabel(note.midi),
    secondary: midiToNoteName(note.midi),
  };
}

/* -------------------------------------------------------------------------- */
/* 3. 智能 4 轨分配算法（左低右高 + 同音守轨 + 邻音交替顺滑）                    */
/* -------------------------------------------------------------------------- */

function clampLane(value: number): LaneIndex {
  if (value <= 0) return 0;
  if (value >= 3) return 3;
  return Math.round(value) as LaneIndex;
}

/**
 * 将任意曲谱（内置曲库、用户粘贴简谱、AI 定制谱）按音高分布与旋律走向
 * 智能分配到 D / F / J / K（0~3）四条轨道：
 * - 整体遵循左低右高（结合音域位置与排序分位，避免单个极端音挤压其余音符）
 * - 连续相同音高保持同轨（符合直觉，如 1 1 5 5）
 * - 相邻不同音高尽量顺着旋律升降方向交替落轨，保证双手盲打行云流水
 */
export function assignNotesToFourLanes(
  notes: readonly PianoSongNote[]
): LaneIndex[] {
  if (notes.length === 0) return [];
  if (notes.length === 1) return [1];

  const uniqueSorted = Array.from(new Set(notes.map((item) => item.midi))).sort(
    (a, b) => a - b
  );
  const minMidi = uniqueSorted[0];
  const maxMidi = uniqueSorted[uniqueSorted.length - 1];
  const span = maxMidi - minMidi;

  const rankIndexByMidi = new Map<number, number>();
  uniqueSorted.forEach((m, idx) => rankIndexByMidi.set(m, idx));
  const maxRank = Math.max(1, uniqueSorted.length - 1);

  const idealLaneForMidi = (midi: number): number => {
    if (span === 0) return 1.5;
    const rangeRatio = (midi - minMidi) / span;
    const rankRatio = (rankIndexByMidi.get(midi) ?? 0) / maxRank;
    // 兼顾绝对音高比例与离散音阶分位，分布更均衡
    const blended = rangeRatio * 0.62 + rankRatio * 0.38;
    return blended * 3;
  };

  const lanes: LaneIndex[] = [];

  for (let i = 0; i < notes.length; i++) {
    const currMidi = notes[i].midi;
    const ideal = idealLaneForMidi(currMidi);
    let candidate = clampLane(ideal);

    if (i > 0) {
      const prevMidi = notes[i - 1].midi;
      const prevLane = lanes[i - 1];

      if (currMidi === prevMidi) {
        // 相同连续音高保持同轨
        candidate = prevLane;
      } else {
        const dir = currMidi > prevMidi ? 1 : -1;

        // 尽量尊重旋律升降方向，避免上行反而落到更左轨或下行落到更右轨
        if (dir > 0 && candidate <= prevLane) {
          candidate =
            prevLane < 3 ? ((prevLane + 1) as LaneIndex) : (2 as LaneIndex);
        } else if (dir < 0 && candidate >= prevLane) {
          candidate =
            prevLane > 0 ? ((prevLane - 1) as LaneIndex) : (1 as LaneIndex);
        }

        // 若因边界仍落在同一轨，向内侧轻挪一轨实现双手交替
        if (candidate === prevLane) {
          const nudged = prevLane + dir;
          candidate =
            nudged >= 0 && nudged <= 3
              ? (nudged as LaneIndex)
              : ((prevLane - dir) as LaneIndex);
        }
      }
    }

    lanes.push(candidate);
  }

  return lanes;
}

/* -------------------------------------------------------------------------- */
/* 4. 6 首“原汁原味好听版”精选曲库（含真实黑键与温暖左手和弦铺底）               */
/* -------------------------------------------------------------------------- */

function note(
  pitch: string,
  beats = 1,
  harmonyPitches?: readonly string[]
): PianoSongNote {
  const midi = noteNameToMidi(pitch);
  const harmony =
    harmonyPitches && harmonyPitches.length > 0
      ? harmonyPitches.map(noteNameToMidi)
      : undefined;
  return harmony ? { midi, beats, harmony } : { midi, beats };
}

export const PIANO_SONGS: readonly PianoSong[] = [
  {
    id: "fur-elise",
    title: "致爱丽丝",
    subtitle: "贝多芬 · 还原 #D / #G 黑键与左手和声",
    bpm: 96,
    notes: [
      note("E5", 0.5),
      note("D#5", 0.5),
      note("E5", 0.5),
      note("D#5", 0.5),
      note("E5", 0.5),
      note("B4", 0.5),
      note("D5", 0.5),
      note("C5", 0.5),
      note("A4", 1.5, ["A2", "E3", "A3"]),
      note("C4", 0.5),
      note("E4", 0.5),
      note("A4", 0.5),
      note("B4", 1.5, ["E2", "E3", "G#3"]),
      note("E4", 0.5),
      note("G#4", 0.5),
      note("B4", 0.5),
      note("C5", 1.5, ["A2", "E3", "A3"]),
      note("E4", 0.5),
      note("E5", 0.5),
      note("D#5", 0.5),
      note("E5", 0.5),
      note("D#5", 0.5),
      note("E5", 0.5),
      note("B4", 0.5),
      note("D5", 0.5),
      note("C5", 0.5),
      note("A4", 1.5, ["A2", "E3", "A3"]),
      note("C4", 0.5),
      note("E4", 0.5),
      note("A4", 0.5),
      note("B4", 1.5, ["E2", "E3", "G#3"]),
      note("E4", 0.5),
      note("C5", 0.5),
      note("B4", 0.5),
      note("A4", 2.0, ["A2", "E3", "A3", "C4"]),
    ],
  },
  {
    id: "canon",
    title: "卡农",
    subtitle: "帕赫贝尔 · D 大调原调黑键与和弦铺底",
    bpm: 84,
    notes: [
      // 经典下行长音主题（D - A - Bm - F#m - G - D - G - A）
      note("F#5", 1.5, ["D3", "A3", "D4"]),
      note("E5", 1.5, ["A2", "E3", "A3"]),
      note("D5", 1.5, ["B2", "F#3", "B3"]),
      note("C#5", 1.5, ["F#2", "C#3", "F#3"]),
      note("B4", 1.5, ["G2", "D3", "G3"]),
      note("A4", 1.5, ["D3", "A3", "D4"]),
      note("B4", 1.5, ["G2", "D3", "G3"]),
      note("C#5", 1.5, ["A2", "E3", "A3"]),
      // 二声部温暖下行呼应
      note("D5", 1.5, ["D3", "F#3", "A3"]),
      note("C#5", 1.5, ["A2", "E3", "A3"]),
      note("B4", 1.5, ["B2", "D3", "F#3"]),
      note("A4", 1.5, ["F#2", "C#3", "F#3"]),
      note("G4", 1.5, ["G2", "B2", "D3"]),
      note("F#4", 1.5, ["D3", "F#3", "A3"]),
      note("G4", 1.5, ["G2", "B2", "D3"]),
      note("E4", 1.5, ["A2", "E3", "A3"]),
      // 流动八分音符尾句收束
      note("D4", 0.75, ["D3", "A3"]),
      note("F#4", 0.75),
      note("A4", 0.75, ["A2", "E3"]),
      note("G4", 0.75),
      note("F#4", 0.75, ["B2", "F#3"]),
      note("D4", 0.75),
      note("F#4", 0.75, ["F#2", "C#3"]),
      note("E4", 0.75),
      note("D4", 0.75, ["G2", "D3"]),
      note("B3", 0.75),
      note("D4", 0.75, ["D3", "A3"]),
      note("G4", 0.75),
      note("F#4", 0.75, ["G2", "D3"]),
      note("E4", 0.75, ["A2", "E3"]),
      note("D4", 2.0, ["D3", "F#3", "A3"]),
    ],
  },
  {
    id: "farewell",
    title: "送别",
    subtitle: "长亭古道 · 温暖左手和弦抒情版",
    bpm: 78,
    notes: [
      // 长亭外，古道边
      note("G4", 1, ["C3", "G3"]),
      note("E4", 0.5),
      note("G4", 0.5),
      note("C5", 2, ["C3", "E3", "G3"]),
      note("A4", 1, ["F2", "C3", "F3"]),
      note("C5", 1),
      note("G4", 2, ["C3", "E3", "G3"]),
      // 芳草碧连天
      note("G4", 1, ["C3", "G3"]),
      note("C4", 0.5),
      note("D4", 0.5),
      note("E4", 1, ["A2", "E3", "A3"]),
      note("D4", 0.5),
      note("C4", 0.5),
      note("D4", 2.25, ["G2", "D3", "G3"]),
      // 晚风拂柳笛声残
      note("G4", 1, ["C3", "G3"]),
      note("E4", 0.5),
      note("G4", 0.5),
      note("C5", 1.5, ["A2", "E3", "A3"]),
      note("B4", 0.5),
      note("A4", 1, ["F2", "C3", "F3"]),
      note("C5", 1),
      note("G4", 2, ["C3", "E3", "G3"]),
      // 夕阳山外山
      note("G4", 1, ["G2", "D3"]),
      note("D4", 0.5),
      note("E4", 0.5),
      note("F4", 1.5, ["F2", "C3", "F3"]),
      note("B3", 0.5, ["G2", "D3"]),
      note("C4", 2.5, ["C3", "E3", "G3"]),
    ],
  },
  {
    id: "midnight-rain",
    title: "深夜雨滴",
    subtitle: "原创 Lo-Fi · 爵士七九和弦铺底",
    bpm: 74,
    notes: [
      // Am9 深夜呼吸
      note("A3", 1, ["A2", "E3", "G3"]),
      note("E4", 1),
      note("G4", 1.5, ["A2", "E3", "B3"]),
      note("E4", 0.5),
      note("D4", 1),
      note("C4", 1),
      note("E4", 2, ["A2", "E3", "G3"]),
      // Fmaj7 暖意铺垫
      note("F3", 1, ["F2", "C3", "E3"]),
      note("C4", 1),
      note("E4", 1.5, ["F2", "C3", "A3"]),
      note("G4", 0.5),
      note("A4", 1),
      note("G4", 1),
      note("E4", 2, ["F2", "C3", "E3"]),
      // Cmaj9 轻抬高音
      note("C4", 1, ["C3", "G3", "B3"]),
      note("G4", 1),
      note("B4", 1),
      note("C5", 1, ["C3", "G3", "D4"]),
      note("D5", 1.5),
      note("C5", 0.5),
      note("G4", 2, ["C3", "E3", "B3"]),
      // G6 -> Cmaj7 柔和归宿
      note("G3", 1, ["G2", "D3", "E3"]),
      note("D4", 1),
      note("E4", 1),
      note("G4", 1, ["G2", "D3", "B3"]),
      note("E4", 1.5),
      note("D4", 0.5),
      note("C4", 2.5, ["C3", "E3", "G3", "B3"]),
    ],
  },
  {
    id: "ode-to-joy",
    title: "欢乐颂",
    subtitle: "贝多芬 · 温暖重拍和弦版",
    bpm: 100,
    notes: [
      note("E4", 1, ["C3", "G3"]),
      note("E4", 1),
      note("F4", 1),
      note("G4", 1),
      note("G4", 1, ["G2", "D3", "G3"]),
      note("F4", 1),
      note("E4", 1),
      note("D4", 1),
      note("C4", 1, ["A2", "E3", "A3"]),
      note("C4", 1),
      note("D4", 1),
      note("E4", 1),
      note("E4", 1.5, ["G2", "D3", "G3"]),
      note("D4", 0.5),
      note("D4", 2),
      note("E4", 1, ["C3", "G3"]),
      note("E4", 1),
      note("F4", 1),
      note("G4", 1),
      note("G4", 1, ["G2", "D3", "G3"]),
      note("F4", 1),
      note("E4", 1),
      note("D4", 1),
      note("C4", 1, ["F2", "C3", "F3"]),
      note("C4", 1),
      note("D4", 1, ["G2", "D3"]),
      note("E4", 1),
      note("D4", 1.5, ["G2", "D3", "G3"]),
      note("C4", 0.5),
      note("C4", 2, ["C3", "E3", "G3"]),
    ],
  },
  {
    id: "twinkle",
    title: "小星星",
    subtitle: "经典入门 · 柔和摇篮曲和弦版",
    bpm: 92,
    notes: [
      note("C4", 1, ["C3", "G3"]),
      note("C4", 1),
      note("G4", 1, ["C3", "E3", "G3"]),
      note("G4", 1),
      note("A4", 1, ["F2", "C3", "F3"]),
      note("A4", 1),
      note("G4", 2, ["C3", "E3", "G3"]),
      note("F4", 1, ["F2", "C3", "F3"]),
      note("F4", 1),
      note("E4", 1, ["C3", "G3"]),
      note("E4", 1),
      note("D4", 1, ["G2", "D3"]),
      note("D4", 1),
      note("C4", 2, ["C3", "E3", "G3"]),
      note("G4", 1, ["C3", "G3"]),
      note("G4", 1),
      note("F4", 1, ["F2", "C3"]),
      note("F4", 1),
      note("E4", 1, ["C3", "G3"]),
      note("E4", 1),
      note("D4", 2, ["G2", "D3", "G3"]),
      note("G4", 1, ["C3", "G3"]),
      note("G4", 1),
      note("F4", 1, ["F2", "C3"]),
      note("F4", 1),
      note("E4", 1, ["C3", "G3"]),
      note("E4", 1),
      note("D4", 2, ["G2", "D3", "G3"]),
      note("C4", 1, ["C3", "G3"]),
      note("C4", 1),
      note("G4", 1, ["C3", "E3", "G3"]),
      note("G4", 1),
      note("A4", 1, ["F2", "C3", "F3"]),
      note("A4", 1),
      note("G4", 2, ["C3", "E3", "G3"]),
      note("F4", 1, ["F2", "C3", "F3"]),
      note("F4", 1),
      note("E4", 1, ["C3", "G3"]),
      note("E4", 1),
      note("D4", 1, ["G2", "D3"]),
      note("D4", 1),
      note("C4", 2, ["C3", "E3", "G3"]),
    ],
  },
];

/* -------------------------------------------------------------------------- */
/* 5. 向后兼容导出（供 lib/jianpuParser.ts 与 /api/compose-score 复用）         */
/* -------------------------------------------------------------------------- */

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
