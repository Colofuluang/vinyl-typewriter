/**
 * 纯前端 Web Audio API 敲字打碟引擎 (Vinyl Typewriter)
 *
 * 音频链路：
 * Voice Nodes -> voiceBus (GainNode) -> warmthFilter (Low-Pass)
 *   -> limiter (DynamicsCompressorNode) -> masterGain (静音/主音量平滑控制)
 *   -> destination
 *
 * 环境底噪链路：
 * Ambient Nodes -> ambientGain (底噪开关/主题淡入淡出) -> masterGain -> destination
 * （主静音触发时，masterGain 平滑归零，按键声与环境底噪同步静音）
 */

import type { VinylMoodAudio, VinylScale, VinylTexture } from "@/lib/vinylTypes";

export type ThemeId = "vinyl" | "rain" | "tape";

export type KeySoundType = "note" | "kick" | "scratch" | "chime" | "shaker";

export interface KeyAudioInput {
  code?: string;
  key?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
}

export interface KeySoundResult {
  type: KeySoundType;
  /** 横向归一化位置 (0 ~ 1) */
  normalizedX: number;
  /** 相对音高比例 (0 = 最低音偏暖橙, 1 = 最高音偏奶油白) */
  pitchRatio: number;
  frequency?: number;
  /** 若为五声音阶音符，对应 0 ~ 9 格索引 */
  noteIndex?: number;
  /** 硬件仪表盘显示的音名或打击乐标识（如 D4、F#4、KICK、SCRATCH、CHIME、SHAKER） */
  label: string;
}

interface LetterKeyLayout {
  /** 0 ~ 9 对应跨两八度五声音阶（左低右高） */
  noteIndex: number;
  /** 横向物理位置 (0 ~ 1) */
  x: number;
  /** 行亮度系数：上排略亮，下排更柔和 */
  brightness: number;
}

interface AmbientGraph {
  theme: ThemeId;
  gain: GainNode;
  sources: AudioScheduledSourceNode[];
  nodes: AudioNode[];
}

interface MidiChordVoicing {
  /** 低音根音 MIDI 编号 */
  bass: number;
  /** 四声部七/九和弦音 MIDI 编号 */
  notes: readonly [number, number, number, number];
}

interface LoFiProgression {
  /** 当前和弦进行的调性根音 MIDI（位于 C4~G4 舒适音区，主旋律严格以此为基准并同步移调） */
  tonicMidi: number;
  bars: readonly [
    MidiChordVoicing,
    MidiChordVoicing,
    MidiChordVoicing,
    MidiChordVoicing,
  ];
}

interface MotifNote {
  beatOffset: number;
  midi: number;
  durationBeats: number;
  velocity: number;
}

interface MoodLoopPlan {
  progression: LoFiProgression;
  transposeSemitones: number;
  motifBars: readonly [MotifNote[], MotifNote[], MotifNote[], MotifNote[]];
}

interface MoodLoopSession {
  id: number;
  mood: VinylMoodAudio;
  plan: MoodLoopPlan;
  rng: () => number;
  busGain: GainNode;
  timerId: number | null;
  nextBarTime: number;
  barIndex: number;
  textureSources: AudioScheduledSourceNode[];
  textureNodes: AudioNode[];
}

/**
 * 32 位 FNV-1a 确定性字符串哈希：保证同张唱片重播一致，不同文本截然不同
 */
function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Mulberry32 确定性伪随机数生成器（返回 [0, 1)）
 */
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const PENTATONIC_SCALE_INTERVALS: Record<VinylScale, readonly number[]> = {
  major: [0, 2, 4, 7, 9, 12, 14],
  minor: [0, 3, 5, 7, 10, 12, 15],
};

/**
 * 8 套不同调性色彩的温暖 Lo-Fi 七/九和弦进行（major / minor 各 4 套）
 * 均使用 MIDI 编号存储，便于与主旋律严格同步 ±2 半音柔移调
 */
const LOFI_CHORD_PROGRESSIONS: Record<VinylScale, readonly LoFiProgression[]> = {
  minor: [
    // 1. D minor (i9 - iv7 - bVImaj7 - v7)：深夜电台经典
    {
      tonicMidi: 62,
      bars: [
        { bass: 38, notes: [53, 57, 60, 64] }, // Dm9
        { bass: 43, notes: [53, 58, 62, 65] }, // Gm7
        { bass: 46, notes: [53, 57, 62, 65] }, // Bbmaj7
        { bass: 45, notes: [52, 55, 60, 64] }, // Am7
      ],
    },
    // 2. C minor (i9 - bVImaj7 - iv9 - bVII9)：细雨窗台忧郁
    {
      tonicMidi: 60,
      bars: [
        { bass: 36, notes: [51, 55, 58, 62] }, // Cm9
        { bass: 44, notes: [51, 55, 60, 63] }, // Abmaj7
        { bass: 41, notes: [51, 55, 56, 60] }, // Fm9
        { bass: 46, notes: [53, 56, 60, 62] }, // Bb9
      ],
    },
    // 3. E minor (i9 - bIIImaj9 - iv9 - bVImaj9)：漂浮夜色温暖
    {
      tonicMidi: 64,
      bars: [
        { bass: 40, notes: [55, 59, 62, 66] }, // Em9
        { bass: 43, notes: [54, 57, 59, 62] }, // Gmaj9
        { bass: 45, notes: [55, 59, 60, 64] }, // Am9
        { bass: 48, notes: [55, 59, 62, 64] }, // Cmaj9
      ],
    },
    // 4. F minor (i9 - bVII6/9 - bVImaj9 - v7)：胶片怀旧微醺
    {
      tonicMidi: 65,
      bars: [
        { bass: 41, notes: [56, 60, 63, 67] }, // Fm9
        { bass: 39, notes: [55, 58, 60, 65] }, // Eb6/9
        { bass: 37, notes: [53, 56, 60, 63] }, // Dbmaj9
        { bass: 48, notes: [55, 58, 60, 63] }, // Cm7
      ],
    },
  ],
  major: [
    // 1. D major (Imaj9 - vi7 - IVmaj7 - V6/9)：暖阳午后经典
    {
      tonicMidi: 62,
      bars: [
        { bass: 38, notes: [54, 57, 61, 64] }, // Dmaj9
        { bass: 47, notes: [54, 57, 62, 66] }, // Bm7
        { bass: 43, notes: [54, 59, 62, 67] }, // Gmaj7
        { bass: 45, notes: [52, 54, 59, 61] }, // A6/9
      ],
    },
    // 2. F major (IVmaj9 - iii7 - ii9 - Imaj9)：日系 City-Lo-Fi 暖甜
    {
      tonicMidi: 65,
      bars: [
        { bass: 46, notes: [53, 57, 60, 62] }, // Bbmaj9
        { bass: 45, notes: [52, 55, 60, 64] }, // Am7
        { bass: 43, notes: [53, 57, 58, 62] }, // Gm9
        { bass: 41, notes: [52, 55, 57, 60] }, // Fmaj9
      ],
    },
    // 3. C major (Imaj9 - vi9 - ii9 - V9sus4)：咖啡馆午后爵士
    {
      tonicMidi: 60,
      bars: [
        { bass: 36, notes: [52, 55, 59, 62] }, // Cmaj9
        { bass: 45, notes: [52, 55, 59, 60] }, // Am9
        { bass: 38, notes: [53, 57, 60, 64] }, // Dm9
        { bass: 43, notes: [53, 57, 60, 62] }, // G9sus4
      ],
    },
    // 4. G major (IVmaj9 - V6/9 - iii7 - vi9)：温柔漫步夕阳
    {
      tonicMidi: 67,
      bars: [
        { bass: 48, notes: [55, 59, 62, 64] }, // Cmaj9
        { bass: 38, notes: [54, 57, 59, 64] }, // D6/9
        { bass: 47, notes: [54, 57, 62, 66] }, // Bm7
        { bass: 40, notes: [55, 59, 62, 66] }, // Em9
      ],
    },
  ],
};

/**
 * 按确定性随机种子生成一条留白克制的 4 小节五声音阶轻主旋律
 * - 严格使用与当前和弦进行相同的 tonicMidi 与 transposeSemitones
 * - 每小节 3~5 个柔和单音，采用 A-B-A'-C 级进线条，绝不密集吵闹
 */
function buildMoodLoopPlan(
  scale: VinylScale,
  seedText: string
): { plan: MoodLoopPlan; playbackRng: () => number } {
  const seedHash = fnv1aHash(seedText);
  const rng = createMulberry32(seedHash);

  const progressions = LOFI_CHORD_PROGRESSIONS[scale];
  const progression = progressions[Math.floor(rng() * progressions.length)];
  const transposeSemitones = Math.floor(rng() * 5) - 2; // -2 ~ +2 半音柔移调

  const intervals = PENTATONIC_SCALE_INTERVALS[scale];
  const scaleMidis = intervals.map(
    (interval) => progression.tonicMidi + interval + transposeSemitones
  );

  const rhythmTemplates: readonly (readonly number[])[] = [
    [0, 1.5, 2.5],
    [0.5, 1.5, 3],
    [0, 1, 2.5, 3.5],
    [0.5, 1.5, 2.5, 3.5],
    [0, 1.5, 2, 3],
    [0, 0.5, 2, 3],
    [0, 1, 2, 2.5, 3.5],
    [0.5, 1.5, 2, 3, 3.5],
  ];

  const startDegrees = [0, 2, 3, 4];
  let currentDegree = startDegrees[Math.floor(rng() * startDegrees.length)];
  const bar0StartDegree = currentDegree;

  const motifBars: MotifNote[][] = [];

  for (let bar = 0; bar < 4; bar++) {
    // 第 4 小节更留白（3~4 音），前 3 小节 3~5 音
    const candidateTemplates =
      bar === 3
        ? rhythmTemplates.filter((tpl) => tpl.length <= 4)
        : rhythmTemplates;
    const slots =
      candidateTemplates[Math.floor(rng() * candidateTemplates.length)];

    // 第 3 小节略微呼应第 1 小节的起始轮廓（A - B - A' - C）
    if (bar === 2 && rng() < 0.7) {
      currentDegree = bar0StartDegree;
    }

    const barNotes: MotifNote[] = [];
    for (let i = 0; i < slots.length; i++) {
      const beatOffset = slots[i];
      const nextBeat = i + 1 < slots.length ? slots[i + 1] : 4.0;
      const gap = Math.max(0.5, nextBeat - beatOffset);

      if (i > 0 || bar > 0) {
        const stepRoll = rng();
        const step =
          stepRoll < 0.24
            ? -2
            : stepRoll < 0.5
              ? -1
              : stepRoll < 0.62
                ? 0
                : stepRoll < 0.88
                  ? 1
                  : 2;
        currentDegree = Math.max(
          0,
          Math.min(scaleMidis.length - 1, currentDegree + step)
        );
      }

      // 第 4 小节尾音轻柔向主音或三音/五音回归，形成自然乐句呼吸
      if (bar === 3 && i === slots.length - 1) {
        const resolvePool = [0, 2, 3];
        currentDegree = resolvePool[Math.floor(rng() * resolvePool.length)];
      }

      const durationBeats = Math.min(
        1.8,
        Math.max(0.65, gap * (0.85 + rng() * 0.28))
      );
      const velocity = 0.78 + rng() * 0.2;

      barNotes.push({
        beatOffset,
        midi: scaleMidis[currentDegree],
        durationBeats,
        velocity,
      });
    }

    motifBars.push(barNotes);
  }

  return {
    plan: {
      progression,
      transposeSemitones,
      motifBars: motifBars as [
        MotifNote[],
        MotifNote[],
        MotifNote[],
        MotifNote[],
      ],
    },
    playbackRng: createMulberry32(seedHash ^ 0x9e3779b9),
  };
}

/**
 * 跨两个八度的 D 大调五声音阶 (D3 ~ B4，共 10 个音)
 * 低音区饱满温暖不浑浊，高音区清脆柔和不刺耳，任意组合均和谐
 */
const PENTATONIC_FREQS = [
  146.83, // D3
  164.81, // E3
  185.0, // F#3
  220.0, // A3
  246.94, // B3
  293.66, // D4
  329.63, // E4
  369.99, // F#4
  440.0, // A4
  493.88, // B4
] as const;

export const PENTATONIC_NOTE_NAMES = [
  "D3",
  "E3",
  "F#3",
  "A3",
  "B3",
  "D4",
  "E4",
  "F#4",
  "A4",
  "B4",
] as const;

/**
 * 基于物理键位 e.code (KeyA ~ KeyZ) 的 QWERTY 横向分区映射
 * 优先使用物理键位，避免 macOS 中文拼音输入法下 e.key === "Process" 导致无声
 */
const LETTER_KEY_MAP: Record<string, LetterKeyLayout> = {
  // 上排 Q W E R T Y U I O P
  KeyQ: { noteIndex: 0, x: 0.05, brightness: 1.08 },
  KeyW: { noteIndex: 1, x: 0.15, brightness: 1.08 },
  KeyE: { noteIndex: 2, x: 0.25, brightness: 1.08 },
  KeyR: { noteIndex: 3, x: 0.35, brightness: 1.08 },
  KeyT: { noteIndex: 4, x: 0.45, brightness: 1.08 },
  KeyY: { noteIndex: 5, x: 0.55, brightness: 1.08 },
  KeyU: { noteIndex: 6, x: 0.65, brightness: 1.08 },
  KeyI: { noteIndex: 7, x: 0.75, brightness: 1.08 },
  KeyO: { noteIndex: 8, x: 0.85, brightness: 1.08 },
  KeyP: { noteIndex: 9, x: 0.95, brightness: 1.08 },

  // 中排 A S D F G H J K L
  KeyA: { noteIndex: 0, x: 0.08, brightness: 1.0 },
  KeyS: { noteIndex: 1, x: 0.19, brightness: 1.0 },
  KeyD: { noteIndex: 2, x: 0.3, brightness: 1.0 },
  KeyF: { noteIndex: 3, x: 0.41, brightness: 1.0 },
  KeyG: { noteIndex: 4, x: 0.52, brightness: 1.0 },
  KeyH: { noteIndex: 5, x: 0.63, brightness: 1.0 },
  KeyJ: { noteIndex: 6, x: 0.74, brightness: 1.0 },
  KeyK: { noteIndex: 7, x: 0.85, brightness: 1.0 },
  KeyL: { noteIndex: 8, x: 0.93, brightness: 1.0 },

  // 下排 Z X C V B N M
  KeyZ: { noteIndex: 1, x: 0.14, brightness: 0.92 },
  KeyX: { noteIndex: 2, x: 0.27, brightness: 0.92 },
  KeyC: { noteIndex: 3, x: 0.4, brightness: 0.92 },
  KeyV: { noteIndex: 4, x: 0.53, brightness: 0.92 },
  KeyB: { noteIndex: 5, x: 0.66, brightness: 0.92 },
  KeyN: { noteIndex: 6, x: 0.78, brightness: 0.92 },
  KeyM: { noteIndex: 7, x: 0.89, brightness: 0.92 },
};

const SHAKER_CODES = new Set<string>([
  "Digit0",
  "Digit1",
  "Digit2",
  "Digit3",
  "Digit4",
  "Digit5",
  "Digit6",
  "Digit7",
  "Digit8",
  "Digit9",
  "Numpad0",
  "Numpad1",
  "Numpad2",
  "Numpad3",
  "Numpad4",
  "Numpad5",
  "Numpad6",
  "Numpad7",
  "Numpad8",
  "Numpad9",
  "Minus",
  "Equal",
  "BracketLeft",
  "BracketRight",
  "Backslash",
  "Semicolon",
  "Quote",
  "Comma",
  "Period",
  "Slash",
  "Backquote",
  "IntlBackslash",
  "NumpadDecimal",
  "NumpadAdd",
  "NumpadSubtract",
  "NumpadMultiply",
  "NumpadDivide",
]);

const DEFAULT_MASTER_VOLUME = 0.78;

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

class VinylAudioEngine {
  private ctx: AudioContext | null = null;
  private voiceBus: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private waveformBuffer: Float32Array<ArrayBuffer> | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;
  private crackleBuffer: AudioBuffer | null = null;

  private activeAmbient: AmbientGraph | null = null;
  private activeMoodLoop: MoodLoopSession | null = null;
  private moodLoopSeq = 0;
  private suppressAmbientForVinyl = false;

  private muted = false;
  private ambientEnabled = true;
  private theme: ThemeId = "vinyl";
  private masterVolume = DEFAULT_MASTER_VOLUME;

  /**
   * 懒加载并搭建防爆音主音频链路
   */
  private ensureContext(): AudioContext | null {
    if (this.ctx) {
      return this.ctx;
    }

    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();

    // 1. 按键汇流总线
    const voiceBus = ctx.createGain();
    voiceBus.gain.value = 0.88;

    // 2. 全局暖色低通滤波（削去高频毛刺，保持胶片/黑胶温暖质感）
    const warmthFilter = ctx.createBiquadFilter();
    warmthFilter.type = "lowpass";
    warmthFilter.frequency.value = 5400;
    warmthFilter.Q.value = 0.5;

    // 3. 动态压缩/限制器（防止快速狂敲键盘出现削波爆音）
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.knee.value = 18;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;

    // 4. 主音量与静音控制节点（按键与环境底噪统一汇入，静音时同步归零）
    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : this.masterVolume;

    // 5. 低开销实时示波器分析节点（挂载于 masterGain 后，静音与出声波形天然同步）
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.82;

    voiceBus.connect(warmthFilter);
    warmthFilter.connect(limiter);
    limiter.connect(masterGain);
    masterGain.connect(analyser);
    analyser.connect(ctx.destination);

    this.ctx = ctx;
    this.voiceBus = voiceBus;
    this.limiter = limiter;
    this.masterGain = masterGain;
    this.analyser = analyser;
    this.waveformBuffer = new Float32Array(analyser.fftSize);
    this.noiseBuffer = this.createNoiseBuffer(ctx, 1.0);
    this.pinkNoiseBuffer = this.createPinkNoiseBuffer(ctx, 4.0);
    this.crackleBuffer = this.createVinylCrackleBuffer(ctx, 4.0);

    return ctx;
  }

  /**
   * 获取当前主输出时域波形数据（供复古模拟示波器低开销读取）
   * 未解锁、静音或上下文未运行时返回 null，让示波器平滑归于细直线
   */
  public getWaveformData(
    target?: Float32Array<ArrayBuffer>
  ): Float32Array<ArrayBuffer> | null {
    if (
      !this.ctx ||
      !this.analyser ||
      this.ctx.state !== "running" ||
      this.muted
    ) {
      return null;
    }

    const size = this.analyser.fftSize;
    const buffer =
      target && target.length === size
        ? target
        : this.waveformBuffer && this.waveformBuffer.length === size
          ? this.waveformBuffer
          : (this.waveformBuffer = new Float32Array(size));

    this.analyser.getFloatTimeDomainData(buffer);
    return buffer;
  }

  /**
   * 预生成 1 秒柔和噪底，供黑胶搓盘声与轻沙锤复用
   */
  private createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleCount = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    let last = 0;
    for (let i = 0; i < sampleCount; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.35 + white * 0.65;
      data[i] = last;
    }
    return buffer;
  }

  /**
   * 预生成 4 秒粉红噪声缓冲（Paul Kellet 滤波，高频自然滚降，彻底避免刺耳白噪）
   */
  private createPinkNoiseBuffer(
    ctx: AudioContext,
    durationSec: number
  ): AudioBuffer {
    const sampleCount = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    for (let i = 0; i < sampleCount; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      data[i] = Math.max(-1, Math.min(1, pink));
    }

    // 首尾 40ms 平滑交叉淡化，确保无缝循环无接缝咔哒声
    const fadeSamples = Math.min(Math.floor(ctx.sampleRate * 0.04), sampleCount / 4);
    for (let i = 0; i < fadeSamples; i++) {
      const t = i / fadeSamples;
      const endIdx = sampleCount - fadeSamples + i;
      data[endIdx] = data[endIdx] * (1 - t) + data[i] * t;
    }

    return buffer;
  }

  /**
   * 预生成 4 秒极稀疏的黑胶微尘颗粒缓冲（仅少量克制的柔和噼啪声）
   */
  private createVinylCrackleBuffer(
    ctx: AudioContext,
    durationSec: number
  ): AudioBuffer {
    const sampleCount = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    const tickCount = 14;
    for (let t = 0; t < tickCount; t++) {
      const pos = Math.floor(Math.random() * (sampleCount - 48));
      const amp = (0.18 + Math.random() * 0.32) * (Math.random() > 0.5 ? 1 : -1);
      const decayLen = 10 + Math.floor(Math.random() * 18);
      for (let j = 0; j < decayLen; j++) {
        const env = Math.exp(-j / (decayLen * 0.28));
        data[pos + j] += amp * env * (0.65 + Math.random() * 0.35);
      }
    }

    return buffer;
  }

  /**
   * 在首次用户交互时解锁并恢复 AudioContext，必要时柔和启动环境底噪
   */
  public unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (ctx.state === "suspended") {
      void ctx
        .resume()
        .then(() => {
          this.syncAmbientState();
        })
        .catch(() => {
          // 浏览器策略阻止时静默忽略，等待下一次交互恢复
        });
    } else {
      this.syncAmbientState();
    }
  }

  /**
   * 切换 3 套复古音色与环境底噪主题
   */
  public setTheme(theme: ThemeId): void {
    if (this.theme === theme) return;
    this.theme = theme;
    if (this.ctx && this.ctx.state === "running") {
      this.syncAmbientState();
    }
  }

  public getTheme(): ThemeId {
    return this.theme;
  }

  /**
   * 环境底噪独立开关（主静音开启时仍保持静音，取消静音后恢复）
   */
  public setAmbientEnabled(enabled: boolean): void {
    this.ambientEnabled = enabled;
    if (enabled && !this.muted) {
      this.unlock();
    }
    this.syncAmbientState();
  }

  public isAmbientEnabled(): boolean {
    return this.ambientEnabled;
  }

  /**
   * 联动页面顶部音量开关（使用指数平滑过渡，按键与底噪同步静音且无爆音）
   */
  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (!muted) {
      this.unlock();
    }
    if (!this.ctx || !this.masterGain) return;

    const now = this.ctx.currentTime;
    const targetGain = muted ? 0 : this.masterVolume;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(targetGain, now, 0.018);

    this.syncAmbientState();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * 根据当前主题、底噪开关与静音状态平滑启停/切换环境底噪
   */
  private syncAmbientState(): void {
    if (!this.ctx || !this.masterGain) return;

    const shouldPlay =
      this.ambientEnabled &&
      !this.muted &&
      !this.suppressAmbientForVinyl &&
      this.ctx.state === "running";

    if (!shouldPlay) {
      this.stopAmbientGraph(0.24);
      return;
    }

    if (this.activeAmbient && this.activeAmbient.theme === this.theme) {
      return;
    }

    // 柔和淡出旧主题底噪并淡入新主题底噪
    this.stopAmbientGraph(0.28);
    this.startAmbientGraph(this.theme);
  }

  /**
   * 构建指定主题的极克制滤波环境底噪
   */
  private startAmbientGraph(theme: ThemeId): void {
    if (
      !this.ctx ||
      !this.masterGain ||
      !this.pinkNoiseBuffer ||
      !this.crackleBuffer
    ) {
      return;
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;

    const ambientGain = ctx.createGain();
    ambientGain.gain.setValueAtTime(0.0001, now);
    ambientGain.connect(this.masterGain);

    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [ambientGain];

    if (theme === "vinyl") {
      // 深夜黑胶：暖厚低通唱盘底噪 + 极稀疏轻柔微尘颗粒
      const baseNoise = ctx.createBufferSource();
      baseNoise.buffer = this.pinkNoiseBuffer;
      baseNoise.loop = true;

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(110, now);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(1250, now);
      lp.Q.setValueAtTime(0.55, now);

      const baseGain = ctx.createGain();
      baseGain.gain.setValueAtTime(0.018, now);

      baseNoise.connect(hp);
      hp.connect(lp);
      lp.connect(baseGain);
      baseGain.connect(ambientGain);

      const crackle = ctx.createBufferSource();
      crackle.buffer = this.crackleBuffer;
      crackle.loop = true;

      const crackleBp = ctx.createBiquadFilter();
      crackleBp.type = "bandpass";
      crackleBp.frequency.setValueAtTime(1650, now);
      crackleBp.Q.setValueAtTime(1.1, now);

      const crackleGain = ctx.createGain();
      crackleGain.gain.setValueAtTime(0.022, now);

      crackle.connect(crackleBp);
      crackleBp.connect(crackleGain);
      crackleGain.connect(ambientGain);

      baseNoise.start(now, Math.random() * 2);
      crackle.start(now, Math.random() * 2);

      sources.push(baseNoise, crackle);
      nodes.push(hp, lp, baseGain, crackleBp, crackleGain);
    } else if (theme === "rain") {
      // 雨夜留声：窗外远处细雨低通铺底 + 极慢呼吸感中频雨幕
      const rainBase = ctx.createBufferSource();
      rainBase.buffer = this.pinkNoiseBuffer;
      rainBase.loop = true;

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(170, now);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(860, now);
      lp.Q.setValueAtTime(0.45, now);

      const baseGain = ctx.createGain();
      baseGain.gain.setValueAtTime(0.026, now);

      rainBase.connect(hp);
      hp.connect(lp);
      lp.connect(baseGain);
      baseGain.connect(ambientGain);

      // 第二层极轻窗面细雨起伏
      const mist = ctx.createBufferSource();
      mist.buffer = this.pinkNoiseBuffer;
      mist.loop = true;

      const mistBp = ctx.createBiquadFilter();
      mistBp.type = "bandpass";
      mistBp.frequency.setValueAtTime(1280, now);
      mistBp.Q.setValueAtTime(0.8, now);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.setValueAtTime(0.13, now);

      const lfoDepth = ctx.createGain();
      lfoDepth.gain.setValueAtTime(190, now);
      lfo.connect(lfoDepth);
      lfoDepth.connect(mistBp.frequency);

      const mistGain = ctx.createGain();
      mistGain.gain.setValueAtTime(0.0085, now);

      mist.connect(mistBp);
      mistBp.connect(mistGain);
      mistGain.connect(ambientGain);

      rainBase.start(now, Math.random() * 2);
      mist.start(now, Math.random() * 2);
      lfo.start(now);

      sources.push(rainBase, mist, lfo);
      nodes.push(hp, lp, baseGain, mistBp, lfoDepth, mistGain);
    } else {
      // 午后磁带：温和中频磁带沙沙声 + 极微弱低频走带暖感
      const hiss = ctx.createBufferSource();
      hiss.buffer = this.pinkNoiseBuffer;
      hiss.loop = true;

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(280, now);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(1750, now);
      lp.Q.setValueAtTime(0.6, now);

      const hissGain = ctx.createGain();
      hissGain.gain.setValueAtTime(0.015, now);

      hiss.connect(hp);
      hp.connect(lp);
      lp.connect(hissGain);
      hissGain.connect(ambientGain);

      // 极微弱暖机走带呼吸感
      const motor = ctx.createBufferSource();
      motor.buffer = this.pinkNoiseBuffer;
      motor.loop = true;

      const motorBp = ctx.createBiquadFilter();
      motorBp.type = "bandpass";
      motorBp.frequency.setValueAtTime(150, now);
      motorBp.Q.setValueAtTime(2.2, now);

      const motorGain = ctx.createGain();
      motorGain.gain.setValueAtTime(0.011, now);

      motor.connect(motorBp);
      motorBp.connect(motorGain);
      motorGain.connect(ambientGain);

      hiss.start(now, Math.random() * 2);
      motor.start(now, Math.random() * 2);

      sources.push(hiss, motor);
      nodes.push(hp, lp, hissGain, motorBp, motorGain);
    }

    // 柔和淡入，避免突兀感
    ambientGain.gain.linearRampToValueAtTime(1.0, now + 0.45);

    this.activeAmbient = {
      theme,
      gain: ambientGain,
      sources,
      nodes,
    };
  }

  private stopAmbientGraph(fadeSec: number): void {
    const graph = this.activeAmbient;
    if (!graph || !this.ctx) return;
    this.activeAmbient = null;

    const now = this.ctx.currentTime;
    const stopAt = now + fadeSec + 0.04;

    try {
      graph.gain.gain.cancelScheduledValues(now);
      graph.gain.gain.setValueAtTime(
        Math.max(graph.gain.gain.value, 0.0001),
        now
      );
      graph.gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // 忽略已断开节点的调度异常
    }

    for (const src of graph.sources) {
      try {
        src.stop(stopAt);
      } catch {
        // 忽略已停止的源
      }
    }

    const cleanupDelay = Math.ceil((fadeSec + 0.08) * 1000);
    window.setTimeout(() => {
      for (const src of graph.sources) {
        try {
          src.disconnect();
        } catch {
          // ignore
        }
      }
      for (const node of graph.nodes) {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
    }, cleanupDelay);
  }

  /**
   * 启动黑胶唱片 Lo-Fi 千人千曲氛围循环伴奏
   * - 基于 seedText (FNV-1a + Mulberry32) 确定性选择和弦进行、±2 半音柔移调与 4 小节五声音阶轻主旋律
   * - 按 vinyl / rain / tape 三种模式呈现截然不同的编曲织体
   * - 自动平滑衔接打字机环境底噪，并统一经由 limiter 与 masterGain 防爆音静音控制
   */
  public startMoodLoop(mood: VinylMoodAudio, seedText?: string): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.limiter) return;

    // 压片播放期间平滑淡出打字机环境底噪，由唱片自带质感衔接
    this.suppressAmbientForVinyl = true;
    this.syncAmbientState();

    // 若已有旧循环，先平滑停止但不恢复打字机底噪
    if (this.activeMoodLoop) {
      this.stopMoodLoop(0.18, false);
    }

    const busGain = ctx.createGain();
    busGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    busGain.connect(this.limiter);

    const normalizedMood: VinylMoodAudio = {
      bpm: Math.min(90, Math.max(65, Math.round(mood.bpm || 74))),
      scale: mood.scale === "major" ? "major" : "minor",
      texture:
        mood.texture === "rain" || mood.texture === "tape"
          ? mood.texture
          : "vinyl",
    };

    const normalizedSeed =
      seedText && seedText.trim().length > 0
        ? `${normalizedMood.scale}:${normalizedMood.texture}:${seedText.trim()}`
        : `${normalizedMood.scale}:${normalizedMood.texture}:${normalizedMood.bpm}`;

    const { plan, playbackRng } = buildMoodLoopPlan(
      normalizedMood.scale,
      normalizedSeed
    );

    const session: MoodLoopSession = {
      id: ++this.moodLoopSeq,
      mood: normalizedMood,
      plan,
      rng: playbackRng,
      busGain,
      timerId: null,
      nextBarTime: 0,
      barIndex: 0,
      textureSources: [],
      textureNodes: [],
    };

    this.activeMoodLoop = session;

    if (ctx.state === "suspended") {
      void ctx
        .resume()
        .then(() => {
          if (this.activeMoodLoop?.id === session.id) {
            this.beginMoodLoopPlayback(session);
          }
        })
        .catch(() => {
          // 浏览器策略阻止时静默忽略
        });
    } else {
      this.beginMoodLoopPlayback(session);
    }
  }

  /**
   * 平滑淡出并停止黑胶唱片氛围循环伴奏
   * @param fadeSec 淡出时长（秒）
   * @param restoreAmbient 是否恢复打字机原有环境底噪（关闭弹窗时为 true，弹窗内暂停时可传 false）
   */
  public stopMoodLoop(fadeSec = 0.45, restoreAmbient = true): void {
    const session = this.activeMoodLoop;
    this.activeMoodLoop = null;

    if (session) {
      if (session.timerId !== null) {
        window.clearInterval(session.timerId);
        session.timerId = null;
      }

      if (this.ctx) {
        const now = this.ctx.currentTime;
        const safeFade = Math.max(0.04, fadeSec);
        const stopAt = now + safeFade + 0.04;

        try {
          session.busGain.gain.cancelScheduledValues(now);
          session.busGain.gain.setValueAtTime(
            Math.max(session.busGain.gain.value, 0.0001),
            now
          );
          session.busGain.gain.linearRampToValueAtTime(0.0001, now + safeFade);
        } catch {
          // 忽略已断开节点的调度异常
        }

        for (const src of session.textureSources) {
          try {
            src.stop(stopAt);
          } catch {
            // ignore
          }
        }

        const cleanupDelay = Math.ceil((safeFade + 0.09) * 1000);
        window.setTimeout(() => {
          for (const src of session.textureSources) {
            try {
              src.disconnect();
            } catch {
              // ignore
            }
          }
          for (const node of session.textureNodes) {
            try {
              node.disconnect();
            } catch {
              // ignore
            }
          }
          try {
            session.busGain.disconnect();
          } catch {
            // ignore
          }
        }, cleanupDelay);
      }
    }

    if (restoreAmbient) {
      this.suppressAmbientForVinyl = false;
      this.syncAmbientState();
    }
  }

  private beginMoodLoopPlayback(session: MoodLoopSession): void {
    if (!this.ctx || this.activeMoodLoop?.id !== session.id) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    session.busGain.gain.cancelScheduledValues(now);
    session.busGain.gain.setValueAtTime(0.0001, now);
    session.busGain.gain.linearRampToValueAtTime(1.0, now + 0.55);

    this.attachMoodTexture(session, session.mood.texture);

    session.nextBarTime = now + 0.08;
    this.scheduleMoodLookahead(session);

    session.timerId = window.setInterval(() => {
      this.scheduleMoodLookahead(session);
    }, 120);
  }

  private attachMoodTexture(session: MoodLoopSession, texture: VinylTexture): void {
    if (!this.ctx || !this.pinkNoiseBuffer || !this.crackleBuffer) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    if (texture === "vinyl") {
      const baseNoise = ctx.createBufferSource();
      baseNoise.buffer = this.pinkNoiseBuffer;
      baseNoise.loop = true;

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(1180, now);

      const baseGain = ctx.createGain();
      baseGain.gain.setValueAtTime(0.015, now);

      baseNoise.connect(lp);
      lp.connect(baseGain);
      baseGain.connect(session.busGain);

      const crackle = ctx.createBufferSource();
      crackle.buffer = this.crackleBuffer;
      crackle.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(1600, now);
      bp.Q.setValueAtTime(1.1, now);

      const crackleGain = ctx.createGain();
      crackleGain.gain.setValueAtTime(0.02, now);

      crackle.connect(bp);
      bp.connect(crackleGain);
      crackleGain.connect(session.busGain);

      baseNoise.start(now, session.rng() * 2);
      crackle.start(now, session.rng() * 2);

      session.textureSources.push(baseNoise, crackle);
      session.textureNodes.push(lp, baseGain, bp, crackleGain);
    } else if (texture === "rain") {
      const rain = ctx.createBufferSource();
      rain.buffer = this.pinkNoiseBuffer;
      rain.loop = true;

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(180, now);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(860, now);

      const rainGain = ctx.createGain();
      rainGain.gain.setValueAtTime(0.025, now);

      rain.connect(hp);
      hp.connect(lp);
      lp.connect(rainGain);
      rainGain.connect(session.busGain);

      const mist = ctx.createBufferSource();
      mist.buffer = this.pinkNoiseBuffer;
      mist.loop = true;

      const mistBp = ctx.createBiquadFilter();
      mistBp.type = "bandpass";
      mistBp.frequency.setValueAtTime(1320, now);
      mistBp.Q.setValueAtTime(0.85, now);

      const mistLfo = ctx.createOscillator();
      mistLfo.type = "sine";
      mistLfo.frequency.setValueAtTime(0.14, now);

      const mistLfoDepth = ctx.createGain();
      mistLfoDepth.gain.setValueAtTime(180, now);
      mistLfo.connect(mistLfoDepth);
      mistLfoDepth.connect(mistBp.frequency);

      const mistGain = ctx.createGain();
      mistGain.gain.setValueAtTime(0.008, now);

      mist.connect(mistBp);
      mistBp.connect(mistGain);
      mistGain.connect(session.busGain);

      rain.start(now, session.rng() * 2);
      mist.start(now, session.rng() * 2);
      mistLfo.start(now);

      session.textureSources.push(rain, mist, mistLfo);
      session.textureNodes.push(
        hp,
        lp,
        rainGain,
        mistBp,
        mistLfoDepth,
        mistGain
      );
    } else {
      const hiss = ctx.createBufferSource();
      hiss.buffer = this.pinkNoiseBuffer;
      hiss.loop = true;

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(300, now);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(1680, now);

      const hissGain = ctx.createGain();
      hissGain.gain.setValueAtTime(0.014, now);

      hiss.connect(hp);
      hp.connect(lp);
      lp.connect(hissGain);
      hissGain.connect(session.busGain);

      const motor = ctx.createBufferSource();
      motor.buffer = this.pinkNoiseBuffer;
      motor.loop = true;

      const motorBp = ctx.createBiquadFilter();
      motorBp.type = "bandpass";
      motorBp.frequency.setValueAtTime(155, now);
      motorBp.Q.setValueAtTime(2.1, now);

      const motorGain = ctx.createGain();
      motorGain.gain.setValueAtTime(0.009, now);

      motor.connect(motorBp);
      motorBp.connect(motorGain);
      motorGain.connect(session.busGain);

      hiss.start(now, session.rng() * 2);
      motor.start(now, session.rng() * 2);

      session.textureSources.push(hiss, motor);
      session.textureNodes.push(hp, lp, hissGain, motorBp, motorGain);
    }
  }

  private scheduleMoodLookahead(session: MoodLoopSession): void {
    if (!this.ctx || this.activeMoodLoop?.id !== session.id) return;

    const lookaheadSec = 0.25;
    while (session.nextBarTime < this.ctx.currentTime + lookaheadSec) {
      this.scheduleMoodBar(session, session.nextBarTime);
    }
  }

  private scheduleMoodBar(session: MoodLoopSession, barStart: number): void {
    if (!this.ctx) return;

    const beatSec = 60 / session.mood.bpm;
    const barSec = beatSec * 4;
    const barIdx = session.barIndex % 4;
    const chord = session.plan.progression.bars[barIdx];
    const transpose = session.plan.transposeSemitones;
    const motifNotes = session.plan.motifBars[barIdx];

    const bassFreq = midiToFreq(chord.bass + transpose);
    const chordFreqs = chord.notes.map((midi) => midiToFreq(midi + transpose));

    if (session.mood.texture === "rain") {
      this.scheduleRainBar(
        session,
        barStart,
        beatSec,
        barSec,
        bassFreq,
        chordFreqs,
        motifNotes
      );
    } else if (session.mood.texture === "tape") {
      this.scheduleTapeBar(
        session,
        barStart,
        beatSec,
        barSec,
        bassFreq,
        chordFreqs,
        motifNotes
      );
    } else {
      this.scheduleVinylBar(
        session,
        barStart,
        beatSec,
        barSec,
        bassFreq,
        chordFreqs,
        motifNotes
      );
    }

    session.barIndex = (session.barIndex + 1) % 4;
    session.nextBarTime += barSec;
  }

  /**
   * vinyl 模式：温暖 Rhodes 电钢琴切分和弦 + 慵懒 Lo-Fi 软底鼓与轻刷 + 电钢琴轻主旋律
   */
  private scheduleVinylBar(
    session: MoodLoopSession,
    barStart: number,
    beatSec: number,
    barSec: number,
    bassFreq: number,
    chordFreqs: number[],
    motifNotes: MotifNote[]
  ): void {
    // 1. 温暖低音（第 1 拍主低音 + 第 3.5 拍柔和过渡）
    this.playMoodBass(session.busGain, bassFreq, barStart, barSec * 0.72, 0.12);
    this.playMoodBass(
      session.busGain,
      bassFreq * 1.5,
      barStart + beatSec * 2.5,
      beatSec * 1.35,
      0.048
    );

    // 2. Rhodes 切分和弦（第 1 拍主体暖和弦 + 第 3.5 拍轻柔切分呼应）
    chordFreqs.forEach((freq, idx) => {
      const strum = idx * 0.02 + session.rng() * 0.006;
      const pan = -0.34 + idx * 0.22;
      this.playRhodesChordNote(
        session.busGain,
        freq,
        barStart + strum,
        beatSec * 2.35,
        0.048,
        pan,
        session.rng()
      );
      if (idx >= 1) {
        this.playRhodesChordNote(
          session.busGain,
          freq,
          barStart + beatSec * 2.5 + idx * 0.015,
          beatSec * 1.38,
          0.032,
          pan,
          session.rng()
        );
      }
    });

    // 3. 慵懒 Lo-Fi 软底鼓 + 气声轻刷
    this.playMoodSoftKick(session.busGain, barStart, 0.115);
    this.playMoodSoftKick(session.busGain, barStart + beatSec * 2.5, 0.068);
    this.playMoodBrush(
      session.busGain,
      barStart + beatSec,
      0.028,
      3000,
      session.rng()
    );
    this.playMoodBrush(
      session.busGain,
      barStart + beatSec * 3,
      0.024,
      3200,
      session.rng()
    );

    // 4. 留白克制的 Rhodes 电钢琴轻主旋律（略高于和弦铺底，保持柔和低通）
    for (const note of motifNotes) {
      const noteTime = barStart + note.beatOffset * beatSec + 0.012;
      const noteDur = Math.max(0.35, note.durationBeats * beatSec * 0.96);
      this.playVinylMelodyNote(
        session.busGain,
        midiToFreq(note.midi),
        noteTime,
        noteDur,
        0.094 * note.velocity,
        0.12
      );
    }
  }

  /**
   * rain 模式：完全去掉底鼓，毛毡弱音钢琴慢速分解和弦 (Arpeggio) + 稀疏清透高音雨滴泛音主旋律
   */
  private scheduleRainBar(
    session: MoodLoopSession,
    barStart: number,
    beatSec: number,
    barSec: number,
    bassFreq: number,
    chordFreqs: number[],
    motifNotes: MotifNote[]
  ): void {
    // 1. 极柔和低音踏板（模拟毛毡钢琴左手延音，无任何鼓点）
    this.playMoodBass(session.busGain, bassFreq, barStart, barSec * 0.92, 0.088);

    // 2. 毛毡钢琴慢速分解和弦（Arpeggio：4 声部依次缓缓展开 + 后半小节轻柔回声）
    const arpPattern: readonly { noteIdx: number; beat: number; gain: number }[] = [
      { noteIdx: 0, beat: 0.0, gain: 0.052 },
      { noteIdx: 1, beat: 0.5, gain: 0.048 },
      { noteIdx: 2, beat: 1.0, gain: 0.048 },
      { noteIdx: 3, beat: 1.5, gain: 0.046 },
      { noteIdx: 1, beat: 2.25, gain: 0.036 },
      { noteIdx: 2, beat: 3.0, gain: 0.038 },
    ];

    for (const step of arpPattern) {
      const freq = chordFreqs[step.noteIdx];
      const humanize = session.rng() * 0.014;
      const pan = -0.32 + step.noteIdx * 0.21;
      const dur = Math.max(0.9, (4.15 - step.beat) * beatSec * 0.85);
      this.playFeltArpeggioNote(
        session.busGain,
        freq,
        barStart + step.beat * beatSec + humanize,
        dur,
        step.gain,
        pan
      );
    }

    // 3. 稀疏清透的高音雨滴泛音主旋律（升八度并限制上限，柔和低通绝不刺耳）
    for (const note of motifNotes) {
      const highMidi = note.midi + 12 <= 88 ? note.midi + 12 : note.midi;
      const noteTime = barStart + note.beatOffset * beatSec + 0.018;
      const noteDur = Math.max(0.55, note.durationBeats * beatSec * 1.15);
      const pan = -0.18 + session.rng() * 0.42;
      this.playRaindropMelodyNote(
        session.busGain,
        midiToFreq(highMidi),
        noteTime,
        noteDur,
        0.088 * note.velocity,
        pan
      );
    }
  }

  /**
   * tape 模式：微失谐温暖合成器铺底 + 略轻快的摇摆刷子/沙锤律动 + 带极轻微磁带音高漂移的柔和主旋律
   */
  private scheduleTapeBar(
    session: MoodLoopSession,
    barStart: number,
    beatSec: number,
    barSec: number,
    bassFreq: number,
    chordFreqs: number[],
    motifNotes: MotifNote[]
  ): void {
    // 1. 温暖磁带低音（第 1 拍与第 3 拍轻柔推进）
    this.playMoodBass(session.busGain, bassFreq, barStart, beatSec * 1.9, 0.105);
    this.playMoodBass(
      session.busGain,
      bassFreq,
      barStart + beatSec * 2.0,
      beatSec * 1.85,
      0.072
    );

    // 2. 微失谐温暖模拟合成器 Pad 铺底（缓慢起音与滤波呼吸）
    chordFreqs.forEach((freq, idx) => {
      const pan = -0.38 + idx * 0.25;
      this.playTapePadChordNote(
        session.busGain,
        freq,
        barStart + idx * 0.018,
        barSec * 0.96,
        0.042,
        pan,
        session.rng()
      );
    });

    // 3. 略轻快的摇摆刷子 / 沙锤律动（62% 摇摆感，无沉重底鼓）
    const swingRatio = 0.62;
    for (let beat = 0; beat < 4; beat++) {
      const onBeatTime = barStart + beat * beatSec;
      const offBeatTime = barStart + (beat + swingRatio) * beatSec;

      if (beat === 1 || beat === 3) {
        this.playMoodBrush(
          session.busGain,
          onBeatTime,
          0.032,
          3400,
          session.rng()
        );
      } else {
        this.playMoodShaker(
          session.busGain,
          onBeatTime,
          0.016,
          4400,
          -0.18,
          session.rng()
        );
      }

      this.playMoodShaker(
        session.busGain,
        offBeatTime,
        beat % 2 === 0 ? 0.022 : 0.018,
        5100,
        0.22,
        session.rng()
      );
    }

    // 4. 带极轻微磁带音高漂移 (Wow) 的柔和合成器主旋律
    for (const note of motifNotes) {
      const noteTime = barStart + note.beatOffset * beatSec + 0.01;
      const noteDur = Math.max(0.4, note.durationBeats * beatSec * 1.02);
      this.playTapeMelodyNote(
        session.busGain,
        midiToFreq(note.midi),
        noteTime,
        noteDur,
        0.088 * note.velocity,
        0.08,
        session.rng()
      );
    }
  }

  /**
   * vinyl 和弦音色：温暖 Rhodes 电钢琴
   */
  private playRhodesChordNote(
    destination: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    pan: number,
    randVal: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;

    const drift = (randVal - 0.5) * 2.2;
    const oscA = ctx.createOscillator();
    oscA.type = "sine";
    oscA.frequency.setValueAtTime(freq, startTime);
    oscA.detune.setValueAtTime(-2 + drift, startTime);

    const oscB = ctx.createOscillator();
    oscB.type = "triangle";
    oscB.frequency.setValueAtTime(freq, startTime);
    oscB.detune.setValueAtTime(2.6 + drift, startTime);

    const gainA = ctx.createGain();
    gainA.gain.setValueAtTime(0.7, startTime);

    const gainB = ctx.createGain();
    gainB.gain.setValueAtTime(0.28, startTime);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1260, startTime);
    filter.frequency.exponentialRampToValueAtTime(520, startTime + duration);
    filter.Q.setValueAtTime(0.65, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.028);
    env.gain.exponentialRampToValueAtTime(
      peakGain * 0.52,
      startTime + duration * 0.45
    );
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    oscA.connect(gainA);
    oscB.connect(gainB);
    gainA.connect(filter);
    gainB.connect(filter);
    filter.connect(env);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      env.connect(panner);
      panner.connect(destination);
    } else {
      env.connect(destination);
    }

    const stopAt = startTime + duration + 0.05;
    oscA.start(startTime);
    oscB.start(startTime);
    oscA.stop(stopAt);
    oscB.stop(stopAt);

    oscA.onended = () => {
      oscA.disconnect();
      oscB.disconnect();
      gainA.disconnect();
      gainB.disconnect();
      filter.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * vinyl 主旋律音色：温暖清润的 Rhodes 电钢琴单音（柔和低通，略高于和弦铺底）
   */
  private playVinylMelodyNote(
    destination: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    pan: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = "sine";
    bodyOsc.frequency.setValueAtTime(freq, startTime);

    const warmOsc = ctx.createOscillator();
    warmOsc.type = "triangle";
    warmOsc.frequency.setValueAtTime(freq, startTime);
    warmOsc.detune.setValueAtTime(2.0, startTime);

    const tineOsc = ctx.createOscillator();
    tineOsc.type = "sine";
    tineOsc.frequency.setValueAtTime(freq * 2, startTime);

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.76, startTime);

    const warmGain = ctx.createGain();
    warmGain.gain.setValueAtTime(0.24, startTime);

    const tineGain = ctx.createGain();
    tineGain.gain.setValueAtTime(0.0001, startTime);
    tineGain.gain.linearRampToValueAtTime(0.09, startTime + 0.008);
    tineGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.11);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1720, startTime);
    filter.frequency.exponentialRampToValueAtTime(860, startTime + duration);
    filter.Q.setValueAtTime(0.7, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.016);
    env.gain.exponentialRampToValueAtTime(
      peakGain * 0.48,
      startTime + duration * 0.42
    );
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    bodyOsc.connect(bodyGain);
    warmOsc.connect(warmGain);
    tineOsc.connect(tineGain);
    bodyGain.connect(filter);
    warmGain.connect(filter);
    tineGain.connect(filter);
    filter.connect(env);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      env.connect(panner);
      panner.connect(destination);
    } else {
      env.connect(destination);
    }

    const stopAt = startTime + duration + 0.05;
    bodyOsc.start(startTime);
    warmOsc.start(startTime);
    tineOsc.start(startTime);
    bodyOsc.stop(stopAt);
    warmOsc.stop(stopAt);
    tineOsc.stop(startTime + 0.14);

    bodyOsc.onended = () => {
      bodyOsc.disconnect();
      warmOsc.disconnect();
      tineOsc.disconnect();
      bodyGain.disconnect();
      warmGain.disconnect();
      tineGain.disconnect();
      filter.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * rain 分解和弦音色：亲密柔和的毛毡弱音钢琴 (Felt Piano)
   */
  private playFeltArpeggioNote(
    destination: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    pan: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = "sine";
    bodyOsc.frequency.setValueAtTime(freq, startTime);

    const overtoneOsc = ctx.createOscillator();
    overtoneOsc.type = "sine";
    overtoneOsc.frequency.setValueAtTime(freq * 2, startTime);
    overtoneOsc.detune.setValueAtTime(-1.5, startTime);

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.86, startTime);

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(0.0001, startTime);
    overtoneGain.gain.linearRampToValueAtTime(0.11, startTime + 0.02);
    overtoneGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.28);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(980, startTime);
    filter.frequency.exponentialRampToValueAtTime(460, startTime + duration);
    filter.Q.setValueAtTime(0.5, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.032);
    env.gain.exponentialRampToValueAtTime(
      peakGain * 0.46,
      startTime + duration * 0.45
    );
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    bodyOsc.connect(bodyGain);
    overtoneOsc.connect(overtoneGain);
    bodyGain.connect(filter);
    overtoneGain.connect(filter);
    filter.connect(env);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      env.connect(panner);
      panner.connect(destination);
    } else {
      env.connect(destination);
    }

    const stopAt = startTime + duration + 0.06;
    bodyOsc.start(startTime);
    overtoneOsc.start(startTime);
    bodyOsc.stop(stopAt);
    overtoneOsc.stop(startTime + 0.34);

    bodyOsc.onended = () => {
      bodyOsc.disconnect();
      overtoneOsc.disconnect();
      bodyGain.disconnect();
      overtoneGain.disconnect();
      filter.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * rain 主旋律音色：稀疏清透的高音雨滴泛音（柔和低通，晶莹不刺耳）
   */
  private playRaindropMelodyNote(
    destination: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    pan: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;

    const fundOsc = ctx.createOscillator();
    fundOsc.type = "sine";
    fundOsc.frequency.setValueAtTime(freq, startTime);

    const harmonicOsc = ctx.createOscillator();
    harmonicOsc.type = "sine";
    harmonicOsc.frequency.setValueAtTime(freq * 2, startTime);

    const fundGain = ctx.createGain();
    fundGain.gain.setValueAtTime(0.84, startTime);

    const harmonicGain = ctx.createGain();
    harmonicGain.gain.setValueAtTime(0.0001, startTime);
    harmonicGain.gain.linearRampToValueAtTime(0.16, startTime + 0.01);
    harmonicGain.gain.exponentialRampToValueAtTime(
      0.0001,
      startTime + Math.min(0.32, duration * 0.45)
    );

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(2250, startTime);
    filter.frequency.exponentialRampToValueAtTime(1150, startTime + duration);
    filter.Q.setValueAtTime(0.55, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
    env.gain.exponentialRampToValueAtTime(
      peakGain * 0.35,
      startTime + duration * 0.38
    );
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    fundOsc.connect(fundGain);
    harmonicOsc.connect(harmonicGain);
    fundGain.connect(filter);
    harmonicGain.connect(filter);
    filter.connect(env);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      env.connect(panner);
      panner.connect(destination);
    } else {
      env.connect(destination);
    }

    const stopAt = startTime + duration + 0.06;
    fundOsc.start(startTime);
    harmonicOsc.start(startTime);
    fundOsc.stop(stopAt);
    harmonicOsc.stop(stopAt);

    fundOsc.onended = () => {
      fundOsc.disconnect();
      harmonicOsc.disconnect();
      fundGain.disconnect();
      harmonicGain.disconnect();
      filter.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * tape 和弦铺底：微失谐温暖模拟合成器 Pad
   */
  private playTapePadChordNote(
    destination: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    pan: number,
    randVal: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;

    const drift = (randVal - 0.5) * 6.5;
    const oscA = ctx.createOscillator();
    oscA.type = "triangle";
    oscA.frequency.setValueAtTime(freq, startTime);
    oscA.detune.setValueAtTime(-6.5 + drift, startTime);

    const oscB = ctx.createOscillator();
    oscB.type = "triangle";
    oscB.frequency.setValueAtTime(freq, startTime);
    oscB.detune.setValueAtTime(6.8 + drift, startTime);

    const subOsc = ctx.createOscillator();
    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(freq, startTime);

    const gainA = ctx.createGain();
    gainA.gain.setValueAtTime(0.32, startTime);

    const gainB = ctx.createGain();
    gainB.gain.setValueAtTime(0.32, startTime);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.46, startTime);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(680, startTime);
    filter.frequency.linearRampToValueAtTime(1060, startTime + duration * 0.25);
    filter.frequency.exponentialRampToValueAtTime(520, startTime + duration);
    filter.Q.setValueAtTime(0.85, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.13);
    env.gain.exponentialRampToValueAtTime(
      peakGain * 0.65,
      startTime + duration * 0.65
    );
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    oscA.connect(gainA);
    oscB.connect(gainB);
    subOsc.connect(subGain);
    gainA.connect(filter);
    gainB.connect(filter);
    subGain.connect(filter);
    filter.connect(env);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      env.connect(panner);
      panner.connect(destination);
    } else {
      env.connect(destination);
    }

    const stopAt = startTime + duration + 0.06;
    oscA.start(startTime);
    oscB.start(startTime);
    subOsc.start(startTime);
    oscA.stop(stopAt);
    oscB.stop(stopAt);
    subOsc.stop(stopAt);

    oscA.onended = () => {
      oscA.disconnect();
      oscB.disconnect();
      subOsc.disconnect();
      gainA.disconnect();
      gainB.disconnect();
      subGain.disconnect();
      filter.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * tape 主旋律音色：带极轻微磁带音高漂移 (Wow LFO) 的柔和合成器主音
   */
  private playTapeMelodyNote(
    destination: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    pan: number,
    randVal: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;

    const oscA = ctx.createOscillator();
    oscA.type = "triangle";
    oscA.frequency.setValueAtTime(freq, startTime);
    oscA.detune.setValueAtTime(-2.5, startTime);

    const oscB = ctx.createOscillator();
    oscB.type = "sine";
    oscB.frequency.setValueAtTime(freq, startTime);
    oscB.detune.setValueAtTime(2.5, startTime);

    // 极轻微磁带走带音高漂移（±5.5 cents，0.6~0.9Hz 慢速呼吸）
    const wowLfo = ctx.createOscillator();
    wowLfo.type = "sine";
    wowLfo.frequency.setValueAtTime(0.6 + randVal * 0.3, startTime);

    const wowDepth = ctx.createGain();
    wowDepth.gain.setValueAtTime(5.5, startTime);
    wowLfo.connect(wowDepth);
    wowDepth.connect(oscA.detune);
    wowDepth.connect(oscB.detune);

    const gainA = ctx.createGain();
    gainA.gain.setValueAtTime(0.42, startTime);

    const gainB = ctx.createGain();
    gainB.gain.setValueAtTime(0.62, startTime);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1480, startTime);
    filter.frequency.exponentialRampToValueAtTime(780, startTime + duration);
    filter.Q.setValueAtTime(0.75, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.036);
    env.gain.exponentialRampToValueAtTime(
      peakGain * 0.56,
      startTime + duration * 0.5
    );
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    oscA.connect(gainA);
    oscB.connect(gainB);
    gainA.connect(filter);
    gainB.connect(filter);
    filter.connect(env);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      env.connect(panner);
      panner.connect(destination);
    } else {
      env.connect(destination);
    }

    const stopAt = startTime + duration + 0.06;
    oscA.start(startTime);
    oscB.start(startTime);
    wowLfo.start(startTime);
    oscA.stop(stopAt);
    oscB.stop(stopAt);
    wowLfo.stop(stopAt);

    oscA.onended = () => {
      oscA.disconnect();
      oscB.disconnect();
      wowLfo.disconnect();
      wowDepth.disconnect();
      gainA.disconnect();
      gainB.disconnect();
      filter.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  private playMoodBass(
    destination: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, startTime);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(240, startTime);
    filter.Q.setValueAtTime(0.6, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.04);
    env.gain.exponentialRampToValueAtTime(
      peakGain * 0.55,
      startTime + duration * 0.5
    );
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(filter);
    filter.connect(env);
    env.connect(destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.04);

    osc.onended = () => {
      osc.disconnect();
      filter.disconnect();
      env.disconnect();
    };
  }

  private playMoodSoftKick(
    destination: AudioNode,
    startTime: number,
    peakGain: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(102, startTime);
    osc.frequency.exponentialRampToValueAtTime(44, startTime + 0.11);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(180, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.24);

    osc.connect(filter);
    filter.connect(env);
    env.connect(destination);

    osc.start(startTime);
    osc.stop(startTime + 0.27);

    osc.onended = () => {
      osc.disconnect();
      filter.disconnect();
      env.disconnect();
    };
  }

  private playMoodBrush(
    destination: AudioNode,
    startTime: number,
    peakGain: number,
    centerFreq = 3100,
    randVal = 0.5
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const duration = 0.095;

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(centerFreq, startTime);
    bp.Q.setValueAtTime(1.2, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    source.connect(bp);
    bp.connect(env);
    env.connect(destination);

    source.start(startTime, randVal * 0.75, duration + 0.02);

    source.onended = () => {
      source.disconnect();
      bp.disconnect();
      env.disconnect();
    };
  }

  private playMoodShaker(
    destination: AudioNode,
    startTime: number,
    peakGain: number,
    centerFreq: number,
    pan: number,
    randVal: number
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const duration = 0.062;

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(centerFreq, startTime);
    bp.Q.setValueAtTime(1.7, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    source.connect(bp);
    bp.connect(env);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      env.connect(panner);
      panner.connect(destination);
    } else {
      env.connect(destination);
    }

    source.start(startTime, randVal * 0.8, duration + 0.015);

    source.onended = () => {
      source.disconnect();
      bp.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * 页面卸载时清理持续运行的环境底噪与唱片氛围循环节点
   */
  public disposeAmbient(): void {
    this.stopMoodLoop(0.05, false);
    this.stopAmbientGraph(0.05);
  }

  /**
   * 键盘琴房单音 + 可选柔和左手伴奏和弦播放：
   * - 解除白键限制，支持完整十二平均律（含黑键）并复用 vinyl / rain / tape 三套复古音色
   * - 当存在 harmony 时，以略低音量与极轻自然错拍（14ms）同步铺底左手和弦，经由现有 limiter 防爆音
   * - 支持可选 gainScale（默认 1.0，漏拍柔声代奏时可传 0.45 保持治愈不断流）
   * - 即使静音状态也返回 KeySoundResult，供背景暖光画布与示波器联动
   */
  public playPianoNote(
    midi: number,
    normalizedX?: number,
    harmony?: readonly number[],
    gainScale = 1.0
  ): KeySoundResult {
    const safeMidi = Math.min(96, Math.max(28, Math.round(midi)));
    const safeGainScale =
      typeof gainScale === "number" && Number.isFinite(gainScale)
        ? Math.min(1.25, Math.max(0.08, gainScale))
        : 1.0;
    const freq = midiToFreq(safeMidi);
    const pitchRatio = Math.min(1, Math.max(0, (safeMidi - 48) / (84 - 48)));
    const panX =
      typeof normalizedX === "number" && Number.isFinite(normalizedX)
        ? Math.min(1, Math.max(0, normalizedX))
        : 0.14 + pitchRatio * 0.72;
    const brightness = 0.94 + pitchRatio * 0.16;

    // 主旋律单音
    this.playThemeNote(freq, panX, brightness, safeGainScale, 0);

    // 可选柔和左手伴奏和弦（克制低音量 + 温暖低通 + 轻微错拍琶音感）
    if (Array.isArray(harmony) && harmony.length > 0) {
      const validHarmony = harmony
        .filter((h) => typeof h === "number" && Number.isFinite(h))
        .slice(0, 4)
        .map((h) => Math.min(84, Math.max(28, Math.round(h))))
        .sort((a, b) => a - b);

      const perVoiceGain =
        validHarmony.length === 1
          ? 0.48
          : validHarmony.length === 2
            ? 0.4
            : validHarmony.length === 3
              ? 0.34
              : 0.29;

      validHarmony.forEach((hMidi, idx) => {
        const hFreq = midiToFreq(hMidi);
        const hPanX = Math.min(0.56, 0.2 + idx * 0.11);
        const hDelay = idx * 0.014;
        this.playThemeNote(
          hFreq,
          hPanX,
          brightness * 0.76,
          perVoiceGain * safeGainScale,
          hDelay
        );
      });
    }

    const pitchClasses = [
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
    const pitchClass = pitchClasses[((safeMidi % 12) + 12) % 12];
    const octave = Math.floor(safeMidi / 12) - 1;

    return {
      type: "note",
      normalizedX: panX,
      pitchRatio,
      frequency: freq,
      label: `${pitchClass}${octave}`,
    };
  }

  /**
   * 黑胶星轨极克制节拍心跳（类似复古黑胶心跳 / 软木鱼轻拍）：
   * - 用于 4 拍预备拍 Count-in 与可选节拍托底
   * - 统一汇入 voiceBus -> warmthFilter -> limiter -> masterGain（防爆音且响应主静音）
   */
  public playOrbitPulse(isDownbeat = false): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    // 1. 柔和低频主体（正弦微下滑，模拟软木鱼 / 温暖心跳）
    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = "sine";
    const startFreq = isDownbeat ? 176 : 142;
    const endFreq = isDownbeat ? 94 : 84;
    const bodyDur = isDownbeat ? 0.105 : 0.075;
    bodyOsc.frequency.setValueAtTime(startFreq, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.038);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(isDownbeat ? 460 : 360, now);
    filter.Q.setValueAtTime(0.65, now);

    const bodyEnv = ctx.createGain();
    bodyEnv.gain.setValueAtTime(0.0001, now);
    bodyEnv.gain.linearRampToValueAtTime(isDownbeat ? 0.135 : 0.08, now + 0.005);
    bodyEnv.gain.exponentialRampToValueAtTime(0.0001, now + bodyDur);

    bodyOsc.connect(filter);
    filter.connect(bodyEnv);
    bodyEnv.connect(this.voiceBus);

    // 2. 重拍极轻木质泛音点缀（让笔记本扬声器也能听出清晰但不刺耳的重拍区分）
    let rimOsc: OscillatorNode | null = null;
    let rimEnv: GainNode | null = null;
    if (isDownbeat) {
      rimOsc = ctx.createOscillator();
      rimOsc.type = "triangle";
      rimOsc.frequency.setValueAtTime(340, now);
      rimOsc.frequency.exponentialRampToValueAtTime(220, now + 0.024);

      rimEnv = ctx.createGain();
      rimEnv.gain.setValueAtTime(0.0001, now);
      rimEnv.gain.linearRampToValueAtTime(0.024, now + 0.004);
      rimEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.036);

      rimOsc.connect(rimEnv);
      rimEnv.connect(filter);
      rimOsc.start(now);
      rimOsc.stop(now + 0.042);
    }

    bodyOsc.start(now);
    bodyOsc.stop(now + bodyDur + 0.02);

    bodyOsc.onended = () => {
      bodyOsc.disconnect();
      rimOsc?.disconnect();
      rimEnv?.disconnect();
      filter.disconnect();
      bodyEnv.disconnect();
    };
  }

  /**
   * 统一的键盘事件发声入口
   * 优先使用物理键位 e.code，兼容 macOS 中文拼音输入法（e.key === "Process"）
   * 即使静音状态也会返回 KeySoundResult，保证 Canvas 暖光反馈在静音时同样灵动
   */
  public triggerKey(input: KeyAudioInput): KeySoundResult | null {
    // 忽略 Cmd / Ctrl / Alt 组合快捷键以及长按重复触发
    if (input.metaKey || input.ctrlKey || input.altKey || input.repeat) {
      return null;
    }

    const code = input.code ?? "";
    const key = input.key ?? "";

    // 1. A-Z 物理键位优先映射（兼容中文输入法）
    let letterLayout = LETTER_KEY_MAP[code];
    if (!letterLayout && key.length === 1 && /^[a-zA-Z]$/.test(key)) {
      letterLayout = LETTER_KEY_MAP[`Key${key.toUpperCase()}`];
    }

    if (letterLayout) {
      const freq = PENTATONIC_FREQS[letterLayout.noteIndex];
      const pitchRatio = letterLayout.noteIndex / (PENTATONIC_FREQS.length - 1);
      this.playThemeNote(freq, letterLayout.x, letterLayout.brightness);
      return {
        type: "note",
        normalizedX: letterLayout.x,
        pitchRatio,
        frequency: freq,
        noteIndex: letterLayout.noteIndex,
        label: PENTATONIC_NOTE_NAMES[letterLayout.noteIndex],
      };
    }

    // 2. Space -> 柔和低频底鼓
    if (code === "Space" || key === " ") {
      this.playSoftKick();
      return {
        type: "kick",
        normalizedX: 0.5,
        pitchRatio: 0.12,
        label: "KICK",
      };
    }

    // 3. Backspace -> 轻柔黑胶倒转搓盘声
    if (code === "Backspace" || key === "Backspace") {
      this.playVinylScratch();
      return {
        type: "scratch",
        normalizedX: 0.86,
        pitchRatio: 0.25,
        label: "SCRATCH",
      };
    }

    // 4. Enter -> 温暖泛音
    if (code === "Enter" || code === "NumpadEnter" || key === "Enter") {
      this.playHarmonicChime();
      return {
        type: "chime",
        normalizedX: 0.78,
        pitchRatio: 0.92,
        label: "CHIME",
      };
    }

    // 5. 数字与标点 -> 轻沙锤
    const isShaker =
      SHAKER_CODES.has(code) ||
      (key.length === 1 && /^[0-9\p{P}\p{S}]$/u.test(key));

    if (isShaker) {
      const normalizedX = this.estimateShakerX(code);
      this.playSoftShaker(normalizedX);
      return {
        type: "shaker",
        normalizedX,
        pitchRatio: Math.min(1, Math.max(0.25, normalizedX)),
        label: "SHAKER",
      };
    }

    return null;
  }

  private estimateShakerX(code: string): number {
    if (code.startsWith("Digit")) {
      const digit = Number(code.slice(5));
      if (!Number.isNaN(digit)) {
        return digit === 0
          ? 0.92
          : Math.min(0.95, Math.max(0.08, digit * 0.095));
      }
    }
    return 0.72;
  }

  /**
   * 连接到总线（若环境支持 StereoPannerNode，则赋予轻柔的左右声场分布）
   */
  private connectToBus(node: AudioNode, normalizedX: number): AudioNode | null {
    if (!this.ctx || !this.voiceBus) return null;

    if (typeof this.ctx.createStereoPanner === "function") {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = (normalizedX - 0.5) * 0.64;
      node.connect(panner);
      panner.connect(this.voiceBus);
      return panner;
    }

    node.connect(this.voiceBus);
    return null;
  }

  /**
   * 按当前主题分发 A-Z 音色：
   * - vinyl: 温暖电钢琴 (Rhodes)
   * - rain: 柔音毛毡钢琴 (Felt Piano)
   * - tape: 柔和模拟合成器 Pad (Warm Tape Pad)
   */
  private playThemeNote(
    freq: number,
    normalizedX: number,
    brightness: number,
    gainScale = 1.0,
    delaySec = 0
  ): void {
    if (this.theme === "rain") {
      this.playFeltPianoNote(freq, normalizedX, brightness, gainScale, delaySec);
    } else if (this.theme === "tape") {
      this.playTapePadNote(freq, normalizedX, brightness, gainScale, delaySec);
    } else {
      this.playElectricPianoNote(freq, normalizedX, brightness, gainScale, delaySec);
    }
  }

  /**
   * 主题 1（深夜黑胶）：温暖柔和的 Lo-Fi 电钢琴
   */
  private playElectricPianoNote(
    freq: number,
    normalizedX: number,
    brightness: number,
    gainScale = 1.0,
    delaySec = 0
  ): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus) return;

    const ctx = this.ctx;
    const now = ctx.currentTime + Math.max(0, delaySec);

    const humanize = 0.92 + Math.random() * 0.16;
    const peakGain = 0.21 * humanize * gainScale;
    const sustainFactor = gainScale < 0.9 ? 1.32 : 1.0;
    const decayTime = (0.72 - normalizedX * 0.18) * sustainFactor;

    const sineOsc = ctx.createOscillator();
    sineOsc.type = "sine";
    sineOsc.frequency.setValueAtTime(freq, now);

    const sineGain = ctx.createGain();
    sineGain.gain.setValueAtTime(0.72, now);

    const triOsc = ctx.createOscillator();
    triOsc.type = "triangle";
    triOsc.frequency.setValueAtTime(freq, now);
    triOsc.detune.setValueAtTime(2.5, now);

    const triGain = ctx.createGain();
    triGain.gain.setValueAtTime(0.24, now);

    const tineOsc = ctx.createOscillator();
    tineOsc.type = "sine";
    tineOsc.frequency.setValueAtTime(freq * 2, now);

    const tineGain = ctx.createGain();
    tineGain.gain.setValueAtTime(0.0001, now);
    tineGain.gain.linearRampToValueAtTime(0.075, now + 0.006);
    tineGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.setValueAtTime(0.85, now);
    const startCutoff = Math.min(2400, Math.max(720, freq * 3.2 * brightness));
    const endCutoff = Math.max(380, freq * 1.45);
    filter.frequency.setValueAtTime(startCutoff, now);
    filter.frequency.exponentialRampToValueAtTime(endCutoff, now + 0.28);

    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(peakGain, now + 0.012);
    envGain.gain.exponentialRampToValueAtTime(peakGain * 0.42, now + 0.14);
    envGain.gain.exponentialRampToValueAtTime(0.0001, now + decayTime);

    sineOsc.connect(sineGain);
    triOsc.connect(triGain);
    tineOsc.connect(tineGain);

    sineGain.connect(filter);
    triGain.connect(filter);
    tineGain.connect(filter);
    filter.connect(envGain);

    const panner = this.connectToBus(envGain, normalizedX);

    const stopAt = now + decayTime + 0.04;
    sineOsc.start(now);
    triOsc.start(now);
    tineOsc.start(now);

    sineOsc.stop(stopAt);
    triOsc.stop(stopAt);
    tineOsc.stop(now + 0.12);

    sineOsc.onended = () => {
      sineOsc.disconnect();
      triOsc.disconnect();
      tineOsc.disconnect();
      sineGain.disconnect();
      triGain.disconnect();
      tineGain.disconnect();
      filter.disconnect();
      envGain.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * 主题 2（雨夜留声）：亲密柔和的毛毡弱音钢琴 (Felt Piano)
   */
  private playFeltPianoNote(
    freq: number,
    normalizedX: number,
    brightness: number,
    gainScale = 1.0,
    delaySec = 0
  ): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus) return;

    const ctx = this.ctx;
    const now = ctx.currentTime + Math.max(0, delaySec);

    const humanize = 0.9 + Math.random() * 0.16;
    const peakGain = 0.2 * humanize * gainScale;
    const sustainFactor = gainScale < 0.9 ? 1.32 : 1.0;
    const decayTime = (0.92 - normalizedX * 0.2) * sustainFactor;

    // 1. 纯净正弦基频（像加了毛毡弱音踏板的温润琴弦）
    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = "sine";
    bodyOsc.frequency.setValueAtTime(freq, now);

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.84, now);

    // 2. 极柔二次泛音（快速衰减，营造柔和木质琴锤触感）
    const overtoneOsc = ctx.createOscillator();
    overtoneOsc.type = "sine";
    overtoneOsc.frequency.setValueAtTime(freq * 2, now);
    overtoneOsc.detune.setValueAtTime(-1.8, now);

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(0.0001, now);
    overtoneGain.gain.linearRampToValueAtTime(0.14, now + 0.015);
    overtoneGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    // 3. 更低沉柔和的低通滤波器（弱化高频尖刺，雨夜氛围更静谧）
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.setValueAtTime(0.55, now);
    const startCutoff = Math.min(1800, Math.max(540, freq * 2.5 * brightness));
    const endCutoff = Math.max(320, freq * 1.25);
    filter.frequency.setValueAtTime(startCutoff, now);
    filter.frequency.exponentialRampToValueAtTime(endCutoff, now + 0.36);

    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(peakGain, now + 0.018);
    envGain.gain.exponentialRampToValueAtTime(peakGain * 0.48, now + 0.18);
    envGain.gain.exponentialRampToValueAtTime(0.0001, now + decayTime);

    bodyOsc.connect(bodyGain);
    overtoneOsc.connect(overtoneGain);
    bodyGain.connect(filter);
    overtoneGain.connect(filter);
    filter.connect(envGain);

    const panner = this.connectToBus(envGain, normalizedX);

    const stopAt = now + decayTime + 0.05;
    bodyOsc.start(now);
    overtoneOsc.start(now);

    bodyOsc.stop(stopAt);
    overtoneOsc.stop(now + 0.28);

    bodyOsc.onended = () => {
      bodyOsc.disconnect();
      overtoneOsc.disconnect();
      bodyGain.disconnect();
      overtoneGain.disconnect();
      filter.disconnect();
      envGain.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * 主题 3（午后磁带）：微失谐柔和模拟合成器 Pad
   */
  private playTapePadNote(
    freq: number,
    normalizedX: number,
    brightness: number,
    gainScale = 1.0,
    delaySec = 0
  ): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus) return;

    const ctx = this.ctx;
    const now = ctx.currentTime + Math.max(0, delaySec);

    const humanize = 0.92 + Math.random() * 0.14;
    const peakGain = 0.165 * humanize * gainScale;
    const sustainFactor = gainScale < 0.9 ? 1.28 : 1.0;
    const decayTime = (0.96 - normalizedX * 0.16) * sustainFactor;

    // 轻微模拟磁带音高漂移（Warm Detune Pair）
    const drift = (Math.random() - 0.5) * 4;

    const oscA = ctx.createOscillator();
    oscA.type = "triangle";
    oscA.frequency.setValueAtTime(freq, now);
    oscA.detune.setValueAtTime(-5.5 + drift, now);

    const oscB = ctx.createOscillator();
    oscB.type = "triangle";
    oscB.frequency.setValueAtTime(freq, now);
    oscB.detune.setValueAtTime(6.0 + drift, now);

    const subOsc = ctx.createOscillator();
    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(freq, now);

    const oscAGain = ctx.createGain();
    oscAGain.gain.setValueAtTime(0.36, now);

    const oscBGain = ctx.createGain();
    oscBGain.gain.setValueAtTime(0.36, now);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.45, now);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.setValueAtTime(0.95, now);
    const startCutoff = Math.min(1650, Math.max(580, freq * 2.6 * brightness));
    const endCutoff = Math.max(360, freq * 1.3);
    filter.frequency.setValueAtTime(startCutoff * 0.72, now);
    filter.frequency.linearRampToValueAtTime(startCutoff, now + 0.06);
    filter.frequency.exponentialRampToValueAtTime(endCutoff, now + decayTime * 0.8);

    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.0001, now);
    // 略微柔和的起音，营造磁带 Pad 的包裹感
    envGain.gain.linearRampToValueAtTime(peakGain, now + 0.036);
    envGain.gain.exponentialRampToValueAtTime(peakGain * 0.58, now + 0.26);
    envGain.gain.exponentialRampToValueAtTime(0.0001, now + decayTime);

    oscA.connect(oscAGain);
    oscB.connect(oscBGain);
    subOsc.connect(subGain);
    oscAGain.connect(filter);
    oscBGain.connect(filter);
    subGain.connect(filter);
    filter.connect(envGain);

    const panner = this.connectToBus(envGain, normalizedX);

    const stopAt = now + decayTime + 0.05;
    oscA.start(now);
    oscB.start(now);
    subOsc.start(now);

    oscA.stop(stopAt);
    oscB.stop(stopAt);
    subOsc.stop(stopAt);

    oscA.onended = () => {
      oscA.disconnect();
      oscB.disconnect();
      subOsc.disconnect();
      oscAGain.disconnect();
      oscBGain.disconnect();
      subGain.disconnect();
      filter.disconnect();
      envGain.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Space：柔和低频 Lo-Fi 底鼓（正弦频扫 + 240Hz 低通滤除硬敲击）
   */
  private playSoftKick(): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = "sine";
    const startFreq = this.theme === "rain" ? 112 : this.theme === "tape" ? 118 : 124;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(46, now + 0.095);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(this.theme === "rain" ? 210 : 240, now);
    filter.Q.setValueAtTime(0.7, now);

    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(0.36, now + 0.006);
    envGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);

    osc.connect(filter);
    filter.connect(envGain);
    envGain.connect(this.voiceBus);

    const stopAt = now + 0.29;
    osc.start(now);
    osc.stop(stopAt);

    osc.onended = () => {
      osc.disconnect();
      filter.disconnect();
      envGain.disconnect();
    };
  }

  /**
   * Backspace：轻柔黑胶倒转搓盘声（反向滤波扫频噪底 + 极轻上滑三角波）
   */
  private playVinylScratch(): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus || !this.noiseBuffer) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const duration = 0.145;

    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = this.noiseBuffer;

    const bandpass = ctx.createBiquadFilter();
    bandpass.type = "bandpass";
    bandpass.Q.setValueAtTime(2.6, now);
    bandpass.frequency.setValueAtTime(580, now);
    bandpass.frequency.exponentialRampToValueAtTime(1750, now + 0.075);
    bandpass.frequency.exponentialRampToValueAtTime(760, now + duration);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.linearRampToValueAtTime(0.11, now + 0.025);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    noiseSource.connect(bandpass);
    bandpass.connect(noiseGain);

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = "triangle";
    bodyOsc.frequency.setValueAtTime(155, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(340, now + 0.08);
    bodyOsc.frequency.exponentialRampToValueAtTime(190, now + duration);

    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = "bandpass";
    bodyFilter.frequency.setValueAtTime(780, now);
    bodyFilter.Q.setValueAtTime(1.4, now);

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.0001, now);
    bodyGain.gain.linearRampToValueAtTime(0.055, now + 0.022);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    bodyOsc.connect(bodyFilter);
    bodyFilter.connect(bodyGain);

    const mixGain = ctx.createGain();
    mixGain.gain.setValueAtTime(1, now);
    noiseGain.connect(mixGain);
    bodyGain.connect(mixGain);

    const panner = this.connectToBus(mixGain, 0.82);

    const randomOffset = Math.random() * 0.7;
    noiseSource.start(now, randomOffset, duration + 0.02);
    bodyOsc.start(now);
    bodyOsc.stop(now + duration + 0.02);

    bodyOsc.onended = () => {
      noiseSource.disconnect();
      bandpass.disconnect();
      noiseGain.disconnect();
      bodyOsc.disconnect();
      bodyFilter.disconnect();
      bodyGain.disconnect();
      mixGain.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Enter：温暖清透的五度泛音（D5 + A5 正弦叠加，模拟唱针轻落/电台风铃）
   */
  private playHarmonicChime(): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    const rootOsc = ctx.createOscillator();
    rootOsc.type = "sine";
    rootOsc.frequency.setValueAtTime(587.33, now); // D5

    const fifthOsc = ctx.createOscillator();
    fifthOsc.type = "sine";
    fifthOsc.frequency.setValueAtTime(880.0, now); // A5

    const rootGain = ctx.createGain();
    rootGain.gain.setValueAtTime(0.0001, now);
    rootGain.gain.linearRampToValueAtTime(0.13, now + 0.014);
    rootGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);

    const fifthGain = ctx.createGain();
    fifthGain.gain.setValueAtTime(0.0001, now);
    fifthGain.gain.linearRampToValueAtTime(0.065, now + 0.02);
    fifthGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.62);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(this.theme === "rain" ? 2100 : 2600, now);
    filter.Q.setValueAtTime(0.6, now);

    rootOsc.connect(rootGain);
    fifthOsc.connect(fifthGain);
    rootGain.connect(filter);
    fifthGain.connect(filter);

    const panner = this.connectToBus(filter, 0.68);

    rootOsc.start(now);
    fifthOsc.start(now + 0.012);

    rootOsc.stop(now + 0.88);
    fifthOsc.stop(now + 0.66);

    rootOsc.onended = () => {
      rootOsc.disconnect();
      fifthOsc.disconnect();
      rootGain.disconnect();
      fifthGain.disconnect();
      filter.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * 标点 / 数字：轻柔沙锤（随机截取噪底 + 带通滤波 + 柔和颗粒包络）
   */
  private playSoftShaker(normalizedX: number): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus || !this.noiseBuffer) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const duration = 0.085;

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;

    const bandpass = ctx.createBiquadFilter();
    bandpass.type = "bandpass";
    const centerFreq = 4100 + Math.random() * 1100;
    bandpass.frequency.setValueAtTime(centerFreq, now);
    bandpass.Q.setValueAtTime(1.5, now);

    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(0.095, now + 0.014);
    envGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    source.connect(bandpass);
    bandpass.connect(envGain);

    const panner = this.connectToBus(envGain, normalizedX);

    const randomOffset = Math.random() * 0.8;
    source.start(now, randomOffset, duration + 0.015);

    source.onended = () => {
      source.disconnect();
      bandpass.disconnect();
      envGain.disconnect();
      panner?.disconnect();
    };
  }
}

export const audioEngine = new VinylAudioEngine();
